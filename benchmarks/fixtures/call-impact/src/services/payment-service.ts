export default class PaymentService {
  charge(total: number): string {
    return `paid:${total}`;
  }
}
