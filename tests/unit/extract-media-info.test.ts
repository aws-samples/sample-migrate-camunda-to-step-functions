import { mockClient } from 'aws-sdk-client-mock';
import { S3Client, HeadObjectCommand } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { handler } from '../../stepfunctions-lambdas/extract-media-info';

const s3Mock = mockClient(S3Client);
const dynamoMock = mockClient(DynamoDBDocumentClient);

beforeEach(() => {
  s3Mock.reset();
  dynamoMock.reset();
  process.env.WORKFLOW_TABLE = 'test-workflow-table';
});

afterEach(() => {
  delete process.env.WORKFLOW_TABLE;
});

describe('extract-media-info handler', () => {
  const baseEvent = {
    workflowId: 'workflow-123',
    inputBucket: 'test-input-bucket',
    inputKey: 'uploads/sample-video.mp4',
  };

  describe('happy path — video file', () => {
    it('returns video media info with correct metadata', async () => {
      s3Mock.on(HeadObjectCommand).resolves({ ContentLength: 50000000 });
      dynamoMock.on(UpdateCommand).resolves({});

      const result = await handler(baseEvent, {} as any, {} as any);

      expect(result).toEqual({
        mediaType: 'video',
        format: 'mp4',
        size: 50000000,
        width: 1920,
        height: 1080,
        duration: 120,
        bitrate: 5000000,
      });
    });

    it('updates DynamoDB with MEDIA_INFO_EXTRACTED status', async () => {
      s3Mock.on(HeadObjectCommand).resolves({ ContentLength: 50000000 });
      dynamoMock.on(UpdateCommand).resolves({});

      await handler(baseEvent, {} as any, {} as any);

      const updateCalls = dynamoMock.commandCalls(UpdateCommand);
      expect(updateCalls).toHaveLength(1);
      expect(updateCalls[0].args[0].input.Key).toEqual({ workflowId: 'workflow-123' });
    });
  });

  describe('happy path — audio file', () => {
    it('returns audio media info', async () => {
      s3Mock.on(HeadObjectCommand).resolves({ ContentLength: 5000000 });
      dynamoMock.on(UpdateCommand).resolves({});

      const event = { ...baseEvent, inputKey: 'uploads/song.mp3' };
      const result = await handler(event, {} as any, {} as any);

      expect(result).toEqual({
        mediaType: 'audio',
        format: 'mp3',
        size: 5000000,
        duration: 180,
        bitrate: 320000,
      });
    });
  });

  describe('happy path — unsupported file', () => {
    it('returns unsupported media type without enrichment', async () => {
      s3Mock.on(HeadObjectCommand).resolves({ ContentLength: 1000 });
      dynamoMock.on(UpdateCommand).resolves({});

      const event = { ...baseEvent, inputKey: 'uploads/document.pdf' };
      const result = await handler(event, {} as any, {} as any);

      expect(result).toEqual({
        mediaType: 'unsupported',
        format: 'pdf',
        size: 1000,
      });
    });
  });

  describe('error handling', () => {
    it('throws ExtractionFailed when S3 HeadObject fails', async () => {
      s3Mock.on(HeadObjectCommand).rejects(new Error('NoSuchKey'));
      dynamoMock.on(UpdateCommand).resolves({});

      await expect(handler(baseEvent, {} as any, {} as any))
        .rejects.toMatchObject({
          name: 'ExtractionFailed',
          message: 'NoSuchKey',
        });
    });

    it('throws ExtractionFailed when input is missing workflowId', async () => {
      const event = { ...baseEvent, workflowId: '' };

      await expect(handler(event, {} as any, {} as any))
        .rejects.toMatchObject({
          name: 'ExtractionFailed',
          message: expect.stringContaining('Missing required input'),
        });
    });

    it('throws ExtractionFailed when input is missing inputBucket', async () => {
      const event = { ...baseEvent, inputBucket: '' };

      await expect(handler(event, {} as any, {} as any))
        .rejects.toMatchObject({
          name: 'ExtractionFailed',
        });
    });

    it('records failure in DynamoDB before throwing', async () => {
      s3Mock.on(HeadObjectCommand).rejects(new Error('AccessDenied'));
      dynamoMock.on(UpdateCommand).resolves({});

      await expect(handler(baseEvent, {} as any, {} as any)).rejects.toThrow();

      const updateCalls = dynamoMock.commandCalls(UpdateCommand);
      expect(updateCalls.length).toBeGreaterThanOrEqual(1);
    });

    it('still throws even if DynamoDB failure recording fails', async () => {
      s3Mock.on(HeadObjectCommand).rejects(new Error('NoSuchKey'));
      dynamoMock.on(UpdateCommand).rejects(new Error('DynamoDB unavailable'));

      await expect(handler(baseEvent, {} as any, {} as any))
        .rejects.toMatchObject({ name: 'ExtractionFailed' });
    });
  });

  describe('edge cases', () => {
    it('handles S3 object with zero content length', async () => {
      s3Mock.on(HeadObjectCommand).resolves({ ContentLength: 0 });
      dynamoMock.on(UpdateCommand).resolves({});

      const result = await handler(baseEvent, {} as any, {} as any) as any;
      expect(result.size).toBe(0);
    });

    it('handles S3 object with undefined content length', async () => {
      s3Mock.on(HeadObjectCommand).resolves({});
      dynamoMock.on(UpdateCommand).resolves({});

      const result = await handler(baseEvent, {} as any, {} as any) as any;
      expect(result.size).toBe(0);
    });

    it('handles file with no extension', async () => {
      s3Mock.on(HeadObjectCommand).resolves({ ContentLength: 100 });
      dynamoMock.on(UpdateCommand).resolves({});

      const event = { ...baseEvent, inputKey: 'uploads/Makefile' };
      const result = await handler(event, {} as any, {} as any) as any;

      expect(result.mediaType).toBe('unsupported');
      expect(result.format).toBe('');
    });
  });
});
