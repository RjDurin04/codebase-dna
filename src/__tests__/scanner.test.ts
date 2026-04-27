import { expect, test, describe, beforeEach, afterEach } from "vitest";
import { resolveImportPath, clearImportCaches } from "../scanner.js";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const TEST_ROOT = join(process.cwd(), ".test-scanner-fixture");

function setup(files: Record<string, string>) {
  mkdirSync(TEST_ROOT, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(TEST_ROOT, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
}

beforeEach(() => {
  clearImportCaches();
});

afterEach(() => {
  try { rmSync(TEST_ROOT, { recursive: true, force: true }); } catch { /* ok */ }
});

describe("resolveImportPath", () => {
  test("resolves relative imports", () => {
    setup({ "src/a.ts": "", "src/b.ts": "" });
    const from = join(TEST_ROOT, "src/a.ts");
    const result = resolveImportPath(from, "./b", TEST_ROOT);
    expect(result).toContain("b.ts");
  });

  test("resolves relative imports with .js extension (Node16 ESM)", () => {
    setup({ "src/a.ts": "", "src/b.ts": "" });
    const from = join(TEST_ROOT, "src/a.ts");
    const result = resolveImportPath(from, "./b.js", TEST_ROOT);
    expect(result).toContain("b.ts");
  });

  test("resolves index file imports", () => {
    setup({ "src/a.ts": "", "src/utils/index.ts": "" });
    const from = join(TEST_ROOT, "src/a.ts");
    const result = resolveImportPath(from, "./utils", TEST_ROOT);
    expect(result).toContain("index.ts");
  });

  test("resolves alias imports (@/)", () => {
    setup({ "src/a.ts": "", "src/utils/helper.ts": "" });
    const from = join(TEST_ROOT, "src/a.ts");
    const result = resolveImportPath(from, "@/utils/helper", TEST_ROOT, ["@/"], [".", "src"]);
    expect(result).toContain("helper.ts");
  });

  test("returns null for unresolvable imports", () => {
    setup({ "src/a.ts": "" });
    const from = join(TEST_ROOT, "src/a.ts");
    const result = resolveImportPath(from, "./nonexistent", TEST_ROOT);
    expect(result).toBeNull();
  });

  test("does not double-append .ts extension", () => {
    setup({ "src/a.ts": "", "src/b.ts": "" });
    const from = join(TEST_ROOT, "src/a.ts");
    const result = resolveImportPath(from, "./b.ts", TEST_ROOT);
    expect(result).not.toContain(".ts.ts");
    expect(result).toContain("b.ts");
  });

  test("resolves tsconfig paths when tsconfig.json exists", () => {
    setup({
      "src/a.ts": "",
      "src/lib/deep.ts": "",
      "tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@lib/*": ["src/lib/*"] } }
      }),
    });
    const from = join(TEST_ROOT, "src/a.ts");
    const result = resolveImportPath(from, "@lib/deep", TEST_ROOT);
    expect(result).toContain("deep.ts");
  });
});
