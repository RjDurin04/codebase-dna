/**
 * Convention analyzer — statistically extracts coding conventions from parsed files.
 * Counts occurrences of each pattern variant and identifies the dominant one.
 */
import { basename, extname } from "node:path";
import type { ParseResult } from "../parser.js";
import type { Convention, ConventionCategory } from "../types.js";
import { detectLanguage, detectNamingStyle, now } from "../utils.js";

/** Accumulator for counting pattern variants across many files */
interface PatternCounter {
  [variant: string]: { count: number; examples: Array<{ file: string; code: string; line: number }> };
}

/** Accumulated stats from all parsed files */
export interface ConventionAccumulator {
  fileNaming: PatternCounter;
  variableNaming: PatternCounter;
  functionNaming: PatternCounter;
  classNaming: PatternCounter;
  importStyle: PatternCounter;
  asyncPattern: PatternCounter;
  errorHandling: PatternCounter;
  exportStyle: PatternCounter;
  typeStyle: PatternCounter;
  functionStyle: PatternCounter;
  variableDecls: PatternCounter;
}

export function createAccumulator(): ConventionAccumulator {
  return {
    fileNaming: {},
    variableNaming: {},
    functionNaming: {},
    classNaming: {},
    importStyle: {},
    asyncPattern: {},
    errorHandling: {},
    exportStyle: {},
    typeStyle: {},
    functionStyle: {},
    variableDecls: {},
  };
}

function addCount(
  counter: PatternCounter,
  variant: string,
  example?: { file: string; code: string; line: number },
  increment: number = 1
): void {
  if (!counter[variant]) {
    counter[variant] = { count: 0, examples: [] };
  }
  counter[variant].count += increment;
  if (example && counter[variant].examples.length < 3) {
    counter[variant].examples.push(example);
  }
}

/** Accumulate conventions from a single file's parse result */
export function accumulateFile(
  acc: ConventionAccumulator,
  parseResult: ParseResult,
  filePath: string,
  namingExemptions?: string[]
): void {
  const language = detectLanguage(filePath);

  // File naming
  const fileName = basename(filePath, extname(filePath));
  const fileStyle = detectNamingStyle(fileName, namingExemptions);
  if (fileStyle !== "unknown") {
    addCount(acc.fileNaming, fileStyle, { file: filePath, code: fileName, line: 0 });
  }

  // Variable naming
  for (const v of parseResult.variableDeclarations) {
    if (v.name.length > 1 && !v.name.startsWith("_")) {
      const style = detectNamingStyle(v.name, namingExemptions);
      if (style !== "unknown") {
        addCount(acc.variableNaming, style, { file: filePath, code: v.name, line: v.line });
      }
    }
    // Variable declaration kind (const vs let vs var). PHP variables do not
    // have comparable declaration keywords, so they only contribute naming.
    if (language !== "php") {
      addCount(acc.variableDecls, v.kind, { file: filePath, code: `${v.kind} ${v.name}`, line: v.line });
    }
  }

  // Function naming
  for (const fn of parseResult.functions) {
    if (fn.name !== "anonymous" && fn.name.length > 1) {
      const style = detectNamingStyle(fn.name, namingExemptions);
      if (style !== "unknown") {
        addCount(acc.functionNaming, style, { file: filePath, code: fn.name, line: fn.line });
      }
    }
  }

  // Class naming
  for (const cls of parseResult.classes) {
    const style = detectNamingStyle(cls.name, namingExemptions);
    if (style !== "unknown") {
      addCount(acc.classNaming, style, { file: filePath, code: cls.name, line: cls.line });
    }
  }

  // Import style (named vs default)
  for (const imp of parseResult.imports) {
    if (imp.isTypeOnly) continue;
    const hasDefault = imp.specifiers.includes("default");
    const hasNamed = imp.specifiers.some((s) => s !== "default" && s !== "*");
    if (hasDefault) addCount(acc.importStyle, "default-import");
    if (hasNamed) addCount(acc.importStyle, "named-import");
    if (imp.specifiers.includes("*")) addCount(acc.importStyle, "namespace-import");
  }

  // Async patterns — use real occurrence count, not boolean "present in file"
  if (parseResult.asyncAwaitCount > 0) {
    addCount(acc.asyncPattern, "async-await", {
      file: filePath, code: "async/await", line: 0,
    }, parseResult.asyncAwaitCount);
  }
  if (parseResult.promiseThenCount > 0) {
    addCount(acc.asyncPattern, "promise-then", {
      file: filePath, code: ".then()", line: 0,
    }, parseResult.promiseThenCount);
  }

  // Error handling — use real occurrence count
  if (parseResult.tryCatchCount > 0) {
    addCount(acc.errorHandling, "try-catch", {
      file: filePath, code: "try/catch", line: 0,
    }, parseResult.tryCatchCount);
  }

  // Export style — use real occurrence count
  if (parseResult.namedExportCount > 0) {
    addCount(acc.exportStyle, "named-exports", {
      file: filePath, code: "export { ... }", line: 0,
    }, parseResult.namedExportCount);
  }
  if (parseResult.defaultExportCount > 0) {
    addCount(acc.exportStyle, "default-export", {
      file: filePath, code: "export default", line: 0,
    }, parseResult.defaultExportCount);
  }

  // Type style (interface vs type alias) — use real occurrence count
  if (parseResult.interfaceCount > 0) {
    addCount(acc.typeStyle, "interface", {
      file: filePath, code: "interface", line: 0,
    }, parseResult.interfaceCount);
  }
  if (parseResult.typeAliasCount > 0) {
    addCount(acc.typeStyle, "type-alias", {
      file: filePath, code: "type", line: 0,
    }, parseResult.typeAliasCount);
  }
  if (parseResult.enumCount > 0) {
    addCount(acc.typeStyle, "enum", {
      file: filePath, code: "enum", line: 0,
    }, parseResult.enumCount);
  }

  // Function style (arrow vs declaration)
  if (parseResult.arrowFnStyle > 0) {
    addCount(acc.functionStyle, "arrow-function", undefined, parseResult.arrowFnStyle);
  }
  if (parseResult.functionDeclStyle > 0) {
    addCount(acc.functionStyle, "function-declaration", undefined, parseResult.functionDeclStyle);
  }
}

