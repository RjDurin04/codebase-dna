import { expect, test, describe, beforeEach, afterEach } from "vitest";
import { Store } from "../store.js";
import { verifyAgainstSnapshot } from "../tools/verify.js";
import { hash } from "../utils.js";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DnaConfig, BehavioralContract } from "../types.js";

const TEST_ROOT = join(process.cwd(), ".test-verify-fixture");

function makeConfig(): DnaConfig {
  return {
    rootDir: TEST_ROOT,
    include: [], exclude: [],
    conventionThreshold: 0.75, maxDepth: 3, layerDepth: 2,
    permissiveScoreGap: 1,
    storeDir: join(TEST_ROOT, ".codebase-dna"),
    aliasPatterns: [], aliasSourceDirs: [],
    architectureMode: "strict", namingExemptions: ["index"],
    conventionOverrides: [], boundaryRoleHints: {},
    boundaryOverrides: [], maxFileSize: 1_048_576,
  };
}

function makeContract(overrides: Partial<BehavioralContract> = {}): BehavioralContract {
  return {
    filePath: "/project/src/service.ts",
    symbolName: "doWork",
    symbolKind: "function",
    exported: true,
    params: [{ name: "input", type: "string", optional: false, defaultValue: null }],
    returnType: "Promise<void>",
    throws: ["Error"],
    sideEffects: [],
    guards: ["!input"],
    signature: "async doWork(input: string): Promise<void>",
    hash: "abc123",
    lastUpdated: Date.now(),
    ...overrides,
  };
}

/** Helper: create a snapshot from the current store state */
function createSnapshot(store: Store, isBaseline: boolean = true): void {
  const contracts = store.getAllContracts();
  const conventions = store.getAllConventions();
  const boundaries = store.getAllBoundaries();
  const edges = store.getAllImportEdges();
  const files = store.getAllFiles();

  store.createSnapshot({
    createdAt: Date.now(),
    contractsHash: hash(JSON.stringify(contracts.map(c => c.hash))),
    conventionsHash: hash(JSON.stringify(conventions.map(c => ({ ...c, id: 0, lastUpdated: 0 })))),
    boundariesHash: hash(JSON.stringify(boundaries.map(b => ({ ...b, id: 0, lastUpdated: 0 })))),
    contractsJson: JSON.stringify(contracts),
    conventionsJson: JSON.stringify(conventions),
    boundariesJson: JSON.stringify(boundaries),
    importEdgesJson: JSON.stringify(edges),
    filesJson: JSON.stringify(files.map(f => f.path)),
    isBaseline,
  });
}

let store: Store;

beforeEach(() => { store = new Store(makeConfig()); });
afterEach(() => {
  store.close();
  try { rmSync(TEST_ROOT, { recursive: true, force: true }); } catch { /* ok */ }
});

