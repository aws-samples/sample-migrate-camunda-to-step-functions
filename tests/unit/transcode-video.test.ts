import { mockClient } from 'aws-sdk-client-mock';
import { MediaConvertClient, CreateJobCommand, DescribeEndpointsCommand } from '@aws-sdk/client-mediaconvert';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { handler, resetEndpointCache } from '../../stepfunctions-lambdas/transcode-video';

const mediaConvertMock = mockClient(MediaConvertClient);
const dynamoMock = mockClient(DynamoDBDocumentClient);

beforeEach(() => {
  mediaConvertMock.reset();
  dynamoMock.reset();
  resetEndpointCache();
  process.env.WORKFLOW_TABLE = 'test-workflow-table';
  process.env.MEDIACONVERT_ROLE_ARN = 'arn:aws:iam::123456789012:role/MediaConvertRole';
});

afterEach(() => {
  delete process.env.WORKFLOW_TABLE;
  delete process.env.MEDIACONVERT_ROLE_ARN;
});

describe('transcode-video handler', () => {
  const baseEvent = {
    workflowId: 'workflow-123',
    inputBucket: 'test-input-bucket',
    inputKey: 'uploads/sample-video.mp4',
    mediaInfo: {
      mediaType: 'video' as const,
      format: 'mp4',
      size: 50000000,
      width: 1920,
      height: 1080,
      duration: 120,
      bitrate: 5000000,
    },
    outputBucket: 'test-output-bucket',
  };

  describe('happy path', () => {
    it('creates MediaConvert job and returns job details', async () => {
      mediaConvertMock.on(DescribeEndpointsCommand).resolves({
        Endpoints: [{ Url: 'https://mediaconvert.us-east-1.amazonaws.com' }],
      });
      mediaConvertMock.on(CreateJobCommand).resolves({
        Job: { Id: 'job-abc-123' } as any,
      });
      dynamoMock.on(UpdateCommand).resolves({});

      const result = await handler(baseEvent, {} as any, {} as any);

      expect(result).toEqual({
        jobId: 'job-abc-123',
        status: 'VIDEO_TRANSCODING_STARTED',
        outputUri: 's3://test-output-bucket/uploads/sample-video/',
      });
    });

    it('passes correct input URI to MediaConvert', async () => {
      mediaConvertMock.on(DescribeEndpointsCommand).resolves({
        Endpoints: [{ Url: 'https://mediaconvert.us-east-1.amazonaws.com' }],
      });
      mediaConvertMock.on(CreateJobCommand).resolves({
        Job: { Id: 'job-abc-123' } as any,
      });
      dynamoMock.on(UpdateCommand).resolves({});

      await handler(baseEvent, {} as any, {} as any);

      const createJobCalls = mediaConvertMock.commandCalls(CreateJobCommand);
      expect(createJobCalls).toHaveLength(1);
      const input = createJobCalls[0].args[0].input;
      expect(input.Settings?.Inputs?.[0]?.FileInput).toBe(
        's3://test-input-bucket/uploads/sample-video.mp4'
      );
    });

    it('updates DynamoDB with transcoding status', async () => {
      mediaConvertMock.on(DescribeEndpointsCommand).resolves({
        Endpoints: [{ Url: 'https://mediaconvert.us-east-1.amazonaws.com' }],
      });
      mediaConvertMock.on(CreateJobCommand).resolves({
        Job: { Id: 'job-abc-123' } as any,
      });
      dynamoMock.on(UpdateCommand).resolves({});

      await handler(baseEvent, {} as any, {} as any);

      const updateCalls = dynamoMock.commandCalls(UpdateCommand);
      expect(updateCalls).toHaveLength(1);
      expect(updateCalls[0].args[0].input.Key).toEqual({ workflowId: 'workflow-123' });
    });
  });

  describe('endpoint caching', () => {
    it('caches MediaConvert endpoint across invocations', async () => {
      mediaConvertMock.on(DescribeEndpointsCommand).resolves({
        Endpoints: [{ Url: 'https://mediaconvert.us-east-1.amazonaws.com' }],
      });
      mediaConvertMock.on(CreateJobCommand).resolves({
        Job: { Id: 'job-1' } as any,
      });
      dynamoMock.on(UpdateCommand).resolves({});

      await handler(baseEvent, {} as any, {} as any);
      await handler(baseEvent, {} as any, {} as any);

      // DescribeEndpoints should only be called once due to caching
      const endpointCalls = mediaConvertMock.commandCalls(DescribeEndpointsCommand);
      expect(endpointCalls).toHaveLength(1);
    });
  });

  describe('error handling', () => {
    it('throws TranscodeFailed when MediaConvert endpoint unavailable', async () => {
      mediaConvertMock.on(DescribeEndpointsCommand).resolves({ Endpoints: [] });

      await expect(handler(baseEvent, {} as any, {} as any))
        .rejects.toMatchObject({
          name: 'TranscodeFailed',
          message: expect.stringContaining('endpoint'),
        });
    });

    it('throws TranscodeFailed when CreateJob returns no ID', async () => {
      mediaConvertMock.on(DescribeEndpointsCommand).resolves({
        Endpoints: [{ Url: 'https://mediaconvert.us-east-1.amazonaws.com' }],
      });
      mediaConvertMock.on(CreateJobCommand).resolves({ Job: {} as any });
      dynamoMock.on(UpdateCommand).resolves({});

      await expect(handler(baseEvent, {} as any, {} as any))
        .rejects.toMatchObject({
          name: 'TranscodeFailed',
          message: expect.stringContaining('no job ID'),
        });
    });

    it('throws ConfigurationError when MEDIACONVERT_ROLE_ARN is missing', async () => {
      delete process.env.MEDIACONVERT_ROLE_ARN;

      await expect(handler(baseEvent, {} as any, {} as any))
        .rejects.toMatchObject({
          name: 'ConfigurationError',
          message: expect.stringContaining('MEDIACONVERT_ROLE_ARN'),
        });
    });

    it('throws TranscodeFailed when required input params are missing', async () => {
      const event = { ...baseEvent, workflowId: '' };

      await expect(handler(event, {} as any, {} as any))
        .rejects.toMatchObject({ name: 'TranscodeFailed' });
    });

    it('records failure in DynamoDB before throwing', async () => {
      mediaConvertMock.on(DescribeEndpointsCommand).rejects(new Error('Network error'));
      dynamoMock.on(UpdateCommand).resolves({});

      await expect(handler(baseEvent, {} as any, {} as any)).rejects.toThrow();

      const updateCalls = dynamoMock.commandCalls(UpdateCommand);
      expect(updateCalls.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('edge cases', () => {
    it('handles input key with multiple dots', async () => {
      mediaConvertMock.on(DescribeEndpointsCommand).resolves({
        Endpoints: [{ Url: 'https://mediaconvert.us-east-1.amazonaws.com' }],
      });
      mediaConvertMock.on(CreateJobCommand).resolves({
        Job: { Id: 'job-multi-dot' } as any,
      });
      dynamoMock.on(UpdateCommand).resolves({});

      const event = { ...baseEvent, inputKey: 'path/to/my.video.file.mp4' };
      const result = await handler(event, {} as any, {} as any) as any;

      expect(result.outputUri).toBe('s3://test-output-bucket/path/to/my.video.file/');
    });
  });
});
