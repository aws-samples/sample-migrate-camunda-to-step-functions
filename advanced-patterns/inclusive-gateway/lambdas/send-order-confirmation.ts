import { Handler } from 'aws-lambda';

interface ConfirmationInput {
  orderId: string;
  customerEmail: string;
  orderTotal: number;
}

interface ConfirmationOutput {
  sent: boolean;
  recipient: string;
  orderId: string;
}

/**
 * Send Order Confirmation — Default branch (always executes)
 *
 * This is the "default" path in the inclusive gateway — it runs
 * for every order regardless of conditions. In the Step Functions
 * Parallel state, this branch has no Choice gate — it always executes.
 */
export const handler: Handler<ConfirmationInput, ConfirmationOutput> = async (event) => {
  const { orderId, customerEmail, orderTotal } = event;

  console.log(`Sending confirmation for order ${orderId} ($${orderTotal}) to ${customerEmail}`);

  // In production: send via SES
  // await sesClient.send(new SendEmailCommand({ ... }));

  return {
    sent: true,
    recipient: customerEmail,
    orderId,
  };
};