describe("verifyAgainstSnapshot", () => {
  test("returns noSnapshot when no snapshot exists", () => {
    const result = verifyAgainstSnapshot(store, makeConfig());
    expect(result.noSnapshot).toBe(true);
    expect(result.passed).toBe(true);
  });

  test("returns passed when nothing changed since snapshot", () => {
    const contract = makeContract();
    store.upsertContract(contract);
    createSnapshot(store);

    const result = verifyAgainstSnapshot(store, makeConfig());
    expect(result.passed).toBe(true);
    expect(result.noSnapshot).toBe(false);
    expect(result.lines).toHaveLength(0);
  });

  test("detects contract violations (return type change)", () => {
    const contract = makeContract({ hash: "h1" });
    store.upsertContract(contract);
    createSnapshot(store);

    // Modify the contract
    store.clearContractsForFile(contract.filePath);
    store.upsertContract(makeContract({ hash: "h2", returnType: "string" }));

    const result = verifyAgainstSnapshot(store, makeConfig());
    expect(result.passed).toBe(false);
    expect(result.lines.some(l => l.includes("return_type_changed"))).toBe(true);
  });

  test("defaults to explicit baseline instead of latest non-baseline snapshot", () => {
    const contract = makeContract({ hash: "h1" });
    store.upsertContract(contract);
    createSnapshot(store, true);

    store.clearContractsForFile(contract.filePath);
    store.upsertContract(makeContract({ hash: "h2", returnType: "string" }));
    createSnapshot(store, false);

    const baselineResult = verifyAgainstSnapshot(store, makeConfig());
    expect(baselineResult.passed).toBe(false);
    expect(baselineResult.lines.some(l => l.includes("return_type_changed"))).toBe(true);

    const latestSnapshotResult = verifyAgainstSnapshot(store, makeConfig(), false);
    expect(latestSnapshotResult.passed).toBe(true);
  });

  test("detects removed exported symbol", () => {
    const contract = makeContract({ hash: "h1", exported: true });
    store.upsertContract(contract);
    createSnapshot(store);

    // Remove the contract
    store.clearContractsForFile(contract.filePath);

    const result = verifyAgainstSnapshot(store, makeConfig());
    expect(result.passed).toBe(false);
    expect(result.lines.some(l => l.includes("symbol_removed"))).toBe(true);
  });

  test("detects naming violation on new function", () => {
    // Create a baseline with a naming convention
    store.upsertConvention({
      category: "naming_functions", name: "Function naming",
      dominantPattern: "camelCase", confidence: 0.9,
      totalOccurrences: 50, examples: [], lastUpdated: 1,
    });
    createSnapshot(store);

    // Add a new contract with wrong naming
    store.upsertContract(makeContract({
      symbolName: "BadPascalName",
      symbolKind: "function",
      hash: "new1",
    }));

    const result = verifyAgainstSnapshot(store, makeConfig());
    expect(result.passed).toBe(false);
    expect(result.lines.some(l => l.includes("Naming Violation"))).toBe(true);
  });

  test("skips naming check for symbols that existed in snapshot", () => {
    const contract = makeContract({ symbolName: "BadPascalName", hash: "h1" });
    store.upsertContract(contract);
    store.upsertConvention({
      category: "naming_functions", name: "Function naming",
      dominantPattern: "camelCase", confidence: 0.9,
      totalOccurrences: 50, examples: [], lastUpdated: 1,
    });
    createSnapshot(store);

    // The same contract still exists — should NOT trigger naming violation
    const result = verifyAgainstSnapshot(store, makeConfig());
    expect(result.passed).toBe(true);
  });

  test("detects convention drift", () => {
    store.upsertConvention({
      category: "naming_files", name: "File naming",
      dominantPattern: "kebab-case", confidence: 0.9,
      totalOccurrences: 50, examples: [], lastUpdated: 1,
    });
    createSnapshot(store);

    // Change the convention
    store.clearConventions();
    store.upsertConvention({
      category: "naming_files", name: "File naming",
      dominantPattern: "camelCase", confidence: 0.85,
      totalOccurrences: 60, examples: [], lastUpdated: 2,
    });

    const result = verifyAgainstSnapshot(store, makeConfig());
    expect(result.passed).toBe(false);
    expect(result.lines.some(l => l.includes("Convention Drift"))).toBe(true);
  });

  test("detects new file naming violation", () => {
    store.upsertConvention({
      category: "naming_files", name: "File naming",
      dominantPattern: "kebab-case", confidence: 0.9,
      totalOccurrences: 50, examples: [], lastUpdated: 1,
    });
    store.upsertFile({ path: "/project/src/old-file.ts", hash: "h1", language: "typescript", lastScanned: 1 });
    createSnapshot(store);

    // Add a new file with wrong naming
    store.upsertFile({ path: "/project/src/BadFile.ts", hash: "h2", language: "typescript", lastScanned: 2 });

    const result = verifyAgainstSnapshot(store, makeConfig());
    expect(result.passed).toBe(false);
    expect(result.lines.some(l => l.includes("Naming Violation") && l.includes("BadFile"))).toBe(true);
  });

  test("handles corrupt snapshot data gracefully", () => {
    // Manually insert a snapshot with invalid JSON
    store.createSnapshot({
      createdAt: Date.now(),
      contractsHash: "x", conventionsHash: "x", boundariesHash: "x",
      contractsJson: "NOT VALID JSON",
      conventionsJson: "[]", boundariesJson: "[]",
      importEdgesJson: "[]", filesJson: "[]",
      isBaseline: true,
    });

    const result = verifyAgainstSnapshot(store, makeConfig());
    expect(result.corruptSnapshot).toBe(true);
    expect(result.passed).toBe(false);
  });
});
