import test from "node:test";
import assert from "node:assert/strict";

import {
  SERVICE_CATEGORIES,
  assessSafety,
  createIntake,
  redactForLogs,
  redactPII,
  toProfessionalBrief,
  toPublicBrief,
} from "../intake.js";

const NOW = new Date("2026-12-01T09:00:00.000Z");
const deps = { now: () => NOW, id: () => "req-test-1" };

function payload(overrides = {}) {
  return {
    serviceCategory: "plumbing",
    description: "Kitchen sink is leaking under the cabinet.",
    location: { city: "Bishkek", area: "Center" },
    preferredTime: "2026-12-02T10:00:00.000Z",
    contact: { method: "phone", value: "+996 555 123 456" },
    consentToShareContact: true,
    ...overrides,
  };
}

function codes(result) {
  return result.errors.map((error) => error.code);
}

function field(result, name) {
  return result.errors.find((error) => error.field === name);
}

test("accepts a valid request and returns a normalized structure", () => {
  const result = createIntake(payload(), deps);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, undefined);
  assert.equal(result.request.id, "req-test-1");
  assert.equal(result.request.createdAt, NOW.toISOString());
  assert.equal(result.request.status, "submitted");
  assert.equal(result.request.serviceCategory, "plumbing");
  assert.equal(result.request.description, "Kitchen sink is leaking under the cabinet.");
  assert.deepEqual(result.request.location, { city: "Bishkek", area: "Center" });
  assert.equal(result.request.preferredTime, "2026-12-02T10:00:00.000Z");
  assert.deepEqual(result.request.contact, { method: "phone", value: "+996555123456" });
  assert.equal(result.request.consentToShareContact, true);
  assert.deepEqual(result.request.photos, []);
});

test("accepts every supported service category", () => {
  for (const category of SERVICE_CATEGORIES) {
    const result = createIntake(payload({ serviceCategory: category }), deps);
    assert.equal(result.ok, true, `category rejected: ${category}`);
    assert.equal(result.request.serviceCategory, category);
  }
});

test("accepts the literal preferredTime value asap", () => {
  const result = createIntake(payload({ preferredTime: "asap" }), deps);
  assert.equal(result.ok, true);
  assert.equal(result.request.preferredTime, "asap");
});

test("accepts optional photo references and exposes only a count publicly", () => {
  const result = createIntake(payload({ photos: ["https://cdn.example/1.jpg", "upload:abc"] }), deps);
  assert.equal(result.ok, true);
  assert.equal(result.request.photos.length, 2);
  const brief = toPublicBrief(result.request);
  assert.equal(brief.photoCount, 2);
  assert.equal("photos" in brief, false);
});

test("rejects payloads that are not JSON objects", () => {
  for (const bad of [null, undefined, [], "text", 42, true]) {
    const result = createIntake(bad, deps);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes("PAYLOAD_NOT_OBJECT"));
  }
});

test("rejects a missing or empty service category", () => {
  assert.ok(codes(createIntake(payload({ serviceCategory: undefined }), deps)).includes("CATEGORY_REQUIRED"));
  assert.ok(codes(createIntake(payload({ serviceCategory: "   " }), deps)).includes("CATEGORY_REQUIRED"));
});

test("rejects an unsupported service category", () => {
  const result = createIntake(payload({ serviceCategory: "roof-thatching" }), deps);
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("CATEGORY_UNKNOWN"));
  assert.equal(field(result, "serviceCategory").code, "CATEGORY_UNKNOWN");
});

test("rejects descriptions that are missing, too short, or too long", () => {
  assert.ok(codes(createIntake(payload({ description: undefined }), deps)).includes("DESCRIPTION_REQUIRED"));
  assert.ok(codes(createIntake(payload({ description: "leak" }), deps)).includes("DESCRIPTION_TOO_SHORT"));
  assert.ok(codes(createIntake(payload({ description: "x".repeat(2001) }), deps)).includes("DESCRIPTION_TOO_LONG"));
});

test("rejects a missing city", () => {
  const result = createIntake(payload({ location: { area: "Center" } }), deps);
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("CITY_REQUIRED"));
});

test("rejects invalid and past preferred times", () => {
  assert.ok(codes(createIntake(payload({ preferredTime: "tomorrow-ish" }), deps)).includes("PREFERRED_TIME_INVALID"));
  assert.ok(
    codes(createIntake(payload({ preferredTime: "2026-11-01T10:00:00.000Z" }), deps)).includes(
      "PREFERRED_TIME_IN_PAST",
    ),
  );
});

