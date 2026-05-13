#!/usr/bin/env node

/**
 * CLI interface for codebase-dna.
 */
import { Command } from "commander";
import { dirname, resolve } from "node:path";
import { writeFileSync, existsSync, mkdirSync } from "node:fs";
import { loadConfig, getDefaultConfigContent } from "../src/config.js";
import { Store } from "../src/store.js";
import { fullScan } from "../src/scanner.js";
import { Watcher } from "../src/watcher.js";
import { DnaMcpServer } from "../src/server.js";
import { generateDnaReport } from "../src/report.js";
import { normalizePath } from "../src/utils.js";
import { suggestBoundaryOverrides } from "../src/analyzers/architecture.js";

const program = new Command();

program
  .name("codebase-dna")
  .description("Codebase intelligence layer for AI coding agents")
  .version("1.1.0");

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
      console.log(`- Static contract signals extracted: ${result.contractsFound}`);
      console.log(`- Call edges extracted: ${result.callEdgesFound}`);
      console.log(`- Resolved internal call edges: ${result.resolvedCallEdgesFound}`);
      console.log(`- External call edges classified: ${result.externalCallEdgesFound}`);
      console.log("Baseline accepted. Future verify runs compare against this snapshot by default.");
    } catch (err: any) {
      console.error(`Scan failed: ${err.message}`);
      process.exitCode = 1;
    } finally {
      store.close();
    }
  });

program
  .command("accept-baseline")
  .description("Scan the current codebase and accept it as the verification baseline")
  .option("--rootDir <path>", "Root directory of the project to scan (defaults to cwd)")
  .action(async (opts: { rootDir?: string }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    console.log(`Accepting codebase-dna baseline${rootDir ? ` on ${rootDir}` : ""}...`);
    const config = loadConfig(rootDir);
    const store = new Store(config);

    try {
      const result = await fullScan(config, store, true, true);
      console.log(`\nBaseline accepted in ${result.durationMs}ms`);
      console.log(`- Files processed: ${result.filesScanned}`);
      console.log(`- Conventions found: ${result.conventionsFound}`);
      console.log(`- Boundaries inferred: ${result.boundariesFound}`);
      console.log(`- Static contract signals extracted: ${result.contractsFound}`);
      console.log(`- Call edges extracted: ${result.callEdgesFound}`);
      console.log(`- Resolved internal call edges: ${result.resolvedCallEdgesFound}`);
      console.log(`- External call edges classified: ${result.externalCallEdgesFound}`);
    } catch (err: any) {
      console.error(`Accept baseline failed: ${err.message}`);
      process.exitCode = 1;
    } finally {
      store.close();
    }
  });

program
  .command("report")
  .description("Generate a Markdown report of conventions, boundaries, contracts, and risks")
  .option("--rootDir <path>", "Root directory of the project to analyze (defaults to cwd)")
  .option("--out <path>", "Write the report to a Markdown file instead of stdout")
  .option("--no-scan", "Use the existing analysis store without refreshing it")
  .action(async (opts: { rootDir?: string; out?: string; scan?: boolean }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    const config = loadConfig(rootDir);
    const store = new Store(config);

    try {
      if (opts.scan !== false) {
        await fullScan(config, store, false);
      }

      const report = generateDnaReport(store, config);
      if (opts.out) {
        const outPath = resolve(opts.out);
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, report);
        console.log(`Wrote report to ${outPath}`);
      } else {
        console.log(report);
      }
    } catch (err: any) {
      console.error(`Report failed: ${err.message}`);
      process.exitCode = 1;
    } finally {
      store.close();
    }
  });

program
  .command("suggest-boundaries")
  .description("Suggest advisory boundaryOverrides JSON from inferred architecture")
  .option("--rootDir <path>", "Root directory of the project to analyze (defaults to cwd)")
  .option("--no-scan", "Use the existing analysis store without refreshing it")
  .action(async (opts: { rootDir?: string; scan?: boolean }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    const config = loadConfig(rootDir);
    const store = new Store(config);

    try {
      if (opts.scan !== false) {
        await fullScan(config, store, false);
      }

      const suggestion = suggestBoundaryOverrides(store.getAllBoundaries());
      console.log(JSON.stringify(suggestion, null, 2));
    } catch (err: any) {
      console.error(`Suggest boundaries failed: ${err.message}`);
      process.exitCode = 1;
    } finally {
      store.close();
    }
  });

program
  .command("callees <symbol>")
  .description("List static calls made by a function or method")
  .option("--rootDir <path>", "Root directory of the project to analyze (defaults to cwd)")
  .option("--file <path>", "Optional file path to disambiguate the caller")
  .option("--no-scan", "Use the existing analysis store without refreshing it")
  .action(async (symbol: string, opts: { rootDir?: string; file?: string; scan?: boolean }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    const config = loadConfig(rootDir);
    const store = new Store(config);

    try {
      if (opts.scan !== false) await fullScan(config, store, false);
      const filePath = opts.file ? normalizePath(resolve(config.rootDir, opts.file)) : undefined;
      const edges = store.getCallees(symbol, filePath);
      if (edges.length === 0) {
        console.log(`No callees found for ${symbol}.`);
      } else {
        for (const edge of edges) {
          const resolved = edge.targetSymbol
            ? ` => ${edge.targetSymbol}${edge.targetFile ? ` [${edge.targetFile}]` : ""}`
            : "";
          console.log(`${edge.callerSymbol} -> ${edge.calleeName}${resolved} (${edge.calleeKind}, ${edge.resolution ?? "unresolved"}, line ${edge.line}, ${Math.round(edge.confidence * 100)}%)`);
        }
      }
    } catch (err: any) {
      console.error(`Callees failed: ${err.message}`);
      process.exitCode = 1;
    } finally {
      store.close();
    }
  });

program
  .command("callers <symbol>")
  .description("List static callers of a function or method")
  .option("--rootDir <path>", "Root directory of the project to analyze (defaults to cwd)")
  .option("--no-scan", "Use the existing analysis store without refreshing it")
  .action(async (symbol: string, opts: { rootDir?: string; scan?: boolean }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    const config = loadConfig(rootDir);
    const store = new Store(config);

    try {
      if (opts.scan !== false) await fullScan(config, store, false);
      const edges = store.getCallers(symbol);
      if (edges.length === 0) {
        console.log(`No callers found for ${symbol}.`);
      } else {
        for (const edge of edges) {
          const resolved = edge.targetSymbol
            ? ` => ${edge.targetSymbol}${edge.targetFile ? ` [${edge.targetFile}]` : ""}`
            : "";
          console.log(`${edge.callerSymbol} (${edge.callerFile}:${edge.line}) -> ${edge.calleeName}${resolved} (${edge.resolution ?? "unresolved"})`);
        }
      }
    } catch (err: any) {
      console.error(`Callers failed: ${err.message}`);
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
    
    // Auto-scan on startup if no verification baseline exists.
    const existingBaseline = store.getLatestSnapshot(true);
    if (!existingBaseline) {
      console.error("[Codebase-DNA] No existing baseline found — running initial scan...");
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
