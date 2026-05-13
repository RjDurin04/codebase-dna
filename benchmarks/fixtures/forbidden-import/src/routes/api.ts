import { queryUser } from "../db/client.js";

export function route(id: string): string {
  return queryUser(id);
}
