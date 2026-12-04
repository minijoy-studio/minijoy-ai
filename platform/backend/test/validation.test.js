import test from "node:test";
import assert from "node:assert/strict";
import {
  assertValid,
  boolean,
  enumValue,
  enumValueOr,
  httpsUrl,
  integer,
  optionalInteger,
  optionalText,
  plainObject,
  text,
} from "../validation.js";
import { ValidationError } from "../errors.js";
import { utf8Length } from "../bytes.js";

test("text trims and returns the normalized string", () => {
  assert.equal(text("  hello  ", { field: "name" }), "hello");
  assert.equal(text("  hello  ", { field: "name", trim: false }), "  hello  ");
});

test("text rejects missing, blank and non-string values", () => {
  for (const value of [undefined, null, "", "   "]) {
    assert.throws(() => text(value, { field: "prompt" }), error => {
      assert.ok(error instanceof ValidationError);
      assert.equal(error.status, 400);
      assert.equal(error.code, "validation_error");
      assert.equal(error.message, "prompt is required.");
      assert.deepEqual(error.details, [{ field: "prompt", message: "prompt is required." }]);
      return true;
    });
  }
  assert.throws(
    () => text(42, { field: "prompt" }),
    /prompt must be a string\./,
  );
});

test("text enforces character and UTF-8 byte limits", () => {
  assert.equal(utf8Length("😀"), 4);
  assert.throws(
    () => text("😀😀😀", { field: "prompt", maxBytes: 4 }),
    /prompt must be 4 UTF-8 bytes or fewer\./,
  );
  assert.throws(
    () => text("abcd", { field: "prompt", max: 3 }),
    /prompt must be 3 characters or fewer\./,
  );
});

test("text pattern checks are not stateful across calls", () => {
  const pattern = /b/g;
  assert.equal(text("abc", { field: "name", pattern }), "abc");
  assert.equal(text("abc", { field: "name", pattern }), "abc");
  assert.throws(
    () => text("xyz", { field: "name", pattern, message: "name must contain b." }),
    /name must contain b\./,
  );
});

test("optionalText treats missing and blank values as absent", () => {
  assert.equal(optionalText(undefined), undefined);
  assert.equal(optionalText(null), undefined);
  assert.equal(optionalText("   "), undefined);
  assert.equal(optionalText("  hi  "), "hi");
  assert.throws(() => optionalText(7), /value must be a string\./);
});

test("integer enforces type and bounds", () => {
  assert.equal(integer(5, { field: "duration" }), 5);
  assert.equal(integer(1, { field: "duration", min: 1, max: 15 }), 1);
  assert.throws(
    () => integer(0, { field: "duration", min: 1 }),
    /duration must be 1 or greater\./,
  );
  assert.throws(
    () => integer(16, { field: "duration", max: 15 }),
    /duration must be 15 or less\./,
  );
  assert.throws(
    () => integer(1.5, { field: "duration" }),
    /duration must be an integer\./,
  );
  assert.throws(
    () => integer("5", { field: "duration" }),
    /duration must be an integer\./,
  );
  assert.equal(optionalInteger(undefined), undefined);
});

test("boolean accepts only booleans and supports a fallback", () => {
  assert.equal(boolean(true), true);
  assert.equal(boolean(undefined, { fallback: false }), false);
  assert.throws(() => boolean("true"), /value must be true or false\./);
  assert.equal(boolean(undefined, { required: false }), undefined);
});

test("enumValue lists allowed values without echoing caller input", () => {
  assert.equal(enumValue("a", { field: "mode", allowed: ["a", "b"] }), "a");
  assert.throws(() => enumValue("<script>", { field: "mode", allowed: ["a", "b"] }), error => {
    assert.match(error.message, /mode must be one of: a, b\./);
    assert.doesNotMatch(error.message, /script/);
    return true;
  });
  assert.equal(enumValue(undefined, { field: "mode", allowed: ["a"], required: false }), undefined);
});

test("enumValueOr returns a validated fallback", () => {
  assert.equal(enumValueOr("b", { allowed: ["a", "b"], fallback: "a" }), "b");
  assert.equal(enumValueOr("nope", { allowed: ["a", "b"], fallback: "a" }), "a");
  assert.equal(enumValueOr(undefined, { allowed: ["a", "b"], fallback: "a" }), "a");
  assert.throws(
    () => enumValueOr("a", { allowed: ["a"], fallback: "b" }),
    /fallback must be one of the allowed values\./,
  );
});

test("httpsUrl accepts public HTTPS URLs and rejects unsafe forms", () => {
  assert.equal(
    httpsUrl("https://cdn.example.com/a.png", { field: "imageUrl" }),
    "https://cdn.example.com/a.png",
  );
  for (const value of [
    "http://cdn.example.com/a.png",
    "javascript:alert(1)",
    "https://user:pass@cdn.example.com/a.png",
    "not a url",
  ]) {
    assert.throws(() => httpsUrl(value, { field: "imageUrl" }), /imageUrl must be a valid HTTPS URL\./);
  }
  assert.throws(
    () => httpsUrl("https://evil.example.com/a.png", { field: "imageUrl", allowedHosts: ["cdn.example.com"] }),
    /imageUrl host is not allowed\./,
  );
  assert.equal(
    httpsUrl("https://cdn.example.com/a.png", { field: "imageUrl", allowedHosts: ["cdn.example.com"] }),
    "https://cdn.example.com/a.png",
  );
});

test("plainObject accepts JSON objects only", () => {
  assert.deepEqual(plainObject({ a: 1 }), { a: 1 });
  const bare = Object.create(null);
  assert.equal(plainObject(bare), bare);
  assert.throws(() => plainObject([]), /value must be an object\./);
  assert.throws(() => plainObject(null), /value is required\./);
  assert.throws(() => plainObject("x"), /value must be an object\./);
});

test("validators collect every issue for a single 400 response", () => {
  const issues = [];
  assert.equal(text(undefined, { field: "name" }, issues), undefined);
  assert.equal(integer(0, { field: "count", min: 1 }, issues), undefined);

  assert.deepEqual(issues, [
    { field: "name", message: "name is required." },
    { field: "count", message: "count must be 1 or greater." },
  ]);
  assert.throws(() => assertValid(issues), error => {
    assert.ok(error instanceof ValidationError);
    assert.equal(error.message, "name is required.");
    assert.equal(error.details.length, 2);
    return true;
  });
});

test("assertValid accepts an empty issue list and rejects a non-array", () => {
  assert.doesNotThrow(() => assertValid([]));
  assert.throws(() => assertValid(null), /issues must be an array\./);
});
