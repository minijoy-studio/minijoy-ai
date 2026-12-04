/**
 * Registry of every action that has an effect outside this process.
 *
 * Two effect classes are recognised:
 *   - "money"    : moves or commits funds, or changes what customers are charged.
 *   - "external" : reaches a person or a public channel outside the system.
 *
 * Both classes require human approval. Anything not listed here is refused,
 * so the gate fails closed when a new capability is added without a decision.
 */

export const MONEY = "money";
export const EXTERNAL = "external";

export const ACTION_KINDS = Object.freeze({
  "payment.charge": Object.freeze({ effect: MONEY, amountRequired: true, provider: "chargeCustomer" }),
  "payment.refund": Object.freeze({ effect: MONEY, amountRequired: true, provider: "issueRefund" }),
  "provider.purchase": Object.freeze({ effect: MONEY, amountRequired: true, provider: "purchaseCredits" }),
  "pricing.change": Object.freeze({ effect: MONEY, amountRequired: false, provider: "changePrice" }),
  "external.send_message": Object.freeze({ effect: EXTERNAL, amountRequired: false, provider: "sendMessage" }),
  "external.publish": Object.freeze({ effect: EXTERNAL, amountRequired: false, provider: "publish" }),
  "external.contact_prospect": Object.freeze({ effect: EXTERNAL, amountRequired: false, provider: "contactProspect" }),
});

export function actionSpec(kind) {
  return Object.hasOwn(ACTION_KINDS, kind) ? ACTION_KINDS[kind] : undefined;
}
