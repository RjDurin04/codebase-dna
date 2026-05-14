/**
 * Utility functions for codebase-dna.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname, relative, dirname, posix } from "node:path";
import type { Language } from "./types.js";

/**
 * Compute SHA-256 hash of a string.
 * Truncated to 32 hex chars (128 bits) for compact storage.
 * Collision risk is negligible for large monorepos.
 */
export function hash(content: string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 32);
}

/** Read a file and return its content with hash */
export function readFileWithHash(
  filePath: string
): { content: string; hash: string } | null {
  try {
    const content = readFileSync(filePath, "utf-8");
    return { content, hash: hash(content) };
  } catch {
    return null;
  }
}

/** Detect language from file extension */
export function detectLanguage(filePath: string): Language | null {
  const ext = extname(filePath).toLowerCase();
  switch (ext) {
    case ".ts":
    case ".mts":
    case ".cts":
      return "typescript";
    case ".tsx":
      return "tsx";
    case ".js":
    case ".mjs":
    case ".cjs":
      return "javascript";
    case ".jsx":
      return "jsx";
    case ".php":
      return "php";
    default:
      return null;
  }
}

/** Detect file naming convention */
export function detectNamingStyle(
  name: string,
  exemptions: string[] = ["index", "main", "cli", "api", "app", "server"]
): "kebab-case" | "camelCase" | "PascalCase" | "snake_case" | "UPPER_SNAKE_CASE" | "flatcase" | "unknown" {
  if (exemptions.includes(name.toLowerCase())) return "unknown";
  if (/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/.test(name)) return "kebab-case";
  if (/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(name)) return "snake_case";
  if (/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(name)) return "UPPER_SNAKE_CASE";
  if (/^[a-z][a-zA-Z0-9]*$/.test(name) && /[A-Z]/.test(name)) return "camelCase";
  if (/^[A-Z][a-zA-Z0-9]*$/.test(name) && /[a-z]/.test(name)) return "PascalCase";
  // Single lowercase words (e.g. "utils", "store") are ambiguous — they conform
  // to any convention. Returning "unknown" prevents false naming violations.
  if (/^[a-z][a-z0-9]*$/.test(name)) return "unknown";
  return "unknown";
}

/** Get the top-level directory of a file relative to root at a configurable depth */
export function getTopDir(filePath: string, rootDir: string, depth: number = 2): string {
  const rel = normalizePath(relative(rootDir, filePath));
  const parts = rel.split("/");
  if (parts.length <= 1) return "(root)";
  const effectiveDepth = Math.min(depth, parts.length - 1);
  return parts.slice(0, effectiveDepth).join("/");
}

/** Normalize a path for consistent comparison */
export function normalizePath(p: string): string {
  const forward = p.replace(/\\/g, "/");
  if (/[?*{}[\]]/.test(forward)) return forward;
  const normalized = posix.normalize(forward);
  return forward.startsWith("//") && !normalized.startsWith("//")
    ? `/${normalized}`
    : normalized;
}

/** Timestamp in milliseconds for sub-second ordering accuracy */
export function now(): number {
  return Date.now();
}
