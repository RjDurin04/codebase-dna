import { describe, expect, test } from "vitest";
import { join } from "node:path";
import { registerBoundariesTool } from "../tools/boundaries.js";
import { registerCanImportTool } from "../tools/can-import.js";
import { registerCheckStyleTool } from "../tools/check-style.js";
import { registerConventionsTool } from "../tools/conventions.js";
import type { DnaConfig } from "../types.js";

function captureServer() {
  const handlers = new Map<string, (args: any) => Promise<any>>();
  return {
    handlers,
    server: {
      tool(name: string, _description: string, _schema: any, handler: (args: any) => Promise<any>) {
        handlers.set(name, handler);
      },
    } as any,
  };
}

function makeConfig(): DnaConfig {
  return {
    rootDir: join(process.cwd(), ".test-tool-handlers"),
    include: [],
    exclude: [],
    conventionThreshold: 0.75,
    maxDepth: 3,
    layerDepth: 2,
    permissiveScoreGap: 1,
    storeDir: ".codebase-dna",
    aliasPatterns: [],
    aliasSourceDirs: [],
    architectureMode: "strict",
    namingExemptions: ["index"],
    conventionOverrides: [],
    boundaryRoleHints: {},
    boundaryOverrides: [],
    maxFileSize: 1_048_576,
  };
}

describe("MCP tool handlers", () => {
  test("dna_conventions returns weak signal wording", async () => {
    const { server, handlers } = captureServer();
    registerConventionsTool(server, {
      getAllConventions: () => [{
        category: "naming_files",
        name: "File naming",
        dominantPattern: "kebab-case",
        confidence: 0.5,
        totalOccurrences: 10,
        examples: [],
        lastUpdated: 1,
      }],
    } as any);

    const result = await handlers.get("dna_conventions")!({});
    expect(result.content[0].text).toContain("weak signal");
  });

  test("dna_check_style treats weak conventions as guidance", async () => {
    const { server, handlers } = captureServer();
    registerCheckStyleTool(server, {
      getAllConventions: () => [{
        category: "naming_functions",
        name: "Function naming",
        dominantPattern: "camelCase",
        confidence: 0.5,
        totalOccurrences: 10,
        examples: [],
        lastUpdated: 1,
      }],
    } as any, makeConfig());

    const result = await handlers.get("dna_check_style")!({ name: "PascalName", type: "function" });
    expect(result.content[0].text).toContain("Treat this as guidance");
  });

  test("dna_can_import rejects paths outside the project root", async () => {
    const { server, handlers } = captureServer();
    registerCanImportTool(server, { getAllBoundaries: () => [] } as any, makeConfig());

    const result = await handlers.get("dna_can_import")!({
      fromFile: "../outside.ts",
      toFile: "src/inside.ts",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Path traversal rejected");
  });

  test("dna_boundaries reports empty stores clearly", async () => {
    const { server, handlers } = captureServer();
    registerBoundariesTool(server, { getAllBoundaries: () => [] } as any);

    const result = await handlers.get("dna_boundaries")!({});
    expect(result.content[0].text).toContain("No boundaries found");
  });
});
