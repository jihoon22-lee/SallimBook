import assert from "node:assert/strict";
import { test } from "node:test";
import { documentType, HEAD_BYTES } from "../../src/shared/documentType.ts";

const bytes = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

test("a file is known by its first bytes, whatever its name says", () => {
  assert.equal(documentType(bytes("\xff\xd8\xff\xe1\x00\x18Exif")), "image/jpeg");
  assert.equal(documentType(bytes("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")), "image/png");
  assert.equal(documentType(bytes("RIFF\x24\x00\x00\x00WEBPVP8 ")), "image/webp");
  assert.equal(documentType(bytes("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1")), "image/heic");
  assert.equal(documentType(bytes("\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00heic")), "image/heic");
  assert.equal(documentType(bytes("%PDF-1.7\n")), "application/pdf");
  assert.equal(documentType(bytes("\xef\xbb\xbf\n%PDF-1.4\n")), "application/pdf");
});

test("anything else has no type", () => {
  assert.equal(documentType(bytes("")), undefined);
  assert.equal(documentType(bytes("\x00\x00\x00\x20ftypisom\x00\x00\x02\x00")), undefined);
  assert.equal(documentType(bytes("RIFF\x24\x00\x00\x00WAVEfmt ")), undefined);
  assert.equal(documentType(bytes("PK\x03\x04")), undefined);
  assert.equal(documentType(bytes(" ".repeat(HEAD_BYTES) + "%PDF-1.7")), undefined);
});
