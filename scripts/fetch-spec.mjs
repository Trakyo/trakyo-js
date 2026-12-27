// Refresh spec/openapi.json from the live API. CI runs this and fails on a diff,
// so the generated types never drift from what api.trakyo.io serves.
import { writeFile } from "node:fs/promises";
const res = await fetch(process.env.TRAKYO_SPEC_URL ?? "https://api.trakyo.io/openapi.json");
if (!res.ok) throw new Error(`spec fetch failed: ${res.status}`);
const spec = await res.json();
await writeFile(new URL("../spec/openapi.json", import.meta.url), JSON.stringify(spec, null, 2) + "\n");
console.log(`spec: ${Object.keys(spec.paths).length} paths`);
