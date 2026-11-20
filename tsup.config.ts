import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node20",
  // obscenity stays a runtime dependency (never bundled), so its own MIT notice ships with it.
  external: ["obscenity"],
});
