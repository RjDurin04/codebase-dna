import { expect, test, describe, beforeEach, afterEach } from "vitest";
import { Store } from "../store.js";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DnaConfig } from "../types.js";

const TEST_ROOT = join(process.cwd(), ".test-store-fixture");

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

describe("Store file tracking", () => {
  test("upsert and retrieve a file", () => {
    store.upsertFile({ path: "/a.ts", hash: "h1", language: "typescript", lastScanned: 1 });
    const f = store.getFile("/a.ts");
    expect(f).toBeDefined();
    expect(f!.hash).toBe("h1");
  });

  test("removeFile cascades to contracts and import edges", () => {
    store.upsertFile({ path: "/a.ts", hash: "h1", language: "typescript", lastScanned: 1 });
    store.upsertContract({
      filePath: "/a.ts", symbolName: "foo", symbolKind: "function",
      exported: true, params: [], returnType: null, throws: [],
      sideEffects: [], guards: [], signature: "foo()", hash: "x", lastUpdated: 1,
    });
    store.upsertImportEdge("/a.ts", "/b.ts", ["default"]);
    store.removeFile("/a.ts");
    expect(store.getFile("/a.ts")).toBeUndefined();
    expect(store.getContractsByFile("/a.ts")).toEqual([]);
    expect(store.getImportsFrom("/a.ts")).toEqual([]);
  });
});

describe("Store snapshots", () => {
  test("createSnapshot stores and retrieves filesJson", () => {
    const id = store.createSnapshot({
      createdAt: Date.now(), contractsHash: "c", conventionsHash: "v",
      boundariesHash: "b", contractsJson: "[]", conventionsJson: "[]",
      boundariesJson: "[]", importEdgesJson: "[]",
      filesJson: JSON.stringify(["/a.ts", "/b.ts"]),
      isBaseline: true,
    });
    const snap = store.getLatestSnapshot(true);
    expect(snap).toBeDefined();
    expect(JSON.parse(snap!.filesJson)).toEqual(["/a.ts", "/b.ts"]);
  });

  test("retention policy caps non-baseline snapshots at 10", () => {
    for (let i = 0; i < 15; i++) {
      store.createSnapshot({
        createdAt: Date.now() + i, contractsHash: `c${i}`, conventionsHash: "v",
        boundariesHash: "b", contractsJson: "[]", conventionsJson: "[]",
        boundariesJson: "[]", importEdgesJson: "[]", filesJson: "[]",
        isBaseline: false,
      });
    }
    // Should have at most 10 non-baseline snapshots after retention
    const snap = store.getLatestSnapshot(false);
    expect(snap).toBeDefined();
    const count = (store as any).db.prepare("SELECT COUNT(*) AS count FROM snapshots WHERE is_baseline = 0").get().count;
    expect(count).toBe(10);
  });

  test("retention policy caps baseline snapshots at 5 after insert", () => {
    for (let i = 0; i < 8; i++) {
      store.createSnapshot({
        createdAt: Date.now() + i, contractsHash: `c${i}`, conventionsHash: "v",
        boundariesHash: "b", contractsJson: "[]", conventionsJson: "[]",
        boundariesJson: "[]", importEdgesJson: "[]", filesJson: "[]",
        isBaseline: true,
      });
    }
    const count = (store as any).db.prepare("SELECT COUNT(*) AS count FROM snapshots WHERE is_baseline = 1").get().count;
    expect(count).toBe(5);
  });
});

describe("Store conventions", () => {
  test("upsert and clear conventions", () => {
    store.upsertConvention({
      category: "naming_files", name: "file_naming",
      dominantPattern: "kebab-case", confidence: 0.9,
      totalOccurrences: 50, examples: [], lastUpdated: 1,
    });
    expect(store.getAllConventions().length).toBe(1);
    store.clearConventions();
    expect(store.getAllConventions().length).toBe(0);
  });
});

describe("Store call graph", () => {
  test("upserts and queries call edges", () => {
    store.upsertCallEdge({
      callerFile: "/a.ts",
      callerSymbol: "handler",
      calleeName: "validate",
      calleeKind: "identifier",
      line: 3,
      confidence: 0.85,
      targetFile: "/validation.ts",
      targetSymbol: "validateInput",
      resolution: "import",
    });

    const callees = store.getCallees("handler");
    expect(callees.map(e => e.calleeName)).toContain("validate");
    expect(callees[0].targetSymbol).toBe("validateInput");
    expect(callees[0].resolution).toBe("import");
    expect(store.getCallers("validateInput").map(e => e.callerSymbol)).toContain("handler");
  });

  test("call edge cleanup follows file removal", () => {
    store.upsertFile({ path: "/a.ts", hash: "h1", language: "typescript", lastScanned: 1 });
    store.upsertCallEdge({
      callerFile: "/a.ts",
      callerSymbol: "handler",
      calleeName: "validate",
      calleeKind: "identifier",
      line: 3,
      confidence: 0.85,
    });

    store.removeFile("/a.ts");
    expect(store.getCallees("handler")).toEqual([]);
  });

  test("getCallers uses exact and leaf matches without substring false positives", () => {
    store.upsertCallEdge({
      callerFile: "/a.ts",
      callerSymbol: "handler",
      calleeName: "repo.find",
      calleeKind: "member",
      line: 3,
      confidence: 0.85,
      targetFile: "/repo.ts",
      targetSymbol: "UserRepo.find",
      resolution: "import",
    });
    store.upsertCallEdge({
      callerFile: "/b.ts",
      callerSymbol: "other",
      calleeName: "repo.refind",
      calleeKind: "member",
      line: 4,
      confidence: 0.85,
      targetFile: "/repo.ts",
      targetSymbol: "UserRepo.refind",
      resolution: "import",
    });

    expect(store.getCallers("find").map(e => e.callerSymbol)).toEqual(["handler"]);
    expect(store.getCallers("UserRepo.find").map(e => e.callerSymbol)).toEqual(["handler"]);
  });
});
