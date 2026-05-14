import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Store } from "../store.js";
import type { DnaConfig } from "../types.js";
import { diffContracts } from "../analyzers/contracts.js";
import { checkImportAllowed } from "../analyzers/architecture.js";
import { detectNamingStyle } from "../utils.js";
import { hash } from "../utils.js";
import { fullScan } from "../scanner.js";

/** Result of a verification run */
export interface VerifyResult {
  lines: string[];
  passed: boolean;
  noSnapshot: boolean;
  corruptSnapshot: boolean;
}

/**
 * Core verification logic — compares current store state against a snapshot.
 * Extracted as a standalone function so it can be unit-tested without the MCP layer.
 */
export function verifyAgainstSnapshot(
  store: Store,
  config: DnaConfig,
  baselineOnly: boolean = true
): VerifyResult {
  const previous = store.getLatestSnapshot(baselineOnly);
  if (!previous) {
    return { lines: [], passed: true, noSnapshot: true, corruptSnapshot: false };
  }

  let prevContracts: any[];
  let prevConventions: any[];
  let prevBoundaries: any[];
  let prevImportEdges: any[];
  try {
    prevContracts = JSON.parse(previous.contractsJson);
    prevConventions = JSON.parse(previous.conventionsJson);
    prevBoundaries = JSON.parse(previous.boundariesJson);
    prevImportEdges = JSON.parse(previous.importEdgesJson);
  } catch (parseErr: any) {
    return { lines: [`Snapshot data corrupted: ${parseErr.message}`], passed: false, noSnapshot: false, corruptSnapshot: true };
  }

  const currentContracts = store.getAllContracts();
  const currentConventions = store.getAllConventions();
  const currentBoundaries = store.getAllBoundaries();
  const lines: string[] = [];

  // Contract diffing
  const contractViolations = diffContracts(prevContracts, currentContracts);
  if (contractViolations.length > 0) {
    lines.push(`## Contract Violations (${contractViolations.length})`);
    for (const v of contractViolations) {
      lines.push(`- **${v.type}** in \`${v.symbolName}\` (${v.filePath}): ${v.detail}`);
    }
  }

  // Convention drift (hash comparison)
  const currConvHash = hash(JSON.stringify(currentConventions.map(c => ({ ...c, id: 0, lastUpdated: 0 }))));
  if (currConvHash !== previous.conventionsHash) {
    lines.push(`## Convention Drift Detected`);
    lines.push(`- Coding conventions have changed since the last scan. Run \`dna_conventions\` to review.`);
  }

  // Boundary drift
  const currBoundHash = hash(JSON.stringify(currentBoundaries.map(b => ({ ...b, id: 0, lastUpdated: 0 }))));
  if (currBoundHash !== previous.boundariesHash) {
    lines.push(`## Architectural Boundary Drift Detected`);
    lines.push(`- Directory layer assignments have changed since the last scan. Run \`dna_boundaries\` to review.`);
  }

  // Deep verification: Check current imports against PREVIOUS boundaries
  const allImportEdges = store.getAllImportEdges();
  const prevEdgesSet = new Set(prevImportEdges.map((p: any) => `${p.source}::${p.target}`));
  for (const edge of allImportEdges) {
    if (prevEdgesSet.has(`${edge.source}::${edge.target}`)) continue;
    const result = checkImportAllowed(prevBoundaries, edge.source, edge.target, config.rootDir, config.layerDepth, config.architectureMode);
    if (!result.allowed) {
      lines.push(`- **Boundary Violation**: \`${edge.source}\` illegally imports \`${edge.target}\` based on the architecture rules from the comparison baseline (${result.reason})`);
    }
  }

  // Deep verification: Check current symbols against PREVIOUS conventions.
  const establishedConvention = (category: string) =>
    prevConventions.find((c: any) => c.category === category && (c.confidence ?? 1) >= config.conventionThreshold);
  const fnNaming = establishedConvention("naming_functions");
  const classNaming = establishedConvention("naming_classes");

  if (fnNaming || classNaming) {
    const prevContractsSet = new Set(prevContracts.map((p: any) => `${p.filePath}::${p.symbolName}`));
    for (const contract of currentContracts) {
      if (prevContractsSet.has(`${contract.filePath}::${contract.symbolName}`)) continue;

      let expectedStyle: string | null = null;
      if ((contract.symbolKind === "function" || contract.symbolKind === "arrow" || contract.symbolKind === "method") && fnNaming) {
        expectedStyle = fnNaming.dominantPattern;
      }
      if (contract.symbolKind === "class" && classNaming) {
        expectedStyle = classNaming.dominantPattern;
      }

      if (expectedStyle) {
        let nameToCheck = contract.symbolName;
        if (contract.symbolKind === "method" && nameToCheck.includes(".")) {
          nameToCheck = nameToCheck.split(".")[1];
        }
        const actualStyle = detectNamingStyle(nameToCheck, config.namingExemptions);
        if (actualStyle !== "unknown" && actualStyle !== expectedStyle) {
          lines.push(`- **Naming Violation**: \`${contract.symbolName}\` (${contract.symbolKind} in ${contract.filePath}) uses ${actualStyle}, but convention is **${expectedStyle}**.`);
        }
      }
    }
  }

  // Check file naming by comparing current vs previous file lists
  const fileNaming = establishedConvention("naming_files");
  if (fileNaming) {
    let prevFilePaths: string[] = [];
    try { prevFilePaths = JSON.parse(previous.filesJson); } catch { /* empty */ }
    const prevFilePathsSet = new Set(prevFilePaths);
    const allFiles = store.getAllFiles();
    for (const f of allFiles) {
      if (prevFilePathsSet.has(f.path)) continue;
      const fileName = f.path.split("/").pop()?.replace(/\.[^.]+$/, "");
      if (!fileName) continue;
      const actualStyle = detectNamingStyle(fileName, config.namingExemptions);
      if (actualStyle !== "unknown" && actualStyle !== fileNaming.dominantPattern) {
        lines.push(`- **Naming Violation**: file \`${fileName}\` (${f.path}) uses ${actualStyle}, but convention is **${fileNaming.dominantPattern}**.`);
      }
    }
  }

  return { lines, passed: lines.length === 0, noSnapshot: false, corruptSnapshot: false };
}

