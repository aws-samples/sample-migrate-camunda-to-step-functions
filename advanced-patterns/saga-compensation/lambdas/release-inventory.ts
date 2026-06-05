import { Handler } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));

interface ReleaseInventoryInput {
  orderId: string;
  reservationId: string;
  reason: string;
}

interface ReleaseInventoryOutput {
  releasedReservationId: string;
  status: string;
}

/**
 * Release Inventory — Compensation Handler
 *
 * Camunda equivalent: Compensation task linked to "Reserve Inventory" via
 * compensation boundary event. Triggered automatically by the engine.
 *
 * In Step Functions, this is the final compensation state before OrderFailed.
 * It releases the inventory reservation so items become available again.
 *
 * IMPORTANT: Must be idempotent — if called twice with the same reservationId,
 * the second call should succeed without side effects.
 */
export const handler: Handler<ReleaseInventoryInput, ReleaseInventoryOutput> = async (event) => {
  const { orderId, reservationId, reason } = event;

  const sagaTable = process.env.SAGA_TABLE;
  if (!sagaTable) {
    throw new Error('Required environment variable SAGA_TABLE is not configured');
  }

  if (!orderId || !reservationId) {
    throw new Error('Missing required input: orderId and reservationId are required');
  }

  // Release the reservation (idempotent — safe to call multiple times)
  await dynamoClient.send(new UpdateCommand({
    TableName: sagaTable,
    Key: {
      pk: `ORDER#${orderId}`,
      sk: `RESERVATION#${reservationId}`,
    },
    UpdateExpression: 'SET #status = :status, releaseReason = :reason, releasedAt = :releasedAt',
    ConditionExpression: '#status <> :alreadyReleased',
    ExpressionAttributeNames: { '#status': 'status' },
    ExpressionAttributeValues: {
      ':status': 'RELEASED',
      ':reason': reason,
      ':releasedAt': new Date().toISOString(),
      ':alreadyReleased': 'RELEASED',
    },
  })).catch(err => {
    // ConditionalCheckFailedException means already released — that's fine
    if (err.name === 'ConditionalCheckFailedException') {
      console.log(`Reservation ${reservationId} already released — idempotent no-op`);
    } else {
      throw err;
    }
  });

  console.log(`Released inventory for order ${orderId} (reservation ${reservationId}): ${reason}`);

  return { releasedReservationId: reservationId, status: 'RELEASED' };
};
