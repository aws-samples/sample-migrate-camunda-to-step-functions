/**
 * Workflow state management utilities.
 * Single Responsibility: manages DynamoDB workflow state updates.
 * Eliminates duplicated DynamoDB update logic across all Lambda functions.
 *
 * Open/Closed Principle: new status transitions can be added without
 * modifying existing update logic.
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { WorkflowStatus } from './types';

/** Singleton DynamoDB Document Client — reused across Lambda invocations */
const dynamoClient = DynamoDBDocumentClient.from(
  new DynamoDBClient({}),
  {
    marshallOptions: { removeUndefinedValues: true },
  }
);

/**
 * Update workflow status in DynamoDB.
 * Consolidates the repeated update pattern from all Lambda functions.
 */
export async function updateWorkflowStatus(
  workflowId: string,
  status: WorkflowStatus | string,
  additionalAttributes?: Record<string, unknown>,
): Promise<void> {
  const tableName = getWorkflowTableName();

  let updateExpression = 'SET #status = :status, updatedAt = :updatedAt';
  const expressionAttributeNames: Record<string, string> = { '#status': 'status' };
  const expressionAttributeValues: Record<string, unknown> = {
    ':status': status,
    ':updatedAt': new Date().toISOString(),
  };

  if (additionalAttributes) {
    for (const [key, value] of Object.entries(additionalAttributes)) {
      if (value !== undefined) {
        updateExpression += `, ${key} = :${key}`;
        expressionAttributeValues[`:${key}`] = value;
      }
    }
  }

  await dynamoClient.send(new UpdateCommand({
    TableName: tableName,
    Key: { workflowId },
    UpdateExpression: updateExpression,
    ExpressionAttributeNames: expressionAttributeNames,
    ExpressionAttributeValues: expressionAttributeValues,
  }));
}

/**
 * Record a workflow failure with error details.
 */
export async function recordWorkflowFailure(
  workflowId: string,
  error: unknown,
): Promise<void> {
  const errorMessage = error instanceof Error ? error.message : 'Unknown error';
  await updateWorkflowStatus(workflowId, WorkflowStatus.FAILED, {
    errorMessage,
  });
}

/**
 * Create initial workflow record.
 */
export async function createWorkflowRecord(
  workflowId: string,
  attributes: Record<string, unknown>,
): Promise<void> {
  const tableName = getWorkflowTableName();

  await dynamoClient.send(new PutCommand({
    TableName: tableName,
    Item: {
      workflowId,
      status: WorkflowStatus.STARTED,
      createdAt: new Date().toISOString(),
      ...attributes,
    },
    ConditionExpression: 'attribute_not_exists(workflowId)',
  }));
}

/** Get the DynamoDB table name from environment with validation */
function getWorkflowTableName(): string {
  const tableName = process.env.WORKFLOW_TABLE;
  if (!tableName) {
    throw new Error('WORKFLOW_TABLE environment variable is not configured');
  }
  return tableName;
}

/** Export the client for testing purposes (dependency injection) */
export { dynamoClient };
