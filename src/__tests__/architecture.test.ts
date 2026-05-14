import { expect, test, describe, beforeEach, afterEach } from "vitest";
import { Store } from "../store.js";
import { analyzeArchitecture, applyBoundaryOverrides, checkImportAllowed, suggestBoundaryOverrides } from "../analyzers/architecture.js";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DnaConfig, ArchBoundary } from "../types.js";

const TEST_ROOT = join(process.cwd(), ".test-arch-fixture");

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

beforeEach(() => { store = new Store(makeConfig()); });
afterEach(() => {
  store.close();
  try { rmSync(TEST_ROOT, { recursive: true, force: true }); } catch { /* ok */ }
});

describe("analyzeArchitecture", () => {
  test("infers boundaries from import flow", () => {
    // Setup: src/utils is imported by src/services, which is imported by src/routes
    store.upsertFile({ path: `${TEST_ROOT}/src/utils/hash.ts`, hash: "a", language: "typescript", lastScanned: 1 });
    store.upsertFile({ path: `${TEST_ROOT}/src/services/user.ts`, hash: "b", language: "typescript", lastScanned: 1 });
    store.upsertFile({ path: `${TEST_ROOT}/src/routes/api.ts`, hash: "c", language: "typescript", lastScanned: 1 });

    store.upsertImportEdge(`${TEST_ROOT}/src/services/user.ts`, `${TEST_ROOT}/src/utils/hash.ts`, ["hash"]);
    store.upsertImportEdge(`${TEST_ROOT}/src/routes/api.ts`, `${TEST_ROOT}/src/services/user.ts`, ["UserService"]);

    const boundaries = analyzeArchitecture(store, TEST_ROOT, 2, "strict");

    expect(boundaries.length).toBeGreaterThanOrEqual(3);

    // utils should be a foundation layer (high score: imported by many, imports few)
    const utilsBoundary = boundaries.find(b => b.directoryPattern === "src/utils");
    expect(utilsBoundary).toBeDefined();

    // routes should be a consumer layer (low score: imports many, imported by few)
    const routesBoundary = boundaries.find(b => b.directoryPattern === "src/routes");
    expect(routesBoundary).toBeDefined();

    // routes should NOT be allowed to import from a consumer perspective
    // utils should be in routes' allowedImports since it's a foundation
    expect(routesBoundary!.allowedImports).toContain("src/utils");
  });

  test("returns empty boundaries for empty codebase", () => {
    const boundaries = analyzeArchitecture(store, TEST_ROOT, 2, "strict");
    expect(boundaries).toEqual([]);
  });

  test("handles single-directory codebase", () => {
    store.upsertFile({ path: `${TEST_ROOT}/src/a.ts`, hash: "a", language: "typescript", lastScanned: 1 });
    store.upsertFile({ path: `${TEST_ROOT}/src/b.ts`, hash: "b", language: "typescript", lastScanned: 1 });

    const boundaries = analyzeArchitecture(store, TEST_ROOT, 1, "strict");
    // All files in same directory — only one boundary
    expect(boundaries.length).toBe(1);
    expect(boundaries[0].forbiddenImports).toEqual([]);
  });

  test("permissive mode allows peer-layer imports", () => {
    store.upsertFile({ path: `${TEST_ROOT}/src/a/x.ts`, hash: "a", language: "typescript", lastScanned: 1 });
    store.upsertFile({ path: `${TEST_ROOT}/src/b/y.ts`, hash: "b", language: "typescript", lastScanned: 1 });
    store.upsertFile({ path: `${TEST_ROOT}/src/c/z.ts`, hash: "c", language: "typescript", lastScanned: 1 });

    // a imports b, b imports c (linear chain)
    store.upsertImportEdge(`${TEST_ROOT}/src/a/x.ts`, `${TEST_ROOT}/src/b/y.ts`, ["y"]);
    store.upsertImportEdge(`${TEST_ROOT}/src/b/y.ts`, `${TEST_ROOT}/src/c/z.ts`, ["z"]);

    const strict = analyzeArchitecture(store, TEST_ROOT, 2, "strict");
    const permissive = analyzeArchitecture(store, TEST_ROOT, 2, "permissive");

    // Permissive mode should have more allowedImports than strict
    const strictAllowed = strict.reduce((sum, b) => sum + b.allowedImports.length, 0);
    const permissiveAllowed = permissive.reduce((sum, b) => sum + b.allowedImports.length, 0);
    expect(permissiveAllowed).toBeGreaterThanOrEqual(strictAllowed);
  });

  test("keeps observed imports allowed in inferred architecture", () => {
    store.upsertFile({ path: `${TEST_ROOT}/src/core/index.ts`, hash: "a", language: "typescript", lastScanned: 1 });
    store.upsertFile({ path: `${TEST_ROOT}/src/feature/use-case.ts`, hash: "b", language: "typescript", lastScanned: 1 });
    store.upsertFile({ path: `${TEST_ROOT}/src/routes/api.ts`, hash: "c", language: "typescript", lastScanned: 1 });
    store.upsertFile({ path: `${TEST_ROOT}/src/services/user.ts`, hash: "d", language: "typescript", lastScanned: 1 });
    store.upsertFile({ path: `${TEST_ROOT}/src/tools/scan.ts`, hash: "e", language: "typescript", lastScanned: 1 });

    store.upsertImportEdge(`${TEST_ROOT}/src/routes/api.ts`, `${TEST_ROOT}/src/core/index.ts`, ["core"]);
    store.upsertImportEdge(`${TEST_ROOT}/src/services/user.ts`, `${TEST_ROOT}/src/core/index.ts`, ["core"]);
    store.upsertImportEdge(`${TEST_ROOT}/src/tools/scan.ts`, `${TEST_ROOT}/src/core/index.ts`, ["core"]);
    store.upsertImportEdge(`${TEST_ROOT}/src/core/index.ts`, `${TEST_ROOT}/src/feature/use-case.ts`, ["feature"]);

    const boundaries = analyzeArchitecture(store, TEST_ROOT, 2, "strict");
    const coreBoundary = boundaries.find(b => b.directoryPattern === "src/core");

    expect(coreBoundary).toBeDefined();
    expect(coreBoundary!.observedImports).toContain("src/feature");
    expect(coreBoundary!.allowedImports).toContain("src/feature");
    expect(coreBoundary!.forbiddenImports).not.toContain("src/feature");
  });
});

