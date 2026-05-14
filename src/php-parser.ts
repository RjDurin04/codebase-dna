/**
 * AST-based PHP parser.
 *
 * Mirrors the Babel-backed JS/TS parser by first parsing PHP into a concrete
 * AST and then extracting codebase-dna's shared static signals from that tree.
 */
import phpParser from "php-parser";
import type {
  ParsedCall,
  ParsedClass,
  ParsedFunction,
  ParsedImport,
  ParseResult,
} from "./parser.js";

type PhpNode = Record<string, any> & {
  kind?: string;
  loc?: {
    source?: string | null;
    start?: { line?: number; offset?: number; column?: number };
    end?: { line?: number; offset?: number; column?: number };
  } | null;
};

const Engine = (phpParser as any).Engine ?? phpParser;
const parser = new Engine({
  parser: {
    extractDoc: true,
    suppressErrors: true,
  },
  ast: {
    withPositions: true,
    withSource: true,
  },
  lexer: {
    short_tags: true,
  },
});

const PHP_KEYWORDS = new Set([
  "array",
  "catch",
  "declare",
  "do",
  "echo",
  "empty",
  "eval",
  "exit",
  "for",
  "foreach",
  "function",
  "if",
  "include",
  "include_once",
  "isset",
  "list",
  "match",
  "print",
  "require",
  "require_once",
  "return",
  "switch",
  "throw",
  "try",
  "unset",
  "while",
]);

const NODE_KEYS_TO_SKIP = new Set([
  "kind",
  "loc",
  "leadingComments",
  "trailingComments",
  "comments",
  "errors",
  "tokens",
]);

function createEmptyResult(): ParseResult {
  return {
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
}

function ensurePhpOpenTag(source: string): string {
  return /<\?(php|=)?/i.test(source) ? source : `<?php\n${source}`;
}

function sourceOf(node: PhpNode | null | undefined): string {
  return node?.loc?.source ?? "";
}

function lineOf(node: PhpNode | null | undefined): number {
  return node?.loc?.start?.line ?? 0;
}

function endLineOf(node: PhpNode | null | undefined): number {
  return node?.loc?.end?.line ?? lineOf(node);
}

function nameOf(value: any): string | null {
  if (!value) return null;
  if (typeof value === "string") return value;
  if (typeof value.name === "string") return value.name;
  if (value.name && typeof value.name.name === "string") return value.name.name;

  switch (value.kind) {
    case "identifier":
    case "name":
    case "typereference":
      return value.name ?? value.raw ?? null;
    case "variable":
      return typeof value.name === "string" ? value.name : null;
    case "selfreference":
      return "self";
    case "staticreference":
      return "static";
    case "parentreference":
      return "parent";
    default:
      return null;
  }
}

function leafName(value: string): string {
  const clean = value.replace(/^\\+/, "").trim();
  return clean.split("\\").pop() ?? clean;
}

function typeToString(typeNode: any, nullable: boolean = false): string | null {
  if (!typeNode) return null;

  let value: string | null = null;
  if (typeof typeNode === "string") {
    value = typeNode;
  } else if (typeNode.kind === "uniontype" && Array.isArray(typeNode.types)) {
    value = typeNode.types.map((t: any) => typeToString(t) ?? "unknown").join("|");
  } else if (typeNode.kind === "intersectiontype" && Array.isArray(typeNode.types)) {
    value = typeNode.types.map((t: any) => typeToString(t) ?? "unknown").join("&");
  } else {
    value = nameOf(typeNode) ?? typeNode.raw ?? (sourceOf(typeNode).trim() || null);
  }

  if (!value) return null;
  const cleaned = value.replace(/^\\+/, "").replace(/\s+/g, " ").trim();
  return nullable && !cleaned.startsWith("?") ? `?${cleaned}` : cleaned;
}

function iterChildNodes(node: any): any[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.filter((item) => item && typeof item === "object");

  const children: any[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (NODE_KEYS_TO_SKIP.has(key)) continue;
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object") children.push(item);
      }
    } else {
      children.push(value);
    }
  }
  return children;
}

function walkNode(
  node: any,
  visitor: (node: PhpNode, parent: PhpNode | null) => false | void,
  parent: PhpNode | null = null
): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkNode(item, visitor, parent);
    return;
  }

  const shouldStop = visitor(node, parent);
  if (shouldStop === false) return;

  for (const child of iterChildNodes(node)) {
    walkNode(child, visitor, node);
  }
}

function containsNode(node: any, predicate: (node: PhpNode) => boolean): boolean {
  let found = false;
  walkNode(node, (current) => {
    if (predicate(current)) {
      found = true;
      return false;
    }
  });
  return found;
}

