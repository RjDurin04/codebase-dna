# Security Notes

`codebase-dna` is designed as a local static-analysis helper for AI coding agents. It should be treated as an advisory tool, not as a security scanner or runtime verifier.

## What It Reads

- Source files matched by `include` and not matched by `exclude`.
- Project config files used for resolution, such as `codebase-dna.config.json`, `tsconfig.json`, `jsconfig.json`, `package.json`, and `composer.json`.

## What It Writes

- A local SQLite store under `storeDir` (`.codebase-dna` by default).
- Optional report files when the CLI is called with `report --out`.
- Baseline snapshots only when `accept-baseline` or `dna_accept_baseline` is called.

`scan` and `dna_scan` refresh analysis without accepting a baseline.

## What It Does Not Do

- It does not execute scanned source code.
- It does not send code to a remote service.
- It does not install dependencies.
- It does not enforce inferred architecture unless explicit `boundaryOverrides` are configured.

## MCP Threat Model

MCP tools expose local capabilities to an AI client. A malicious or confused prompt can ask an agent to call tools at the wrong time, so high-trust actions are explicit:

- `dna_accept_baseline` is separate from `dna_scan`.
- path-taking tools reject paths outside the configured project root.
- inferred boundaries are advisory; only explicit overrides can hard-fail imports.
- `serve --readOnly` disables scan, baseline writes, and file watching for existing-store inspection.

## Recommended Safe Setup

1. Run `codebase-dna scan --rootDir <project>`.
2. Run `codebase-dna report --rootDir <project> --out DNA_REPORT.md`.
3. Review whether the scanned files, conventions, boundaries, and call graph look reasonable.
4. Run `codebase-dna accept-baseline --rootDir <project>` only after that review.
5. Use `codebase-dna verify --rootDir <project>` in local checks or CI.

## Known Limits

- Static analysis is incomplete for highly dynamic code, dependency injection containers, reflection, runtime plugin systems, and string-built imports.
- Side-effect and guard detection are heuristics.
- Call graph resolution can be partial; reports include resolved, external, and unresolved counts so users can judge usefulness.
- `serve --readOnly` avoids tool-triggered writes but is not a low-level SQLite immutable open mode.
