/**
 * FLIXO intake contract (v1).
 *
 * Validates a customer repair request and escalates safety risks. Pure
 * functions only: no network, no storage, no provider SDKs, no secrets.
 *
 * Safety escalation is computed independently of validation, so an
 * emergency described in an otherwise incomplete payload is still escalated.
 */

export const SERVICE_CATEGORIES = Object.freeze([
  "plumbing",
  "electrical",
  "appliance-repair",
  "home-renovation",
  "phone-computer-repair",
  "furniture-assembly",
  "heating-air-conditioning",
  "locksmith-door-repair",
]);

export const CONTACT_METHODS = Object.freeze(["phone", "whatsapp", "telegram", "email"]);

export const LIMITS = Object.freeze({
  descriptionMin: 10,
  descriptionMax: 2000,
  cityMax: 80,
  areaMax: 120,
  photosMax: 5,
});

const EMERGENCY_NUMBER = "112";

const ALLOWED_FIELDS = new Set([
  "serviceCategory",
  "description",
  "location",
  "preferredTime",
  "contact",
  "consentToShareContact",
  "photos",
]);

const ALLOWED_LOCATION_FIELDS = new Set(["city", "area"]);
const ALLOWED_CONTACT_FIELDS = new Set(["method", "value"]);

const SAFETY_RULES = Object.freeze([
  {
    id: "gas",
    severity: "emergency",
    pattern: /(\bgas\b[^.]{0,20}\b(smell|leak|leaking)\b|\bsmell\b[^.]{0,20}\bgas\b|запах\s+газ|газ[^.]{0,20}(утечк|течёт|течет)|утечк\w*\s+газ)/i,
  },
  {
    id: "fire",
    severity: "emergency",
    pattern: /(\bfire\b|\bflames?\b|\bsmoke\b|\bburning\s+smell\b|пожар|горит|возгоран|дым|пламя)/i,
  },
  {
    id: "electrical",
    severity: "emergency",
    pattern: /(exposed\s+(live\s+)?wir|live\s+wir|sparking|electric\s+shock|shorted\s+wiring|огол[её]нн\w*\s+провод|замыкан|удар\s+током|искрит)/i,
  },
  {
    id: "water-electrical",
    severity: "emergency",
    pattern: /(?=.*(flood|flooding|leak|leaking|water|затоплен|протечк|вода))(?=.*(socket|outlet|wiring|electrical|fuse\s*box|розетк|электр|проводк|щиток))/i,
  },
  {
    id: "flooding",
    severity: "urgent",
    pattern: /(\bburst\s+pipe\b|\bflood|затоплен|прорвало\s+труб|потоп)/i,
  },
  {
    id: "no-heat",
    severity: "urgent",
    pattern: /(\bno\s+heat\b|\bno\s+hot\s+water\b|нет\s+отоплен|нет\s+горячей\s+воды)/i,
  },
]);

const SEVERITY_RANK = Object.freeze({ none: 0, urgent: 1, emergency: 2 });

function guidanceFor(severity) {
  if (severity === "emergency") {
    return [
      "Move to a safe place and keep other people away from the area.",
      "Do not touch electrical switches, use open flames, or try to repair anything yourself.",
      `Call the local emergency service on ${EMERGENCY_NUMBER} now.`,
      "A FLIXO coordinator will review this request for urgent follow-up.",
    ].join(" ");
  }
  return [
    "Keep the area clear and avoid touching damaged fittings or wiring.",
    "Do not attempt the repair yourself.",
    "A FLIXO coordinator will review this request for priority follow-up.",
  ].join(" ");
}

/**
 * Detects dangerous situations described in free text.
 * Returns a stable object even for empty or non-string input.
 */
