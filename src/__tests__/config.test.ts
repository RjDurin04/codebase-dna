import { expect, test, describe, beforeEach, afterEach } from "vitest";
import { loadConfig, getDefaultConfigContent } from "../config.js";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, isAbsolute } from "node:path";

const TEST_ROOT = join(process.cwd(), ".test-config-fixture");

beforeEach(() => { mkdirSync(TEST_ROOT, { recursive: true }); });
afterEach(() => {
  try { rmSync(TEST_ROOT, { recursive: true, force: true }); } catch { /* ok */ }
});

describe("loadConfig", () => {
  test("returns defaults when no config file exists", () => {
    const config = loadConfig(TEST_ROOT);
    expect(config.conventionThreshold).toBe(0.75);
    expect(config.maxDepth).toBe(3);
    expect(config.layerDepth).toBe(2);
    expect(config.permissiveScoreGap).toBe(1);
    expect(config.architectureMode).toBe("strict");
    expect(config.conventionOverrides).toEqual([]);
    expect(config.boundaryRoleHints).toEqual({});
    expect(config.maxFileSize).toBe(1_048_576);
    expect(config.include.some(pattern => pattern.includes("php"))).toBe(true);
    expect(config.exclude).toContain("**/vendor/**");
  });

  test("merges user config with defaults", () => {
    writeFileSync(
      join(TEST_ROOT, "codebase-dna.config.json"),
      JSON.stringify({ conventionThreshold: 0.5, architectureMode: "permissive" })
    );
    const config = loadConfig(TEST_ROOT);
    expect(config.conventionThreshold).toBe(0.5);
    expect(config.architectureMode).toBe("permissive");
    // Non-overridden fields should retain defaults
    expect(config.maxDepth).toBe(3);
    expect(config.layerDepth).toBe(2);
  });

  test("uses maxDepth as a backwards-compatible layerDepth alias", () => {
    writeFileSync(
      join(TEST_ROOT, "codebase-dna.config.json"),
      JSON.stringify({ maxDepth: 4 })
    );
    const config = loadConfig(TEST_ROOT);
    expect(config.layerDepth).toBe(4);
  });

  test("resolves rootDir to absolute path", () => {
    const config = loadConfig(TEST_ROOT);
    expect(isAbsolute(config.rootDir)).toBe(true);
  });

  test("handles malformed config file gracefully", () => {
    writeFileSync(
      join(TEST_ROOT, "codebase-dna.config.json"),
      "NOT VALID JSON {{{"
    );
    // Should not throw — falls back to defaults
    const config = loadConfig(TEST_ROOT);
    expect(config.conventionThreshold).toBe(0.75);
  });

  test("rejects invalid field values via Zod", () => {
    writeFileSync(
      join(TEST_ROOT, "codebase-dna.config.json"),
      JSON.stringify({ conventionThreshold: 5.0 }) // must be 0-1
    );
    // Should fall back to defaults because Zod rejects the value
    const config = loadConfig(TEST_ROOT);
    expect(config.conventionThreshold).toBe(0.75);
  });

  test("applies boundaryOverrides from config", () => {
    writeFileSync(
      join(TEST_ROOT, "codebase-dna.config.json"),
      JSON.stringify({
        boundaryOverrides: [
          { layer: "src/routes", allowedImports: ["src/services"], forbiddenImports: ["src/db"] }
        ]
      })
    );
    const config = loadConfig(TEST_ROOT);
    expect(config.boundaryOverrides.length).toBe(1);
    expect(config.boundaryOverrides[0].layer).toBe("src/routes");
  });
});

describe("getDefaultConfigContent", () => {
  test("returns valid JSON", () => {
    const content = getDefaultConfigContent();
    const parsed = JSON.parse(content);
    expect(parsed.storeDir).toBe(".codebase-dna");
    expect(parsed.conventionThreshold).toBeDefined();
  });

  test("does not include rootDir (it is derived at runtime)", () => {
    const content = getDefaultConfigContent();
    const parsed = JSON.parse(content);
    expect(parsed.rootDir).toBeUndefined();
  });

  test("only includes commonly-customized fields", () => {
    const content = getDefaultConfigContent();
    const parsed = JSON.parse(content);
    // Should NOT include advanced fields that confuse first-time users
    expect(parsed.aliasPatterns).toBeUndefined();
    expect(parsed.aliasSourceDirs).toBeUndefined();
    expect(parsed.namingExemptions).toBeUndefined();
    expect(parsed.boundaryOverrides).toBeUndefined();
    expect(parsed.maxDepth).toBeUndefined();
  });
});
