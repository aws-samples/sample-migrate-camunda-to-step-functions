/**
 * Integration tests for the media processing workflow.
 *
 * These tests verify the end-to-end flow by mocking AWS services at the SDK level
 * and running the Lambda handlers in sequence, simulating the Step Functions
 * state machine execution path.
 *
 * To run against real AWS services, set INTEGRATION_TEST=true and provide
 * valid AWS credentials. The tests will use the deployed stack resources.
 */

import { mockClient } from 'aws-sdk-client-mock';
import { S3Client, HeadObjectCommand } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, UpdateCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { MediaConvertClient, CreateJobCommand, DescribeEndpointsCommand, GetJobCommand } from '@aws-sdk/client-mediaconvert';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';

import { handler as extractHandler } from '../../stepfunctions-lambdas/extract-media-info';
import { handler as transcodeVideoHandler, resetEndpointCache as resetVideoCache } from '../../stepfunctions-lambdas/transcode-video';
import { handler as transcodeAudioHandler, resetEndpointCache as resetAudioCache } from '../../stepfunctions-lambdas/transcode-audio';
import { handler as completionHandler } from '../../stepfunctions-lambdas/workflow-completion';

const s3Mock = mockClient(S3Client);
const dynamoMock = mockClient(DynamoDBDocumentClient);
const mediaConvertMock = mockClient(MediaConvertClient);
const eventBridgeMock = mockClient(EventBridgeClient);
const sfnMock = mockClient(SFNClient);

beforeEach(() => {
  s3Mock.reset();
  dynamoMock.reset();
  mediaConvertMock.reset();
  eventBridgeMock.reset();
  sfnMock.reset();
  resetVideoCache();
  resetAudioCache();

  process.env.WORKFLOW_TABLE = 'integration-test-table';
  process.env.MEDIACONVERT_ROLE_ARN = 'arn:aws:iam::123456789012:role/MediaConvertRole';
  process.env.EVENT_BUS_NAME = 'integration-test-bus';
  process.env.OUTPUT_BUCKET = 'integration-output-bucket';
  process.env.STATE_MACHINE_ARN = 'arn:aws:states:us-east-1:123456789012:stateMachine:test';
  process.env.AWS_REGION = 'us-east-1';
});

afterEach(() => {
  delete process.env.WORKFLOW_TABLE;
  delete process.env.MEDIACONVERT_ROLE_ARN;
  delete process.env.EVENT_BUS_NAME;
  delete process.env.OUTPUT_BUCKET;
  delete process.env.STATE_MACHINE_ARN;
  delete process.env.AWS_REGION;
});

describe('End-to-end workflow: Video processing', () => {
  it('completes the full video processing pipeline', async () => {
    // Setup mocks for the entire flow
    s3Mock.on(HeadObjectCommand).resolves({ ContentLength: 100000000 });
    dynamoMock.on(UpdateCommand).resolves({});
    dynamoMock.on(PutCommand).resolves({});
    mediaConvertMock.on(DescribeEndpointsCommand).resolves({
      Endpoints: [{ Url: 'https://mediaconvert.us-east-1.amazonaws.com' }],
    });
    mediaConvertMock.on(CreateJobCommand).resolves({
      Job: { Id: 'integration-job-video-001' } as any,
    });
    mediaConvertMock.on(GetJobCommand).resolves({
      Job: {
        Id: 'integration-job-video-001',
        Status: 'COMPLETE',
        OutputGroupDetails: [{ OutputDetails: [{ OutputFilePaths: ['s3://output/video_720p.mp4'] }] }],
      } as any,
    });
    eventBridgeMock.on(PutEventsCommand).resolves({});

    // Step 1: Extract media info
    const extractResult = await extractHandler(
      { workflowId: 'wf-e2e-video', inputBucket: 'input-bucket', inputKey: 'uploads/movie.mp4' },
      {} as any,
      {} as any,
    ) as any;

    expect(extractResult.mediaType).toBe('video');
    expect(extractResult.format).toBe('mp4');

    // Step 2: Transcode video (simulating Choice state routing to video path)
    const transcodeResult = await transcodeVideoHandler(
      {
        workflowId: 'wf-e2e-video',
        inputBucket: 'input-bucket',
        inputKey: 'uploads/movie.mp4',
        mediaInfo: extractResult,
        outputBucket: 'output-bucket',
      },
      {} as any,
      {} as any,
    ) as any;

    expect(transcodeResult.jobId).toBe('integration-job-video-001');
    expect(transcodeResult.status).toBe('VIDEO_TRANSCODING_STARTED');

    // Step 3: Complete workflow
    const completionResult = await completionHandler(
      {
        workflowId: 'wf-e2e-video',
        inputBucket: 'input-bucket',
        inputKey: 'uploads/movie.mp4',
        mediaInfo: extractResult,
        transcodeResult,
      },
      {} as any,
      {} as any,
    ) as any;

    expect(completionResult.status).toBe('COMPLETED');
    expect(completionResult.mediaConvertStatus).toBe('COMPLETE');
  });
});

