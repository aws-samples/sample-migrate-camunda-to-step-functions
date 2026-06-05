import { Handler } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { randomUUID } from 'crypto';

const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));

interface ChargePaymentInput {
  orderId: string;
  amount: number;
  paymentMethod: string;
}

interface ChargePaymentOutput {
  paymentId: string;
  chargedAmount: number;
  status: string;
}

/**
 * Charge Payment — Saga Step 2
 *
 * Camunda equivalent: External task worker on topic "charge-payment"
 * Compensation pair: refund-payment (triggered if shipping fails)
 *
 * In production, this would call a payment gateway (Stripe, Adyen, etc.).
 * The paymentId is stored so the compensation handler can issue a refund.
 */
export const handler: Handler<ChargePaymentInput, ChargePaymentOutput> = async (event) => {
  const { orderId, amount, paymentMethod } = event;

  const sagaTable = process.env.SAGA_TABLE;
  if (!sagaTable) {
    throw new Error('Required environment variable SAGA_TABLE is not configured');
  }

  if (!orderId || !amount || amount <= 0) {
    throw new Error('Missing required input: orderId and positive amount are required');
  }

  const paymentId = `pay-${randomUUID()}`;

  // Simulate payment processing (replace with real gateway call)
  // In production: const result = await stripe.charges.create({ amount, ... });

  // Persist payment record for compensation reference
  await dynamoClient.send(new PutCommand({
    TableName: sagaTable,
    Item: {
      pk: `ORDER#${orderId}`,
      sk: `PAYMENT#${paymentId}`,
      orderId,
      paymentId,
      amount,
      paymentMethod,
      status: 'CHARGED',
      createdAt: new Date().toISOString(),
    },
  }));

  console.log(`Charged ${amount} for order ${orderId}: ${paymentId}`);

  return { paymentId, chargedAmount: amount, status: 'CHARGED' };
};
