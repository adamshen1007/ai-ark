/* eslint-disable @typescript-eslint/no-non-null-assertion -- test receipts assert presence with prior expect() checks before dereferencing */
import { randomBytes } from "node:crypto";

import { verifyAuditChainV1 } from "@ai-ark/audit";
import { deriveDraftFieldsFromClosure, M06EditorialServiceV1 } from "@ai-ark/editorial";
import { createM06PostgresRuntimeBundle } from "@ai-ark/job-queue";
import {
  IdempotentOutboxProjectionSinkV1,
  M06OutboxProjectionConsumerV1,
  M06PublicationServiceV1,
  verifyPublicationSnapshotIntegrityV1,
} from "@ai-ark/publication";
import { generateOpaqueId } from "@ai-ark/security";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// @ts-expect-error JavaScript migration CLI module has no TypeScript declaration file.
import { migrate as rawDbMigrate } from "../../../scripts/db-migrate.mjs";
// @ts-expect-error JavaScript validation CLI module has no TypeScript declaration file.
import { validate as rawDbValidate } from "../../../scripts/db-validate.mjs";
import { seedM06PostgresFixture, type SeededM06PostgresFixtureV1 } from "./m06-db-fixture.js";
import { EphemeralPostgresHarness } from "./postgres-harness.js";

const runDbMigrate = rawDbMigrate as (
  env: Readonly<Record<string, string>>,
) => Promise<{ readonly appliedFrom: number; readonly total: number }>;

const runDbValidate = rawDbValidate as (env: Readonly<Record<string, string>>) => Promise<unknown>;

const ALL_24_M06_TABLES = [
  "audit_chain_heads",
  "audit_events",
  "auth_transitions",
  "blocker_overrides",
  "command_requests",
  "current_publications",
  "delegations",
  "editorial_reviews",
  "field_decisions",
  "global_auth_guard",
  "invitations",
  "outbox_delivery",
  "outbox_events",
  "principals",
  "publication_provenance",
  "publication_snapshots",
  "publication_status_transitions",
  "resource_command_guards",
  "review_blockers",
  "review_source_chunks",
  "review_sources",
  "reviewer_notes",
  "role_assignments",
  "sessions",
] as const;