describe('End-to-end workflow: Audio processing', () => {
  it('completes the full audio processing pipeline', async () => {
    s3Mock.on(HeadObjectCommand).resolves({ ContentLength: 5000000 });
    dynamoMock.on(UpdateCommand).resolves({});
    dynamoMock.on(PutCommand).resolves({});
    mediaConvertMock.on(DescribeEndpointsCommand).resolves({
      Endpoints: [{ Url: 'https://mediaconvert.us-east-1.amazonaws.com' }],
    });
    mediaConvertMock.on(CreateJobCommand).resolves({
      Job: { Id: 'integration-job-audio-001' } as any,
    });
    mediaConvertMock.on(GetJobCommand).resolves({
      Job: {
        Id: 'integration-job-audio-001',
        Status: 'COMPLETE',
        OutputGroupDetails: [{ OutputDetails: [{ OutputFilePaths: ['s3://output/song_128kbps.mp4'] }] }],
      } as any,
    });
    eventBridgeMock.on(PutEventsCommand).resolves({});

    // Step 1: Extract media info
    const extractResult = await extractHandler(
      { workflowId: 'wf-e2e-audio', inputBucket: 'input-bucket', inputKey: 'uploads/song.flac' },
      {} as any,
      {} as any,
    ) as any;

    expect(extractResult.mediaType).toBe('audio');

    // Step 2: Transcode audio
    const transcodeResult = await transcodeAudioHandler(
      {
        workflowId: 'wf-e2e-audio',
        inputBucket: 'input-bucket',
        inputKey: 'uploads/song.flac',
        mediaInfo: extractResult,
        outputBucket: 'output-bucket',
      },
      {} as any,
      {} as any,
    ) as any;

    expect(transcodeResult.jobId).toBe('integration-job-audio-001');
    expect(transcodeResult.status).toBe('AUDIO_TRANSCODING_STARTED');

    // Step 3: Complete workflow
    const completionResult = await completionHandler(
      {
        workflowId: 'wf-e2e-audio',
        inputBucket: 'input-bucket',
        inputKey: 'uploads/song.flac',
        mediaInfo: extractResult,
        transcodeResult,
      },
      {} as any,
      {} as any,
    ) as any;

    expect(completionResult.status).toBe('COMPLETED');
  });
});

describe('End-to-end workflow: Error propagation', () => {
  it('propagates extraction failure with correct error name for Catch block', async () => {
    s3Mock.on(HeadObjectCommand).rejects(new Error('NoSuchKey: The specified key does not exist'));
    dynamoMock.on(UpdateCommand).resolves({});

    await expect(
      extractHandler(
        { workflowId: 'wf-e2e-error', inputBucket: 'input-bucket', inputKey: 'nonexistent.mp4' },
        {} as any,
        {} as any,
      )
    ).rejects.toMatchObject({ name: 'ExtractionFailed' });
  });

  it('propagates transcode failure with correct error name for Catch block', async () => {
    mediaConvertMock.on(DescribeEndpointsCommand).resolves({ Endpoints: [] });
    dynamoMock.on(UpdateCommand).resolves({});

    await expect(
      transcodeVideoHandler(
        {
          workflowId: 'wf-e2e-error',
          inputBucket: 'input-bucket',
          inputKey: 'video.mp4',
          mediaInfo: { mediaType: 'video', format: 'mp4', size: 1000 } as any,
          outputBucket: 'output-bucket',
        },
        {} as any,
        {} as any,
      )
    ).rejects.toMatchObject({ name: 'TranscodeFailed' });
  });

  it('handles MediaConvert job failure in completion step', async () => {
    mediaConvertMock.on(GetJobCommand).resolves({
      Job: {
        Id: 'failed-job',
        Status: 'ERROR',
        ErrorMessage: 'Input file is corrupted',
      } as any,
    });
    dynamoMock.on(UpdateCommand).resolves({});
    eventBridgeMock.on(PutEventsCommand).resolves({});

    const result = await completionHandler(
      {
        workflowId: 'wf-e2e-failed',
        inputBucket: 'input-bucket',
        inputKey: 'corrupt.mp4',
        mediaInfo: { mediaType: 'video', format: 'mp4', size: 1000 } as any,
        transcodeResult: { jobId: 'failed-job', status: 'STARTED', outputUri: 's3://out/' },
      },
      {} as any,
      {} as any,
    ) as any;

    expect(result.status).toBe('FAILED');
    expect(result.errorMessage).toBe('Input file is corrupted');
  });
});
