import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "../src/store.js";
import { fullScan } from "../src/scanner.js";
import { checkImportAllowed } from "../src/analyzers/architecture.js";
import type { DnaConfig } from "../src/types.js";

type Assertion =
  | { type: "convention"; category: string; pattern: string }
  | { type: "contract-side-effect"; symbol: string; effect: string }
  | { type: "contract-throw"; symbol: string; value: string }
  | { type: "contract-guard"; symbol: string; contains: string }
  | { type: "boundary-violation"; from: string; to: string; allowed: boolean }
  | { type: "call-edge"; caller: string; callee: string; targetSymbol?: string; resolution?: string; targetFileIncludes?: string }
  | { type: "resolved-call-ratio-at-least"; min: number };

interface BenchmarkCase {
  id: string;
  fixture: string;
  taskPrompt: string;
  expectedViolation: string;
  expectedCodebaseDnaSignal: string;
  assertions: Assertion[];
}

interface AssertionResult {
  pass: boolean;
  message: string;
}

const benchmarkDir = dirname(fileURLToPath(import.meta.url));
const sourceBenchmarkDir = benchmarkDir.endsWith(`${join("dist", "benchmarks")}`)
  ? resolve(benchmarkDir, "..", "..", "benchmarks")
  : benchmarkDir;
const casesPath = join(sourceBenchmarkDir, "cases.json");
const fixturesDir = join(sourceBenchmarkDir, "fixtures");
const tempRoot = join(process.cwd(), ".benchmark-tmp");

function makeConfig(rootDir: string, storeDir: string): DnaConfig {
  const configPath = join(rootDir, "codebase-dna.config.json");
  const userConfig = existsSync(configPath)
    ? JSON.parse(readFileSync(configPath, "utf-8")) as Partial<DnaConfig>
    : {};

  return {
    include: ["**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs,php}"],
    exclude: [
      "**/node_modules/**",
      "**/vendor/**",
      "**/dist/**",
      "**/build/**",
      "**/.git/**",
      "**/*.test.*",
      "**/*.spec.*",
      "**/__tests__/**",
      "**/*.d.ts",
      "**/.codebase-dna/**",
    ],
    conventionThreshold: 0.75,
    maxDepth: 3,
    aliasPatterns: ["@/", "~/"],
    aliasSourceDirs: [".", "src", "lib", "app"],
    architectureMode: "strict",
    namingExemptions: ["index", "main", "cli", "api", "app", "server"],
    boundaryOverrides: [],
    maxFileSize: 1_048_576,
    ...userConfig,
    rootDir,
    storeDir,
    layerDepth: userConfig.layerDepth ?? userConfig.maxDepth ?? 2,
    permissiveScoreGap: userConfig.permissiveScoreGap ?? 1,
    conventionOverrides: userConfig.conventionOverrides ?? [],
    boundaryRoleHints: userConfig.boundaryRoleHints ?? {},
  };
}

