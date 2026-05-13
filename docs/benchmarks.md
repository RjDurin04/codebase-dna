# Benchmarks

The benchmark harness checks whether `codebase-dna` detects known static signals in small fixture projects.

It does not run live LLMs and does not prove agent behavior. It verifies the tool's own static analysis output.

## Run Benchmarks

From the repository root:

```bash
npm run benchmark
```

Current verified result:

```text
Benchmark summary: 13/13 passed
```

## Folder Layout

```text
benchmarks/
  README.md
  cases.json
  run-benchmark.ts
  fixtures/
    naming-drift/
    forbidden-import/
    contract-break/
    call-impact/
```

## What the Cases Cover

| Fixture | Purpose |
| --- | --- |
| `naming-drift` | Confirms naming conventions are detected. |
| `forbidden-import` | Confirms explicit boundary overrides reject forbidden imports. |
| `contract-break` | Confirms static contract signals such as guards, throws, and side effects. |
| `call-impact` | Confirms call graph resolution through imports, re-exports, typed parameters, local constructor aliases, and external calls. |

## How a Case Works

Each case in `benchmarks/cases.json` defines:

- fixture project
- task prompt
- expected violation
- expected `codebase-dna` signal
- assertions

Example shape:

```json
{
  "id": "call-impact:constructor-local-alias",
  "fixture": "call-impact",
  "taskPrompt": "Change PaymentService.charge and identify calls through a constructed local alias.",
  "expectedViolation": "local aliases like const payments = new PaymentService() would hide impact",
  "expectedCodebaseDnaSignal": "payments.charge resolves to PaymentService.charge",
  "assertions": [
    {
      "type": "call-edge",
      "caller": "route",
      "callee": "payments.charge",
      "targetSymbol": "PaymentService.charge",
      "resolution": "local-alias"
    }
  ]
}
```

## Adding a New Benchmark

1. Add or extend a fixture under `benchmarks/fixtures/`.
2. Add a case to `benchmarks/cases.json`.
3. Use the smallest fixture that proves the behavior.
4. Run `npm run benchmark`.
5. If the case fails, fix the scanner or adjust the assertion if the expectation was wrong.

Good benchmark cases are specific:

```text
Resolve default re-exported class constructor aliases.
```

Weak benchmark cases are vague:

```text
Understand services better.
```

## Interpreting Results

Passing benchmarks mean the current fixtures still work.

They do not mean:

- all project structures are handled
- all dynamic code is resolved
- live AI agents will always behave better
- runtime behavior is proven

Use benchmarks as regression protection and as evidence for concrete static capabilities.

