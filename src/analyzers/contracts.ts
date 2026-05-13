/**
 * Contract analyzer — extracts static contract signals from parsed functions and classes.
 */
import type { ParseResult, ParsedFunction, ParsedClass } from "../parser.js";
import type { BehavioralContract, ContractParam, SideEffect } from "../types.js";
import { hash, now } from "../utils.js";

const VALID_SIDE_EFFECTS: readonly string[] = [
  "console", "fs", "network", "dom", "process", "global_mutation", "database"
];

function toSideEffects(effects: string[]): SideEffect[] {
  return effects.filter((e): e is SideEffect => VALID_SIDE_EFFECTS.includes(e));
}

function roundConfidence(value: number): number {
  return Math.round(Math.min(value, 0.95) * 100) / 100;
}

function functionConfidence(fn: ParsedFunction, params: ContractParam[]): number {
  let confidence = 0.55;

  if (fn.returnType) confidence += 0.18;
  if (params.length === 0 || params.every((p) => p.type || p.name.includes("destructured"))) {
    confidence += 0.14;
  }
  if (fn.throwStatements.length > 0 || fn.guardClauses.length > 0) {
    confidence += 0.06;
  }
  if (fn.sideEffects.length > 0) {
    confidence += 0.04;
  }

  return roundConfidence(confidence);
}

function classConfidence(cls: ParsedClass): number {
  let confidence = 0.6;
  if (cls.superClass) confidence += 0.08;
  if (cls.implements.length > 0) confidence += 0.08;
  if (cls.methods.length > 0) confidence += 0.08;
  return roundConfidence(confidence);
}

/** Extract static contract signals from a file's parse result */
export function extractContracts(
  parseResult: ParseResult,
  filePath: string
): BehavioralContract[] {
  const contracts: BehavioralContract[] = [];
  const timestamp = now();

  // Extract from top-level functions
  for (const fn of parseResult.functions) {
    contracts.push(functionToContract(fn, filePath, timestamp));
  }

  // Extract from classes
  for (const cls of parseResult.classes) {
    // Class-level contract
    contracts.push(classToContract(cls, filePath, timestamp));

    // Method-level contracts
    for (const method of cls.methods) {
      const contract = functionToContract(method, filePath, timestamp);
      contract.symbolName = `${cls.name}.${method.name}`;
      contracts.push(contract);
    }
  }

  return contracts;
}

/** Convert a parsed function to static contract signals */
function functionToContract(
  fn: ParsedFunction,
  filePath: string,
  timestamp: number
): BehavioralContract {
  const params: ContractParam[] = fn.params.map((p) => ({
    name: p.name,
    type: p.type,
    optional: p.optional,
    defaultValue: p.hasDefault ? "(has default)" : null,
  }));

  // Build signature string
  const paramStr = params
    .map((p) => {
      let s = p.name;
      if (p.optional) s += "?";
      if (p.type) s += `: ${p.type}`;
      if (p.defaultValue) s += ` = ${p.defaultValue}`;
      return s;
    })
    .join(", ");

  const asyncPrefix = fn.async ? "async " : "";
  const returnStr = fn.returnType ? `: ${fn.returnType}` : "";
  const signature = `${asyncPrefix}${fn.name}(${paramStr})${returnStr}`;

  // Build a hash of the static behavioral signals
  const uniqueSideEffects = [...new Set(fn.sideEffects)];
  const contractFingerprint = JSON.stringify({
    params: params.map((p) => ({ name: p.name, type: p.type, optional: p.optional })),
    returnType: fn.returnType,
    throws: fn.throwStatements.sort(),
    sideEffects: uniqueSideEffects.sort(),
    guards: fn.guardClauses.sort(),
    async: fn.async,
  });

  return {
    filePath,
    symbolName: fn.name,
    symbolKind: fn.kind === "arrow" ? "arrow" : fn.kind === "method" ? "method" : "function",
    exported: fn.exported,
    params,
    returnType: fn.returnType,
    throws: fn.throwStatements,
    sideEffects: toSideEffects(uniqueSideEffects),
    guards: fn.guardClauses,
    signature,
    hash: hash(contractFingerprint),
    confidence: functionConfidence(fn, params),
    provenance: "heuristic",
    lastUpdated: timestamp,
  };
}

