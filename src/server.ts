/**
 * MCP Server definition for codebase-dna.
 * Exposes the codebase-dna MCP tools to AI coding agents.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Store } from "./store.js";
import type { DnaConfig } from "./types.js";

// Import tool handlers
import { registerScanTool } from "./tools/scan.js";
import { registerConventionsTool } from "./tools/conventions.js";
import { registerCheckStyleTool } from "./tools/check-style.js";
import { registerBoundariesTool } from "./tools/boundaries.js";
import { registerCanImportTool } from "./tools/can-import.js";
import { registerContractTool } from "./tools/contract.js";
import { registerVerifyTool } from "./tools/verify.js";
import { registerContextTool } from "./tools/context.js";
import { registerAcceptBaselineTool } from "./tools/accept-baseline.js";
import { registerReportTool } from "./tools/report.js";
import { registerCallGraphTools } from "./tools/call-graph.js";
import { registerSuggestBoundariesTool } from "./tools/suggest-boundaries.js";

export class DnaMcpServer {
  private server: McpServer;

  constructor(
    private config: DnaConfig,
    private store: Store
  ) {
    this.server = new McpServer({
      name: "codebase-dna",
      version: "1.3.0",
    });

    this.registerTools();
  }

  private registerTools(): void {
    registerScanTool(this.server, this.config, this.store);
    registerConventionsTool(this.server, this.store);
    registerCheckStyleTool(this.server, this.store, this.config);
    registerBoundariesTool(this.server, this.store);
    registerCanImportTool(this.server, this.store, this.config);
    registerContractTool(this.server, this.store, this.config);
    registerVerifyTool(this.server, this.store, this.config);
    registerContextTool(this.server, this.store, this.config);
    registerAcceptBaselineTool(this.server, this.config, this.store);
    registerReportTool(this.server, this.store, this.config);
    registerCallGraphTools(this.server, this.store, this.config);
    registerSuggestBoundariesTool(this.server, this.store, this.config);
  }

  /** Connect the stdio transport and start listening */
  async start(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
  }

  /** Stop the server gracefully */
  async stop(): Promise<void> {
    await this.server.close();
  }
}
