import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { handler } from '../../stepfunctions-lambdas/ingest-listener';
import { SQSEvent } from 'aws-lambda';

const dynamoMock = mockClient(DynamoDBDocumentClient);
const eventBridgeMock = mockClient(EventBridgeClient);
const sfnMock = mockClient(SFNClient);

beforeEach(() => {
  dynamoMock.reset();
  eventBridgeMock.reset();
  sfnMock.reset();
  process.env.WORKFLOW_TABLE = 'test-workflow-table';
  process.env.EVENT_BUS_NAME = 'test-event-bus';
  process.env.STATE_MACHINE_ARN = 'arn:aws:states:us-east-1:123456789012:stateMachine:test';
  process.env.OUTPUT_BUCKET = 'test-output-bucket';
});

afterEach(() => {
  delete process.env.WORKFLOW_TABLE;
  delete process.env.EVENT_BUS_NAME;
  delete process.env.STATE_MACHINE_ARN;
  delete process.env.OUTPUT_BUCKET;
});

function createSQSEvent(records: Array<{ bucket: string; key: string }>): SQSEvent {
  return {
    Records: records.map((r, i) => ({
      messageId: `msg-${i}`,
      receiptHandle: `handle-${i}`,
      body: JSON.stringify({
        detail: {
          bucket: { name: r.bucket },
          object: { key: r.key },
        },
      }),
      attributes: {} as any,
      messageAttributes: {},
      md5OfBody: '',
      eventSource: 'aws:sqs',
      eventSourceARN: 'arn:aws:sqs:us-east-1:123456789012:test-queue',
      awsRegion: 'us-east-1',
    })),
  };
}

