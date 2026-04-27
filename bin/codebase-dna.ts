#!/usr/bin/env node

/**
 * CLI interface for codebase-dna.
 */
import { Command } from "commander";
import { resolve } from "node:path";
import { writeFileSync, existsSync } from "node:fs";
import { loadConfig, getDefaultConfigContent } from "../src/config.js";
import { Store } from "../src/store.js";
import { fullScan } from "../src/scanner.js";
import { Watcher } from "../src/watcher.js";
import { DnaMcpServer } from "../src/server.js";

const program = new Command();

program
  .name("codebase-dna")
  .description("Codebase intelligence layer for AI coding agents")
  .version("1.0.0");

program
  .command("init")
  .description("Create a default codebase-dna.config.json file")
  .action(() => {
    const configPath = resolve(process.cwd(), "codebase-dna.config.json");
    if (existsSync(configPath)) {
      console.log(`Config file already exists at ${configPath}`);
      return;
    }
    writeFileSync(configPath, getDefaultConfigContent());
    console.log(`Created config file at ${configPath}`);
    console.log("Next step: Run `codebase-dna scan` to build the initial intelligence index.");
  });

program
  .command("scan")
  .description("Run a full static analysis scan of the codebase")
  .option("--rootDir <path>", "Root directory of the project to scan (defaults to cwd)")
  .action(async (opts: { rootDir?: string }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    console.log(`Starting codebase-dna scan${rootDir ? ` on ${rootDir}` : ''}...`);
    const config = loadConfig(rootDir);
    const store = new Store(config);
    
    try {
      const result = await fullScan(config, store);
      console.log(`\nScan complete in ${result.durationMs}ms`);
      console.log(`- Files processed: ${result.filesScanned}`);
      console.log(`- Conventions found: ${result.conventionsFound}`);
      console.log(`- Boundaries inferred: ${result.boundariesFound}`);
      console.log(`- Contracts extracted: ${result.contractsFound}`);
    } catch (err: any) {
      console.error(`Scan failed: ${err.message}`);
      process.exitCode = 1;
    } finally {
      store.close();
    }
  });

program
  .command("serve")
  .description("Start the MCP stdio server (for use by AI agents)")
  .option("--rootDir <path>", "Root directory of the project to analyze (defaults to cwd)")
  .action(async (opts: { rootDir?: string }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    const config = loadConfig(rootDir);
    console.error(`[Codebase-DNA] Root directory: ${config.rootDir}`);
    const store = new Store(config);
    
    // Auto-scan on startup if no previous snapshot exists
    const existingSnapshot = store.getLatestSnapshot();
    if (!existingSnapshot) {
      console.error("[Codebase-DNA] No existing scan data found — running initial scan...");
      try {
        const result = await fullScan(config, store);
        console.error(`[Codebase-DNA] Initial scan complete: ${result.filesScanned} files in ${result.durationMs}ms`);
      } catch (err: any) {
        console.error(`[Codebase-DNA] Warning: Initial scan failed (${err.message}). Tools may return empty data until a file change triggers a scan.`);
      }
    }

    // Start the incremental file watcher in the background
    const watcher = new Watcher(config, store);
    watcher.start();
    
    // Start the MCP server
    const server = new DnaMcpServer(config, store);
    await server.start();
    // Handle graceful shutdown
    const shutdown = async () => {
      console.error("\n[Codebase-DNA] Shutting down...");
      await watcher.stop();
      await server.stop();
      store.close();
      process.exit(0);
    };
    
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

program.parseAsync(process.argv).catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
