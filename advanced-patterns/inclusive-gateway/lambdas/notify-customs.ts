import { Handler } from 'aws-lambda';

interface NotifyCustomsInput {
  orderId: string;
  shippingCountry: string;
  declaredValue: number;
}

interface NotifyCustomsOutput {
  notified: boolean;
  customsReference: string;
  shippingCountry: string;
}

/**
 * Notify Customs — Conditional branch in Inclusive Gateway
 *
 * Only executes for international orders (isInternational == true).
 * In Camunda, the inclusive gateway handles this condition.
 * In Step Functions, a Choice state inside the Parallel branch
 * routes here only when the condition is met.
 */
export const handler: Handler<NotifyCustomsInput, NotifyCustomsOutput> = async (event) => {
  const { orderId, shippingCountry, declaredValue } = event;

  console.log(`International order ${orderId}: shipping to ${shippingCountry}, declared value $${declaredValue}`);

  // In production: call customs API, generate shipping documents
  const customsReference = `CUS-${Date.now()}`;

  return {
    notified: true,
    customsReference,
    shippingCountry,
  };
};
