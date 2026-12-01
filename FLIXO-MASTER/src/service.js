import { randomUUID } from "node:crypto";
import { PILOT_CITY_IDS } from "./categories.js";
import { detectSafetyConcern } from "./safety.js";
import { createMemoryStore } from "./store.js";
import { validateServiceRequest } from "./validation.js";

/**
 * Customer-facing projection of a stored request. Exact addresses, access
 * notes, names, and contact details stay private until the customer consents
 * to sharing them with a chosen professional.
 */
export function toPublicView(record) {
  const location = { city: record.location.city, district: record.location.district };
  return {
    id: record.id,
    status: record.status,
    serviceCategory: record.serviceCategory,
    description: record.description,
    location,
    preferredTime: record.preferredTime,
    hasContactDetails: Boolean(record.contactMethod),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export class ServiceRequestService {
  #store;
  #now;
  #idFactory;
  #supportedCities;

  constructor({
    store = createMemoryStore(),
    now = () => new Date(),
    idFactory = () => randomUUID(),
    supportedCities = PILOT_CITY_IDS,
  } = {}) {
    this.#store = store;
    this.#now = now;
    this.#idFactory = idFactory;
    this.#supportedCities = supportedCities;
  }

  /**
   * Validates, triages, and stores a new customer service request.
   * @param {unknown} input Raw payload from the customer form.
   * @throws {import("./validation.js").ValidationError} When validation fails.
   */
  createRequest(input) {
    const now = this.#now();
    const value = validateServiceRequest(input, { now, supportedCities: this.#supportedCities });
    const safety = detectSafetyConcern(value.description, {
      serviceCategory: value.serviceCategory,
    });
    const record = {
      id: this.#idFactory(),
      status: "submitted",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      ...value,
      safety,
    };
    this.#store.save(record);
    return { record, request: toPublicView(record), safety };
  }

  getRequest(id) {
    return this.#store.get(id);
  }
}
