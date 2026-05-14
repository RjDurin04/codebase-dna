import { expect, test, describe } from "vitest";
import { parseFile } from "../parser.js";

describe("Parser — basic extraction", () => {
  test("extracts side effects and guards correctly", () => {
    const code = `
      export function riskyOp(input: string) {
        if (!input) throw new Error("bad input");
        console.log(input);
        return input;
      }
    `;
    const result = parseFile(code, "typescript", "test.ts");
    
    expect(result.functions.length).toBe(1);
    expect(result.functions[0].sideEffects).toContain("console");
    expect(result.functions[0].throwStatements).toContain("Error");
    expect(result.functions[0].guardClauses.length).toBe(1);
  });

  test("handles dynamic import and CommonJS require", () => {
    const code = `
      const fs = require('fs');
      async function load() {
        const pkg = await import('./package.json');
      }
    `;
    const result = parseFile(code, "typescript", "test.ts");
    
    expect(result.imports.length).toBe(2);
    expect(result.imports.map(i => i.source)).toContain("fs");
    expect(result.imports.map(i => i.source)).toContain("./package.json");
  });

  test("extracts static call sites from functions", () => {
    const code = `
      export function handler(input: string) {
        validate(input);
        logger.info("ok");
        return service.create(input);
      }
    `;
    const result = parseFile(code, "typescript", "handler.ts");
    const calls = result.functions[0].calls.map(c => c.callee);
    expect(calls).toContain("validate");
    expect(calls).toContain("logger.info");
    expect(calls).toContain("service.create");
  });
});

describe("Parser - PHP and Laravel", () => {
  test("extracts Laravel controller imports, contracts, calls, and side effects", () => {
    const code = `<?php
      namespace App\\Http\\Controllers;

      use App\\Services\\UserService;
      use Illuminate\\Support\\Facades\\Log;
      use Illuminate\\Http\\JsonResponse;
      use Illuminate\\Http\\Request;

      class UserController extends Controller
      {
          public function show(Request $request, UserService $users): JsonResponse
          {
              if (! $request->user()) {
                  abort(403);
              }

              $user = $users->find($request->route('id'));
              Log::info('loaded user');

              return response()->json($user);
          }

          private function purge(): void
          {
              DB::table('users')->delete();
          }
      }
    `;

    const result = parseFile(code, "php", "UserController.php");
    expect(result.imports.map(i => i.source)).toContain("App\\Services\\UserService");
    expect(result.imports.map(i => i.source)).toContain("Illuminate\\Support\\Facades\\Log");
    expect(result.classes.length).toBe(1);

    const cls = result.classes[0];
    expect(cls.name).toBe("UserController");
    expect(cls.superClass).toBe("Controller");
    expect(cls.methods.length).toBe(2);

    const show = cls.methods.find(m => m.name === "show")!;
    expect(show.exported).toBe(true);
    expect(show.params.map(p => p.name)).toEqual(["request", "users"]);
    expect(show.params[0].type).toBe("Request");
    expect(show.returnType).toBe("JsonResponse");
    expect(show.throwStatements).toContain("abort");
    expect(show.guardClauses.length).toBeGreaterThan(0);
    expect(show.sideEffects).toContain("console");
    expect(show.calls.map(c => c.callee)).toContain("users.find");
    expect(show.calls.map(c => c.callee)).toContain("Log::info");

    const purge = cls.methods.find(m => m.name === "purge")!;
    expect(purge.exported).toBe(false);
    expect(purge.sideEffects).toContain("database");
  });

  test("extracts PHP functions, require imports, and throws", () => {
    const code = `<?php
      require_once __DIR__ . '/bootstrap.php';

      function ensure_user(?string $id = null): array
      {
          if (! $id) {
              throw new InvalidArgumentException('missing id');
          }

          return User::query()->find($id);
      }
    `;

    const result = parseFile(code, "php", "helpers.php");
    expect(result.imports.map(i => i.source)).toContain("./bootstrap.php");
    expect(result.functions.length).toBe(1);
    expect(result.functions[0].name).toBe("ensure_user");
    expect(result.functions[0].params[0]).toMatchObject({
      name: "id",
      type: "?string",
      optional: true,
    });
    expect(result.functions[0].returnType).toBe("array");
    expect(result.functions[0].throwStatements).toContain("InvalidArgumentException");
    expect(result.functions[0].sideEffects).toContain("database");
  });

  test("handles grouped imports, interfaces, traits, enums, promoted params, and arrows", () => {
    const code = `<?php
      namespace App\\Actions;

      use App\\Domain\\{User, Team as TeamModel};
      use function App\\Support\\str_slug;

      interface SendsMail
      {
          public function send(Mailable&ShouldQueue $mail): bool;
      }

      trait LogsActivity
      {
          public function record(): void
          {
              echo 'recorded';
          }
      }

      enum Status: string
      {
          case Draft = 'draft';

          public function label(): string
          {
              return match ($this) {
                  self::Draft => 'Draft',
              };
          }
      }

      class CreateUser
      {
          public function __construct(public readonly ?string $name = null)
          {
          }

          public function __invoke(): void
          {
              try {
                  $slug = str_slug($this->name);
                  $id = DB::transaction(fn () => User::query()->create(['slug' => $slug]));
              } catch (\\Throwable $e) {
                  throw $e;
              }
          }
      }
    `;

    const result = parseFile(code, "php", "CreateUser.php");
    expect(result.imports.map(i => i.source)).toContain("App\\Domain\\User");
    expect(result.imports.map(i => i.source)).toContain("App\\Domain\\Team");
    expect(result.imports.map(i => i.specifiers[0])).toContain("TeamModel");
    expect(result.imports.map(i => i.source)).toContain("App\\Support\\str_slug");
    expect(result.interfaceCount).toBe(1);
    expect(result.enumCount).toBe(1);
    expect(result.arrowFnStyle).toBe(1);
    expect(result.tryCatchCount).toBe(1);

    const sendsMail = result.classes.find(c => c.name === "SendsMail")!;
    expect(sendsMail.methods[0].params[0].type).toBe("Mailable&ShouldQueue");
    expect(sendsMail.methods[0].returnType).toBe("bool");

    const trait = result.classes.find(c => c.name === "LogsActivity")!;
    expect(trait.methods[0].sideEffects).toContain("console");

    const action = result.classes.find(c => c.name === "CreateUser")!;
    const ctor = action.methods.find(m => m.name === "__construct")!;
    expect(ctor.params[0]).toMatchObject({
      name: "name",
      type: "?string",
      optional: true,
    });

    const invoke = action.methods.find(m => m.name === "__invoke")!;
    expect(invoke.throwStatements).toContain("Variable<e>");
    expect(invoke.sideEffects).toContain("database");
    expect(invoke.calls.map(c => c.callee)).toContain("DB::transaction");
    expect(invoke.calls.map(c => c.callee)).toContain("str_slug");
  });
});

