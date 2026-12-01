import {
  CATEGORY_IDS,
  CONTACT_TYPES,
  PILOT_CITY_IDS,
  TIME_FLEXIBILITY,
} from "./categories.js";

export const LIMITS = Object.freeze({
  descriptionMin: 20,
  descriptionMax: 2000,
  districtMin: 2,
  districtMax: 80,
  addressMin: 5,
  addressMax: 200,
  accessNotesMax: 500,
  customerNameMin: 2,
  customerNameMax: 120,
  contactValueMax: 254,
  minLeadTimeMs: 2 * 60 * 60 * 1000,
  maxLeadTimeMs: 60 * 24 * 60 * 60 * 1000,
});

const REQUEST_KEYS = Object.freeze([
  "serviceCategory",
  "description",
  "location",
  "preferredTime",
  "contactMethod",
  "customerName",
  "consentToShareContact",
]);
const LOCATION_KEYS = Object.freeze(["city", "district", "addressLine", "accessNotes"]);
const PREFERRED_TIME_KEYS = Object.freeze(["startAt", "flexibility"]);
const CONTACT_KEYS = Object.freeze(["type", "value"]);

const ISO_WITH_OFFSET =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;
const PHONE = /^\+?\d{7,15}$/;
const TELEGRAM = /^@?[A-Za-z0-9_]{5,32}$/;

export class ValidationError extends Error {
  constructor(fields) {
    super("The service request contains invalid or missing fields.");
    this.name = "ValidationError";
    this.code = "VALIDATION_ERROR";
    this.fields = fields;
  }
}

