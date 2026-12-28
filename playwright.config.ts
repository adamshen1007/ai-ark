import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./apps/editorial/e2e",
  testMatch: "**/*.e2e.ts",
  forbidOnly: true,
  fullyParallel: false,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    browserName: "chromium",
    baseURL: process.env.M06_E2E_BASE_URL ?? "http://127.0.0.1:4173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