describe('ingest-listener handler', () => {
  describe('happy path', () => {
    it('processes a single SQS record and starts workflow', async () => {
      dynamoMock.on(PutCommand).resolves({});
      eventBridgeMock.on(PutEventsCommand).resolves({});
      sfnMock.on(StartExecutionCommand).resolves({});

      const event = createSQSEvent([{ bucket: 'my-bucket', key: 'video.mp4' }]);
      const result = await handler(event);

      expect(result.batchItemFailures).toHaveLength(0);
      expect(dynamoMock.commandCalls(PutCommand)).toHaveLength(1);
      expect(eventBridgeMock.commandCalls(PutEventsCommand)).toHaveLength(1);
      expect(sfnMock.commandCalls(StartExecutionCommand)).toHaveLength(1);
    });

    it('processes multiple SQS records in batch', async () => {
      dynamoMock.on(PutCommand).resolves({});
      eventBridgeMock.on(PutEventsCommand).resolves({});
      sfnMock.on(StartExecutionCommand).resolves({});

      const event = createSQSEvent([
        { bucket: 'bucket-1', key: 'video1.mp4' },
        { bucket: 'bucket-2', key: 'audio1.mp3' },
      ]);
      const result = await handler(event);

      expect(result.batchItemFailures).toHaveLength(0);
      expect(sfnMock.commandCalls(StartExecutionCommand)).toHaveLength(2);
    });

    it('passes correct input to Step Functions', async () => {
      dynamoMock.on(PutCommand).resolves({});
      eventBridgeMock.on(PutEventsCommand).resolves({});
      sfnMock.on(StartExecutionCommand).resolves({});

      const event = createSQSEvent([{ bucket: 'my-bucket', key: 'uploads/video.mp4' }]);
      await handler(event);

      const sfnCalls = sfnMock.commandCalls(StartExecutionCommand);
      const input = JSON.parse(sfnCalls[0].args[0].input.input!);
      expect(input.inputBucket).toBe('my-bucket');
      expect(input.inputKey).toBe('uploads/video.mp4');
      expect(input.outputBucket).toBe('test-output-bucket');
    });
  });

  describe('error handling', () => {
    it('throws ConfigurationError when WORKFLOW_TABLE is missing', async () => {
      delete process.env.WORKFLOW_TABLE;

      const event = createSQSEvent([{ bucket: 'b', key: 'k' }]);
      await expect(handler(event))
        .rejects.toMatchObject({
          name: 'ConfigurationError',
          message: expect.stringContaining('WORKFLOW_TABLE'),
        });
    });

    it('throws ConfigurationError when STATE_MACHINE_ARN is missing', async () => {
      delete process.env.STATE_MACHINE_ARN;

      const event = createSQSEvent([{ bucket: 'b', key: 'k' }]);
      await expect(handler(event))
        .rejects.toMatchObject({
          name: 'ConfigurationError',
          message: expect.stringContaining('STATE_MACHINE_ARN'),
        });
    });

    it('reports batch item failure when DynamoDB PutCommand fails', async () => {
      dynamoMock.on(PutCommand).rejects(new Error('DynamoDB error'));
      eventBridgeMock.on(PutEventsCommand).resolves({});
      sfnMock.on(StartExecutionCommand).resolves({});

      const event = createSQSEvent([{ bucket: 'b', key: 'valid-key.mp4' }]);
      const result = await handler(event);

      expect(result.batchItemFailures).toHaveLength(1);
      expect(result.batchItemFailures[0].itemIdentifier).toBe('msg-0');
    });

    it('reports batch item failure when Step Functions StartExecution fails', async () => {
      dynamoMock.on(PutCommand).resolves({});
      eventBridgeMock.on(PutEventsCommand).resolves({});
      sfnMock.on(StartExecutionCommand).rejects(new Error('SFN error'));

      const event = createSQSEvent([{ bucket: 'b', key: 'valid-key.mp4' }]);
      const result = await handler(event);

      expect(result.batchItemFailures).toHaveLength(1);
      expect(result.batchItemFailures[0].itemIdentifier).toBe('msg-0');
    });

    it('only reports failed records, not the entire batch', async () => {
      // First record succeeds, second fails
      dynamoMock.on(PutCommand)
        .resolvesOnce({})
        .rejectsOnce(new Error('DynamoDB error'));
      eventBridgeMock.on(PutEventsCommand).resolves({});
      sfnMock.on(StartExecutionCommand).resolves({});

      const event = createSQSEvent([
        { bucket: 'b', key: 'good.mp4' },
        { bucket: 'b', key: 'bad.mp4' },
      ]);
      const result = await handler(event);

      expect(result.batchItemFailures).toHaveLength(1);
      expect(result.batchItemFailures[0].itemIdentifier).toBe('msg-1');
    });
  });

  describe('input validation', () => {
    it('skips records with invalid S3 event structure', async () => {
      dynamoMock.on(PutCommand).resolves({});
      eventBridgeMock.on(PutEventsCommand).resolves({});
      sfnMock.on(StartExecutionCommand).resolves({});

      const event: SQSEvent = {
        Records: [{
          messageId: 'msg-1',
          receiptHandle: 'handle-1',
          body: JSON.stringify({ detail: { bucket: null, object: null } }),
          attributes: {} as any,
          messageAttributes: {},
          md5OfBody: '',
          eventSource: 'aws:sqs',
          eventSourceARN: 'arn:aws:sqs:us-east-1:123456789012:test-queue',
          awsRegion: 'us-east-1',
        }],
      };

      const result = await handler(event);
      expect(result.batchItemFailures).toHaveLength(0);
      expect(sfnMock.commandCalls(StartExecutionCommand)).toHaveLength(0);
    });

    it('skips records with malformed JSON body', async () => {
      const event: SQSEvent = {
        Records: [{
          messageId: 'msg-1',
          receiptHandle: 'handle-1',
          body: 'not valid json {{{',
          attributes: {} as any,
          messageAttributes: {},
          md5OfBody: '',
          eventSource: 'aws:sqs',
          eventSourceARN: 'arn:aws:sqs:us-east-1:123456789012:test-queue',
          awsRegion: 'us-east-1',
        }],
      };

      const result = await handler(event);
      expect(result.batchItemFailures).toHaveLength(0);
      expect(sfnMock.commandCalls(StartExecutionCommand)).toHaveLength(0);
    });

    it('rejects S3 keys with path traversal sequences', async () => {
      const event = createSQSEvent([{ bucket: 'b', key: '../../../etc/passwd' }]);
      const result = await handler(event);

      expect(result.batchItemFailures).toHaveLength(0);
      expect(sfnMock.commandCalls(StartExecutionCommand)).toHaveLength(0);
    });

    it('rejects S3 keys starting with forward slash', async () => {
      const event = createSQSEvent([{ bucket: 'b', key: '/absolute/path.mp4' }]);
      const result = await handler(event);

      expect(result.batchItemFailures).toHaveLength(0);
      expect(sfnMock.commandCalls(StartExecutionCommand)).toHaveLength(0);
    });

    it('rejects S3 keys with disallowed characters', async () => {
      const event = createSQSEvent([{ bucket: 'b', key: 'file<script>.mp4' }]);
      const result = await handler(event);

      expect(result.batchItemFailures).toHaveLength(0);
      expect(sfnMock.commandCalls(StartExecutionCommand)).toHaveLength(0);
    });

    it('handles empty Records array', async () => {
      const event: SQSEvent = { Records: [] };
      const result = await handler(event);
      expect(result.batchItemFailures).toHaveLength(0);
      expect(sfnMock.commandCalls(StartExecutionCommand)).toHaveLength(0);
    });
  });
});
