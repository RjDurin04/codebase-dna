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
  storeDir: z.string().optional(),
  aliasPatterns: z.array(z.string()).optional(),
  aliasSourceDirs: z.array(z.string()).optional(),
  architectureMode: z.enum(["strict", "permissive"]).optional(),
  namingExemptions: z.array(z.string()).optional(),
  maxFileSize: z.number().int().min(0).optional(),
  boundaryOverrides: z.array(z.object({
    layer: z.string(),
    allowedImports: z.array(z.string()),
    forbiddenImports: z.array(z.string()).optional(),
  })).optional(),
});

const CONFIG_FILENAME = "codebase-dna.config.json";

const DEFAULT_CONFIG: DnaConfig = {
  rootDir: process.cwd(),
  include: ["**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}"],
  exclude: [
    "**/node_modules/**",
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
    "**/.codebase-dna/**",
  ],
  conventionThreshold: 0.75,
  maxDepth: 3,
  layerDepth: 2,
  storeDir: ".codebase-dna",
  aliasPatterns: ["@/", "~/"],
  aliasSourceDirs: [".", "src", "lib", "app"],
  architectureMode: "strict",
  namingExemptions: ["index", "main", "cli", "api", "app", "server"],
  boundaryOverrides: [],
  maxFileSize: 1_048_576,  // 1MB — skip generated/minified bundles
};

export function loadConfig(rootDir?: string): DnaConfig {
  const root = rootDir ? resolve(rootDir) : process.cwd();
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

  const finalRoot = rootDir ? resolve(rootDir) : (userConfig.rootDir ? resolve(root, userConfig.rootDir) : root);

  return {
    ...DEFAULT_CONFIG,
    ...userConfig,
    rootDir: finalRoot,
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
      maxDepth: DEFAULT_CONFIG.maxDepth,
      layerDepth: DEFAULT_CONFIG.layerDepth,
      storeDir: ".codebase-dna",
      architectureMode: DEFAULT_CONFIG.architectureMode,
    },
    null,
    2
  );
}
