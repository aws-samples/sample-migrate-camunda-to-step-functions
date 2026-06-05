# Camunda BPM → AWS Step Functions: Media Processing Reference

> Migrate a Camunda 7 BPMN media processing workflow to AWS Step Functions with zero infrastructure to manage.

[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-blue?logo=typescript)](https://www.typescriptlang.org/)
[![CDK](https://img.shields.io/badge/AWS_CDK-v2.257-orange?logo=amazonaws)](https://docs.aws.amazon.com/cdk/v2/guide/)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-green?logo=nodedotjs)](https://nodejs.org/)
[![AWS SDK](https://img.shields.io/badge/AWS_SDK-v3.750-yellow?logo=amazonaws)](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/)
[![Jest](https://img.shields.io/badge/Jest-29.7-red?logo=jest)](https://jestjs.io/)
[![Coverage](https://img.shields.io/badge/Coverage-92%25-brightgreen)](./coverage/)
[![License](https://img.shields.io/badge/License-MIT--0-lightgrey)](./LICENSE)

---

## The Problem

Enterprise teams running Camunda BPM on self-hosted infrastructure face:

- **$1,500+/month** fixed costs for ECS/EKS cluster + RDS + Elasticsearch — even at zero load
- **Operational burden** of patching, scaling, and monitoring the Camunda engine
- **Java-only** external task workers limiting language choice
- **No native AWS integration** — every S3, DynamoDB, or EventBridge interaction requires custom glue code

This reference implementation shows how to migrate a real media processing workflow from Camunda 7 BPMN to AWS Step Functions, eliminating all self-managed infrastructure while preserving the same business logic.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│  BEFORE: Camunda BPM (Self-Hosted)                                      │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                         │
│  ┌──────────┐    ┌────────────────┐    ┌──────────────┐                │
│  │ S3 Event │───▶│ REST API Call   │───▶│ Camunda      │                │
│  │ (manual) │    │ to Engine       │    │ Engine       │                │
│  └──────────┘    └────────────────┘    │ (ECS/EKS)    │                │
│                                         └──────┬───────┘                │
│                                                │                        │
│                  ┌─────────────────────────────┼──────────────┐         │
│                  │                             │              │         │
│           ┌──────▼──────┐  ┌──────────▼──────┐  ┌────▼─────┐          │
│           │ Java Worker │  │ Java Worker     │  │ RDS      │          │
│           │ (extract)   │  │ (transcode)     │  │ (state)  │          │
│           └─────────────┘  └─────────────────┘  └──────────┘          │
│                                                                         │
│  Infrastructure: ECS Cluster + RDS PostgreSQL + Elasticsearch           │
│  Cost: ~$1,500+/month (fixed)                                           │
└─────────────────────────────────────────────────────────────────────────┘

                              ⬇️  Migration  ⬇️

┌─────────────────────────────────────────────────────────────────────────┐
│  AFTER: AWS Step Functions (Serverless)                                  │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                         │
│  ┌──────────┐    ┌─────────────┐    ┌──────┐    ┌────────────────┐    │
│  │ S3 Upload│───▶│ EventBridge │───▶│ SQS  │───▶│ Lambda:Ingest  │    │
│  └──────────┘    └─────────────┘    └──────┘    └───────┬────────┘    │
│                                                          │             │
│                                              ┌───────────▼──────────┐  │
│                                              │  Step Functions       │  │
│                                              │  State Machine        │  │
│                                              ├──────────────────────┤  │
│                                              │                      │  │
│  ┌──────────────────┐                        │  ┌────────────────┐ │  │
│  │ Lambda:          │◀───────────────────────┤  │ ExtractMedia   │ │  │
│  │ ExtractMediaInfo │                        │  │ Info (Task)    │ │  │
│  └──────────────────┘                        │  └───────┬────────┘ │  │
│                                              │          │          │  │
│                                              │  ┌───────▼────────┐ │  │
│                                              │  │ CheckMediaType │ │  │
│                                              │  │ (Choice)       │ │  │
│                                              │  └──┬─────────┬───┘ │  │
│  ┌──────────────────┐                        │     │         │     │  │
│  │ Lambda:          │◀───────────────────────┤─────┘         │     │  │
│  │ TranscodeVideo   │                        │               │     │  │
│  └──────────────────┘                        │  ┌────────────▼──┐  │  │
│  ┌──────────────────┐                        │  │ TranscodeAudio│  │  │
│  │ Lambda:          │◀───────────────────────┤──┤ (Task)        │  │  │
│  │ TranscodeAudio   │                        │  └───────────────┘  │  │
│  └──────────────────┘                        │                      │  │
│                                              └──────────────────────┘  │
│                                                                         │
│  State: DynamoDB │ Events: EventBridge │ Monitoring: CloudWatch + X-Ray │
│  Cost: Pay-per-state-transition (~$200/month at moderate load)          │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Construct Mapping

| Camunda BPMN Construct | Step Functions Equivalent | File |
|---|---|---|
| Start Event | S3 → EventBridge → SQS → Lambda → `StartExecution` | `ingest-listener.ts` |
| Service Task (external) | Task state → Lambda Invoke | `extract-media-info.ts`, `transcode-*.ts` |
| Exclusive Gateway (XOR) | Choice state | `CheckMediaType` in ASL |
| Error Boundary Event | `Catch` block on Task state | `Catch` arrays in ASL |
| Timer Boundary Event (PT2M) | `TimeoutSeconds: 120` | `ExtractMediaInfo` in ASL |
| End Event (success) | Succeed state | `WorkflowComplete` in ASL |
| Error End Event | Fail state | `ProcessingFailed` in ASL |

See [`camunda-construct-mapping.md`](./camunda-construct-mapping.md) for the complete mapping table.

---

## Installation

### Prerequisites

| Requirement | Minimum Version |
|---|---|
| Node.js | 18.x |
| AWS CDK CLI | 2.257.0 |
| AWS CLI | 2.x |
| TypeScript | 5.8 |

### Install

```bash
git clone https://github.com/aws-samples/sample-migrate-camunda-to-step-functions.git
cd sample-migrate-camunda-to-step-functions
npm install
```

---

## Quick Start

```bash
# Build TypeScript
npm run build

# Bootstrap CDK (first time only)
cdk bootstrap

# Deploy the stack
cdk deploy CamundaMediaProcessingStack

# Upload a file to trigger the workflow
aws s3 cp sample-video.mp4 s3://$(cdk output -o json | jq -r '.InputBucketName')/
```

---

## Configuration

### Environment Variables (Lambda Functions)

| Variable | Required | Description |
|---|---|---|
| `WORKFLOW_TABLE` | Yes | DynamoDB table name for workflow state |
| `EVENT_BUS_NAME` | Yes | EventBridge bus for workflow events |
| `STATE_MACHINE_ARN` | Yes | Step Functions state machine ARN (ingest only) |
| `OUTPUT_BUCKET` | Yes | S3 bucket for transcoded output |
| `MEDIACONVERT_ROLE_ARN` | Yes | IAM role ARN for MediaConvert (transcode only) |

All environment variables are automatically configured by the CDK stack. No manual configuration is needed for deployment.

### CDK Stack Configuration

The stack uses sensible defaults. Override via CDK context or environment:

```bash
cdk deploy --context prefix=MyCustomPrefix
```

---

## API Reference

### Step Functions Input Schema

```json
{
  "workflowId": "workflow-<uuid>",
  "inputBucket": "camunda-sfn-input-bucket",
  "inputKey": "uploads/video.mp4",
  "outputBucket": "camunda-sfn-output-bucket"
}
```

### EventBridge Events Published

| DetailType | Source | When |
|---|---|---|
| `Workflow Started` | `media.processing` | New file uploaded |
| `Workflow Completed` | `media.processing` | Transcoding succeeded |
| `Workflow Failed` | `media.processing` | Any step failed |

### DynamoDB Workflow Record Schema

| Attribute | Type | Description |
|---|---|---|
| `workflowId` (PK) | String | Unique workflow identifier |
| `status` | String | Current workflow status |
| `inputBucket` | String | Source S3 bucket |
| `inputKey` | String | Source S3 key |
| `mediaInfo` | Map | Extracted media metadata |
| `mediaConvertJobId` | String | MediaConvert job ID |
| `outputUri` | String | Transcoded output location |
| `errorMessage` | String | Error details (if failed) |
| `createdAt` | String | ISO 8601 timestamp |
| `updatedAt` | String | ISO 8601 timestamp |
| `completedAt` | String | ISO 8601 timestamp |

---

## Development

### Setup

```bash
npm install
npm run build
```

### Run Tests

```bash
# All tests with coverage
npm test

# Unit tests only
npm run test:unit

# Integration tests only
npm run test:integration
```

### Lint

```bash
npm run lint
```

### Project Structure

```
sample-migrate-camunda-to-step-functions/
├── media-processing.bpmn              # Camunda 7 BPMN (the "before")
├── media-processing.asl.json          # Step Functions ASL (the "after")
├── media-processing-stack.ts          # CDK v2 infrastructure
├── bin/
│   └── app.ts                         # CDK app entrypoint
├── stepfunctions-lambdas/
│   ├── shared/                        # Shared modules (DRY)
│   │   ├── types.ts                   # Type definitions
│   │   ├── errors.ts                  # Custom error classes
│   │   ├── logger.ts                  # Structured logging
│   │   ├── media-classifier.ts        # File type classification
│   │   ├── workflow-state.ts          # DynamoDB state management
│   │   └── index.ts                   # Barrel export
│   ├── ingest-listener.ts            # S3 event → Start execution
│   ├── extract-media-info.ts         # Extract file metadata
│   ├── transcode-video.ts            # Video transcoding via MediaConvert
│   ├── transcode-audio.ts            # Audio transcoding via MediaConvert
│   └── workflow-completion.ts         # Verify + publish completion
├── advanced-patterns/                  # Advanced migration patterns
│   ├── human-task-approval/           # Callback token pattern
│   ├── inclusive-gateway/             # OR-join workaround
│   ├── non-interrupting-reminder/     # EventBridge Scheduler pattern
│   └── saga-compensation/            # Saga rollback pattern
├── tests/
│   ├── unit/                          # Unit tests (mocked AWS)
│   └── integration/                   # End-to-end flow tests
├── camunda-construct-mapping.md       # Complete BPMN → ASL mapping table
├── DESIGN_PATTERNS.md                 # 12 design patterns catalog
├── package.json
├── tsconfig.json
├── jest.config.js
└── cdk.json
```

---

## AWS Well-Architected Alignment

| Pillar | Implementation |
|---|---|
| **Operational Excellence** | CloudWatch Logs + X-Ray tracing on state machine; structured logging in all Lambdas; EventBridge for observability |
| **Security** | KMS encryption at rest (S3, DynamoDB, SQS); least-privilege IAM; no hardcoded credentials; input validation |
| **Reliability** | SQS DLQ for failed ingestion; Retry + Catch in ASL; DynamoDB on-demand scaling; multi-AZ by default |
| **Performance** | SDK client reuse across invocations; MediaConvert endpoint caching; parallel I/O (Promise.all); SQS batch processing |
| **Cost Optimization** | Pay-per-use (no idle infrastructure); on-demand DynamoDB; Lambda right-sized at 256MB; S3 lifecycle-ready |
| **Sustainability** | Serverless = no over-provisioned compute; right-sized Lambda memory; efficient batch processing |

---

## IAM Permissions (Minimal Policy)

The CDK stack creates least-privilege roles automatically. For reference, the Lambda execution roles require:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:HeadObject"],
      "Resource": "arn:aws:s3:::${InputBucket}/*"
    },
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject"],
      "Resource": "arn:aws:s3:::${OutputBucket}/*"
    },
    {
      "Effect": "Allow",
      "Action": ["dynamodb:PutItem", "dynamodb:UpdateItem"],
      "Resource": "arn:aws:dynamodb:*:*:table/${WorkflowTable}"
    },
    {
      "Effect": "Allow",
      "Action": ["mediaconvert:CreateJob", "mediaconvert:GetJob", "mediaconvert:DescribeEndpoints"],
      "Resource": "*"
    },
    {
      "Effect": "Allow",
      "Action": ["events:PutEvents"],
      "Resource": "arn:aws:events:*:*:event-bus/${EventBus}"
    },
    {
      "Effect": "Allow",
      "Action": ["states:StartExecution"],
      "Resource": "arn:aws:states:*:*:stateMachine:${StateMachine}"
    },
    {
      "Effect": "Allow",
      "Action": ["iam:PassRole"],
      "Resource": "arn:aws:iam::*:role/${MediaConvertRole}",
      "Condition": {
        "StringEquals": { "iam:PassedToService": "mediaconvert.amazonaws.com" }
      }
    }
  ]
}
```

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Workflow stuck in STARTED | SQS message not reaching Lambda | Check DLQ for failed messages; verify EventBridge rule matches bucket name |
| `ExtractionFailed` error | S3 object doesn't exist or access denied | Verify file was uploaded; check Lambda role has `s3:HeadObject` on input bucket |
| `TranscodeFailed` error | MediaConvert endpoint unavailable | Verify region supports MediaConvert; check `DescribeEndpoints` permission |
| `ConfigurationError` | Missing environment variable | Redeploy CDK stack; verify all outputs are populated |
| Timeout on ExtractMediaInfo | File too large or S3 throttling | Increase `TimeoutSeconds` in ASL; check S3 request rate |
| MediaConvert job ERROR | Unsupported codec or corrupt file | Check MediaConvert job details in console; validate input file format |

---

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines.

---

## License

This project is licensed under the MIT-0 License. See [LICENSE](./LICENSE).

---

## Design Patterns

This implementation uses 12 design patterns. See [`DESIGN_PATTERNS.md`](./DESIGN_PATTERNS.md) for the full catalog with code examples.

| Pattern | Where | Why |
|---|---|---|
| Singleton | SDK client instantiation | Connection reuse across warm invocations |
| Strategy | Choice state → Transcode Lambdas | Route to correct transcoding algorithm |
| Repository | `shared/workflow-state.ts` | Abstract DynamoDB behind clean interface |
| Factory Method | `shared/errors.ts` | Produce correctly-named errors for ASL Catch |
| Facade | `shared/index.ts` barrel export | Single import point for shared modules |
| Observer | EventBridge events | Decouple workflow from downstream consumers |
| Circuit Breaker | ASL Retry + Catch | Exponential backoff → fail → error handler |
| Fail-Fast | Input validation | Reject invalid input before API calls |
| Idempotency Guard | DynamoDB conditional write | Prevent duplicate workflow records |
| Dead Letter Queue | SQS DLQ | Capture poison messages for investigation |
| Caching | MediaConvert endpoint | Eliminate redundant API calls on warm starts |
| Template Method | Transcode functions | Same skeleton, different job settings |

---

## Related

- [Conductor → Step Functions Reference](https://github.com/aws-samples/sample-migrate-netflix-conductor-to-step-functions) — Companion implementation for Netflix Conductor migration
- [Camunda Construct Mapping](./camunda-construct-mapping.md) — Complete BPMN-to-ASL mapping table
- [AWS Step Functions Developer Guide](https://docs.aws.amazon.com/step-functions/latest/dg/)
- [Camunda 7 External Task Pattern](https://docs.camunda.org/manual/7.20/user-guide/process-engine/external-tasks/)
