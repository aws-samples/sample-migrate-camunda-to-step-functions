import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const dynamoMock = mockClient(DynamoDBDocumentClient);

// Import handlers after mock setup
import { handler as reserveHandler } from '../../../advanced-patterns/saga-compensation/lambdas/reserve-inventory';
import { handler as chargeHandler } from '../../../advanced-patterns/saga-compensation/lambdas/charge-payment';
import { handler as shipHandler } from '../../../advanced-patterns/saga-compensation/lambdas/ship-order';
import { handler as refundHandler } from '../../../advanced-patterns/saga-compensation/lambdas/refund-payment';
import { handler as releaseHandler } from '../../../advanced-patterns/saga-compensation/lambdas/release-inventory';

beforeEach(() => {
  dynamoMock.reset();
  process.env.SAGA_TABLE = 'test-saga-table';
});

afterEach(() => {
  delete process.env.SAGA_TABLE;
  delete process.env.SIMULATE_FAILURE;
});

describe('Saga Compensation Pattern', () => {
  describe('reserve-inventory (Step 1)', () => {
    const baseEvent = {
      orderId: 'order-001',
      items: [{ sku: 'SKU-A', quantity: 2 }, { sku: 'SKU-B', quantity: 1 }],
    };

    it('reserves inventory and returns reservation ID', async () => {
      dynamoMock.on(PutCommand).resolves({});

      const result = await reserveHandler(baseEvent, {} as any, {} as any) as any;

      expect(result.reservationId).toMatch(/^res-/);
      expect(result.reservedItems).toHaveLength(2);
      expect(result.reservedItems[0].sku).toBe('SKU-A');
      expect(result.reservedItems[0].warehouseId).toBe('WH-001');
    });

    it('persists reservation to DynamoDB with correct key structure', async () => {
      dynamoMock.on(PutCommand).resolves({});

      await reserveHandler(baseEvent, {} as any, {} as any);

      const calls = dynamoMock.commandCalls(PutCommand);
      expect(calls).toHaveLength(1);
      expect(calls[0].args[0].input.Item!.pk).toBe('ORDER#order-001');
      expect(calls[0].args[0].input.Item!.status).toBe('RESERVED');
    });

    it('throws when orderId is missing', async () => {
      await expect(reserveHandler({ orderId: '', items: [{ sku: 'A', quantity: 1 }] }, {} as any, {} as any))
        .rejects.toThrow('Missing required input');
    });

    it('throws when items array is empty', async () => {
      await expect(reserveHandler({ orderId: 'order-001', items: [] }, {} as any, {} as any))
        .rejects.toThrow('Missing required input');
    });
  });

  describe('charge-payment (Step 2)', () => {
    const baseEvent = { orderId: 'order-001', amount: 99.99, paymentMethod: 'credit_card' };

    it('charges payment and returns payment ID', async () => {
      dynamoMock.on(PutCommand).resolves({});

      const result = await chargeHandler(baseEvent, {} as any, {} as any) as any;

      expect(result.paymentId).toMatch(/^pay-/);
      expect(result.chargedAmount).toBe(99.99);
      expect(result.status).toBe('CHARGED');
    });

    it('throws when amount is zero or negative', async () => {
      await expect(chargeHandler({ orderId: 'order-001', amount: 0, paymentMethod: 'card' }, {} as any, {} as any))
        .rejects.toThrow('Missing required input');

      await expect(chargeHandler({ orderId: 'order-001', amount: -10, paymentMethod: 'card' }, {} as any, {} as any))
        .rejects.toThrow('Missing required input');
    });
  });

  describe('ship-order (Step 3)', () => {
    const baseEvent = {
      orderId: 'order-001',
      items: [{ sku: 'SKU-A', quantity: 2 }],
      shippingAddress: { street: '123 Main', city: 'Seattle', state: 'WA', zip: '98101' },
      reservationId: 'res-abc',
    };

    it('ships order and returns tracking number', async () => {
      const result = await shipHandler(baseEvent, {} as any, {} as any) as any;

      expect(result.trackingNumber).toMatch(/^TRK-/);
      expect(result.carrier).toBe('UPS');
      expect(result.estimatedDelivery).toBeDefined();
    });

    it('throws ShippingFailed when SIMULATE_FAILURE is set', async () => {
      process.env.SIMULATE_FAILURE = 'true';

      await expect(shipHandler(baseEvent, {} as any, {} as any))
        .rejects.toMatchObject({ name: 'ShippingFailed' });
    });

    it('throws when shippingAddress is missing', async () => {
      const event = { ...baseEvent, shippingAddress: undefined as any };
      await expect(shipHandler(event, {} as any, {} as any))
        .rejects.toThrow('Missing required input');
    });
  });

  describe('refund-payment (Compensation)', () => {
    const baseEvent = {
      orderId: 'order-001',
      paymentId: 'pay-abc',
      amount: 99.99,
      reason: 'Shipping failed',
    };

    it('refunds payment and returns refund ID', async () => {
      dynamoMock.on(UpdateCommand).resolves({});

      const result = await refundHandler(baseEvent, {} as any, {} as any) as any;

      expect(result.refundId).toMatch(/^ref-/);
      expect(result.refundedAmount).toBe(99.99);
      expect(result.status).toBe('REFUNDED');
    });

    it('updates DynamoDB with REFUNDED status', async () => {
      dynamoMock.on(UpdateCommand).resolves({});

      await refundHandler(baseEvent, {} as any, {} as any);

      const calls = dynamoMock.commandCalls(UpdateCommand);
      expect(calls).toHaveLength(1);
      expect(calls[0].args[0].input.Key).toEqual({
        pk: 'ORDER#order-001',
        sk: 'PAYMENT#pay-abc',
      });
    });

    it('throws when paymentId is missing', async () => {
      await expect(refundHandler({ ...baseEvent, paymentId: '' }, {} as any, {} as any))
        .rejects.toThrow('Missing required input');
    });
  });

  describe('release-inventory (Compensation)', () => {
    const baseEvent = {
      orderId: 'order-001',
      reservationId: 'res-abc',
      reason: 'Order failed',
    };

    it('releases reservation and returns RELEASED status', async () => {
      dynamoMock.on(UpdateCommand).resolves({});

      const result = await releaseHandler(baseEvent, {} as any, {} as any) as any;

      expect(result.releasedReservationId).toBe('res-abc');
      expect(result.status).toBe('RELEASED');
    });

    it('is idempotent — succeeds when already released', async () => {
      const error = new Error('Condition not met');
      error.name = 'ConditionalCheckFailedException';
      dynamoMock.on(UpdateCommand).rejects(error);

      const result = await releaseHandler(baseEvent, {} as any, {} as any) as any;

      // Should NOT throw — idempotent behavior
      expect(result.status).toBe('RELEASED');
    });

    it('throws on non-conditional DynamoDB errors', async () => {
      dynamoMock.on(UpdateCommand).rejects(new Error('InternalServerError'));

      await expect(releaseHandler(baseEvent, {} as any, {} as any))
        .rejects.toThrow('InternalServerError');
    });

    it('throws when reservationId is missing', async () => {
      await expect(releaseHandler({ ...baseEvent, reservationId: '' }, {} as any, {} as any))
        .rejects.toThrow('Missing required input');
    });
  });

  describe('End-to-end saga flow', () => {
    it('completes happy path: reserve → charge → ship', async () => {
      dynamoMock.on(PutCommand).resolves({});

      const reservation = await reserveHandler(
        { orderId: 'e2e-001', items: [{ sku: 'A', quantity: 1 }] },
        {} as any, {} as any,
      ) as any;

      const payment = await chargeHandler(
        { orderId: 'e2e-001', amount: 50, paymentMethod: 'card' },
        {} as any, {} as any,
      ) as any;

      const shipment = await shipHandler(
        {
          orderId: 'e2e-001',
          items: [{ sku: 'A', quantity: 1 }],
          shippingAddress: { street: '1', city: 'C', state: 'S', zip: '0' },
          reservationId: reservation.reservationId,
        },
        {} as any, {} as any,
      ) as any;

      expect(reservation.reservationId).toBeDefined();
      expect(payment.status).toBe('CHARGED');
      expect(shipment.trackingNumber).toBeDefined();
    });

    it('compensates on failure: ship fails → refund → release', async () => {
      dynamoMock.on(PutCommand).resolves({});
      dynamoMock.on(UpdateCommand).resolves({});
      process.env.SIMULATE_FAILURE = 'true';

      // Steps 1 & 2 succeed
      const reservation = await reserveHandler(
        { orderId: 'e2e-002', items: [{ sku: 'A', quantity: 1 }] },
        {} as any, {} as any,
      ) as any;

      const payment = await chargeHandler(
        { orderId: 'e2e-002', amount: 100, paymentMethod: 'card' },
        {} as any, {} as any,
      ) as any;

      // Step 3 fails
      await expect(shipHandler(
        {
          orderId: 'e2e-002',
          items: [{ sku: 'A', quantity: 1 }],
          shippingAddress: { street: '1', city: 'C', state: 'S', zip: '0' },
          reservationId: reservation.reservationId,
        },
        {} as any, {} as any,
      )).rejects.toMatchObject({ name: 'ShippingFailed' });

      // Compensation: refund then release
      const refund = await refundHandler(
        { orderId: 'e2e-002', paymentId: payment.paymentId, amount: 100, reason: 'Ship failed' },
        {} as any, {} as any,
      ) as any;

      const release = await releaseHandler(
        { orderId: 'e2e-002', reservationId: reservation.reservationId, reason: 'Ship failed' },
        {} as any, {} as any,
      ) as any;

      expect(refund.status).toBe('REFUNDED');
      expect(release.status).toBe('RELEASED');
    });
  });
});
