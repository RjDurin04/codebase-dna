import { expect, test, describe } from "vitest";
import { normalizePath } from "../utils.js";
import { detectNamingStyle } from "../utils.js";
import { formatContractMarkdown } from "../tools/contract.js";
import type { BehavioralContract } from "../types.js";

describe("Path traversal guard logic", () => {
  function isInsideRoot(absPath: string, rootDir: string): boolean {
    const normalizedRoot = normalizePath(rootDir).replace(/\/+$/, "");
    const p = normalizePath(absPath);
    return p === normalizedRoot || p.startsWith(normalizedRoot + "/");
  }

  test("accepts files inside project root", () => {
    expect(isInsideRoot("/project/src/foo.ts", "/project")).toBe(true);
  });

  test("accepts the project root itself", () => {
    expect(isInsideRoot("/project", "/project")).toBe(true);
    expect(isInsideRoot("/project", "/project/")).toBe(true);
  });

  test("rejects paths outside project root", () => {
    expect(isInsideRoot("/other/file.ts", "/project")).toBe(false);
  });

  test("rejects prefix collisions (e.g. /project-evil)", () => {
    expect(isInsideRoot("/project-evil/file.ts", "/project")).toBe(false);
  });
});

describe("normalizePath", () => {
  test("normalizes separators and dot segments", () => {
    expect(normalizePath("C:\\project\\src\\..\\lib\\file.ts")).toBe("C:/project/lib/file.ts");
  });

  test("keeps glob patterns intact", () => {
    expect(normalizePath("src\\**\\*.ts")).toBe("src/**/*.ts");
  });
});

describe("detectNamingStyle", () => {
  test("detects kebab-case", () => {
    expect(detectNamingStyle("my-component")).toBe("kebab-case");
  });

  test("detects camelCase", () => {
    expect(detectNamingStyle("myComponent")).toBe("camelCase");
  });

  test("detects PascalCase", () => {
    expect(detectNamingStyle("MyComponent")).toBe("PascalCase");
  });

  test("detects snake_case", () => {
    expect(detectNamingStyle("my_component")).toBe("snake_case");
  });

  test("returns unknown for exempted names", () => {
    expect(detectNamingStyle("index", ["index"])).toBe("unknown");
  });

  test("returns unknown for single lowercase words (ambiguous)", () => {
    expect(detectNamingStyle("utils")).toBe("unknown");
    expect(detectNamingStyle("store")).toBe("unknown");
    expect(detectNamingStyle("config")).toBe("unknown");
  });
});

describe("formatContractMarkdown", () => {
  test("uses uncertainty wording for absent side effects and runtime behavior", () => {
    const contract: BehavioralContract = {
      filePath: "/project/src/pure.ts",
      symbolName: "formatName",
      symbolKind: "function",
      exported: true,
      params: [],
      returnType: "string",
      throws: [],
      sideEffects: [],
      guards: [],
      signature: "formatName(): string",
      hash: "abc",
      confidence: 0.78,
      provenance: "heuristic",
      lastUpdated: 1,
    };

    const markdown = formatContractMarkdown(contract);

    expect(markdown).toContain("### Static Behavior Signals");
    expect(markdown).toContain("No side effects detected by static heuristics");
    expect(markdown).not.toContain("Pure (No side effects)");
    expect(markdown).not.toContain("### Expected Behavior");
  });
});
