import * as cdk from 'aws-cdk-lib';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaNodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as lambdaEventSources from 'aws-cdk-lib/aws-lambda-event-sources';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import * as path from 'path';

/**
 * Media Processing Stack — Camunda Migration Reference
 *
 * This CDK stack deploys the AWS Step Functions implementation that replaces
 * a Camunda BPM media processing workflow. The architecture maps:
 *
 *   Camunda Component          →  AWS Equivalent
 *   ─────────────────────────────────────────────────────────
 *   Camunda Engine (ECS/EKS)   →  Step Functions (managed)
 *   External Task Workers      →  Lambda functions
 *   Process Variables (DB)     →  DynamoDB workflow table
 *   Camunda Cockpit            →  CloudWatch + X-Ray
 *   Timer Events               →  TimeoutSeconds / Wait states
 *   Error Boundary Events      →  Catch blocks
 *   Exclusive Gateway          →  Choice state
 *
 * Infrastructure eliminated by migration:
 *   - ECS/EKS cluster for Camunda Engine
 *   - RDS PostgreSQL for process state
 *   - Elasticsearch for Camunda Optimize
 *   - Load balancer for REST API
 */
export class CamundaMediaProcessingStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const PREFIX = 'Camunda-SFN';

    // Determine environment — use RETAIN for production to prevent accidental data loss
    const isProduction = this.node.tryGetContext('environment') === 'production';
    const dataRemovalPolicy = isProduction ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY;

    // ─── Encryption ───────────────────────────────────────────────────────────

    const kmsKey = new kms.Key(this, `${PREFIX}-Key`, {
      description: 'KMS key for Camunda-migrated media processing',
      enableKeyRotation: true,
    });

    // ─── Storage ──────────────────────────────────────────────────────────────

    const inputBucket = new s3.Bucket(this, `${PREFIX}-InputBucket`, {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: kmsKey,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      versioned: true,
      eventBridgeEnabled: true,
      removalPolicy: dataRemovalPolicy,
      autoDeleteObjects: !isProduction,
    });

    const outputBucket = new s3.Bucket(this, `${PREFIX}-OutputBucket`, {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: kmsKey,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      versioned: true,
      removalPolicy: dataRemovalPolicy,
      autoDeleteObjects: !isProduction,
    });

    // ─── Workflow State (replaces Camunda's RDS-backed process state) ─────────

    const workflowTable = new dynamodb.Table(this, `${PREFIX}-WorkflowTable`, {
      tableName: `${PREFIX}-workflow-tracking`,
      partitionKey: { name: 'workflowId', type: dynamodb.AttributeType.STRING },
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: kmsKey,
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: dataRemovalPolicy,
    });

    // ─── Event Infrastructure ─────────────────────────────────────────────────

    const dlq = new sqs.Queue(this, `${PREFIX}-DLQ`, {
      queueName: `${PREFIX}-processing-dlq`,
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: kmsKey,
    });

    const processingQueue = new sqs.Queue(this, `${PREFIX}-ProcessingQueue`, {
      queueName: `${PREFIX}-processing-queue`,
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: kmsKey,
      visibilityTimeout: cdk.Duration.minutes(6),
      deadLetterQueue: { queue: dlq, maxReceiveCount: 3 },
    });

    const eventBus = new events.EventBus(this, `${PREFIX}-EventBus`, {
      eventBusName: `${PREFIX}-processing-events`,
    });

    // ─── IAM: MediaConvert Service Role ───────────────────────────────────────

    const mediaConvertRole = new iam.Role(this, `${PREFIX}-MediaConvertRole`, {
      assumedBy: new iam.ServicePrincipal('mediaconvert.amazonaws.com'),
      inlinePolicies: {
        MediaConvertPolicy: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: ['s3:GetObject', 's3:PutObject'],
              resources: [
                `${inputBucket.bucketArn}/*`,
                `${outputBucket.bucketArn}/*`,
              ],
            }),
            new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: ['kms:Decrypt', 'kms:GenerateDataKey'],
              resources: [kmsKey.keyArn],
            }),
          ],
        }),
      },
    });

    // ─── Lambda Functions (replace Camunda External Task Workers) ─────────────

    const lambdasDir = path.join(__dirname, 'stepfunctions-lambdas');

    const commonNodejsProps: Partial<lambdaNodejs.NodejsFunctionProps> = {
      runtime: lambda.Runtime.NODEJS_18_X,
      timeout: cdk.Duration.minutes(5),
      memorySize: 256,
      bundling: {
        minify: true,
        sourceMap: true,
        forceDockerBundling: false,
      },
    };

    const extractMediaInfoFn = new lambdaNodejs.NodejsFunction(this, `${PREFIX}-ExtractMediaInfo`, {
      ...commonNodejsProps,
      functionName: `${PREFIX}-ExtractMediaInfo`,
      entry: path.join(lambdasDir, 'extract-media-info.ts'),
      handler: 'handler',
      description: 'Migrated from Camunda external task: extract-media-info',
      environment: {
        WORKFLOW_TABLE: workflowTable.tableName,
      },
    } as lambdaNodejs.NodejsFunctionProps);

    const transcodeVideoFn = new lambdaNodejs.NodejsFunction(this, `${PREFIX}-TranscodeVideo`, {
      ...commonNodejsProps,
      functionName: `${PREFIX}-TranscodeVideo`,
      entry: path.join(lambdasDir, 'transcode-video.ts'),
      handler: 'handler',
      description: 'Migrated from Camunda external task: transcode-video',
      environment: {
        WORKFLOW_TABLE: workflowTable.tableName,
        OUTPUT_BUCKET: outputBucket.bucketName,
        MEDIACONVERT_ROLE_ARN: mediaConvertRole.roleArn,
      },
    } as lambdaNodejs.NodejsFunctionProps);

    const transcodeAudioFn = new lambdaNodejs.NodejsFunction(this, `${PREFIX}-TranscodeAudio`, {
      ...commonNodejsProps,
      functionName: `${PREFIX}-TranscodeAudio`,
      entry: path.join(lambdasDir, 'transcode-audio.ts'),
      handler: 'handler',
      description: 'Migrated from Camunda external task: transcode-audio',
      environment: {
        WORKFLOW_TABLE: workflowTable.tableName,
        OUTPUT_BUCKET: outputBucket.bucketName,
        MEDIACONVERT_ROLE_ARN: mediaConvertRole.roleArn,
      },
    } as lambdaNodejs.NodejsFunctionProps);

    const workflowCompletionFn = new lambdaNodejs.NodejsFunction(this, `${PREFIX}-WorkflowCompletion`, {
      ...commonNodejsProps,
      functionName: `${PREFIX}-WorkflowCompletion`,
      entry: path.join(lambdasDir, 'workflow-completion.ts'),
      handler: 'handler',
      description: 'Replaces Camunda end event + Cockpit monitoring',
      environment: {
        WORKFLOW_TABLE: workflowTable.tableName,
        EVENT_BUS_NAME: eventBus.eventBusName,
      },
    } as lambdaNodejs.NodejsFunctionProps);

    // ─── Permissions ──────────────────────────────────────────────────────────

    inputBucket.grantRead(extractMediaInfoFn);
    outputBucket.grantWrite(transcodeVideoFn);
    outputBucket.grantWrite(transcodeAudioFn);
    workflowTable.grantReadWriteData(extractMediaInfoFn);
    workflowTable.grantReadWriteData(transcodeVideoFn);
    workflowTable.grantReadWriteData(transcodeAudioFn);
    workflowTable.grantReadWriteData(workflowCompletionFn);
    eventBus.grantPutEventsTo(workflowCompletionFn);

    // MediaConvert permissions for transcode functions
    // NOTE: MediaConvert does not support resource-level permissions for CreateJob.
    // The wildcard resource is a known AWS limitation, not a misconfiguration.
    // Mitigation: use a dedicated AWS account for this workload to limit blast radius.
    const mediaConvertPolicy = new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        'mediaconvert:CreateJob',
        'mediaconvert:GetJob',
        'mediaconvert:DescribeEndpoints',
      ],
      resources: [
        `arn:aws:mediaconvert:${this.region}:${this.account}:*`,
      ],
    });

    const passRolePolicy = new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['iam:PassRole'],
      resources: [mediaConvertRole.roleArn],
      conditions: {
        StringEquals: { 'iam:PassedToService': 'mediaconvert.amazonaws.com' },
      },
    });

    transcodeVideoFn.addToRolePolicy(mediaConvertPolicy);
    transcodeVideoFn.addToRolePolicy(passRolePolicy);
    transcodeAudioFn.addToRolePolicy(mediaConvertPolicy);
    transcodeAudioFn.addToRolePolicy(passRolePolicy);
    workflowCompletionFn.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ['mediaconvert:GetJob', 'mediaconvert:DescribeEndpoints'],
      resources: [`arn:aws:mediaconvert:${this.region}:${this.account}:*`],
    }));

    // ─── Step Functions (replaces Camunda BPMN Engine) ────────────────────────

    // ExtractMediaInfo → maps to Camunda Service Task + Timer/Error Boundary
    const extractMediaInfoStep = new tasks.LambdaInvoke(this, 'ExtractMediaInfo', {
      lambdaFunction: extractMediaInfoFn,
      resultPath: '$.mediaInfo',
      taskTimeout: sfn.Timeout.duration(cdk.Duration.seconds(120)),
    });

    extractMediaInfoStep.addRetry({
      errors: ['States.TaskFailed', 'States.Timeout'],
      interval: cdk.Duration.seconds(2),
      maxAttempts: 2,
      backoffRate: 2,
    });

    // TranscodeVideo → maps to Camunda Service Task + Error Boundary
    const transcodeVideoStep = new tasks.LambdaInvoke(this, 'TranscodeVideo', {
      lambdaFunction: transcodeVideoFn,
      payload: sfn.TaskInput.fromObject({
        'workflowId.$': '$.workflowId',
        'inputBucket.$': '$.inputBucket',
        'inputKey.$': '$.inputKey',
        'outputBucket.$': '$.outputBucket',
        'mediaInfo.$': '$.mediaInfo.Payload',
      }),
      resultPath: '$.transcodeResult',
      taskTimeout: sfn.Timeout.duration(cdk.Duration.seconds(600)),
    });

    transcodeVideoStep.addRetry({
      errors: ['States.TaskFailed'],
      interval: cdk.Duration.seconds(5),
      maxAttempts: 2,
      backoffRate: 2,
    });

    // TranscodeAudio → maps to Camunda Service Task + Error Boundary
    const transcodeAudioStep = new tasks.LambdaInvoke(this, 'TranscodeAudio', {
      lambdaFunction: transcodeAudioFn,
      payload: sfn.TaskInput.fromObject({
        'workflowId.$': '$.workflowId',
        'inputBucket.$': '$.inputBucket',
        'inputKey.$': '$.inputKey',
        'outputBucket.$': '$.outputBucket',
        'mediaInfo.$': '$.mediaInfo.Payload',
      }),
      resultPath: '$.transcodeResult',
      taskTimeout: sfn.Timeout.duration(cdk.Duration.seconds(600)),
    });

    transcodeAudioStep.addRetry({
      errors: ['States.TaskFailed'],
      interval: cdk.Duration.seconds(5),
      maxAttempts: 2,
      backoffRate: 2,
    });

    // WorkflowCompletion → maps to Camunda End Event behavior
    const workflowCompleteStep = new tasks.LambdaInvoke(this, 'CompleteWorkflow', {
      lambdaFunction: workflowCompletionFn,
      payload: sfn.TaskInput.fromObject({
        'workflowId.$': '$.workflowId',
        'inputBucket.$': '$.inputBucket',
        'inputKey.$': '$.inputKey',
        'mediaInfo.$': '$.mediaInfo.Payload',
        'transcodeResult.$': '$.transcodeResult.Payload',
      }),
      outputPath: '$.Payload',
    });

    // HandleError → maps to Camunda error handler service task
    const handleErrorStep = new sfn.Pass(this, 'HandleError', {
      comment: 'Consolidates error boundary events from extraction and transcoding',
    });

    // ProcessingFailed → maps to Camunda Error End Event
    const processingFailedStep = new sfn.Fail(this, 'ProcessingFailed', {
      error: 'ProcessingFailed',
      cause: 'Media processing workflow failed. Check execution history for details.',
    });

    // HandleUnsupportedMedia → maps to default path from Exclusive Gateway
    const handleUnsupportedStep = new sfn.Pass(this, 'HandleUnsupportedMedia', {
      comment: 'Default path from Exclusive Gateway — unsupported media type',
      result: sfn.Result.fromObject({
        error: 'UnsupportedMediaType',
        message: 'Media type not supported for transcoding',
      }),
    });

    // Wire error paths (Catch blocks → Error Boundary Events)
    extractMediaInfoStep.addCatch(handleErrorStep, { resultPath: '$.error' });
    transcodeVideoStep.addCatch(handleErrorStep, { resultPath: '$.error' });
    transcodeAudioStep.addCatch(handleErrorStep, { resultPath: '$.error' });

    handleErrorStep.next(processingFailedStep);
    handleUnsupportedStep.next(processingFailedStep);

    // Choice state → maps to Camunda Exclusive Gateway
    const checkMediaType = new sfn.Choice(this, 'CheckMediaType', {
      comment: 'Migrated from Camunda Exclusive Gateway: Gateway_MediaType',
    });

    checkMediaType
      .when(sfn.Condition.stringEquals('$.mediaInfo.Payload.mediaType', 'video'), transcodeVideoStep)
      .when(sfn.Condition.stringEquals('$.mediaInfo.Payload.mediaType', 'audio'), transcodeAudioStep)
      .otherwise(handleUnsupportedStep);

    // Wire success paths
    transcodeVideoStep.next(workflowCompleteStep);
    transcodeAudioStep.next(workflowCompleteStep);

    // Build the state machine definition
    const definition = extractMediaInfoStep.next(checkMediaType);

    const stateMachine = new sfn.StateMachine(this, `${PREFIX}-StateMachine`, {
      stateMachineName: `${PREFIX}-MediaProcessing`,
      definitionBody: sfn.DefinitionBody.fromChainable(definition),
      timeout: cdk.Duration.minutes(15),
      tracingEnabled: true,
      logs: {
        destination: new logs.LogGroup(this, `${PREFIX}-StateMachineLogs`, {
          logGroupName: `/aws/stepfunctions/${PREFIX}-MediaProcessing`,
          retention: logs.RetentionDays.TWO_WEEKS,
        }),
        level: sfn.LogLevel.ALL,
      },
    });

    // ─── Ingest Trigger (S3 → EventBridge → SQS → Lambda → StartExecution) ──

    const ingestListenerFn = new lambdaNodejs.NodejsFunction(this, `${PREFIX}-IngestListener`, {
      ...commonNodejsProps,
      functionName: `${PREFIX}-IngestListener`,
      entry: path.join(lambdasDir, 'ingest-listener.ts'),
      handler: 'handler',
      description: 'Triggers Step Functions execution on S3 upload (replaces Camunda Start Event)',
      timeout: cdk.Duration.seconds(30),
      environment: {
        WORKFLOW_TABLE: workflowTable.tableName,
        EVENT_BUS_NAME: eventBus.eventBusName,
        STATE_MACHINE_ARN: stateMachine.stateMachineArn,
        OUTPUT_BUCKET: outputBucket.bucketName,
      },
    } as lambdaNodejs.NodejsFunctionProps);

    inputBucket.grantRead(ingestListenerFn);
    workflowTable.grantReadWriteData(ingestListenerFn);
    eventBus.grantPutEventsTo(ingestListenerFn);
    stateMachine.grantStartExecution(ingestListenerFn);

    // EventBridge rule: S3 Object Created → SQS
    new events.Rule(this, `${PREFIX}-S3EventRule`, {
      eventPattern: {
        source: ['aws.s3'],
        detailType: ['Object Created'],
        detail: {
          bucket: { name: [inputBucket.bucketName] },
        },
      },
      targets: [new targets.SqsQueue(processingQueue)],
    });

    // SQS → Lambda trigger (with partial batch failure reporting)
    ingestListenerFn.addEventSource(
      new lambdaEventSources.SqsEventSource(processingQueue, {
        batchSize: 10,
        maxBatchingWindow: cdk.Duration.seconds(5),
        reportBatchItemFailures: true,
      })
    );

    // ─── Outputs ──────────────────────────────────────────────────────────────

    new cdk.CfnOutput(this, 'InputBucketName', {
      value: inputBucket.bucketName,
      description: 'Upload media files here to trigger the workflow',
    });

    new cdk.CfnOutput(this, 'OutputBucketName', {
      value: outputBucket.bucketName,
      description: 'Transcoded output files are stored here',
    });

    new cdk.CfnOutput(this, 'StateMachineArn', {
      value: stateMachine.stateMachineArn,
      description: 'Step Functions state machine ARN (replaces Camunda Engine)',
    });

    new cdk.CfnOutput(this, 'WorkflowTableName', {
      value: workflowTable.tableName,
      description: 'DynamoDB table for workflow state (replaces Camunda process variables in RDS)',
    });
  }
}
