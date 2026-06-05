import { Handler } from 'aws-lambda';
import { MediaConvertClient, GetJobCommand } from '@aws-sdk/client-mediaconvert';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import {
  WorkflowCompletionInput,
  WorkflowStatus,
} from './shared';
import { updateWorkflowStatus, recordWorkflowFailure } from './shared/workflow-state';

/** Singleton EventBridge client — reused across invocations */
const eventBridgeClient = new EventBridgeClient({});

/**
 * Workflow Completion Lambda
 *
 * Migrated from Camunda End Event behavior. In Camunda 7, the engine
 * automatically updates process instance state when reaching an End Event.
 * In Step Functions, we use this Lambda to:
 *   1. Verify the MediaConvert job completed successfully
 *   2. Update the workflow tracking table
 *   3. Publish a completion event to EventBridge
 *
 * This replaces the observability that Camunda Cockpit provided:
 *   - Process instance history → DynamoDB workflow record
 *   - Cockpit dashboard → CloudWatch + EventBridge consumers
 *
 * Performance:
 *   - Single GetJob API call to verify status
 *   - Parallel DynamoDB update + EventBridge publish (Promise.all)
 */
export const handler: Handler<WorkflowCompletionInput> = async (event) => {
  console.log('Completing workflow:', JSON.stringify(event, null, 2));

  const { workflowId, transcodeResult } = event;
  const eventBusName = process.env.EVENT_BUS_NAME;

  try {
    // Verify MediaConvert job status
    const mediaConvertClient = new MediaConvertClient({ region: process.env.AWS_REGION });

    const jobResponse = await mediaConvertClient.send(new GetJobCommand({
      Id: transcodeResult.jobId,
    }));

    const jobStatus = jobResponse.Job?.Status;
    const outputDetails = jobResponse.Job?.OutputGroupDetails || null;

    let finalStatus = WorkflowStatus.COMPLETED;
    let errorMessage: string | undefined;

    if (jobStatus === 'ERROR' || jobStatus === 'CANCELED') {
      finalStatus = WorkflowStatus.FAILED;
      errorMessage = jobResponse.Job?.ErrorMessage || 'MediaConvert job failed';
    }

    // Execute DynamoDB update and EventBridge publish in parallel
    // Both are independent operations — no need to serialize them
    const additionalAttributes: Record<string, unknown> = {
      mediaConvertStatus: jobStatus,
      completedAt: new Date().toISOString(),
    };
    if (outputDetails) additionalAttributes.outputDetails = outputDetails;
    if (errorMessage) additionalAttributes.errorMessage = errorMessage;

    const eventDetail = JSON.stringify({
      workflowId,
      status: finalStatus,
      mediaConvertJobId: transcodeResult.jobId,
      outputUri: transcodeResult.outputUri,
      outputDetails,
      ...(errorMessage && { errorMessage }),
    });

    await Promise.all([
      updateWorkflowStatus(workflowId, finalStatus, additionalAttributes),
      eventBusName
        ? eventBridgeClient.send(new PutEventsCommand({
            Entries: [{
              Source: 'media.processing',
              DetailType: finalStatus === WorkflowStatus.COMPLETED
                ? 'Workflow Completed'
                : 'Workflow Failed',
              Detail: eventDetail,
              EventBusName: eventBusName,
            }],
          }))
        : Promise.resolve(),
    ]);

    console.log(`Workflow ${workflowId} ${finalStatus.toLowerCase()}`);

    return {
      ...event,
      status: finalStatus,
      mediaConvertStatus: jobStatus,
      outputDetails,
      ...(errorMessage && { errorMessage }),
    };
  } catch (error) {
    console.error('Error completing workflow:', error);

    try {
      await recordWorkflowFailure(workflowId, error);
    } catch (dbError) {
      console.error('Failed to record workflow failure:', dbError);
    }

    throw error;
  }
};
