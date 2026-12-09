import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // The CLI tests spawn the built CLI several times per test, which takes longer than 5 s on a loaded machine.
    testTimeout: 30_000,
  },
});
