import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  CLOSED_M06_API_RELATIONS,
  CLOSED_M06_IDENTITY_READ_OVERLAY_RELATIONS,
  CLOSED_M06_PROJECTION_RELATIONS,
  FROZEN_M05_MIGRATION_HASH,
  FROZEN_M05_RUNTIME_MANIFEST_HASH,
  FROZEN_M06_API_RUNTIME_MANIFEST_HASH,
  FROZEN_M06_IDENTITY_READ_OVERLAY_MANIFEST_HASH,
  FROZEN_M06_MIGRATION_HASH,
  FROZEN_M06_PROJECTION_RUNTIME_MANIFEST_HASH,
  FROZEN_MIGRATION_HASHES,
  FROZEN_RUNTIME_MANIFEST_HASH,
  loadMigrations,
  m06MigrationIdentity,
  renderMigrationSql,
  validateM06ApiRuntimePrivilegeManifest,
  validateM06IdentityReadOverlayManifest,
  validateM06ProjectionRuntimePrivilegeManifest,
  // @ts-expect-error JavaScript migration module is exercised directly by this contract test.
} from "../../../scripts/db-common.mjs";

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

describe("M06 migration 005", () => {
  it("loads the three separate canonical manifests and composite ledger identity while preserving frozen predecessors", async () => {
    const migrations = await loadMigrations();
    expect(migrations).toHaveLength(5);

    expect(migrations[0]?.sqlSha256).toBe(FROZEN_MIGRATION_HASHES["001_m01_acquisition_jobs.sql"]);
    expect(migrations[1]?.sqlSha256).toBe(
      FROZEN_MIGRATION_HASHES["002_m02_classification_identity.sql"],
    );
    expect(migrations[2]?.sqlSha256).toBe(FROZEN_MIGRATION_HASHES["003_m04_evidence_binding.sql"]);
    expect(migrations[2]?.manifestSha256).toBe(FROZEN_RUNTIME_MANIFEST_HASH);
    expect(migrations[3]?.sqlSha256).toBe(FROZEN_M05_MIGRATION_HASH);
    expect(migrations[3]?.manifestSha256).toBe(FROZEN_M05_RUNTIME_MANIFEST_HASH);

    const migration = migrations[4];
    expect(migration).toMatchObject({
      version: "005",
      filename: "005_m06_editorial_publication.sql",
      sqlSha256: FROZEN_M06_MIGRATION_HASH,
      manifestHashes: {
        api: FROZEN_M06_API_RUNTIME_MANIFEST_HASH,
        identityReadOverlay: FROZEN_M06_IDENTITY_READ_OVERLAY_MANIFEST_HASH,
        projection: FROZEN_M06_PROJECTION_RUNTIME_MANIFEST_HASH,
      },
    });
    expect(migration?.sha256).toBe(
      m06MigrationIdentity(
        FROZEN_M06_MIGRATION_HASH,
        FROZEN_M06_API_RUNTIME_MANIFEST_HASH,
        FROZEN_M06_IDENTITY_READ_OVERLAY_MANIFEST_HASH,
        FROZEN_M06_PROJECTION_RUNTIME_MANIFEST_HASH,
      ),
    );
    expect(migration?.sha256).not.toBe(migration?.sqlSha256);

    const [apiRaw, overlayRaw, projectionRaw] = await Promise.all([
      readFile(new URL("../migrations/005_m06_api_runtime_privileges.json", import.meta.url)),
      readFile(new URL("../migrations/005_m06_identity_read_overlay.json", import.meta.url)),
      readFile(
        new URL("../migrations/005_m06_projection_runtime_privileges.json", import.meta.url),
      ),
    ]);
    expect(sha256(apiRaw)).toBe(FROZEN_M06_API_RUNTIME_MANIFEST_HASH);
    expect(sha256(overlayRaw)).toBe(FROZEN_M06_IDENTITY_READ_OVERLAY_MANIFEST_HASH);
    expect(sha256(projectionRaw)).toBe(FROZEN_M06_PROJECTION_RUNTIME_MANIFEST_HASH);

    expect(CLOSED_M06_API_RELATIONS).toHaveLength(23);
    expect(CLOSED_M06_IDENTITY_READ_OVERLAY_RELATIONS).toHaveLength(29);
    expect(CLOSED_M06_PROJECTION_RELATIONS).toHaveLength(2);
  });

  it("renders all 24 M06 tables, seeded singletons, exact column-level UPDATE grants, and exact 29-table predecessor overlay", async () => {
    const migrations = await loadMigrations();
    const migration = migrations[4];
    if (!migration) throw new Error("M06_MIGRATION_MISSING");

    const rendered = renderMigrationSql(
      migration.sql,
      "m04_predecessor",
      migration.manifest,
      "fixture_m05_login",
      {
        apiLoginRole: "fixture_m06_api_login",
        projectionLoginRole: "fixture_m06_proj_login",
      },
    );

    expect(rendered).toContain("CREATE SCHEMA ai_ark_m06;");
    expect(rendered).toContain("fixture_m06_api_login");
    expect(rendered).toContain("fixture_m06_proj_login");
    expect(rendered).not.toContain("<M06_");
    expect(rendered).not.toContain("<S>");

    const createdM06Tables: string[] = [
      ...(rendered as string).matchAll(/^CREATE TABLE ai_ark_m06\.([a-z0-9_]+)\s*\(/gmu),
    ].map((match) => match[1] ?? "");
    expect(createdM06Tables).toHaveLength(24);
    expect(new Set(createdM06Tables).size).toBe(24);

    // Seeded singleton rows
    expect(rendered).toContain("VALUES ('global-auth', 1, false);");
    expect(rendered).toContain("VALUES ('GLOBAL_AUTH', 'global-auth', 0, NULL, NULL);");

    // Partial unique indexes on editorial_reviews
    expect(rendered).toContain("editorial_reviews_one_nonterminal_per_draft_idx");
    expect(rendered).toContain("editorial_reviews_one_ready_per_version_idx");

    // Predecessor overlay exact grants
    expect(rendered).toContain(
      'GRANT USAGE ON SCHEMA "m04_predecessor" TO ai_ark_m06_identity_reader;',
    );
    expect(rendered).toContain(
      'GRANT EXECUTE ON FUNCTION "m04_predecessor".m03_m04_lock_predecessor_shared() TO ai_ark_m06_identity_reader;',
    );
    expect(rendered).not.toContain("m03_m04_lock_predecessor_exclusive");
    for (const rel of CLOSED_M06_IDENTITY_READ_OVERLAY_RELATIONS as readonly string[]) {
      expect(rendered).toContain(
        `GRANT SELECT ON TABLE "m04_predecessor".${rel} TO ai_ark_m06_identity_reader;`,
      );
    }

    // Column-level UPDATE grants only; never table-level UPDATE or DELETE
    expect(rendered).not.toMatch(/GRANT [^(\n]*\bDELETE\b/u);
    expect(rendered).not.toMatch(/GRANT [^(\n]*\bTRUNCATE\b/u);
    expect(rendered).toContain(
      "GRANT UPDATE (auth_set_version,bootstrap_completed) ON TABLE ai_ark_m06.global_auth_guard TO ai_ark_m06_api;",
    );
    expect(rendered).not.toContain("ON TABLE ai_ark_m06.outbox_delivery TO ai_ark_m06_api;");
    expect(rendered).toContain(
      "GRANT SELECT ON TABLE ai_ark_m06.outbox_events TO ai_ark_m06_projection;",
    );
    expect(rendered).toContain(
      "GRANT UPDATE (attempt_count,delivered_at_or_null,delivery_version,last_error_code_or_null,lease_expires_at_or_null,lease_owner_or_null,status) ON TABLE ai_ark_m06.outbox_delivery TO ai_ark_m06_projection;",
    );
  });

  it("rejects drifted or non-canonical M06 privilege manifests", async () => {
    const [apiRaw, overlayRaw, projectionRaw] = await Promise.all([
      readFile(new URL("../migrations/005_m06_api_runtime_privileges.json", import.meta.url)),
      readFile(new URL("../migrations/005_m06_identity_read_overlay.json", import.meta.url)),
      readFile(
        new URL("../migrations/005_m06_projection_runtime_privileges.json", import.meta.url),
      ),
    ]);

    expect(() => {
      validateM06ApiRuntimePrivilegeManifest(apiRaw.subarray(0, -1));
    }).toThrow("M06_API_RUNTIME_PRIVILEGE_MANIFEST_INVALID");
    expect(() => {
      validateM06ApiRuntimePrivilegeManifest(
        Buffer.from(apiRaw.toString("utf8").replace('"SELECT"]', '"SELECT","INSERT"]')),
      );
    }).toThrow("M06_API_RUNTIME_PRIVILEGE_MANIFEST_INVALID");

    expect(() => {
      validateM06IdentityReadOverlayManifest(overlayRaw.subarray(0, -1));
    }).toThrow("M06_IDENTITY_READ_OVERLAY_MANIFEST_INVALID");
    expect(() => {
      validateM06IdentityReadOverlayManifest(
        Buffer.from(
          overlayRaw
            .toString("utf8")
            .replace("m03_m04_lock_predecessor_shared()", "m03_m04_lock_predecessor_exclusive()"),
        ),
      );
    }).toThrow("M06_IDENTITY_READ_OVERLAY_MANIFEST_INVALID");

    expect(() => {
      validateM06ProjectionRuntimePrivilegeManifest(projectionRaw.subarray(0, -1));
    }).toThrow("M06_PROJECTION_RUNTIME_PRIVILEGE_MANIFEST_INVALID");
    expect(() => {
      validateM06ProjectionRuntimePrivilegeManifest(
        Buffer.from(projectionRaw.toString("utf8").replace('"SELECT"]', '"SELECT","INSERT"]')),
      );
    }).toThrow("M06_PROJECTION_RUNTIME_PRIVILEGE_MANIFEST_INVALID");
  });
});
