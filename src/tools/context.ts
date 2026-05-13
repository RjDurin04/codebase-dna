import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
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
        const files = store.getAllFiles();
        const latestFileScan = files.reduce((latest, file) => Math.max(latest, file.lastScanned), 0);

        let text = "# Codebase DNA Context\n\n";
        text += "This is the auto-discovered context for this project. Treat inferred architecture as advisory unless it is marked ENFORCED.\n\n";
        text += `Analysis freshness: ${latestFileScan > 0 ? new Date(latestFileScan).toISOString() : "no file-level scan recorded"}; conventions and inferred architecture refresh on full scans.\n\n`;

        text += "## Conventions\n";
        if (conventions.length === 0) {
          text += "No conventions discovered yet.\n";
        } else {
          // Conventions are already filtered by threshold during resolveConventions(),
          // so all stored conventions meet the confidence bar.
          for (const c of conventions) {
            text += `- **${c.name}**: Use \`${c.dominantPattern}\` (${Math.round(c.confidence * 100)}% adherence)\n`;
          }
        }

        text += "\n## Architectural Boundaries\n";
        if (boundaries.length === 0) {
          text += "No boundaries discovered yet.\n";
        } else {
          for (const b of boundaries) {
            const policyLabel = b.source === "override" ? "ENFORCED" : "ADVISORY";
            text += `- **${b.layerName}** (\`${b.directoryPattern}\`, ${policyLabel}, ${Math.round((b.confidence ?? 0.5) * 100)}% confidence) -> MAY import: [${b.allowedImports.join(", ")}] | SHOULD NOT import: [${b.forbiddenImports.join(", ")}]\n`;
          }
        }

        return { content: [{ type: "text", text }] };
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Tool error: ${err.message}` }] };
      }
    }
  );
}