export function assessSafety(description) {
  const text = typeof description === "string" ? description : "";
  const matches = SAFETY_RULES.filter((rule) => rule.pattern.test(text));
  const flags = matches.map((rule) => rule.id);
  const severity = matches.reduce(
    (worst, rule) => (SEVERITY_RANK[rule.severity] > SEVERITY_RANK[worst] ? rule.severity : worst),
    "none",
  );

  return {
    escalated: flags.length > 0,
    severity,
    flags,
    emergencyNumber: EMERGENCY_NUMBER,
    guidance: flags.length > 0 ? guidanceFor(severity) : null,
    requiresHumanReview: flags.length > 0,
  };
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_PATTERN = /^\+?\d{7,15}$/;
const TELEGRAM_HANDLE_PATTERN = /^@[A-Za-z0-9_]{4,32}$/;
const TELEGRAM_LINK_PATTERN = /^https:\/\/t\.me\/[A-Za-z0-9_]{4,32}$/;

function normalizePhone(value) {
  return value.replace(/[\s\-().]/g, "");
}

function contactValueError(method, value) {
  if (typeof value !== "string" || value.trim() === "") return "Contact value is required.";
  const trimmed = value.trim();
  if (method === "email") {
    if (trimmed.length > 254 || !EMAIL_PATTERN.test(trimmed)) return "Contact value is not a valid email address.";
    return null;
  }
  if (method === "telegram") {
    if (!TELEGRAM_HANDLE_PATTERN.test(trimmed) && !TELEGRAM_LINK_PATTERN.test(trimmed)) {
      return "Contact value is not a valid Telegram handle.";
    }
    return null;
  }
  if (!PHONE_PATTERN.test(normalizePhone(trimmed))) return "Contact value is not a valid phone number.";
  return null;
}

function push(errors, code, field, message) {
  errors.push({ code, field, message });
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkUnknownFields(errors, object, allowed, prefix) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) {
      push(errors, "UNKNOWN_FIELD", prefix ? `${prefix}.${key}` : key, "Unsupported field.");
    }
  }
}

function validate(payload, now) {
  const errors = [];
  const request = {};

  if (!isPlainObject(payload)) {
    push(errors, "PAYLOAD_NOT_OBJECT", "payload", "Request body must be a JSON object.");
    return { errors, request };
  }

  checkUnknownFields(errors, payload, ALLOWED_FIELDS, "");

  if (typeof payload.serviceCategory !== "string" || payload.serviceCategory.trim() === "") {
    push(errors, "CATEGORY_REQUIRED", "serviceCategory", "Service category is required.");
  } else if (!SERVICE_CATEGORIES.includes(payload.serviceCategory.trim())) {
    push(errors, "CATEGORY_UNKNOWN", "serviceCategory", "Service category is not supported.");
  } else {
    request.serviceCategory = payload.serviceCategory.trim();
  }

  if (typeof payload.description !== "string") {
    push(errors, "DESCRIPTION_REQUIRED", "description", "Problem description is required.");
  } else {
    const description = payload.description.trim();
    if (description.length < LIMITS.descriptionMin) {
      push(errors, "DESCRIPTION_TOO_SHORT", "description", "Problem description is too short.");
    } else if (description.length > LIMITS.descriptionMax) {
      push(errors, "DESCRIPTION_TOO_LONG", "description", "Problem description is too long.");
    } else {
      request.description = description;
    }
  }

  if (!isPlainObject(payload.location)) {
    push(errors, "LOCATION_REQUIRED", "location", "Location is required.");
  } else {
    checkUnknownFields(errors, payload.location, ALLOWED_LOCATION_FIELDS, "location");
    const { city, area } = payload.location;
    if (typeof city !== "string" || city.trim() === "") {
      push(errors, "CITY_REQUIRED", "location.city", "City is required.");
    } else if (city.trim().length > LIMITS.cityMax) {
      push(errors, "CITY_TOO_LONG", "location.city", "City is too long.");
    } else {
      request.location = { city: city.trim() };
    }
    if (area !== undefined) {
      if (typeof area !== "string" || area.trim() === "" || area.trim().length > LIMITS.areaMax) {
        push(errors, "AREA_INVALID", "location.area", "Area is invalid.");
      } else if (request.location) {
        request.location.area = area.trim();
      }
    }
  }

  if (payload.preferredTime === "asap") {
    request.preferredTime = "asap";
  } else if (typeof payload.preferredTime === "string") {
    const when = new Date(payload.preferredTime);
    if (Number.isNaN(when.getTime())) {
      push(errors, "PREFERRED_TIME_INVALID", "preferredTime", "Preferred time must be an ISO date, or \"asap\".");
    } else if (when.getTime() < now.getTime()) {
      push(errors, "PREFERRED_TIME_IN_PAST", "preferredTime", "Preferred time must be in the future.");
    } else {
      request.preferredTime = when.toISOString();
    }
  } else {
    push(errors, "PREFERRED_TIME_REQUIRED", "preferredTime", "Preferred time is required.");
  }

  if (!isPlainObject(payload.contact)) {
    push(errors, "CONTACT_REQUIRED", "contact", "Contact method is required.");
  } else {
    checkUnknownFields(errors, payload.contact, ALLOWED_CONTACT_FIELDS, "contact");
    const { method, value } = payload.contact;
    if (typeof method !== "string" || !CONTACT_METHODS.includes(method)) {
      push(errors, "CONTACT_METHOD_INVALID", "contact.method", "Contact method is not supported.");
    } else {
      const valueError = contactValueError(method, value);
      if (valueError) {
        push(errors, "CONTACT_VALUE_INVALID", "contact.value", valueError);
      } else {
        request.contact = {
          method,
          value: method === "phone" || method === "whatsapp" ? normalizePhone(value.trim()) : value.trim(),
        };
      }
    }
  }

  if (payload.consentToShareContact !== true) {
    push(errors, "CONTACT_CONSENT_REQUIRED", "consentToShareContact", "Consent to share contact details is required.");
  } else {
    request.consentToShareContact = true;
  }

  if (payload.photos !== undefined) {
    if (!Array.isArray(payload.photos)) {
      push(errors, "PHOTOS_INVALID", "photos", "Photos must be an array.");
    } else if (payload.photos.length > LIMITS.photosMax) {
      push(errors, "PHOTOS_TOO_MANY", "photos", "Too many photos.");
    } else if (payload.photos.some((photo) => typeof photo !== "string" || photo.trim() === "" || photo.length > 500)) {
      push(errors, "PHOTOS_INVALID", "photos", "Each photo reference must be a non-empty string.");
    } else {
      request.photos = payload.photos.map((photo) => photo.trim());
    }
  } else {
    request.photos = [];
  }

  return { errors, request };
}

