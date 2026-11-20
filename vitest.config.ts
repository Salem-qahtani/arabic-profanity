import { defineConfig } from "vitest/config";

export default defineConfig({
  // The golden and property suites sweep ~30k inputs each; under a parallel run on a busy
  // machine they can pass 5s (the default) without anything being wrong.
  test: { include: ["test/**/*.test.ts"], testTimeout: 60_000 },
});
