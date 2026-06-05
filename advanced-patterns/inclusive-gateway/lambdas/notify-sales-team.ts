import { Handler } from 'aws-lambda';

interface NotifySalesInput {
  orderId: string;
  orderTotal: number;
  customerName: string;
}

interface NotifySalesOutput {
  notified: boolean;
  channel: string;
  message: string;
}

/**
 * Notify Sales Team — Conditional branch in Inclusive Gateway
 *
 * In Camunda, this task only executes when the inclusive gateway's
 * condition (${orderTotal > 1000}) evaluates to true. The engine
 * handles the conditional activation automatically.
 *
 * In Step Functions, the Parallel state always runs all branches.
 * The condition check happens INSIDE the branch via a Choice state:
 *   CheckHighValue (Choice) → condition met → NotifySalesTeam (this Lambda)
 *                           → condition not met → SkipSalesNotification (Pass)
 *
 * The Skip path (Pass state) completes instantly, so the Parallel state
 * doesn't wait for it — achieving the same effect as Camunda's
 * "only wait for active branches."
 */
export const handler: Handler<NotifySalesInput, NotifySalesOutput> = async (event) => {
  const { orderId, orderTotal, customerName } = event;

  console.log(`High-value order alert: ${orderId} ($${orderTotal}) from ${customerName}`);

  // In production: send to Slack, SNS, or sales CRM
  // await snsClient.send(new PublishCommand({ TopicArn: SALES_TOPIC, Message: ... }));

  return {
    notified: true,
    channel: 'sales-team-slack',
    message: `High-value order ${orderId}: $${orderTotal} from ${customerName}`,
  };
};
