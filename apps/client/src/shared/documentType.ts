import type { components } from "@sallimbook/api-client";

export type UploadMime = components["schemas"]["DocumentCreate"]["mime_type"];

/** How much of a file is enough to tell what it is. */
export const HEAD_BYTES = 1024;

const HEIC_BRANDS = ["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"];

/** What a file is by its first bytes. Phones and pickers often get its name or type wrong. */
export function documentType(head: Uint8Array): UploadMime | undefined {
  const text = String.fromCharCode(...head.subarray(0, HEAD_BYTES));
  if (text.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (text.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (text.startsWith("RIFF") && text.startsWith("WEBP", 8)) return "image/webp";
  // Videos share the "ftyp" box, so the brand after it decides.
  if (text.startsWith("ftyp", 4) && HEIC_BRANDS.includes(text.slice(8, 12))) return "image/heic";
  // A few bytes may come before the header of a PDF.
  return text.includes("%PDF-") ? "application/pdf" : undefined;
}
