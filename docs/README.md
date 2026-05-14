# codebase-dna Documentation

This directory contains the longer documentation. The root `README.md` is the short project overview; these files explain how to actually install, configure, and use the tool.

## Start Here

- [Getting Started](./getting-started.md): first scan, first report, MCP setup, and beginner workflow.
- [Configuration](./configuration.md): every config field, with practical examples.
- [MCP Tools and CLI Commands](./tools.md): what each tool does and when to call it.
- [Trust Model and Limits](./trust-model.md): what is evidence, what is heuristic, and what should not be treated as proof.
- [Benchmarks](./benchmarks.md): how the local benchmark harness works and how to add cases.
- [Security Notes](./security.md): local data access, MCP tool trust, and safe setup.
- [Troubleshooting](./troubleshooting.md): common setup problems and how to fix them.

## Recommended Reading Order

1. Read [Getting Started](./getting-started.md).
2. Run a scan and generate a report.
3. Read [Trust Model and Limits](./trust-model.md) and [Security Notes](./security.md) before enforcing architecture rules.
4. Use [Configuration](./configuration.md) only when the defaults do not match your project.
5. Use [MCP Tools and CLI Commands](./tools.md) as a reference during normal development.
