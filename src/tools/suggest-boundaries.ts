import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Store } from "../store.js";
import type { DnaConfig } from "../types.js";
import { fullScan } from "../scanner.js";
import { suggestBoundaryOverrides } from "../analyzers/architecture.js";

export function registerSuggestBoundariesTool(
  server: McpServer,
  store: Store,
  config: DnaConfig
): void {
  server.tool(
    "dna_suggest_boundaries",
    "Suggest advisory boundaryOverrides JSON from inferred architecture. Suggestions are never enforced automatically.",
    {
      forceScan: z.boolean().optional().describe("If true, refreshes analysis before suggesting overrides. Default: true."),
    },
    async ({ forceScan = true }) => {
      try {
        if (forceScan) {
          if (config.readOnly) {
            return {
              isError: true,
              content: [{ type: "text", text: "Read-only mode is enabled. Call `dna_suggest_boundaries` with `forceScan: false` to use the existing analysis store." }],
            };
          }
          await fullScan(config, store, false);
        }
        const suggestion = suggestBoundaryOverrides(store.getAllBoundaries());
        return { content: [{ type: "text", text: JSON.stringify(suggestion, null, 2) }] };
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Boundary suggestion failed: ${err.message}` }] };
      }
    }
  );
}
