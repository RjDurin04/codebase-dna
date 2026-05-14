/**
 * Shared type definitions for codebase-dna.
 */

/** Supported languages for analysis */
export type Language = "typescript" | "javascript" | "tsx" | "jsx" | "php";

/** A tracked source file */
export interface TrackedFile {
  path: string;
  hash: string;
  language: Language;
  lastScanned: number;
}

/** Convention categories we extract */
export type ConventionCategory =
  | "naming_files"
  | "naming_variables"
  | "naming_functions"
  | "naming_classes"
  | "imports_style"
  | "async_pattern"
  | "error_handling"
  | "export_style"
  | "type_style"
  | "function_style"
  | "variable_declarations";

/** A single discovered convention */
export interface Convention {
  id?: number;
  category: ConventionCategory;
  name: string;
  dominantPattern: string;
  confidence: number;
  totalOccurrences: number;
  examples: ConventionExample[];
  lastUpdated: number;
}

export interface ConventionExample {
  file: string;
  code: string;
  line: number;
}

/** User-pinned convention signal. Useful when statistics are weak or mixed. */
export interface ConventionOverride {
  category: ConventionCategory;
  dominantPattern: string;
  name?: string;
  confidence?: number;
}

/** An inferred architectural boundary */
export interface ArchBoundary {
  id?: number;
  layerName: string;
  directoryPattern: string;
  allowedImports: string[];
  forbiddenImports: string[];
  observedImports?: string[];
  role?: string;
  source?: "inferred" | "override";
  confidence?: number;
  fileCount: number;
  lastUpdated: number;
}

/** Import direction between directories */
export interface ImportEdge {
  sourceDir: string;
  targetDir: string;
  count: number;
}

/** Static call edge between symbols */
export interface CallEdge {
  callerFile: string;
  callerSymbol: string;
  calleeName: string;
  calleeKind: "identifier" | "member" | "new" | "dynamic";
  line: number;
  confidence: number;
  targetFile?: string | null;
  targetSymbol?: string | null;
  resolution?: "local" | "import" | "param-type" | "self" | "local-alias" | "external" | "unresolved";
}

/** Static contract signals for a function or method */
export interface BehavioralContract {
  id?: number;
  filePath: string;
  symbolName: string;
  symbolKind: "function" | "method" | "class" | "arrow";
  exported: boolean;
  params: ContractParam[];
  returnType: string | null;
  throws: string[];
  sideEffects: SideEffect[];
  guards: string[];
  signature: string;
  hash: string;
  confidence?: number;
  provenance?: ContractProvenance;
  lastUpdated: number;
}

export interface ContractParam {
  name: string;
  type: string | null;
  optional: boolean;
  defaultValue: string | null;
}

export type SideEffect =
  | "console"
  | "fs"
  | "network"
  | "dom"
  | "process"
  | "global_mutation"
  | "database";

/** How a static contract signal was produced */
export type ContractProvenance = "extracted" | "heuristic";

/** A point-in-time snapshot for verification */
export interface Snapshot {
  id?: number;
  createdAt: number;
  contractsHash: string;
  conventionsHash: string;
  boundariesHash: string;
  contractsJson: string;
  conventionsJson: string;
  boundariesJson: string;
  importEdgesJson: string;
  filesJson: string;
  isBaseline: boolean;
}

/** Verification violation */
export interface Violation {
  type: "convention" | "architecture" | "contract";
  severity: "error" | "warning" | "info";
  file: string;
  line?: number;
  message: string;
  expected?: string;
  actual?: string;
  suggestion?: string;
}

/** Explicit boundary override — lets users pin intended architecture */
export interface BoundaryOverride {
  layer: string;
  allowedImports: string[];
  forbiddenImports?: string[];
}

/** Project configuration */
export interface DnaConfig {
  rootDir: string;
  include: string[];
  exclude: string[];
  conventionThreshold: number;
  maxDepth: number;
  layerDepth: number;
  permissiveScoreGap: number;
  storeDir: string;
  aliasPatterns: string[];
  aliasSourceDirs: string[];  // directories to probe when resolving aliases (replaces hardcoded "src")
  architectureMode: "strict" | "permissive";
  namingExemptions: string[];
  conventionOverrides: ConventionOverride[];  // user-pinned conventions when statistical signals are weak
  boundaryRoleHints: Record<string, string>;  // optional directory-name -> role hints for non-standard names
  boundaryOverrides: BoundaryOverride[];  // user-pinned architecture rules (use "(root)" for root files)
  maxFileSize: number;  // skip files larger than this (bytes) to prevent OOM on generated/minified bundles
  readOnly?: boolean;  // MCP serve mode: block scan/baseline writes and skip the watcher
}
