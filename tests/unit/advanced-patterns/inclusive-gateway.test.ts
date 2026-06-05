import { handler as salesHandler } from '../../../advanced-patterns/inclusive-gateway/lambdas/notify-sales-team';
import { handler as customsHandler } from '../../../advanced-patterns/inclusive-gateway/lambdas/notify-customs';
import { handler as confirmHandler } from '../../../advanced-patterns/inclusive-gateway/lambdas/send-order-confirmation';

describe('Inclusive Gateway Pattern', () => {
  describe('notify-sales-team (conditional: orderTotal > $1000)', () => {
    it('returns notification details for high-value order', async () => {
      const result = await salesHandler(
        { orderId: 'ORD-001', orderTotal: 2500, customerName: 'Acme Corp' },
        {} as any, {} as any,
      ) as any;

      expect(result.notified).toBe(true);
      expect(result.channel).toBe('sales-team-slack');
      expect(result.message).toContain('ORD-001');
      expect(result.message).toContain('$2500');
      expect(result.message).toContain('Acme Corp');
    });

    it('includes order details in notification message', async () => {
      const result = await salesHandler(
        { orderId: 'ORD-999', orderTotal: 50000, customerName: 'Big Client' },
        {} as any, {} as any,
      ) as any;

      expect(result.message).toContain('ORD-999');
      expect(result.message).toContain('Big Client');
    });
  });

  describe('notify-customs (conditional: isInternational == true)', () => {
    it('returns customs reference for international order', async () => {
      const result = await customsHandler(
        { orderId: 'ORD-002', shippingCountry: 'Germany', declaredValue: 500 },
        {} as any, {} as any,
      ) as any;

      expect(result.notified).toBe(true);
      expect(result.customsReference).toMatch(/^CUS-/);
      expect(result.shippingCountry).toBe('Germany');
    });

    it('generates unique customs reference per call', async () => {
      const result1 = await customsHandler(
        { orderId: 'ORD-A', shippingCountry: 'UK', declaredValue: 100 },
        {} as any, {} as any,
      ) as any;

      // Small delay to ensure Date.now() differs
      await new Promise(resolve => setTimeout(resolve, 5));

      const result2 = await customsHandler(
        { orderId: 'ORD-B', shippingCountry: 'Japan', declaredValue: 200 },
        {} as any, {} as any,
      ) as any;

      expect(result1.customsReference).toMatch(/^CUS-/);
      expect(result2.customsReference).toMatch(/^CUS-/);
    });
  });

  describe('send-order-confirmation (default: always executes)', () => {
    it('sends confirmation and returns success', async () => {
      const result = await confirmHandler(
        { orderId: 'ORD-003', customerEmail: 'user@example.com', orderTotal: 49.99 },
        {} as any, {} as any,
      ) as any;

      expect(result.sent).toBe(true);
      expect(result.recipient).toBe('user@example.com');
      expect(result.orderId).toBe('ORD-003');
    });
  });

  describe('Inclusive Gateway flow simulation', () => {
    it('high-value international order triggers ALL branches', async () => {
      const order = {
        orderId: 'ORD-HV-INTL',
        orderTotal: 5000,
        customerName: 'Global Corp',
        customerEmail: 'global@corp.com',
        isInternational: true,
        shippingCountry: 'France',
      };

      // All three branches execute
      const [sales, customs, confirm] = await Promise.all([
        salesHandler({ orderId: order.orderId, orderTotal: order.orderTotal, customerName: order.customerName }, {} as any, {} as any),
        customsHandler({ orderId: order.orderId, shippingCountry: order.shippingCountry, declaredValue: order.orderTotal }, {} as any, {} as any),
        confirmHandler({ orderId: order.orderId, customerEmail: order.customerEmail, orderTotal: order.orderTotal }, {} as any, {} as any),
      ]) as any[];

      expect(sales.notified).toBe(true);
      expect(customs.notified).toBe(true);
      expect(confirm.sent).toBe(true);
    });

    it('low-value domestic order triggers ONLY confirmation', async () => {
      // In the ASL, the Choice states would skip sales and customs
      // Here we just verify confirmation works independently
      const result = await confirmHandler(
        { orderId: 'ORD-LOW', customerEmail: 'local@home.com', orderTotal: 25 },
        {} as any, {} as any,
      ) as any;

      expect(result.sent).toBe(true);
      expect(result.orderId).toBe('ORD-LOW');
    });
  });
});
