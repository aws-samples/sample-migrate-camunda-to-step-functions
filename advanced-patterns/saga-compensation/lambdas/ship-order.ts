import { Handler } from 'aws-lambda';

interface ShipOrderInput {
  orderId: string;
  items: Array<{ sku: string; quantity: number }>;
  shippingAddress: {
    street: string;
    city: string;
    state: string;
    zip: string;
  };
  reservationId: string;
}

interface ShipOrderOutput {
  trackingNumber: string;
  carrier: string;
  estimatedDelivery: string;
}

/**
 * Ship Order — Saga Step 3
 *
 * Camunda equivalent: External task worker on topic "ship-order"
 * This is the step that can fail and trigger compensation of steps 1 and 2.
 *
 * If this fails, the ASL Catch block routes to:
 *   RollbackPayment → RollbackInventory → OrderFailed
 *
 * In Camunda, the error boundary event would trigger the compensation
 * throw event, which automatically calls RefundPayment and ReleaseInventory.
 */
export const handler: Handler<ShipOrderInput, ShipOrderOutput> = async (event) => {
  const { orderId, items, shippingAddress, reservationId } = event;

  if (!orderId || !shippingAddress) {
    throw new Error('Missing required input: orderId and shippingAddress are required');
  }

  // Simulate shipping API call
  // In production: const result = await shippingProvider.createShipment({ ... });

  // Simulate occasional failure (for demonstration)
  // Remove this in production — it's here to show the compensation flow
  if (process.env.SIMULATE_FAILURE === 'true') {
    const error = new Error('Shipping provider unavailable — all carriers at capacity');
    error.name = 'ShippingFailed';
    throw error;
  }

  console.log(`Shipped order ${orderId} with reservation ${reservationId}`);

  return {
    trackingNumber: `TRK-${Date.now()}`,
    carrier: 'UPS',
    estimatedDelivery: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
  };
};
