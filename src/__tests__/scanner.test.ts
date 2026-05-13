import { expect, test, describe, beforeEach, afterEach } from "vitest";
import { resolveImportPath, clearImportCaches, fullScan } from "../scanner.js";
import { Store } from "../store.js";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DnaConfig } from "../types.js";

const TEST_ROOT = join(process.cwd(), ".test-scanner-fixture");

function setup(files: Record<string, string>) {
  mkdirSync(TEST_ROOT, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(TEST_ROOT, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
}

function makePhpConfig(): DnaConfig {
  return {
    rootDir: TEST_ROOT,
    include: ["**/*.php"],
    exclude: ["**/.codebase-dna/**", "**/vendor/**"],
    conventionThreshold: 0.5,
    maxDepth: 3,
    layerDepth: 2,
    storeDir: join(TEST_ROOT, ".codebase-dna"),
    aliasPatterns: [],
    aliasSourceDirs: [],
    architectureMode: "strict",
    namingExemptions: ["Controller"],
    boundaryOverrides: [],
    maxFileSize: 1_048_576,
  };
}

function makeTsConfig(): DnaConfig {
  return {
    rootDir: TEST_ROOT,
    include: ["**/*.ts"],
    exclude: ["**/.codebase-dna/**", "**/*.test.ts"],
    conventionThreshold: 0.5,
    maxDepth: 3,
    layerDepth: 2,
    storeDir: join(TEST_ROOT, ".codebase-dna"),
    aliasPatterns: ["@/"],
    aliasSourceDirs: [".", "src"],
    architectureMode: "strict",
    namingExemptions: ["index"],
    boundaryOverrides: [],
    maxFileSize: 1_048_576,
  };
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

  test("resolves Composer PSR-4 PHP namespaces", () => {
    setup({
      "app/Http/Controllers/UserController.php": "<?php",
      "app/Services/UserService.php": "<?php",
      "composer.json": JSON.stringify({
        autoload: { "psr-4": { "App\\": "app/" } }
      }),
    });
    const from = join(TEST_ROOT, "app/Http/Controllers/UserController.php");
    const result = resolveImportPath(from, "App\\Services\\UserService", TEST_ROOT);
    expect(result).toContain("app/Services/UserService.php");
  });

  test("resolves Laravel App namespace without composer.json", () => {
    setup({
      "app/Http/Controllers/UserController.php": "<?php",
      "app/Services/UserService.php": "<?php",
    });
    const from = join(TEST_ROOT, "app/Http/Controllers/UserController.php");
    const result = resolveImportPath(from, "App\\Services\\UserService", TEST_ROOT);
    expect(result).toContain("app/Services/UserService.php");
  });
});

describe("fullScan - PHP/Laravel", () => {
  test("stores PHP import edges, contracts, and call graph data", async () => {
    setup({
      "composer.json": JSON.stringify({
        autoload: { "psr-4": { "App\\": "app/" } }
      }),
      "app/Http/Controllers/UserController.php": `<?php
        namespace App\\Http\\Controllers;

        use App\\Services\\UserService;

        class UserController
        {
            public function show(UserService $users): array
            {
                return $users->find(123);
            }
        }
      `,
      "app/Services/UserService.php": `<?php
        namespace App\\Services;

        class UserService
        {
            public function find(int $id): array
            {
                return DB::table('users')->find($id);
            }
        }
      `,
    });

    const config = makePhpConfig();
    const store = new Store(config);
    try {
      const result = await fullScan(config, store, false, false);
      expect(result.filesScanned).toBe(2);
      expect(result.contractsFound).toBeGreaterThanOrEqual(4);

      const imports = store.getAllImportEdges();
      expect(imports.some(edge =>
        edge.source.includes("UserController.php") &&
        edge.target.includes("UserService.php")
      )).toBe(true);

      const showContract = store.getContracts("UserController.show")[0];
      expect(showContract).toBeDefined();
      expect(showContract.params[0].type).toBe("UserService");

      const findContract = store.getContracts("UserService.find")[0];
      expect(findContract).toBeDefined();
      expect(findContract.sideEffects).toContain("database");

      const callees = store.getCallees("UserController.show");
      expect(callees.map(edge => edge.calleeName)).toContain("users.find");
      expect(callees.some(edge =>
        edge.calleeName === "users.find" &&
        edge.targetSymbol === "UserService.find" &&
        edge.resolution === "param-type"
      )).toBe(true);
    } finally {
      store.close();
    }
  });
});

describe("fullScan - resolved call graph", () => {
  test("resolves imported functions, namespace calls, constructors, and typed parameter methods", async () => {
    setup({
      "src/lib/math.ts": `
        export function sum(a: number, b: number): number { return a + b; }
        export function multiply(a: number, b: number): number { return a * b; }
      `,
      "src/services/user-service.ts": `
        export class UserService {
          find(id: number): string { return String(id); }
        }
      `,
      "src/services/payment-service.ts": `
        export default class PaymentService {
          charge(total: number): string { return String(total); }
        }
      `,
      "src/services/index.ts": `
        export { default as PaymentService } from "./payment-service.js";
      `,
      "src/routes/api.ts": `
        import { sum } from "../lib/math.js";
        import * as math from "../lib/math.js";
        import { UserService } from "../services/user-service.js";
        import { PaymentService } from "../services/index.js";
        import fs from "node:fs";

        export function route(users: UserService): string {
          const total = sum(1, 2) + math.multiply(2, 3);
          const created = new UserService();
          const payments = new PaymentService();
          fs.readFileSync("x");
          return users.find(total) + created.find(total) + payments.charge(total);
        }
      `,
    });

    const config = makeTsConfig();
    const store = new Store(config);
    try {
      await fullScan(config, store, false, false);
      const callees = store.getCallees("route");

      expect(callees.some(edge =>
        edge.calleeName === "sum" &&
        edge.targetSymbol === "sum" &&
        edge.resolution === "import"
      )).toBe(true);
      expect(callees.some(edge =>
        edge.calleeName === "math.multiply" &&
        edge.targetSymbol === "multiply" &&
        edge.resolution === "import"
      )).toBe(true);
      expect(callees.some(edge =>
        edge.calleeName === "UserService" &&
        edge.targetSymbol === "UserService" &&
        edge.resolution === "import"
      )).toBe(true);
      expect(callees.some(edge =>
        edge.calleeName === "users.find" &&
        edge.targetSymbol === "UserService.find" &&
        edge.resolution === "param-type"
      )).toBe(true);
      expect(callees.some(edge =>
        edge.calleeName === "payments.charge" &&
        edge.targetFile?.includes("payment-service.ts") &&
        edge.targetSymbol === "PaymentService.charge" &&
        edge.resolution === "local-alias"
      )).toBe(true);
      expect(callees.some(edge =>
        edge.calleeName === "fs.readFileSync" &&
        edge.resolution === "external"
      )).toBe(true);
    } finally {
      store.close();
    }
  });
});