function assertCase(assertion: Assertion, store: Store, config: DnaConfig): AssertionResult {
  switch (assertion.type) {
    case "convention": {
      const convention = store.getAllConventions().find((item) => item.category === assertion.category);
      const pass = convention?.dominantPattern === assertion.pattern;
      return {
        pass,
        message: pass
          ? `${assertion.category}=${assertion.pattern}`
          : `${assertion.category} expected ${assertion.pattern}, got ${convention?.dominantPattern ?? "none"}`,
      };
    }
    case "contract-side-effect": {
      const contract = store.getContracts(assertion.symbol)[0];
      const pass = contract?.sideEffects.includes(assertion.effect as any) ?? false;
      return {
        pass,
        message: pass
          ? `${assertion.symbol} sideEffects include ${assertion.effect}`
          : `${assertion.symbol} sideEffects missing ${assertion.effect}`,
      };
    }
    case "contract-throw": {
      const contract = store.getContracts(assertion.symbol)[0];
      const pass = contract?.throws.includes(assertion.value) ?? false;
      return {
        pass,
        message: pass
          ? `${assertion.symbol} throws ${assertion.value}`
          : `${assertion.symbol} throws missing ${assertion.value}`,
      };
    }
    case "contract-guard": {
      const contract = store.getContracts(assertion.symbol)[0];
      const pass = contract?.guards.some((guard) => guard.includes(assertion.contains)) ?? false;
      return {
        pass,
        message: pass
          ? `${assertion.symbol} guard contains ${assertion.contains}`
          : `${assertion.symbol} guard missing ${assertion.contains}`,
      };
    }
    case "boundary-violation": {
      const result = checkImportAllowed(
        store.getAllBoundaries(),
        resolve(config.rootDir, assertion.from),
        resolve(config.rootDir, assertion.to),
        config.rootDir,
        config.layerDepth,
        config.architectureMode
      );
      const pass = result.allowed === assertion.allowed;
      return {
        pass,
        message: pass
          ? `boundary allowed=${result.allowed} (${result.severity})`
          : `boundary expected allowed=${assertion.allowed}, got ${result.allowed}: ${result.reason}`,
      };
    }
    case "call-edge": {
      const edge = store.getCallees(assertion.caller).find((candidate) =>
        candidate.calleeName === assertion.callee &&
        (!assertion.targetSymbol || candidate.targetSymbol === assertion.targetSymbol) &&
        (!assertion.resolution || candidate.resolution === assertion.resolution) &&
        (!assertion.targetFileIncludes || candidate.targetFile?.includes(assertion.targetFileIncludes))
      );
      return {
        pass: Boolean(edge),
        message: edge
          ? `${assertion.caller} -> ${assertion.callee} (${edge.resolution})`
          : `${assertion.caller} -> ${assertion.callee} not found with expected target/resolution`,
      };
    }
    case "resolved-call-ratio-at-least": {
      const internalEdges = store.getAllCallEdges().filter((edge) => edge.resolution !== "external");
      const resolved = internalEdges.filter((edge) => edge.targetFile && edge.targetSymbol);
      const ratio = internalEdges.length === 0 ? 0 : resolved.length / internalEdges.length;
      return {
        pass: ratio >= assertion.min,
        message: `resolved internal ratio ${(ratio * 100).toFixed(0)}% (min ${(assertion.min * 100).toFixed(0)}%)`,
      };
    }
  }
}

async function runCase(testCase: BenchmarkCase): Promise<{ pass: boolean; messages: string[] }> {
  const fixtureRoot = join(fixturesDir, testCase.fixture);
  const storeDir = join(tempRoot, testCase.id.replace(/[^a-z0-9_-]+/gi, "-"));
  rmSync(storeDir, { recursive: true, force: true });
  mkdirSync(storeDir, { recursive: true });

  const config = makeConfig(fixtureRoot, storeDir);
  const store = new Store(config);

  try {
    await fullScan(config, store, false, false);
    const results = testCase.assertions.map((assertion) => assertCase(assertion, store, config));
    return {
      pass: results.every((result) => result.pass),
      messages: results.map((result) => result.message),
    };
  } finally {
    store.close();
    rmSync(storeDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const cases = JSON.parse(readFileSync(casesPath, "utf-8")) as BenchmarkCase[];
  mkdirSync(tempRoot, { recursive: true });

  let passed = 0;
  for (const testCase of cases) {
    const result = await runCase(testCase);
    if (result.pass) passed++;
    const status = result.pass ? "PASS" : "FAIL";
    console.log(`[${status}] ${testCase.id}`);
    console.log(`  signal: ${testCase.expectedCodebaseDnaSignal}`);
    for (const message of result.messages) {
      console.log(`  - ${message}`);
    }
  }

  console.log(`\nBenchmark summary: ${passed}/${cases.length} passed`);
  rmSync(tempRoot, { recursive: true, force: true });
  if (passed !== cases.length) {
    process.exitCode = 1;
  }
}

await main();
