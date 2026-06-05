# Design Patterns Used

This document catalogs the design patterns applied in this reference implementation, explaining why each was chosen and where it appears.

---

## 1. Singleton Pattern (Module-Level Instances)

**Where:** All Lambda handlers — SDK client instantiation

**Why:** AWS SDK clients are expensive to create (TCP connection setup, credential resolution). By instantiating them at module scope, they persist across warm Lambda invocations, reusing connections.

```typescript
// stepfunctions-lambdas/extract-media-info.ts
const s3Client = new S3Client({});  // Created once, reused across invocations
```

**Benefit:** ~100-200ms saved per warm invocation by avoiding client re-creation.

---

## 2. Strategy Pattern

**Where:** Media classification and transcoding path selection

**Why:** The workflow routes to different transcoding strategies (video vs. audio) based on the media type. The Choice state in ASL acts as the strategy selector, and each Lambda implements a specific transcoding strategy.

```
CheckMediaType (Choice) → TranscodeVideo (Strategy A)
                        → TranscodeAudio (Strategy B)
                        → HandleUnsupported (Default)
```

**In Camunda:** This was the Exclusive Gateway pattern. In Step Functions, it maps to the Choice state selecting the appropriate Task state.

---

## 3. Template Method Pattern

**Where:** Transcode Lambda functions (`transcode-video.ts`, `transcode-audio.ts`)

**Why:** Both transcode functions follow the same algorithmic skeleton:
1. Validate configuration
2. Get MediaConvert endpoint
3. Build job settings (varies by media type)
4. Submit job
5. Update workflow state

The job settings construction is the "hook method" that varies between video and audio.

---

## 4. Repository Pattern

**Where:** `shared/workflow-state.ts`

**Why:** Abstracts DynamoDB operations behind a clean interface (`updateWorkflowStatus`, `recordWorkflowFailure`, `createWorkflowRecord`). Lambda handlers don't know about DynamoDB internals — they call repository methods.

```typescript
// Handlers use the abstraction:
await updateWorkflowStatus(workflowId, WorkflowStatus.COMPLETED, { outputUri });

// Not the implementation:
await dynamoClient.send(new UpdateCommand({ TableName: ..., Key: ..., ... }));
```

**Benefit:** If we switch from DynamoDB to another store, only `workflow-state.ts` changes.

---

## 5. Factory Method Pattern

**Where:** Custom error classes (`shared/errors.ts`)

**Why:** Each error class produces a correctly-named Error instance that Step Functions can match in Catch blocks. The factory encapsulates the `name` assignment that Step Functions uses for error routing.

```typescript
throw new ExtractionFailedError('S3 object not found');
// Produces: { name: 'ExtractionFailed', message: 'S3 object not found' }
// Matched by ASL: "ErrorEquals": ["ExtractionFailed"]
```

---

## 6. Facade Pattern

**Where:** `shared/index.ts` (barrel export)

**Why:** Provides a single import point for all shared utilities, hiding the internal module structure from consumers.

```typescript
// Clean single import instead of 4 separate imports
import { WorkflowStatus, TranscodeInput, TranscodeFailedError, ConfigurationError } from './shared';
```

---

## 7. Observer Pattern (Event-Driven)

**Where:** EventBridge integration throughout the workflow

**Why:** The workflow publishes events (`Workflow Started`, `Workflow Completed`, `Workflow Failed`) without knowing who consumes them. Downstream systems (dashboards, alerting, analytics) subscribe independently.

```
Lambda → EventBridge → [CloudWatch Alarm]
                     → [SNS Notification]
                     → [Analytics Pipeline]
```

**In Camunda:** This replaces Camunda's built-in history event listeners and Cockpit subscriptions.

---

## 8. Circuit Breaker Pattern (via ASL Retry)

**Where:** Step Functions ASL Retry blocks

**Why:** Each Task state has retry configuration with exponential backoff. After max attempts, the circuit "opens" and routes to the error handler via Catch.

```json
"Retry": [{
  "ErrorEquals": ["States.TaskFailed"],
  "IntervalSeconds": 5,
  "MaxAttempts": 2,
  "BackoffRate": 2
}]
```

**Progression:** 5s → 10s → fail (circuit opens → Catch → HandleError)

---

## 9. Fail-Fast Pattern

**Where:** Input validation at the top of every handler

**Why:** Validates required inputs and environment variables before making any API calls. Prevents partial execution and wasted compute.

```typescript
if (!workflowId || !inputBucket || !inputKey) {
  throw new ExtractionFailedError('Missing required input...');
}
```

---

## 10. Idempotency Guard

**Where:** `createWorkflowRecord` in `workflow-state.ts`

**Why:** Uses DynamoDB conditional write (`attribute_not_exists(workflowId)`) to prevent duplicate workflow records if the same SQS message is processed twice.

```typescript
await dynamoClient.send(new PutCommand({
  ...
  ConditionExpression: 'attribute_not_exists(workflowId)',
}));
```

---

## 11. Dead Letter Queue Pattern

**Where:** CDK stack — SQS DLQ configuration

**Why:** Messages that fail processing 3 times are moved to a DLQ for investigation rather than being lost or retried indefinitely.

```typescript
deadLetterQueue: { queue: dlq, maxReceiveCount: 3 }
```

---

## 12. Caching Pattern

**Where:** `transcode-video.ts` and `transcode-audio.ts` — MediaConvert endpoint caching

**Why:** The `DescribeEndpoints` API returns a regional endpoint that rarely changes. Caching it in a module-level variable eliminates a ~200ms API call on every warm invocation.

```typescript
let cachedEndpoint: string | undefined;

async function getMediaConvertEndpoint(): Promise<string> {
  if (cachedEndpoint) return cachedEndpoint;
  // ... fetch and cache
}
```

**Exposed for testing:** `resetEndpointCache()` allows tests to clear the cache between runs.
