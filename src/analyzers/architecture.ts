/**
 * Architecture analyzer — infers architectural boundaries from
 * directory topology and import flow analysis.
 *
 * Instead of hardcoded keyword matching, this uses the import graph
 * to discover layer hierarchy automatically:
 *   - Directories imported by many others but importing few = foundation (low layer)
 *   - Directories importing many others but imported by few = consumer (high layer)
 */
import type { Store } from "../store.js";
import type { ArchBoundary } from "../types.js";
import { now, getTopDir } from "../utils.js";

/** Analyze architecture from the store's file and import data */
export function analyzeArchitecture(
  store: Store,
  rootDir: string,
  layerDepth: number = 2,
  mode: "strict" | "permissive" = "strict"
): ArchBoundary[] {
  const files = store.getAllFiles();
  const edges = store.getAllImportEdges();

  // Step 1: Group files into directories at configured depth
  const dirFiles = new Map<string, string[]>();
  for (const f of files) {
    const dir = getTopDir(f.path, rootDir, layerDepth);
    if (!dirFiles.has(dir)) dirFiles.set(dir, []);
    dirFiles.get(dir)!.push(f.path);
  }

  if (dirFiles.size === 0) return [];

  // Step 2: Build import graph between directories
  const dirImports = new Map<string, Map<string, number>>(); // fromDir -> toDir -> count
  const importedBy = new Map<string, Set<string>>();        // toDir -> Set of fromDirs
  const importsFrom = new Map<string, Set<string>>();         // fromDir -> Set of toDirs

  for (const edge of edges) {
    const sourceDir = getTopDir(edge.source, rootDir, layerDepth);
    const targetDir = getTopDir(edge.target, rootDir, layerDepth);

    if (!sourceDir || !targetDir || sourceDir === targetDir) continue;

    if (!dirImports.has(sourceDir)) dirImports.set(sourceDir, new Map());
    const targets = dirImports.get(sourceDir)!;
    targets.set(targetDir, (targets.get(targetDir) ?? 0) + 1);

    if (!importsFrom.has(sourceDir)) importsFrom.set(sourceDir, new Set());
    if (!importedBy.has(targetDir)) importedBy.set(targetDir, new Set());
    importsFrom.get(sourceDir)!.add(targetDir);
    importedBy.get(targetDir)!.add(sourceDir);
  }

  const allDirs = Array.from(dirFiles.keys());

  // Step 3: Compute dependency scores
  // score = (number of unique dirs importing FROM this dir) - (number of unique dirs this dir imports)
  // High score = foundation layer (imported by many, imports few)
  // Low score  = consumer layer (imports many, imported by few)
  const scores = new Map<string, number>();
  for (const dir of allDirs) {
    const inDeg = importedBy.get(dir)?.size ?? 0;
    const outDeg = importsFrom.get(dir)?.size ?? 0;
    scores.set(dir, inDeg - outDeg);
  }

  // Sort by score descending: foundations first, consumers last
  const sortedDirs = [...allDirs].sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0));

  // Step 4: Build boundaries
  // A directory can import from any directory with score >= its own (foundations and peers).
  // A directory should NOT import from directories with lower score (consumers / higher layers).
  const boundaries: ArchBoundary[] = [];
  const timestamp = now();

  for (const dir of sortedDirs) {
    const dirScore = scores.get(dir) ?? 0;
    const fileCount = dirFiles.get(dir)?.length ?? 0;

    const allowedImports: string[] = [];
    const forbiddenImports: string[] = [];

    for (const otherDir of allDirs) {
      if (otherDir === dir) continue;
      const otherScore = scores.get(otherDir) ?? 0;
      // In permissive mode, allow imports within a small score gap (peer layers)
      const scoreGap = mode === "permissive" ? 1 : 0;
      if (otherScore + scoreGap >= dirScore) {
        allowedImports.push(otherDir);
      } else {
        forbiddenImports.push(otherDir);
      }
    }

    boundaries.push({
      layerName: dir,
      directoryPattern: dir,
      allowedImports,
      forbiddenImports,
      fileCount,
      lastUpdated: timestamp,
    });
  }

  return boundaries;
}

/**
 * Apply user-defined boundary overrides on top of inferred boundaries.
 * Overrides take precedence — if a user explicitly pins a layer's rules,
 * those replace the inferred ones. This prevents the engine from
 * "learning" existing bad imports as allowed rules.
 */
export function applyBoundaryOverrides(
  inferred: ArchBoundary[],
  overrides: Array<{ layer: string; allowedImports: string[]; forbiddenImports?: string[] }>
): ArchBoundary[] {
  if (!overrides || overrides.length === 0) return inferred;

  const overrideMap = new Map(overrides.map(o => [o.layer, o]));
  const result: ArchBoundary[] = [];

  for (const boundary of inferred) {
    const override = overrideMap.get(boundary.layerName) ?? overrideMap.get(boundary.directoryPattern);
    if (override) {
      // User-pinned rules replace inferred ones entirely
      result.push({
        ...boundary,
        allowedImports: override.allowedImports,
        forbiddenImports: override.forbiddenImports ?? boundary.forbiddenImports,
      });
    } else {
      result.push(boundary);
    }
  }

  return result;
}

/** Check if an import from one file to another is allowed */
export function checkImportAllowed(
  boundaries: ArchBoundary[],
  fromFile: string,
  toFile: string,
  rootDir: string,
  layerDepth: number = 2,
  mode: "strict" | "permissive" = "strict"
): { allowed: boolean; reason: string; severity: "error" | "warning" | "info"; suggestion?: string } {
  const fromDir = getTopDir(fromFile, rootDir, layerDepth);
  const toDir = getTopDir(toFile, rootDir, layerDepth);

  if (fromDir === toDir) {
    return { allowed: true, severity: "info", reason: "Same directory — always allowed" };
  }

  const fromBoundary = boundaries.find((b) => b.directoryPattern === fromDir);
  if (!fromBoundary) {
    return {
      allowed: true,
      severity: "warning",
      reason: `Source directory '${fromDir}' is not tracked — allowing by default`,
    };
  }

  if (fromBoundary.forbiddenImports.includes(toDir)) {
    const suggestion = fromBoundary.allowedImports.length > 0
      ? `Import from ${fromBoundary.allowedImports.join(" or ")} instead`
      : undefined;

    return {
      allowed: false,
      severity: mode === "strict" ? "error" : "warning",
      reason: `Import from '${fromDir}' to '${toDir}' violates inferred architectural boundary: '${toDir}' is a consumer layer that depends on '${fromDir}'`,
      suggestion,
    };
  }

  if (fromBoundary.allowedImports.includes(toDir)) {
    return { allowed: true, severity: "info", reason: `Import from '${fromDir}' to '${toDir}' follows the inferred dependency direction` };
  }

  return {
    allowed: true,
    severity: "info",
    reason: `No explicit rule for '${fromDir}' → '${toDir}'; allowed by default`,
  };
}
