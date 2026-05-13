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
    "Force a full re-scan of the codebase to extract conventions, architecture, and contracts.",
    {},
    async () => {
      try {
        const result = await fullScan(config, store);
        return {
          content: [
            {
              type: "text",
              text: `Codebase scan complete in ${result.durationMs}ms.\n` +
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
          content: [{ type: "text", text: `Scan failed: ${err.message}` }],
        };
      }
    }
  );
}
