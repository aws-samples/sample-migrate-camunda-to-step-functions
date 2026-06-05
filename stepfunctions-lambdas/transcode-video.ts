import { Handler } from 'aws-lambda';
import { MediaConvertClient, CreateJobCommand, DescribeEndpointsCommand } from '@aws-sdk/client-mediaconvert';
import {
  TranscodeInput,
  TranscodeOutput,
  WorkflowStatus,
  TranscodeFailedError,
  ConfigurationError,
} from './shared';
import { updateWorkflowStatus, recordWorkflowFailure } from './shared/workflow-state';

/**
 * Cache the MediaConvert endpoint across invocations.
 * DescribeEndpoints is a slow API call (~200ms) that rarely changes.
 * Caching eliminates redundant calls on warm Lambda invocations.
 */
let cachedEndpoint: string | undefined;

/**
 * Transcode Video Lambda
 *
 * Migrated from Camunda external Service Task (topic: transcode-video).
 * In Camunda, this was an external task worker that:
 *   1. Polled the engine for tasks on the "transcode-video" topic
 *   2. Called MediaConvert to create a transcoding job
 *   3. Reported completion/failure back to the engine
 *
 * In Step Functions:
 *   - Invoked directly as a Lambda Task state
 *   - Error boundary event → Catch block with "TranscodeFailed" error
 *   - Retry logic moves from the external task client to ASL Retry block
 *
 * Performance:
 *   - MediaConvert endpoint is cached across warm invocations
 *   - Single CreateJob API call (async — doesn't wait for transcoding)
 */
export const handler: Handler<TranscodeInput, TranscodeOutput> = async (event) => {
  console.log('Transcoding video:', JSON.stringify(event, null, 2));

  const { workflowId, inputBucket, inputKey, outputBucket } = event;

  try {
    // Validate configuration — fail fast
    const mediaConvertRoleArn = process.env.MEDIACONVERT_ROLE_ARN;
    if (!mediaConvertRoleArn) {
      throw new ConfigurationError('MEDIACONVERT_ROLE_ARN');
    }

    if (!workflowId || !inputBucket || !inputKey || !outputBucket) {
      throw new TranscodeFailedError('Missing required input parameters');
    }

    // Get or cache MediaConvert endpoint
    const endpoint = await getMediaConvertEndpoint();
    const mediaConvertClient = new MediaConvertClient({ endpoint });

    // Build job settings
    const outputKeyPrefix = inputKey.replace(/\.[^/.]+$/, '');
    const inputUri = `s3://${inputBucket}/${inputKey}`;
    const outputDestination = `s3://${outputBucket}/${outputKeyPrefix}/`;

    const createJobResponse = await mediaConvertClient.send(new CreateJobCommand({
      Role: mediaConvertRoleArn,
      Settings: {
        Inputs: [{
          FileInput: inputUri,
          AudioSelectors: {
            'Audio Selector 1': { DefaultSelection: 'DEFAULT' },
          },
          VideoSelector: {},
        }],
        OutputGroups: [{
          Name: 'Video Output',
          OutputGroupSettings: {
            Type: 'FILE_GROUP_SETTINGS',
            FileGroupSettings: { Destination: outputDestination },
          },
          Outputs: [{
            NameModifier: '_720p',
            VideoDescription: {
              Width: 1280,
              Height: 720,
              CodecSettings: {
                Codec: 'H_264',
                H264Settings: {
                  MaxBitrate: 3000000,
                  RateControlMode: 'QVBR',
                  QvbrSettings: { QvbrQualityLevel: 7 },
                },
              },
            },
            AudioDescriptions: [{
              CodecSettings: {
                Codec: 'AAC',
                AacSettings: {
                  Bitrate: 128000,
                  CodingMode: 'CODING_MODE_2_0',
                  SampleRate: 48000,
                },
              },
            }],
            ContainerSettings: { Container: 'MP4', Mp4Settings: {} },
          }],
        }],
      },
      Queue: 'Default',
      UserMetadata: { workflowId },
    }));

    const jobId = createJobResponse.Job?.Id;
    if (!jobId) {
      throw new TranscodeFailedError('MediaConvert returned no job ID');
    }

    // Update workflow state
    await updateWorkflowStatus(workflowId, WorkflowStatus.VIDEO_TRANSCODING_STARTED, {
      mediaConvertJobId: jobId,
      outputUri: outputDestination,
    });

    return { jobId, status: WorkflowStatus.VIDEO_TRANSCODING_STARTED, outputUri: outputDestination };
  } catch (error) {
    console.error('Error transcoding video:', error);

    try {
      await recordWorkflowFailure(workflowId, error);
    } catch (dbError) {
      console.error('Failed to record workflow failure:', dbError);
    }

    if (error instanceof TranscodeFailedError || error instanceof ConfigurationError) {
      throw error;
    }
    throw new TranscodeFailedError(
      error instanceof Error ? error.message : 'Video transcoding failed'
    );
  }
};

/** Resolve and cache the MediaConvert regional endpoint */
async function getMediaConvertEndpoint(): Promise<string> {
  if (cachedEndpoint) return cachedEndpoint;

  const response = await new MediaConvertClient({}).send(new DescribeEndpointsCommand({}));
  const endpoint = response.Endpoints?.[0]?.Url;
  if (!endpoint) {
    throw new TranscodeFailedError('No MediaConvert endpoint available');
  }

  cachedEndpoint = endpoint;
  return endpoint;
}

/** Reset cached endpoint — exposed for testing */
export function resetEndpointCache(): void {
  cachedEndpoint = undefined;
}
