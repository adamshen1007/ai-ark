import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  classifyBootstrap,
  databaseConfiguration,
  FROZEN_M06_API_RUNTIME_MANIFEST_HASH,
  FROZEN_M06_IDENTITY_READ_OVERLAY_MANIFEST_HASH,
  FROZEN_M06_MIGRATION_HASH,
  FROZEN_M06_PROJECTION_RUNTIME_MANIFEST_HASH,
  loadMigrations,
  m04MigrationIdentity,
  m06MigrationIdentity,
  renderMigrationSql,
  safeDatabaseErrorCode,
  validateDatabaseSchemaName,
  validateDatabaseTarget,
  validateM06ApiRuntimePrivilegeManifest,
  validateM06IdentityReadOverlayManifest,
  validateM06ProjectionRuntimePrivilegeManifest,
  validateRuntimePrivilegeManifest,
} from "./db-common.mjs";

describe("M04 database command safety", () => {
  it("accepts only explicit local/test allowlisted targets", () => {
    expect(
      validateDatabaseTarget({
        databaseUrl: ["postgres://user", "fixture-only@127.0.0.1:5432/ai_ark_test"].join(":"),
        environment: "test",
        allowedHosts: "127.0.0.1,localhost",
      }).hostname,
    ).toBe("127.0.0.1");
    expect(() =>
      validateDatabaseTarget({
        databaseUrl: ["postgres://user", "fixture-only@db.example.test:5432/ai_ark"].join(":"),
        environment: "production",
        allowedHosts: "db.example.test",
      }),
    ).toThrow("M04_DATABASE_ENVIRONMENT_PROHIBITED");
    expect(() =>
      validateDatabaseTarget({
        databaseUrl: ["postgres://user", "fixture-only@db.example.test:5432/ai_ark"].join(":"),
        environment: "test",
        allowedHosts: "db.example.test",
      }),
    ).toThrow("M04_DATABASE_HOST_NOT_LOOPBACK");
  });

  it("classifies only exact committed migration prefixes", () => {
    expect(
      classifyBootstrap([], ["source_snapshots", "acquisition_jobs", "acquisition_results"]),
    ).toBe(0);
    expect(
      classifyBootstrap(
        ["source_snapshots", "acquisition_jobs", "acquisition_results"],
        ["source_snapshots", "acquisition_jobs", "acquisition_results"],
      ),
    ).toBe(1);
    expect(() =>
      classifyBootstrap(
        ["source_snapshots"],
        ["source_snapshots", "acquisition_jobs", "acquisition_results"],
      ),
    ).toThrow("M04_DATABASE_BOOTSTRAP_INVALID");
  });

  it("catalogs views, sequences, types, domains, and row policies", async () => {
    const source = await readFile(new URL("./db-common.mjs", import.meta.url), "utf8");
    for (const catalogClass of ["relation", "sequence", "type", "domain", "policy"])
      expect(source).toContain(`'${catalogClass}' object_kind`);
  });

  it("maps unrestricted database errors to a closed non-sensitive code", () => {
    const hostile = new Error(
      "connection failed for postgres://private-user:private-password@host/private-db; SELECT secret",
    );
    expect(safeDatabaseErrorCode(hostile, "M04_DATABASE_VALIDATION_FAILED")).toBe(
      "M04_DATABASE_VALIDATION_FAILED",
    );
    expect(safeDatabaseErrorCode(new Error("M04_SCHEMA_CATALOG_DRIFT"), "fallback")).toBe(
      "M04_SCHEMA_CATALOG_DRIFT",
    );
    for (const code of [
      "M04_DATABASE_SCHEMA_GUARD_FAILED",
      "M04_IDEMPOTENCY_COLLATION_DRIFT",
      "M05_RUNTIME_PRIVILEGE_MANIFEST_INVALID",
      "M06_API_RUNTIME_PRIVILEGE_MANIFEST_INVALID",
      "M06_IDENTITY_READ_OVERLAY_MANIFEST_INVALID",
      "M06_PROJECTION_RUNTIME_PRIVILEGE_MANIFEST_INVALID",
      "M06_SCHEMA_CATALOG_DRIFT",
      "M06_IMMUTABILITY_TRIGGER_DRIFT",
      "M06_DATABASE_ROLE_AUTHORITY_DRIFT",
    ]) {
      expect(safeDatabaseErrorCode(new Error(code), "fallback")).toBe(code);
    }
  });

  it("accepts only exact non-system PostgreSQL schema identifiers", () => {
    expect(validateDatabaseSchemaName("public")).toBe("public");
    expect(validateDatabaseSchemaName("m04_runtime_1")).toBe("m04_runtime_1");
    for (const invalid of [
      "pg_catalog",
      "pg_temp_1",
      "information_schema",
      "Upper",
      "quoted-name",
      "évidence",
      `a${"b".repeat(63)}`,
    ])
      expect(() => validateDatabaseSchemaName(invalid), invalid).toThrow(
        "M04_DATABASE_SCHEMA_INVALID",
      );
  });

  it("binds canonical runtime grants into migration 003 ledger identity", async () => {
    const raw = await readFile(
      new URL("../packages/job-queue/migrations/003_m04_runtime_privileges.json", import.meta.url),
    );
    const manifest = validateRuntimePrivilegeManifest(raw);
    expect(manifest.schemaVersion).toBe("M04_RUNTIME_PRIVILEGES_V2");
    expect(manifest.groups.map(({ role }) => role)).toEqual([
      "M01_M02_WRITER_GROUP",
      "M04_RUNTIME_GROUP",
    ]);
    expect(manifest.groups.map(({ sequences }) => sequences)).toEqual([
      [{ name: "m02_rejected_command_audits_id_seq", operations: ["USAGE"] }],
      [],
    ]);
    const migrations = await loadMigrations();
    const m04 = migrations[2];
    expect(m04.manifestSha256).toBe(createHash("sha256").update(raw).digest("hex"));
    expect(m04.sha256).toBe(m04MigrationIdentity(m04.sqlSha256, m04.manifestSha256));
    expect(m04.sha256).not.toBe(m04.sqlSha256);
    expect(m04MigrationIdentity(m04.sqlSha256, "0".repeat(64))).not.toBe(m04.sha256);
    for (const changed of [
      raw.subarray(0, -1),
      Buffer.from(`${raw.toString("utf8").trimEnd()}  \n`),
      Buffer.from(raw.toString("utf8").replace("M04_RUNTIME_GROUP", "M04_RUNTIME_GROUPX")),
      Buffer.from(
        raw.toString("utf8").replace("M04_RUNTIME_PRIVILEGES_V2", "M04_RUNTIME_PRIVILEGES_V1"),
      ),
      Buffer.from(raw.toString("utf8").replace(',"sequences":[]', "")),
      Buffer.from(
        raw.toString("utf8").replace('"operations":["USAGE"]', '"operations":["SELECT"]'),
      ),
      Buffer.from(
        raw
          .toString("utf8")
          .replace(
            '"m02_rejected_command_audits_id_seq"',
            '"m02_rejected_command_audits_id_seq_extra"',
          ),
      ),
      Buffer.from(raw.toString("utf8").replace('"SELECT","INSERT"', '"INSERT","SELECT"')),
    ])
      expect(() => validateRuntimePrivilegeManifest(changed)).toThrow(
        "M04_RUNTIME_PRIVILEGE_MANIFEST_INVALID",
      );
  });

  it("binds all three M06 canonical manifests into migration 005 composite ledger identity", async () => {
    const [apiRaw, overlayRaw, projectionRaw] = await Promise.all([
      readFile(
        new URL(
          "../packages/job-queue/migrations/005_m06_api_runtime_privileges.json",
          import.meta.url,
        ),
      ),
      readFile(
        new URL(
          "../packages/job-queue/migrations/005_m06_identity_read_overlay.json",
          import.meta.url,
        ),
      ),
      readFile(
        new URL(
          "../packages/job-queue/migrations/005_m06_projection_runtime_privileges.json",
          import.meta.url,
        ),
      ),
    ]);

    const apiManifest = validateM06ApiRuntimePrivilegeManifest(apiRaw);
    const overlayManifest = validateM06IdentityReadOverlayManifest(overlayRaw);
    const projectionManifest = validateM06ProjectionRuntimePrivilegeManifest(projectionRaw);
    expect(apiManifest.schemaVersion).toBe("M06_API_RUNTIME_PRIVILEGES_V1");
    expect(overlayManifest.schemaVersion).toBe("M06_IDENTITY_READ_OVERLAY_V1");
    expect(projectionManifest.schemaVersion).toBe("M06_PROJECTION_RUNTIME_PRIVILEGES_V1");

    const migrations = await loadMigrations();
    expect(migrations).toHaveLength(5);
    const m06 = migrations[4];
    expect(m06.version).toBe("005");
    expect(m06.filename).toBe("005_m06_editorial_publication.sql");
    expect(m06.sqlSha256).toBe(FROZEN_M06_MIGRATION_HASH);
    expect(m06.manifestHashes).toEqual({
      api: FROZEN_M06_API_RUNTIME_MANIFEST_HASH,
      identityReadOverlay: FROZEN_M06_IDENTITY_READ_OVERLAY_MANIFEST_HASH,
      projection: FROZEN_M06_PROJECTION_RUNTIME_MANIFEST_HASH,
    });
    expect(m06.sha256).toBe(
      m06MigrationIdentity(
        FROZEN_M06_MIGRATION_HASH,
        FROZEN_M06_API_RUNTIME_MANIFEST_HASH,
        FROZEN_M06_IDENTITY_READ_OVERLAY_MANIFEST_HASH,
        FROZEN_M06_PROJECTION_RUNTIME_MANIFEST_HASH,
      ),
    );
    expect(
      m06MigrationIdentity(
        FROZEN_M06_MIGRATION_HASH,
        "0".repeat(64),
        FROZEN_M06_IDENTITY_READ_OVERLAY_MANIFEST_HASH,
        FROZEN_M06_PROJECTION_RUNTIME_MANIFEST_HASH,
      ),
    ).not.toBe(m06.sha256);

    const rendered = renderMigrationSql(m06.sql, "custom_predecessor", m06.manifest);
    expect(rendered).toContain("CREATE SCHEMA ai_ark_m06;");
    expect(rendered).toContain(
      'GRANT USAGE ON SCHEMA "custom_predecessor" TO ai_ark_m06_identity_reader;',
    );
    expect(rendered).not.toContain("<M06_");
  });

  it("requires distinct validated M06 API and projection login roles in databaseConfiguration", () => {
    const validEnv = {
      AI_ARK_DATABASE_URL: ["postgres://owner", "fixture@127.0.0.1:5432/ai_ark_test"].join(":"),
      AI_ARK_DATABASE_ENVIRONMENT: "test",
      AI_ARK_DATABASE_ALLOWED_HOSTS: "127.0.0.1",
      AI_ARK_DATABASE_OWNERSHIP_SENTINEL: "fixture-disposable-sentinel",
      AI_ARK_M04_DATABASE_LOGIN_ROLE: "ai_ark_m04_login",
      AI_ARK_M01_M02_DATABASE_LOGIN_ROLE: "ai_ark_m01_m02_login",
      AI_ARK_M05_DATABASE_LOGIN_ROLE: "ai_ark_m05_login",
      AI_ARK_M06_API_DATABASE_LOGIN_ROLE: "ai_ark_m06_api_login",
      AI_ARK_M06_PROJECTION_DATABASE_LOGIN_ROLE: "ai_ark_m06_projection_login",
    };
    expect(databaseConfiguration(validEnv)).toMatchObject({
      m06ApiLoginRole: "ai_ark_m06_api_login",
      m06ProjectionLoginRole: "ai_ark_m06_projection_login",
    });
    expect(() =>
      databaseConfiguration({ ...validEnv, AI_ARK_M06_API_DATABASE_LOGIN_ROLE: "" }),
    ).toThrow("M04_DATABASE_CONFIGURATION_REQUIRED");
    expect(() =>
      databaseConfiguration({
        ...validEnv,
        AI_ARK_M06_PROJECTION_DATABASE_LOGIN_ROLE: "ai_ark_m06_api_login",
      }),
    ).toThrow("M04_DATABASE_ROLE_CONFIGURATION_INVALID");

    // Predecessor M04/M05 env objects omitting both M06 role keys default to standard M06 login roles,
    // while partial M06 role specification fails closed.
    const {
      AI_ARK_M06_API_DATABASE_LOGIN_ROLE: _api,
      AI_ARK_M06_PROJECTION_DATABASE_LOGIN_ROLE: _proj,
      ...legacyM05Env
    } = validEnv;
    void _api;
    void _proj;
    expect(databaseConfiguration(legacyM05Env)).toMatchObject({
      m06ApiLoginRole: "ai_ark_m06_api_login",
      m06ProjectionLoginRole: "ai_ark_m06_projection_login",
    });
    expect(() =>
      databaseConfiguration({ ...legacyM05Env, AI_ARK_M06_API_DATABASE_LOGIN_ROLE: "custom_api" }),
    ).toThrow("M04_DATABASE_CONFIGURATION_REQUIRED");
  });
});
