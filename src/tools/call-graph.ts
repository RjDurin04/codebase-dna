import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { isAbsolute, resolve } from "node:path";
import type { Store } from "../store.js";
import type { CallEdge, DnaConfig } from "../types.js";
import { normalizePath } from "../utils.js";

function formatEdge(edge: CallEdge, config: DnaConfig): string {
  const file = normalizePath(edge.callerFile).startsWith(normalizePath(config.rootDir))
    ? normalizePath(edge.callerFile).slice(normalizePath(config.rootDir).replace(/\/+$/, "").length + 1)
    : edge.callerFile;
  const targetFile = edge.targetFile && normalizePath(edge.targetFile).startsWith(normalizePath(config.rootDir))
    ? normalizePath(edge.targetFile).slice(normalizePath(config.rootDir).replace(/\/+$/, "").length + 1)
    : edge.targetFile;
  const resolved = edge.targetSymbol
    ? ` => \`${edge.targetSymbol}\`${targetFile ? ` (${targetFile})` : ""}`
    : "";
  return `- \`${edge.callerSymbol}\` (${file}:${edge.line}) -> \`${edge.calleeName}\`${resolved} [${edge.calleeKind}, ${edge.resolution ?? "unresolved"}, ${Math.round(edge.confidence * 100)}%]`;
}

function resolveOptionalPath(filePath: string | undefined, config: DnaConfig): string | undefined {
  if (!filePath) return undefined;
  return normalizePath(isAbsolute(filePath) ? filePath : resolve(config.rootDir, filePath));
}

function isInsideRoot(absPath: string | undefined, config: DnaConfig): boolean {
  if (!absPath) return true;
  const normalizedRoot = normalizePath(config.rootDir).replace(/\/+$/, "");
  return absPath === normalizedRoot || absPath.startsWith(normalizedRoot + "/");
}

export function registerCallGraphTools(
  server: McpServer,
  store: Store,
  config: DnaConfig
): void {
  server.tool(
    "dna_callees",
    "List static calls made by a function or method.",
    {
      symbolName: z.string().describe("Caller function or method name, e.g. fullScan or Store.upsertFile"),
      filePath: z.string().optional().describe("Optional file path to disambiguate the caller"),
    },
    async ({ symbolName, filePath }) => {
      try {
        const absPath = resolveOptionalPath(filePath, config);
        if (!isInsideRoot(absPath, config)) {
          return { isError: true, content: [{ type: "text", text: "Path traversal rejected: resolved path escapes project root." }] };
        }
        const edges = store.getCallees(symbolName, absPath);
        if (edges.length === 0) {
          return { content: [{ type: "text", text: `No callees found for '${symbolName}'.` }] };
        }

        return {
          content: [{ type: "text", text: `## Callees for \`${symbolName}\`\n\n${edges.map((e) => formatEdge(e, config)).join("\n")}` }],
        };
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Tool error: ${err.message}` }] };
      }
    }
  );

  server.tool(
    "dna_callers",
    "List static callers of a function or method name.",
    {
      symbolName: z.string().describe("Callee name to search for, e.g. fullScan or registerScanTool"),
    },
    async ({ symbolName }) => {
      try {
        const edges = store.getCallers(symbolName);
        if (edges.length === 0) {
          return { content: [{ type: "text", text: `No callers found for '${symbolName}'.` }] };
        }

        return {
          content: [{ type: "text", text: `## Callers of \`${symbolName}\`\n\n${edges.map((e) => formatEdge(e, config)).join("\n")}` }],
        };
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Tool error: ${err.message}` }] };
      }
    }
  );

  server.tool(
    "dna_impact",
    "Estimate upstream impact by walking static callers of a symbol.",
    {
      symbolName: z.string().describe("Changed function or method name"),
      depth: z.number().int().min(1).max(5).optional().describe("Caller traversal depth. Default: 2."),
    },
    async ({ symbolName, depth = 2 }) => {
      try {
        const visitedSymbols = new Set<string>([symbolName]);
        const affectedFiles = new Set<string>();
        const lines: string[] = [];
        let frontier = [symbolName];

        for (let level = 1; level <= depth; level++) {
          const next: string[] = [];
          for (const target of frontier) {
            const callers = store.getCallers(target);
            for (const edge of callers) {
              affectedFiles.add(edge.callerFile);
              lines.push(`- depth ${level}: \`${edge.callerSymbol}\` calls \`${edge.calleeName}\` (${formatEdge(edge, config).slice(2)})`);
              if (!visitedSymbols.has(edge.callerSymbol)) {
                visitedSymbols.add(edge.callerSymbol);
                next.push(edge.callerSymbol);
              }
            }
          }
          frontier = next;
          if (frontier.length === 0) break;
        }

        if (lines.length === 0) {
          return { content: [{ type: "text", text: `No upstream callers found for '${symbolName}'.` }] };
        }

        const text =
          `## Impact for \`${symbolName}\`\n\n` +
          `Affected files: ${affectedFiles.size}\n\n` +
          lines.join("\n");
        return { content: [{ type: "text", text }] };
      } catch (err: any) {
        return { isError: true, content: [{ type: "text", text: `Tool error: ${err.message}` }] };
      }
    }
  );
}
