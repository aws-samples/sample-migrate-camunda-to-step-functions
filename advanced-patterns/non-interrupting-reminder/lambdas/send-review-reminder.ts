import { Handler } from 'aws-lambda';

interface ReminderInput {
  documentId: string;
  reviewer: string;
  reminderNumber: number;
  message: string;
}

/**
 * Send Review Reminder — Runs in the "reminder branch" of the Parallel state
 *
 * Camunda equivalent: Service task triggered by non-interrupting timer
 * boundary event (R3/PT1H = repeat 3 times, every 1 hour).
 *
 * In Camunda, this is elegant:
 *   - Timer fires → sends reminder → task continues uninterrupted
 *   - Timer fires again after another hour → sends another reminder
 *   - When the user completes the task, the timer stops automatically
 *
 * In Step Functions, we simulate this with a Parallel state:
 *   - Branch 1: The actual task (waitForTaskToken)
 *   - Branch 2: Wait → Remind → Wait → Remind → Wait → Remind → Wait forever
 *   - When Branch 1 completes, the Parallel state completes, canceling Branch 2
 *
 * Limitation: The number of reminders must be hardcoded in the ASL
 * (3 reminders in this example). Camunda's repeating timer is more flexible.
 * For dynamic repeat counts, use a Map state or child execution.
 */
export const handler: Handler<ReminderInput, void> = async (event) => {
  const { documentId, reviewer, reminderNumber, message } = event;

  // In production, send via SES, SNS, Slack, or Teams
  console.log(`[Reminder ${reminderNumber}] Document ${documentId} — ${reviewer}: ${message}`);

  // Example: Send via SNS
  // await snsClient.send(new PublishCommand({
  //   TopicArn: process.env.NOTIFICATIONS_TOPIC,
  //   Subject: `Review Reminder #${reminderNumber}: ${documentId}`,
  //   Message: message,
  // }));
};