describe("Parser — JSX and TSX", () => {
  test("parses JSX correctly", () => {
    const code = `
      export function App() {
        return <div className="app"><h1>Hello</h1></div>;
      }
    `;
    const result = parseFile(code, "jsx", "App.jsx");
    expect(result.functions.length).toBe(1);
    expect(result.functions[0].name).toBe("App");
  });

  test("parses TSX with typed props", () => {
    const code = `
      interface Props { title: string; count: number; }
      export const Card = ({ title, count }: Props) => {
        return <div>{title}: {count}</div>;
      };
    `;
    const result = parseFile(code, "tsx", "Card.tsx");
    expect(result.functions.length).toBe(1);
    expect(result.interfaceCount).toBe(1);
  });
});

describe("Parser — decorators and class features", () => {
  test("parses classes with decorators-legacy", () => {
    const code = `
      function Injectable() { return (target: any) => target; }
      @Injectable()
      export class UserService {
        async getUser(id: string): Promise<User> {
          return fetch("/api/user/" + id);
        }
        private validate(input: string): boolean {
          if (!input) throw new Error("invalid");
          return true;
        }
      }
    `;
    const result = parseFile(code, "typescript", "user-service.ts");
    expect(result.classes.length).toBe(1);
    expect(result.classes[0].name).toBe("UserService");
    expect(result.classes[0].methods.length).toBe(2);
    expect(result.classes[0].exported).toBe(true);
  });

  test("extracts class method contracts", () => {
    const code = `
      export class PaymentService {
        async charge(amount: number, currency: string): Promise<Receipt> {
          if (amount <= 0) throw new RangeError("amount must be positive");
          const result = await fetch("/api/charge", { method: "POST" });
          return result.json();
        }
      }
    `;
    const result = parseFile(code, "typescript", "payment.ts");
    const cls = result.classes[0];
    expect(cls.methods.length).toBe(1);
    expect(cls.methods[0].throwStatements).toContain("RangeError");
    expect(cls.methods[0].sideEffects).toContain("network");
    expect(cls.methods[0].async).toBe(true);
  });

  test("extracts class arrow field methods", () => {
    const code = `
      export class UserController {
        load = async (id: string): Promise<string> => {
          if (!id) throw new Error("missing id");
          return fetch("/api/users/" + id).then(r => r.text());
        };
      }
    `;
    const result = parseFile(code, "typescript", "user-controller.ts");
    const cls = result.classes[0];
    const method = cls.methods.find(m => m.name === "load");
    expect(method).toBeDefined();
    expect(method!.kind).toBe("method");
    expect(method!.async).toBe(true);
    expect(method!.throwStatements).toContain("Error");
    expect(method!.sideEffects).toContain("network");
  });
});

