import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Store } from "../store.js";
import type { DnaConfig } from "../types.js";
import { fullScan } from "../scanner.js";
import { generateDnaReport } from "../report.js";

export function registerReportTool(
  server: McpServer,
  store: Store,
  config: DnaConfig
): void {
  server.tool(
    "dna_report",
    "Generate a Markdown report of discovered conventions, boundaries, contracts, side effects, and verification risks.",
    {
      forceScan: z.boolean().optional().describe("If true, refreshes the analysis store before generating the report without changing the baseline. Default: true."),
    },
    async ({ forceScan = true }) => {
      try {
        if (forceScan) {
          if (config.readOnly) {
            return {
              isError: true,
              content: [{ type: "text", text: "Read-only mode is enabled. Call `dna_report` with `forceScan: false` to report on the existing analysis store." }],
            };
          }
          await fullScan(config, store, false);
        }

        return { content: [{ type: "text", text: generateDnaReport(store, config) }] };
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Report failed: ${err.message}` }] };
      }
    }
  );
}
