import { expect, test, describe, beforeEach, afterEach } from "vitest";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Store } from "../store.js";
import { generateDnaReport } from "../report.js";
import type { DnaConfig } from "../types.js";

const TEST_ROOT = join(process.cwd(), ".test-report-fixture");

function makeConfig(): DnaConfig {
  return {
    rootDir: TEST_ROOT,
    include: [], exclude: [],
    conventionThreshold: 0.75, maxDepth: 3, layerDepth: 2,
    permissiveScoreGap: 1,
    storeDir: join(TEST_ROOT, ".codebase-dna"),
    aliasPatterns: [], aliasSourceDirs: [],
    architectureMode: "strict", namingExemptions: [],
    conventionOverrides: [], boundaryRoleHints: {},
    boundaryOverrides: [], maxFileSize: 1_048_576,
  };
}

let store: Store;
let config: DnaConfig;

beforeEach(() => {
  config = makeConfig();
  store = new Store(config);
});

afterEach(() => {
  store.close();
  try { rmSync(TEST_ROOT, { recursive: true, force: true }); } catch { /* ok */ }
});

describe("generateDnaReport", () => {
  test("summarizes conventions, boundaries, contracts, and side effects", () => {
    store.upsertFile({ path: `${TEST_ROOT}/src/api.ts`, hash: "a", language: "typescript", lastScanned: 1 });
    store.upsertFile({ path: `${TEST_ROOT}/src/db.ts`, hash: "b", language: "typescript", lastScanned: 1 });
    store.upsertImportEdge(`${TEST_ROOT}/src/api.ts`, `${TEST_ROOT}/src/db.ts`, ["db"]);
    store.upsertConvention({
      category: "naming_functions",
      name: "Function naming",
      dominantPattern: "camelCase",
      confidence: 0.9,
      totalOccurrences: 10,
      examples: [],
      lastUpdated: 1,
    });
    store.upsertBoundary({
      layerName: "src",
      directoryPattern: "src",
      allowedImports: [],
      forbiddenImports: [],
      fileCount: 2,
      lastUpdated: 1,
    });
    store.upsertContract({
      filePath: `${TEST_ROOT}/src/api.ts`,
      symbolName: "getUser",
      symbolKind: "function",
      exported: true,
      params: [],
      returnType: "Promise<User>",
      throws: [],
      sideEffects: ["database"],
      guards: [],
      signature: "getUser(): Promise<User>",
      hash: "h1",
      confidence: 0.82,
      provenance: "heuristic",
      lastUpdated: 1,
    });

    const report = generateDnaReport(store, config);

    expect(report).toContain("# Codebase DNA Report");
    expect(report).toContain("static signal, not a proof of runtime behavior");
    expect(report).toContain("extracted heuristically from AST structure");
    expect(report).toContain("naming_functions");
    expect(report).toContain("getUser(): Promise<User>");
    expect(report).toContain("`database`");
  });
});
