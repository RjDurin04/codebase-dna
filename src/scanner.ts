/**
 * Scanner — orchestrates a full codebase scan.
 * Discovers files, parses them, and runs all three analyzers.
 */
import fg from "fast-glob";
import stripJsonComments from "strip-json-comments";
import { resolve, dirname } from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { parseFile } from "./parser.js";
import { Store } from "./store.js";
import {
  createAccumulator,
  accumulateFile,
  resolveConventions,
} from "./analyzers/conventions.js";
import { analyzeArchitecture, applyBoundaryOverrides } from "./analyzers/architecture.js";
import { extractContracts } from "./analyzers/contracts.js";
import type { DnaConfig, Convention, ArchBoundary } from "./types.js";
import {
  readFileWithHash,
  detectLanguage,
  normalizePath,
  now,
  hash,
} from "./utils.js";

export interface ScanResult {
  filesScanned: number;
  conventionsFound: number;
  boundariesFound: number;
  contractsFound: number;
  callEdgesFound: number;
  durationMs: number;
}

/** Run a full codebase scan */
export async function fullScan(
  config: DnaConfig,
  store: Store,
  createSnapshot: boolean = true,
  isBaseline: boolean = true
): Promise<ScanResult> {
  const startTime = Date.now();

  // Invalidate cached tsconfig/package.json path mappings so changes
  // to these config files are picked up each scan cycle
  tsConfigCache.clear();
  packageImportsCache.clear();

  // Step 1: Discover files
  const patterns = config.include.map((p) =>
    normalizePath(resolve(config.rootDir, p))
  );
  const ignorePatterns = config.exclude;

  const rawPaths = await fg(patterns, {
    ignore: ignorePatterns,
    absolute: true,
    onlyFiles: true,
    dot: false,
  });
  const filePaths = rawPaths.map(normalizePath);

  // Purge deleted files
  const currentPaths = new Set(filePaths);
  for (const dbFile of store.getAllFiles()) {
    if (!currentPaths.has(dbFile.path)) {
      store.removeFile(dbFile.path);
    }
  }

  // Step 2: Parse each file
  const conventionAcc = createAccumulator();
  let contractCount = 0;

  for (const filePath of filePaths) {
    const language = detectLanguage(filePath);
    if (!language) continue;

    const fileData = readFileWithHash(filePath);
    if (!fileData) continue;

    // Skip oversized files to prevent OOM on generated/minified bundles
    const byteSize = Buffer.byteLength(fileData.content, "utf-8");
    if (byteSize > config.maxFileSize) {
      console.warn(`[codebase-dna] Skipping oversized file (${(byteSize / 1024).toFixed(0)}KB > ${(config.maxFileSize / 1024).toFixed(0)}KB limit): ${filePath}`);
      continue;
    }

    // Check if file has changed since last scan
    // MVP: We re-parse all files to ensure conventions and boundaries
    // are fully and accurately rebuilt without needing a complex AST cache.
    // (Performance optimization candidate for v2)

    // Parse the file
    const parseResult = parseFile(fileData.content, language, filePath);

    // Track the file
    store.upsertFile({
      path: filePath,
      hash: fileData.hash,
      language,
      lastScanned: now(),
    });

    // Accumulate conventions
    accumulateFile(conventionAcc, parseResult, filePath, config.namingExemptions);

    // Extract and store import edges
    store.clearImportsForFile(filePath);
    const tsConfigPaths = getTsConfigPaths(config.rootDir);
    for (const imp of parseResult.imports) {
      // Skip type-only imports — they don't create runtime dependencies
      // and should not influence architectural boundary inference
      if (imp.isTypeOnly) continue;

      const isRelative = imp.source.startsWith(".");
      const isSubpath = imp.source.startsWith("#");
      const isAlias = config.aliasPatterns.some((p) => imp.source.startsWith(p)) || Array.from(tsConfigPaths.keys()).some(p => imp.source === p || imp.source.startsWith(p + "/"));
      if (isRelative || isAlias || isSubpath) {
        // Resolve relative or aliased imports
        const resolvedTarget = resolveImportPath(filePath, imp.source, config.rootDir, config.aliasPatterns, config.aliasSourceDirs);
        if (resolvedTarget && !resolvedTarget.includes("node_modules")) {
          store.upsertImportEdge(filePath, resolvedTarget, imp.specifiers);
        }
      }
    }

    // Extract and store contracts
    store.clearContractsForFile(filePath);
    store.clearCallEdgesForFile(filePath);
    const contracts = extractContracts(parseResult, filePath);
    for (const contract of contracts) {
      store.upsertContract(contract);
      contractCount++;
    }

    for (const fn of parseResult.functions) {
      storeFunctionCalls(store, filePath, fn.name, fn.calls);
    }
    for (const cls of parseResult.classes) {
      for (const method of cls.methods) {
        storeFunctionCalls(store, filePath, `${cls.name}.${method.name}`, method.calls);
      }
    }
  }

  // Step 3 & 4: Resolve and store conventions and boundaries (inside a transaction)
  let conventions: Convention[] = [];
  let boundaries: ArchBoundary[] = [];

  store.transaction(() => {
    store.clearConventions();
    conventions = resolveConventions(
      conventionAcc,
      config.conventionThreshold
    );
    for (const conv of conventions) {
      store.upsertConvention(conv);
    }

    store.clearBoundaries();
    let inferred = analyzeArchitecture(store, config.rootDir, config.layerDepth, config.architectureMode);
    boundaries = applyBoundaryOverrides(inferred, config.boundaryOverrides);
    for (const boundary of boundaries) {
      store.upsertBoundary(boundary);
    }

    // Step 5: Optionally create a snapshot (baselines for verify)
    if (createSnapshot) {
    const allContracts = store.getAllContracts();
    const allConventions = store.getAllConventions();
    const allBoundaries = store.getAllBoundaries();
    const allImportEdges = store.getAllImportEdges();

    store.createSnapshot({
      createdAt: now(),
      contractsHash: hash(JSON.stringify(allContracts.map((c) => c.hash))),
      conventionsHash: hash(JSON.stringify(allConventions.map(c => ({ ...c, id: 0, lastUpdated: 0 })))),
      boundariesHash: hash(JSON.stringify(allBoundaries.map(b => ({ ...b, id: 0, lastUpdated: 0 })))),
      contractsJson: JSON.stringify(allContracts),
      conventionsJson: JSON.stringify(allConventions),
      boundariesJson: JSON.stringify(allBoundaries),
      importEdgesJson: JSON.stringify(allImportEdges),
      filesJson: JSON.stringify(store.getAllFiles().map(f => f.path)),
      isBaseline,
    });
  }
  }); // End transaction

  return {
    filesScanned: filePaths.length,
    conventionsFound: conventions.length,
    boundariesFound: boundaries.length,
    contractsFound: contractCount,
    callEdgesFound: store.getAllCallEdges().length,
    durationMs: Date.now() - startTime,
  };
}

