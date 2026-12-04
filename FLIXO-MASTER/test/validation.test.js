import test from "node:test";
import assert from "node:assert/strict";
import { LIMITS, validateServiceRequest, ValidationError } from "../src/validation.js";

const NOW = new Date("2026-12-01T09:00:00.000Z");

function validRequest(overrides = {}) {
  return {
    serviceCategory: "plumbing",
    description: "Kitchen sink drains slowly and water backs up after a few minutes.",
    location: { city: "Bishkek", district: "Chui avenue, 4th microdistrict" },
    preferredTime: { startAt: "2026-12-02T10:00:00+06:00" },
    ...overrides,
  };
}

function errorsFor(input, options = {}) {
  try {
    validateServiceRequest(input, { now: NOW, ...options });
  } catch (error) {
    assert.ok(error instanceof ValidationError, `expected ValidationError, got ${error}`);
    return error.fields;
  }
  assert.fail("expected validation to fail");
}

function codes(fields) {
  return Object.fromEntries(fields.map((field) => [field.field, field.code]));
}

test("accepts and normalizes a complete request", () => {
  const value = validateServiceRequest(
    validRequest({
      serviceCategory: "  Plumbing ",
      description: "  Sink   drains slowly and gurgles.  ",
      location: {
        city: " bishkek ",
        district: "  Chui avenue, 4th microdistrict ",
        addressLine: "  12 Chui avenue, apartment 5 ",
      },
      preferredTime: { startAt: "2026-12-02T10:00:00+06:00", flexibility: "morning" },
    }),
    { now: NOW },
  );

  assert.equal(value.serviceCategory, "plumbing");
  assert.equal(value.description, "Sink drains slowly and gurgles.");
  assert.deepEqual(value.location, {
    city: "bishkek",
    district: "Chui avenue, 4th microdistrict",
    addressLine: "12 Chui avenue, apartment 5",
  });
  assert.deepEqual(value.preferredTime, {
    startAt: "2026-12-02T04:00:00.000Z",
    flexibility: "morning",
  });
});

test("defaults time flexibility to flexible", () => {
  const value = validateServiceRequest(validRequest(), { now: NOW });
  assert.equal(value.preferredTime.flexibility, "flexible");
});

test("reports every missing required field", () => {
  const fields = errorsFor({});
  assert.deepEqual(codes(fields), {
    serviceCategory: "required",
    description: "required",
    location: "required",
    preferredTime: "required",
  });
});

test("rejects a non-object body", () => {
  for (const body of [null, [], "text", 42]) {
    assert.equal(errorsFor(body)[0].code, "invalid_type");
  }
});

test("rejects an unknown service category", () => {
  const fields = errorsFor(validRequest({ serviceCategory: "roofing" }));
  assert.equal(fields[0].field, "serviceCategory");
  assert.equal(fields[0].code, "unknown_category");
  assert.match(fields[0].message, /plumbing/);
});

test("rejects unknown top-level and nested fields", () => {
  const fields = errorsFor(
    validRequest({
      photos: ["a.jpg"],
      location: { city: "bishkek", district: "Center", country: "KG" },
      preferredTime: { startAt: "2026-12-02T10:00:00+06:00", timezone: "Asia/Bishkek" },
    }),
  );
  const byField = codes(fields);
  assert.equal(byField.photos, "unknown_field");
  assert.equal(byField["location.country"], "unknown_field");
  assert.equal(byField["preferredTime.timezone"], "unknown_field");
});

test("rejects descriptions that are too short, too long, or contain control characters", () => {
  assert.equal(errorsFor(validRequest({ description: "Leak" }))[0].code, "too_short");
  assert.equal(
    errorsFor(validRequest({ description: "a".repeat(LIMITS.descriptionMax + 1) }))[0].code,
    "too_long",
  );
  assert.equal(
    errorsFor(validRequest({ description: `Sink leaking badly\u0007 in the kitchen` }))[0].code,
    "invalid_characters",
  );
  assert.equal(errorsFor(validRequest({ description: "     " }))[0].code, "required");
});

test("rejects a city outside the service area", () => {
  const fields = errorsFor(validRequest({ location: { city: "Almaty", district: "Center" } }));
  assert.equal(fields[0].field, "location.city");
  assert.equal(fields[0].code, "unsupported_city");
  assert.match(fields[0].message, /bishkek/);
});

