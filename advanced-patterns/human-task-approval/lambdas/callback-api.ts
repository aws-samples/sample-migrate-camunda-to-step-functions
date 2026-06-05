import { APIGatewayProxyHandler, APIGatewayProxyResult } from 'aws-lambda';
import { SFNClient, SendTaskSuccessCommand, SendTaskFailureCommand } from '@aws-sdk/client-sfn';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const sfnClient = new SFNClient({});
const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));

/** Allowed origins for CORS — configure via environment variable */
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || 'https://approvals.example.com';

interface ApprovalPayload {
  expenseId: string;
  decision: 'approved' | 'rejected';
  comments?: string;
  approvedBy: string;
}

/**
 * Callback API — Resumes the paused Step Functions execution
 *
 * This is the piece that Camunda gives you for free (Tasklist + REST API).
 * In Step Functions, you must build it yourself.
 *
 * Security:
 *   - Authentication is enforced by API Gateway authorizer (Cognito or IAM)
 *     configured in the CDK stack. This Lambda validates the caller identity
 *     from the request context.
 *   - CORS and security headers are applied to all responses.
 *
 * Flow:
 *   1. Approver clicks "Approve" or "Reject" in your custom UI
 *   2. UI calls this API Gateway endpoint (with auth token)
 *   3. API Gateway authorizer validates the token
 *   4. This Lambda verifies the caller is the assigned approver
 *   5. Looks up the taskToken from DynamoDB
 *   6. Calls SFN.SendTaskSuccess with the token
 *   7. Step Functions execution resumes from where it was paused
 *
 * This replaces Camunda's:
 *   POST /engine-rest/task/{taskId}/complete
 *   { "variables": { "decision": { "value": "approved" } } }
 */
export const handler: APIGatewayProxyHandler = async (event): Promise<APIGatewayProxyResult> => {
  try {
    // Validate required configuration
    const approvalsTable = process.env.APPROVALS_TABLE;
    if (!approvalsTable) {
      console.error('APPROVALS_TABLE environment variable is not configured');
      return secureResponse(403, { error: 'Service misconfigured' });
    }

    // Extract authenticated caller identity from API Gateway authorizer context
    const callerIdentity = extractCallerIdentity(event);
    if (!callerIdentity) {
      return secureResponse(401, { error: 'Authentication required' });
    }

    if (!event.body) {
      return secureResponse(400, { error: 'Request body is required' });
    }

    let payload: ApprovalPayload;
    try {
      payload = JSON.parse(event.body);
    } catch {
      return secureResponse(400, { error: 'Invalid JSON in request body' });
    }

    const { expenseId, decision, comments, approvedBy } = payload;

    if (!expenseId || !decision || !approvedBy) {
      return secureResponse(400, { error: 'expenseId, decision, and approvedBy are required' });
    }

    if (decision !== 'approved' && decision !== 'rejected') {
      return secureResponse(400, { error: 'decision must be "approved" or "rejected"' });
    }

    // Validate that approvedBy matches the authenticated caller
    if (approvedBy !== callerIdentity) {
      return secureResponse(403, { error: 'approvedBy must match authenticated caller' });
    }

    // Look up the task token from DynamoDB
    const getResult = await dynamoClient.send(new GetCommand({
      TableName: approvalsTable,
      Key: { expenseId },
    }));

    if (!getResult.Item) {
      return secureResponse(404, { error: 'No pending approval found' });
    }

    if (getResult.Item.status !== 'PENDING') {
      return secureResponse(409, { error: 'Approval already processed' });
    }

    // Verify the authenticated caller is the assigned approver
    if (getResult.Item.approver !== callerIdentity) {
      return secureResponse(403, { error: 'Not authorized to approve this expense' });
    }

    const taskToken = getResult.Item.taskToken;

    // Resume the Step Functions execution
    await sfnClient.send(new SendTaskSuccessCommand({
      taskToken,
      output: JSON.stringify({ decision, comments, approvedBy }),
    }));

    // Update the approval record
    await dynamoClient.send(new UpdateCommand({
      TableName: approvalsTable,
      Key: { expenseId },
      UpdateExpression: 'SET #status = :status, decision = :decision, comments = :comments, decidedBy = :decidedBy, decidedAt = :decidedAt',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: {
        ':status': decision.toUpperCase(),
        ':decision': decision,
        ':comments': comments || '',
        ':decidedBy': approvedBy,
        ':decidedAt': new Date().toISOString(),
      },
    }));

    return secureResponse(200, {
      message: 'Approval processed successfully',
      decision,
    });
  } catch (error) {
    console.error('Error processing approval callback:', error);

    if (error instanceof Error && error.name === 'TaskTimedOut') {
      return secureResponse(410, { error: 'Approval task has already timed out' });
    }

    return secureResponse(500, { error: 'Internal server error' });
  }
};

/**
 * Extract the authenticated caller identity from the API Gateway request context.
 * Supports both Cognito User Pool authorizer and IAM authorizer.
 */
function extractCallerIdentity(event: Parameters<APIGatewayProxyHandler>[0]): string | null {
  // Cognito User Pool authorizer
  const claims = event.requestContext?.authorizer?.claims;
  if (claims?.email) {
    return claims.email as string;
  }
  if (claims?.sub) {
    return claims.sub as string;
  }

  // IAM authorizer — caller ARN
  const userArn = event.requestContext?.identity?.userArn;
  if (userArn) {
    // Extract username from ARN like arn:aws:iam::123456:user/username
    const arnParts = userArn.split('/');
    return arnParts[arnParts.length - 1] || null;
  }

  return null;
}

/** Build a response with security headers */
function secureResponse(statusCode: number, body: Record<string, unknown>): APIGatewayProxyResult {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      'Cache-Control': 'no-store',
    },
    body: JSON.stringify(body),
  };
}
