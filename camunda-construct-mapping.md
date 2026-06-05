# Camunda BPMN 2.0 → AWS Step Functions Construct Mapping

This document maps Camunda BPM constructs to their AWS Step Functions equivalents.
Used in both the blog post and as the specification for the workflow-migrator Camunda parser.

---

## Core Construct Mapping

| Camunda BPMN Construct | Step Functions Equivalent | Notes |
|---|---|---|
| **Start Event** | (implicit — `StartAt` field) | Step Functions starts at the first state; no explicit start node |
| **End Event** | Succeed state | Terminal state indicating successful completion |
| **Error End Event** | Fail state | Terminal state with Error and Cause fields |
| **Service Task** (external) | Task state (Lambda Invoke) | External task workers → Lambda functions |
| **Service Task** (Java delegate) | Task state (Lambda Invoke) | Java delegate logic moves to Lambda |
| **Send Task** | Task state (SNS/SQS integration) | Use native SDK integration instead of custom code |
| **Receive Task** | Task state with `.waitForTaskToken` | Callback pattern for async operations |
| **User Task** | Task state with `.waitForTaskToken` + API | Human approval via callback token |
| **Script Task** | Task state (Lambda) or Pass state | Inline scripts → Lambda; simple transforms → Pass with ResultPath |
| **Exclusive Gateway** (XOR) | Choice state | Condition expressions → Choice rules |
| **Parallel Gateway** (AND) | Parallel state | Fork/join → Parallel branches |
| **Inclusive Gateway** (OR) | Parallel + Choice combination | No direct equivalent; use Parallel with conditional branches |
| **Event-Based Gateway** | Choice state + Wait states | Route based on which event arrives first |
| **Sub-Process** (embedded) | Nested states in same machine | Flatten into the parent state machine |
| **Sub-Process** (call activity) | Task state (StartExecution.sync) | Invoke a separate state machine |
| **Timer Event** (intermediate) | Wait state | `Seconds`, `Timestamp`, or `SecondsPath` |
| **Timer Event** (boundary, interrupting) | Wait state in Parallel branch | Race pattern: task vs. timeout |
| **Timer Event** (start, scheduled) | EventBridge Scheduler → StartExecution | Cron/rate triggers external to the state machine |
| **Message Event** (intermediate catch) | Task state with `.waitForTaskToken` | Wait for external signal via callback |
| **Message Event** (intermediate throw) | Task state (SNS/SQS/EventBridge) | Publish message to downstream |
| **Signal Event** | EventBridge PutEvents | Broadcast to multiple listeners |
| **Error Boundary Event** (interrupting) | Catch block on Task state | `Catch` with `ErrorEquals` |
| **Error Boundary Event** (non-interrupting) | Parallel state (task + error monitor) | No direct equivalent; simulate with parallel branch |
| **Compensation Event** | Step Functions doesn't have native compensation | Implement manually with cleanup states |
| **Multi-Instance** (sequential) | Map state (MaxConcurrency: 1) | Process items one at a time |
| **Multi-Instance** (parallel) | Map state (MaxConcurrency: 0) | Process all items in parallel |
| **Loop** (while/until) | Choice state + loop-back pattern | Choice evaluates condition, routes back to earlier state |
| **Terminate End Event** | Fail state | Immediately terminates execution |
| **Conditional Flow** | Choice state rules | `${condition}` → Choice rule with Variable/StringEquals |

---

## Expression Mapping

| Camunda Expression | Step Functions Equivalent | Example |
|---|---|---|
| `${variableName}` | `$.variableName` (JsonPath) | `${mediaType}` → `$.mediaType` |
| `${execution.getVariable('x')}` | `$.x` | Direct JsonPath reference |
| `${task.output.field}` | `$.taskOutput.field` (via ResultPath) | Use ResultPath to place task output |
| `#{bean.method()}` | Not supported | Move logic to Lambda function |
| FEEL expressions (Camunda 8) | Not supported in ASL | Move to Lambda or use Intrinsic Functions |

