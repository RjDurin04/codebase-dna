/**
 * Configuration loading and defaults for codebase-dna.
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { z } from "zod";
import type { DnaConfig } from "./types.js";

const configSchema = z.object({
  rootDir: z.string().optional(),
  include: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
  conventionThreshold: z.number().min(0).max(1).optional(),
  maxDepth: z.number().int().min(1).optional(),
  layerDepth: z.number().int().min(1).optional(),
  permissiveScoreGap: z.number().int().min(0).optional(),
  storeDir: z.string().optional(),
  aliasPatterns: z.array(z.string()).optional(),
  aliasSourceDirs: z.array(z.string()).optional(),
  architectureMode: z.enum(["strict", "permissive"]).optional(),
  namingExemptions: z.array(z.string()).optional(),
  conventionOverrides: z.array(z.object({
    category: z.enum([
      "naming_files",
      "naming_variables",
      "naming_functions",
      "naming_classes",
      "imports_style",
      "async_pattern",
      "error_handling",
      "export_style",
      "type_style",
      "function_style",
      "variable_declarations",
    ]),
    dominantPattern: z.string(),
    name: z.string().optional(),
    confidence: z.number().min(0).max(1).optional(),
  })).optional(),
  boundaryRoleHints: z.record(z.string(), z.string()).optional(),
  maxFileSize: z.number().int().min(0).optional(),
  readOnly: z.boolean().optional(),
  boundaryOverrides: z.array(z.object({
    layer: z.string(),
    allowedImports: z.array(z.string()),
    forbiddenImports: z.array(z.string()).optional(),
  })).optional(),
});

const CONFIG_FILENAME = "codebase-dna.config.json";

const DEFAULT_CONFIG: DnaConfig = {
  rootDir: process.cwd(),
  include: ["**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs,php}"],
  exclude: [
    "**/node_modules/**",
    "**/vendor/**",
    "**/dist/**",
    "**/build/**",
    "**/.git/**",
    "**/*.test.*",
    "**/*.spec.*",
    "**/__tests__/**",
    "**/*.d.ts",
    "**/coverage/**",
    "**/.next/**",
    "**/.nuxt/**",
    "**/benchmarks/fixtures/**",
    "**/bootstrap/cache/**",
    "**/public/build/**",
    "**/.codebase-dna/**",
  ],
  conventionThreshold: 0.75,
  maxDepth: 3,
  layerDepth: 2,
  permissiveScoreGap: 1,
  storeDir: ".codebase-dna",
  aliasPatterns: ["@/", "~/"],
  aliasSourceDirs: [".", "src", "lib", "app"],
  architectureMode: "strict",
  namingExemptions: ["index", "main", "cli", "api", "app", "server"],
  conventionOverrides: [],
  boundaryRoleHints: {},
  boundaryOverrides: [],
  maxFileSize: 1_048_576,  // 1MB — skip generated/minified bundles
  readOnly: false,
};

export function loadConfig(rootDir?: string): DnaConfig {
  // Priority for determining project root:
  // 1. Explicit rootDir argument (from --rootDir CLI flag)
  // 2. CODEBASE_DNA_ROOT environment variable
  // 3. process.cwd() (last resort — may be the IDE's directory!)
  const envRoot = process.env.CODEBASE_DNA_ROOT;
  const root = rootDir
    ? resolve(rootDir)
    : envRoot
      ? resolve(envRoot)
      : process.cwd();

  const configPath = join(root, CONFIG_FILENAME);

  let userConfig: Partial<DnaConfig> = {};

  if (existsSync(configPath)) {
    try {
      const raw = readFileSync(configPath, "utf-8");
      const parsed = JSON.parse(raw);
      userConfig = configSchema.parse(parsed) as Partial<DnaConfig>;
    } catch (err: any) {
      console.warn(`[codebase-dna] Warning: Failed to parse config file at ${configPath}. Using defaults. Error: ${err.message}`);
    }
  }

  const finalRoot = rootDir
    ? resolve(rootDir)
    : envRoot
      ? resolve(envRoot)
      : (userConfig.rootDir ? resolve(root, userConfig.rootDir) : root);

  // Warn if the resolved root doesn't look like a real project directory.
  // This catches the common misconfiguration where process.cwd() is the IDE's
  // installation directory rather than the user's project.
  const projectMarkers = ["package.json", "tsconfig.json", "jsconfig.json", "composer.json", "artisan", ".git", "Cargo.toml", "go.mod", "pyproject.toml"];
  const hasMarker = projectMarkers.some((m) => existsSync(join(finalRoot, m)));
  if (!hasMarker) {
    console.warn(
      `[codebase-dna] ⚠ Warning: Root directory "${finalRoot}" does not contain any project markers (package.json, composer.json, .git, etc.).` +
      `\n  This usually means the MCP server was spawned with the wrong working directory.` +
      `\n  Fix: Pass --rootDir <project-path> in your MCP config args, or set the CODEBASE_DNA_ROOT environment variable.`
    );
  }

  return {
    ...DEFAULT_CONFIG,
    ...userConfig,
    rootDir: finalRoot,
    // maxDepth is kept as a backwards-compatible alias for layerDepth.
    layerDepth: userConfig.layerDepth ?? userConfig.maxDepth ?? DEFAULT_CONFIG.layerDepth,
    storeDir: userConfig.storeDir ?? DEFAULT_CONFIG.storeDir,
  };
}

export function getDefaultConfigContent(): string {
  // Only emit commonly-customized fields to keep the generated config
  // approachable for first-time users.  All other fields use defaults.
  return JSON.stringify(
    {
      include: DEFAULT_CONFIG.include,
      exclude: DEFAULT_CONFIG.exclude,
      conventionThreshold: DEFAULT_CONFIG.conventionThreshold,
      layerDepth: DEFAULT_CONFIG.layerDepth,
      permissiveScoreGap: DEFAULT_CONFIG.permissiveScoreGap,
      storeDir: ".codebase-dna",
      architectureMode: DEFAULT_CONFIG.architectureMode,
      conventionOverrides: DEFAULT_CONFIG.conventionOverrides,
      boundaryRoleHints: DEFAULT_CONFIG.boundaryRoleHints,
    },
    null,
    2
  );
}
