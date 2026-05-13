import fs from "node:fs";
import { sum } from "../lib/math.js";
import * as math from "../lib/math.js";
import { UserService } from "../services/user-service.js";
import { PaymentService } from "../services/index.js";

export function route(users: UserService): string {
  const total = sum(1, 2) + math.multiply(2, 3);
  const payments = new PaymentService();
  fs.readFileSync("package.json");
  return users.find(total) + payments.charge(total);
}