/** Convert a parsed class to static contract signals */
function classToContract(
  cls: ParsedClass,
  filePath: string,
  timestamp: number
): BehavioralContract {
  const methodNames = cls.methods.map((m) => m.name);
  const allThrows = [...new Set(cls.methods.flatMap((m) => m.throwStatements))];
  const allSideEffects = [...new Set(cls.methods.flatMap((m) => m.sideEffects))];
  const allGuards = [...new Set(cls.methods.flatMap((m) => m.guardClauses))];

  const extendsStr = cls.superClass ? ` extends ${cls.superClass}` : "";
  const implStr = cls.implements.length > 0
    ? ` implements ${cls.implements.join(", ")}` : "";
  const signature = `class ${cls.name}${extendsStr}${implStr} { ${methodNames.join(", ")} }`;

  const fingerprint = JSON.stringify({
    superClass: cls.superClass,
    implements: cls.implements.sort(),
    methods: methodNames.sort(),
    throws: allThrows.sort(),
    sideEffects: allSideEffects.sort(),
  });

  return {
    filePath,
    symbolName: cls.name,
    symbolKind: "class",
    exported: cls.exported,
    params: [],
    returnType: null,
    throws: allThrows,
    sideEffects: toSideEffects(allSideEffects),
    guards: allGuards,
    signature,
    hash: hash(fingerprint),
    confidence: classConfidence(cls),
    provenance: "heuristic",
    lastUpdated: timestamp,
  };
}

/** Compare two contract sets and return violations */
export function diffContracts(
  previous: BehavioralContract[],
  current: BehavioralContract[]
): Array<{
  symbolName: string;
  filePath: string;
  type: string;
  detail: string;
}> {
  const violations: Array<{
    symbolName: string;
    filePath: string;
    type: string;
    detail: string;
  }> = [];

  const prevMap = new Map(
    previous.map((c) => [`${c.filePath}::${c.symbolName}`, c])
  );

  for (const curr of current) {
    const key = `${curr.filePath}::${curr.symbolName}`;
    const prev = prevMap.get(key);
    if (!prev) continue; // New symbol, no violation

    if (prev.hash === curr.hash) continue; // Unchanged

    // Check specific changes
    if (prev.returnType !== curr.returnType) {
      violations.push({
        symbolName: curr.symbolName,
        filePath: curr.filePath,
        type: "return_type_changed",
        detail: `Return type changed from '${prev.returnType ?? "untyped"}' to '${curr.returnType ?? "untyped"}'`,
      });
    }

    // Check error path changes (removed or added)
    for (const t of prev.throws) {
      if (!curr.throws.includes(t)) {
        violations.push({
          symbolName: curr.symbolName,
          filePath: curr.filePath,
          type: "missing_error_path",
          detail: `${t} is no longer thrown — callers may depend on this error`,
        });
      }
    }
    for (const t of curr.throws) {
      if (!prev.throws.includes(t)) {
        violations.push({
          symbolName: curr.symbolName,
          filePath: curr.filePath,
          type: "new_error_path",
          detail: `New error path introduced: ${t} — callers may not handle this`,
        });
      }
    }

    // Check guard clause changes (removed or added)
    for (const g of prev.guards) {
      if (!curr.guards.includes(g)) {
        violations.push({
          symbolName: curr.symbolName,
          filePath: curr.filePath,
          type: "missing_guard",
          detail: `Guard clause removed: if (${g})`,
        });
      }
    }
    for (const g of curr.guards) {
      if (!prev.guards.includes(g)) {
        violations.push({
          symbolName: curr.symbolName,
          filePath: curr.filePath,
          type: "new_guard",
          detail: `New guard clause added: if (${g}) — may change statically detected control flow`,
        });
      }
    }

    // Check side effect changes (added or removed)
    for (const se of curr.sideEffects) {
      if (!prev.sideEffects.includes(se)) {
        violations.push({
          symbolName: curr.symbolName,
          filePath: curr.filePath,
          type: "new_side_effect",
          detail: `New side effect introduced: ${se}`,
        });
      }
    }
    for (const se of prev.sideEffects) {
      if (!curr.sideEffects.includes(se)) {
        violations.push({
          symbolName: curr.symbolName,
          filePath: curr.filePath,
          type: "missing_side_effect",
          detail: `Previous side effect removed: ${se} — callers may depend on it`,
        });
      }
    }

    // Check parameter changes
    const prevParamsStr = prev.params.map(p => `${p.name}:${p.type}:${p.optional}:${p.defaultValue}`).join("|");
    const currParamsStr = curr.params.map(p => `${p.name}:${p.type}:${p.optional}:${p.defaultValue}`).join("|");
    if (prevParamsStr !== currParamsStr) {
      violations.push({
        symbolName: curr.symbolName,
        filePath: curr.filePath,
        type: "params_changed",
        detail: `Parameters changed: was (${prev.params.map((p) => p.name).join(", ")}) now (${curr.params.map((p) => p.name).join(", ")})`,
      });
    }
  }

  // Check for removed symbols
  for (const prev of previous) {
    const key = `${prev.filePath}::${prev.symbolName}`;
    const stillExists = current.some(
      (c) => `${c.filePath}::${c.symbolName}` === key
    );
    if (!stillExists && prev.exported) {
      violations.push({
        symbolName: prev.symbolName,
        filePath: prev.filePath,
        type: "symbol_removed",
        detail: `Exported symbol '${prev.symbolName}' was removed`,
      });
    }
  }

  return violations;
}