/** Resolve accumulated counters into finalized conventions */
export function resolveConventions(
  acc: ConventionAccumulator,
  threshold: number
): Convention[] {
  const conventions: Convention[] = [];
  const timestamp = now();

  const categories: Array<{
    category: ConventionCategory;
    counter: PatternCounter;
    name: string;
  }> = [
    { category: "naming_files", counter: acc.fileNaming, name: "File naming" },
    { category: "naming_variables", counter: acc.variableNaming, name: "Variable naming" },
    { category: "naming_functions", counter: acc.functionNaming, name: "Function naming" },
    { category: "naming_classes", counter: acc.classNaming, name: "Class naming" },
    { category: "imports_style", counter: acc.importStyle, name: "Import style" },
    { category: "async_pattern", counter: acc.asyncPattern, name: "Async pattern" },
    { category: "error_handling", counter: acc.errorHandling, name: "Error handling" },
    { category: "export_style", counter: acc.exportStyle, name: "Export style" },
    { category: "type_style", counter: acc.typeStyle, name: "Type definition style" },
    { category: "function_style", counter: acc.functionStyle, name: "Function style" },
    { category: "variable_declarations", counter: acc.variableDecls, name: "Variable declarations" },
  ];

  for (const { category, counter, name } of categories) {
    const entries = Object.entries(counter);
    if (entries.length === 0) continue;

    const total = entries.reduce((sum, [, v]) => sum + v.count, 0);
    // Sort by count descending
    entries.sort((a, b) => b[1].count - a[1].count);

    const [dominantVariant, dominantData] = entries[0];
    const confidence = total > 0 ? dominantData.count / total : 0;
    const conf = Math.round(confidence * 100) / 100;

    if (conf >= threshold) {
      conventions.push({
        category,
        name,
        dominantPattern: dominantVariant,
        confidence: conf,
        totalOccurrences: total,
        examples: dominantData.examples.slice(0, 3),
        lastUpdated: timestamp,
      });
    }
  }

  return conventions;
}