export function registerVerifyTool(server: McpServer, store: Store, config: DnaConfig): void {
  server.tool(
    "dna_verify",
    "Verify if recent codebase changes violate existing conventions, boundaries, or static contract signals. Call this after generating code.",
    {
      forceScan: z.boolean().optional().describe("If true, forces a full analysis refresh before verifying without changing the baseline. If false, uses existing store data (kept fresh by the file watcher). Default: false."),
      baselineOnly: z.boolean().optional().describe("If true, compares against the last explicit dna_accept_baseline baseline. If false, compares against the latest snapshot. Default: true.")
    },
    async ({ forceScan = false, baselineOnly = true }) => {
      try {
        if (forceScan) {
          if (config.readOnly) {
            return {
              isError: true,
              content: [{ type: "text", text: "Read-only mode is enabled. Run `dna_verify` with `forceScan: false` to use the existing analysis store." }],
            };
          }
          await fullScan(config, store, false);
        }

        const result = verifyAgainstSnapshot(store, config, baselineOnly);

        if (result.noSnapshot) {
          return {
            content: [{ type: "text", text: "No baseline snapshot found. Run `dna_accept_baseline` to establish a trusted baseline, then call `dna_verify` after editing. `dna_scan` only refreshes analysis." }],
          };
        }

        if (result.corruptSnapshot) {
          return {
            isError: true,
            content: [{ type: "text", text: `Snapshot data is corrupted and cannot be parsed: ${result.lines[0]}. Run \`dna_accept_baseline\` after reviewing the current state to create a fresh baseline.` }],
          };
        }

        if (result.passed) {
          return {
            content: [{ type: "text", text: "✅ Verify passed: no contract violations, convention drift, or boundary changes detected since the accepted baseline." }],
          };
        }

        return {
          content: [{ type: "text", text: result.lines.join("\n") }],
        };
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Verify tool failed: ${err.message}` }] };
      }
    }
  );
}
