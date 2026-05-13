/**
 * Scanner — orchestrates a full codebase scan.
 * Discovers files, parses them, and runs all three analyzers.
 */
import fg from "fast-glob";
import stripJsonComments from "strip-json-comments";
import { resolve, dirname } from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { parseFile } from "./parser.js";
import type { ParsedCall, ParsedFunction, ParsedImportBinding, ParseResult } from "./parser.js";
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
  resolvedCallEdgesFound: number;
  externalCallEdgesFound: number;
  durationMs: number;
}

export interface FileSignalScanResult {
  filePath: string;
  contractsFound: number;
  importEdgesFound: number;
  callEdgesFound: number;
  skipped: boolean;
  reason?: string;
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
  composerAutoloadCache.clear();
  exportParseCache.clear();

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

    // Extract and store import edges. Keep resolved import bindings so call
    // graph entries can point to concrete internal target symbols when static
    // evidence is available.
    store.clearImportsForFile(filePath);
    const tsConfigPaths = getTsConfigPaths(config.rootDir);
    const importBindings = new Map<string, ImportBindingTarget>();
    for (const imp of parseResult.imports) {
      // Skip type-only imports — they don't create runtime dependencies
      // and should not influence architectural boundary inference
      if (imp.isTypeOnly) continue;

      const isRelative = imp.source.startsWith(".");
      const isSubpath = imp.source.startsWith("#");
      const isAlias = config.aliasPatterns.some((p) => imp.source.startsWith(p)) || Array.from(tsConfigPaths.keys()).some(p => imp.source === p || imp.source.startsWith(p + "/"));
      const isPhpNamespace = language === "php" && imp.source.includes("\\");
      if (isRelative || isAlias || isSubpath || isPhpNamespace) {
        // Resolve relative or aliased imports
        const resolvedTarget = resolveImportPath(filePath, imp.source, config.rootDir, config.aliasPatterns, config.aliasSourceDirs);
        if (resolvedTarget && !resolvedTarget.includes("node_modules") && !resolvedTarget.includes("/vendor/")) {
          store.upsertImportEdge(filePath, resolvedTarget, imp.specifiers);
          for (const binding of imp.bindings ?? []) {
            importBindings.set(binding.local, resolveImportedBinding(config, binding, resolvedTarget));
          }
        }
      }
      if (!isRelative && !isAlias && !isSubpath && !isPhpNamespace) {
        for (const binding of imp.bindings ?? []) {
          importBindings.set(binding.local, {
            imported: binding.imported,
            local: binding.local,
            kind: binding.kind,
            targetFile: null,
            external: true,
            source: imp.source,
          });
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

    const callResolutionContext = createCallResolutionContext(filePath, parseResult, importBindings);
    for (const fn of parseResult.functions) {
      storeFunctionCalls(store, filePath, fn.name, fn, callResolutionContext);
    }
    for (const cls of parseResult.classes) {
      for (const method of cls.methods) {
        storeFunctionCalls(store, filePath, `${cls.name}.${method.name}`, method, callResolutionContext, cls.name);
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

  const callEdges = store.getAllCallEdges();
  const resolvedCallEdges = callEdges.filter((edge) => edge.targetFile && edge.targetSymbol);
  const externalCallEdges = callEdges.filter((edge) => edge.resolution === "external");

  return {
    filesScanned: filePaths.length,
    conventionsFound: conventions.length,
    boundariesFound: boundaries.length,
    contractsFound: contractCount,
    callEdgesFound: callEdges.length,
    resolvedCallEdgesFound: resolvedCallEdges.length,
    externalCallEdgesFound: externalCallEdges.length,
    durationMs: Date.now() - startTime,
  };
}

/** Update per-file static signals without recalculating statistical project-wide analyses. */
export function scanFileStaticSignals(
  config: DnaConfig,
  store: Store,
  filePath: string
): FileSignalScanResult {
  const normalizedPath = normalizePath(filePath);
  const language = detectLanguage(normalizedPath);
  if (!language) {
    return {
      filePath: normalizedPath,
      contractsFound: 0,
      importEdgesFound: 0,
      callEdgesFound: 0,
      skipped: true,
      reason: "unsupported file type",
    };
  }

  const fileData = readFileWithHash(normalizedPath);
  if (!fileData) {
    store.removeFile(normalizedPath);
    return {
      filePath: normalizedPath,
      contractsFound: 0,
      importEdgesFound: 0,
      callEdgesFound: 0,
      skipped: true,
      reason: "file missing",
    };
  }

  const byteSize = Buffer.byteLength(fileData.content, "utf-8");
  if (byteSize > config.maxFileSize) {
    return {
      filePath: normalizedPath,
      contractsFound: 0,
      importEdgesFound: 0,
      callEdgesFound: 0,
      skipped: true,
      reason: "file exceeds maxFileSize",
    };
  }

  const parseResult = parseFile(fileData.content, language, normalizedPath);
  let importEdgesFound = 0;
  let contractsFound = 0;
  let callEdgesFound = 0;

  store.transaction(() => {
    store.upsertFile({
      path: normalizedPath,
      hash: fileData.hash,
      language,
      lastScanned: now(),
    });

    store.clearImportsForFile(normalizedPath);
    const tsConfigPaths = getTsConfigPaths(config.rootDir);
    const importBindings = new Map<string, ImportBindingTarget>();
    for (const imp of parseResult.imports) {
      if (imp.isTypeOnly) continue;

      const isRelative = imp.source.startsWith(".");
      const isSubpath = imp.source.startsWith("#");
      const isAlias = config.aliasPatterns.some((p) => imp.source.startsWith(p)) || Array.from(tsConfigPaths.keys()).some(p => imp.source === p || imp.source.startsWith(p + "/"));
      const isPhpNamespace = language === "php" && imp.source.includes("\\");
      if (isRelative || isAlias || isSubpath || isPhpNamespace) {
        const resolvedTarget = resolveImportPath(normalizedPath, imp.source, config.rootDir, config.aliasPatterns, config.aliasSourceDirs);
        if (resolvedTarget && !resolvedTarget.includes("node_modules") && !resolvedTarget.includes("/vendor/")) {
          store.upsertImportEdge(normalizedPath, resolvedTarget, imp.specifiers);
          importEdgesFound++;
          for (const binding of imp.bindings ?? []) {
            importBindings.set(binding.local, resolveImportedBinding(config, binding, resolvedTarget));
          }
        }
      }
      if (!isRelative && !isAlias && !isSubpath && !isPhpNamespace) {
        for (const binding of imp.bindings ?? []) {
          importBindings.set(binding.local, {
            imported: binding.imported,
            local: binding.local,
            kind: binding.kind,
            targetFile: null,
            external: true,
            source: imp.source,
          });
        }
      }
    }

    store.clearContractsForFile(normalizedPath);
    store.clearCallEdgesForFile(normalizedPath);
    const contracts = extractContracts(parseResult, normalizedPath);
    for (const contract of contracts) {
      store.upsertContract(contract);
      contractsFound++;
    }

    const callResolutionContext = createCallResolutionContext(normalizedPath, parseResult, importBindings);
    for (const fn of parseResult.functions) {
      callEdgesFound += storeFunctionCalls(store, normalizedPath, fn.name, fn, callResolutionContext);
    }
    for (const cls of parseResult.classes) {
      for (const method of cls.methods) {
        callEdgesFound += storeFunctionCalls(store, normalizedPath, `${cls.name}.${method.name}`, method, callResolutionContext, cls.name);
      }
    }
  });

  return {
    filePath: normalizedPath,
    contractsFound,
    importEdgesFound,
    callEdgesFound,
    skipped: false,
  };
}

interface ImportBindingTarget {
  imported: string;
  local: string;
  kind: "default" | "named" | "namespace";
  targetFile: string | null;
  external?: boolean;
  source?: string;
}

interface CallResolutionContext {
  filePath: string;
  importBindings: Map<string, ImportBindingTarget>;
  localFunctions: Set<string>;
  localClasses: Set<string>;
}

function getParseResultForFile(filePath: string): ParseResult | null {
  if (exportParseCache.has(filePath)) return exportParseCache.get(filePath)!;

  const language = detectLanguage(filePath);
  const fileData = readFileWithHash(filePath);
  if (!language || !fileData) {
    exportParseCache.set(filePath, null);
    return null;
  }

  const parseResult = parseFile(fileData.content, language, filePath);
  exportParseCache.set(filePath, parseResult);
  return parseResult;
}

function resolveImportedBinding(
  config: DnaConfig,
  binding: ParsedImportBinding,
  targetFile: string,
  seen: Set<string> = new Set()
): ImportBindingTarget {
  const cacheKey = `${targetFile}::${binding.imported}`;
  if (seen.has(cacheKey)) {
    return { ...binding, targetFile };
  }
  seen.add(cacheKey);

  const parseResult = getParseResultForFile(targetFile);
  if (!parseResult) return { ...binding, targetFile };

  const matchingLocalExport = parseResult.exports.find((exp) =>
    !exp.source &&
    (exp.name === binding.imported || (binding.imported === "default" && exp.kind === "default"))
  );
  if (matchingLocalExport) {
    return {
      ...binding,
      imported: matchingLocalExport.local ?? matchingLocalExport.name,
      targetFile,
    };
  }

  for (const exp of parseResult.exports) {
    if (!exp.source) continue;
    if (exp.name !== binding.imported && exp.name !== "*") continue;

    const resolvedTarget = resolveImportPath(targetFile, exp.source, config.rootDir, config.aliasPatterns, config.aliasSourceDirs);
    if (!resolvedTarget || resolvedTarget.includes("node_modules") || resolvedTarget.includes("/vendor/")) {
      continue;
    }

    const forwardedBinding: ParsedImportBinding = {
      ...binding,
      imported: exp.name === "*" ? binding.imported : (exp.local ?? binding.imported),
    };
    return resolveImportedBinding(config, forwardedBinding, resolvedTarget, seen);
  }

  return { ...binding, targetFile };
}

function createCallResolutionContext(
  filePath: string,
  parseResult: ReturnType<typeof parseFile>,
  importBindings: Map<string, ImportBindingTarget>
): CallResolutionContext {
  return {
    filePath,
    importBindings,
    localFunctions: new Set(parseResult.functions.map((fn) => fn.name)),
    localClasses: new Set(parseResult.classes.map((cls) => cls.name)),
  };
}

function leafTypeName(typeName: string | null): string | null {
  if (!typeName) return null;
  const firstUnionMember = typeName.split("|")[0]?.trim();
  if (!firstUnionMember) return null;
  const withoutNullable = firstUnionMember.replace(/^\?/, "");
  const withoutArray = withoutNullable.replace(/\[\]$/, "");
  const withoutGeneric = withoutArray.replace(/<.*>$/, "");
  const leaf = withoutGeneric.split(/[\\.]/).pop();
  return leaf && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(leaf) ? leaf : null;
}

function importedSymbolName(binding: ImportBindingTarget): string {
  return binding.imported === "default" ? binding.local : binding.imported;
}

function splitMemberCall(callee: string): { root: string; member: string } | null {
  const dotIndex = callee.indexOf(".");
  const staticIndex = callee.indexOf("::");
  const index = dotIndex >= 0 ? dotIndex : staticIndex;
  if (index < 0) return null;
  const separatorLength = staticIndex >= 0 && staticIndex === index ? 2 : 1;
  const root = callee.slice(0, index);
  const member = callee.slice(index + separatorLength);
  return root && member ? { root, member } : null;
}

function isDirectMemberName(member: string): boolean {
  return !member.includes(".") && !member.includes("::");
}

const EXTERNAL_GLOBAL_ROOTS = new Set([
  "Array",
  "Boolean",
  "Buffer",
  "Date",
  "JSON",
  "Math",
  "Number",
  "Object",
  "Promise",
  "Reflect",
  "RegExp",
  "String",
  "console",
  "document",
  "globalThis",
  "process",
  "setInterval",
  "setTimeout",
  "window",
]);

function callTargetFromBinding(
  binding: ImportBindingTarget,
  targetSymbol: string
): { targetFile: string | null; targetSymbol: string | null; resolution: "import" | "external" } {
  if (binding.external) {
    return {
      targetFile: null,
      targetSymbol,
      resolution: "external",
    };
  }

  return {
    targetFile: binding.targetFile,
    targetSymbol,
    resolution: "import",
  };
}

function resolveTypedMemberTarget(
  typeName: string,
  memberName: string,
  context: CallResolutionContext,
  resolution: "param-type" | "local-alias"
): { targetFile: string | null; targetSymbol: string | null; resolution: "param-type" | "local-alias" | "external" } | null {
  const typeLeaf = leafTypeName(typeName) ?? typeName;
  const typeImport = context.importBindings.get(typeLeaf);
  if (typeImport) {
    const targetSymbol = `${importedSymbolName(typeImport)}.${memberName}`;
    if (typeImport.external) {
      return { targetFile: null, targetSymbol, resolution: "external" };
    }
    return {
      targetFile: typeImport.targetFile,
      targetSymbol,
      resolution,
    };
  }

  if (context.localClasses.has(typeLeaf)) {
    return {
      targetFile: context.filePath,
      targetSymbol: `${typeLeaf}.${memberName}`,
      resolution,
    };
  }

  return null;
}

function resolveCallTarget(
  call: ParsedCall,
  fn: ParsedFunction,
  context: CallResolutionContext,
  className?: string
): { targetFile: string | null; targetSymbol: string | null; resolution: "local" | "import" | "param-type" | "self" | "local-alias" | "external" | "unresolved" } {
  const paramTypes = new Map<string, string>();
  for (const param of fn.params) {
    const cleanName = param.name.replace(/^\.\.\./, "");
    const cleanType = leafTypeName(param.type);
    if (cleanName && cleanType) paramTypes.set(cleanName, cleanType);
  }
  const localTypeAliases = new Map<string, string>();
  for (const alias of fn.localTypeAliases) {
    const cleanType = leafTypeName(alias.typeName);
    if (cleanType) localTypeAliases.set(alias.name, cleanType);
  }

  if (call.kind === "identifier" || call.kind === "new") {
    const binding = context.importBindings.get(call.callee);
    if (binding) {
      return callTargetFromBinding(binding, importedSymbolName(binding));
    }

    if (context.localFunctions.has(call.callee) || context.localClasses.has(call.callee)) {
      return {
        targetFile: context.filePath,
        targetSymbol: call.callee,
        resolution: "local",
      };
    }

    if (EXTERNAL_GLOBAL_ROOTS.has(call.callee)) {
      return {
        targetFile: null,
        targetSymbol: call.callee,
        resolution: "external",
      };
    }
  }

  const member = splitMemberCall(call.callee);
  if (!member) {
    return { targetFile: null, targetSymbol: null, resolution: "unresolved" };
  }

  const importedRoot = context.importBindings.get(member.root);
  if (importedRoot && isDirectMemberName(member.member)) {
    const targetSymbol = importedRoot.kind === "namespace"
      ? member.member
      : `${importedSymbolName(importedRoot)}.${member.member}`;
    return callTargetFromBinding(importedRoot, targetSymbol);
  }

  if (member.root === "this" && className && isDirectMemberName(member.member)) {
    return {
      targetFile: context.filePath,
      targetSymbol: `${className}.${member.member}`,
      resolution: "self",
    };
  }

  if (context.localClasses.has(member.root) && isDirectMemberName(member.member)) {
    return {
      targetFile: context.filePath,
      targetSymbol: `${member.root}.${member.member}`,
      resolution: "local",
    };
  }

  const paramType = paramTypes.get(member.root);
  if (paramType && isDirectMemberName(member.member)) {
    const target = resolveTypedMemberTarget(paramType, member.member, context, "param-type");
    if (target) return target;
  }

  const localAliasType = localTypeAliases.get(member.root);
  if (localAliasType && isDirectMemberName(member.member)) {
    const target = resolveTypedMemberTarget(localAliasType, member.member, context, "local-alias");
    if (target) return target;
  }

  if (EXTERNAL_GLOBAL_ROOTS.has(member.root)) {
    return {
      targetFile: null,
      targetSymbol: call.callee,
      resolution: "external",
    };
  }

  return { targetFile: null, targetSymbol: null, resolution: "unresolved" };
}

function storeFunctionCalls(
  store: Store,
  filePath: string,
  callerSymbol: string,
  fn: ParsedFunction,
  context: CallResolutionContext,
  className?: string
): number {
  let count = 0;
  for (const call of fn.calls) {
    if (!call.callee || call.callee === "dynamic") continue;
    const target = resolveCallTarget(call, fn, context, className);
    store.upsertCallEdge({
      callerFile: filePath,
      callerSymbol,
      calleeName: call.callee,
      calleeKind: call.kind,
      line: call.line,
      confidence: call.confidence,
      ...target,
    });
    count++;
  }
  return count;
}

// Note: scanSingleFile was removed — it was deprecated in favor of fullScan.
// The watcher now always delegates to fullScan for correctness (conventions
// are statistical and require full-codebase data).

/** Cached tsconfig / jsconfig path maps keyed by rootDir. Evicted after 50 entries to prevent leaks. */
const tsConfigCache = new Map<string, Map<string, string>>();
const packageImportsCache = new Map<string, Map<string, string>>();
const composerAutoloadCache = new Map<string, Map<string, string[]>>();
const exportParseCache = new Map<string, ParseResult | null>();
const MAX_CACHE_SIZE = 50;

/** Clear import resolution caches. Exported for testing. */
export function clearImportCaches(): void {
  tsConfigCache.clear();
  packageImportsCache.clear();
  composerAutoloadCache.clear();
  exportParseCache.clear();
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

function addComposerPsr4Entry(map: Map<string, string[]>, prefix: string, targets: string | string[]): void {
  const dirs = Array.isArray(targets) ? targets : [targets];
  const normalizedPrefix = prefix.replace(/^\\+/, "");
  const existing = map.get(normalizedPrefix) ?? [];
  for (const dir of dirs) {
    if (typeof dir === "string" && !existing.includes(dir)) {
      existing.push(dir);
    }
  }
  map.set(normalizedPrefix, existing);
}

function getComposerAutoload(rootDir: string): Map<string, string[]> {
  if (composerAutoloadCache.has(rootDir)) return composerAutoloadCache.get(rootDir)!;
  const map = new Map<string, string[]>();
  const path = resolve(rootDir, "composer.json");

  if (existsSync(path)) {
    try {
      const raw = readFileSync(path, "utf-8");
      const composer = JSON.parse(raw);
      for (const section of [composer?.autoload, composer?.["autoload-dev"]]) {
        const psr4 = section?.["psr-4"] as Record<string, string | string[]> | undefined;
        if (!psr4) continue;
        for (const [prefix, targets] of Object.entries(psr4)) {
          addComposerPsr4Entry(map, prefix, targets);
        }
      }
    } catch {
      // ignore malformed composer.json
    }
  }

  // Laravel's conventional app namespace still works even before composer.json
  // has been customized or in small fixtures that omit it.
  if (!map.has("App\\")) {
    addComposerPsr4Entry(map, "App\\", "app/");
  }

  evictIfNeeded(composerAutoloadCache);
  composerAutoloadCache.set(rootDir, map);
  return map;
}

function resolvePhpNamespace(rootDir: string, importSource: string): string | null {
  const className = importSource.replace(/^\\+/, "");
  if (!className.includes("\\")) return null;

  const autoload = getComposerAutoload(rootDir);
  const entries = [...autoload.entries()].sort((a, b) => b[0].length - a[0].length);
  for (const [prefix, dirs] of entries) {
    if (!className.startsWith(prefix)) continue;
    const relativeClass = className.slice(prefix.length).replace(/\\/g, "/");
    for (const dir of dirs) {
      const candidate = resolve(rootDir, dir, `${relativeClass}.php`);
      if (existsSync(candidate)) return normalizePath(candidate);
    }
  }

  return null;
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

  const phpNamespaceTarget = resolvePhpNamespace(rootDir, importSource);
  if (phpNamespaceTarget) return phpNamespaceTarget;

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
      ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".php",
      "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs", "/index.cjs", "/index.php"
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
          ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".php",
          "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs", "/index.cjs", "/index.php"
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
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".php",
    "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs", "/index.cjs", "/index.php"
  ];

  for (const ext of extensions) {
    const candidate = base + ext;
    if (existsSync(candidate)) return normalizePath(candidate);
  }

  return null;
}