function containsEarlyExit(node: any): boolean {
  return containsNode(node, (current) =>
    current.kind === "return" ||
    current.kind === "throw" ||
    (current.kind === "call" && ["abort", "abort_if", "abort_unless", "throw_if"].includes(calleeName(current)))
  );
}

function variableName(node: any): string | null {
  if (!node) return null;
  if (node.kind !== "variable") return null;
  return typeof node.name === "string" ? node.name : null;
}

function exprToCallee(node: any): string | null {
  if (!node) return null;

  switch (node.kind) {
    case "name":
    case "identifier":
    case "typereference":
      return nameOf(node);
    case "variable":
      return variableName(node);
    case "selfreference":
      return "self";
    case "staticreference":
      return "static";
    case "parentreference":
      return "parent";
    case "call":
      return exprToCallee(node.what);
    case "new":
      return exprToCallee(node.what);
    case "propertylookup":
    case "nullsafepropertylookup": {
      const objectName = exprToCallee(node.what);
      const propertyName = exprToCallee(node.offset);
      if (!objectName || !propertyName) return null;
      return `${objectName}.${propertyName}`;
    }
    case "staticlookup": {
      const objectName = exprToCallee(node.what);
      const propertyName = exprToCallee(node.offset);
      if (!objectName || !propertyName) return null;
      return `${objectName}::${propertyName}`;
    }
    case "offsetlookup":
      return exprToCallee(node.what);
    default:
      return nameOf(node);
  }
}

function calleeName(node: any): string {
  return exprToCallee(node.what) ?? "dynamic";
}

function callKind(callee: string | null, fallback: ParsedCall["kind"] = "identifier"): ParsedCall["kind"] {
  if (!callee) return "dynamic";
  if (callee.includes(".") || callee.includes("::")) return "member";
  return fallback;
}

function pushUniqueCall(calls: ParsedCall[], call: ParsedCall): void {
  if (!call.callee || call.callee === "dynamic") return;
  const key = `${call.kind}:${call.callee}:${call.line}`;
  if (!calls.some((existing) => `${existing.kind}:${existing.callee}:${existing.line}` === key)) {
    calls.push(call);
  }
}

function addSideEffect(effects: string[], effect: string): void {
  if (!effects.includes(effect)) effects.push(effect);
}

function callToParsedCall(node: PhpNode, fallback: ParsedCall["kind"] = "identifier"): ParsedCall {
  const callee = node.kind === "new" ? exprToCallee(node.what) : calleeName(node);
  return {
    callee: callee ?? "dynamic",
    kind: node.kind === "new" ? "new" : callKind(callee, fallback),
    line: lineOf(node),
    confidence: callee ? (callee.includes(".") || callee.includes("::") ? 0.65 : 0.8) : 0.25,
  };
}

function isConsoleCall(callee: string): boolean {
  return (
    ["dump", "dd", "ray", "var_dump", "print_r", "logger"].includes(callee) ||
    callee.startsWith("Log::") ||
    callee.startsWith("logger.")
  );
}

function isFilesystemCall(callee: string): boolean {
  return (
    ["file_get_contents", "file_put_contents", "fopen", "fwrite", "unlink", "mkdir", "rmdir", "copy", "rename"].includes(callee) ||
    callee.startsWith("Storage::") ||
    callee.startsWith("File::")
  );
}

function isNetworkCall(callee: string): boolean {
  return (
    callee.startsWith("Http::") ||
    callee.startsWith("HttpClient::") ||
    callee.startsWith("GuzzleHttp\\") ||
    callee.startsWith("curl_")
  );
}

function isDatabaseCall(callee: string): boolean {
  const root = callee.split(/::|\./)[0] ?? callee;
  const method = callee.split(/::|\./).pop() ?? callee;
  const explicitDatabaseRoot =
    ["DB", "Schema", "PDO", "mysqli"].includes(root) ||
    /(?:Query|Builder|Repository|Model)$/.test(root) ||
    /(?:query|builder|repository|model|table|db)$/i.test(root);

  return (
    callee.startsWith("DB::") ||
    callee.startsWith("Schema::") ||
    ["query", "table", "select", "insert", "update", "delete", "transaction"].includes(method) ||
    (explicitDatabaseRoot && ["create", "save", "destroy", "find", "where", "with", "paginate", "first", "get", "belongsTo", "hasMany", "belongsToMany", "morphMany"].includes(method))
  );
}

function isProcessCall(callee: string): boolean {
  return ["env", "putenv", "ini_set", "set_time_limit", "exec", "shell_exec", "proc_open", "passthru", "system"].includes(callee);
}

