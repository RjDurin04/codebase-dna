import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { resolve, isAbsolute } from "node:path";
import type { Store } from "../store.js";
import type { DnaConfig } from "../types.js";
import { checkImportAllowed } from "../analyzers/architecture.js";
import { normalizePath } from "../utils.js";

export function registerCanImportTool(
  server: McpServer,
  store: Store,
  config: DnaConfig
): void {
  server.tool(
    "dna_can_import",
    "Check if file A is architecturally allowed to import file B.",
    {
      fromFile: z.string().describe("The file making the import"),
      toFile: z.string().describe("The file being imported"),
    },
    async ({ fromFile, toFile }) => {
      try {
        const absFrom = normalizePath(isAbsolute(fromFile) ? fromFile : resolve(config.rootDir, fromFile));
        const absTo = normalizePath(isAbsolute(toFile) ? toFile : resolve(config.rootDir, toFile));

        // Path traversal guard — ensure resolved paths stay within the project root.
        // Use exact-match OR prefix+separator to prevent both prefix collisions
        // (e.g. /project-evil matching /project) and root-path rejection.
        const normalizedRoot = normalizePath(config.rootDir).replace(/\/+$/, "");
        const isInsideRoot = (p: string) => p === normalizedRoot || p.startsWith(normalizedRoot + "/");
        if (!isInsideRoot(absFrom) || !isInsideRoot(absTo)) {
          return { isError: true, content: [{ type: "text", text: "Path traversal rejected: resolved path escapes project root." }] };
        }

        const boundaries = store.getAllBoundaries();
        const result = checkImportAllowed(boundaries, absFrom, absTo, config.rootDir, config.layerDepth, config.architectureMode);

        if (result.allowed && result.severity === "warning") {
          return {
            content: [{ type: "text", text: `Advisory warning\nReason: ${result.reason}\nSuggestion: ${result.suggestion ?? "None"}` }],
          };
        }

        if (result.allowed) {
          return { content: [{ type: "text", text: `✅ Allowed\nReason: ${result.reason}` }] };
        } else {
          const severityLabel = result.severity === "error" ? "❌ Forbidden" : "⚠️ Warning";
          return {
            content: [
              {
                type: "text",
                text: `${severityLabel}\nReason: ${result.reason}\nSuggestion: ${result.suggestion ?? "None"}`,
              },
            ],
          };
        }
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Tool error: ${err.message}` }] };
      }
    }
  );
}