/**
 * Validates a payload and returns a structured request plus safety assessment.
 *
 * @param {unknown} payload raw JSON payload
 * @param {{ now?: () => Date, id?: () => string }} [deps] injectable clock/id for deterministic tests
 */
export function createIntake(payload, deps = {}) {
  const now = typeof deps.now === "function" ? deps.now() : new Date();
  const id = typeof deps.id === "function" ? deps.id() : globalThis.crypto.randomUUID();
  const description = isPlainObject(payload) ? payload.description : undefined;
  const safety = assessSafety(description);

  const { errors, request } = validate(payload, now);

  if (errors.length > 0) {
    return { ok: false, errors, safety };
  }

  return {
    ok: true,
    request: {
      id,
      createdAt: now.toISOString(),
      status: safety.escalated ? "safety-escalated" : "submitted",
      serviceCategory: request.serviceCategory,
      description: request.description,
      location: request.location,
      preferredTime: request.preferredTime,
      contact: request.contact,
      consentToShareContact: request.consentToShareContact,
      photos: request.photos,
      safety,
    },
    safety,
  };
}

/**
 * Replaces emails and phone-like sequences in free text.
 */
export function redactPII(text) {
  if (typeof text !== "string") return "";
  return text
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]{2,}/g, "[email]")
    .replace(/\+?\d[\d\s\-().]{7,}\d/g, "[phone]");
}

/**
 * Brief shown to professionals before assignment. Never includes contact
 * details or an exact address, and redacts personal data from free text.
 */
export function toPublicBrief(request) {
  return {
    id: request.id,
    serviceCategory: request.serviceCategory,
    description: redactPII(request.description),
    location: { city: request.location.city, area: request.location.area ?? null },
    preferredTime: request.preferredTime,
    photoCount: request.photos.length,
    safety: request.safety,
  };
}

/**
 * Brief shown to a matched professional. Contact details appear only with
 * explicit customer consent; exact addresses are never included.
 */
export function toProfessionalBrief(request) {
  return {
    ...toPublicBrief(request),
    contact: request.consentToShareContact ? { ...request.contact } : null,
  };
}

/**
 * Log-safe copy of an intake payload or request.
 */
export function redactForLogs(value) {
  if (Array.isArray(value)) return value.map(redactForLogs);
  if (typeof value === "string") return redactPII(value);
  if (!isPlainObject(value)) return value;
  const safe = { ...value };
  if (typeof safe.description === "string") safe.description = redactPII(safe.description);
  if (isPlainObject(safe.contact)) safe.contact = { method: safe.contact.method, value: "[redacted]" };
  if (Array.isArray(safe.photos)) safe.photos = `[${safe.photos.length} photo(s)]`;
  if (isPlainObject(safe.location)) {
    const { city, area } = safe.location;
    safe.location = { city, ...(area === undefined ? {} : { area }) };
  }
  return safe;
}
