import test from "node:test";
import assert from "node:assert/strict";
import { ServiceRequestService, toPublicView } from "../src/service.js";
import { createMemoryStore } from "../src/store.js";
import { ValidationError } from "../src/validation.js";

const NOW = new Date("2026-12-01T09:00:00.000Z");
const ID = "8f1d6c8e-4f0b-4c2a-9a4e-2b6f1c3d5e7a";

function payload(overrides = {}) {
  return {
    serviceCategory: "plumbing",
    description: "The bathroom sink leaks under the pipe and the cabinet is getting wet.",
    location: {
      city: "Bishkek",
      district: "Chui avenue, 4th microdistrict",
      addressLine: "12 Chui avenue, apartment 5",
      accessNotes: "Ring twice, gate code 1234",
    },
    preferredTime: { startAt: "2026-12-02T10:00:00+06:00", flexibility: "morning" },
    customerName: "Aizada K.",
    contactMethod: { type: "phone", value: "+996 555 123 456" },
    consentToShareContact: true,
    ...overrides,
  };
}

function service() {
  const store = createMemoryStore();
  return {
    store,
    instance: new ServiceRequestService({ store, now: () => NOW, idFactory: () => ID }),
  };
}

test("stores a validated request and returns a redacted public view", () => {
  const { store, instance } = service();
  const { record, request } = instance.createRequest(payload());

  assert.equal(record.id, ID);
  assert.equal(record.status, "submitted");
  assert.equal(record.createdAt, NOW.toISOString());
  assert.equal(store.get(ID), record);

  assert.deepEqual(request, {
    id: ID,
    status: "submitted",
    serviceCategory: "plumbing",
    description: "The bathroom sink leaks under the pipe and the cabinet is getting wet.",
    location: { city: "bishkek", district: "Chui avenue, 4th microdistrict" },
    preferredTime: { startAt: "2026-12-02T04:00:00.000Z", flexibility: "morning" },
    hasContactDetails: true,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  });

  const serialized = JSON.stringify(request);
  for (const secret of ["12 Chui avenue", "gate code 1234", "Aizada", "555 123 456"]) {
    assert.ok(!serialized.includes(secret), `public view leaked ${secret}`);
  }
});

test("keeps private details on the stored record for later matching", () => {
  const { instance } = service();
  const { record } = instance.createRequest(payload());
  assert.equal(record.location.addressLine, "12 Chui avenue, apartment 5");
  assert.equal(record.location.accessNotes, "Ring twice, gate code 1234");
  assert.deepEqual(record.contactMethod, { type: "phone", value: "+996555123456" });
  assert.equal(record.customerName, "Aizada K.");
});

test("attaches emergency safety triage to the stored request", () => {
  const { instance } = service();
  const { request, safety } = instance.createRequest(
    payload({ description: "I can smell gas near the stove and it is getting stronger." }),
  );
  assert.equal(safety.emergency, true);
  assert.deepEqual(safety.reasons, ["gas"]);
  assert.match(request.description, /smell gas/);
});

test("returns null for an unknown request id", () => {
  const { instance } = service();
  assert.equal(instance.getRequest("0f1d6c8e-4f0b-4c2a-9a4e-2b6f1c3d5e7a"), null);
});

test("does not store requests that fail validation", () => {
  const { store, instance } = service();
  assert.throws(
    () => instance.createRequest(payload({ serviceCategory: "roofing" })),
    (error) => error instanceof ValidationError && error.fields[0].code === "unknown_category",
  );
  assert.equal(store.all().length, 0);
});

test("public view exposes only allow-listed fields", () => {
  const { instance } = service();
  const { record } = instance.createRequest(payload());
  const view = toPublicView(record);
  assert.deepEqual(Object.keys(view).sort(), [
    "createdAt",
    "description",
    "hasContactDetails",
    "id",
    "location",
    "preferredTime",
    "serviceCategory",
    "status",
    "updatedAt",
  ]);
});
