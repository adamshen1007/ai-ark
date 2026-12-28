import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { describe, expect, it } from "vitest";

import {
  EphemeralPostgresHarness,
  M06_POSTGRES_ROLES,
  startPostgresContainerWithPortRetry,
} from "./postgres-harness.js";

const portBindingTimeout = new Error(
  "Timed out after 10000ms while waiting for container ports to be bound to the host",
);

describe("disposable PostgreSQL container startup", () => {
  it("returns the first successful container without retrying", async () => {
    const container = {} as StartedPostgreSqlContainer;
    let attempts = 0;
    const result = await startPostgresContainerWithPortRetry(() => {
      attempts += 1;
      return Promise.resolve(container);
    });
    expect(result).toBe(container);
    expect(attempts).toBe(1);
  });

  it("retries the exact transient port-binding timeout once", async () => {
    const container = {} as StartedPostgreSqlContainer;
    let attempts = 0;
    const result = await startPostgresContainerWithPortRetry(() => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(portBindingTimeout);
      return Promise.resolve(container);
    });
    expect(result).toBe(container);
    expect(attempts).toBe(2);
  });

  it("does not retry unrelated startup failures", async () => {
    const failure = new Error("POSTGRES_AUTH_FAILED");
    let attempts = 0;
    await expect(
      startPostgresContainerWithPortRetry(() => {
        attempts += 1;
        return Promise.reject(failure);
      }),
    ).rejects.toBe(failure);
    expect(attempts).toBe(1);
  });

  it("surfaces a repeated port-binding timeout after two attempts", async () => {
    let attempts = 0;
    await expect(
      startPostgresContainerWithPortRetry(() => {
        attempts += 1;
        return Promise.reject(portBindingTimeout);
      }),
    ).rejects.toBe(portBindingTimeout);
    expect(attempts).toBe(2);
  });

  it("exposes exact M06 least-privilege role names and fails closed before start", () => {
    expect(M06_POSTGRES_ROLES).toEqual({
      apiGroup: "ai_ark_m06_api",
      identityReaderGroup: "ai_ark_m06_identity_reader",
      projectionGroup: "ai_ark_m06_projection",
      apiLogin: "ai_ark_m06_api_login",
      projectionLogin: "ai_ark_m06_projection_login",
    });
    const harness = new EphemeralPostgresHarness();
    expect(harness.m06ApiLoginRole).toBe("ai_ark_m06_api_login");
    expect(harness.m06ProjectionLoginRole).toBe("ai_ark_m06_projection_login");
    expect(() => harness.m06ApiRuntimeUri()).toThrow("POSTGRES_HARNESS_ROLE_INVALID");
    expect(() => harness.m06ProjectionRuntimeUri()).toThrow("POSTGRES_HARNESS_ROLE_INVALID");
    expect(() => harness.migrationEnv()).toThrow("POSTGRES_HARNESS_NOT_STARTED");
  });
});
