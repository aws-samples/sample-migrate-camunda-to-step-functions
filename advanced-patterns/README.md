# Advanced Migration Patterns

These standalone examples demonstrate how to handle Camunda capabilities that don't have direct Step Functions equivalents. Each pattern includes:

- The original Camunda BPMN approach
- The Step Functions workaround
- A deployable ASL definition
- Supporting Lambda functions

## Patterns

| Pattern | Camunda Feature | Step Functions Approach |
|---|---|---|
| [Saga Compensation](./saga-compensation/) | Compensation boundary events | Explicit rollback states in Catch paths |
| [Human Task Approval](./human-task-approval/) | User Tasks + Tasklist | `.waitForTaskToken` + API Gateway callback |
| [Non-Interrupting Reminder](./non-interrupting-reminder/) | Non-interrupting timer boundary event | Parallel state with reminder branch |

## When to Use These Patterns

- **Saga Compensation:** Any workflow where a later step can fail and earlier steps need to be "undone" (e.g., payment processing, order fulfillment, multi-service provisioning)
- **Human Task Approval:** Workflows requiring human decision points (e.g., expense approval, content moderation, exception handling)
- **Non-Interrupting Reminder:** Long-running tasks where you want to send notifications without canceling the task (e.g., SLA warnings, escalation emails)
