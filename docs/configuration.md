# Configuration

`codebase-dna` works without a config file. Add `codebase-dna.config.json` only when the defaults do not fit your project.

## Config File Location

Place the file at the project root:

```text
my-app/
  codebase-dna.config.json
  package.json
  src/
```

Generate a starter file:

```bash
npx -y codebase-dna@latest init --rootDir C:/Projects/my-app
```

## Minimal Example

```json
{
  "include": ["**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs,php}"],
  "exclude": [
    "**/node_modules/**",
    "**/vendor/**",
    "**/dist/**",
    "**/build/**",
    "**/*.test.*",
    "**/__tests__/**"
  ],
  "conventionThreshold": 0.75,
  "architectureMode": "strict"
}
```

## Common Full Example

```json
{
  "include": ["**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs,php}"],
  "exclude": [
    "**/node_modules/**",
    "**/vendor/**",
    "**/dist/**",
    "**/build/**",
    "**/.next/**",
    "**/coverage/**",
    "**/benchmarks/fixtures/**",
    "**/*.test.*",
    "**/*.spec.*",
    "**/__tests__/**",
    "**/.codebase-dna/**"
  ],
  "conventionThreshold": 0.75,
  "layerDepth": 2,
  "permissiveScoreGap": 1,
  "storeDir": ".codebase-dna",
  "aliasPatterns": ["@/", "~/"],
  "aliasSourceDirs": [".", "src", "lib", "app"],
  "architectureMode": "strict",
  "namingExemptions": ["index", "main", "cli", "api", "app", "server"],
  "maxFileSize": 1048576,
  "readOnly": false,
  "conventionOverrides": [],
  "boundaryRoleHints": {},
  "boundaryOverrides": []
}
```

## Field Reference

| Field | Default | Meaning |
| --- | --- | --- |
| `rootDir` | current project root | Usually set with `--rootDir` instead of config. |
| `include` | JS, TS, JSX, TSX, PHP patterns | File patterns to consider for scanning. Unsupported extensions still require parser support before they are analyzed. |
| `exclude` | dependencies, build output, tests, store | Files and folders to ignore. |
| `conventionThreshold` | `0.75` | Minimum share needed before a pattern is treated as established. Weaker signals may still be reported as guidance. |
| `maxDepth` | `3` | Backwards-compatible alias for `layerDepth` when `layerDepth` is omitted. |
| `layerDepth` | `2` | How many path segments define an architecture layer. |
| `permissiveScoreGap` | `1` | Score gap allowed between inferred peer layers in permissive architecture mode. |
| `storeDir` | `.codebase-dna` | Local SQLite store directory. |
| `aliasPatterns` | `["@/", "~/"]` | Import prefixes that should be treated as internal aliases. |
| `aliasSourceDirs` | `[".", "src", "lib", "app"]` | Directories to probe when resolving aliases. |
| `architectureMode` | `strict` | Controls severity for explicit boundary violations. |
| `namingExemptions` | common framework names | Names that should not count as naming violations. |
| `maxFileSize` | `1048576` | Skip very large files to avoid scanning generated bundles. |
| `readOnly` | `false` | MCP serve mode flag that blocks scan/baseline writes and disables the watcher when set by `serve --readOnly`. |
| `conventionOverrides` | `[]` | Manual convention rules to use when statistical signals are weak or intentionally mixed. |
| `boundaryRoleHints` | `{}` | Optional directory-name to role hints for non-standard or non-English layer names. |
| `boundaryOverrides` | `[]` | Explicit architecture rules chosen by your team. |

## Supported Languages and include

The `include` field is a file matching rule. It does not add parser support by itself.

Currently analyzed extensions:

```text
.ts, .tsx, .js, .jsx, .mts, .cts, .mjs, .cjs, .php
```

You can write this:

```json
{
  "include": ["**/*.{ts,tsx,js,jsx,php,py}"]
}
```

But `.py` files will still be skipped because Python parsing is not implemented yet.

To support another language, the project needs:

- language detection for the extension
- a parser for that language
- import/function/class/call extraction
- contract extraction
- tests and benchmark fixtures

## Understanding layerDepth

`layerDepth` controls how paths become architecture layers.

With this project:

```text
src/routes/api.ts
src/services/user-service.ts
src/db/client.ts
```

If `layerDepth` is `1`, layers are:

```text
src
```

That is too broad for most projects.

If `layerDepth` is `2`, layers are:

```text
src/routes
src/services
src/db
```

That is usually more useful.

If your project has folders directly at the root:

```text
routes/api.ts
services/user-service.ts
db/client.ts
```

Then `layerDepth: 1` may be correct.

## Boundary Overrides

Inferred boundaries are advisory. `boundaryOverrides` are explicit rules.

Example project:

```text
src/routes/api.ts
src/services/user-service.ts
src/repositories/user-repository.ts
src/db/client.ts
src/utils/date.ts
```

Example policy:

- routes may import services and utils
- routes must not import db or repositories directly
- services may import repositories and utils
- repositories may import db and utils

Config:

```json
{
  "layerDepth": 2,
  "boundaryOverrides": [
    {
      "layer": "src/routes",
      "allowedImports": ["src/services", "src/utils"],
      "forbiddenImports": ["src/db", "src/repositories"]
    },
    {
      "layer": "src/services",
      "allowedImports": ["src/repositories", "src/utils"],
      "forbiddenImports": ["src/routes", "src/db"]
    },
    {
      "layer": "src/repositories",
      "allowedImports": ["src/db", "src/utils"],
      "forbiddenImports": ["src/routes", "src/services"]
    }
  ]
}
```

With those rules, `dna_can_import` and `dna_verify` can hard-fail explicit violations.

## Suggested Boundary Workflow

Start with a scan:

```bash
npx -y codebase-dna@latest scan --rootDir C:/Projects/my-app
```

Ask for suggestions:

```bash
npx -y codebase-dna@latest suggest-boundaries --rootDir C:/Projects/my-app
```

The output is advisory JSON. Review it before copying any `boundaryOverrides` into config.

Do not blindly enforce low-confidence suggestions.

## Alias Resolution

For TypeScript and JavaScript, `codebase-dna` reads:

- `tsconfig.json`
- `jsconfig.json`
- `package.json` subpath imports

For PHP and Laravel, it reads:

- `composer.json` PSR-4 autoload mappings
- the conventional `App\` namespace as a fallback

If your aliases are custom and not declared in those files, configure them:

```json
{
  "aliasPatterns": ["@/", "#/", "~/"],
  "aliasSourceDirs": [".", "src", "packages/app/src"]
}
```

## When to Change conventionThreshold

Use the default first.

Raise it when you only want very strong conventions:

```json
{
  "conventionThreshold": 0.9
}
```

Lower it when the project is small or inconsistent:

```json
{
  "conventionThreshold": 0.6
}
```

Lower thresholds produce more suggestions, but they can also make weaker patterns look more important than they are.

## Convention Overrides

Use `conventionOverrides` when a project has an intentional style that the statistical analyzer cannot infer confidently, such as a small codebase or a 50/50 mixed history.

```json
{
  "conventionOverrides": [
    {
      "category": "naming_functions",
      "dominantPattern": "camelCase",
      "name": "Function naming"
    },
    {
      "category": "naming_classes",
      "dominantPattern": "PascalCase"
    }
  ]
}
```

Overrides are stored with full confidence and are used by style checks and verification.
