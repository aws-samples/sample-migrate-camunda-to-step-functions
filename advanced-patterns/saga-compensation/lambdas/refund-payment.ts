import { Handler } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));

interface RefundPaymentInput {
  orderId: string;
  paymentId: string;
  amount: number;
  reason: string;
}

interface RefundPaymentOutput {
  refundId: string;
  refundedAmount: number;
  status: string;
}

/**
 * Refund Payment — Compensation Handler
 *
 * Camunda equivalent: Compensation task linked to "Charge Payment" via
 * compensation boundary event. In Camunda, this is triggered automatically
 * by the engine when a compensation throw event fires.
 *
 * In Step Functions, this is an explicit state in the Catch path.
 * The ASL routes here when ShipOrder fails:
 *   ShipOrder (Catch) → RollbackPayment → RollbackInventory → OrderFailed
 *
 * IMPORTANT: Compensation handlers must be idempotent and have aggressive
 * retry configuration. A failed compensation leaves the system in an
 * inconsistent state (money charged but order not fulfilled).
 */
export const handler: Handler<RefundPaymentInput, RefundPaymentOutput> = async (event) => {
  const { orderId, paymentId, amount, reason } = event;

  const sagaTable = process.env.SAGA_TABLE;
  if (!sagaTable) {
    throw new Error('Required environment variable SAGA_TABLE is not configured');
  }

  if (!orderId || !paymentId) {
    throw new Error('Missing required input: orderId and paymentId are required');
  }

  // Simulate refund (replace with real gateway call)
  // In production: const result = await stripe.refunds.create({ charge: paymentId, ... });

  const refundId = `ref-${Date.now()}`;

  // Update payment record to reflect refund
  await dynamoClient.send(new UpdateCommand({
    TableName: sagaTable,
    Key: {
      pk: `ORDER#${orderId}`,
      sk: `PAYMENT#${paymentId}`,
    },
    UpdateExpression: 'SET #status = :status, refundId = :refundId, refundReason = :reason, refundedAt = :refundedAt',
    ExpressionAttributeNames: { '#status': 'status' },
    ExpressionAttributeValues: {
      ':status': 'REFUNDED',
      ':refundId': refundId,
      ':reason': reason,
      ':refundedAt': new Date().toISOString(),
    },
  }));

  console.log(`Refunded ${amount} for order ${orderId} (payment ${paymentId}): ${reason}`);

  return { refundId, refundedAmount: amount, status: 'REFUNDED' };
};
