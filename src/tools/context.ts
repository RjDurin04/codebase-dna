import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Store } from "../store.js";
import type { DnaConfig } from "../types.js";

export function registerContextTool(
  server: McpServer,
  store: Store,
  config: DnaConfig
): void {
  server.tool(
    "dna_context",
    "Get a high-level, agent-optimized summary of the entire codebase's conventions and rules. Call this before starting a major task.",
    {},
    async () => {
      try {
        const conventions = store.getAllConventions();
        const boundaries = store.getAllBoundaries();
        
        let text = `# Codebase DNA Context\n\n`;
        text += `This is the auto-discovered context for this project. Adhere strictly to these patterns.\n\n`;
        
        text += `## Conventions\n`;
        if (conventions.length === 0) {
          text += `No conventions discovered yet.\n`;
        } else {
          // Conventions are already filtered by threshold during resolveConventions(),
          // so all stored conventions meet the confidence bar — emit them all.
          for (const c of conventions) {
            text += `- **${c.name}**: Use \`${c.dominantPattern}\` (${Math.round(c.confidence*100)}% adherence)\n`;
          }
        }

        text += `\n## Architectural Boundaries\n`;
        if (boundaries.length === 0) {
          text += `No boundaries discovered yet.\n`;
        } else {
          for (const b of boundaries) {
            text += `- **${b.layerName}** (\`${b.directoryPattern}\`) → MAY import: [${b.allowedImports.join(", ")}] | MUST NOT import: [${b.forbiddenImports.join(", ")}]\n`;
          }
        }

        return { content: [{ type: "text", text }] };
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Tool error: ${err.message}` }] };
      }
    }
  );
}
