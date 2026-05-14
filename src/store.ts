/**
 * SQLite database layer for codebase-dna.
 * Manages all persistent state: files, conventions, boundaries, contracts, snapshots.
 */
import Database from "better-sqlite3";
import { mkdirSync, existsSync, rmSync, renameSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import type {
  TrackedFile,
  Convention,
  ArchBoundary,
  BehavioralContract,
  CallEdge,
  Snapshot,
  DnaConfig,
} from "./types.js";

function symbolLeaf(symbol: string | null | undefined): string | null {
  if (!symbol) return null;
  const parts = symbol.split(/::|\./);
  return parts[parts.length - 1] || symbol;
}

export class Store {
  private db: Database.Database;

  constructor(config: DnaConfig) {
    const storeDir = isAbsolute(config.storeDir) ? config.storeDir : join(config.rootDir, config.storeDir);
    if (!existsSync(storeDir)) mkdirSync(storeDir, { recursive: true });

    const dbPath = join(storeDir, "dna.db");
    try {
      this.db = new Database(dbPath);
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("foreign_keys = ON");
      this.migrate();
    } catch (err: any) {
      console.warn(`[codebase-dna] Warning: Database corrupted or failed to migrate (${err.message}). Backing up and recreating...`);
      if (existsSync(dbPath)) {
        try { renameSync(dbPath, dbPath + ".corrupt.bak"); } catch (e) { /* ignore */ }
        try { renameSync(dbPath + "-wal", dbPath + "-wal.corrupt.bak"); } catch (e) { /* ignore */ }
        try { renameSync(dbPath + "-shm", dbPath + "-shm.corrupt.bak"); } catch (e) { /* ignore */ }
      }
      this.db = new Database(dbPath);
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("foreign_keys = ON");
      this.migrate();
    }
  }

  // --- Transactions ---
  transaction<T>(cb: () => T): T {
    return this.db.transaction(cb)();
  }

  private migrate(): void {
    const currentVersion = (this.db.pragma("user_version") as Array<{user_version: number}>)[0]?.user_version ?? 0;

    // Version 1: Initial schema
    if (currentVersion < 1) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS files (
          path TEXT PRIMARY KEY,
          hash TEXT NOT NULL,
          language TEXT NOT NULL,
          last_scanned INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS conventions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          category TEXT NOT NULL,
          name TEXT NOT NULL,
          dominant_pattern TEXT NOT NULL,
          confidence REAL NOT NULL,
          total_occurrences INTEGER NOT NULL,
          examples TEXT NOT NULL DEFAULT '[]',
          last_updated INTEGER NOT NULL,
          UNIQUE(category, name)
        );

        CREATE TABLE IF NOT EXISTS boundaries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          layer_name TEXT NOT NULL,
          directory_pattern TEXT NOT NULL UNIQUE,
          allowed_imports TEXT NOT NULL DEFAULT '[]',
          forbidden_imports TEXT NOT NULL DEFAULT '[]',
          observed_imports TEXT NOT NULL DEFAULT '[]',
          role TEXT NOT NULL DEFAULT 'unknown',
          source TEXT NOT NULL DEFAULT 'inferred',
          confidence REAL NOT NULL DEFAULT 0.5,
          file_count INTEGER NOT NULL DEFAULT 0,
          last_updated INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS contracts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          file_path TEXT NOT NULL,
          symbol_name TEXT NOT NULL,
          symbol_kind TEXT NOT NULL,
          exported INTEGER NOT NULL DEFAULT 0,
          params TEXT NOT NULL DEFAULT '[]',
          return_type TEXT,
          throws TEXT NOT NULL DEFAULT '[]',
          side_effects TEXT NOT NULL DEFAULT '[]',
          guards TEXT NOT NULL DEFAULT '[]',
          signature TEXT NOT NULL DEFAULT '',
          hash TEXT NOT NULL,
          confidence REAL NOT NULL DEFAULT 0.7,
          provenance TEXT NOT NULL DEFAULT 'heuristic',
          last_updated INTEGER NOT NULL,
          UNIQUE(file_path, symbol_name, symbol_kind)
        );

        CREATE TABLE IF NOT EXISTS import_edges (
          source_file TEXT NOT NULL,
          target_file TEXT NOT NULL,
          specifiers TEXT NOT NULL DEFAULT '[]',
          PRIMARY KEY (source_file, target_file)
        );

        CREATE TABLE IF NOT EXISTS call_edges (
          caller_file TEXT NOT NULL,
          caller_symbol TEXT NOT NULL,
          callee_name TEXT NOT NULL,
          callee_kind TEXT NOT NULL,
          callee_leaf TEXT NOT NULL DEFAULT '',
          line INTEGER NOT NULL,
          confidence REAL NOT NULL DEFAULT 0.5,
          target_file TEXT,
          target_symbol TEXT,
          target_leaf TEXT,
          resolution TEXT NOT NULL DEFAULT 'unresolved',
          PRIMARY KEY (caller_file, caller_symbol, callee_name, line)
        );

        CREATE TABLE IF NOT EXISTS snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created_at INTEGER NOT NULL,
          contracts_hash TEXT NOT NULL,
          conventions_hash TEXT NOT NULL,
          boundaries_hash TEXT NOT NULL,
          contracts_json TEXT NOT NULL DEFAULT '{}',
          conventions_json TEXT NOT NULL DEFAULT '{}',
          boundaries_json TEXT NOT NULL DEFAULT '{}',
          import_edges_json TEXT NOT NULL DEFAULT '[]',
          tracked_files_json TEXT NOT NULL DEFAULT '[]',
          is_baseline INTEGER NOT NULL DEFAULT 0
        );

        CREATE INDEX IF NOT EXISTS idx_contracts_file ON contracts(file_path);
        CREATE INDEX IF NOT EXISTS idx_contracts_symbol ON contracts(symbol_name);
        CREATE INDEX IF NOT EXISTS idx_import_source ON import_edges(source_file);
        CREATE INDEX IF NOT EXISTS idx_import_target ON import_edges(target_file);
        CREATE INDEX IF NOT EXISTS idx_call_caller ON call_edges(caller_symbol);
        CREATE INDEX IF NOT EXISTS idx_call_callee ON call_edges(callee_name);
        CREATE INDEX IF NOT EXISTS idx_call_callee_leaf ON call_edges(callee_leaf);
        CREATE INDEX IF NOT EXISTS idx_call_target_leaf ON call_edges(target_leaf);
      `);
      this.db.pragma("user_version = 1");
    }

    // Version 2: Add confidence/provenance metadata for contract honesty.
    if (currentVersion < 2) {
      const columns = this.db.pragma("table_info(contracts)") as Array<{ name: string }>;
      const columnNames = new Set(columns.map((c) => c.name));
      if (!columnNames.has("confidence")) {
        this.db.exec("ALTER TABLE contracts ADD COLUMN confidence REAL NOT NULL DEFAULT 0.7");
      }
      if (!columnNames.has("provenance")) {
        this.db.exec("ALTER TABLE contracts ADD COLUMN provenance TEXT NOT NULL DEFAULT 'heuristic'");
      }
      this.db.pragma("user_version = 2");
    }

    // Version 3: Add boundary trust metadata and call graph storage.
    if (currentVersion < 3) {
      const boundaryColumns = this.db.pragma("table_info(boundaries)") as Array<{ name: string }>;
      const boundaryColumnNames = new Set(boundaryColumns.map((c) => c.name));
      if (!boundaryColumnNames.has("observed_imports")) {
        this.db.exec("ALTER TABLE boundaries ADD COLUMN observed_imports TEXT NOT NULL DEFAULT '[]'");
      }
      if (!boundaryColumnNames.has("role")) {
        this.db.exec("ALTER TABLE boundaries ADD COLUMN role TEXT NOT NULL DEFAULT 'unknown'");
      }
      if (!boundaryColumnNames.has("source")) {
        this.db.exec("ALTER TABLE boundaries ADD COLUMN source TEXT NOT NULL DEFAULT 'inferred'");
      }
      if (!boundaryColumnNames.has("confidence")) {
        this.db.exec("ALTER TABLE boundaries ADD COLUMN confidence REAL NOT NULL DEFAULT 0.5");
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS call_edges (
          caller_file TEXT NOT NULL,
          caller_symbol TEXT NOT NULL,
          callee_name TEXT NOT NULL,
          callee_kind TEXT NOT NULL,
          callee_leaf TEXT NOT NULL DEFAULT '',
          line INTEGER NOT NULL,
          confidence REAL NOT NULL DEFAULT 0.5,
          target_file TEXT,
          target_symbol TEXT,
          target_leaf TEXT,
          resolution TEXT NOT NULL DEFAULT 'unresolved',
          PRIMARY KEY (caller_file, caller_symbol, callee_name, line)
        );
        CREATE INDEX IF NOT EXISTS idx_call_caller ON call_edges(caller_symbol);
        CREATE INDEX IF NOT EXISTS idx_call_callee ON call_edges(callee_name);
        CREATE INDEX IF NOT EXISTS idx_call_callee_leaf ON call_edges(callee_leaf);
        CREATE INDEX IF NOT EXISTS idx_call_target_leaf ON call_edges(target_leaf);
      `);
      this.db.pragma("user_version = 3");
    }

    // Version 4: Add optional resolved call graph targets.
    if (currentVersion < 4) {
      const callColumns = this.db.pragma("table_info(call_edges)") as Array<{ name: string }>;
      const callColumnNames = new Set(callColumns.map((c) => c.name));
      if (!callColumnNames.has("target_file")) {
        this.db.exec("ALTER TABLE call_edges ADD COLUMN target_file TEXT");
      }
      if (!callColumnNames.has("target_symbol")) {
        this.db.exec("ALTER TABLE call_edges ADD COLUMN target_symbol TEXT");
      }
      if (!callColumnNames.has("resolution")) {
        this.db.exec("ALTER TABLE call_edges ADD COLUMN resolution TEXT NOT NULL DEFAULT 'unresolved'");
      }
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_call_target_symbol ON call_edges(target_symbol)");
      this.db.pragma("user_version = 4");
    }

    // Version 5: Add leaf columns for indexed caller/callee lookup by method name.
    if (currentVersion < 5) {
      const callColumns = this.db.pragma("table_info(call_edges)") as Array<{ name: string }>;
      const callColumnNames = new Set(callColumns.map((c) => c.name));
      if (!callColumnNames.has("callee_leaf")) {
        this.db.exec("ALTER TABLE call_edges ADD COLUMN callee_leaf TEXT NOT NULL DEFAULT ''");
      }
      if (!callColumnNames.has("target_leaf")) {
        this.db.exec("ALTER TABLE call_edges ADD COLUMN target_leaf TEXT");
      }

      const rows = this.db
        .prepare("SELECT rowid, callee_name, target_symbol FROM call_edges")
        .all() as Array<{ rowid: number; callee_name: string; target_symbol: string | null }>;
      const update = this.db.prepare("UPDATE call_edges SET callee_leaf = ?, target_leaf = ? WHERE rowid = ?");
      for (const row of rows) {
        update.run(symbolLeaf(row.callee_name) ?? "", symbolLeaf(row.target_symbol), row.rowid);
      }

      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_call_callee_leaf ON call_edges(callee_leaf);
        CREATE INDEX IF NOT EXISTS idx_call_target_leaf ON call_edges(target_leaf);
      `);
      this.db.pragma("user_version = 5");
    }
  }

  // --- File tracking ---

  upsertFile(file: TrackedFile): void {
    this.db
      .prepare(
        `INSERT INTO files (path, hash, language, last_scanned)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET hash=?, language=?, last_scanned=?`
      )
      .run(
        file.path, file.hash, file.language, file.lastScanned,
        file.hash, file.language, file.lastScanned
      );
  }

  getFile(path: string): TrackedFile | undefined {
    const row = this.db
      .prepare("SELECT * FROM files WHERE path = ?")
      .get(path) as any;
    if (!row) return undefined;
    return {
      path: row.path,
      hash: row.hash,
      language: row.language,
      lastScanned: row.last_scanned,
    };
  }

  removeFile(path: string): void {
    this.db.prepare("DELETE FROM files WHERE path = ?").run(path);
    this.db.prepare("DELETE FROM contracts WHERE file_path = ?").run(path);
    this.db.prepare("DELETE FROM call_edges WHERE caller_file = ?").run(path);
    this.db
      .prepare(
        "DELETE FROM import_edges WHERE source_file = ? OR target_file = ?"
      )
      .run(path, path);
  }

  getAllFiles(): TrackedFile[] {
    const rows = this.db.prepare("SELECT * FROM files").all() as any[];
    return rows.map((r) => ({
      path: r.path,
      hash: r.hash,
      language: r.language,
      lastScanned: r.last_scanned,
    }));
  }

  // --- Conventions ---

  upsertConvention(conv: Convention): void {
    this.db
      .prepare(
        `INSERT INTO conventions (category, name, dominant_pattern, confidence,
          total_occurrences, examples, last_updated)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(category, name) DO UPDATE SET
          dominant_pattern=?, confidence=?, total_occurrences=?,
          examples=?, last_updated=?`
      )
      .run(
        conv.category, conv.name, conv.dominantPattern, conv.confidence,
        conv.totalOccurrences, JSON.stringify(conv.examples), conv.lastUpdated,
        conv.dominantPattern, conv.confidence, conv.totalOccurrences,
        JSON.stringify(conv.examples), conv.lastUpdated
      );
  }

  getAllConventions(): Convention[] {
    const rows = this.db.prepare("SELECT * FROM conventions").all() as any[];
    return rows.map((r) => ({
      id: r.id,
      category: r.category,
      name: r.name,
      dominantPattern: r.dominant_pattern,
      confidence: r.confidence,
      totalOccurrences: r.total_occurrences,
      examples: this.safeParse(r.examples, []),
      lastUpdated: r.last_updated,
    }));
  }

  clearConventions(): void {
    this.db.prepare("DELETE FROM conventions").run();
  }

  // --- Boundaries ---

  upsertBoundary(b: ArchBoundary): void {
    const observedImports = b.observedImports ?? [];
    const role = b.role ?? "unknown";
    const source = b.source ?? "inferred";
    const confidence = b.confidence ?? 0.5;

    this.db
      .prepare(
        `INSERT INTO boundaries (layer_name, directory_pattern, allowed_imports,
          forbidden_imports, observed_imports, role, source, confidence,
          file_count, last_updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(directory_pattern) DO UPDATE SET
          layer_name=?, allowed_imports=?, forbidden_imports=?,
          observed_imports=?, role=?, source=?, confidence=?,
          file_count=?, last_updated=?`
      )
      .run(
        b.layerName, b.directoryPattern,
        JSON.stringify(b.allowedImports), JSON.stringify(b.forbiddenImports),
        JSON.stringify(observedImports), role, source, confidence,
        b.fileCount, b.lastUpdated,
        b.layerName, JSON.stringify(b.allowedImports),
        JSON.stringify(b.forbiddenImports), JSON.stringify(observedImports),
        role, source, confidence, b.fileCount, b.lastUpdated
      );
  }

  getAllBoundaries(): ArchBoundary[] {
    const rows = this.db.prepare("SELECT * FROM boundaries").all() as any[];
    return rows.map((r) => ({
      id: r.id,
      layerName: r.layer_name,
      directoryPattern: r.directory_pattern,
      allowedImports: this.safeParse(r.allowed_imports, []),
      forbiddenImports: this.safeParse(r.forbidden_imports, []),
      observedImports: this.safeParse(r.observed_imports, []),
      role: r.role ?? "unknown",
      source: r.source ?? "inferred",
      confidence: typeof r.confidence === "number" ? r.confidence : 0.5,
      fileCount: r.file_count,
      lastUpdated: r.last_updated,
    }));
  }

  clearBoundaries(): void {
    this.db.prepare("DELETE FROM boundaries").run();
  }

  // --- Contracts ---

  upsertContract(c: BehavioralContract): void {
    const confidence = c.confidence ?? 0.7;
    const provenance = c.provenance ?? "heuristic";

    this.db
      .prepare(
        `INSERT INTO contracts (file_path, symbol_name, symbol_kind, exported,
          params, return_type, throws, side_effects, guards, signature,
          hash, confidence, provenance, last_updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(file_path, symbol_name, symbol_kind) DO UPDATE SET
          exported=?, params=?, return_type=?, throws=?,
          side_effects=?, guards=?, signature=?, hash=?,
          confidence=?, provenance=?, last_updated=?`
      )
      .run(
        c.filePath, c.symbolName, c.symbolKind, c.exported ? 1 : 0,
        JSON.stringify(c.params), c.returnType, JSON.stringify(c.throws),
        JSON.stringify(c.sideEffects), JSON.stringify(c.guards),
        c.signature, c.hash, confidence, provenance, c.lastUpdated,
        c.exported ? 1 : 0, JSON.stringify(c.params),
        c.returnType, JSON.stringify(c.throws), JSON.stringify(c.sideEffects),
        JSON.stringify(c.guards), c.signature, c.hash,
        confidence, provenance, c.lastUpdated
      );
  }

  getContracts(symbolName: string, filePath?: string): BehavioralContract[] {
    if (filePath) {
      const rows = this.db
        .prepare("SELECT * FROM contracts WHERE symbol_name = ? AND file_path = ?")
        .all(symbolName, filePath) as any[];
      return rows.map((r) => this.rowToContract(r));
    } else {
      const rows = this.db
        .prepare("SELECT * FROM contracts WHERE symbol_name = ? ORDER BY file_path")
        .all(symbolName) as any[];
      return rows.map((r) => this.rowToContract(r));
    }
  }

  getContractsByFile(filePath: string): BehavioralContract[] {
    const rows = this.db
      .prepare("SELECT * FROM contracts WHERE file_path = ?")
      .all(filePath) as any[];
    return rows.map((r) => this.rowToContract(r));
  }

  getAllContracts(): BehavioralContract[] {
    const rows = this.db.prepare("SELECT * FROM contracts").all() as any[];
    return rows.map((r) => this.rowToContract(r));
  }

  clearContractsForFile(filePath: string): void {
    this.db.prepare("DELETE FROM contracts WHERE file_path = ?").run(filePath);
  }

  private safeParse(json: string, fallback: any = []): any {
    try {
      return JSON.parse(json);
    } catch (err: any) {
      console.warn(`[codebase-dna] Warning: Failed to parse JSON in store. Error: ${err.message}`);
      return fallback;
    }
  }

  private rowToContract(r: any): BehavioralContract {
    return {
      id: r.id,
      filePath: r.file_path,
      symbolName: r.symbol_name,
      symbolKind: r.symbol_kind,
      exported: r.exported === 1,
      params: this.safeParse(r.params, []),
      returnType: r.return_type,
      throws: this.safeParse(r.throws, []),
      sideEffects: this.safeParse(r.side_effects, []),
      guards: this.safeParse(r.guards, []),
      signature: r.signature,
      hash: r.hash,
      confidence: typeof r.confidence === "number" ? r.confidence : 0.7,
      provenance: r.provenance ?? "heuristic",
      lastUpdated: r.last_updated,
    };
  }

  // --- Import edges ---

  upsertImportEdge(source: string, target: string, specifiers: string[]): void {
    this.db
      .prepare(
        `INSERT INTO import_edges (source_file, target_file, specifiers)
         VALUES (?, ?, ?)
         ON CONFLICT(source_file, target_file) DO UPDATE SET specifiers=?`
      )
      .run(source, target, JSON.stringify(specifiers), JSON.stringify(specifiers));
  }

  getImportsFrom(sourceFile: string): Array<{ target: string; specifiers: string[] }> {
    const rows = this.db
      .prepare("SELECT target_file, specifiers FROM import_edges WHERE source_file = ?")
      .all(sourceFile) as any[];
    return rows.map((r) => ({
      target: r.target_file,
      specifiers: this.safeParse(r.specifiers, []),
    }));
  }

  getImportersOf(targetFile: string): Array<{ source: string; specifiers: string[] }> {
    const rows = this.db
      .prepare("SELECT source_file, specifiers FROM import_edges WHERE target_file = ?")
      .all(targetFile) as any[];
    return rows.map((r) => ({
      source: r.source_file,
      specifiers: this.safeParse(r.specifiers, []),
    }));
  }

  getAllImportEdges(): Array<{ source: string; target: string; specifiers: string[] }> {
    const rows = this.db.prepare("SELECT source_file, target_file, specifiers FROM import_edges").all() as any[];
    return rows.map((r) => ({
      source: r.source_file,
      target: r.target_file,
      specifiers: this.safeParse(r.specifiers, []),
    }));
  }

  clearImportsForFile(filePath: string): void {
    this.db.prepare("DELETE FROM import_edges WHERE source_file = ?").run(filePath);
  }

  // --- Call graph ---

  upsertCallEdge(edge: CallEdge): void {
    const calleeLeaf = symbolLeaf(edge.calleeName) ?? "";
    const targetLeaf = symbolLeaf(edge.targetSymbol);
    this.db
      .prepare(
        `INSERT INTO call_edges (caller_file, caller_symbol, callee_name, callee_kind,
          callee_leaf, line, confidence, target_file, target_symbol, target_leaf, resolution)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(caller_file, caller_symbol, callee_name, line) DO UPDATE SET
          callee_kind=?, callee_leaf=?, confidence=?, target_file=?, target_symbol=?, target_leaf=?, resolution=?`
      )
      .run(
        edge.callerFile, edge.callerSymbol, edge.calleeName,
        edge.calleeKind, calleeLeaf, edge.line, edge.confidence,
        edge.targetFile ?? null, edge.targetSymbol ?? null,
        targetLeaf,
        edge.resolution ?? "unresolved",
        edge.calleeKind, calleeLeaf, edge.confidence,
        edge.targetFile ?? null, edge.targetSymbol ?? null,
        targetLeaf,
        edge.resolution ?? "unresolved"
      );
  }

  getCallees(callerSymbol: string, filePath?: string): CallEdge[] {
    const rows = filePath
      ? this.db
          .prepare("SELECT * FROM call_edges WHERE caller_symbol = ? AND caller_file = ? ORDER BY line, callee_name")
          .all(callerSymbol, filePath) as any[]
      : this.db
          .prepare("SELECT * FROM call_edges WHERE caller_symbol = ? ORDER BY caller_file, line, callee_name")
          .all(callerSymbol) as any[];
    return rows.map((r) => this.rowToCallEdge(r));
  }

  getCallers(calleeName: string): CallEdge[] {
    const isQualified = calleeName.includes(".") || calleeName.includes("::");
    const leaf = symbolLeaf(calleeName) ?? calleeName;
    const rows = isQualified
      ? this.db
          .prepare(
            `SELECT * FROM call_edges
             WHERE target_symbol = ?
                OR callee_name = ?
             ORDER BY caller_file, caller_symbol, line`
          )
          .all(calleeName, calleeName) as any[]
      : this.db
          .prepare(
            `SELECT * FROM call_edges
             WHERE target_symbol = ?
                OR callee_name = ?
                OR target_leaf = ?
                OR callee_leaf = ?
             ORDER BY caller_file, caller_symbol, line`
          )
          .all(calleeName, calleeName, leaf, leaf) as any[];
    return rows.map((r) => this.rowToCallEdge(r));
  }

  getAllCallEdges(): CallEdge[] {
    const rows = this.db.prepare("SELECT * FROM call_edges").all() as any[];
    return rows.map((r) => this.rowToCallEdge(r));
  }

  clearCallEdgesForFile(filePath: string): void {
    this.db.prepare("DELETE FROM call_edges WHERE caller_file = ?").run(filePath);
  }

  private rowToCallEdge(r: any): CallEdge {
    return {
      callerFile: r.caller_file,
      callerSymbol: r.caller_symbol,
      calleeName: r.callee_name,
      calleeKind: r.callee_kind,
      line: r.line,
      confidence: typeof r.confidence === "number" ? r.confidence : 0.5,
      targetFile: r.target_file ?? null,
      targetSymbol: r.target_symbol ?? null,
      resolution: r.resolution ?? "unresolved",
    };
  }

  // --- Snapshots ---

  createSnapshot(snap: Omit<Snapshot, "id">): number {
    const info = this.db
      .prepare(
        `INSERT INTO snapshots (created_at, contracts_hash, conventions_hash, boundaries_hash, contracts_json, conventions_json, boundaries_json, import_edges_json, tracked_files_json, is_baseline)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        snap.createdAt,
        snap.contractsHash,
        snap.conventionsHash,
        snap.boundariesHash,
        snap.contractsJson,
        snap.conventionsJson,
        snap.boundariesJson,
        snap.importEdgesJson,
        snap.filesJson,
        snap.isBaseline ? 1 : 0
      );
    // Retention policy: cap non-baselines at 10, baselines at 5 after the new snapshot is stored.
    this.db.prepare(
      "DELETE FROM snapshots WHERE is_baseline = 0 AND id NOT IN (SELECT id FROM snapshots WHERE is_baseline = 0 ORDER BY created_at DESC, id DESC LIMIT 10)"
    ).run();
    this.db.prepare(
      "DELETE FROM snapshots WHERE is_baseline = 1 AND id NOT IN (SELECT id FROM snapshots WHERE is_baseline = 1 ORDER BY created_at DESC, id DESC LIMIT 5)"
    ).run();
    return Number(info.lastInsertRowid);
  }

  getLatestSnapshot(baselineOnly: boolean = false): Snapshot | undefined {
    if (baselineOnly) {
      const row = this.db
        .prepare("SELECT * FROM snapshots WHERE is_baseline = 1 ORDER BY created_at DESC, id DESC LIMIT 1")
        .get() as any;
      if (!row) return undefined;
      return this.rowToSnapshot(row);
    } else {
      const row = this.db
        .prepare("SELECT * FROM snapshots ORDER BY created_at DESC, id DESC LIMIT 1")
        .get() as any;
      if (!row) return undefined;
      return this.rowToSnapshot(row);
    }
  }

  getPreviousSnapshot(): Snapshot | undefined {
    const row = this.db
      .prepare("SELECT * FROM snapshots ORDER BY created_at DESC, id DESC LIMIT 1 OFFSET 1")
      .get() as any;
    if (!row) return undefined;
    return this.rowToSnapshot(row);
  }

  // Note: DB column is "tracked_files_json" but the TS field is "filesJson".
  // This mismatch is intentional — the DB column name was chosen for clarity
  // in raw SQL queries, while the TS field uses the shorter convention.
  private rowToSnapshot(row: any): Snapshot {
    return {
      id: row.id,
      createdAt: row.created_at,
      contractsHash: row.contracts_hash,
      conventionsHash: row.conventions_hash,
      boundariesHash: row.boundaries_hash,
      contractsJson: row.contracts_json,
      conventionsJson: row.conventions_json,
      boundariesJson: row.boundaries_json,
      importEdgesJson: row.import_edges_json || '[]',
      filesJson: row.tracked_files_json || '[]',
      isBaseline: row.is_baseline === 1,
    };
  }

  close(): void {
    this.db.close();
  }
}