test("rejects unsupported contact methods", () => {
  const result = createIntake(payload({ contact: { method: "carrier-pigeon", value: "x" } }), deps);
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("CONTACT_METHOD_INVALID"));
});

test("rejects malformed contact values without echoing them", () => {
  const cases = [
    { method: "phone", value: "+996 555 abc" },
    { method: "whatsapp", value: "123" },
    { method: "email", value: "not-an-email" },
    { method: "telegram", value: "plain-name" },
  ];
  for (const contact of cases) {
    const result = createIntake(payload({ contact }), deps);
    assert.equal(result.ok, false, `accepted invalid contact: ${JSON.stringify(contact)}`);
    assert.ok(codes(result).includes("CONTACT_VALUE_INVALID"));
    assert.equal(field(result, "contact.value").message.includes(contact.value), false);
  }
});

test("requires explicit consent to share contact details", () => {
  for (const consent of [undefined, false, "true", 1]) {
    const result = createIntake(payload({ consentToShareContact: consent }), deps);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes("CONTACT_CONSENT_REQUIRED"));
  }
});

test("rejects unknown top-level fields such as smuggled identity data", () => {
  const result = createIntake(payload({ passportNumber: "AN1234567", address: "12 Chuy Ave, apt 4" }), deps);
  assert.equal(result.ok, false);
  const unknown = result.errors.filter((error) => error.code === "UNKNOWN_FIELD").map((error) => error.field);
  assert.deepEqual(unknown.sort(), ["address", "passportNumber"]);
});

test("rejects an exact street address inside location", () => {
  const result = createIntake(
    payload({ location: { city: "Bishkek", area: "Center", address: "12 Chuy Ave, apt 4" } }),
    deps,
  );
  assert.equal(result.ok, false);
  assert.equal(field(result, "location.address").code, "UNKNOWN_FIELD");
});

test("rejects invalid photo references", () => {
  assert.ok(codes(createIntake(payload({ photos: "nope" }), deps)).includes("PHOTOS_INVALID"));
  assert.ok(codes(createIntake(payload({ photos: [""] }), deps)).includes("PHOTOS_INVALID"));
  assert.ok(codes(createIntake(payload({ photos: [1, 2] }), deps)).includes("PHOTOS_INVALID"));
  assert.ok(
    codes(createIntake(payload({ photos: Array.from({ length: 6 }, (_, i) => `upload:${i}`) }), deps)).includes(
      "PHOTOS_TOO_MANY",
    ),
  );
});

test("reports every invalid field in one pass", () => {
  const result = createIntake(
    { serviceCategory: "nope", description: "", location: {}, preferredTime: 5, contact: {}, consentToShareContact: false },
    deps,
  );
  assert.equal(result.ok, false);
  for (const code of [
    "CATEGORY_UNKNOWN",
    "DESCRIPTION_TOO_SHORT",
    "CITY_REQUIRED",
    "PREFERRED_TIME_REQUIRED",
    "CONTACT_METHOD_INVALID",
    "CONTACT_CONSENT_REQUIRED",
  ]) {
    assert.ok(codes(result).includes(code), `missing ${code}`);
  }
});

test("escalates a gas smell as an emergency and marks the request for human review", () => {
  const result = createIntake(
    payload({ serviceCategory: "heating-air-conditioning", description: "There is a strong smell of gas in the kitchen." }),
    deps,
  );
  assert.equal(result.ok, true);
  assert.equal(result.safety.escalated, true);
  assert.equal(result.safety.severity, "emergency");
  assert.ok(result.safety.flags.includes("gas"));
  assert.equal(result.safety.requiresHumanReview, true);
  assert.equal(result.safety.emergencyNumber, "112");
  assert.equal(result.request.status, "safety-escalated");
  assert.match(result.safety.guidance, /move to a safe place/i);
  assert.match(result.safety.guidance, /112/);
});

test("escalates exposed wiring, fire, and water near electrical fittings", () => {
  const emergencies = [
    "Exposed live wiring is hanging out of the wall.",
    "There is smoke coming from the fuse box.",
    "Water is leaking onto the socket in the bathroom.",
    "Искрит розетка и пахнет горелым.",
  ];
  for (const description of emergencies) {
    const safety = assessSafety(description);
    assert.equal(safety.escalated, true, `not escalated: ${description}`);
    assert.equal(safety.severity, "emergency", `not emergency: ${description}`);
    assert.equal(safety.requiresHumanReview, true);
  }
});

