/**
 * Provider adapters for actions that leave this process.
 *
 * This module deliberately contains no network, process or filesystem access.
 * The real transport (HTTP client, payment SDK, mail sender) is injected at
 * composition time, which keeps credentials out of this package and makes the
 * whole effect surface fakeable in tests.
 */

const PROVIDER_NAMES = Object.freeze([
  "chargeCustomer",
  "issueRefund",
  "purchaseCredits",
  "changePrice",
  "sendMessage",
  "publish",
  "contactProspect",
]);

export function createProviders(transport) {
  if (typeof transport !== "function") {
    throw new TypeError("createProviders requires a transport function");
  }
  const providers = {};
  for (const name of PROVIDER_NAMES) {
    providers[name] = (payload) => transport({ provider: name, payload });
  }
  return Object.freeze(providers);
}

export { PROVIDER_NAMES };
