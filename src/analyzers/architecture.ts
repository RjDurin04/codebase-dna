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
import type { ArchBoundary, BoundaryOverride } from "../types.js";
import { now, getTopDir } from "../utils.js";

function inferRole(dir: string, roleHints: Record<string, string> = {}): string {
  const parts = dir.split("/");
  const name = parts[parts.length - 1]?.toLowerCase() ?? "";
  const hinted = roleHints[dir] ?? roleHints[name];
  if (hinted) return hinted;
  if (["routes", "route", "pages", "api", "http", "controllers", "controller", "handlers", "handler", "middleware", "requests"].includes(name)) return "entrypoint";
  if (["services", "service", "usecases", "use-cases", "actions", "jobs", "listeners", "policies"].includes(name)) return "service";
  if (["repositories", "repository", "repo", "dao"].includes(name)) return "repository";
  if (["db", "database", "models", "model", "schema", "schemas", "migrations", "seeders", "factories"].includes(name)) return "data";
  if (["utils", "util", "helpers", "helper", "shared", "lib", "core"].includes(name)) return "foundation";
  if (["tools", "tooling", "scripts", "bin", "cli"].includes(name)) return "tooling";
  if (["config", "configs", "constants", "providers"].includes(name)) return "configuration";
  if (["server", "app", "main", "bootstrap"].includes(name)) return "composition";
  return "unknown";
}

function boundaryConfidence(
  score: number,
  role: string,
  reciprocalEdges: number,
  observedImports: number,
  importedByCount: number
): number {
  let confidence = 0.45;
  confidence += Math.min(Math.abs(score) * 0.12, 0.3);
  if (role !== "unknown") confidence += 0.1;
  if (observedImports + importedByCount >= 3) confidence += 0.08;
  if (reciprocalEdges > 0) confidence -= Math.min(reciprocalEdges * 0.15, 0.35);
  return Math.round(Math.max(0.2, Math.min(confidence, 0.9)) * 100) / 100;
}

/** Analyze architecture from the store's file and import data */
export function analyzeArchitecture(
  store: Store,
  rootDir: string,
  layerDepth: number = 2,
  mode: "strict" | "permissive" = "strict",
  permissiveScoreGap: number = 1,
  roleHints: Record<string, string> = {}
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
    const observedImports = [...(importsFrom.get(dir) ?? new Set<string>())].sort();
    const role = inferRole(dir, roleHints);
    const reciprocalEdges = observedImports.filter((otherDir) => importsFrom.get(otherDir)?.has(dir)).length;
    const confidence = boundaryConfidence(
      dirScore,
      role,
      reciprocalEdges,
      observedImports.length,
      importedBy.get(dir)?.size ?? 0
    );

    for (const otherDir of allDirs) {
      if (otherDir === dir) continue;
      if (observedImports.includes(otherDir)) {
        allowedImports.push(otherDir);
        continue;
      }
      const otherScore = scores.get(otherDir) ?? 0;
      // In permissive mode, allow imports within a small score gap (peer layers)
      const scoreGap = mode === "permissive" ? permissiveScoreGap : 0;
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
      observedImports,
      role,
      source: "inferred",
      confidence,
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
        source: "override",
        confidence: 1,
      });
    } else {
      result.push(boundary);
    }
  }

  return result;
}

export interface BoundarySuggestion {
  note: string;
  boundaryOverrides: BoundaryOverride[];
  suggestionMetadata: Array<{
    layer: string;
    confidence: "high" | "medium" | "low";
    confidenceScore: number;
    warning?: string;
  }>;
  warnings: string[];
}

function confidenceLabel(score: number): "high" | "medium" | "low" {
  if (score >= 0.75) return "high";
  if (score >= 0.55) return "medium";
  return "low";
}

export function suggestBoundaryOverrides(boundaries: ArchBoundary[]): BoundarySuggestion {
  const sorted = [...boundaries].sort((a, b) => a.directoryPattern.localeCompare(b.directoryPattern));
  const warnings: string[] = [
    "These suggestions are advisory only. They are not enforced unless copied into codebase-dna.config.json as boundaryOverrides.",
  ];

  const boundaryOverrides: BoundaryOverride[] = [];
  const suggestionMetadata: BoundarySuggestion["suggestionMetadata"] = [];

  for (const boundary of sorted) {
    if (boundary.source === "override") continue;

    const confidenceScore = boundary.confidence ?? 0.5;
    const label = confidenceLabel(confidenceScore);
    let warning: string | undefined;

    if (label === "low") {
      warning = "Low confidence: review manually before enforcing.";
    } else if ((boundary.observedImports ?? []).length > 0 && boundary.forbiddenImports.length > 0) {
      warning = "Observed imports were kept allowed; forbidden imports are inferred from dependency direction only.";
    }

    boundaryOverrides.push({
      layer: boundary.directoryPattern,
      allowedImports: [...boundary.allowedImports].sort(),
      forbiddenImports: [...boundary.forbiddenImports].sort(),
    });
    suggestionMetadata.push({
      layer: boundary.directoryPattern,
      confidence: label,
      confidenceScore,
      ...(warning ? { warning } : {}),
    });
  }

  if (boundaryOverrides.length === 0) {
    warnings.push("No inferred boundaries are available to suggest. Run a scan first or add more import edges.");
  }

  return {
    note: "Copy boundaryOverrides into codebase-dna.config.json only after review. Suggested rules never become enforced automatically.",
    boundaryOverrides,
    suggestionMetadata,
    warnings,
  };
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
    const source = fromBoundary.source ?? "inferred";
    const confidence = fromBoundary.confidence ?? 0.5;
    const suggestion = fromBoundary.allowedImports.length > 0
      ? `Import from ${fromBoundary.allowedImports.join(" or ")} instead`
      : undefined;

    if (source !== "override") {
      return {
        allowed: true,
        severity: "warning",
        reason: `Advisory inferred boundary (${Math.round(confidence * 100)}% confidence): import from '${fromDir}' to '${toDir}' moves against the inferred dependency direction. Add a boundaryOverride to enforce this rule.`,
        suggestion,
      };
    }

    return {
      allowed: false,
      severity: mode === "strict" ? "error" : "warning",
      reason: `Import from '${fromDir}' to '${toDir}' violates explicit architectural boundary override`,
      suggestion,
    };
  }

  if (fromBoundary.allowedImports.includes(toDir)) {
    const label = fromBoundary.source === "override" ? "explicit boundary policy" : "inferred dependency direction";
    return { allowed: true, severity: "info", reason: `Import from '${fromDir}' to '${toDir}' follows the ${label}` };
  }

  return {
    allowed: true,
    severity: "info",
    reason: `No explicit rule for '${fromDir}' → '${toDir}'; allowed by default`,
  };
}