function throwName(node: PhpNode): string | null {
  const what = node.what;
  if (!what) return null;
  if (what.kind === "new") {
    const name = exprToCallee(what.what);
    return name ? leafName(name) : null;
  }
  if (what.kind === "variable") {
    const name = variableName(what);
    return name ? `Variable<${name}>` : null;
  }
  if (what.kind === "call") {
    const name = calleeName(what);
    return name !== "dynamic" ? name : null;
  }
  return null;
}

function collectBodySignals(body: any): {
  throws: string[];
  guards: string[];
  sideEffects: string[];
  calls: ParsedCall[];
  generator: boolean;
} {
  const throws: string[] = [];
  const guards: string[] = [];
  const sideEffects: string[] = [];
  const calls: ParsedCall[] = [];
  let generator = false;

  const addThrow = (name: string | null) => {
    if (name && !throws.includes(name)) throws.push(name);
  };

  walkNode(body, (node) => {
    if (node !== body && ["function", "method", "closure", "arrowfunc"].includes(node.kind ?? "")) {
      return false;
    }

    switch (node.kind) {
      case "yield":
      case "yieldfrom":
        generator = true;
        break;
      case "throw":
        addThrow(throwName(node));
        break;
      case "if":
        if (containsEarlyExit(node.body)) {
          const guard = sourceOf(node.test).replace(/\s+/g, " ").trim();
          if (guard && guards.length < 20) guards.push(guard);
        }
        break;
      case "call": {
        const call = callToParsedCall(node);
        pushUniqueCall(calls, call);

        const callee = call.callee;
        if (callee === "abort" || callee === "abort_if" || callee === "abort_unless") {
          addThrow("abort");
        }
        if (callee === "throw_if") addThrow("throw_if");
        if (callee === "abort_if" && node.arguments?.[0]) {
          const guard = sourceOf(node.arguments[0]).replace(/\s+/g, " ").trim();
          if (guard && guards.length < 20) guards.push(guard);
        }
        if (callee === "abort_unless" && node.arguments?.[0]) {
          const guard = `!(${sourceOf(node.arguments[0]).replace(/\s+/g, " ").trim()})`;
          if (guard && guards.length < 20) guards.push(guard);
        }

        if (isConsoleCall(callee)) addSideEffect(sideEffects, "console");
        if (isFilesystemCall(callee)) addSideEffect(sideEffects, "fs");
        if (isNetworkCall(callee)) addSideEffect(sideEffects, "network");
        if (isDatabaseCall(callee)) addSideEffect(sideEffects, "database");
        if (isProcessCall(callee)) addSideEffect(sideEffects, "process");
        break;
      }
      case "new": {
        const call = callToParsedCall(node, "new");
        pushUniqueCall(calls, call);
        if (["PDO", "mysqli", "Redis"].includes(call.callee)) {
          addSideEffect(sideEffects, "database");
        }
        break;
      }
      case "echo":
      case "print":
        addSideEffect(sideEffects, "console");
        break;
      case "include":
        addSideEffect(sideEffects, "fs");
        break;
      case "assign": {
        const left = node.left;
        if (left?.kind === "offsetlookup" && exprToCallee(left.what) === "GLOBALS") {
          addSideEffect(sideEffects, "global_mutation");
        }
        break;
      }
    }
  });

  return { throws, guards, sideEffects, calls, generator };
}

function paramToParsed(param: PhpNode): ParsedFunction["params"][number] {
  const rawName = nameOf(param.name);
  return {
    name: `${param.variadic ? "..." : ""}${rawName ?? "unknown"}`,
    type: typeToString(param.type, param.nullable === true),
    optional: param.value != null,
    hasDefault: param.value != null,
  };
}

function functionToParsed(
  node: PhpNode,
  kind: "function" | "method" | "arrow",
  exported: boolean
): ParsedFunction {
  const bodySignals = node.body ? collectBodySignals(node.body) : {
    throws: [],
    guards: [],
    sideEffects: [],
    calls: [],
    generator: false,
  };

  return {
    name: nameOf(node.name) ?? "anonymous",
    kind,
    exported,
    async: false,
    generator: bodySignals.generator,
    params: (node.arguments ?? []).map((param: PhpNode) => paramToParsed(param)),
    returnType: typeToString(node.type, node.nullable === true),
    throwStatements: bodySignals.throws,
    sideEffects: bodySignals.sideEffects,
    guardClauses: bodySignals.guards,
    calls: bodySignals.calls,
    localTypeAliases: [],
    line: lineOf(node),
    endLine: endLineOf(node),
    source: sourceOf(node),
  };
}