function isPlainObject(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function parseIsoWithOffset(text) {
  const match = ISO_WITH_OFFSET.exec(text);
  if (!match) return null;
  const [, year, month, day, hour, minute, second = "0"] = match;
  const calendar = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const isRealDate =
    calendar.getUTCFullYear() === Number(year) &&
    calendar.getUTCMonth() === Number(month) - 1 &&
    calendar.getUTCDate() === Number(day);
  if (!isRealDate || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  const timestamp = Date.parse(text);
  return Number.isNaN(timestamp) ? null : timestamp;
}

function normalizeText(value) {
  return value.replace(/\s+/g, " ").trim();
}

function addUnknownKeys(object, allowedKeys, prefix, add) {
  for (const key of Object.keys(object)) {
    if (!allowedKeys.includes(key)) {
      add(prefix ? `${prefix}.${key}` : key, "unknown_field", "Field is not supported.");
    }
  }
}

function validateLocation(input, supportedCities, add, value) {
  if (!isPlainObject(input)) {
    add("location", "invalid_type", "Location must be an object.");
    return;
  }
  addUnknownKeys(input, LOCATION_KEYS, "location", add);

  if (typeof input.city !== "string") {
    add("location.city", "invalid_type", "City is required and must be text.");
  } else {
    const city = normalizeText(input.city).toLowerCase();
    if (!supportedCities.includes(city)) {
      add(
        "location.city",
        "unsupported_city",
        `City is outside the current service area. Supported cities: ${supportedCities.join(", ")}.`,
      );
    } else {
      value.location.city = city;
    }
  }

  if (typeof input.district !== "string") {
    add("location.district", "invalid_type", "District or area is required and must be text.");
  } else {
    const district = normalizeText(input.district);
    if (district.length < LIMITS.districtMin || district.length > LIMITS.districtMax) {
      add(
        "location.district",
        "invalid_length",
        `District or area must be between ${LIMITS.districtMin} and ${LIMITS.districtMax} characters.`,
      );
    } else {
      value.location.district = district;
    }
  }

  if (input.addressLine !== undefined) {
    if (typeof input.addressLine !== "string") {
      add("location.addressLine", "invalid_type", "Address line must be text.");
    } else {
      const addressLine = normalizeText(input.addressLine);
      if (addressLine.length < LIMITS.addressMin || addressLine.length > LIMITS.addressMax) {
        add(
          "location.addressLine",
          "invalid_length",
          `Address line must be between ${LIMITS.addressMin} and ${LIMITS.addressMax} characters.`,
        );
      } else {
        value.location.addressLine = addressLine;
      }
    }
  }

  if (input.accessNotes !== undefined) {
    if (typeof input.accessNotes !== "string") {
      add("location.accessNotes", "invalid_type", "Access notes must be text.");
    } else {
      const accessNotes = normalizeText(input.accessNotes);
      if (accessNotes.length > LIMITS.accessNotesMax) {
        add(
          "location.accessNotes",
          "invalid_length",
          `Access notes must be at most ${LIMITS.accessNotesMax} characters.`,
        );
      } else if (accessNotes.length > 0) {
        value.location.accessNotes = accessNotes;
      }
    }
  }
}

function validatePreferredTime(input, now, add, value) {
  if (!isPlainObject(input)) {
    add("preferredTime", "invalid_type", "Preferred time must be an object.");
    return;
  }
  addUnknownKeys(input, PREFERRED_TIME_KEYS, "preferredTime", add);

  if (typeof input.startAt !== "string") {
    add("preferredTime.startAt", "invalid_type", "Preferred start time is required and must be text.");
  } else {
    const startMs = parseIsoWithOffset(input.startAt.trim());
    if (startMs === null) {
      add(
        "preferredTime.startAt",
        "invalid_datetime",
        "Preferred start time must be an ISO 8601 date-time with a timezone offset, for example 2026-12-05T10:00:00+06:00.",
      );
    } else if (startMs < now.getTime() + LIMITS.minLeadTimeMs) {
      add(
        "preferredTime.startAt",
        "too_soon",
        "Preferred start time must be at least 2 hours from now.",
      );
    } else if (startMs > now.getTime() + LIMITS.maxLeadTimeMs) {
      add(
        "preferredTime.startAt",
        "too_far",
        "Preferred start time must be within the next 60 days.",
      );
    } else {
      value.preferredTime.startAt = new Date(startMs).toISOString();
    }
  }

  if (input.flexibility === undefined) {
    value.preferredTime.flexibility = "flexible";
  } else if (!TIME_FLEXIBILITY.includes(input.flexibility)) {
    add(
      "preferredTime.flexibility",
      "invalid_value",
      `Flexibility must be one of: ${TIME_FLEXIBILITY.join(", ")}.`,
    );
  } else {
    value.preferredTime.flexibility = input.flexibility;
  }
}

function normalizeContactValue(type, raw) {
  if (type === "phone" || type === "whatsapp") {
    return raw.replace(/[\s\-().]/g, "");
  }
  if (type === "email") {
    return raw.trim().toLowerCase();
  }
  const handle = raw.trim();
  return handle.startsWith("@") ? handle : `@${handle}`;
}

function isValidContactValue(type, normalized) {
  if (type === "phone" || type === "whatsapp") return PHONE.test(normalized);
  if (type === "email") return normalized.length <= LIMITS.contactValueMax && EMAIL.test(normalized);
  return TELEGRAM.test(normalized);
}

function validateContactMethod(input, add, value) {
  if (!isPlainObject(input)) {
    add("contactMethod", "invalid_type", "Contact method must be an object.");
    return false;
  }
  addUnknownKeys(input, CONTACT_KEYS, "contactMethod", add);

  let ok = true;
  if (!CONTACT_TYPES.includes(input.type)) {
    add(
      "contactMethod.type",
      "invalid_value",
      `Contact type must be one of: ${CONTACT_TYPES.join(", ")}.`,
    );
    ok = false;
  }
  if (typeof input.value !== "string") {
    add("contactMethod.value", "invalid_type", "Contact value is required and must be text.");
    ok = false;
  }
  if (!ok) return false;

  const normalized = normalizeContactValue(input.type, input.value);
  if (!isValidContactValue(input.type, normalized)) {
    add(
      "contactMethod.value",
      "invalid_contact",
      `Contact value is not a valid ${input.type} address.`,
    );
    return false;
  }
  value.contactMethod = { type: input.type, value: normalized };
  return true;
}

/**
 * Validates and normalizes a customer service request.
 *
 * @param {unknown} input Raw request payload.
 * @param {{ now?: Date, supportedCities?: readonly string[] }} [options]
 * @returns {object} Normalized request payload.
 * @throws {ValidationError} When any field is missing or invalid.
 */
export function validateServiceRequest(input, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const supportedCities = options.supportedCities ?? PILOT_CITY_IDS;

  if (!isPlainObject(input)) {
    throw new ValidationError([
      { field: "body", code: "invalid_type", message: "Request body must be a JSON object." },
    ]);
  }

  const errors = [];
  const add = (field, code, message) => errors.push({ field, code, message });
  const value = { location: {}, preferredTime: {} };
  addUnknownKeys(input, REQUEST_KEYS, "", add);

  if (!("serviceCategory" in input)) {
    add("serviceCategory", "required", "Choose a service category.");
  } else if (typeof input.serviceCategory !== "string") {
    add("serviceCategory", "invalid_type", "Service category must be text.");
  } else {
    const serviceCategory = normalizeText(input.serviceCategory).toLowerCase();
    if (!CATEGORY_IDS.includes(serviceCategory)) {
      add(
        "serviceCategory",
        "unknown_category",
        `Service category must be one of: ${CATEGORY_IDS.join(", ")}.`,
      );
    } else {
      value.serviceCategory = serviceCategory;
    }
  }

  if (!("description" in input)) {
    add("description", "required", "Describe the problem.");
  } else if (typeof input.description !== "string") {
    add("description", "invalid_type", "Description must be text.");
  } else if (CONTROL_CHARACTERS.test(input.description)) {
    add("description", "invalid_characters", "Description contains unsupported control characters.");
  } else {
    const description = normalizeText(input.description);
    if (description.length === 0) {
      add("description", "required", "Describe the problem.");
    } else if (description.length < LIMITS.descriptionMin) {
      add(
        "description",
        "too_short",
        `Description must be at least ${LIMITS.descriptionMin} characters.`,
      );
    } else if (description.length > LIMITS.descriptionMax) {
      add(
        "description",
        "too_long",
        `Description must be at most ${LIMITS.descriptionMax} characters.`,
      );
    } else {
      value.description = description;
    }
  }

  if (!("location" in input)) {
    add("location", "required", "Location is required.");
  } else {
    validateLocation(input.location, supportedCities, add, value);
  }

  if (!("preferredTime" in input)) {
    add("preferredTime", "required", "Preferred time is required.");
  } else {
    validatePreferredTime(input.preferredTime, now, add, value);
  }

  if (input.customerName !== undefined) {
    if (typeof input.customerName !== "string") {
      add("customerName", "invalid_type", "Customer name must be text.");
    } else {
      const customerName = normalizeText(input.customerName);
      if (
        customerName.length < LIMITS.customerNameMin ||
        customerName.length > LIMITS.customerNameMax
      ) {
        add(
          "customerName",
          "invalid_length",
          `Customer name must be between ${LIMITS.customerNameMin} and ${LIMITS.customerNameMax} characters.`,
        );
      } else {
        value.customerName = customerName;
      }
    }
  }

  if (input.consentToShareContact !== undefined && typeof input.consentToShareContact !== "boolean") {
    add("consentToShareContact", "invalid_type", "Consent must be true or false.");
  }

  let hasContact = false;
  if (input.contactMethod !== undefined && input.contactMethod !== null) {
    hasContact = validateContactMethod(input.contactMethod, add, value);
  }
  if (hasContact && input.consentToShareContact !== true) {
    add(
      "consentToShareContact",
      "consent_required",
      "Consent is required before we store or share contact details.",
    );
  }
  if (input.consentToShareContact === true) {
    value.consentToShareContact = true;
  }

  if (errors.length > 0) {
    throw new ValidationError(errors);
  }
  return value;
}