---

## Data Flow Comparison

| Concept | Camunda | Step Functions |
|---|---|---|
| **Variable scope** | Process-level (global) | Explicit per-state (InputPath/OutputPath/ResultPath) |
| **Passing data between tasks** | Automatic (shared process variables) | Explicit (state output → next state input via JsonPath) |
| **Filtering input** | Input mapping in BPMN | `InputPath` or `Parameters` with JsonPath |
| **Filtering output** | Output mapping in BPMN | `OutputPath` and `ResultPath` |
| **Transforming data** | Script tasks or listeners | `Parameters` with Intrinsic Functions or Pass state |
| **Payload size limit** | Unlimited (stored in DB) | 256KB per state transition |

---

## Error Handling Comparison

| Concept | Camunda | Step Functions |
|---|---|---|
| **Catch errors** | Error Boundary Event on task | `Catch` block on Task state |
| **Retry on failure** | Retry in external task client | `Retry` block with backoff config |
| **Error propagation** | Error thrown up to parent process | Error propagates to Catch or fails execution |
| **Compensation** | Compensation handler + boundary event | Manual: add cleanup states in Catch path |
| **Timeout** | Timer boundary event (interrupting) | `TimeoutSeconds` on Task state |
| **Dead letter** | Incident management in Cockpit | CloudWatch Logs + DLQ on SQS trigger |

---

## Deployment & Operations Comparison

| Aspect | Camunda (Self-Hosted) | AWS Step Functions |
|---|---|---|
| **Infrastructure** | ECS/EKS cluster + RDS + Elasticsearch | Fully managed (zero infrastructure) |
| **Scaling** | Manual (configure cluster size) | Automatic |
| **Monitoring** | Camunda Cockpit + custom dashboards | CloudWatch + X-Ray (native) |
| **Versioning** | Deploy new BPMN version | Publish new version + alias |
| **Cost model** | Fixed (EC2/ECS + RDS always running) | Pay-per-state-transition |
| **Typical monthly cost** | $1,500+ (small deployment) | $200+ (usage-based) |

---

## Migration Patterns by Construct

### Pattern 1: Service Task → Lambda Task

**Camunda (BPMN):**
```xml
<bpmn:serviceTask id="Task_ExtractInfo" name="Extract Media Info"
                  camunda:type="external" camunda:topic="extract-media-info">
</bpmn:serviceTask>
```

**Step Functions (ASL):**
```json
{
  "ExtractMediaInfo": {
    "Type": "Task",
    "Resource": "arn:aws:lambda:${AWS::Region}:${AWS::AccountId}:function:extract-media-info",
    "Retry": [{ "ErrorEquals": ["States.ALL"], "IntervalSeconds": 2, "MaxAttempts": 3, "BackoffRate": 2 }],
    "Catch": [{ "ErrorEquals": ["States.ALL"], "Next": "HandleError", "ResultPath": "$.error" }],
    "Next": "NextState"
  }
}
```

### Pattern 2: Exclusive Gateway → Choice State

**Camunda (BPMN):**
```xml
<bpmn:exclusiveGateway id="Gateway_MediaType" name="Video or Audio?" />
<bpmn:sequenceFlow id="Flow_Video" sourceRef="Gateway_MediaType" targetRef="Task_TranscodeVideo">
  <bpmn:conditionExpression>${mediaType == 'video'}</bpmn:conditionExpression>
</bpmn:sequenceFlow>
<bpmn:sequenceFlow id="Flow_Audio" sourceRef="Gateway_MediaType" targetRef="Task_TranscodeAudio">
  <bpmn:conditionExpression>${mediaType == 'audio'}</bpmn:conditionExpression>
</bpmn:sequenceFlow>
```

