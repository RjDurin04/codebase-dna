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
import { generateDnaReport, generateDnaReportData } from "../src/report.js";
import { verifyAgainstSnapshot } from "../src/tools/verify.js";
import { normalizePath } from "../src/utils.js";
import { suggestBoundaryOverrides } from "../src/analyzers/architecture.js";

const program = new Command();

program
  .name("codebase-dna")
  .description("Codebase intelligence layer for AI coding agents")
  .version("1.3.0")
  .addHelpText("after", "\nEnvironment:\n  CODEBASE_DNA_ROOT  Default project root when --rootDir is omitted.\n");

program
  .command("init")
  .description("Create a default codebase-dna.config.json file")
  .option("--rootDir <path>", "Directory where codebase-dna.config.json should be created (defaults to cwd)")
  .action((opts: { rootDir?: string }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : process.cwd();
    if (!existsSync(rootDir)) {
      console.error(`Root directory does not exist: ${rootDir}`);
      process.exitCode = 1;
      return;
    }
    const configPath = resolve(rootDir, "codebase-dna.config.json");
    if (existsSync(configPath)) {
      console.log(`Config file already exists at ${configPath}`);
      return;
    }
    writeFileSync(configPath, getDefaultConfigContent());
    console.log(`Created config file at ${configPath}`);
    console.log("Next step: Run `codebase-dna scan --rootDir <project>` to build the analysis index.");
  });