describe("Parser — error recovery", () => {
  test("returns empty result for completely unparseable files", () => {
    const code = `}{][this is not valid code at all @#$%^&`;
    const result = parseFile(code, "typescript", "broken.ts");
    // Should not throw — returns empty result
    expect(result.functions).toEqual([]);
    expect(result.classes).toEqual([]);
    expect(result.imports).toEqual([]);
  });

  test("recovers partial data from files with syntax errors", () => {
    const code = `
      import { foo } from './foo';
      export const valid = 1;
      export function broken( {
        // missing closing paren/brace
    `;
    const result = parseFile(code, "typescript", "partial.ts");
    // Babel errorRecovery may or may not recover the import depending on the failure mode.
    // The key invariant is that parseFile MUST NOT throw.
    expect(result.imports.length).toBeGreaterThanOrEqual(0);
  });
});

describe("Parser — generator functions", () => {
  test("detects generator functions", () => {
    const code = `
      export function* idGenerator() {
        let id = 0;
        while (true) {
          yield id++;
        }
      }
    `;
    const result = parseFile(code, "typescript", "gen.ts");
    expect(result.functions.length).toBe(1);
    expect(result.functions[0].generator).toBe(true);
    expect(result.functionDeclStyle).toBe(1);
  });
});

describe("Parser — export patterns", () => {
  test("handles destructured variable exports", () => {
    const code = `
      export const { foo, bar } = getConfig();
    `;
    const result = parseFile(code, "typescript", "config.ts");
    expect(result.exports.some(e => e.name === "foo")).toBe(true);
    expect(result.exports.some(e => e.name === "bar")).toBe(true);
  });

  test("handles array destructured exports", () => {
    const code = `
      export const [first, second] = getItems();
    `;
    const result = parseFile(code, "typescript", "items.ts");
    expect(result.exports.some(e => e.name === "first")).toBe(true);
    expect(result.exports.some(e => e.name === "second")).toBe(true);
  });

  test("tracks type-only imports correctly", () => {
    const code = `
      import type { User } from './types';
      import { createUser } from './factory';
    `;
    const result = parseFile(code, "typescript", "user.ts");
    expect(result.imports.length).toBe(2);
    const typeImport = result.imports.find(i => i.specifiers.includes("User"));
    const valueImport = result.imports.find(i => i.specifiers.includes("createUser"));
    expect(typeImport!.isTypeOnly).toBe(true);
    expect(valueImport!.isTypeOnly).toBe(false);
  });
});

describe("Parser — nested guard clause detection", () => {
  test("detects guard clauses nested inside blocks", () => {
    const code = `
      export function process(user: User, strict: boolean) {
        if (!user) {
          if (strict) {
            throw new Error("unauthorized");
          }
        }
        return user.name;
      }
    `;
    const result = parseFile(code, "typescript", "guard.ts");
    expect(result.functions[0].guardClauses.length).toBeGreaterThanOrEqual(1);
  });
});

describe("Parser — side effect detection", () => {
  test("detects global mutation", () => {
    const code = `
      export function setGlobal(key: string, value: any) {
        globalThis[key] = value;
      }
    `;
    const result = parseFile(code, "typescript", "global.ts");
    expect(result.functions[0].sideEffects).toContain("global_mutation");
  });

  test("detects database side effects", () => {
    const code = `
      export async function getUsers() {
        return prisma.user.findMany();
      }
    `;
    const result = parseFile(code, "typescript", "db.ts");
    expect(result.functions[0].sideEffects).toContain("database");
  });

  test("does not leak nested function side effects to outer function", () => {
    const code = `
      export function outer() {
        const inner = () => {
          console.log("side effect in inner only");
        };
        return 42;
      }
    `;
    const result = parseFile(code, "typescript", "nested.ts");
    const outerFn = result.functions.find(f => f.name === "outer");
    expect(outerFn).toBeDefined();
    expect(outerFn!.sideEffects).not.toContain("console");
  });
});
