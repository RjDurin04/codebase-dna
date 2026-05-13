/**
 * File watcher — watches for file changes and triggers incremental updates.
 */
import { watch, type FSWatcher } from "chokidar";
import { resolve } from "node:path";
import type { DnaConfig } from "./types.js";
import type { Store } from "./store.js";
import { fullScan } from "./scanner.js";
import { detectLanguage, normalizePath } from "./utils.js";

export class Watcher {
  private watcher: FSWatcher | null = null;
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private fileQueue = new Set<string>();
  private debounceMs = 5000; // 5s debounce for background full scan to prevent CPU spikes
  private isScanning = false;
  private scanPending = false;
  private stopping = false;

  constructor(
    private config: DnaConfig,
    private store: Store
  ) {}

  /** Start watching the configured directories */
  start(): void {
    const watchPaths = this.config.include.map((p) =>
      normalizePath(resolve(this.config.rootDir, p))
    );
    // Include config files that affect import resolution
    for (const file of ["tsconfig.json", "jsconfig.json", "package.json"]) {
      watchPaths.push(normalizePath(resolve(this.config.rootDir, file)));
    }

    this.watcher = watch(watchPaths, {
      ignored: this.config.exclude,
      persistent: true,
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
    });

    this.watcher
      .on("change", (path) => this.handleFileChange(path))
      .on("add", (path) => this.handleFileChange(path))
      .on("unlink", (path) => this.handleFileRemove(path))
      .on("error", (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[Watcher] Error: ${msg}`);
      });
  }

  /** Stop watching */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();

    // Wait for any active scan to finish (with timeout) to prevent SQLite database corruption
    let waitMs = 0;
    const maxWaitMs = 30_000;
    while (this.isScanning && waitMs < maxWaitMs) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      waitMs += 50;
    }
    if (this.isScanning) {
      console.error("[Watcher] Warning: Active scan did not complete within 30s — forcing shutdown.");
    }
  }

  private triggerIncrementalScan(): void {
    const existing = this.debounceTimers.get("global");
    if (existing) clearTimeout(existing);

    this.debounceTimers.set(
      "global",
      setTimeout(async () => {
        this.debounceTimers.delete("global");
        if (this.isScanning) {
          this.scanPending = true;
          return;
        }
        this.isScanning = true;
        
        const filesToProcess = Array.from(this.fileQueue);
        this.fileQueue.clear();

        try {
          // Always use fullScan for correctness — conventions are statistical
          // and require full-codebase data. The 5s debounce ensures this
          // doesn't fire on every keystroke. Watcher scans intentionally do
          // not create snapshots; dna_verify compares against explicit user
          // baselines created by dna_scan or dna_accept_baseline.
          await fullScan(this.config, this.store, false);
        } catch (err: any) {
          console.error(`[Watcher] Background scan failed: ${err.message}`);
        } finally {
          this.isScanning = false;
          if (this.scanPending && !this.stopping) {
            this.scanPending = false;
            this.triggerIncrementalScan();
          }
        }
      }, this.debounceMs)
    );
  }

  private handleFileChange(filePath: string): void {
    const normalized = normalizePath(filePath);
    const lang = detectLanguage(normalized);
    if (!lang && !normalized.endsWith(".json")) return;
    this.fileQueue.add(normalized);
    this.triggerIncrementalScan();
  }

  private handleFileRemove(filePath: string): void {
    const normalized = normalizePath(filePath);
    // Queue the file for processing. The debounced fullScan will identify
    // that the file no longer exists on disk and remove it from the store.
    this.fileQueue.add(normalized);
    this.triggerIncrementalScan();
  }
}
