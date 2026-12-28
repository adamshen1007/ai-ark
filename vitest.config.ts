import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/.react-router/**",
      "**/*.e2e.ts",
      "**/*.e2e.test.ts",
    ],
    globals: false,
    passWithNoTests: false,
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
