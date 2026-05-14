import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Store } from "../store.js";

export function registerConventionsTool(server: McpServer, store: Store): void {
  server.tool(
    "dna_conventions",
    "Retrieve inferred coding conventions (naming, async patterns, exports, error handling) for this project.",
    {
      category: z.string().optional().describe("Filter by category (e.g. naming_files, imports_style, async_pattern, error_handling, export_style, type_style, function_style, variable_declarations, naming_variables, naming_functions, naming_classes)"),
    },
    async ({ category }) => {
      try {
        const conventions = store.getAllConventions();
        
        let filtered = conventions;
        if (category) {
          filtered = conventions.filter((c) => c.category === category);
        }

        if (filtered.length === 0) {
          return { content: [{ type: "text", text: "No conventions found. Try running dna_scan first." }] };
        }

        const text = filtered
          .map(
            (c) => {
              const strength = c.confidence >= 0.75 ? "established" : "weak signal";
              return `## ${c.name}\n` +
              `- Dominant Pattern: **${c.dominantPattern}** (${(c.confidence * 100).toFixed(0)}% confidence, ${strength})\n` +
              `- Occurrences: ${c.totalOccurrences}\n` +
              `- Examples:\n` +
              c.examples.map((ex) => `  - \`${ex.code}\` (in ${ex.file})`).join("\n");
            }
          )
          .join("\n\n");

        return { content: [{ type: "text", text }] };
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Tool error: ${err.message}` }] };
      }
    }
  );
}
