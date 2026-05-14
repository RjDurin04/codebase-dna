import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Store } from "../store.js";
import type { DnaConfig } from "../types.js";
import { fullScan } from "../scanner.js";

export function registerScanTool(
  server: McpServer,
  config: DnaConfig,
  store: Store
): void {
  server.tool(
    "dna_scan",
    "Force a full re-scan of the codebase to extract conventions, architecture, contracts, and call graph signals without accepting a new verification baseline.",
    {},
    async () => {
      try {
        if (config.readOnly) {
          return {
            isError: true,
            content: [{ type: "text", text: "Read-only mode is enabled. `dna_scan` is disabled because it writes refreshed analysis to the local store." }],
          };
        }

        const result = await fullScan(config, store, false, false);
        return {
          content: [
            {
              type: "text",
              text: `Codebase analysis refreshed in ${result.durationMs}ms. Verification baseline was not changed.\n` +
                    `- Files discovered: ${result.filesDiscovered}\n` +
                    `- Files analyzed: ${result.filesScanned}\n` +
                    `- Files skipped: ${result.filesSkipped}${result.oversizedFilesSkipped ? ` (${result.oversizedFilesSkipped} oversized)` : ""}\n` +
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
          content: [{ type: "text", text: `Scan failed: ${err.message}` }],
        };
      }
    }
  );
}
