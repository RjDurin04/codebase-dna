import { expect, test, describe } from "vitest";
import {
  createAccumulator,
  accumulateFile,
  resolveConventions,
} from "../analyzers/conventions.js";
import { parseFile } from "../parser.js";

describe("createAccumulator", () => {
  test("returns empty counters", () => {
    const acc = createAccumulator();
    expect(Object.keys(acc.fileNaming)).toHaveLength(0);
    expect(Object.keys(acc.variableNaming)).toHaveLength(0);
    expect(Object.keys(acc.functionNaming)).toHaveLength(0);
    expect(Object.keys(acc.asyncPattern)).toHaveLength(0);
  });
});

describe("accumulateFile", () => {
  test("counts file naming conventions", () => {
    const acc = createAccumulator();
    const code = `export const x = 1;`;
    const parsed = parseFile(code, "typescript", "my-component.ts");
    accumulateFile(acc, parsed, "my-component.ts");
    expect(acc.fileNaming["kebab-case"]).toBeDefined();
    expect(acc.fileNaming["kebab-case"].count).toBe(1);
  });

  test("counts async/await occurrences accurately", () => {
    const acc = createAccumulator();
    const code = `
      export async function a() { await fetch("/1"); await fetch("/2"); }
      export async function b() { await fetch("/3"); }
    `;
    const parsed = parseFile(code, "typescript", "async-file.ts");
    accumulateFile(acc, parsed, "async-file.ts");
    expect(acc.asyncPattern["async-await"]?.count).toBe(3);
  });

  test("counts named vs default exports", () => {
    const acc = createAccumulator();
    const code = `
      export const foo = 1;
      export const bar = 2;
      export default function main() {}
    `;
    const parsed = parseFile(code, "typescript", "exports-file.ts");
    accumulateFile(acc, parsed, "exports-file.ts");
    expect(acc.exportStyle["named-exports"]?.count).toBe(2);
    expect(acc.exportStyle["default-export"]?.count).toBe(1);
  });

  test("skips naming detection for exempted file names", () => {
    const acc = createAccumulator();
    const code = `export const x = 1;`;
    const parsed = parseFile(code, "typescript", "index.ts");
    accumulateFile(acc, parsed, "index.ts", ["index"]);
    // "index" is exempted, so no file naming entry should exist
    expect(Object.keys(acc.fileNaming)).toHaveLength(0);
  });

  test("counts variable declaration kinds", () => {
    const acc = createAccumulator();
    const code = `
      const a = 1;
      const b = 2;
      let c = 3;
    `;
    const parsed = parseFile(code, "typescript", "vars.ts");
    accumulateFile(acc, parsed, "vars.ts");
    expect(acc.variableDecls["const"]?.count).toBe(2);
    expect(acc.variableDecls["let"]?.count).toBe(1);
  });
});

describe("resolveConventions", () => {
  test("returns conventions above threshold", () => {
    const acc = createAccumulator();
    // Simulate 10 kebab-case files, 2 camelCase files
    for (let i = 0; i < 10; i++) {
      const code = `export const x = ${i};`;
      const parsed = parseFile(code, "typescript", `my-file-${i}.ts`);
      accumulateFile(acc, parsed, `my-file-${i}.ts`);
    }
    for (let i = 0; i < 2; i++) {
      const code = `export const x = ${i};`;
      const parsed = parseFile(code, "typescript", `myFile${i}.ts`);
      accumulateFile(acc, parsed, `myFile${i}.ts`);
    }

    const conventions = resolveConventions(acc, 0.75);
    const fileConv = conventions.find(c => c.category === "naming_files");
    expect(fileConv).toBeDefined();
    expect(fileConv!.dominantPattern).toBe("kebab-case");
    expect(fileConv!.confidence).toBeGreaterThanOrEqual(0.75);
  });

  test("keeps weak mixed conventions visible below threshold", () => {
    const acc = createAccumulator();
    // 5 kebab vs 5 camel - 50% confidence, below 0.75 threshold
    for (let i = 0; i < 5; i++) {
      const code = `export const x = ${i};`;
      accumulateFile(acc, parseFile(code, "typescript", `my-file-${i}.ts`), `my-file-${i}.ts`);
      accumulateFile(acc, parseFile(code, "typescript", `myFile${i}.ts`), `myFile${i}.ts`);
    }

    const conventions = resolveConventions(acc, 0.75);
    const fileConv = conventions.find(c => c.category === "naming_files");
    expect(fileConv).toBeDefined();
    expect(fileConv!.confidence).toBe(0.5);
  });

  test("unknown naming evidence lowers confidence instead of inflating it", () => {
    const acc = createAccumulator();
    const parsed = parseFile(`const processData = 1; const formatName = 2; const user = 3; const order = 4;`, "typescript", "mixed-names.ts");
    accumulateFile(acc, parsed, "mixed-names.ts");

    const conventions = resolveConventions(acc, 0.75);
    const variableConv = conventions.find(c => c.category === "naming_variables");
    expect(variableConv?.dominantPattern).toBe("camelCase");
    expect(variableConv?.confidence).toBe(0.5);
  });

  test("returns empty array for empty accumulator", () => {
    const acc = createAccumulator();
    const conventions = resolveConventions(acc, 0.75);
    expect(conventions).toEqual([]);
  });

  test("limits examples to 3 per convention", () => {
    const acc = createAccumulator();
    for (let i = 0; i < 10; i++) {
      const code = `export const x = ${i};`;
      accumulateFile(acc, parseFile(code, "typescript", `my-file-${i}.ts`), `my-file-${i}.ts`);
    }
    const conventions = resolveConventions(acc, 0.5);
    for (const c of conventions) {
      expect(c.examples.length).toBeLessThanOrEqual(3);
    }
  });
});
