import { defineConfig } from "tsup";
import pkg from "./package.json" with { type: "json" };

const define = { __TRAKYO_VERSION__: JSON.stringify(pkg.version) };

export default defineConfig([
  { entry: { index: "src/index.ts" }, format: ["esm", "cjs"], dts: true, clean: true, target: "es2022", define },
  { entry: { cli: "src/cli/main.ts" }, format: ["esm"], target: "node20", banner: { js: "#!/usr/bin/env node" }, define },
]);
