import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Store } from "../store.js";
import type { DnaConfig } from "../types.js";
import { fullScan } from "../scanner.js";

export function registerAcceptBaselineTool(
  server: McpServer,
  config: DnaConfig,
  store: Store
): void {
  server.tool(
    "dna_accept_baseline",
    "Scan the current codebase and accept it as the new verification baseline. Use only after intentional convention, architecture, or API changes.",
    {},
    async () => {
      try {
        const result = await fullScan(config, store, true, true);
        return {
          content: [
            {
              type: "text",
              text:
                `Accepted current codebase state as the verification baseline in ${result.durationMs}ms.\n` +
                `- Files scanned: ${result.filesScanned}\n` +
                `- Conventions found: ${result.conventionsFound}\n` +
                `- Architectural boundaries inferred: ${result.boundariesFound}\n` +
                `- Static contract signals extracted: ${result.contractsFound}\n` +
                `- Call edges extracted: ${result.callEdgesFound}`,
            },
          ],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: "text", text: `Accept baseline failed: ${err.message}` }],
        };
      }
    }
  );
}
