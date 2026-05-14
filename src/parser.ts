/**
 * Babel-based AST parser for JavaScript and TypeScript files.
 * Extracts symbols, imports, exports, and structural information.
 */
import { parse, type ParserPlugin } from "@babel/parser";
import type { File as BabelFile } from "@babel/types";
import type { Language } from "./types.js";
import traverseModule from "@babel/traverse";
import { parsePhpFile } from "./php-parser.js";

// Robust ESM interop for Babel traverse — handles CJS default export
// across all Node versions, package managers, and bundler configurations
const traverse = (typeof traverseModule === "function"
  ? traverseModule
  : (traverseModule as any).default) as typeof import("@babel/traverse").default;

/** Parsed import from a file */
export interface ParsedImportBinding {
  imported: string;
  local: string;
  kind: "default" | "named" | "namespace";
}

export interface ParsedImport {
  source: string;
  specifiers: string[];
  bindings: ParsedImportBinding[];
  isTypeOnly: boolean;
  line: number;
}

/** Parsed export from a file */
export interface ParsedExport {
  name: string;
  kind: "named" | "default" | "re-export";
  local?: string;
  source?: string;
  line: number;
}

export interface ParsedTypeAlias {
  name: string;
  target: string;
  line: number;
}

/** Parsed static call site inside a function/method */
export interface ParsedCall {
  callee: string;
  kind: "identifier" | "member" | "new" | "dynamic";
  line: number;
  confidence: number;
}

/** Parsed function/method from a file */
export interface ParsedFunction {
  name: string;
  kind: "function" | "arrow" | "method";
  exported: boolean;
  async: boolean;
  generator: boolean;
  params: Array<{
    name: string;
    type: string | null;
    optional: boolean;
    hasDefault: boolean;
  }>;
  returnType: string | null;
  throwStatements: string[];
  sideEffects: string[];
  guardClauses: string[];
  calls: ParsedCall[];
  localTypeAliases: Array<{
    name: string;
    typeName: string;
    line: number;
  }>;
  line: number;
  endLine: number;
  source: string;
}

/** Parsed class from a file */
export interface ParsedClass {
  name: string;
  exported: boolean;
  superClass: string | null;
  implements: string[];
  methods: ParsedFunction[];
  line: number;
}

/** Full parse result for a file */
export interface ParseResult {
  imports: ParsedImport[];
  exports: ParsedExport[];
  typeAliases: ParsedTypeAlias[];
  functions: ParsedFunction[];
  classes: ParsedClass[];
  variableDeclarations: Array<{
    kind: "const" | "let" | "var";
    name: string;
    line: number;
  }>;
  arrowFnStyle: number;
  functionDeclStyle: number;
  asyncAwaitCount: number;
  promiseThenCount: number;
  callbackCount: number;
  tryCatchCount: number;
  interfaceCount: number;
  typeAliasCount: number;
  enumCount: number;
  namedExportCount: number;
  defaultExportCount: number;
}

/** Get Babel plugins for a given language */
function getPlugins(lang: Language): ParserPlugin[] {
  const base: ParserPlugin[] = [
    "decorators-legacy",
    "classProperties",
    "classPrivateProperties",
    "classPrivateMethods",
    "topLevelAwait",
    "importAssertions",
  ];
  if (lang === "typescript" || lang === "tsx") {
    base.push("typescript");
  }
  if (lang === "jsx" || lang === "tsx") {
    base.push("jsx");
  }
  if (lang === "javascript") {
    base.push("jsx"); // JS files often contain JSX
  }
  return base;
}

