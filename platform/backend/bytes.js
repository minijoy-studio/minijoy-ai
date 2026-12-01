const encoder = new TextEncoder();

// Body and provider limits are expressed in UTF-8 bytes, not UTF-16 code units.
export function utf8Length(value) {
  if (typeof value !== "string") {
    throw new TypeError("utf8Length expects a string.");
  }
  return encoder.encode(value).byteLength;
}