test("escalates a Russian-language gas report", () => {
  const result = createIntake(payload({ description: "В квартире чувствуется запах газа, очень сильно." }), deps);
  assert.equal(result.ok, true);
  assert.equal(result.safety.escalated, true);
  assert.equal(result.safety.severity, "emergency");
  assert.ok(result.safety.flags.includes("gas"));
});

test("does not escalate an ordinary leaky sink", () => {
  const result = createIntake(payload(), deps);
  assert.equal(result.safety.escalated, false);
  assert.equal(result.safety.severity, "none");
  assert.deepEqual(result.safety.flags, []);
  assert.equal(result.safety.guidance, null);
  assert.equal(result.safety.requiresHumanReview, false);
  assert.equal(result.request.status, "submitted");
});

test("reports the highest severity when several safety flags match", () => {
  const safety = assessSafety("The pipe burst and water is flooding the kitchen near the electrical outlet.");
  assert.equal(safety.severity, "emergency");
  assert.ok(safety.flags.includes("flooding"));
  assert.ok(safety.flags.includes("water-electrical"));
});

test("still escalates safety risks when the payload is otherwise invalid", () => {
  const result = createIntake({ description: "I smell gas and there are flames near the stove." }, deps);
  assert.equal(result.ok, false);
  assert.equal(result.safety.escalated, true);
  assert.equal(result.safety.severity, "emergency");
  assert.ok(result.safety.flags.includes("gas"));
  assert.ok(result.safety.flags.includes("fire"));
  assert.equal(result.request, undefined);
});

test("emergency guidance never gives DIY repair instructions", () => {
  const safety = assessSafety("Gas leak and exposed live wiring, smoke everywhere.");
  assert.match(safety.guidance, /do not/i);
  assert.doesNotMatch(safety.guidance, /(you (can|should) (fix|repair)|here('s| is) how|step 1)/i);
  assert.doesNotMatch(safety.guidance, /turn (off|on) the (valve|switch)/i);
});

test("public brief omits contact details and redacts personal data in the description", () => {
  const result = createIntake(
    payload({
      description: "My name is Aibek, call +996 555 123 456 or mail aibek@example.com about the leaking sink.",
      location: { city: "Bishkek", area: "Center" },
    }),
    deps,
  );
  assert.equal(result.ok, true);
  const brief = toPublicBrief(result.request);
  assert.equal("contact" in brief, false);
  assert.equal(JSON.stringify(brief).includes("+996555123456"), false);
  assert.equal(brief.description.includes("aibek@example.com"), false);
  assert.equal(/\+?996\s?555/.test(brief.description), false);
  assert.deepEqual(Object.keys(brief.location).sort(), ["area", "city"]);
});

test("professional brief includes contact details only with consent", () => {
  const result = createIntake(payload(), deps);
  assert.deepEqual(toProfessionalBrief(result.request).contact, { method: "phone", value: "+996555123456" });

  const noConsent = { ...result.request, consentToShareContact: false };
  assert.equal(toProfessionalBrief(noConsent).contact, null);
  assert.equal("address" in toProfessionalBrief(result.request), false);
});

test("log redaction masks contact details, photos, and personal data without mutating input", () => {
  const result = createIntake(
    payload({
      description: "Call +996 555 123 456 about the leak.",
      photos: ["upload:abc", "upload:def"],
    }),
    deps,
  );
  const original = JSON.stringify(result.request);
  const safe = redactForLogs(result.request);

  assert.deepEqual(safe.contact, { method: "phone", value: "[redacted]" });
  assert.equal(safe.photos, "[2 photo(s)]");
  assert.equal(safe.description.includes("555 123 456"), false);
  assert.equal(JSON.stringify(safe).includes("+996555123456"), false);
  assert.equal(JSON.stringify(result.request), original);
});

test("log redaction also handles arrays and bare strings", () => {
  const batch = redactForLogs([
    { contact: { method: "email", value: "aibek@example.com" } },
    "reach me on +996 555 123 456",
  ]);
  assert.deepEqual(batch[0].contact, { method: "email", value: "[redacted]" });
  assert.equal(batch[1], "reach me on [phone]");
});

test("redactPII leaves text without personal data unchanged", () => {
  const text = "Kitchen sink is leaking under the cabinet.";
  assert.equal(redactPII(text), text);
  assert.equal(redactPII("mail me at a@b.co"), "mail me at [email]");
});
