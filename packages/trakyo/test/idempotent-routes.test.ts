import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { IDEMPOTENT_POSTS } from "../src/client.js";

const spec = JSON.parse(readFileSync(new URL("../../../spec/openapi.json", import.meta.url), "utf8")) as {
  paths: Record<string, Record<string, unknown>>;
};
// A concrete path for each POST in the spec, with a sample value for each {param}.
const posts = Object.entries(spec.paths)
  .filter(([, ops]) => "post" in ops)
  .map(([p]) => p.replace(/\{[^}]+\}/g, "x1"));

describe("IDEMPOTENT_POSTS", () => {
  it.each(IDEMPOTENT_POSTS.map((r) => [r.source, r]))("%s is a POST in the published spec", (_src, re) => {
    expect(posts.some((p) => re.test(p))).toBe(true);
  });
});
