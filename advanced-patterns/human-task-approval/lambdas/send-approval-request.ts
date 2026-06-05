import { Handler } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';

const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));

interface ApprovalRequestInput {
  taskToken: string;
  expenseId: string;
  submitter: string;
  amount: number;
  description: string;
  approver: string;
}

/**
 * Send Approval Request — Replaces Camunda User Task creation
 *
 * In Camunda, creating a User Task automatically:
 *   1. Adds it to the assignee's Tasklist
 *   2. Sends notifications (if configured)
 *   3. Makes it available via REST API
 *   4. Renders the embedded form
 *
 * In Step Functions, YOU must build all of this:
 *   1. Store the task token in DynamoDB (so the callback API can find it)
 *   2. Send a notification (email/Slack) with an approval link
 *   3. Build an API endpoint that calls SendTaskSuccess/SendTaskFailure
 *   4. Build a UI for the approver to see pending tasks
 *
 * This Lambda handles steps 1 and 2. The approval UI and callback API
 * are separate components you must build (see callback-api.ts).
 *
 * IMPORTANT: This function returns IMMEDIATELY. The Step Functions execution
 * stays paused until someone calls SendTaskSuccess with the taskToken.
 */
export const handler: Handler<ApprovalRequestInput, void> = async (event) => {
  const { taskToken, expenseId, submitter, amount, description, approver } = event;

  const approvalsTable = process.env.APPROVALS_TABLE;
  if (!approvalsTable) {
    throw new Error('Required environment variable APPROVALS_TABLE is not configured');
  }

  if (!taskToken || !expenseId || !approver) {
    throw new Error('Missing required input: taskToken, expenseId, and approver are required');
  }

  // Store the pending approval with its task token
  // The callback API will look this up when the approver responds
  await dynamoClient.send(new PutCommand({
    TableName: approvalsTable,
    Item: {
      expenseId,
      taskToken,
      submitter,
      amount,
      description,
      approver,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      // TTL: auto-delete after 7 days if not acted on
      ttl: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60,
    },
  }));

  // Send notification to approver
  // In production, replace with your notification channel (Slack, Teams, email)
  const approvalUrl = `${process.env.APPROVAL_UI_URL}/approve/${expenseId}`;
  const rejectUrl = `${process.env.APPROVAL_UI_URL}/reject/${expenseId}`;

  console.log(`Approval request created for expense ${expenseId}`);
  console.log(`  Approver: ${approver}`);
  console.log(`  Amount: $${amount}`);
  console.log(`  Approve: ${approvalUrl}`);
  console.log(`  Reject: ${rejectUrl}`);

  // NOTE: This function does NOT return a value to Step Functions.
  // The execution stays paused. It only resumes when the callback API
  // calls SFN.sendTaskSuccess({ taskToken, output }) or sendTaskFailure().
};