**Step Functions (ASL):**
```json
{
  "CheckMediaType": {
    "Type": "Choice",
    "Choices": [
      { "Variable": "$.mediaType", "StringEquals": "video", "Next": "TranscodeVideo" },
      { "Variable": "$.mediaType", "StringEquals": "audio", "Next": "TranscodeAudio" }
    ],
    "Default": "HandleUnknownType"
  }
}
```

### Pattern 3: Error Boundary Event → Catch Block

**Camunda (BPMN):**
```xml
<bpmn:boundaryEvent id="BoundaryEvent_Error" attachedToRef="Task_Transcode">
  <bpmn:errorEventDefinition errorRef="Error_TranscodeFailed" />
  <bpmn:outgoing>Flow_ToErrorHandler</bpmn:outgoing>
</bpmn:boundaryEvent>
```

**Step Functions (ASL):**
```json
{
  "TranscodeVideo": {
    "Type": "Task",
    "Resource": "arn:aws:lambda:...:function:transcode-video",
    "Catch": [{
      "ErrorEquals": ["TranscodeFailed"],
      "Next": "HandleTranscodeError",
      "ResultPath": "$.error"
    }],
    "Next": "CompleteWorkflow"
  }
}
```

### Pattern 4: Parallel Gateway → Parallel State

**Camunda (BPMN):**
```xml
<bpmn:parallelGateway id="Gateway_Fork" />
<!-- Multiple outgoing flows execute in parallel -->
<bpmn:parallelGateway id="Gateway_Join" />
<!-- Waits for all branches to complete -->
```

**Step Functions (ASL):**
```json
{
  "ProcessInParallel": {
    "Type": "Parallel",
    "Branches": [
      { "StartAt": "Branch1Task", "States": { "Branch1Task": { "Type": "Task", "Resource": "...", "End": true } } },
      { "StartAt": "Branch2Task", "States": { "Branch2Task": { "Type": "Task", "Resource": "...", "End": true } } }
    ],
    "Next": "AfterParallel"
  }
}
```

### Pattern 5: Timer Event → Wait State

**Camunda (BPMN):**
```xml
<bpmn:intermediateCatchEvent id="Timer_Wait30s">
  <bpmn:timerEventDefinition>
    <bpmn:timeDuration>PT30S</bpmn:timeDuration>
  </bpmn:timerEventDefinition>
</bpmn:intermediateCatchEvent>
```

**Step Functions (ASL):**
```json
{
  "Wait30Seconds": {
    "Type": "Wait",
    "Seconds": 30,
    "Next": "NextState"
  }
}
```

---

## Constructs With No Direct Equivalent

| Camunda Construct | Recommended Step Functions Approach |
|---|---|
| **Compensation** | Add explicit cleanup/rollback states in Catch paths |
| **Non-interrupting boundary events** | Use Parallel state with a monitoring branch |
| **Inclusive Gateway (OR)** | Parallel state + Choice in each branch to skip if condition not met |
| **FEEL expressions** | Move complex logic to Lambda; use Intrinsic Functions for simple transforms |
| **Process variables (global scope)** | Pass full context object through states; use ResultPath to accumulate |
| **Camunda Cockpit (monitoring)** | CloudWatch dashboards + X-Ray tracing + Step Functions console |
| **Camunda Forms (user tasks)** | API Gateway + frontend + `.waitForTaskToken` callback pattern |
| **Multi-tenancy** | Separate state machines per tenant, or tenant ID in execution input |

---

## Step Functions Limitations to Consider

| Limitation | Impact | Mitigation |
|---|---|---|
| 256KB payload per state | Can't pass large data between states | Store in S3, pass reference |
| 25,000 execution history events | Long-running workflows may hit limit | Use child executions for long processes |
| No built-in human task UI | Camunda has Tasklist; Step Functions doesn't | Build custom UI with callback tokens |
| No visual BPMN modeling for business users | Camunda Modeler is business-user friendly | Workflow Studio is developer-focused |
| Express workflows: 5 min max | Short-running only | Use Standard workflows for longer processes |
