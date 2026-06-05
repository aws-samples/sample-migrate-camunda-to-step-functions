import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, PutCommand, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient, SendTaskSuccessCommand, SendTaskFailureCommand } from '@aws-sdk/client-sfn';

const dynamoMock = mockClient(DynamoDBDocumentClient);
const sfnMock = mockClient(SFNClient);

import { handler as sendApprovalHandler } from '../../../advanced-patterns/human-task-approval/lambdas/send-approval-request';
import { handler as callbackHandler } from '../../../advanced-patterns/human-task-approval/lambdas/callback-api';

beforeEach(() => {
  dynamoMock.reset();
  sfnMock.reset();
  process.env.APPROVALS_TABLE = 'test-approvals-table';
  process.env.APPROVAL_UI_URL = 'https://approvals.example.com';
});

afterEach(() => {
  delete process.env.APPROVALS_TABLE;
  delete process.env.APPROVAL_UI_URL;
});

describe('Human Task Approval Pattern', () => {
  describe('send-approval-request', () => {
    const baseEvent = {
      taskToken: 'token-abc-123',
      expenseId: 'EXP-001',
      submitter: 'jdoe',
      amount: 500,
      description: 'Conference travel',
      approver: 'manager@company.com',
    };

    it('stores pending approval with task token in DynamoDB', async () => {
      dynamoMock.on(PutCommand).resolves({});

      await sendApprovalHandler(baseEvent, {} as any, {} as any);

      const calls = dynamoMock.commandCalls(PutCommand);
      expect(calls).toHaveLength(1);
      expect(calls[0].args[0].input.Item!.expenseId).toBe('EXP-001');
      expect(calls[0].args[0].input.Item!.taskToken).toBe('token-abc-123');
      expect(calls[0].args[0].input.Item!.status).toBe('PENDING');
      expect(calls[0].args[0].input.Item!.approver).toBe('manager@company.com');
    });

    it('includes TTL for auto-cleanup after 7 days', async () => {
      dynamoMock.on(PutCommand).resolves({});

      await sendApprovalHandler(baseEvent, {} as any, {} as any);

      const calls = dynamoMock.commandCalls(PutCommand);
      const ttl = calls[0].args[0].input.Item!.ttl as number;
      const sevenDaysFromNow = Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60;
      expect(ttl).toBeGreaterThan(sevenDaysFromNow - 10);
      expect(ttl).toBeLessThan(sevenDaysFromNow + 10);
    });

    it('throws when taskToken is missing', async () => {
      await expect(sendApprovalHandler({ ...baseEvent, taskToken: '' }, {} as any, {} as any))
        .rejects.toThrow('Missing required input');
    });

    it('throws when approver is missing', async () => {
      await expect(sendApprovalHandler({ ...baseEvent, approver: '' }, {} as any, {} as any))
        .rejects.toThrow('Missing required input');
    });
  });

  describe('callback-api', () => {
    const createApiEvent = (body: object, callerEmail = 'manager') => ({
      body: JSON.stringify(body),
      headers: {},
      httpMethod: 'POST',
      path: '/approve',
      queryStringParameters: null,
      pathParameters: null,
      stageVariables: null,
      requestContext: {
        authorizer: {
          claims: { email: callerEmail, sub: 'user-123' },
        },
        identity: {},
      } as any,
      resource: '',
      multiValueHeaders: {},
      multiValueQueryStringParameters: null,
      isBase64Encoded: false,
    });

    it('approves expense and calls SendTaskSuccess', async () => {
      dynamoMock.on(GetCommand).resolves({
        Item: { expenseId: 'EXP-001', taskToken: 'token-xyz', status: 'PENDING', approver: 'manager' },
      });
      sfnMock.on(SendTaskSuccessCommand).resolves({});
      dynamoMock.on(UpdateCommand).resolves({});

      const result = await callbackHandler(
        createApiEvent({ expenseId: 'EXP-001', decision: 'approved', approvedBy: 'manager', comments: 'Looks good' }, 'manager'),
        {} as any, {} as any,
      ) as any;

      expect(result.statusCode).toBe(200);
      expect(JSON.parse(result.body).decision).toBe('approved');

      const sfnCalls = sfnMock.commandCalls(SendTaskSuccessCommand);
      expect(sfnCalls).toHaveLength(1);
      expect(sfnCalls[0].args[0].input.taskToken).toBe('token-xyz');
    });

    it('rejects expense and calls SendTaskSuccess with rejection data', async () => {
      dynamoMock.on(GetCommand).resolves({
        Item: { expenseId: 'EXP-002', taskToken: 'token-rej', status: 'PENDING', approver: 'manager' },
      });
      sfnMock.on(SendTaskSuccessCommand).resolves({});
      dynamoMock.on(UpdateCommand).resolves({});

      const result = await callbackHandler(
        createApiEvent({ expenseId: 'EXP-002', decision: 'rejected', approvedBy: 'manager', comments: 'Over budget' }, 'manager'),
        {} as any, {} as any,
      ) as any;

      expect(result.statusCode).toBe(200);
      expect(JSON.parse(result.body).decision).toBe('rejected');
    });

    it('returns 401 when no authentication context is present', async () => {
      const unauthEvent = {
        body: JSON.stringify({ expenseId: 'EXP-001', decision: 'approved', approvedBy: 'mgr' }),
        headers: {},
        httpMethod: 'POST',
        path: '/approve',
        queryStringParameters: null,
        pathParameters: null,
        stageVariables: null,
        requestContext: { authorizer: {}, identity: {} } as any,
        resource: '',
        multiValueHeaders: {},
        multiValueQueryStringParameters: null,
        isBase64Encoded: false,
      };

      const result = await callbackHandler(unauthEvent, {} as any, {} as any) as any;
      expect(result.statusCode).toBe(401);
      expect(JSON.parse(result.body).error).toContain('Authentication required');
    });

    it('returns 403 when approvedBy does not match authenticated caller', async () => {
      const result = await callbackHandler(
        createApiEvent({ expenseId: 'EXP-001', decision: 'approved', approvedBy: 'someone-else' }, 'manager'),
        {} as any, {} as any,
      ) as any;

      expect(result.statusCode).toBe(403);
      expect(JSON.parse(result.body).error).toContain('must match authenticated caller');
    });

    it('returns 403 when caller is not the assigned approver', async () => {
      dynamoMock.on(GetCommand).resolves({
        Item: { expenseId: 'EXP-001', taskToken: 'token-xyz', status: 'PENDING', approver: 'other-manager' },
      });

      const result = await callbackHandler(
        createApiEvent({ expenseId: 'EXP-001', decision: 'approved', approvedBy: 'manager' }, 'manager'),
        {} as any, {} as any,
      ) as any;

      expect(result.statusCode).toBe(403);
      expect(JSON.parse(result.body).error).toContain('Not authorized');
    });

    it('returns 400 when body is missing', async () => {
      const event = createApiEvent({});
      const result = await callbackHandler(
        { ...event, body: null } as any,
        {} as any, {} as any,
      ) as any;

      expect(result.statusCode).toBe(400);
    });

    it('returns 400 when required fields are missing', async () => {
      const result = await callbackHandler(
        createApiEvent({ expenseId: 'EXP-001' }, 'manager'),
        {} as any, {} as any,
      ) as any;

      expect(result.statusCode).toBe(400);
      expect(JSON.parse(result.body).error).toContain('required');
    });

    it('returns 400 for invalid decision value', async () => {
      const result = await callbackHandler(
        createApiEvent({ expenseId: 'EXP-001', decision: 'maybe', approvedBy: 'manager' }, 'manager'),
        {} as any, {} as any,
      ) as any;

      expect(result.statusCode).toBe(400);
      expect(JSON.parse(result.body).error).toContain('approved');
    });

    it('returns 404 when expense not found', async () => {
      dynamoMock.on(GetCommand).resolves({ Item: undefined });

      const result = await callbackHandler(
        createApiEvent({ expenseId: 'NONEXISTENT', decision: 'approved', approvedBy: 'manager' }, 'manager'),
        {} as any, {} as any,
      ) as any;

      expect(result.statusCode).toBe(404);
    });

    it('returns 409 when approval already processed', async () => {
      dynamoMock.on(GetCommand).resolves({
        Item: { expenseId: 'EXP-003', taskToken: 'token', status: 'APPROVED', approver: 'manager' },
      });

      const result = await callbackHandler(
        createApiEvent({ expenseId: 'EXP-003', decision: 'approved', approvedBy: 'manager' }, 'manager'),
        {} as any, {} as any,
      ) as any;

      expect(result.statusCode).toBe(409);
    });
  });
});
