import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Store } from "../store.js";
import { detectNamingStyle } from "../utils.js";
import type { DnaConfig } from "../types.js";

export function registerCheckStyleTool(server: McpServer, store: Store, config: DnaConfig): void {
  server.tool(
    "dna_check_style",
    "Check if a proposed name or pattern matches the codebase conventions.",
    {
      name: z.string().describe("A file, variable, or function name to check"),
      type: z.enum(["file", "variable", "function", "class"]).describe("The type of identifier"),
    },
    async ({ name, type }) => {
      try {
        const conventions = store.getAllConventions();
        const catMap: Record<string, string> = {
          file: "naming_files",
          variable: "naming_variables",
          function: "naming_functions",
          class: "naming_classes",
        };

        const category = catMap[type];
        const conv = conventions.find((c) => c.category === category);

        if (!conv) {
          return { content: [{ type: "text", text: `No established convention found for ${type} naming.` }] };
        }

        if (conv.confidence < config.conventionThreshold) {
          return {
            content: [{ type: "text", text: `Weak ${type} naming signal only: ${conv.dominantPattern} has ${(conv.confidence * 100).toFixed(0)}% confidence, below the configured ${(config.conventionThreshold * 100).toFixed(0)}% threshold. Treat this as guidance, not a violation.` }]
          };
        }

        const proposedStyle = detectNamingStyle(name, config.namingExemptions);
        
        if (proposedStyle === "unknown") {
          return {
            content: [{ type: "text", text: `✅ Passed: '${name}' is treated as an exempt or framework-specific name, bypassing style checks.` }]
          };
        }

        if (proposedStyle === conv.dominantPattern) {
          return {
            content: [{ type: "text", text: `✅ Passed: '${name}' uses ${proposedStyle}, which matches the project's dominant ${type} convention (${(conv.confidence * 100).toFixed(0)}%).` }]
          };
        } else {
          return {
            content: [{ type: "text", text: `❌ Violation: '${name}' uses ${proposedStyle}. The project convention for ${type} is **${conv.dominantPattern}** (${(conv.confidence * 100).toFixed(0)}% adoption).\n\nPlease rename it to match the ${conv.dominantPattern} convention.` }]
          };
        }
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Tool error: ${err.message}` }] };
      }
    }
  );
}
