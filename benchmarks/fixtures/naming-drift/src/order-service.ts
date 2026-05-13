export function listOrders(): string[] {
  const orderStatus = "open";
  return [orderStatus];
}

export function createOrder(id: string): string {
  const orderName = `order-${id}`;
  return orderName;
}
