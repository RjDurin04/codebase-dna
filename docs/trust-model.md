# Trust Model and Limits

This project is intentionally careful about trust language. `codebase-dna` is a static analysis tool, not a runtime verifier.

## Short Version

- Static evidence is useful.
- Static evidence is incomplete.
- Inferred architecture is advisory by default.
- Explicit `boundaryOverrides` are enforced.
- Contract output is a signal, not proof of behavior.
- Unresolved call graph edges are normal in dynamic codebases.

## Evidence vs Heuristics

Some signals are strong static evidence:

- an import statement exists
- a function has a parameter named `id`
- a TypeScript function has a declared return type
- a file path exists under `src/services`
- a function contains an explicit `throw new Error(...)`

Some signals are heuristic:

- a directory looks like a service layer
- a method call probably points to a class method
- a function appears to have no side effects
- a guard clause appears to protect an early return
- a call is probably external rather than unresolved internal code

The tool exposes confidence and provenance where that matters.

## Architecture Trust

The scanner infers architecture from directory structure and import flow.

Example:

```text
src/routes imports src/services
src/services imports src/repositories
src/repositories imports src/db
```

The inferred architecture may say:

```text
routes -> services -> repositories -> db
```

That is advisory unless you add explicit rules.

### Advisory Inferred Rule

If `src/routes` imports `src/db` and only the inferred rule dislikes it, `dna_can_import` returns a warning and allows it.

Reason: the tool should not hard-fail your project because it guessed your architecture.

### Explicit Override

If you add this:

```json
{
  "boundaryOverrides": [
    {
      "layer": "src/routes",
      "allowedImports": ["src/services", "src/utils"],
      "forbiddenImports": ["src/db", "src/repositories"]
    }
  ]
}
```

Then `src/routes -> src/db` is an explicit violation.

## Contract Trust

`dna_contract` reports static contract signals:

- params
- return annotations
- explicit throws
- side-effect signals
- guard clauses
- confidence
- provenance

Example wording:

```text
No side effects detected by static heuristics
```

That does not mean the function is pure. It means the scanner did not detect side-effect patterns it knows how to recognize.

## Call Graph Trust

Call graph edges can have different resolution types:

| Resolution | Meaning |
| --- | --- |
| `local` | Resolved to a local function or class in the same file. |
| `import` | Resolved through an import or re-export. |
| `param-type` | Resolved through a typed parameter. |
| `self` | Resolved through `this.method()` inside a class. |
| `local-alias` | Resolved through a local constructor alias, such as `const service = new Service()`. |
| `external` | Classified as a package, runtime, or platform call. |
| `unresolved` | The scanner saw a call but could not resolve its internal target. |

Unresolved does not mean broken. It means the static analyzer cannot prove the target from syntax alone.

Common causes:

- dependency injection containers
- dynamic property access
- string-built imports
- reflection
- framework magic methods
- runtime plugin systems
- untyped parameters

## Watcher Freshness

The watcher updates file-level signals quickly:

- contracts
- imports
- calls

Project-wide analyses are refreshed by debounced full scans:

- conventions
- inferred architecture

Reports and context include analysis freshness so users can see when data was last scanned.

## Baseline Trust

`dna_scan` and `codebase-dna scan` refresh the local analysis store only. They do not accept a new verification baseline.

`dna_accept_baseline` and `codebase-dna accept-baseline` are the explicit trust boundary. Use them only after a human has reviewed the current state and decided it should become the comparison point for future verification.

`dna_verify` compares against the latest accepted baseline by default. If no baseline exists, verification should be treated as incomplete rather than passing proof.

## MCP Server Trust

The MCP server reads source files under the configured project root and writes analysis data to the local store directory. It does not execute scanned source code.

Use `serve --readOnly` when you want agents to inspect an existing analysis store without triggering scans, baseline writes, or watcher updates. This is an operational read-only mode for the MCP tools; the SQLite store may still need normal database access to open.

## What Not to Claim

Do not claim:

- "This proves the function is pure."
- "This guarantees no callers exist."
- "This proves the import is safe at runtime."
- "This fully understands the codebase."
- "This prevents all mistakes."

Better wording:

- "No side effects were detected by static heuristics."
- "No static callers were found."
- "This import follows explicit boundary rules."
- "The tool inferred this pattern from scanned files."
- "This may reduce avoidable mistakes."

## When to Trust More

Trust is stronger when:

- there are many scanned files
- conventions have high confidence
- boundaries come from explicit overrides
- call edges are resolved rather than unresolved
- the project uses declared imports and type annotations
- benchmark or report results match what humans expect

Trust is weaker when:

- the project is small
- the project is highly dynamic
- the code relies on runtime containers
- many calls are unresolved
- config aliases are missing
- architecture suggestions have low confidence