describe("applyBoundaryOverrides", () => {
  test("overrides replace inferred rules", () => {
    const inferred: ArchBoundary[] = [{
      layerName: "src/routes",
      directoryPattern: "src/routes",
      allowedImports: ["src/services", "src/utils"],
      forbiddenImports: [],
      fileCount: 3,
      lastUpdated: 1,
    }];

    const result = applyBoundaryOverrides(inferred, [
      { layer: "src/routes", allowedImports: ["src/services"], forbiddenImports: ["src/utils"] },
    ]);

    expect(result[0].allowedImports).toEqual(["src/services"]);
    expect(result[0].forbiddenImports).toEqual(["src/utils"]);
  });

  test("leaves non-overridden boundaries unchanged", () => {
    const inferred: ArchBoundary[] = [
      { layerName: "src/utils", directoryPattern: "src/utils", allowedImports: [], forbiddenImports: [], fileCount: 5, lastUpdated: 1 },
      { layerName: "src/routes", directoryPattern: "src/routes", allowedImports: ["src/services"], forbiddenImports: [], fileCount: 3, lastUpdated: 1 },
    ];

    const result = applyBoundaryOverrides(inferred, [
      { layer: "src/routes", allowedImports: ["src/services", "src/utils"] },
    ]);

    // src/utils should be unchanged
    expect(result[0].allowedImports).toEqual([]);
    // src/routes should be overridden
    expect(result[1].allowedImports).toEqual(["src/services", "src/utils"]);
  });

  test("returns inferred boundaries when no overrides provided", () => {
    const inferred: ArchBoundary[] = [{
      layerName: "src/utils", directoryPattern: "src/utils",
      allowedImports: [], forbiddenImports: [], fileCount: 5, lastUpdated: 1,
    }];

    expect(applyBoundaryOverrides(inferred, [])).toEqual(inferred);
  });
});

