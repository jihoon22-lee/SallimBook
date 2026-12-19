import { readFileSync } from "node:fs";
import { URL } from "node:url";

const catalog = JSON.parse(
  readFileSync(new URL("../../../packages/test-fixtures/catalog.json", import.meta.url), "utf8"),
);
export const boundaries = catalog.edge_cases;
export function vector(id) {
  const fixture = catalog.vectors.find((v) => v.id === id);
  if (!fixture) throw new Error("Unknown household fixture " + id);
  return fixture;
}