function storeFunctionCalls(
  store: Store,
  filePath: string,
  callerSymbol: string,
  calls: Array<{ callee: string; kind: "identifier" | "member" | "new" | "dynamic"; line: number; confidence: number }>
): void {
  for (const call of calls) {
    if (!call.callee || call.callee === "dynamic") continue;
    store.upsertCallEdge({
      callerFile: filePath,
      callerSymbol,
      calleeName: call.callee,
      calleeKind: call.kind,
      line: call.line,
      confidence: call.confidence,
    });
  }
}

// Note: scanSingleFile was removed — it was deprecated in favor of fullScan.
// The watcher now always delegates to fullScan for correctness (conventions
// are statistical and require full-codebase data).

/** Cached tsconfig / jsconfig path maps keyed by rootDir. Evicted after 50 entries to prevent leaks. */
const tsConfigCache = new Map<string, Map<string, string>>();
const packageImportsCache = new Map<string, Map<string, string>>();
const MAX_CACHE_SIZE = 50;

/** Clear import resolution caches. Exported for testing. */
export function clearImportCaches(): void {
  tsConfigCache.clear();
  packageImportsCache.clear();
}

function evictIfNeeded(cache: Map<string, unknown>): void {
  while (cache.size >= MAX_CACHE_SIZE) {
    const first = cache.keys().next().value;
    if (first) cache.delete(first);
    else break;
  }
}

