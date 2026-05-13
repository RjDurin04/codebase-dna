import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { isAbsolute, resolve } from "node:path";
import type { Store } from "../store.js";
import type { DnaConfig } from "../types.js";
import { normalizePath } from "../utils.js";

export function formatContractMarkdown(contract: ReturnType<Store["getContracts"]>[number]): string {
  return `## Contract for \`${contract.symbolName}\` (${contract.symbolKind})\n` +
    `File: \`${contract.filePath}\`\n` +
    `Signature: \`${contract.signature}\`\n` +
    `Confidence: ${Math.round((contract.confidence ?? 0.7) * 100)}% (${contract.provenance ?? "heuristic"} static extraction)\n\n` +
    `### Static Behavior Signals\n` +
    `- **Side Effects**: ${contract.sideEffects.length > 0 ? contract.sideEffects.join(", ") : "No side effects detected by static heuristics"}\n` +
    `- **Throws**: ${contract.throws.length > 0 ? contract.throws.join(", ") : "No explicit throw detected by static analysis"}\n` +
    `- **Guard Clauses (Early Returns)**: \n` +
    (contract.guards.length > 0 ? contract.guards.map((g) => `  - \`if (${g})\``).join("\n") : "  - No early-return guards detected by static analysis");
}

export function registerContractTool(server: McpServer, store: Store, config: DnaConfig): void {
  server.tool(
    "dna_contract",
    "Get static contract signals (params, returns, side effects, throws, guards, confidence) for a specific function or class.",
    {
      symbolName: z.string().describe("The name of the function or class"),
      filePath: z.string().optional().describe("Optional path to disambiguate if multiple symbols share a name"),
    },
    async ({ symbolName, filePath }) => {
      try {
        const absPath = filePath ? normalizePath(isAbsolute(filePath) ? filePath : resolve(config.rootDir, filePath)) : undefined;

        // Path traversal guard — ensure resolved path stays within the project root.
        // Use exact-match OR prefix+separator to prevent both prefix collisions
        // (e.g. /project-evil matching /project) and root-path rejection.
        const normalizedRoot = normalizePath(config.rootDir).replace(/\/+$/, "");
        if (absPath && !(absPath === normalizedRoot || absPath.startsWith(normalizedRoot + "/"))) {
          return { isError: true, content: [{ type: "text", text: "Path traversal rejected: resolved path escapes project root." }] };
        }

        const contracts = store.getContracts(symbolName, absPath);

        if (contracts.length === 0) {
          return { content: [{ type: "text", text: `No contract found for symbol '${symbolName}'` }] };
        }

        const text = contracts.map(formatContractMarkdown).join("\n\n---\n\n");

        return { content: [{ type: "text", text }] };
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Tool error: ${err.message}` }] };
      }
    }
  );
}
