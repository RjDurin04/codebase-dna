# codebase-dna 🧬

> **The Codebase Intelligence Layer for AI Coding Agents**

`codebase-dna` is a local MCP (Model Context Protocol) server that statically analyzes your JavaScript/TypeScript codebase to extract implicit knowledge. It serves this knowledge to AI coding agents, ensuring they generate code that perfectly aligns with your project's conventions, architecture, and behavioral contracts. 

Runs 100% locally. Zero cost.

## What Is It All About?

Existing AI coding agents (like Cursor, Claude Code, GitHub Copilot CLI, Windsurf) can read files, but they don't natively understand the *implicit rules* of your codebase. `codebase-dna` acts as an intelligence bridge by extracting three layers of knowledge:

1. **Conventions** — Naming patterns, async style, error handling, export styles, and more.
2. **Architecture** — Module boundaries, allowed import directions, and layer classification (e.g., preventing services from importing directly from the DB layer).
3. **Behavioral Contracts** — What functions promise to do (parameter types, return patterns, side effects, guard clauses).

Agents query this information via MCP **before** writing code, turning them from generic code generators into "team-aware contributors".

## The Problem It Solves

When you tell an AI agent to "Add a payment processing service", it might:
- ✗ Use `function` declarations instead of your team's preferred arrow functions.
- ✗ Use `console.log` instead of your structured logger.
- ✗ Name the file `PaymentService.ts` instead of `payment-service.ts`.
- ✗ Violate architecture by importing database modules directly into a web route.

**Why existing solutions fall short:**
- **`AGENTS.md` / `.cursorrules`**: Require manual updates and go stale quickly.
- **ESLint / Prettier**: Enforce *configured* rules, but don't *discover* what the codebase actually does.
- **Codegraph / GitNexus**: Map import relationships but miss conventions and behavioral contracts.
- **Sourcegraph**: Cloud-based and expensive.

**What codebase-dna does differently:**
- **Auto-discovery**: Zero manual rule writing. It scans and learns from your existing code.
- **Pre-generation Intelligence**: Agents query *before* generating code, preventing mistakes.
- **Always Up-to-Date**: Re-scans on file changes via `chokidar`.
- **MCP-Native**: Purpose-built for AI agents via the standard Model Context Protocol.

## User Guide: Setup & Installation

`codebase-dna` is a standard MCP (Model Context Protocol) server. Instead of using it directly, you configure your AI coding agent or MCP client to connect to it. Since MCP is a global standard, the configuration format is exactly the same regardless of which AI tool you are using.

### Prerequisites

1. **Node.js (v20 or higher)**: `codebase-dna` requires Node.js to run. 
   - *How to check*: Open your terminal or command prompt and type `node -v`. If it prints `v20.x.x` or higher, you are good to go!
   - *How to install*: If you don't have it, or your version is too old, download and install the "LTS" (Long Term Support) version from [nodejs.org](https://nodejs.org/).
2. **`npx`**: This is a package runner that comes automatically bundled with Node.js. It allows your AI agent to download and run `codebase-dna` seamlessly in the background without requiring you to manually install anything globally.

### 1. Connecting to any MCP Client

To connect `codebase-dna` to your AI assistant, follow these exact steps:

**Step 1: Open your AI tool's MCP configuration**
Find where your AI agent stores its MCP configuration. This is usually a file named `mcp.json` (or similar), or it is accessible via a settings menu called "MCP Servers".

**Step 2: Add the standard configuration**
Copy and paste the following standard JSON configuration into your MCP settings:

```json
{
  "mcpServers": {
    "codebase-dna": {
      "command": "npx",
      "args": [
        "-y",
        "codebase-dna@latest",
        "serve"
      ]
    }
  }
}
```

**Step 3: Understand the configuration (Optional but helpful)**
- **`mcpServers`**: The standard JSON key that holds all your MCP server connections.
- **`codebase-dna`**: The name of our server (you can name this whatever you like).
- **`command`: `"npx"`**: Tells the client to use Node's `npx` tool to execute the package.
- **`args`: `["-y", "codebase-dna@latest", "serve"]`**:
  - `-y`: Automatically accepts the installation prompt (crucial for background execution by an AI).
  - `codebase-dna@latest`: Ensures your AI is always using the most up-to-date version of the intelligence server.
  - `serve`: The specific command that starts the server so your AI can communicate with it.

**Step 4: Restart your AI Agent**
Once you save the file, restart your AI application. It will automatically start the server in the background and gain access to all the `dna_*` tools!

> [!NOTE]  
> **Generated Files:** When `codebase-dna` runs for the first time, it will automatically generate a `.codebase-dna` folder in the root of your project. This folder acts as a local cache/database (using SQLite) to securely store the analyzed knowledge. **You should add `.codebase-dna/` to your project's `.gitignore` file.**

### 2. Configuration (Optional)

`codebase-dna` works out of the box with zero configuration, but you can customize its behavior by creating a `codebase-dna.config.json` file in your project root:

```json
{
  "include": ["**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}"],
  "exclude": [
    "**/node_modules/**", 
    "**/dist/**", 
    "**/*.test.*",
    "**/__tests__/**"
  ],
  "conventionThreshold": 0.75,
  "architectureMode": "strict",
  "boundaryOverrides": [
    {
      "layer": "services",
      "allowedImports": ["repositories", "utils"]
    }
  ]
}
```

### 3. Available MCP Tools

Once connected, your AI agent will have access to 8 native tools:
- `dna_scan`: Triggers a full or incremental scan of the codebase.
- `dna_conventions`: Retrieves discovered coding conventions and patterns.
- `dna_check_style`: Verifies if a proposed code snippet adheres to local styles.
- `dna_boundaries`: Explains the architectural layers and directory structures.
- `dna_can_import`: Checks if importing from directory A to B violates boundaries.
- `dna_contract`: Retrieves behavioral contracts for specific functions or symbols.
- `dna_verify`: Runs a point-in-time check to ensure codebase integrity.
- `dna_context`: Provides comprehensive intelligence for a specific task.

## Project Structure

- `src/server.ts` - MCP Server & Tool Handlers
- `src/scanner.ts` - Orchestrates full codebase scanning
- `src/analyzers/` - Logic for extracting conventions, architecture boundaries, and contracts
- `src/store.ts` - SQLite Database layer for state persistence
- `src/watcher.ts` - File watcher for incremental live-updates

## Alternative: Running from Source

If you prefer to clone the repository and run the server directly from source instead of using `npx` via the npm registry, follow these steps:

1. **Clone and build the project** in your terminal:
   ```bash
   git clone https://github.com/your-username/codebase-dna.git
   cd codebase-dna
   npm install
   npm run build
   ```
2. **Update your MCP JSON configuration** to use `node` instead of `npx`, and point it to the absolute path of the compiled `dist/bin/codebase-dna.js` file on your computer:
   ```json
   {
     "mcpServers": {
       "codebase-dna": {
         "command": "node",
         "args": [
           "C:/absolute/path/to/cloned/codebase-dna/dist/bin/codebase-dna.js",
           "serve"
         ]
       }
     }
   }
   ```
*(Make sure to replace the path with the actual absolute path to where you cloned the repository).*

## License
MIT