function getTsConfigPaths(rootDir: string): Map<string, string> {
  if (tsConfigCache.has(rootDir)) return tsConfigCache.get(rootDir)!;
  const map = new Map<string, string>();
  for (const fileName of ["tsconfig.json", "jsconfig.json"]) {
    const path = resolve(rootDir, fileName);
    if (!existsSync(path)) continue;
    try {
      const raw = readFileSync(path, "utf-8");
      let config: any;
      try {
        config = JSON.parse(stripJsonComments(raw, { trailingCommas: true }));
      } catch {
        // ignore malformed tsconfig / jsconfig
      }

      // Basic support for 'extends'
      if (config?.extends) {
        const extendsPaths = Array.isArray(config.extends) ? config.extends : [config.extends];
        for (const extPath of extendsPaths) {
          const resolvedExt = resolve(rootDir, extPath);
          if (existsSync(resolvedExt)) {
            try {
              const extRaw = readFileSync(resolvedExt, "utf-8");
              const extConfig = JSON.parse(stripJsonComments(extRaw, { trailingCommas: true }));
              config.compilerOptions = { ...(extConfig?.compilerOptions || {}), ...(config?.compilerOptions || {}) };
            } catch {
              // ignore malformed extends
            }
          }
        }
      }

      const paths = config?.compilerOptions?.paths as Record<string, string[]> | undefined;
      const baseUrl = (config?.compilerOptions?.baseUrl as string | undefined) ?? ".";
      if (paths) {
        for (const [pattern, targets] of Object.entries(paths)) {
          if (!targets || targets.length === 0) continue;
          const cleanPattern = pattern.replace(/\/\*$/, "");
          const cleanTarget = targets[0].replace(/\/\*$/, "");
          map.set(cleanPattern, resolve(rootDir, baseUrl, cleanTarget));
        }
      }
    } catch {
      // ignore malformed tsconfig / jsconfig
    }
  }
  evictIfNeeded(tsConfigCache);
  tsConfigCache.set(rootDir, map);
  return map;
}

function getPackageImports(rootDir: string): Map<string, string> {
  if (packageImportsCache.has(rootDir)) return packageImportsCache.get(rootDir)!;
  const map = new Map<string, string>();
  const path = resolve(rootDir, "package.json");
  if (!existsSync(path)) {
    evictIfNeeded(packageImportsCache);
    packageImportsCache.set(rootDir, map);
    return map;
  }
  try {
    const raw = readFileSync(path, "utf-8");
    const pkg = JSON.parse(raw);
    const imports = pkg?.imports as Record<string, string | { default?: string; import?: string; require?: string }> | undefined;
    if (imports) {
      for (const [pattern, target] of Object.entries(imports)) {
        if (typeof target === "string") {
          map.set(pattern, target);
        } else if (target && typeof target === "object") {
          const subTarget = target.import || target.default || target.require;
          if (subTarget) map.set(pattern, subTarget);
        }
      }
    }
    const pkgName = pkg?.name as string | undefined;
    const exportsField = pkg?.exports as Record<string, string | { default?: string; import?: string; require?: string }> | undefined;
    if (pkgName && exportsField) {
      for (const [subpath, target] of Object.entries(exportsField)) {
        const pattern = subpath === "." ? pkgName : `${pkgName}/${subpath.replace(/^\.\//, "")}`;
        if (typeof target === "string") {
          map.set(pattern, target);
        } else if (target && typeof target === "object") {
          const subTarget = target.import || target.default || target.require;
          if (subTarget) map.set(pattern, subTarget);
        }
      }
    }
  } catch {
    // ignore malformed package.json
  }
  evictIfNeeded(packageImportsCache);
  packageImportsCache.set(rootDir, map);
  return map;
}

