import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["packages/**/*.adversarial.test.ts", "apps/**/*.adversarial.test.ts"],
    passWithNoTests: false,
    sequence: { concurrent: false },
  },
});
