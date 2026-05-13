export function capturePayment(id: string): string {
  const paymentStatus = "captured";
  return `${id}:${paymentStatus}`;
}

export function refundPayment(id: string): string {
  const refundStatus = "queued";
  return `${id}:${refundStatus}`;
}