/** Extract a type annotation as a string */
function typeToString(typeAnnotation: any): string | null {
  if (!typeAnnotation) return null;
  // Handle TSTypeAnnotation wrapper
  const node = typeAnnotation.typeAnnotation ?? typeAnnotation;
  if (!node || !node.type) return null;

  switch (node.type) {
    case "TSStringKeyword": return "string";
    case "TSNumberKeyword": return "number";
    case "TSBooleanKeyword": return "boolean";
    case "TSVoidKeyword": return "void";
    case "TSAnyKeyword": return "any";
    case "TSNullKeyword": return "null";
    case "TSUndefinedKeyword": return "undefined";
    case "TSNeverKeyword": return "never";
    case "TSUnknownKeyword": return "unknown";
    case "TSArrayType":
      return `${typeToString(node.elementType)}[]`;
    case "TSTypeReference": {
      const nameToString = (n: any): string => {
        if (!n) return "unknown";
        if (n.type === "Identifier") return n.name;
        if (n.type === "TSQualifiedName") return `${nameToString(n.left)}.${nameToString(n.right)}`;
        return "unknown";
      };
      return nameToString(node.typeName);
    }
    case "TSUnionType":
      return node.types?.map((t: any) => typeToString(t) ?? "unknown").join(" | ") ?? "unknown";
    case "TSFunctionType":
      return "(...) => unknown";
    case "TSTupleType":
      return `[${node.elementTypes?.map((t: any) => typeToString(t) ?? "unknown").join(", ")}]`;
    case "TSMappedType":
    case "TSTypeLiteral":
      return "{ ... }";
    default:
      return "complex";
  }
}

function memberToString(node: any): string | null {
  if (!node) return null;
  if (node.type === "Identifier") return node.name;
  if (node.type === "ThisExpression") return "this";
  if (node.type === "Super") return "super";
  if (node.type === "PrivateName") return `#${node.id?.name ?? "private"}`;
  if (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") {
    const objectName = memberToString(node.object);
    let propertyName: string | null = null;
    if (node.property?.type === "Identifier") propertyName = node.property.name;
    if (node.property?.type === "PrivateName") propertyName = `#${node.property.id?.name ?? "private"}`;
    if (node.property?.type === "StringLiteral") propertyName = node.property.value;
    if (!objectName || !propertyName) return null;
    return `${objectName}.${propertyName}`;
  }
  return null;
}

function extractCallSite(node: any, isNew: boolean = false): ParsedCall {
  if (isNew) {
    const callee = memberToString(node.callee);
    return {
      callee: callee ?? "dynamic",
      kind: callee ? "new" : "dynamic",
      line: node.loc?.start.line ?? 0,
      confidence: callee ? 0.85 : 0.3,
    };
  }

  if (node.callee?.type === "Identifier") {
    return {
      callee: node.callee.name,
      kind: "identifier",
      line: node.loc?.start.line ?? 0,
      confidence: 0.85,
    };
  }

  const memberName = memberToString(node.callee);
  return {
    callee: memberName ?? "dynamic",
    kind: memberName ? "member" : "dynamic",
    line: node.loc?.start.line ?? 0,
    confidence: memberName ? 0.65 : 0.25,
  };
}

function propertyName(node: any): string | null {
  if (!node) return null;
  if (node.type === "Identifier") return node.name;
  if (node.type === "StringLiteral") return node.value;
  return null;
}

function importBindingsFromPattern(id: any, fallbackLocalKind: "namespace" | "default" = "namespace"): ParsedImportBinding[] {
  if (!id) return [];
  if (id.type === "Identifier") {
    return [{ imported: fallbackLocalKind === "default" ? "default" : "*", local: id.name, kind: fallbackLocalKind }];
  }
  if (id.type !== "ObjectPattern") return [];

  const bindings: ParsedImportBinding[] = [];
  for (const prop of id.properties ?? []) {
    if (prop.type !== "ObjectProperty") continue;
    const imported = propertyName(prop.key);
    if (!imported) continue;
    if (prop.value.type === "Identifier") {
      bindings.push({ imported, local: prop.value.name, kind: "named" });
    }
  }
  return bindings;
}

function importBindingsFromCall(path: any): ParsedImportBinding[] {
  let current = path.parentPath;
  if (current?.node?.type === "AwaitExpression") current = current.parentPath;

  if (current?.node?.type === "MemberExpression" && !current.node.computed) {
    const imported = propertyName(current.node.property);
    const declarator = current.parentPath?.node;
    if (imported && declarator?.type === "VariableDeclarator" && declarator.id?.type === "Identifier") {
      return [{ imported, local: declarator.id.name, kind: "named" }];
    }
  }

  if (current?.node?.type === "VariableDeclarator") {
    return importBindingsFromPattern(current.node.id);
  }

  return [];
}