test("accepts configured supported cities", () => {
  const value = validateServiceRequest(
    validRequest({ location: { city: "Almaty", district: "Bostandyk" } }),
    { now: NOW, supportedCities: ["almaty"] },
  );
  assert.equal(value.location.city, "almaty");
});

test("rejects district and address values outside their length limits", () => {
  const shortDistrict = errorsFor(validRequest({ location: { city: "bishkek", district: "A" } }));
  assert.equal(shortDistrict[0].field, "location.district");
  assert.equal(shortDistrict[0].code, "invalid_length");

  const longAddress = errorsFor(
    validRequest({
      location: { city: "bishkek", district: "Center", addressLine: "x".repeat(201) },
    }),
  );
  assert.equal(longAddress[0].field, "location.addressLine");
  assert.equal(longAddress[0].code, "invalid_length");
});

test("requires a timezone offset and a start time inside the booking window", () => {
  const naive = errorsFor(
    validRequest({ preferredTime: { startAt: "2026-12-02T10:00:00" } }),
  );
  assert.equal(naive[0].field, "preferredTime.startAt");
  assert.equal(naive[0].code, "invalid_datetime");

  const soon = errorsFor(validRequest({ preferredTime: { startAt: "2026-12-01T09:30:00Z" } }));
  assert.equal(soon[0].code, "too_soon");

  const far = errorsFor(validRequest({ preferredTime: { startAt: "2027-03-01T10:00:00Z" } }));
  assert.equal(far[0].code, "too_far");

  const nonsense = errorsFor(validRequest({ preferredTime: { startAt: "2026-02-31T10:00:00Z" } }));
  assert.equal(nonsense[0].code, "invalid_datetime");
});

test("rejects an unknown time flexibility value", () => {
  const fields = errorsFor(
    validRequest({
      preferredTime: { startAt: "2026-12-02T10:00:00+06:00", flexibility: "whenever" },
    }),
  );
  assert.equal(fields[0].field, "preferredTime.flexibility");
  assert.equal(fields[0].code, "invalid_value");
});

test("normalizes valid contact details and requires consent", () => {
  const withoutConsent = errorsFor(
    validRequest({ contactMethod: { type: "phone", value: "+996 (555) 12-34-56" } }),
  );
  assert.equal(withoutConsent[0].field, "consentToShareContact");
  assert.equal(withoutConsent[0].code, "consent_required");

  const value = validateServiceRequest(
    validRequest({
      contactMethod: { type: "email", value: "  Customer@Example.COM " },
      consentToShareContact: true,
      customerName: "  Aizada K. ",
    }),
    { now: NOW },
  );
  assert.deepEqual(value.contactMethod, { type: "email", value: "customer@example.com" });
  assert.equal(value.customerName, "Aizada K.");
  assert.equal(value.consentToShareContact, true);
});

test("rejects invalid contact types and values", () => {
  assert.equal(
    errorsFor(validRequest({ contactMethod: { type: "pigeon", value: "x" }, consentToShareContact: true }))[0]
      .code,
    "invalid_value",
  );
  for (const contactMethod of [
    { type: "phone", value: "123" },
    { type: "email", value: "not-an-email" },
    { type: "telegram", value: "ab" },
  ]) {
    const fields = errorsFor(validRequest({ contactMethod, consentToShareContact: true }));
    assert.equal(fields[0].field, "contactMethod.value");
    assert.equal(fields[0].code, "invalid_contact");
  }
});

test("does not accept a non-boolean consent flag", () => {
  const fields = errorsFor(validRequest({ consentToShareContact: "yes" }));
  assert.equal(fields[0].field, "consentToShareContact");
  assert.equal(fields[0].code, "invalid_type");
});

test("treats prototype keys as unknown fields without polluting prototypes", () => {
  const payload = JSON.parse(
    `{"__proto__":{"polluted":true},"constructor":"x",${JSON.stringify(validRequest()).slice(1)}`,
  );
  const fields = errorsFor(payload);
  assert.deepEqual(fields.map((field) => field.field).sort(), ["__proto__", "constructor"]);
  assert.equal({}.polluted, undefined);
});

test("collects multiple field errors in one response", () => {
  const fields = errorsFor({ serviceCategory: "roofing", description: "short" });
  const byField = codes(fields);
  assert.equal(byField.serviceCategory, "unknown_category");
  assert.equal(byField.description, "too_short");
  assert.equal(byField.location, "required");
  assert.equal(byField.preferredTime, "required");
});
