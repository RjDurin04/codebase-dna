import fs from "node:fs";

export function ensureUser(id: string | null): string {
  if (!id) {
    throw new Error("missing id");
  }

  return id;
}

export async function fetchUser(id: string): Promise<Response> {
  return fetch(`/users/${id}`);
}

export function writeAudit(path: string): void {
  fs.writeFileSync(path, "audit");
}
