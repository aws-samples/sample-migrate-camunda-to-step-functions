import { SQSEvent, SQSBatchResponse, SQSBatchItemFailure } from 'aws-lambda';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { randomUUID } from 'crypto';
import { ConfigurationError } from './shared';
import { createWorkflowRecord } from './shared/workflow-state';

/** Singleton clients — reused across Lambda invocations for connection pooling */
const eventBridgeClient = new EventBridgeClient({});
const sfnClient = new SFNClient({});

/** Required environment variables for this function */
interface IngestConfig {
  workflowTable: string;
  eventBusName: string;
  stateMachineArn: string;
  outputBucket: string;
}

/**
 * Maximum allowed length for S3 object keys.
 * S3 supports up to 1024 bytes, but we enforce a tighter limit
 * to prevent excessively long values from propagating through the pipeline.
 */
const MAX_S3_KEY_LENGTH = 512;

/**
 * Allowed characters in S3 keys for this workflow.
 * Alphanumeric, hyphens, underscores, dots, forward slashes, and spaces.
 * Rejects path traversal sequences and control characters.
 */
const S3_KEY_PATTERN = /^[a-zA-Z0-9\-_./\s]+$/;

/**
 * Ingest Listener Lambda
 *
 * Replaces the Camunda Start Event trigger. In Camunda, a process instance
 * is started via REST API call or message correlation. Here, an S3 upload
 * event flows through EventBridge → SQS → this Lambda, which starts a
 * Step Functions execution.
 *
 * Camunda equivalent:
 *   POST /engine-rest/process-definition/key/Process_MediaProcessing/start
 *   { "variables": { "mediaFile": { "value": "s3://bucket/key" } } }
 *
 * Performance:
 *   - Processes SQS batch (up to 10 records) in a single invocation
 *   - SDK clients instantiated outside handler for connection reuse
 *   - Parallel execution of DynamoDB + EventBridge + SFN per record
 *
 * Reliability:
 *   - Uses reportBatchItemFailures for partial batch failure handling
 *   - Only failed records are retried, not the entire batch
 *   - SQS DLQ catches messages that fail 3 times
 */
export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const config = validateConfig();
  const batchItemFailures: SQSBatchItemFailure[] = [];

  for (const record of event.Records) {
    try {
      // Parse EventBridge event from SQS message
      let eventBridgeEvent: unknown;
      try {
        eventBridgeEvent = JSON.parse(record.body);
      } catch {
        console.error('Malformed JSON in SQS message — skipping record:', record.messageId);
        // Don't add to failures — malformed messages will never succeed on retry
        continue;
      }

      const s3Event = (eventBridgeEvent as Record<string, unknown>)?.detail as Record<string, unknown> | undefined;

      // Validate S3 event structure
      if (!s3Event?.bucket || !s3Event?.object) {
        console.error('Invalid S3 event structure — skipping record:', record.messageId);
        continue;
      }

      const bucketInfo = s3Event.bucket as Record<string, unknown>;
      const objectInfo = s3Event.object as Record<string, unknown>;

      if (!bucketInfo?.name || !objectInfo?.key) {
        console.error('Missing bucket name or object key — skipping record:', record.messageId);
        continue;
      }

      const bucket = String(bucketInfo.name);
      const key = String(objectInfo.key);

      // Validate S3 key — reject path traversal and invalid characters
      if (!isValidS3Key(key)) {
        console.error('Invalid S3 key rejected:', { messageId: record.messageId, keyLength: key.length });
        continue;
      }

      const workflowId = `workflow-${randomUUID()}`;

      // Execute all three operations in parallel — they are independent
      await Promise.all([
        // 1. Store initial workflow state (replaces Camunda process instance creation)
        createWorkflowRecord(workflowId, {
          inputBucket: bucket,
          inputKey: key,
          outputBucket: config.outputBucket,
        }),

        // 2. Publish start event to EventBridge (replaces Camunda history events)
        eventBridgeClient.send(new PutEventsCommand({
          Entries: [{
            Source: 'media.processing',
            DetailType: 'Workflow Started',
            Detail: JSON.stringify({ workflowId, bucket, key }),
            EventBusName: config.eventBusName,
          }],
        })),

        // 3. Start Step Functions execution
        sfnClient.send(new StartExecutionCommand({
          stateMachineArn: config.stateMachineArn,
          name: workflowId,
          input: JSON.stringify({
            workflowId,
            inputBucket: bucket,
            inputKey: key,
            outputBucket: config.outputBucket,
          }),
        })),
      ]);

      console.log(`Started workflow ${workflowId} for ${bucket}/${key}`);
    } catch (error) {
      console.error('Error processing SQS message:', record.messageId, error);
      // Report individual record failure — other records in the batch are unaffected
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures };
};

/**
 * Validate an S3 key for safety before propagating through the pipeline.
 * Rejects path traversal sequences, control characters, and excessively long keys.
 */
function isValidS3Key(key: string): boolean {
  if (!key || key.length > MAX_S3_KEY_LENGTH) {
    return false;
  }

  // Reject path traversal
  if (key.includes('..') || key.startsWith('/')) {
    return false;
  }

  // Reject control characters and disallowed special characters
  if (!S3_KEY_PATTERN.test(key)) {
    return false;
  }

  return true;
}

/** Validate and return required environment configuration — fail fast */
function validateConfig(): IngestConfig {
  const workflowTable = process.env.WORKFLOW_TABLE;
  const eventBusName = process.env.EVENT_BUS_NAME;
  const stateMachineArn = process.env.STATE_MACHINE_ARN;
  const outputBucket = process.env.OUTPUT_BUCKET || '';

  if (!workflowTable) throw new ConfigurationError('WORKFLOW_TABLE');
  if (!eventBusName) throw new ConfigurationError('EVENT_BUS_NAME');
  if (!stateMachineArn) throw new ConfigurationError('STATE_MACHINE_ARN');

  return { workflowTable, eventBusName, stateMachineArn, outputBucket };
}