describe("suggestBoundaryOverrides", () => {
  test("returns copyable overrides with advisory metadata", () => {
    const suggestion = suggestBoundaryOverrides([
      {
        layerName: "src/routes",
        directoryPattern: "src/routes",
        allowedImports: ["src/services"],
        forbiddenImports: ["src/db"],
        observedImports: ["src/services"],
        source: "inferred",
        confidence: 0.72,
        fileCount: 2,
        lastUpdated: 1,
      },
    ]);

    expect(suggestion.note).toContain("never become enforced automatically");
    expect(suggestion.boundaryOverrides).toEqual([
      {
        layer: "src/routes",
        allowedImports: ["src/services"],
        forbiddenImports: ["src/db"],
      },
    ]);
    expect(suggestion.suggestionMetadata[0]).toMatchObject({
      layer: "src/routes",
      confidence: "medium",
    });
  });
});

describe("checkImportAllowed", () => {
  const boundaries: ArchBoundary[] = [
    {
      layerName: "src/routes", directoryPattern: "src/routes",
      allowedImports: ["src/services", "src/utils"], forbiddenImports: ["src/db"],
      source: "override", confidence: 1,
      fileCount: 3, lastUpdated: 1,
    },
    {
      layerName: "src/services", directoryPattern: "src/services",
      allowedImports: ["src/utils", "src/db"], forbiddenImports: ["src/routes"],
      source: "override", confidence: 1,
      fileCount: 4, lastUpdated: 1,
    },
  ];

  test("allows valid imports", () => {
    const result = checkImportAllowed(boundaries, "/p/src/routes/api.ts", "/p/src/services/user.ts", "/p", 2);
    expect(result.allowed).toBe(true);
  });

  test("rejects forbidden imports in strict mode", () => {
    const result = checkImportAllowed(boundaries, "/p/src/routes/api.ts", "/p/src/db/conn.ts", "/p", 2, "strict");
    expect(result.allowed).toBe(false);
    expect(result.severity).toBe("error");
  });

  test("reports warning for forbidden imports in permissive mode", () => {
    const result = checkImportAllowed(boundaries, "/p/src/routes/api.ts", "/p/src/db/conn.ts", "/p", 2, "permissive");
    expect(result.allowed).toBe(false);
    expect(result.severity).toBe("warning");
  });

  test("allows same-directory imports", () => {
    const result = checkImportAllowed(boundaries, "/p/src/routes/a.ts", "/p/src/routes/b.ts", "/p", 2);
    expect(result.allowed).toBe(true);
    expect(result.reason).toContain("Same directory");
  });

  test("allows imports from untracked directories", () => {
    const result = checkImportAllowed(boundaries, "/p/src/unknown/a.ts", "/p/src/utils/b.ts", "/p", 2);
    expect(result.allowed).toBe(true);
    expect(result.severity).toBe("warning");
  });

  test("provides suggestions for forbidden imports", () => {
    const result = checkImportAllowed(boundaries, "/p/src/routes/api.ts", "/p/src/db/conn.ts", "/p", 2);
    expect(result.suggestion).toBeDefined();
    expect(result.suggestion).toContain("src/services");
  });

  test("treats inferred forbidden imports as advisory", () => {
    const inferred: ArchBoundary[] = [{
      layerName: "src/routes", directoryPattern: "src/routes",
      allowedImports: ["src/services"], forbiddenImports: ["src/db"],
      source: "inferred", confidence: 0.7,
      fileCount: 3, lastUpdated: 1,
    }];

    const result = checkImportAllowed(inferred, "/p/src/routes/api.ts", "/p/src/db/conn.ts", "/p", 2);
    expect(result.allowed).toBe(true);
    expect(result.severity).toBe("warning");
    expect(result.reason).toContain("Advisory inferred boundary");
  });
});
