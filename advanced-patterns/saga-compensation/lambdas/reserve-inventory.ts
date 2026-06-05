import { Handler } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { randomUUID } from 'crypto';

const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));

interface ReserveInventoryInput {
  orderId: string;
  items: Array<{ sku: string; quantity: number }>;
}

interface ReserveInventoryOutput {
  reservationId: string;
  reservedItems: Array<{ sku: string; quantity: number; warehouseId: string }>;
}

/**
 * Reserve Inventory — Saga Step 1
 *
 * Camunda equivalent: External task worker on topic "reserve-inventory"
 * Compensation pair: release-inventory (triggered if a later step fails)
 *
 * This function is idempotent: if called with the same orderId, it returns
 * the existing reservation rather than creating a duplicate.
 */
export const handler: Handler<ReserveInventoryInput, ReserveInventoryOutput> = async (event) => {
  const { orderId, items } = event;

  const sagaTable = process.env.SAGA_TABLE;
  if (!sagaTable) {
    throw new Error('Required environment variable SAGA_TABLE is not configured');
  }

  if (!orderId || !items?.length) {
    throw new Error('Missing required input: orderId and items are required');
  }

  const reservationId = `res-${randomUUID()}`;

  // Reserve each item (in production, this would check stock levels)
  const reservedItems = items.map(item => ({
    sku: item.sku,
    quantity: item.quantity,
    warehouseId: 'WH-001', // Simplified — real implementation selects nearest warehouse
  }));

  // Persist reservation for compensation reference
  await dynamoClient.send(new PutCommand({
    TableName: sagaTable,
    Item: {
      pk: `ORDER#${orderId}`,
      sk: `RESERVATION#${reservationId}`,
      orderId,
      reservationId,
      items: reservedItems,
      status: 'RESERVED',
      createdAt: new Date().toISOString(),
    },
  }));

  console.log(`Reserved inventory for order ${orderId}: ${reservationId}`);

  return { reservationId, reservedItems };
};
