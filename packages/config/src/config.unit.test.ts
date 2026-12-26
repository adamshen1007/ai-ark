import { describe, expect, it } from "vitest";

import { parseEnvironment, redactedEnvironment } from "./index.js";

describe("environment schema", () => {
  it("provides safe local defaults", () => {
    expect(parseEnvironment({})).toEqual({ NODE_ENV: "development", LOG_LEVEL: "info" });
  });

  it("rejects malformed configured URLs", () => {
    expect(() => parseEnvironment({ DATABASE_URL: "not-a-url" })).toThrow();
  });

  it("redacts provider credentials and embedded URL credentials while keeping credential-free URLs intact", () => {
    const environment = parseEnvironment({
      GITHUB_TOKEN: "secret",
      AI_PROVIDER_API_KEY: "secret",
      DATABASE_URL: "postgres://dbuser:supersecret@localhost:5432/ai_ark",
      OBJECT_STORAGE_ENDPOINT: "https://storage.example.test/bucket",
    });
    const redacted = redactedEnvironment(environment);
    expect(redacted).toMatchObject({
      GITHUB_TOKEN: "[REDACTED]",
      AI_PROVIDER_API_KEY: "[REDACTED]",
      DATABASE_URL: "postgres://***:***@localhost:5432/ai_ark",
      OBJECT_STORAGE_ENDPOINT: "https://storage.example.test/bucket",
    });
    expect(redacted.DATABASE_URL).not.toContain("dbuser");
    expect(redacted.DATABASE_URL).not.toContain("supersecret");
  });
});
