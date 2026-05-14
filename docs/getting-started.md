# Getting Started

This guide assumes you are new to MCP tools and new to `codebase-dna`.

## What codebase-dna Does

`codebase-dna` scans a project and stores static analysis results in a local SQLite database. AI coding agents can then query those results before making code changes.

It looks for:

- naming conventions
- import relationships
- inferred architecture layers
- explicit architecture overrides
- function and method signatures
- static side-effect signals
- throw and guard-clause signals
- static call graph edges

It does not execute your application and does not prove runtime behavior.

## Requirements

- Node.js 20 or newer.
- A JavaScript, TypeScript, JSX, TSX, or PHP project.
- The absolute path to the project you want to scan.

Example project path on Windows:

```text
C:/Projects/my-app
```

Example project path on macOS or Linux:

```text
/Users/alex/projects/my-app
```

## Step 1: Run a CLI Scan First

Before wiring the MCP server into an AI tool, run the CLI once. This verifies that the scanner can see the right project.

From any terminal:

```bash
npx -y codebase-dna@latest scan --rootDir C:/Projects/my-app
```

Replace `C:/Projects/my-app` with your project path.

If you are working from a local clone of this repository:

```bash
npm install
npm run build
node dist/bin/codebase-dna.js scan --rootDir C:/Projects/my-app
```

Expected result:

```text
Analysis refreshed
- Files discovered: ...
- Files analyzed: ...
- Files skipped: ...
- Conventions found: ...
- Boundaries inferred: ...
- Static contract signals extracted: ...
- Call edges extracted: ...
```

The scan creates a local store inside the scanned project:

```text
my-app/
  .codebase-dna/
    dna.db
```

Add this directory to the scanned project's `.gitignore`:

```gitignore
.codebase-dna/
```

The `scan` command does not accept a verification baseline. After you inspect the report and trust the current state, run:

```bash
npx -y codebase-dna@latest accept-baseline --rootDir C:/Projects/my-app
```

## Step 2: Generate a Report

Generate a human-readable report:

```bash
npx -y codebase-dna@latest report --rootDir C:/Projects/my-app --out DNA_REPORT.md
```

Open `DNA_REPORT.md` and check:

- Did it scan the correct files?
- Do the naming conventions look right?
- Are the architecture layers reasonable?
- Are call edges being resolved?
- Does the report mention stale or missing analysis?

If the report is clearly scanning the wrong directory, fix `--rootDir` before continuing.

## Step 3: Optional Config File

Most projects can start with no config file. Add one only when defaults are wrong.

Create a starter config:

```bash
npx -y codebase-dna@latest init --rootDir C:/Projects/my-app
```

The config file goes in the project root:

```text
my-app/
  codebase-dna.config.json
```

See [Configuration](./configuration.md) for field-by-field details.

## Step 4: Connect an AI Agent Through MCP

`codebase-dna` is most useful when an AI coding agent calls it before and after making changes.

### Workspace MCP Config

Use this when your editor supports workspace MCP config and starts the server from the workspace root.

Example `.cursor/mcp.json` or `.vscode/mcp.json`:

```json
{
  "mcpServers": {
    "codebase-dna": {
      "command": "npx",
      "args": ["-y", "codebase-dna@latest", "serve"]
    }
  }
}
```

### Global MCP Config

Use this when your AI tool uses a global config. Always pass `--rootDir`.

```json
{
  "mcpServers": {
    "codebase-dna": {
      "command": "npx",
      "args": [
        "-y",
        "codebase-dna@latest",
        "serve",
        "--rootDir",
        "C:/Projects/my-app"
      ]
    }
  }
}
```

### Environment Variable

You can also set the project root with `CODEBASE_DNA_ROOT`:

```json
{
  "mcpServers": {
    "codebase-dna": {
      "command": "npx",
      "args": ["-y", "codebase-dna@latest", "serve"],
      "env": {
        "CODEBASE_DNA_ROOT": "C:/Projects/my-app"
      }
    }
  }
}
```

Root resolution priority:

```text
--rootDir flag > CODEBASE_DNA_ROOT > process.cwd()
```

## Step 5: First Agent Workflow

After restarting your AI tool, use prompts like these:

```text
Use dna_scan to scan this project before editing.
```

```text
After I review the initial state, use dna_accept_baseline to accept it as the trusted baseline.
```

```text
Use dna_context before implementing this feature, then follow the discovered conventions.
```

```text
Before adding this import, use dna_can_import to check whether it violates explicit architecture rules.
```

```text
After the edit, use dna_verify to check for convention, boundary, or static contract drift.
```

For larger refactors:

```text
Use dna_callers and dna_impact before changing this function.
```

## What Success Looks Like

A healthy setup usually has:

- a `.codebase-dna/dna.db` store in the scanned project
- reasonable file and function naming conventions
- architecture layers that match your directories
- some resolved call edges in `dna_report`
- `dna_verify` passing after safe changes

## Beginner Checklist

1. Know the absolute path of the project you want to scan.
2. Run `scan` from the CLI once.
3. Generate `DNA_REPORT.md`.
4. Add `.codebase-dna/` to `.gitignore`.
5. Add MCP config.
6. Restart your AI tool.
7. Ask the agent to call `dna_scan`.
8. Review the report/context, then accept the first trusted baseline.
9. Ask the agent to call `dna_context` before substantial edits.
10. Ask the agent to call `dna_verify` after edits.