program
  .command("scan")
  .description("Run a full static analysis scan of the codebase")
  .option("--rootDir <path>", "Root directory of the project to scan (defaults to cwd or CODEBASE_DNA_ROOT)")
  .action(async (opts: { rootDir?: string }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    console.log(`Starting codebase-dna scan${rootDir ? ` on ${rootDir}` : ''}...`);
    const config = loadConfig(rootDir);
    const store = new Store(config);
    
    try {
      const result = await fullScan(config, store, false, false);
      console.log(`\nAnalysis refreshed in ${result.durationMs}ms`);
      console.log(`- Files discovered: ${result.filesDiscovered}`);
      console.log(`- Files analyzed: ${result.filesScanned}`);
      console.log(`- Files skipped: ${result.filesSkipped}${result.oversizedFilesSkipped ? ` (${result.oversizedFilesSkipped} oversized)` : ""}`);
      console.log(`- Conventions found: ${result.conventionsFound}`);
      console.log(`- Boundaries inferred: ${result.boundariesFound}`);
      console.log(`- Static contract signals extracted: ${result.contractsFound}`);
      console.log(`- Call edges extracted: ${result.callEdgesFound}`);
      console.log(`- Resolved internal call edges: ${result.resolvedCallEdgesFound}`);
      console.log(`- External call edges classified: ${result.externalCallEdgesFound}`);
      console.log("Verification baseline was not changed. Run `codebase-dna accept-baseline` after reviewing an intentional baseline state.");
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
  .option("--rootDir <path>", "Root directory of the project to scan (defaults to cwd or CODEBASE_DNA_ROOT)")
  .action(async (opts: { rootDir?: string }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    console.log(`Accepting codebase-dna baseline${rootDir ? ` on ${rootDir}` : ""}...`);
    const config = loadConfig(rootDir);
    const store = new Store(config);

    try {
      const result = await fullScan(config, store, true, true);
      console.log(`\nBaseline accepted in ${result.durationMs}ms`);
      console.log(`- Files discovered: ${result.filesDiscovered}`);
      console.log(`- Files analyzed: ${result.filesScanned}`);
      console.log(`- Files skipped: ${result.filesSkipped}${result.oversizedFilesSkipped ? ` (${result.oversizedFilesSkipped} oversized)` : ""}`);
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
  .command("verify")
  .description("Verify current analysis against the latest accepted baseline")
  .option("--rootDir <path>", "Root directory of the project to verify (defaults to cwd or CODEBASE_DNA_ROOT)")
  .option("--no-scan", "Use the existing analysis store without refreshing it")
  .option("--latest-snapshot", "Compare against the latest snapshot instead of the latest accepted baseline")
  .option("--format <format>", "Output format: text or json", "text")
  .action(async (opts: { rootDir?: string; scan?: boolean; latestSnapshot?: boolean; format?: string }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    const config = loadConfig(rootDir);
    const store = new Store(config);

    try {
      if (opts.scan !== false) {
        await fullScan(config, store, false, false);
      }

      const result = verifyAgainstSnapshot(store, config, opts.latestSnapshot ? false : true);
      if (opts.format === "json") {
        console.log(JSON.stringify(result, null, 2));
      } else if (opts.format && opts.format !== "text") {
        throw new Error(`Unsupported format '${opts.format}'. Use text or json.`);
      } else if (result.noSnapshot) {
        console.log("No baseline snapshot found. Run `codebase-dna accept-baseline` after reviewing the current state, then run `codebase-dna verify` after edits.");
      } else if (result.corruptSnapshot) {
        console.log(`Snapshot data is corrupted: ${result.lines[0]}`);
      } else if (result.passed) {
        console.log("Verify passed: no contract violations, convention drift, or boundary changes detected since the accepted baseline.");
      } else {
        console.log(result.lines.join("\n"));
      }

      if (!result.passed || result.noSnapshot || result.corruptSnapshot) {
        process.exitCode = 1;
      }
    } catch (err: any) {
      console.error(`Verify failed: ${err.message}`);
      process.exitCode = 1;
    } finally {
      store.close();
    }
  });

program
  .command("report")
  .description("Generate a Markdown report of conventions, boundaries, contracts, and risks")
  .option("--rootDir <path>", "Root directory of the project to analyze (defaults to cwd or CODEBASE_DNA_ROOT)")
  .option("--out <path>", "Write the report to a Markdown file instead of stdout")
  .option("--no-scan", "Use the existing analysis store without refreshing it")
  .option("--format <format>", "Output format: markdown or json", "markdown")
  .action(async (opts: { rootDir?: string; out?: string; scan?: boolean; format?: string }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    const config = loadConfig(rootDir);
    const store = new Store(config);

    try {
      if (opts.scan !== false) {
        await fullScan(config, store, false);
      }

      if (opts.format !== "markdown" && opts.format !== "json") {
        throw new Error(`Unsupported format '${opts.format}'. Use markdown or json.`);
      }

      const report = opts.format === "json"
        ? JSON.stringify(generateDnaReportData(store, config), null, 2)
        : generateDnaReport(store, config);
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
  .option("--rootDir <path>", "Root directory of the project to analyze (defaults to cwd or CODEBASE_DNA_ROOT)")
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
  .option("--rootDir <path>", "Root directory of the project to analyze (defaults to cwd or CODEBASE_DNA_ROOT)")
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
  .option("--rootDir <path>", "Root directory of the project to analyze (defaults to cwd or CODEBASE_DNA_ROOT)")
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
  .command("doctor")
  .description("Check root detection, store readiness, config, aliases, and baseline status")
  .option("--rootDir <path>", "Root directory of the project to inspect (defaults to cwd or CODEBASE_DNA_ROOT)")
  .option("--format <format>", "Output format: text or json", "text")
  .action((opts: { rootDir?: string; format?: string }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    const config = loadConfig(rootDir);
    const rootExists = existsSync(config.rootDir);
    const markers = ["package.json", "tsconfig.json", "jsconfig.json", "composer.json", "artisan", ".git"];
    const foundMarkers = rootExists ? markers.filter((marker) => existsSync(resolve(config.rootDir, marker))) : [];
    const configPath = resolve(config.rootDir, "codebase-dna.config.json");
    const diagnostics: Array<{ check: string; status: "pass" | "warn" | "fail"; detail: string }> = [];

    diagnostics.push({
      check: "project-root",
      status: !rootExists ? "fail" : foundMarkers.length > 0 ? "pass" : "warn",
      detail: !rootExists
        ? `Root directory does not exist: ${config.rootDir}`
        : foundMarkers.length > 0
        ? `Found project markers: ${foundMarkers.join(", ")}`
        : "No common project markers found; pass --rootDir explicitly if this is not intentional.",
    });
    diagnostics.push({
      check: "config-file",
      status: existsSync(configPath) ? "pass" : "warn",
      detail: existsSync(configPath)
        ? `Using ${configPath}`
        : "No codebase-dna.config.json found; defaults are in effect.",
    });
    diagnostics.push({
      check: "scan-patterns",
      status: config.include.length > 0 ? "pass" : "fail",
      detail: `include=${JSON.stringify(config.include)} exclude=${JSON.stringify(config.exclude)}`,
    });
    diagnostics.push({
      check: "alias-config",
      status: (existsSync(resolve(config.rootDir, "tsconfig.json")) || existsSync(resolve(config.rootDir, "jsconfig.json")) || existsSync(resolve(config.rootDir, "package.json")) || existsSync(resolve(config.rootDir, "composer.json")))
        ? "pass"
        : "warn",
      detail: "Alias resolution uses tsconfig/jsconfig/package imports and composer PSR-4 when present; configure aliasPatterns/aliasSourceDirs for custom aliases.",
    });

    let store: Store | null = null;
    if (rootExists) {
      try {
        store = new Store(config);
        const files = store.getAllFiles();
        const latestBaseline = store.getLatestSnapshot(true);
        diagnostics.push({
          check: "store",
          status: "pass",
          detail: `Store opened. Files currently tracked: ${files.length}.`,
        });
        diagnostics.push({
          check: "baseline",
          status: latestBaseline ? "pass" : "warn",
          detail: latestBaseline
            ? `Latest accepted baseline: ${new Date(latestBaseline.createdAt).toISOString()}`
            : "No accepted baseline found; run `codebase-dna accept-baseline` after reviewing the current state.",
        });
      } catch (err: any) {
        diagnostics.push({
          check: "store",
          status: "fail",
          detail: err.message,
        });
      } finally {
        store?.close();
      }
    }

    if (opts.format === "json") {
      console.log(JSON.stringify({ rootDir: config.rootDir, diagnostics }, null, 2));
    } else if (opts.format && opts.format !== "text") {
      console.error(`Unsupported format '${opts.format}'. Use text or json.`);
      process.exitCode = 1;
    } else {
      console.log(`codebase-dna doctor for ${config.rootDir}`);
      for (const item of diagnostics) {
        console.log(`- [${item.status}] ${item.check}: ${item.detail}`);
      }
    }

    if (diagnostics.some((item) => item.status === "fail")) {
      process.exitCode = 1;
    }
  });

program
  .command("mcp-config <client>")
  .description("Print a ready-to-paste MCP server config for a client (cursor, vscode, global)")
  .option("--rootDir <path>", "Project root to include in the generated config")
  .action((client: string, opts: { rootDir?: string }) => {
    const normalizedClient = client.toLowerCase();
    if (!["cursor", "vscode", "global"].includes(normalizedClient)) {
      console.error("Unsupported client. Use cursor, vscode, or global.");
      process.exitCode = 1;
      return;
    }

    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    const args = ["-y", "codebase-dna@latest", "serve"];
    if (rootDir || normalizedClient === "global") {
      args.push("--rootDir", rootDir ?? "<absolute-project-path>");
    }

    console.log(JSON.stringify({
      mcpServers: {
        "codebase-dna": {
          command: "npx",
          args,
        },
      },
    }, null, 2));
  });

program
  .command("serve")
  .description("Start the MCP stdio server (for use by AI agents)")
  .option("--rootDir <path>", "Root directory of the project to analyze (defaults to cwd or CODEBASE_DNA_ROOT)")
  .option("--readOnly", "Disable scan, baseline writes, and file watching; serve existing analysis only")
  .action(async (opts: { rootDir?: string; readOnly?: boolean }) => {
    const rootDir = opts.rootDir ? resolve(opts.rootDir) : undefined;
    const config = { ...loadConfig(rootDir), readOnly: opts.readOnly === true };
    console.error(`[Codebase-DNA] Root directory: ${config.rootDir}`);
    const store = new Store(config);
    
    // Auto-refresh analysis on startup if the store is empty. This does not
    // accept a verification baseline; that remains an explicit user action.
    const hasIndexedFiles = store.getAllFiles().length > 0;
    if (!config.readOnly && !hasIndexedFiles) {
      console.error("[Codebase-DNA] No existing analysis found; running initial analysis refresh...");
      try {
        const result = await fullScan(config, store, false, false);
        console.error(`[Codebase-DNA] Initial analysis complete: ${result.filesScanned} files analyzed in ${result.durationMs}ms`);
      } catch (err: any) {
        console.error(`[Codebase-DNA] Warning: Initial analysis failed (${err.message}). Tools may return empty data until a scan runs.`);
      }
    } else if (config.readOnly) {
      console.error("[Codebase-DNA] Read-only mode enabled; skipping startup scan and file watcher.");
    }

    // Start the incremental file watcher in the background unless read-only.
    const watcher = config.readOnly ? null : new Watcher(config, store);
    watcher?.start();
    
    // Start the MCP server
    const server = new DnaMcpServer(config, store);
    await server.start();
    // Handle graceful shutdown
    const shutdown = async () => {
      console.error("\n[Codebase-DNA] Shutting down...");
      try {
        await watcher?.stop();
        await server.stop();
      } finally {
        store.close();
        process.exit(0);
      }
    };
    
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

program.parseAsync(process.argv).catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
