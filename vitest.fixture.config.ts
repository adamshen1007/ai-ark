import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["packages/**/*.fixture.test.ts", "apps/**/*.fixture.test.ts"],
    passWithNoTests: false,
    sequence: { concurrent: false },
  },
});
