import { relative } from "node:path";
import type { Store } from "./store.js";
import type { BehavioralContract, DnaConfig } from "./types.js";
import { checkImportAllowed } from "./analyzers/architecture.js";
import { normalizePath } from "./utils.js";

function tableCell(value: string | number): string {
  return String(value).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function relativeFile(config: DnaConfig, filePath: string): string {
  return normalizePath(relative(config.rootDir, filePath));
}

function formatSnapshotDate(createdAt?: number): string {
  if (!createdAt) return "none";
  return new Date(createdAt).toISOString();
}

function summarizeList(items: string[], max: number = 4): string {
  if (items.length === 0) return "none";
  if (items.length <= max) return items.join(", ");
  return `${items.slice(0, max).join(", ")} +${items.length - max} more`;
}

function averageConfidence(contracts: BehavioralContract[]): number {
  if (contracts.length === 0) return 0;
  const total = contracts.reduce((sum, c) => sum + (c.confidence ?? 0.7), 0);
  return Math.round((total / contracts.length) * 100);
}

export function generateDnaReportData(store: Store, config: DnaConfig): Record<string, unknown> {
  const files = store.getAllFiles();
  const conventions = store.getAllConventions();
  const boundaries = store.getAllBoundaries();
  const contracts = store.getAllContracts();
  const importEdges = store.getAllImportEdges();
  const callEdges = store.getAllCallEdges();
  const internalCallEdges = callEdges.filter((edge) => edge.resolution !== "external");
  const resolvedInternalCallEdges = internalCallEdges.filter((edge) => edge.targetFile && edge.targetSymbol);
  const externalCallEdges = callEdges.filter((edge) => edge.resolution === "external");
  const latestBaseline = store.getLatestSnapshot(true);
  const latestSnapshot = store.getLatestSnapshot(false);
  const latestFileScan = files.reduce((latest, file) => Math.max(latest, file.lastScanned), 0);

  const boundaryViolations = [];
  const boundaryAdvisories = [];
  for (const edge of importEdges) {
    const result = checkImportAllowed(
      boundaries,
      edge.source,
      edge.target,
      config.rootDir,
      config.layerDepth,
      config.architectureMode
    );
    const item = {
      source: relativeFile(config, edge.source),
      target: relativeFile(config, edge.target),
      specifiers: edge.specifiers,
      result,
    };
    if (!result.allowed) boundaryViolations.push(item);
    else if (result.severity === "warning") boundaryAdvisories.push(item);
  }

  return {
    summary: {
      filesTracked: files.length,
      importEdges: importEdges.length,
      callEdges: callEdges.length,
      internalCallEdges: internalCallEdges.length,
      resolvedInternalCallEdges: resolvedInternalCallEdges.length,
      externalCallEdges: externalCallEdges.length,
      conventions: conventions.length,
      architecturalLayers: boundaries.length,
      staticContracts: contracts.length,
      exportedContracts: contracts.filter((contract) => contract.exported).length,
      averageContractConfidence: averageConfidence(contracts),
      latestBaseline: latestBaseline?.createdAt ? new Date(latestBaseline.createdAt).toISOString() : null,
      latestSnapshot: latestSnapshot?.createdAt ? new Date(latestSnapshot.createdAt).toISOString() : null,
      latestFileLevelAnalysis: latestFileScan > 0 ? new Date(latestFileScan).toISOString() : null,
    },
    conventions,
    boundaries,
    contracts: contracts.map((contract) => ({
      ...contract,
      filePath: relativeFile(config, contract.filePath),
    })),
    boundaryViolations,
    boundaryAdvisories,
    callGraph: {
      edges: callEdges.map((edge) => ({
        ...edge,
        callerFile: relativeFile(config, edge.callerFile),
        targetFile: edge.targetFile ? relativeFile(config, edge.targetFile) : null,
      })),
    },
  };
}

export function generateDnaReport(store: Store, config: DnaConfig): string {
  const files = store.getAllFiles();
  const conventions = store.getAllConventions();
  const boundaries = store.getAllBoundaries();
  const contracts = store.getAllContracts();
  const importEdges = store.getAllImportEdges();
  const callEdges = store.getAllCallEdges();
  const internalCallEdges = callEdges.filter((edge) => edge.resolution !== "external");
  const resolvedInternalCallEdges = internalCallEdges.filter((edge) => edge.targetFile && edge.targetSymbol);
  const externalCallEdges = callEdges.filter((edge) => edge.resolution === "external");
  const latestBaseline = store.getLatestSnapshot(true);
  const latestSnapshot = store.getLatestSnapshot(false);
  const latestFileScan = files.reduce((latest, file) => Math.max(latest, file.lastScanned), 0);

  const exportedContracts = contracts.filter((c) => c.exported);
  const lowConfidenceContracts = contracts
    .filter((c) => (c.confidence ?? 0.7) < 0.75)
    .sort((a, b) => (a.confidence ?? 0.7) - (b.confidence ?? 0.7))
    .slice(0, 15);

  const sideEffectCounts = new Map<string, { count: number; examples: BehavioralContract[] }>();
  for (const contract of contracts) {
    for (const effect of contract.sideEffects) {
      const entry = sideEffectCounts.get(effect) ?? { count: 0, examples: [] };
      entry.count++;
      if (entry.examples.length < 3) entry.examples.push(contract);
      sideEffectCounts.set(effect, entry);
    }
  }

  const boundaryViolations: Array<{
    edge: { source: string; target: string; specifiers: string[] };
    result: ReturnType<typeof checkImportAllowed>;
  }> = [];
  const boundaryAdvisories: Array<{
    edge: { source: string; target: string; specifiers: string[] };
    result: ReturnType<typeof checkImportAllowed>;
  }> = [];
  for (const edge of importEdges) {
    const result = checkImportAllowed(
      boundaries,
      edge.source,
      edge.target,
      config.rootDir,
      config.layerDepth,
      config.architectureMode
    );
    if (!result.allowed) {
      boundaryViolations.push({ edge, result });
    } else if (result.severity === "warning") {
      boundaryAdvisories.push({ edge, result });
    }
  }

  const calledCounts = new Map<string, number>();
  const callerFanout = new Map<string, number>();
  const internalSymbolAliases = new Set<string>();
  for (const contract of contracts) {
    internalSymbolAliases.add(contract.symbolName);
    if (contract.symbolName.includes(".")) {
      internalSymbolAliases.add(contract.symbolName.split(".").pop()!);
    }
  }
  for (const edge of callEdges) {
    if (edge.resolution === "external") {
      const callerKey = `${edge.callerFile}::${edge.callerSymbol}`;
      callerFanout.set(callerKey, (callerFanout.get(callerKey) ?? 0) + 1);
      continue;
    }
    const callee = edge.targetSymbol ?? edge.calleeName;
    const calleeLeaf = callee.split(".").pop() ?? callee;
    if ((edge.targetFile && edge.targetSymbol) || internalSymbolAliases.has(callee) || internalSymbolAliases.has(calleeLeaf)) {
      calledCounts.set(callee, (calledCounts.get(callee) ?? 0) + 1);
    }
    const callerKey = `${edge.callerFile}::${edge.callerSymbol}`;
    callerFanout.set(callerKey, (callerFanout.get(callerKey) ?? 0) + 1);
  }

  const lines: string[] = [];
  lines.push("# Codebase DNA Report");
  lines.push("");
  lines.push("This report is generated from the local static analysis store. Contract data is a static signal, not a proof of runtime behavior.");
  lines.push("");

  lines.push("## Summary");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("| --- | ---: |");
  lines.push(`| Files tracked | ${files.length} |`);
  lines.push(`| Import edges | ${importEdges.length} |`);
  lines.push(`| Call edges | ${callEdges.length} |`);
  lines.push(`| Resolved internal call edges | ${resolvedInternalCallEdges.length} / ${internalCallEdges.length} |`);
  lines.push(`| External call edges | ${externalCallEdges.length} |`);
  lines.push(`| Conventions | ${conventions.length} |`);
  lines.push(`| Architectural layers | ${boundaries.length} |`);
  lines.push(`| Static contracts | ${contracts.length} |`);
  lines.push(`| Exported contracts | ${exportedContracts.length} |`);
  lines.push(`| Average contract confidence | ${averageConfidence(contracts)}% |`);
  lines.push(`| Latest baseline | ${formatSnapshotDate(latestBaseline?.createdAt)} |`);
  lines.push(`| Latest snapshot | ${formatSnapshotDate(latestSnapshot?.createdAt)} |`);
  lines.push(`| Latest file-level analysis | ${formatSnapshotDate(latestFileScan)} |`);
  lines.push("");
  lines.push("Analysis freshness: file-level contract/import/call signals use each file's latest scan timestamp; conventions and inferred architecture are refreshed by full scans.");
  lines.push("");

  lines.push("## Conventions");
  lines.push("");
  if (conventions.length === 0) {
    lines.push("No conventions discovered.");
  } else {
    lines.push("| Category | Pattern | Confidence | Occurrences |");
    lines.push("| --- | --- | ---: | ---: |");
    for (const convention of conventions.sort((a, b) => a.confidence - b.confidence || a.category.localeCompare(b.category))) {
      lines.push(
        `| ${tableCell(convention.category)} | ${tableCell(convention.dominantPattern)} | ${Math.round(convention.confidence * 100)}% | ${convention.totalOccurrences} |`
      );
    }
  }
  lines.push("");

  lines.push("## Architecture");
  lines.push("");
  lines.push(`Mode: \`${config.architectureMode}\`, layer depth: \`${config.layerDepth}\``);
  lines.push("");
  if (boundaries.length === 0) {
    lines.push("No architectural boundaries discovered.");
  } else {
    lines.push("| Layer | Files | May Import | Must Not Import |");
    lines.push("| --- | ---: | --- | --- |");
    for (const boundary of boundaries.sort((a, b) => a.directoryPattern.localeCompare(b.directoryPattern))) {
      lines.push(
        `| ${tableCell(boundary.directoryPattern)} (${boundary.source ?? "inferred"}, ${Math.round((boundary.confidence ?? 0.5) * 100)}%) | ${boundary.fileCount} | ${tableCell(summarizeList(boundary.allowedImports))} | ${tableCell(summarizeList(boundary.forbiddenImports))} |`
      );
    }
  }
  lines.push("");

  lines.push("## Boundary Risks");
  lines.push("");
  if (boundaryViolations.length === 0) {
    lines.push("No current imports violate explicit boundary rules.");
  } else {
    lines.push(`Found ${boundaryViolations.length} imports that violate explicit boundary rules:`);
    for (const { edge, result } of boundaryViolations.slice(0, 20)) {
      lines.push(`- \`${relativeFile(config, edge.source)}\` -> \`${relativeFile(config, edge.target)}\`: ${result.reason}`);
    }
    if (boundaryViolations.length > 20) {
      lines.push(`- ${boundaryViolations.length - 20} more omitted.`);
    }
  }
  if (boundaryAdvisories.length > 0) {
    lines.push("");
    lines.push(`Advisory inferred boundary warnings (${boundaryAdvisories.length}); these are not enforced unless converted to boundaryOverrides:`);
    for (const { edge, result } of boundaryAdvisories.slice(0, 10)) {
      lines.push(`- \`${relativeFile(config, edge.source)}\` -> \`${relativeFile(config, edge.target)}\`: ${result.reason}`);
    }
    if (boundaryAdvisories.length > 10) {
      lines.push(`- ${boundaryAdvisories.length - 10} more omitted.`);
    }
  }
  lines.push("");

  lines.push("## Contract Intelligence");
  lines.push("");
  lines.push(`Static contracts are marked with confidence because side effects, guards, and throws are extracted heuristically from AST structure.`);
  lines.push("");
  if (lowConfidenceContracts.length === 0) {
    lines.push("No low-confidence contracts found.");
  } else {
    lines.push("| Symbol | Confidence | File |");
    lines.push("| --- | ---: | --- |");
    for (const contract of lowConfidenceContracts) {
      lines.push(
        `| \`${tableCell(contract.symbolName)}\` | ${Math.round((contract.confidence ?? 0.7) * 100)}% | \`${tableCell(relativeFile(config, contract.filePath))}\` |`
      );
    }
  }
  lines.push("");

  lines.push("## Public API Surface");
  lines.push("");
  if (exportedContracts.length === 0) {
    lines.push("No exported contracts discovered.");
  } else {
    for (const contract of exportedContracts
      .sort((a, b) => `${a.filePath}:${a.symbolName}`.localeCompare(`${b.filePath}:${b.symbolName}`))
      .slice(0, 25)) {
      lines.push(`- \`${contract.signature}\` in \`${relativeFile(config, contract.filePath)}\``);
    }
    if (exportedContracts.length > 25) {
      lines.push(`- ${exportedContracts.length - 25} more exported contracts omitted.`);
    }
  }
  lines.push("");

  lines.push("## Call Graph");
  lines.push("");
  if (callEdges.length === 0) {
    lines.push("No call edges discovered.");
  } else {
    lines.push(`Resolved internal call targets: ${resolvedInternalCallEdges.length}/${internalCallEdges.length}. External calls: ${externalCallEdges.length}. Unresolved calls are still listed as static call sites, but they are lower-trust evidence.`);
    lines.push("");
    lines.push("Most-called internal symbols:");
    if (calledCounts.size === 0) {
      lines.push("- none resolved");
    } else {
      for (const [callee, count] of [...calledCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
        lines.push(`- \`${callee}\`: ${count} callers/call sites`);
      }
    }
    lines.push("");
    lines.push("Highest fan-out callers:");
    for (const [caller, count] of [...callerFanout.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
      const [file, symbol] = caller.split("::");
      lines.push(`- \`${symbol}\` (${relativeFile(config, file)}): ${count} outgoing calls`);
    }
  }
  lines.push("");

  lines.push("## Side Effect Surface");
  lines.push("");
  if (sideEffectCounts.size === 0) {
    lines.push("No explicit side-effect signals found.");
  } else {
    for (const [effect, data] of [...sideEffectCounts.entries()].sort((a, b) => b[1].count - a[1].count)) {
      const examples = data.examples
        .map((c) => `\`${c.symbolName}\` (${relativeFile(config, c.filePath)})`)
        .join(", ");
      lines.push(`- \`${effect}\`: ${data.count} contracts. Examples: ${examples}`);
    }
  }
  lines.push("");

  lines.push("## Recommended Agent Workflow");
  lines.push("");
  lines.push("- Before substantial edits: call `dna_context`.");
  lines.push("- Before adding imports across directories: call `dna_can_import`.");
  lines.push("- After edits: call `dna_verify` with the default baseline comparison.");
  lines.push("- After intentional architecture/API/style changes: call `dna_accept_baseline`.");
  lines.push("");

  return lines.join("\n");
}
