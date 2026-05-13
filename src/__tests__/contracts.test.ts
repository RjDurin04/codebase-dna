import { expect, test, describe } from "vitest";
import { diffContracts } from "../analyzers/contracts.js";
import { extractContracts } from "../analyzers/contracts.js";
import { parseFile } from "../parser.js";
import type { BehavioralContract } from "../types.js";

function makeContract(overrides: Partial<BehavioralContract> = {}): BehavioralContract {
  return {
    filePath: "/project/src/service.ts",
    symbolName: "doWork",
    symbolKind: "function",
    exported: true,
    params: [{ name: "input", type: "string", optional: false, defaultValue: null }],
    returnType: "Promise<void>",
    throws: ["Error"],
    sideEffects: [],
    guards: ["!input"],
    signature: "async doWork(input: string): Promise<void>",
    hash: "abc123",
    lastUpdated: Date.now(),
    ...overrides,
  };
}

describe("diffContracts", () => {
  test("returns empty for identical contracts", () => {
    const contracts = [makeContract()];
    expect(diffContracts(contracts, contracts)).toEqual([]);
  });

  test("detects return type change", () => {
    const prev = [makeContract({ hash: "a" })];
    const curr = [makeContract({ hash: "b", returnType: "string" })];
    const violations = diffContracts(prev, curr);
    expect(violations.some(v => v.type === "return_type_changed")).toBe(true);
  });

  test("detects removed throw path", () => {
    const prev = [makeContract({ hash: "a", throws: ["Error", "TypeError"] })];
    const curr = [makeContract({ hash: "b", throws: ["Error"] })];
    const violations = diffContracts(prev, curr);
    expect(violations.some(v => v.type === "missing_error_path")).toBe(true);
  });

  test("detects new side effect", () => {
    const prev = [makeContract({ hash: "a", sideEffects: [] })];
    const curr = [makeContract({ hash: "b", sideEffects: ["database"] })];
    const violations = diffContracts(prev, curr);
    expect(violations.some(v => v.type === "new_side_effect")).toBe(true);
  });

  test("detects removed guard clause", () => {
    const prev = [makeContract({ hash: "a", guards: ["!input", "input.length === 0"] })];
    const curr = [makeContract({ hash: "b", guards: ["!input"] })];
    const violations = diffContracts(prev, curr);
    expect(violations.some(v => v.type === "missing_guard")).toBe(true);
  });

  test("detects removed exported symbol", () => {
    const prev = [makeContract({ exported: true })];
    const violations = diffContracts(prev, []);
    expect(violations.some(v => v.type === "symbol_removed")).toBe(true);
  });

  test("ignores removed non-exported symbol", () => {
    const prev = [makeContract({ exported: false })];
    const violations = diffContracts(prev, []);
    expect(violations).toEqual([]);
  });

  test("ignores new symbols (no violation)", () => {
    const curr = [makeContract({ symbolName: "brandNew" })];
    expect(diffContracts([], curr)).toEqual([]);
  });

  test("detects parameter changes", () => {
    const prev = [makeContract({ hash: "a", params: [{ name: "a", type: "string", optional: false, defaultValue: null }] })];
    const curr = [makeContract({ hash: "b", params: [{ name: "a", type: "number", optional: false, defaultValue: null }] })];
    const violations = diffContracts(prev, curr);
    expect(violations.some(v => v.type === "params_changed")).toBe(true);
  });
});

describe("extractContracts", () => {
  test("extracts function contracts from parsed file", () => {
    const code = `
      export async function fetchUser(id: string): Promise<User> {
        if (!id) throw new Error("missing id");
        const user = await db.query("SELECT * FROM users WHERE id = ?", [id]);
        return user;
      }
    `;
    const parsed = parseFile(code, "typescript", "/project/src/user.ts");
    const contracts = extractContracts(parsed, "/project/src/user.ts");
    expect(contracts.length).toBeGreaterThanOrEqual(1);
    const c = contracts.find(c => c.symbolName === "fetchUser")!;
    expect(c.exported).toBe(true);
    expect(c.throws).toContain("Error");
    expect(c.params[0].name).toBe("id");
    expect(c.provenance).toBe("heuristic");
    expect(c.confidence).toBeGreaterThan(0.7);
  });

  test("extracts class and method contracts", () => {
    const code = `
      export class UserService {
        async getUser(id: string) {
          if (!id) throw new Error("no id");
          return fetch("/api/user/" + id);
        }
      }
    `;
    const parsed = parseFile(code, "typescript", "/project/src/svc.ts");
    const contracts = extractContracts(parsed, "/project/src/svc.ts");
    const classCt = contracts.find(c => c.symbolKind === "class");
    const methodCt = contracts.find(c => c.symbolName === "UserService.getUser");
    expect(classCt).toBeDefined();
    expect(methodCt).toBeDefined();
    expect(methodCt!.throws).toContain("Error");
  });

  test("handles file with only types (no contracts)", () => {
    const code = `
      export interface User { id: string; name: string; }
      export type UserId = string;
    `;
    const parsed = parseFile(code, "typescript", "/project/src/types.ts");
    const contracts = extractContracts(parsed, "/project/src/types.ts");
    expect(contracts).toEqual([]);
  });
});
