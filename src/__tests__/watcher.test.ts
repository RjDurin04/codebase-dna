import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Watcher } from "../watcher.js";
import { fullScan, scanFileStaticSignals } from "../scanner.js";
import type { DnaConfig } from "../types.js";

const mocks = vi.hoisted(() => ({
  fullScan: vi.fn(async () => ({
    filesDiscovered: 0,
    filesScanned: 0,
    filesSkipped: 0,
    oversizedFilesSkipped: 0,
    conventionsFound: 0,
    boundariesFound: 0,
    contractsFound: 0,
    callEdgesFound: 0,
    resolvedCallEdgesFound: 0,
    externalCallEdgesFound: 0,
    durationMs: 0,
  })),
  scanFileStaticSignals: vi.fn(() => ({
    filePath: "",
    contractsFound: 0,
    importEdgesFound: 0,
    callEdgesFound: 0,
    skipped: false,
    reason: undefined as string | undefined,
  })),
}));

vi.mock("../scanner.js", () => mocks);

const TEST_ROOT = join(process.cwd(), ".test-watcher-fixture");

function makeConfig(): DnaConfig {
  return {
    rootDir: TEST_ROOT,
    include: ["src/**/*.ts"],
    exclude: ["**/.codebase-dna/**"],
    conventionThreshold: 0.75,
    maxDepth: 3,
    layerDepth: 2,
    permissiveScoreGap: 1,
    storeDir: join(TEST_ROOT, ".codebase-dna"),
    aliasPatterns: [],
    aliasSourceDirs: [],
    architectureMode: "strict",
    namingExemptions: [],
    conventionOverrides: [],
    boundaryRoleHints: {},
    boundaryOverrides: [],
    maxFileSize: 1_048_576,
  };
}

function makeWatcher(store: { removeFile: ReturnType<typeof vi.fn> }) {
  const watcher = new Watcher(makeConfig(), store as any);
  (watcher as any).incrementalDebounceMs = 1;
  (watcher as any).fullRefreshDebounceMs = 1;
  return watcher;
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.fullScan.mockClear();
  mocks.scanFileStaticSignals.mockClear();
  mkdirSync(join(TEST_ROOT, "src"), { recursive: true });
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(TEST_ROOT, { recursive: true, force: true });
});

describe("Watcher incremental refresh", () => {
  test("ordinary file changes update file-level signals without a full scan", async () => {
    const filePath = join(TEST_ROOT, "src/service.ts");
    writeFileSync(filePath, "export const ok = true;");
    const store = { removeFile: vi.fn() };
    const watcher = makeWatcher(store);

    (watcher as any).handleFileChange(filePath);
    await vi.advanceTimersByTimeAsync(2);

    expect(scanFileStaticSignals).toHaveBeenCalledOnce();
    expect(fullScan).not.toHaveBeenCalled();
  });

  test("removed files clear stale data and schedule a project-wide refresh", async () => {
    const filePath = join(TEST_ROOT, "src/deleted.ts");
    const store = { removeFile: vi.fn() };
    const watcher = makeWatcher(store);

    (watcher as any).handleFileRemove(filePath);
    await vi.advanceTimersByTimeAsync(4);

    expect(store.removeFile).toHaveBeenCalledOnce();
    expect(fullScan).toHaveBeenCalledOnce();
  });

  test("skipped incremental scans schedule a full refresh", async () => {
    mocks.scanFileStaticSignals.mockReturnValueOnce({
      filePath: "",
      contractsFound: 0,
      importEdgesFound: 0,
      callEdgesFound: 0,
      skipped: true,
      reason: "file exceeds maxFileSize",
    });
    const filePath = join(TEST_ROOT, "src/huge.ts");
    writeFileSync(filePath, "export const huge = true;");
    const store = { removeFile: vi.fn() };
    const watcher = makeWatcher(store);

    (watcher as any).handleFileChange(filePath);
    await vi.advanceTimersByTimeAsync(4);

    expect(scanFileStaticSignals).toHaveBeenCalledOnce();
    expect(fullScan).toHaveBeenCalledOnce();
  });
});
