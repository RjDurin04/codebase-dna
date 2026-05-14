# MCP Tools and CLI Commands

`codebase-dna` has two interfaces:

- CLI commands, useful in a terminal or CI.
- MCP tools, useful when an AI coding agent is connected to the server.

## Normal Workflow

Use this loop for AI-assisted work:

1. Run `dna_scan` to refresh local analysis.
2. Before substantial edits, run `dna_context`.
3. Before changing a function, use `dna_contract`, `dna_callers`, or `dna_impact`.
4. Before adding an import, use `dna_can_import`.
5. After edits, use `dna_verify`.
6. After intentional architecture or contract changes, use `dna_accept_baseline`.

## MCP Tool Reference

| Tool | Use it when | Output |
| --- | --- | --- |
| `dna_scan` | Starting work or refreshing all analysis. | Scan counts; baseline is not changed. |
| `dna_conventions` | You need naming, style, async, export, or type patterns. | Dominant conventions with confidence and examples. |
| `dna_check_style` | You want to check one proposed file, variable, function, or class name. | Pass/fail style feedback. |
| `dna_boundaries` | You want to inspect inferred and explicit architecture layers. | Layer list, allowed imports, forbidden imports, source, confidence. |
| `dna_can_import` | You want to add an import across directories. | Allowed/warning/error result. |
| `dna_contract` | You are changing or calling a specific function, method, or class. | Signature, params, returns, throws, guards, side-effect signals. |
| `dna_verify` | After code changes. | Convention, boundary, and static contract drift checks. |
| `dna_context` | Before a larger task. | Compact project context for the agent. |
| `dna_accept_baseline` | After intentional changes that should become the new expected state. | New baseline snapshot. |
| `dna_report` | You want a Markdown report for humans. | Report content or report file. |
| `dna_callees` | You want calls made by one function or method. | Static outgoing calls. |
| `dna_callers` | You want callers of one function or method. | Static incoming callers. |
| `dna_impact` | You want upstream impact of changing a symbol. | Caller traversal up to a requested depth. |
| `dna_suggest_boundaries` | You want candidate explicit architecture rules. | Advisory `boundaryOverrides` JSON with confidence labels. |

## Example Agent Prompts

Before a feature:

```text
Use dna_context before implementing this. Follow the discovered naming, import, and architecture conventions.
```

Before adding an import:

```text
Use dna_can_import before adding an import from src/routes to src/db.
```

Before changing a public function:

```text
Use dna_contract and dna_impact for updateUser before changing it.
```

After an edit:

```text
Use dna_verify after your changes. If it reports intentional drift, explain it before accepting a new baseline.
```

For architecture policy:

```text
Use dna_suggest_boundaries and show me the proposed boundaryOverrides. Do not enforce them automatically.
```

## CLI Commands

The CLI is useful for local checks, reports, and CI-style workflows.

### init

Create a starter config:

```bash
npx -y codebase-dna@latest init --rootDir C:/Projects/my-app
```

### scan

Refresh analysis without accepting a new baseline:

```bash
npx -y codebase-dna@latest scan --rootDir C:/Projects/my-app
```

### verify

Verify current analysis against the latest accepted baseline:

```bash
npx -y codebase-dna@latest verify --rootDir C:/Projects/my-app
```

Machine-readable output:

```bash
npx -y codebase-dna@latest verify --rootDir C:/Projects/my-app --format json
```

### accept-baseline

Accept the current project state as the new baseline:

```bash
npx -y codebase-dna@latest accept-baseline --rootDir C:/Projects/my-app
```

Use this after intentional changes, not after accidental drift.

### report

Write a Markdown report:

```bash
npx -y codebase-dna@latest report --rootDir C:/Projects/my-app --out DNA_REPORT.md
```

Machine-readable output:

```bash
npx -y codebase-dna@latest report --rootDir C:/Projects/my-app --format json
```

### suggest-boundaries

Print candidate `boundaryOverrides`:

```bash
npx -y codebase-dna@latest suggest-boundaries --rootDir C:/Projects/my-app
```

Review the output before copying anything into config.

### callees

List static calls made by a symbol:

```bash
npx -y codebase-dna@latest callees runCheckout --rootDir C:/Projects/my-app
```

### callers

List static callers of a symbol:

```bash
npx -y codebase-dna@latest callers charge --rootDir C:/Projects/my-app
```

### serve

Start the MCP server:

```bash
npx -y codebase-dna@latest serve --rootDir C:/Projects/my-app
```

This command is usually launched by your AI tool, not by hand.

Serve an existing analysis store without scan or watcher writes:

```bash
npx -y codebase-dna@latest serve --rootDir C:/Projects/my-app --readOnly
```

### doctor

Check setup health:

```bash
npx -y codebase-dna@latest doctor --rootDir C:/Projects/my-app
```

### mcp-config

Print ready-to-paste MCP config:

```bash
npx -y codebase-dna@latest mcp-config cursor --rootDir C:/Projects/my-app
```

## Baseline Rules

`dna_scan` refreshes the analysis store only. `dna_accept_baseline` creates the trusted baseline snapshot.

`dna_verify` compares the current project against a baseline. It can report:

- static contract changes
- convention drift
- architecture boundary drift
- new imports that violate explicit boundary overrides
- new symbols or files that do not match previous naming conventions

If a change is intentional, run `dna_accept_baseline` after reviewing the result.
