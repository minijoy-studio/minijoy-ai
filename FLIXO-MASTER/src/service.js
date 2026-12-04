import { randomUUID } from "node:crypto";
import { PILOT_CITY_IDS } from "./categories.js";
import { detectSafetyConcern } from "./safety.js";
import { createMemoryStore } from "./store.js";
import { createAccessToken, hashAccessToken, verifyAccessToken } from "./tokens.js";
import { validateServiceRequest } from "./validation.js";

export const REQUEST_STATUS = Object.freeze({
  SUBMITTED: "submitted",
  IN_REVIEW: "in_review",
  MATCHED: "matched",
  SCHEDULED: "scheduled",
  CANCELLED: "cancelled",
  CLOSED: "closed",
});

const CUSTOMER_CANCELLABLE = new Set([REQUEST_STATUS.SUBMITTED, REQUEST_STATUS.IN_REVIEW]);

export class RequestStateError extends Error {
  constructor(message) {
    super(message);
    this.name = "RequestStateError";
    this.code = "INVALID_STATE";
  }
}

/**
 * Customer-facing projection of a stored request. Exact addresses, access
 * notes, names, contact details, and the access token hash stay private.
 */
export function toPublicView(record) {
  return {
    id: record.id,
    status: record.status,
    serviceCategory: record.serviceCategory,
    description: record.description,
    location: { city: record.location.city, district: record.location.district },
    preferredTime: record.preferredTime,
    hasContactDetails: Boolean(record.contactMethod),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    cancelledAt: record.cancelledAt ?? null,
  };
}

export class ServiceRequestService {
  #store;
  #now;
  #idFactory;
  #tokenFactory;
  #supportedCities;

  constructor({
    store = createMemoryStore(),
    now = () => new Date(),
    idFactory = () => randomUUID(),
    tokenFactory = createAccessToken,
    supportedCities = PILOT_CITY_IDS,
  } = {}) {
    this.#store = store;
    this.#now = now;
    this.#idFactory = idFactory;
    this.#tokenFactory = tokenFactory;
    this.#supportedCities = supportedCities;
  }

  /**
   * Validates, triages, and stores a new customer service request.
   * The plaintext access token is returned once and never stored.
   *
   * @param {unknown} input Raw payload from the customer form.
   * @throws {import("./validation.js").ValidationError} When validation fails.
   */
  createRequest(input) {
    const now = this.#now();
    const value = validateServiceRequest(input, { now, supportedCities: this.#supportedCities });
    const safety = detectSafetyConcern(value.description, {
      serviceCategory: value.serviceCategory,
    });
    const accessToken = this.#tokenFactory();
    const record = {
      id: this.#idFactory(),
      status: REQUEST_STATUS.SUBMITTED,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      accessTokenHash: hashAccessToken(accessToken),
      ...value,
      safety,
    };
    this.#store.save(record);
    return { record, request: toPublicView(record), safety, accessToken };
  }

  /** Internal lookup without access control. Never expose this through HTTP. */
  getRequest(id) {
    return this.#store.get(id);
  }

  /** Readiness probe: throws when the backing store cannot be read. */
  countRequests() {
    return this.#store.all().length;
  }

  /**
   * Returns the record only when the presented token matches its stored hash.
   * Unknown ids and wrong tokens are indistinguishable to callers.
   */
  getRequestWithAccess(id, token) {
    const record = this.#store.get(id);
    if (!record || !verifyAccessToken(token, record.accessTokenHash)) return null;
    return record;
  }

  /**
   * Customer-initiated cancellation. Idempotent for already-cancelled requests.
   * @throws {RequestStateError} When the request has moved past customer control.
   */
  cancelRequest(id, token) {
    const record = this.getRequestWithAccess(id, token);
    if (!record) return null;

    if (record.status === REQUEST_STATUS.CANCELLED) {
      return { record, request: toPublicView(record) };
    }
    if (!CUSTOMER_CANCELLABLE.has(record.status)) {
      throw new RequestStateError(
        `A request with status "${record.status}" can no longer be cancelled by the customer.`,
      );
    }

    const cancelledAt = this.#now().toISOString();
    const updated = { ...record, status: REQUEST_STATUS.CANCELLED, cancelledAt, updatedAt: cancelledAt };
    this.#store.save(updated);
    return { record: updated, request: toPublicView(updated) };
  }
}