describe("M06 migration 005, ACL/overlay drift detection, actual-LOGIN privileges, and pg_dump/pg_restore recovery (§14 #11)", () => {
  const harness = new EphemeralPostgresHarness();
  let fixture: SeededM06PostgresFixtureV1;
  let approvedSnapshotId: string;

  beforeAll(async () => {
    fixture = await seedM06PostgresFixture(harness);

    // Run one full editorial -> publication approval so backup/recovery exercises real M06 data & hash chains.
    const editorialService = new M06EditorialServiceV1({
      txPort: fixture.runtimeBundle.transactionPort,
      editorialStore: fixture.runtimeBundle.editorialStore,
      authStore: fixture.runtimeBundle.authStore,
      auditStore: fixture.runtimeBundle.auditStore,
      historicalDraftClosurePort: fixture.historicalDraftReadPort,
      identityApprovalClosurePort: fixture.runtimeBundle.identityClosurePort,
      sourceEvidenceReadPort: fixture.runtimeBundle.sourceEvidencePort,
    });
    const publicationService = new M06PublicationServiceV1({
      txPort: fixture.runtimeBundle.transactionPort,
      publicationStore: fixture.runtimeBundle.publicationStore,
      editorialStore: fixture.runtimeBundle.editorialStore,
      authStore: fixture.runtimeBundle.authStore,
      auditStore: fixture.runtimeBundle.auditStore,
      identityApprovalClosurePort: fixture.runtimeBundle.identityClosurePort,
      sourceEvidenceReadPort: fixture.runtimeBundle.sourceEvidencePort,
    });

    const opened = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-mr-open-1",
      draftRevisionId: fixture.ids.draftRevisionId,
      expectedDraftRecordFingerprint: fixture.ids.draftRecordFingerprint,
      expectedInputFingerprint: fixture.ids.draftInputFingerprint,
      expectedResourceIdentityId: fixture.ids.resourceIdentityId,
      expectedResourceVersionIdentityId: fixture.ids.resourceVersionIdentityId,
      expectedSourceSnapshotId: fixture.ids.sourceSnapshotId,
      expectedSourceRevision: fixture.ids.sourceRevision,
      expectedResourceGuardVersionOrNull: null,
    });
    expect(opened.kind).toBe("ACCEPTED");
    if (opened.kind !== "ACCEPTED") throw new Error("M06_MR_OPEN_FAILED");

    const reviewId = opened.objectId;
    let revVer = opened.versions.reviewVersionOrNull!;
    let decVer = opened.versions.decisionSetVersionOrNull!;
    let blkVer = opened.versions.blockerSetVersionOrNull!;
    const ovrVer = opened.versions.overrideSetVersionOrNull!;

    const derived = deriveDraftFieldsFromClosure(fixture.closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) throw new Error("M06_MR_DERIVE_FAILED");

    for (const field of derived.fields) {
      const dec = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RecordFieldDecision",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `m06-mr-dec-${field.fieldKey}`,
        reviewId,
        fieldKey: field.fieldKey,
        decision: "ACCEPT",
        replacementOrNull: null,
        reasonCode: "SOURCE_CONFIRMED",
        noteOrNull: null,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedFieldVersion: 0,
      });
      expect(dec.kind).toBe("ACCEPTED");
      if (dec.kind === "ACCEPTED") {
        revVer = dec.versions.reviewVersionOrNull!;
        decVer = dec.versions.decisionSetVersionOrNull!;
      }
    }

    const ev = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "EvaluateReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-mr-eval-1",
      reviewId,
      expectedReviewVersion: revVer,
      expectedDecisionSetVersion: decVer,
      expectedBlockerSetVersion: blkVer,
      expectedOverrideSetVersion: ovrVer,
    });
    expect(ev.kind).toBe("ACCEPTED");
    if (ev.kind === "ACCEPTED") {
      revVer = ev.versions.reviewVersionOrNull!;
      blkVer = ev.versions.blockerSetVersionOrNull!;
    }

    const app = await publicationService.executeCommand(fixture.principals.admin2.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "ApproveInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-mr-approve-1",
      reviewId,
      expectedReviewVersion: revVer,
      expectedDecisionSetVersion: decVer,
      expectedBlockerSetVersion: blkVer,
      expectedOverrideSetVersion: ovrVer,
      expectedPointerVersion: 1,
      delegationIdOrNull: null,
    });
    expect(app.kind).toBe("ACCEPTED");
    if (app.kind !== "ACCEPTED") throw new Error("M06_MR_APPROVE_FAILED");
    approvedSnapshotId = app.createdRecordIdOrNull!;
  }, 120_000);

  afterAll(async () => {
    await fixture.cleanup();
    await harness.stop();
  }, 60_000);

  it("applies blank DB through migration 005 idempotently and passes db:validate", async () => {
    const freshDb = `m06_blank_${randomBytes(4).toString("hex")}`;
    const sentinel = `m06-blank-sentinel-${randomBytes(4).toString("hex")}`;
    await fixture.pools.owner.query(`CREATE DATABASE ${freshDb}`);
    await fixture.pools.owner.query(
      `COMMENT ON DATABASE ${freshDb} IS 'ai-ark-m04-disposable:${sentinel}'`,
    );

    const env = harness.migrationEnv({ databaseName: freshDb, sentinel });
    const firstRun = await runDbMigrate(env);
    expect(firstRun.total).toBe(5);
    expect(firstRun.appliedFrom).toBe(0);

    // Idempotent re-run applies 0 additional migrations.
    const secondRun = await runDbMigrate(env);
    expect(secondRun.total).toBe(5);
    expect(secondRun.appliedFrom).toBe(5);

    // Full db:validate passes cleanly (M04 180-cell + post-005 31-cell overlay + M05 + M06 column ACL + actual-LOGIN).
    await expect(runDbValidate(env)).resolves.toBeDefined();

    // Verify exact 24 M06 tables exist.
    const freshUrl = new URL(harness.connectionUri());
    freshUrl.pathname = `/${freshDb}`;
    const checkPool = new Pool({ connectionString: freshUrl.toString(), max: 2 });
    try {
      const tables = await checkPool.query<{ relname: string }>(
        `SELECT c.relname
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'ai_ark_m06' AND c.relkind IN ('r', 'p')
          ORDER BY c.relname COLLATE "C"`,
      );
      expect(tables.rows.map((r) => r.relname)).toEqual([...ALL_24_M06_TABLES]);
    } finally {
      await checkPool.end();
    }
  }, 60_000);

  it("detects predecessor M04/overlay drift and ai_ark_m06 column-level ACL drift in db:validate", async () => {
    // Baseline validates cleanly.
    await expect(runDbValidate(fixture.migrationEnv)).resolves.toBeDefined();

    const driftCases: readonly {
      readonly label: string;
      readonly applySql: string;
      readonly revertSql: string;
    }[] = [
      {
        label:
          "extra SELECT on non-overlay predecessor table (schema_migrations) to ai_ark_m06_identity_reader",
        applySql: "GRANT SELECT ON TABLE public.schema_migrations TO ai_ark_m06_identity_reader",
        revertSql:
          "REVOKE SELECT ON TABLE public.schema_migrations FROM ai_ark_m06_identity_reader",
      },
      {
        label:
          "extra INSERT on overlay predecessor table (resource_identities) to ai_ark_m06_identity_reader",
        applySql: "GRANT INSERT ON TABLE public.resource_identities TO ai_ark_m06_identity_reader",
        revertSql:
          "REVOKE INSERT ON TABLE public.resource_identities FROM ai_ark_m06_identity_reader",
      },
      {
        label: "unauthorized 3rd role membership in ai_ark_m06_identity_reader",
        applySql: "GRANT ai_ark_m06_identity_reader TO ai_ark_hostile_login",
        revertSql: "REVOKE ai_ark_m06_identity_reader FROM ai_ark_hostile_login",
      },
      {
        label: "column-level UPDATE on immutable column (principals.issuer) to ai_ark_m06_api",
        applySql: "GRANT UPDATE (issuer) ON TABLE ai_ark_m06.principals TO ai_ark_m06_api",
        revertSql: "REVOKE UPDATE (issuer) ON TABLE ai_ark_m06.principals FROM ai_ark_m06_api",
      },
      {
        label: "table-level UPDATE on immutable table (publication_snapshots) to ai_ark_m06_api",
        applySql: "GRANT UPDATE ON TABLE ai_ark_m06.publication_snapshots TO ai_ark_m06_api",
        revertSql: "REVOKE UPDATE ON TABLE ai_ark_m06.publication_snapshots FROM ai_ark_m06_api",
      },
      {
        label: "extra SELECT on publication_snapshots to ai_ark_m06_projection",
        applySql: "GRANT SELECT ON TABLE ai_ark_m06.publication_snapshots TO ai_ark_m06_projection",
        revertSql:
          "REVOKE SELECT ON TABLE ai_ark_m06.publication_snapshots FROM ai_ark_m06_projection",
      },
    ];

    for (const testCase of driftCases) {
      await fixture.pools.owner.query(testCase.applySql);
      try {
        await expect(runDbValidate(fixture.migrationEnv), testCase.label).rejects.toThrow();
      } finally {
        await fixture.pools.owner.query(testCase.revertSql);
      }
      await expect(
        runDbValidate(fixture.migrationEnv),
        `post-revert ${testCase.label}`,
      ).resolves.toBeDefined();
    }
  }, 60_000);

  it("proves positive and negative (SQL 42501) privileges under actual ai_ark_m06_api_login and ai_ark_m06_projection_login", async () => {
    const apiPool = fixture.pools.m06Api;
    const projPool = fixture.pools.m06Projection;

    // 1. ai_ark_m06_api_login positive checks.
    const guardRow = await apiPool.query("SELECT id FROM ai_ark_m06.global_auth_guard");
    expect(guardRow.rowCount).toBe(1);
    const predRow = await apiPool.query("SELECT id FROM public.resource_identities LIMIT 1");
    expect(predRow.rowCount).toBe(1);
    const apiClient = await apiPool.connect();
    try {
      await apiClient.query("BEGIN");
      const fenceRes = await apiClient.query("SELECT public.m03_m04_lock_predecessor_shared()");
      expect(fenceRes.rowCount).toBe(1);
      await apiClient.query("COMMIT");
    } finally {
      await apiClient.query("ROLLBACK").catch(() => undefined);
      apiClient.release();
    }

    // 2. ai_ark_m06_api_login negative (42501) checks.
    const apiDeniedStatements = [
      "SELECT public.m03_m04_lock_predecessor_exclusive()",
      "SELECT public.m03_m04_bump_predecessor_epoch()",
      "UPDATE ai_ark_m06.publication_snapshots SET replacement_kind = 'INITIAL'",
      "DELETE FROM ai_ark_m06.audit_events",
      "UPDATE ai_ark_m06.principals SET issuer = 'https://forged.invalid'",
      "SELECT count(*) FROM ai_ark_m06.outbox_delivery",
      "SELECT count(*) FROM ai_ark_m05.revisions",
      "UPDATE public.resource_identities SET status = 'ACTIVE'",
    ];
    for (const sql of apiDeniedStatements) {
      await expect(apiPool.query(sql), `api denied: ${sql}`).rejects.toMatchObject({
        code: "42501",
      });
    }

    // 3. ai_ark_m06_projection_login positive checks.
    const outboxRow = await projPool.query("SELECT event_id FROM ai_ark_m06.outbox_events LIMIT 1");
    expect(outboxRow.rowCount).toBe(1);
    const delivRow = await projPool.query("SELECT count(*) FROM ai_ark_m06.outbox_delivery");
    expect(delivRow.rowCount).toBe(1);

    // 4. ai_ark_m06_projection_login negative (42501) checks.
    const projDeniedStatements = [
      "UPDATE ai_ark_m06.outbox_events SET event_type = 'PUBLICATION_SNAPSHOT_HIDDEN_V1'",
      "DELETE FROM ai_ark_m06.outbox_delivery",
      "SELECT count(*) FROM ai_ark_m06.publication_snapshots",
      "SELECT count(*) FROM ai_ark_m06.current_publications",
      "SELECT count(*) FROM ai_ark_m06.audit_events",
      "SELECT count(*) FROM ai_ark_m06.audit_chain_heads",
      "SELECT count(*) FROM ai_ark_m06.editorial_reviews",
      "SELECT count(*) FROM public.resource_identities",
    ];
    for (const sql of projDeniedStatements) {
      await expect(projPool.query(sql), `projection denied: ${sql}`).rejects.toMatchObject({
        code: "42501",
      });
    }
  });

  it("performs pg_dump and pg_restore backup & recovery preserving all 24 M06 tables, audit hash chains, snapshot integrity, and outbox resumption", async () => {
    const uri = new URL(harness.connectionUri());
    const sourceDb = uri.pathname.slice(1);
    const pgUser = uri.username;
    const dumpPath = `/tmp/m06_recovery_${randomBytes(4).toString("hex")}.dump`;
    const recoveredDb = `m06_rec_${randomBytes(4).toString("hex")}`;
    const recSentinel = `m06-rec-sentinel-${randomBytes(4).toString("hex")}`;

    // Snapshot row counts of all 24 M06 tables before dump.
    const readM06Counts = async (pool: Pool): Promise<Record<string, number>> => {
      const counts: Record<string, number> = {};
      for (const table of ALL_24_M06_TABLES) {
        const res = await pool.query<{ c: string }>(
          `SELECT count(*)::text AS c FROM ai_ark_m06.${table}`,
        );
        counts[table] = Number(res.rows[0]?.c ?? "0");
      }
      return counts;
    };
    const countsBefore = await readM06Counts(fixture.pools.owner);
    expect(countsBefore.publication_snapshots).toBe(1);
    expect(countsBefore.audit_events).toBeGreaterThan(0);
    expect(countsBefore.outbox_events).toBe(1);

    // 1. pg_dump inside container.
    const dumpRes = await harness.execInContainer([
      "pg_dump",
      "-U",
      pgUser,
      "-Fc",
      "-f",
      dumpPath,
      sourceDb,
    ]);
    expect(dumpRes.exitCode).toBe(0);

    // 2. Create fresh recovery database & pg_restore into it.
    await fixture.pools.owner.query(`CREATE DATABASE ${recoveredDb}`);
    await fixture.pools.owner.query(
      `COMMENT ON DATABASE ${recoveredDb} IS 'ai-ark-m04-disposable:${recSentinel}'`,
    );
    const restoreRes = await harness.execInContainer([
      "pg_restore",
      "-U",
      pgUser,
      "-d",
      recoveredDb,
      "--no-comments",
      dumpPath,
    ]);
    expect(restoreRes.exitCode).toBe(0);

    // 3. Validate restored DB via db:validate.
    const recEnv = harness.migrationEnv({ databaseName: recoveredDb, sentinel: recSentinel });
    await expect(runDbValidate(recEnv)).resolves.toBeDefined();

    // 4. Verify all 24 table counts, hash chains, snapshot integrity, and outbox projection delivery on restored DB.
    const recOwnerUrl = new URL(harness.connectionUri());
    recOwnerUrl.pathname = `/${recoveredDb}`;
    const recOwnerPool = new Pool({ connectionString: recOwnerUrl.toString(), max: 2 });
    const recApiPool = new Pool({
      connectionString: harness.m06ApiRuntimeUri(recoveredDb),
      max: 4,
    });
    const recProjPool = new Pool({
      connectionString: harness.m06ProjectionRuntimeUri(recoveredDb),
      max: 2,
    });
    try {
      expect(await readM06Counts(recOwnerPool)).toEqual(countsBefore);

      const recBundle = createM06PostgresRuntimeBundle(
        recApiPool,
        recProjPool,
        fixture.objectStorage,
        {
          cursorHmacSecret: fixture.cursorHmacSecret,
          apiAuthorityOptions: {
            apiLoginRole: harness.m06ApiLoginRole,
            predecessorSchema: fixture.schema,
            migrationOwnerOid: fixture.migrationOwnerOid,
          },
          projectionAuthorityOptions: {
            projectionLoginRole: harness.m06ProjectionLoginRole,
            predecessorSchema: fixture.schema,
            migrationOwnerOid: fixture.migrationOwnerOid,
          },
        },
      );

      // Verify all 3 audit scope chains on restored DB.
      const globalEvents = await recBundle.auditStore.readChain("GLOBAL_AUTH", "global-auth");
      expect(
        verifyAuditChainV1(
          "GLOBAL_AUTH",
          "global-auth",
          (await recBundle.auditStore.readHead(null, "GLOBAL_AUTH", "global-auth"))!,
          globalEvents,
        ).valid,
      ).toBe(true);

      const adminPrincipalEvents = await recBundle.auditStore.readChain(
        "PRINCIPAL",
        fixture.principals.admin.principal.principalId,
      );
      expect(
        verifyAuditChainV1(
          "PRINCIPAL",
          fixture.principals.admin.principal.principalId,
          (await recBundle.auditStore.readHead(
            null,
            "PRINCIPAL",
            fixture.principals.admin.principal.principalId,
          ))!,
          adminPrincipalEvents,
        ).valid,
      ).toBe(true);

      const resourceEvents = await recBundle.auditStore.readChain(
        "RESOURCE",
        fixture.ids.resourceIdentityId,
      );
      expect(
        verifyAuditChainV1(
          "RESOURCE",
          fixture.ids.resourceIdentityId,
          (await recBundle.auditStore.readHead(null, "RESOURCE", fixture.ids.resourceIdentityId))!,
          resourceEvents,
        ).valid,
      ).toBe(true);

      // Verify restored PublicationSnapshotV1 + PrivatePublicationProvenanceV1 integrity.
      const restoredSnap = await recBundle.publicationStore.findPublicationSnapshotById(
        null,
        approvedSnapshotId,
      );
      const restoredProv = await recBundle.publicationStore.findPrivatePublicationProvenance(
        null,
        approvedSnapshotId,
      );
      expect(restoredSnap).toBeDefined();
      expect(restoredProv).toBeDefined();
      expect(verifyPublicationSnapshotIntegrityV1(restoredSnap!, restoredProv).ok).toBe(true);

      // Resume undelivered outbox event via projection consumer on restored DB (zero network calls).
      const sink = new IdempotentOutboxProjectionSinkV1();
      const consumer = new M06OutboxProjectionConsumerV1({
        projectionStore: recBundle.outboxProjectionStore,
        handler: sink,
        leaseOwner: "m06-recovery-projection-worker",
      });
      const batch = await consumer.pollAndProcessBatch(10);
      expect(batch.deliveredCount).toBe(1);
      expect(
        sink.getProjectedPointer(fixture.ids.resourceIdentityId)?.approvedSnapshotIdOrNull,
      ).toBe(approvedSnapshotId);
    } finally {
      await recApiPool.end();
      await recProjPool.end();
      await recOwnerPool.end();
    }
  }, 120_000);
});
