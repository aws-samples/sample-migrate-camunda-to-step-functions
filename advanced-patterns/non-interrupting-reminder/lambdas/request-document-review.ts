import { Handler } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';

const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));

interface ReviewRequestInput {
  taskToken: string;
  documentId: string;
  reviewer: string;
}

/**
 * Request Document Review — Stores the task token and notifies the reviewer
 *
 * This is the "main task" in the Parallel state's Branch 1.
 * It uses .waitForTaskToken, so the execution pauses here until
 * the reviewer calls the callback API with their decision.
 *
 * Meanwhile, Branch 2 (the reminder loop) runs independently,
 * sending periodic reminders.
 *
 * When the reviewer responds (via callback API → SendTaskSuccess),
 * Branch 1 completes, which causes the entire Parallel state to complete,
 * effectively "canceling" the reminder branch.
 *
 * This mimics Camunda's behavior where completing the User Task
 * automatically stops the non-interrupting timer.
 */
export const handler: Handler<ReviewRequestInput, void> = async (event) => {
  const { taskToken, documentId, reviewer } = event;

  if (!taskToken || !documentId || !reviewer) {
    throw new Error('Missing required input: taskToken, documentId, and reviewer are required');
  }

  const reviewsTable = process.env.REVIEWS_TABLE;
  if (!reviewsTable) {
    throw new Error('Required environment variable REVIEWS_TABLE is not configured');
  }

  // Store the pending review with its task token
  await dynamoClient.send(new PutCommand({
    TableName: reviewsTable,
    Item: {
      documentId,
      taskToken,
      reviewer,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      ttl: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60,
    },
  }));

  console.log(`Review requested for document ${documentId} from ${reviewer}`);
  console.log(`Task token stored — execution paused until callback received`);

  // This function returns immediately.
  // The Step Functions execution stays paused at this state.
  // It resumes when someone calls SendTaskSuccess with the taskToken.
};
