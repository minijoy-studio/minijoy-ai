import test from "node:test";
import assert from "node:assert/strict";
import {
  REQUEST_STATUS,
  RequestStateError,
  ServiceRequestService,
  toPublicView,
} from "../src/service.js";
import { createMemoryStore } from "../src/store.js";
import { hashAccessToken } from "../src/tokens.js";
import { ValidationError } from "../src/validation.js";

const NOW = new Date("2026-12-01T09:00:00.000Z");
const ID = "8f1d6c8e-4f0b-4c2a-9a4e-2b6f1c3d5e7a";
const TOKEN = "test-access-token-0123456789abcdef";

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
    instance: new ServiceRequestService({
      store,
      now: () => NOW,
      idFactory: () => ID,
      tokenFactory: () => TOKEN,
    }),
  };
}

test("stores a validated request and returns a redacted public view", () => {
  const { store, instance } = service();
  const { record, request, accessToken } = instance.createRequest(payload());

  assert.equal(record.id, ID);
  assert.equal(record.status, REQUEST_STATUS.SUBMITTED);
  assert.equal(record.createdAt, NOW.toISOString());
  assert.equal(accessToken, TOKEN);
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
    cancelledAt: null,
  });

  const serialized = JSON.stringify(request);
  for (const secret of ["12 Chui avenue", "gate code 1234", "Aizada", "555 123 456", TOKEN]) {
    assert.ok(!serialized.includes(secret), `public view leaked ${secret}`);
  }
});

test("stores only a hash of the access token", () => {
  const { store, instance } = service();
  const { accessToken } = instance.createRequest(payload());
  const record = store.get(ID);

  assert.equal(record.accessTokenHash, hashAccessToken(accessToken));
  assert.equal(record.accessToken, undefined);
  assert.ok(!JSON.stringify(record).includes(accessToken));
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
  assert.deepEqual(Object.keys(toPublicView(record)).sort(), [
    "cancelledAt",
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

test("reads a request only with the matching access token", () => {
  const { instance } = service();
  const { accessToken } = instance.createRequest(payload());

  assert.equal(instance.getRequestWithAccess(ID, accessToken).id, ID);
  assert.equal(instance.getRequestWithAccess(ID, "wrong-token"), null);
  assert.equal(instance.getRequestWithAccess(ID, undefined), null);
  assert.equal(
    instance.getRequestWithAccess("0f1d6c8e-4f0b-4c2a-9a4e-2b6f1c3d5e7a", accessToken),
    null,
  );
});

test("cancels a submitted request and is idempotent", () => {
  const { store, instance } = service();
  const { accessToken } = instance.createRequest(payload());

  const first = instance.cancelRequest(ID, accessToken);
  assert.equal(first.request.status, REQUEST_STATUS.CANCELLED);
  assert.equal(first.request.cancelledAt, NOW.toISOString());
  assert.equal(store.get(ID).status, REQUEST_STATUS.CANCELLED);

  const second = instance.cancelRequest(ID, accessToken);
  assert.equal(second.request.status, REQUEST_STATUS.CANCELLED);
  assert.equal(second.request.cancelledAt, NOW.toISOString());
});

test("refuses cancellation without a valid token", () => {
  const { instance } = service();
  instance.createRequest(payload());
  assert.equal(instance.cancelRequest(ID, "wrong-token"), null);
});

test("refuses cancellation once a request has been matched", () => {
  const { store, instance } = service();
  const { accessToken } = instance.createRequest(payload());
  store.save({ ...store.get(ID), status: REQUEST_STATUS.MATCHED });

  assert.throws(
    () => instance.cancelRequest(ID, accessToken),
    (error) => error instanceof RequestStateError && error.code === "INVALID_STATE",
  );
  assert.equal(store.get(ID).status, REQUEST_STATUS.MATCHED);
});

test("countRequests reports stored records for readiness", () => {
  const { instance } = service();
  assert.equal(instance.countRequests(), 0);
  instance.createRequest(payload());
  assert.equal(instance.countRequests(), 1);
});
