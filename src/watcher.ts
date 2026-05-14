/**
 * File watcher — watches for file changes and triggers incremental updates.
 */
import { watch, type FSWatcher } from "chokidar";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import type { DnaConfig } from "./types.js";
import type { Store } from "./store.js";
import { fullScan, scanFileStaticSignals } from "./scanner.js";
import { detectLanguage, normalizePath } from "./utils.js";
import { loadConfig } from "./config.js";

export class Watcher {
  private watcher: FSWatcher | null = null;
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private fileQueue = new Set<string>();
  private incrementalDebounceMs = 250;
  private fullRefreshDebounceMs = 5000; // 5s debounce for statistical project-wide analyses
  private isScanning = false;
  private incrementalPending = false;
  private fullRefreshPending = false;
  private stopping = false;

  constructor(
    private config: DnaConfig,
    private store: Store
  ) {}

  /** Start watching the configured directories */
  start(): void {
    if (this.watcher) return;
    const watchPaths = this.config.include.map((p) =>
      normalizePath(resolve(this.config.rootDir, p))
    );
    // Include config files that affect import resolution
    for (const file of ["codebase-dna.config.json", "tsconfig.json", "jsconfig.json", "package.json", "composer.json"]) {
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

  private triggerFullRefresh(): void {
    const existing = this.debounceTimers.get("full");
    if (existing) clearTimeout(existing);

    this.debounceTimers.set(
      "full",
      setTimeout(async () => {
        this.debounceTimers.delete("full");
        if (this.isScanning) {
          this.fullRefreshPending = true;
          return;
        }
        this.isScanning = true;

        try {
          await fullScan(this.config, this.store, false);
        } catch (err: any) {
          console.error(`[Watcher] Background scan failed: ${err.message}`);
        } finally {
          this.isScanning = false;
          if (this.incrementalPending && !this.stopping) {
            this.incrementalPending = false;
            this.triggerIncrementalScan();
          } else if (this.fullRefreshPending && !this.stopping) {
            this.fullRefreshPending = false;
            this.triggerFullRefresh();
          }
        }
      }, this.fullRefreshDebounceMs)
    );
  }

  private triggerIncrementalScan(): void {
    const existing = this.debounceTimers.get("incremental");
    if (existing) clearTimeout(existing);

    this.debounceTimers.set(
      "incremental",
      setTimeout(async () => {
        this.debounceTimers.delete("incremental");
        if (this.isScanning) {
          this.incrementalPending = true;
          return;
        }
        this.isScanning = true;
        
        const filesToProcess = Array.from(this.fileQueue);
        this.fileQueue.clear();

        try {
          // Refresh per-file contracts/imports/calls immediately.
          // Full scans are debounced separately for conventions and architecture.
          let needsFullRefresh = false;
          for (const filePath of filesToProcess) {
            const isDnaConfigFile = /(?:^|\/)codebase-dna\.config\.json$/.test(filePath);
            const isConfigFile = isDnaConfigFile || /(?:^|\/)(?:tsconfig|jsconfig|package|composer)\.json$/.test(filePath);
            const lang = detectLanguage(filePath);
            if (isConfigFile || !lang) {
              if (isDnaConfigFile) {
                this.config = loadConfig(this.config.rootDir);
              }
              needsFullRefresh = true;
              continue;
            }
            if (!existsSync(filePath)) {
              this.store.removeFile(filePath);
              needsFullRefresh = true;
              continue;
            }
            const result = scanFileStaticSignals(this.config, this.store, filePath);
            if (result.skipped) {
              needsFullRefresh = true;
            }
          }
          if (needsFullRefresh) {
            this.triggerFullRefresh();
          }
        } catch (err: any) {
          console.error(`[Watcher] Incremental update failed: ${err.message}`);
        } finally {
          this.isScanning = false;
          if (this.incrementalPending && !this.stopping) {
            this.incrementalPending = false;
            this.triggerIncrementalScan();
          }
        }
      }, this.incrementalDebounceMs)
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
    // Queue the file so the incremental pass can remove stale per-file data
    // before scheduling a project-wide refresh for conventions and boundaries.
    this.fileQueue.add(normalized);
    this.triggerIncrementalScan();
  }
}