function classToParsed(node: PhpNode): ParsedClass {
  const cls: ParsedClass = {
    name: nameOf(node.name) ?? "anonymous",
    exported: true,
    superClass: node.extends ? leafName(typeToString(node.extends) ?? "") : null,
    implements: [],
    methods: [],
    line: lineOf(node),
  };

  if (Array.isArray(node.implements)) {
    cls.implements.push(...node.implements.map((impl: PhpNode) => typeToString(impl)).filter(Boolean) as string[]);
  }
  if (Array.isArray(node.extends) && node.kind === "interface") {
    cls.implements.push(...node.extends.map((impl: PhpNode) => typeToString(impl)).filter(Boolean) as string[]);
  }

  const body = Array.isArray(node.body) ? node.body : [];
  for (const member of body) {
    if (member?.kind !== "method") continue;
    const visibility = member.visibility ?? "public";
    const isPublic = visibility !== "private" && visibility !== "protected";
    cls.methods.push(functionToParsed(member, "method", isPublic));
  }

  return cls;
}

function extractUseImports(node: PhpNode): ParsedImport[] {
  const imports: ParsedImport[] = [];
  const prefix = node.name ? `${String(node.name).replace(/^\\+|\\+$/g, "")}\\` : "";

  for (const item of node.items ?? []) {
    const itemName = String(item.name ?? "").replace(/^\\+/, "");
    const source = `${prefix}${itemName}`.replace(/\\+/g, "\\").replace(/\\$/, "");
    if (!source) continue;
    imports.push({
      source,
      specifiers: [nameOf(item.alias) ?? leafName(source)],
      bindings: [{
        imported: leafName(source),
        local: nameOf(item.alias) ?? leafName(source),
        kind: "named",
      }],
      isTypeOnly: false,
      line: lineOf(item),
    });
  }

  return imports;
}

function literalString(node: any): string | null {
  if (!node) return null;
  if (node.kind === "string") return String(node.value);
  if (node.kind === "magic" && sourceOf(node) === "__DIR__") return ".";
  if (node.kind === "bin" && node.type === ".") {
    const left = literalString(node.left);
    const right = literalString(node.right);
    if (left && right) return `${left}${right.startsWith("/") ? "" : "/"}${right}`;
  }
  return null;
}

function includeToImport(node: PhpNode): ParsedImport | null {
  const target = literalString(node.target);
  if (!target) return null;
  return {
    source: target,
    specifiers: ["*"],
    bindings: [],
    isTypeOnly: false,
    line: lineOf(node),
  };
}

function collectVariables(node: any, result: ParseResult): void {
  const seen = new Set<string>();
  const addVar = (variable: any) => {
    const name = variableName(variable);
    if (!name || /^(this|GLOBALS|_SERVER|_GET|_POST|_FILES|_COOKIE|_SESSION|_REQUEST|_ENV)$/.test(name)) {
      return;
    }
    const key = name;
    if (seen.has(key)) return;
    seen.add(key);
    result.variableDeclarations.push({
      kind: "var",
      name,
      line: lineOf(variable),
    });
  };

  walkNode(node, (current) => {
    if (current.kind === "assign") addVar(current.left);
    if (current.kind === "foreach") {
      addVar(current.key);
      addVar(current.value);
    }
    if (current.kind === "static" && Array.isArray(current.variables)) {
      for (const variable of current.variables) addVar(variable.variable);
    }
  });
}

function collectTopLevel(node: any, result: ParseResult): void {
  const children = node?.children ?? [];
  for (const child of children) {
    if (!child) continue;
    switch (child.kind) {
      case "namespace":
        collectTopLevel(child, result);
        break;
      case "usegroup":
        result.imports.push(...extractUseImports(child));
        break;
      case "function":
        result.functions.push(functionToParsed(child, "function", true));
        result.functionDeclStyle++;
        break;
      case "class":
      case "interface":
      case "trait":
      case "enum":
        result.classes.push(classToParsed(child));
        if (child.kind === "interface") result.interfaceCount++;
        if (child.kind === "enum") result.enumCount++;
        result.functionDeclStyle += result.classes[result.classes.length - 1].methods.length;
        break;
      default:
        break;
    }
  }
}

function collectFileLevelSignals(ast: any, result: ParseResult): void {
  walkNode(ast, (node) => {
    switch (node.kind) {
      case "try":
        result.tryCatchCount++;
        break;
      case "arrowfunc":
        result.arrowFnStyle++;
        break;
      case "include": {
        const imp = includeToImport(node);
        if (imp) result.imports.push(imp);
        break;
      }
    }
  });

  collectVariables(ast, result);
}

export function parsePhpFile(source: string, filePath: string = "unknown"): ParseResult {
  const result = createEmptyResult();

  try {
    const ast = parser.parseCode(ensurePhpOpenTag(source), filePath);
    collectTopLevel(ast, result);
    collectFileLevelSignals(ast, result);
    return result;
  } catch (err: any) {
    console.warn(`[codebase-dna] Warning: Failed to parse PHP file ${filePath}. Error: ${err.message}`);
    return result;
  }
}