/** Parse a source file and extract all structural information */
export function parseFile(source: string, language: Language, filePath: string = "unknown"): ParseResult {
  if (language === "php") {
    return parsePhpFile(source, filePath);
  }

  // Strip shebang to prevent Babel parse failures
  if (source.startsWith("#!")) {
    source = "//" + source.slice(2);
  }

  const result: ParseResult = {
    imports: [],
    exports: [],
    typeAliases: [],
    functions: [],
    classes: [],
    variableDeclarations: [],
    arrowFnStyle: 0,
    functionDeclStyle: 0,
    asyncAwaitCount: 0,
    promiseThenCount: 0,
    callbackCount: 0,
    tryCatchCount: 0,
    interfaceCount: 0,
    typeAliasCount: 0,
    enumCount: 0,
    namedExportCount: 0,
    defaultExportCount: 0,
  };

  let ast: BabelFile;
  try {
    ast = parse(source, {
      sourceType: "unambiguous",
      plugins: getPlugins(language),
      errorRecovery: true,
    });
  } catch (err: any) {
    console.warn(`[codebase-dna] Warning: Failed to parse file ${filePath}. Error: ${err.message}`);
    return result; // Return empty result for unparseable files
  }

  const lines = source.split(/\r?\n/);

  traverse(ast, {
    ImportDeclaration(path) {
      const node = path.node;
      const specifiers: string[] = [];
      const bindings: ParsedImportBinding[] = [];

      for (const spec of node.specifiers) {
        if (spec.type === "ImportDefaultSpecifier") {
          specifiers.push("default");
          bindings.push({ imported: "default", local: spec.local.name, kind: "default" });
        } else if (spec.type === "ImportNamespaceSpecifier") {
          specifiers.push("*");
          bindings.push({ imported: "*", local: spec.local.name, kind: "namespace" });
        } else {
          const imported = spec.imported.type === "Identifier"
            ? spec.imported.name
            : spec.imported.value;
          specifiers.push(imported);
          bindings.push({ imported, local: spec.local.name, kind: "named" });
        }
      }

      result.imports.push({
        source: node.source.value,
        specifiers,
        bindings,
        isTypeOnly: (node as any).importKind === "type" || (node.specifiers && node.specifiers.length > 0 && node.specifiers.every((s: any) => s.importKind === "type")),
        line: node.loc?.start.line ?? 0,
      });
    },

    ExportNamedDeclaration(path) {
      result.namedExportCount++;
      const node = path.node;
      if (node.declaration) {
        if (
          node.declaration.type === "FunctionDeclaration" &&
          node.declaration.id
        ) {
            result.exports.push({
              name: node.declaration.id.name,
              kind: "named",
              local: node.declaration.id.name,
              line: node.loc?.start.line ?? 0,
            });
        } else if (
          node.declaration.type === "VariableDeclaration"
        ) {
          for (const decl of node.declaration.declarations) {
            if (decl.id.type === "Identifier") {
              result.exports.push({
                name: decl.id.name,
                kind: "named",
                local: decl.id.name,
                line: node.loc?.start.line ?? 0,
              });
            } else if (decl.id.type === "ObjectPattern") {
              for (const prop of decl.id.properties) {
                if (prop.type === "ObjectProperty" && prop.value.type === "Identifier") {
                  result.exports.push({
                    name: prop.value.name,
                    kind: "named",
                    local: prop.value.name,
                    line: node.loc?.start.line ?? 0,
                  });
                }
              }
            } else if (decl.id.type === "ArrayPattern") {
              for (const elem of decl.id.elements) {
                if (elem && elem.type === "Identifier") {
                  result.exports.push({
                  name: elem.name,
                  kind: "named",
                  local: elem.name,
                  line: node.loc?.start.line ?? 0,
                });
                }
              }
            }
          }
        } else if (
          node.declaration.type === "ClassDeclaration" &&
          node.declaration.id
        ) {
          result.exports.push({
            name: node.declaration.id.name,
            kind: "named",
            local: node.declaration.id.name,
            line: node.loc?.start.line ?? 0,
          });
        } else if (
          node.declaration.type === "TSEnumDeclaration" ||
          node.declaration.type === "TSInterfaceDeclaration" ||
          node.declaration.type === "TSTypeAliasDeclaration"
        ) {
          result.exports.push({
            name: node.declaration.id.name,
            kind: "named",
            local: node.declaration.id.name,
            line: node.loc?.start.line ?? 0,
          });
        }
      }
      if (node.specifiers) {
        for (const spec of node.specifiers) {
          if (spec.type === "ExportSpecifier") {
            const name = spec.exported.type === "Identifier" ? spec.exported.name : 
                         spec.exported.type === "StringLiteral" ? spec.exported.value : "";
            const local = spec.local.name;
            if (name) {
              result.exports.push({
                name,
                kind: node.source ? "re-export" : "named",
                local,
                source: node.source?.value,
                line: node.loc?.start.line ?? 0,
              });
            }
          }
        }
      }
    },

    ExportDefaultDeclaration(path) {
      result.defaultExportCount++;
      const declaration = path.node.declaration;
      const local =
        (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") && declaration.id
          ? declaration.id.name
          : declaration.type === "Identifier"
            ? declaration.name
            : "default";
      result.exports.push({
        name: "default",
        kind: "default",
        local,
        line: path.node.loc?.start.line ?? 0,
      });
    },

    ExportAllDeclaration(path) {
      result.exports.push({
        name: "*",
        kind: "re-export",
        local: "*",
        source: path.node.source?.value,
        line: path.node.loc?.start.line ?? 0,
      });
    },

    FunctionDeclaration(path) {
      result.functionDeclStyle++;
      // Only collect top-level functions — skip nested/local function declarations
      // to avoid polluting contracts and conventions with internal helpers
      const isTopLevel =
        path.parent.type === "Program" ||
        path.parent.type === "ExportNamedDeclaration" ||
        path.parent.type === "ExportDefaultDeclaration";
      if (!isTopLevel) return;
      const fn = extractFunction(path.node, source, lines, false);
      if (fn) {
        fn.exported = path.parent.type === "ExportNamedDeclaration" ||
                      path.parent.type === "ExportDefaultDeclaration";
        result.functions.push(fn);
      }
    },

    ArrowFunctionExpression(path) {
      result.arrowFnStyle++;
      // Only track named arrows (assigned to variables) or default exports
      if (
        path.parent.type === "VariableDeclarator" &&
        path.parent.id.type === "Identifier"
      ) {
        const grandParent = path.parentPath?.parentPath?.parent;
        const isTopLevel =
          grandParent?.type === "Program" ||
          grandParent?.type === "ExportNamedDeclaration" ||
          grandParent?.type === "ExportDefaultDeclaration";
        if (!isTopLevel) return;
        const fn = extractFunction(path.node, source, lines, true);
        if (fn) {
          fn.name = path.parent.id.name;
          // Check if parent variable declaration is exported
          fn.exported =
            grandParent?.type === "ExportNamedDeclaration" ||
            grandParent?.type === "ExportDefaultDeclaration";
          result.functions.push(fn);
        }
      } else if (path.parent.type === "ExportDefaultDeclaration") {
        const fn = extractFunction(path.node, source, lines, true);
        if (fn) {
          fn.name = "default";
          fn.exported = true;
          result.functions.push(fn);
        }
      }
    },

    ClassDeclaration(path) {
      const node = path.node;
      if (!node.id) return;
      const cls: ParsedClass = {
        name: node.id.name,
        exported:
          path.parent.type === "ExportNamedDeclaration" ||
          path.parent.type === "ExportDefaultDeclaration",
        superClass:
          node.superClass?.type === "Identifier"
            ? node.superClass.name
            : node.superClass?.type === "MemberExpression" && node.superClass.object.type === "Identifier" && node.superClass.property.type === "Identifier"
            ? `${node.superClass.object.name}.${node.superClass.property.name}`
            : null,
        implements: [],
        methods: [],
        line: node.loc?.start.line ?? 0,
      };
      // Extract implements
      if ((node as any).implements) {
        cls.implements = (node as any).implements.map((i: any) => {
          const expr = i.expression ?? i.id;
          if (!expr) return "unknown";
          if (expr.type === "Identifier") return expr.name;
          if (expr.type === "TSQualifiedName" && expr.left.type === "Identifier" && expr.right.type === "Identifier") {
            return `${expr.left.name}.${expr.right.name}`;
          }
          if (expr.type === "MemberExpression" && expr.object.type === "Identifier" && expr.property.type === "Identifier") {
            return `${expr.object.name}.${expr.property.name}`;
          }
          return expr.name ?? "unknown";
        });
      }
      // Extract methods from class body
      for (const member of node.body.body) {
        if (
          member.type === "ClassMethod" ||
          member.type === "ClassPrivateMethod"
        ) {
          const mFn = extractFunction(member, source, lines, false);
          if (mFn) {
            mFn.kind = "method";
            mFn.name =
              member.key.type === "Identifier"
                ? member.key.name
                : member.key.type === "PrivateName"
                  ? member.key.id.name
                  : "computed";
            cls.methods.push(mFn);
          }
        } else if (
          (member.type === "ClassProperty" || member.type === "ClassPrivateProperty") &&
          member.value?.type === "ArrowFunctionExpression"
        ) {
          const mFn = extractFunction(member.value, source, lines, true);
          if (mFn) {
            mFn.kind = "method";
            mFn.name =
              member.key.type === "Identifier"
                ? member.key.name
                : member.key.type === "PrivateName"
                  ? member.key.id.name
                  : "computed";
            cls.methods.push(mFn);
          }
        }
      }
      result.classes.push(cls);
    },

    VariableDeclaration(path) {
      for (const decl of path.node.declarations) {
        if (decl.id.type === "Identifier") {
          result.variableDeclarations.push({
            kind: path.node.kind as "const" | "let" | "var",
            name: decl.id.name,
            line: path.node.loc?.start.line ?? 0,
          });
        }
      }
    },

    TryStatement() {
      result.tryCatchCount++;
    },

    AwaitExpression() {
      result.asyncAwaitCount++;
    },

    CallExpression(path) {
      const node = path.node;

      // Extract dynamic imports and CommonJS requires
      if (node.callee.type === "Import" && node.arguments.length > 0 && node.arguments[0].type === "StringLiteral") {
        result.imports.push({
          source: node.arguments[0].value,
          specifiers: ["*"],
          bindings: importBindingsFromCall(path),
          isTypeOnly: false,
          line: node.loc?.start.line ?? 0,
        });
      } else if (node.callee.type === "Identifier" && node.callee.name === "require" && node.arguments.length > 0 && node.arguments[0].type === "StringLiteral") {
        const bindings = importBindingsFromCall(path);
        result.imports.push({
          source: node.arguments[0].value,
          specifiers: bindings.length > 0 ? bindings.map((binding) => binding.imported) : ["*"],
          bindings,
          isTypeOnly: false,
          line: node.loc?.start.line ?? 0,
        });
      }

      // Detect .then() pattern — only count when the callee is itself a call
      // expression (e.g. fetch().then(...)), a new expression (new Promise().then()),
      // or an await expression.  Bare identifiers and member expressions are excluded
      // to prevent false positives from thenable libraries (Sequelize, jQuery, etc.).
      if (
        node.callee.type === "MemberExpression" &&
        node.callee.property.type === "Identifier" &&
        node.callee.property.name === "then" &&
        node.arguments.length > 0 &&
        (node.arguments[0].type === "ArrowFunctionExpression" || node.arguments[0].type === "FunctionExpression")
      ) {
        const callerObj = node.callee.object;
        // Only count chained calls — these are almost certainly Promises.
        // Bare identifiers (e.g. `result.then(...)`) are excluded because
        // they could be Sequelize queries, jQuery Deferreds, or other thenables.
        const isChainedCall = callerObj.type === "CallExpression" ||
                              callerObj.type === "AwaitExpression" ||
                              callerObj.type === "NewExpression";
        if (isChainedCall) {
          result.promiseThenCount++;
        }
      }
      // Detect callback pattern: fn(arg, (err, data) => ...) or fn(arg, function(err, data) { ... })
      if (node.arguments.length >= 2) {
        // Prevent false positives for event listeners and array methods
        if (node.callee.type === "MemberExpression" && node.callee.property.type === "Identifier") {
          const name = node.callee.property.name;
          if (["on", "once", "addListener", "forEach", "map", "filter", "reduce"].includes(name)) {
            return;
          }
        }

        const lastArg = node.arguments[node.arguments.length - 1];
        if (
          (lastArg.type === "ArrowFunctionExpression" || lastArg.type === "FunctionExpression") &&
          lastArg.params.length >= 1
        ) {
          // Heuristic: if the first param is "err" or "error", or "e" with multiple params
          const firstParam = lastArg.params[0];
          if (firstParam.type === "Identifier") {
            const isErrName = ["err", "error"].includes(firstParam.name);
            const isNodeStyle = isErrName || (firstParam.name === "e" && lastArg.params.length > 1);
            if (isNodeStyle) {
              result.callbackCount++;
            }
          }
        }
      }
    },

    TSInterfaceDeclaration() {
      result.interfaceCount++;
    },

    TSTypeAliasDeclaration(path) {
      result.typeAliasCount++;
      const target = typeToString(path.node.typeAnnotation);
      if (target && target !== "complex" && target !== "{ ... }") {
        result.typeAliases.push({
          name: path.node.id.name,
          target,
          line: path.node.loc?.start.line ?? 0,
        });
      }
    },

    TSEnumDeclaration() {
      result.enumCount++;
    },
  });

  // Re-associate exports with functions/classes to capture `export { foo }` patterns
  const exportedNames = new Set(result.exports.flatMap((e) => e.source ? [e.name] : [e.name, e.local ?? e.name]));
  for (const fn of result.functions) {
    if (exportedNames.has(fn.name)) fn.exported = true;
  }
  for (const cls of result.classes) {
    if (exportedNames.has(cls.name)) cls.exported = true;
  }

  return result;
}

/** Extract function details from AST node */
function extractFunction(
  node: any,
  source: string,
  lines: string[],
  isArrow: boolean
): ParsedFunction | null {
  const name = node.id?.name ?? node.key?.name ?? "anonymous";
  const startLine = node.loc?.start.line ?? 0;
  const endLine = node.loc?.end.line ?? startLine;

  // Extract params
  const params = (node.params ?? []).map((p: any) => {
    let paramName = "unknown";
    let paramType: string | null = null;
    let optional = false;
    let hasDefault = false;

    if (p.type === "Identifier") {
      paramName = p.name;
      paramType = typeToString(p.typeAnnotation);
      optional = p.optional === true;
    } else if (p.type === "AssignmentPattern") {
      if (p.left.type === "Identifier") {
        paramName = p.left.name;
        paramType = typeToString(p.left.typeAnnotation);
      }
      hasDefault = true;
    } else if (p.type === "TSParameterProperty" && p.parameter.type === "Identifier") {
      paramName = p.parameter.name;
      paramType = typeToString(p.parameter.typeAnnotation);
      optional = p.parameter.optional === true;
    } else if (p.type === "RestElement" && p.argument.type === "Identifier") {
      paramName = `...${p.argument.name}`;
      paramType = typeToString(p.argument.typeAnnotation);
    } else if (p.type === "ObjectPattern") {
      paramName = "{ destructured }";
    } else if (p.type === "ArrayPattern") {
      paramName = "[ destructured ]";
    }
    return { name: paramName, type: paramType, optional, hasDefault };
  });

  // Extract return type
  const returnType = typeToString(node.returnType);

  // Extract function source for analysis
  const bodyLines = lines.slice(startLine - 1, endLine);
  const sourceText = bodyLines.join("\n");

  // Find throw statements and guard clauses via AST to avoid regex limitations
  const throwStatements: string[] = [];
  const guardClauses: string[] = [];
  const sideEffects: string[] = [];
  const calls: ParsedCall[] = [];
  const localTypeAliases: ParsedFunction["localTypeAliases"] = [];

  const addSideEffect = (effect: string) => {
    if (!sideEffects.includes(effect)) sideEffects.push(effect);
  };

  const collectCallsOnly = (n: any, depth: number = 0) => {
    if (!n || typeof n !== "object" || depth > 120) return;
    if (Array.isArray(n)) {
      for (const item of n) collectCallsOnly(item, depth + 1);
      return;
    }

    if (n.type === "CallExpression" || n.type === "OptionalCallExpression") {
      const callSite = extractCallSite(n);
      if (callSite.callee !== "dynamic") {
        calls.push({ ...callSite, confidence: Math.min(callSite.confidence, 0.45) });
      }
    }
    if (n.type === "NewExpression") {
      const callSite = extractCallSite(n, true);
      if (callSite.callee !== "dynamic") {
        calls.push({ ...callSite, confidence: Math.min(callSite.confidence, 0.45) });
      }
    }

    for (const key of Object.keys(n)) {
      if (!["loc", "type", "range", "start", "end", "extra", "leadingComments", "trailingComments", "innerComments", "parent"].includes(key)) {
        collectCallsOnly(n[key], depth + 1);
      }
    }
  };


  if (node.body) {
    const walk = (n: any, depth: number = 0) => {
      // Depth limit prevents stack overflow on deeply nested or generated ASTs
      if (!n || typeof n !== "object" || depth > 150) return;
      
      // Skip nested functions to prevent attributing their behavior to the outer function.
      // Function expressions and arrows are also skipped, otherwise local helpers leak outer side effects.
      if (
        n.type === "FunctionDeclaration" ||
        n.type === "FunctionExpression" ||
        n.type === "ArrowFunctionExpression"
      ) {
        collectCallsOnly(n.body);
        return;
      }

      if (Array.isArray(n)) {
        for (const item of n) walk(item, depth + 1);
        return;
      }
      
      if (n.type === "ThrowStatement") {
        if (!n.argument) return;
        if (n.argument.type === "NewExpression") {
          if (n.argument.callee.type === "Identifier") {
            throwStatements.push(n.argument.callee.name);
          } else if (n.argument.callee.type === "MemberExpression" && n.argument.callee.property.type === "Identifier") {
            throwStatements.push(n.argument.callee.property.name);
          }
        } else if (n.argument.type === "Identifier") {
          throwStatements.push(`Variable<${n.argument.name}>`);
        } else if (n.argument.type === "CallExpression" && n.argument.callee.type === "Identifier") {
          throwStatements.push(n.argument.callee.name);
        }
      }
      
      if (n.type === "IfStatement") {
        // Recursively check if a block contains an early exit (return/throw)
        const containsEarlyExit = (node: any): boolean => {
          if (!node) return false;
          if (node.type === "ReturnStatement" || node.type === "ThrowStatement") return true;
          if (node.type === "BlockStatement") {
            return node.body.some((stmt: any) => containsEarlyExit(stmt));
          }
          // Check nested if/else chains
          if (node.type === "IfStatement") {
            return containsEarlyExit(node.consequent) || containsEarlyExit(node.alternate);
          }
          return false;
        };
        const hasEarlyExit = containsEarlyExit(n.consequent);
        if (hasEarlyExit && n.test.loc) {
          const startL = n.test.loc.start.line - 1;
          const startC = n.test.loc.start.column;
          const endL = n.test.loc.end.line - 1;
          const endC = n.test.loc.end.column;
          if (startL === endL && lines[startL]) {
            guardClauses.push(lines[startL].substring(startC, endC).trim());
          } else if (lines[startL] !== undefined && lines[endL] !== undefined) {
            try {
              let cond = lines[startL].substring(startC) + " ";
              for (let i = startL + 1; i < endL; i++) cond += (lines[i] || "").trim() + " ";
              cond += lines[endL].substring(0, endC).trim();
              guardClauses.push(cond.replace(/\s+/g, " ").trim());
            } catch (e) {
              guardClauses.push("Complex multi-line condition");
            }
          } else {
            guardClauses.push("Complex multi-line condition");
          }
        }
      }

      if (n.type === "CallExpression" || n.type === "OptionalCallExpression") {
        const callSite = extractCallSite(n);
        if (callSite.callee !== "dynamic" || callSite.confidence > 0) {
          calls.push(callSite);
        }

        if (n.callee.type === "MemberExpression") {
          // Extract the root object name, handling nested MemberExpressions
          // like prisma.user.findMany() -> root is "prisma"
          const getRootObjectName = (node: any): string | null => {
            if (node.type === "Identifier") return node.name;
            if (node.type === "MemberExpression") return getRootObjectName(node.object);
            return null;
          };

          let objName = getRootObjectName(n.callee.object) ?? "";
          // Also check one-level patterns like fs/promises
          if (
            n.callee.object.type === "MemberExpression" &&
            n.callee.object.object.type === "Identifier" &&
            n.callee.object.property.type === "Identifier"
          ) {
            const twoLevel = `${n.callee.object.object.name}/${n.callee.object.property.name}`;
            if (twoLevel === "fs/promises") objName = twoLevel;
          }

          // Object-level side effects
          if (objName === "console") addSideEffect("console");
          if (objName === "fs" || objName === "fs/promises") addSideEffect("fs");
          if (objName === "process") addSideEffect("process");
          if (objName === "document" || objName === "window") addSideEffect("dom");
          // Database libraries
          if (["pg", "prisma", "mongoose", "sequelize", "knex", "typeorm", "drizzle", "supabase"].includes(objName)) {
            addSideEffect("database");
          }
          // Network libraries
          if (["axios", "undici", "nodeFetch", "got", "request", "superagent"].includes(objName)) {
            addSideEffect("network");
          }

          if (n.callee.property.type === "Identifier") {
            const propName = n.callee.property.name;
            if ((objName === "window" || objName === "globalThis") && propName === "fetch") addSideEffect("network");
            // React refs and DOM manipulation
            if (propName === "focus" || propName === "scrollTo" || propName === "click") addSideEffect("dom");
            // Note: .then()/.catch()/.finally() are NOT side effects — they are
            // Promise control flow. Removed false-positive "process" classification.
          }
        } else if (n.callee.type === "Identifier") {
          const name = n.callee.name;
          if (name === "fetch") addSideEffect("network");
          if (name === "readFile" || name === "writeFile" || name === "readdir" || name === "appendFile" || name === "mkdir") addSideEffect("fs");
        }
      }

      if (n.type === "NewExpression") {
        const callSite = extractCallSite(n, true);
        if (callSite.callee !== "dynamic" || callSite.confidence > 0) {
          calls.push(callSite);
        }

        if (n.callee.type === "Identifier") {
          const newName = n.callee.name;
          if (["pg", "Pool", "Client", "PrismaClient", "mongoose", "Connection", "Knex"].includes(newName)) {
            addSideEffect("database");
          }
        }
      }

      if (
        n.type === "VariableDeclarator" &&
        n.id?.type === "Identifier" &&
        n.init?.type === "NewExpression"
      ) {
        const typeName = memberToString(n.init.callee);
        if (typeName) {
          localTypeAliases.push({
            name: n.id.name,
            typeName,
            line: n.loc?.start.line ?? n.init.loc?.start.line ?? 0,
          });
        }
      }

      // Detect global mutation: assignments to globalThis, window, or global properties
      if (n.type === "AssignmentExpression" && n.left.type === "MemberExpression") {
        const obj = n.left.object;
        if (
          obj.type === "Identifier" &&
          ["globalThis", "window", "global", "self"].includes(obj.name)
        ) {
          addSideEffect("global_mutation");
        }
      }

      for (const key of Object.keys(n)) {
        if (!["loc", "type", "range", "start", "end", "extra", "leadingComments", "trailingComments", "innerComments", "parent"].includes(key)) {
          walk(n[key], depth + 1);
        }
      }
    };
    walk(node.body);
  }

  return {
    name,
    kind: isArrow ? "arrow" : "function",
    exported: false,
    async: node.async === true,
    generator: node.generator === true,
    params,
    returnType,
    throwStatements,
    sideEffects,
    guardClauses,
    calls,
    localTypeAliases,
    line: startLine,
    endLine,
    source: sourceText,
  };
}
