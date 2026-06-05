import { Handler } from 'aws-lambda';
import { S3Client, HeadObjectCommand } from '@aws-sdk/client-s3';
import {
  WorkflowInput,
  MediaInfo,
  WorkflowStatus,
  ExtractionFailedError,
} from './shared';
import { getFileExtension, classifyMediaType } from './shared/media-classifier';
import { updateWorkflowStatus, recordWorkflowFailure } from './shared/workflow-state';

/** Singleton S3 client — reused across Lambda invocations for connection pooling */
const s3Client = new S3Client({});

/**
 * Extract Media Info Lambda
 *
 * Migrated from Camunda external Service Task (topic: extract-media-info).
 * In Camunda, this was an external task worker polling the engine for work.
 * In Step Functions, it's invoked directly as a Lambda Task state.
 *
 * Camunda error handling:
 *   - Error Boundary Event (EXTRACTION_FAILED) → Catch block in ASL
 *   - Timer Boundary Event (PT2M) → TimeoutSeconds: 120 in ASL
 *
 * Performance considerations:
 *   - Uses HeadObject (single API call) instead of GetObject to avoid downloading the file
 *   - S3 client is instantiated outside the handler for connection reuse across invocations
 */
export const handler: Handler<WorkflowInput, MediaInfo> = async (event) => {
  console.log('Extracting media info:', JSON.stringify(event, null, 2));

  const { workflowId, inputBucket, inputKey } = event;

  try {
    // Validate input — fail fast before making any API calls
    if (!workflowId || !inputBucket || !inputKey) {
      throw new ExtractionFailedError('Missing required input: workflowId, inputBucket, and inputKey are required');
    }

    // Get object metadata from S3 (HEAD request — no data transfer)
    const headResponse = await s3Client.send(new HeadObjectCommand({
      Bucket: inputBucket,
      Key: inputKey,
    }));

    const format = getFileExtension(inputKey);
    const mediaType = classifyMediaType(format);

    const mediaInfo: MediaInfo = {
      mediaType,
      format,
      size: headResponse.ContentLength || 0,
    };

    // Enrich with format-specific metadata
    // In production, use ffprobe via Lambda layer or AWS MediaInfo via MediaConvert
    if (mediaType === 'video') {
      mediaInfo.width = 1920;
      mediaInfo.height = 1080;
      mediaInfo.duration = 120;
      mediaInfo.bitrate = 5000000;
    } else if (mediaType === 'audio') {
      mediaInfo.duration = 180;
      mediaInfo.bitrate = 320000;
    }

    // Update workflow state in DynamoDB
    await updateWorkflowStatus(workflowId, WorkflowStatus.MEDIA_INFO_EXTRACTED, {
      mediaInfo,
    });

    return mediaInfo;
  } catch (error) {
    console.error('Error extracting media info:', error);

    // Record failure state (best-effort — don't mask the original error)
    try {
      await recordWorkflowFailure(workflowId, error);
    } catch (dbError) {
      console.error('Failed to record workflow failure:', dbError);
    }

    // Re-throw as typed error for Step Functions Catch block
    if (error instanceof ExtractionFailedError) {
      throw error;
    }
    throw new ExtractionFailedError(
      error instanceof Error ? error.message : 'Media info extraction failed'
    );
  }
};
