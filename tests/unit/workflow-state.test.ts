import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, UpdateCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import {
  updateWorkflowStatus,
  recordWorkflowFailure,
  createWorkflowRecord,
} from '../../stepfunctions-lambdas/shared/workflow-state';
import { WorkflowStatus } from '../../stepfunctions-lambdas/shared/types';

const dynamoMock = mockClient(DynamoDBDocumentClient);

beforeEach(() => {
  dynamoMock.reset();
  process.env.WORKFLOW_TABLE = 'test-workflow-table';
});

afterEach(() => {
  delete process.env.WORKFLOW_TABLE;
});

describe('updateWorkflowStatus', () => {
  it('updates status and timestamp', async () => {
    dynamoMock.on(UpdateCommand).resolves({});

    await updateWorkflowStatus('wf-123', WorkflowStatus.COMPLETED);

    const calls = dynamoMock.commandCalls(UpdateCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0].args[0].input.Key).toEqual({ workflowId: 'wf-123' });
    expect(calls[0].args[0].input.ExpressionAttributeValues![':status']).toBe('COMPLETED');
  });

  it('includes additional attributes in update expression', async () => {
    dynamoMock.on(UpdateCommand).resolves({});

    await updateWorkflowStatus('wf-123', WorkflowStatus.COMPLETED, {
      mediaConvertJobId: 'job-456',
      outputUri: 's3://bucket/output/',
    });

    const calls = dynamoMock.commandCalls(UpdateCommand);
    const expression = calls[0].args[0].input.UpdateExpression!;
    expect(expression).toContain('mediaConvertJobId');
    expect(expression).toContain('outputUri');
  });

  it('skips undefined additional attributes', async () => {
    dynamoMock.on(UpdateCommand).resolves({});

    await updateWorkflowStatus('wf-123', WorkflowStatus.COMPLETED, {
      definedField: 'value',
      undefinedField: undefined,
    });

    const calls = dynamoMock.commandCalls(UpdateCommand);
    const expression = calls[0].args[0].input.UpdateExpression!;
    expect(expression).toContain('definedField');
    expect(expression).not.toContain('undefinedField');
  });

  it('throws when WORKFLOW_TABLE is not set', async () => {
    delete process.env.WORKFLOW_TABLE;

    await expect(updateWorkflowStatus('wf-123', WorkflowStatus.COMPLETED))
      .rejects.toThrow('WORKFLOW_TABLE environment variable is not configured');
  });
});

describe('recordWorkflowFailure', () => {
  it('records Error instance message', async () => {
    dynamoMock.on(UpdateCommand).resolves({});

    await recordWorkflowFailure('wf-123', new Error('Something broke'));

    const calls = dynamoMock.commandCalls(UpdateCommand);
    expect(calls[0].args[0].input.ExpressionAttributeValues![':status']).toBe('FAILED');
    expect(calls[0].args[0].input.ExpressionAttributeValues![':errorMessage']).toBe('Something broke');
  });

  it('records non-Error as "Unknown error"', async () => {
    dynamoMock.on(UpdateCommand).resolves({});

    await recordWorkflowFailure('wf-123', 'string error');

    const calls = dynamoMock.commandCalls(UpdateCommand);
    expect(calls[0].args[0].input.ExpressionAttributeValues![':errorMessage']).toBe('Unknown error');
  });
});

describe('createWorkflowRecord', () => {
  it('creates a new record with STARTED status', async () => {
    dynamoMock.on(PutCommand).resolves({});

    await createWorkflowRecord('wf-new', { inputBucket: 'bucket', inputKey: 'key' });

    const calls = dynamoMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0].args[0].input.Item!.workflowId).toBe('wf-new');
    expect(calls[0].args[0].input.Item!.status).toBe('STARTED');
    expect(calls[0].args[0].input.Item!.inputBucket).toBe('bucket');
  });

  it('uses condition expression to prevent duplicates', async () => {
    dynamoMock.on(PutCommand).resolves({});

    await createWorkflowRecord('wf-new', {});

    const calls = dynamoMock.commandCalls(PutCommand);
    expect(calls[0].args[0].input.ConditionExpression).toBe('attribute_not_exists(workflowId)');
  });
});
