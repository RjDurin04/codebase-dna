import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Store } from "../store.js";

export function registerBoundariesTool(server: McpServer, store: Store): void {
  server.tool(
    "dna_boundaries",
    "Retrieve inferred architectural layers and allowed/forbidden imports.",
    {},
    async () => {
      try {
        const boundaries = store.getAllBoundaries();
        if (boundaries.length === 0) {
          return { content: [{ type: "text", text: "No boundaries found. Try running dna_scan." }] };
        }

        const text = boundaries
          .map(
            (b) =>
              `## Layer: ${b.layerName} (Directory: \`${b.directoryPattern}/\`)\n` +
              `- Files: ${b.fileCount}\n` +
              `- Source: ${b.source ?? "inferred"} (${Math.round((b.confidence ?? 0.5) * 100)}% confidence)\n` +
              `- Role: ${b.role ?? "unknown"}\n` +
              `- Observed imports: ${(b.observedImports ?? []).join(", ") || "none"}\n` +
              `- ✅ Allowed to import from: ${b.allowedImports.join(", ") || "none"}\n` +
              `- ❌ Forbidden to import from: ${b.forbiddenImports.join(", ") || "none"}`
          )
          .join("\n\n");

        return { content: [{ type: "text", text }] };
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Tool error: ${err.message}` }] };
      }
    }
  );
}