/** Resolve a relative import path to an absolute file path */
export function resolveImportPath(
  fromFile: string,
  importSource: string,
  rootDir: string,
  aliasPatterns: string[] = ["@/", "~/"],
  aliasSourceDirs: string[] = [".", "src", "lib", "app"]
): string | null {
  const tsConfigPaths = getTsConfigPaths(rootDir);
  const packageImports = getPackageImports(rootDir);

  // Handle Node.js subpath imports and self-referencing exports
  let mapped = packageImports.get(importSource);
  if (!mapped) {
    // Try prefix matching: "#app/*" or "my-pkg/*" might be mapped
    for (const [pattern, target] of packageImports) {
      if (pattern.endsWith("/*")) {
        const prefix = pattern.slice(0, -1);
        if (importSource.startsWith(prefix)) {
          const suffix = importSource.slice(prefix.length);
          mapped = target.replace(/\/\*(\.js)?$/, "/") + suffix;
          break;
        }
      }
    }
  }

  if (mapped) {
    const base = resolve(rootDir, mapped);
    const extensions = [
      ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
      "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs", "/index.cjs"
    ];
    for (const ext of extensions) {
      if (existsSync(base + ext)) return normalizePath(base + ext);
    }
    if (existsSync(base)) return normalizePath(base);
    return null;
  } else if (importSource.startsWith("#")) {
    return null; // Unmapped internal subpath import
  }

  // Strip .js/.mjs/.cjs extension for Node16 ESM TypeScript compatibility
  const normalizedSource = importSource.replace(/\.(js|mjs|cjs)$/, "");

  let base = "";
  if (normalizedSource.startsWith(".")) {
    base = resolve(dirname(fromFile), normalizedSource);
  } else {
    // Try tsconfig / jsconfig paths first
    let matched = false;
    for (const [pattern, targetDir] of tsConfigPaths) {
      if (normalizedSource === pattern) {
        base = targetDir;
        matched = true;
        break;
      } else if (normalizedSource.startsWith(pattern + "/")) {
        const rest = normalizedSource.slice(pattern.length + 1);
        base = resolve(targetDir, rest);
        matched = true;
        break;
      }
    }

    if (!matched) {
      // Fallback to configurable alias patterns (e.g. @/, ~/)
      const matchedAlias = aliasPatterns.find((p) => normalizedSource.startsWith(p));
      if (matchedAlias) {
        const rest = normalizedSource.slice(matchedAlias.length);
        // Dynamically probe configured source directories instead of hardcoding "src"
        const probeDirs = aliasSourceDirs ?? [".", "src", "lib", "app"];

        const extensions = [
          ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
          "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs", "/index.cjs"
        ];

        for (const probeDir of probeDirs) {
          const tryPath = resolve(rootDir, probeDir, rest);
          for (const ext of extensions) {
            if (existsSync(tryPath + ext)) return normalizePath(tryPath + ext);
          }
          if (existsSync(tryPath)) return normalizePath(tryPath);
        }

        return null;
      } else {
        base = resolve(rootDir, normalizedSource);
      }
    }
  }

  if (!base) return null;

  // Try exact path first (might already have extension) to avoid resolving file.ts.ts
  if (existsSync(base) && !statSync(base).isDirectory()) return normalizePath(base);

  // Try common extensions including mjs/cjs for Node16 support
  const extensions = [
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
    "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs", "/index.cjs"
  ];

  for (const ext of extensions) {
    const candidate = base + ext;
    if (existsSync(candidate)) return normalizePath(candidate);
  }

  return null;
}
