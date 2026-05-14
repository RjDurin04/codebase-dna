# Troubleshooting

This page covers common beginner setup problems.

## The Scan Finds the Wrong Files

Symptoms:

- results mention IDE installation folders
- results mention unrelated projects
- `dna_boundaries` finds only one strange layer
- `dna_contract` cannot find your functions

Cause:

The MCP server started with the wrong working directory.

Fix:

Pass an explicit project root:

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

## No .codebase-dna Folder Appears

Possible causes:

- the scan did not run
- the project root is wrong
- the process cannot write to the project directory
- the command failed before creating the store

Try:

```bash
npx -y codebase-dna@latest scan --rootDir C:/Projects/my-app
```

Then check:

```text
C:/Projects/my-app/.codebase-dna/
```

## The Scanner Finds Too Few Files

Check `include` and `exclude` in `codebase-dna.config.json`.

Example problem:

```json
{
  "include": ["src/**/*.ts"]
}
```

This will miss:

- `.tsx`
- `.js`
- `.jsx`
- `.php`
- files outside `src`

Use the default unless you have a reason to narrow it:

```json
{
  "include": ["**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs,php}"]
}
```

Adding another extension to `include` does not automatically add language support. For example, adding `py` will match Python files, but they will still be skipped until Python parsing is implemented.

## dna_can_import Only Warns Instead of Failing

This is expected for inferred architecture.

Inferred architecture is advisory. Add `boundaryOverrides` when you want enforcement.

Example:

```json
{
  "layerDepth": 2,
  "boundaryOverrides": [
    {
      "layer": "src/routes",
      "allowedImports": ["src/services"],
      "forbiddenImports": ["src/db"]
    }
  ]
}
```

## The Boundary Layer Names Look Wrong

Adjust `layerDepth`.

If your project is:

```text
src/routes/api.ts
src/services/user-service.ts
```

Use:

```json
{
  "layerDepth": 2
}
```

If your project is:

```text
routes/api.ts
services/user-service.ts
```

Use:

```json
{
  "layerDepth": 1
}
```

## Aliased Imports Do Not Resolve

Make sure aliases are declared in:

- `tsconfig.json`
- `jsconfig.json`
- `package.json`
- `composer.json`

Or configure them:

```json
{
  "aliasPatterns": ["@/", "#/"],
  "aliasSourceDirs": ["src", "packages/app/src"]
}
```

## Call Graph Has Many Unresolved Edges

This is common in dynamic projects.

Static resolution is stronger with:

- direct imports
- re-exports
- typed parameters
- explicit classes
- local constructor aliases

Static resolution is weaker with:

- dependency injection containers
- dynamic property access
- string-built imports
- reflection
- magic framework methods

Use `dna_report` to see resolved and unresolved call counts.

## PHP or Laravel Files Are Missed

Check that `.php` is included:

```json
{
  "include": ["**/*.{php,ts,tsx,js,jsx}"],
  "exclude": ["**/vendor/**"]
}
```

For namespace resolution, make sure `composer.json` contains PSR-4 autoload mappings.

Laravel's conventional `App\` namespace is used as a fallback.

## Verification Reports Drift After Intentional Changes

If the change is intentional, accept a new baseline:

```bash
npx -y codebase-dna@latest accept-baseline --rootDir C:/Projects/my-app
```

Do this only after reviewing the reported drift.

## Verify Says No Baseline Exists

`scan` refreshes analysis, but it does not accept a trusted baseline.

After reviewing the current report/context, run:

```bash
npx -y codebase-dna@latest accept-baseline --rootDir C:/Projects/my-app
```

Then run:

```bash
npx -y codebase-dna@latest verify --rootDir C:/Projects/my-app
```
