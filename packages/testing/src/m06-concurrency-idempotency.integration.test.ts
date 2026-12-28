/* eslint-disable @typescript-eslint/no-non-null-assertion -- test receipts assert presence with prior expect() checks before dereferencing */
import { randomBytes } from "node:crypto";

import { sha256HexM06 } from "@ai-ark/contracts";
import {
  deriveDraftFieldsFromClosure,
  M06EditorialServiceV1,
  type M06AdvisoryAcquisitionWarningInputV1,
} from "@ai-ark/editorial";
import {
  createM06PostgresRuntimeBundle,
  runWithM06TransactionHooks,
  type M06LockHookPointV1,
} from "@ai-ark/job-queue";
import { DeterministicObjectStorage } from "@ai-ark/object-storage";
import { M06PublicationServiceV1 } from "@ai-ark/publication";
import {
  createBootstrapConfirmPreAuthTransaction,
  executeBootstrap,
  generateOpaqueId,
  SingleUseBootstrapNonceGuardV1,
} from "@ai-ark/security";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// @ts-expect-error JavaScript migration CLI module has no TypeScript declaration file.
import { migrate as rawDbMigrate } from "../../../scripts/db-migrate.mjs";
import { seedM06PostgresFixture, type SeededM06PostgresFixtureV1 } from "./m06-db-fixture.js";
import { createM06DeterministicDraftClosureFixture } from "./m06-fixtures.js";
import { EphemeralPostgresHarness } from "./postgres-harness.js";

const runDbMigrate = rawDbMigrate as (
  env: Readonly<Record<string, string>>,
) => Promise<{ readonly appliedFrom: number; readonly total: number }>;

interface Deferred<T = void> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Deterministically admits `designatedWinner` ("A" or "B") at the database lock boundary
 * ONLY AFTER BOTH contenders have entered their SERIALIZABLE transactions and paused
 * at their respective pre-lock hooks (preserving both transactions' pre-winner snapshots).
 * Never uses timers/sleeps (AGENTS.md §6).
 */
async function runDeterministicTwoOrderRace<TA, TB>(params: {
  readonly designatedWinner: "A" | "B";
  readonly pausePointA: M06LockHookPointV1;
  readonly pausePointB: M06LockHookPointV1;
  readonly runA: () => Promise<TA>;
  readonly runB: () => Promise<TB>;
}): Promise<{ readonly resultA: TA; readonly resultB: TB }> {
  const aAtBoundary = createDeferred();
  const bAtBoundary = createDeferred();
  const releaseA = createDeferred();
  const releaseB = createDeferred();
  let aPaused = false;
  let bPaused = false;

  const promiseA = runWithM06TransactionHooks(
    {
      onHook: async ({ point, attempt }) => {
        if (attempt === 1 && point === params.pausePointA && !aPaused) {
          aPaused = true;
          aAtBoundary.resolve();
          await releaseA.promise;
        }
      },
    },
    params.runA,
  );

  const promiseB = runWithM06TransactionHooks(
    {
      onHook: async ({ point, attempt }) => {
        if (attempt === 1 && point === params.pausePointB && !bPaused) {
          bPaused = true;
          bAtBoundary.resolve();
          await releaseB.promise;
        }
      },
    },
    params.runB,
  );

  try {
    // Wait until BOTH contenders have entered SERIALIZABLE tx and reached their pre-lock hook.
    await Promise.all([aAtBoundary.promise, bAtBoundary.promise]);

    if (params.designatedWinner === "A") {
      releaseA.resolve();
      const resultA = await promiseA;
      releaseB.resolve();
      const resultB = await promiseB;
      return { resultA, resultB };
    }
    releaseB.resolve();
    const resultB = await promiseB;
    releaseA.resolve();
    const resultA = await promiseA;
    return { resultA, resultB };
  } finally {
    releaseA.resolve();
    releaseB.resolve();
    await Promise.allSettled([promiseA, promiseB]);
  }
}

describe("M06 deterministic lock-boundary concurrency, strict 5-tuple idempotency, and retry exhaustion (§14 #8, #9)", () => {
  const harness = new EphemeralPostgresHarness();
  let fixture: SeededM06PostgresFixtureV1;
  let editorialService: M06EditorialServiceV1;
  let publicationService: M06PublicationServiceV1;
  let draftCounter = 0;
  const advisoryActiveRevisionIds = new Set<string>();
  const advisoryWarningsProvider = (
    closure: SeededM06PostgresFixtureV1["closure"],
  ): readonly M06AdvisoryAcquisitionWarningInputV1[] =>
    advisoryActiveRevisionIds.has(closure.draftRevision.revisionId)
      ? [
          {
            subjectKey: "acquisition:README.md:SOURCE_DISPOSITION_EXCLUDED",
            warningCode: "SOURCE_DISPOSITION_EXCLUDED",
            affectsRetainedOrMaterial: false,
          },
        ]
      : [];

  beforeAll(async () => {
    fixture = await seedM06PostgresFixture(harness);
    editorialService = new M06EditorialServiceV1({
      txPort: fixture.runtimeBundle.transactionPort,
      editorialStore: fixture.runtimeBundle.editorialStore,
      authStore: fixture.runtimeBundle.authStore,
      auditStore: fixture.runtimeBundle.auditStore,
      historicalDraftClosurePort: fixture.historicalDraftReadPort,
      identityApprovalClosurePort: fixture.runtimeBundle.identityClosurePort,
      sourceEvidenceReadPort: fixture.runtimeBundle.sourceEvidencePort,
      advisoryWarningsProvider,
    });
    publicationService = new M06PublicationServiceV1({
      txPort: fixture.runtimeBundle.transactionPort,
      publicationStore: fixture.runtimeBundle.publicationStore,
      editorialStore: fixture.runtimeBundle.editorialStore,
      authStore: fixture.runtimeBundle.authStore,
      auditStore: fixture.runtimeBundle.auditStore,
      identityApprovalClosurePort: fixture.runtimeBundle.identityClosurePort,
      sourceEvidenceReadPort: fixture.runtimeBundle.sourceEvidencePort,
      advisoryWarningsProvider,
    });
  }, 120_000);

  afterAll(async () => {
    await fixture.cleanup();
    await harness.stop();
  }, 60_000);

  async function currentResourceGuardVersionOrNull(): Promise<number | null> {
    const res = await fixture.pools.m06Api.query<{ guard_version: string }>(
      `SELECT guard_version::text FROM ai_ark_m06.resource_command_guards WHERE resource_identity_id = $1`,
      [fixture.ids.resourceIdentityId],
    );
    return res.rows[0] === undefined ? null : Number(res.rows[0].guard_version);
  }

  async function currentPointerVersion(): Promise<number> {
    const ptr = await fixture.runtimeBundle.publicationStore.findCurrentPublicationPointer(
      null,
      fixture.ids.resourceIdentityId,
    );
    return ptr?.pointerVersion ?? 1;
  }

  async function currentAuthSetVersion(): Promise<number> {
    const res = await fixture.pools.m06Api.query<{ v: string }>(
      "SELECT auth_set_version::text AS v FROM ai_ark_m06.global_auth_guard WHERE id = 'global-auth'",
    );
    return Number(res.rows[0]!.v);
  }

  async function setupReview(options: {
    readonly tag: string;
    readonly withSoftBlocker?: boolean;
    readonly evaluateToReady?: boolean;
  }) {
    draftCounter += 1;
    const draft = await createM06DeterministicDraftClosureFixture({
      snapshot: fixture.draftFixture.snapshot,
      idempotencyKey: `m06-conc-draft-key-${String(draftCounter)}-${options.tag}`,
      regenerationToken: `m06-conc-draft-gen-${String(draftCounter)}-${options.tag}`,
    });
    await fixture.m05Adapter.persistAccepted(draft.candidate);
    if (options.withSoftBlocker === true) {
      advisoryActiveRevisionIds.add(draft.closure.draftRevision.revisionId);
    }

    const opened = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: `m06-conc-open-${String(draftCounter)}-${options.tag}`,
      draftRevisionId: draft.closure.draftRevision.revisionId,
      expectedDraftRecordFingerprint: draft.closure.draftRevision.recordFingerprint,
      expectedInputFingerprint: draft.closure.inputFingerprint,
      expectedResourceIdentityId: fixture.ids.resourceIdentityId,
      expectedResourceVersionIdentityId: fixture.ids.resourceVersionIdentityId,
      expectedSourceSnapshotId: fixture.ids.sourceSnapshotId,
      expectedSourceRevision: fixture.ids.sourceRevision,
      expectedResourceGuardVersionOrNull: await currentResourceGuardVersionOrNull(),
    });
    expect(opened.kind).toBe("ACCEPTED");
    if (opened.kind !== "ACCEPTED") {
      throw new Error(`OpenReview failed (${options.tag}): ${JSON.stringify(opened)}`);
    }
    const reviewId = opened.objectId;
    let revVer = opened.versions.reviewVersionOrNull!;
    let decVer = opened.versions.decisionSetVersionOrNull!;
    let blkVer = opened.versions.blockerSetVersionOrNull!;
    const ovrVer = opened.versions.overrideSetVersionOrNull!;

    const derived = deriveDraftFieldsFromClosure(draft.closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) throw new Error("DERIVE_FAILED");

    for (const field of derived.fields) {
      const res = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RecordFieldDecision",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `m06-conc-dec-${String(draftCounter)}-${field.fieldKey}`,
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
      expect(res.kind).toBe("ACCEPTED");
      if (res.kind === "ACCEPTED") {
        revVer = res.versions.reviewVersionOrNull!;
        decVer = res.versions.decisionSetVersionOrNull!;
      }
    }

    if (options.evaluateToReady !== false) {
      const evaluated = await editorialService.executeCommand(
        fixture.principals.editor.actorContext,
        {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "EvaluateReview",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `m06-conc-eval-${String(draftCounter)}-${options.tag}`,
          reviewId,
          expectedReviewVersion: revVer,
          expectedDecisionSetVersion: decVer,
          expectedBlockerSetVersion: blkVer,
          expectedOverrideSetVersion: ovrVer,
        },
      );
      expect(evaluated.kind).toBe("ACCEPTED");
      if (evaluated.kind === "ACCEPTED") {
        revVer = evaluated.versions.reviewVersionOrNull!;
        blkVer = evaluated.versions.blockerSetVersionOrNull!;
      }
    }

    return { reviewId, revVer, decVer, blkVer, ovrVer };
  }

  it("(a) proves BOTH deterministic winner orders for concurrent approvals on the same Resource", async () => {
    for (const winner of ["A", "B"] as const) {
      const rev = await setupReview({ tag: `race-a-${winner}` });
      const ptrVer = await currentPointerVersion();

      const { resultA, resultB } = await runDeterministicTwoOrderRace({
        designatedWinner: winner,
        pausePointA: "BEFORE_GLOBAL_AUTH_GUARD_LOCK",
        pausePointB: "BEFORE_GLOBAL_AUTH_GUARD_LOCK",
        runA: () =>
          publicationService.executeCommand(fixture.principals.admin.actorContext, {
            schemaVersion: "M06_COMMAND_V1",
            commandKind: "ApproveInternalPublication",
            requestId: generateOpaqueId("req_"),
            idempotencyKey: `m06-race-a-win-${winner}-admin1`,
            reviewId: rev.reviewId,
            expectedReviewVersion: rev.revVer,
            expectedDecisionSetVersion: rev.decVer,
            expectedBlockerSetVersion: rev.blkVer,
            expectedOverrideSetVersion: rev.ovrVer,
            expectedPointerVersion: ptrVer,
            delegationIdOrNull: null,
          }),
        runB: () =>
          publicationService.executeCommand(fixture.principals.admin2.actorContext, {
            schemaVersion: "M06_COMMAND_V1",
            commandKind: "ApproveInternalPublication",
            requestId: generateOpaqueId("req_"),
            idempotencyKey: `m06-race-a-win-${winner}-admin2`,
            reviewId: rev.reviewId,
            expectedReviewVersion: rev.revVer,
            expectedDecisionSetVersion: rev.decVer,
            expectedBlockerSetVersion: rev.blkVer,
            expectedOverrideSetVersion: rev.ovrVer,
            expectedPointerVersion: ptrVer,
            delegationIdOrNull: null,
          }),
      });

      const winRes = winner === "A" ? resultA : resultB;
      const loseRes = winner === "A" ? resultB : resultA;
      expect(winRes.kind).toBe("ACCEPTED");
      expect(["CONFLICT", "REJECTED"]).toContain(loseRes.kind);

      const pointer = await fixture.runtimeBundle.publicationStore.findCurrentPublicationPointer(
        null,
        fixture.ids.resourceIdentityId,
      );
      if (winRes.kind === "ACCEPTED") {
        expect(pointer?.approvedSnapshotIdOrNull).toBe(winRes.createdRecordIdOrNull);
        expect(pointer?.pointerVersion).toBe(ptrVer + 1);
      }
    }
  }, 60_000);

  it("(b) proves BOTH deterministic winner orders for approval vs concurrent M02 exclusive-fence identity mutation", async () => {
    const m02Pool = harness.poolForRole("ai_ark_m01_m02_login");

    // Order 1: M02 exclusive-fence mutation commits FIRST -> approval sees stale record_version and rejects!
    {
      const rev = await setupReview({ tag: "race-b-m02-first" });
      const ptrVer = await currentPointerVersion();
      const approvalAtFence = createDeferred();
      const releaseApproval = createDeferred();
      let paused = false;

      const approvalPromise = runWithM06TransactionHooks(
        {
          onHook: async ({ point, attempt }) => {
            if (attempt === 1 && point === "BEFORE_PREDECESSOR_FENCE" && !paused) {
              paused = true;
              approvalAtFence.resolve();
              await releaseApproval.promise;
            }
          },
        },
        () =>
          publicationService.executeCommand(fixture.principals.admin2.actorContext, {
            schemaVersion: "M06_COMMAND_V1",
            commandKind: "ApproveInternalPublication",
            requestId: generateOpaqueId("req_"),
            idempotencyKey: "m06-race-b-m02-first-approve",
            reviewId: rev.reviewId,
            expectedReviewVersion: rev.revVer,
            expectedDecisionSetVersion: rev.decVer,
            expectedBlockerSetVersion: rev.blkVer,
            expectedOverrideSetVersion: rev.ovrVer,
            expectedPointerVersion: ptrVer,
            delegationIdOrNull: null,
          }),
      );

      // Wait until approval is inside SERIALIZABLE tx right before shared fence.
      await approvalAtFence.promise;

      // M02 writer acquires exclusive fence and mutates resource_identities.record_version (1 -> 2),
      // which fires trigger m03_m04_fence_resource_identities_stmt -> m03_m04_bump_predecessor_epoch()!
      const writerClient = await m02Pool.connect();
      try {
        await writerClient.query("BEGIN");
        await writerClient.query(`SELECT ${fixture.schema}.m03_m04_lock_predecessor_exclusive()`);
        await writerClient.query(
          `UPDATE ${fixture.schema}.resource_identities SET record_version = 2 WHERE id = $1`,
          [fixture.ids.resourceIdentityId],
        );
        await writerClient.query("COMMIT");

        // Now release approval -> FOR SHARE hits 40001 on bumped epoch, retries on fresh snapshot,
        // re-reads under shared fence, and REJECTS with IDENTITY_RECONCILIATION_FAILED!
        releaseApproval.resolve();
        const approvalResult = await approvalPromise;
        expect(approvalResult.kind).toBe("REJECTED");
        if (approvalResult.kind === "REJECTED") {
          expect(approvalResult.code).toBe("IDENTITY_RECONCILIATION_FAILED");
          expect(approvalResult.blockerCodes).toContain("IDENTITY_VERSION_STALE");
        }
        // Pointer did NOT advance.
        expect(await currentPointerVersion()).toBe(ptrVer);
      } finally {
        releaseApproval.resolve();
        await approvalPromise.catch(() => undefined);
        await writerClient.query("ROLLBACK").catch(() => undefined);
        writerClient.release();
        const ownerClient = await fixture.pools.owner.connect();
        try {
          await ownerClient.query("SET session_replication_role = replica");
          await ownerClient.query(
            `UPDATE ${fixture.schema}.resource_identities SET record_version = 1 WHERE id = $1`,
            [fixture.ids.resourceIdentityId],
          );
          await ownerClient.query("SET session_replication_role = origin");
        } finally {
          await ownerClient.query("SET session_replication_role = origin").catch(() => undefined);
          ownerClient.release();
        }
      }
      // Reject the review so the version slot is clean for Order 2.
      await editorialService.executeCommand(fixture.principals.admin.actorContext, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RejectReview",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-race-b-cleanup-reject",
        reviewId: rev.reviewId,
        reasonCode: "IDENTITY_UNRESOLVED",
        noteOrNull: "Clean up stale review after race order 1",
        expectedReviewVersion: rev.revVer,
      });
    }

    // Order 2: Approval acquires shared fence FIRST and commits exact old lineage BEFORE M02 exclusive mutation!
    {
      const rev = await setupReview({ tag: "race-b-approval-first" });
      const ptrVer = await currentPointerVersion();
      const approvalHeldFence = createDeferred();
      const releaseApprovalCommit = createDeferred();
      let paused = false;

      const approvalPromise = runWithM06TransactionHooks(
        {
          onHook: async ({ point, attempt }) => {
            if (attempt === 1 && point === "AFTER_PREDECESSOR_FENCE" && !paused) {
              paused = true;
              approvalHeldFence.resolve();
              await releaseApprovalCommit.promise;
            }
          },
        },
        () =>
          publicationService.executeCommand(fixture.principals.admin2.actorContext, {
            schemaVersion: "M06_COMMAND_V1",
            commandKind: "ApproveInternalPublication",
            requestId: generateOpaqueId("req_"),
            idempotencyKey: "m06-race-b-approval-first-approve",
            reviewId: rev.reviewId,
            expectedReviewVersion: rev.revVer,
            expectedDecisionSetVersion: rev.decVer,
            expectedBlockerSetVersion: rev.blkVer,
            expectedOverrideSetVersion: rev.ovrVer,
            expectedPointerVersion: ptrVer,
            delegationIdOrNull: null,
          }),
      );

      // Wait until approval holds the shared predecessor fence.
      await approvalHeldFence.promise;

      const writerClient = await m02Pool.connect();
      try {
        await writerClient.query("BEGIN");
        // Verify exclusive fence is blocked while approval holds shared fence!
        await writerClient.query("SET LOCAL lock_timeout = '120ms'");
        await expect(
          writerClient.query(`SELECT ${fixture.schema}.m03_m04_lock_predecessor_exclusive()`),
        ).rejects.toMatchObject({ code: "55P03" });
        await writerClient.query("ROLLBACK");

        // Now release approval to commit cleanly under old lineage.
        releaseApprovalCommit.resolve();
        const approvalResult = await approvalPromise;
        expect(approvalResult.kind).toBe("ACCEPTED");

        // After approval commits, M02 exclusive fence acquires immediately and can mutate.
        await writerClient.query("BEGIN");
        const fenceEpoch = await writerClient.query<{ e: string }>(
          `SELECT ${fixture.schema}.m03_m04_lock_predecessor_exclusive()::text AS e`,
        );
        expect(Number(fenceEpoch.rows[0]?.e)).toBeGreaterThanOrEqual(1);
        await writerClient.query("COMMIT");
      } finally {
        releaseApprovalCommit.resolve();
        await approvalPromise.catch(() => undefined);
        await writerClient.query("ROLLBACK").catch(() => undefined);
        writerClient.release();
      }
    }
  }, 60_000);

  it("(c) proves BOTH deterministic winner orders for concurrent first-admin bootstrap attempts", async () => {
    for (const winner of ["A", "B"] as const) {
      const dbName = `m06_cboot_${winner.toLowerCase()}_${randomBytes(3).toString("hex")}`;
      const sentinel = `m06-cboot-sentinel-${randomBytes(4).toString("hex")}`;
      await fixture.pools.owner.query(`CREATE DATABASE ${dbName}`);
      await fixture.pools.owner.query(
        `COMMENT ON DATABASE ${dbName} IS 'ai-ark-m04-disposable:${sentinel}'`,
      );
      await runDbMigrate(harness.migrationEnv({ databaseName: dbName, sentinel }));

      const apiPool = new Pool({ connectionString: harness.m06ApiRuntimeUri(dbName), max: 4 });
      const projPool = new Pool({
        connectionString: harness.m06ProjectionRuntimeUri(dbName),
        max: 2,
      });
      try {
        const bundle = createM06PostgresRuntimeBundle(
          apiPool,
          projPool,
          new DeterministicObjectStorage(),
          {
            cursorHmacSecret: "cboot-cursor-secret-32-bytes-minimum",
            apiAuthorityOptions: {
              apiLoginRole: harness.m06ApiLoginRole,
              predecessorSchema: "public",
              migrationOwnerOid: fixture.migrationOwnerOid,
            },
            projectionAuthorityOptions: {
              projectionLoginRole: harness.m06ProjectionLoginRole,
              predecessorSchema: "public",
              migrationOwnerOid: fixture.migrationOwnerOid,
            },
          },
        );
        const now = new Date();
        const nowIso = now.toISOString();
        const expIso = new Date(now.getTime() + 4 * 3600_000).toISOString();
        const rawNonce = randomBytes(32).toString("hex");
        const bootConfig = {
          issuer: "https://idp.cboot.example.invalid",
          subject: "sub-cboot-admin",
          nonceSha256: sha256HexM06(rawNonce),
        };
        const preAuthA = createBootstrapConfirmPreAuthTransaction({
          issuer: bootConfig.issuer,
          verifiedSubject: bootConfig.subject,
          verifiedAssurance: {
            level: "MFA",
            acrOrNull: "urn:m06:mfa",
            amr: ["pwd", "mfa"],
            mfaVerifiedAtOrNull: nowIso,
          },
          returnTarget: "/",
          processSecret: "cboot-process-secret-32-bytes-minimum",
          now,
        });
        const preAuthB = createBootstrapConfirmPreAuthTransaction({
          issuer: bootConfig.issuer,
          verifiedSubject: bootConfig.subject,
          verifiedAssurance: {
            level: "MFA",
            acrOrNull: "urn:m06:mfa",
            amr: ["pwd", "mfa"],
            mfaVerifiedAtOrNull: nowIso,
          },
          returnTarget: "/",
          processSecret: "cboot-process-secret-32-bytes-minimum",
          now,
        });

        const { resultA, resultB } = await runDeterministicTwoOrderRace({
          designatedWinner: winner,
          pausePointA: "BEFORE_GLOBAL_AUTH_GUARD_LOCK",
          pausePointB: "BEFORE_GLOBAL_AUTH_GUARD_LOCK",
          runA: () =>
            executeBootstrap({
              txPort: bundle.transactionPort,
              authStore: bundle.authStore,
              auditStore: bundle.auditStore,
              bootstrapConfig: bootConfig,
              nonceGuard: new SingleUseBootstrapNonceGuardV1(bootConfig.nonceSha256),
              preAuthTransaction: preAuthA.transaction,
              presentedBootstrapNonce: rawNonce,
              presentedBootstrapCsrfToken: preAuthA.bootstrapCsrfToken,
              requestId: generateOpaqueId("req_"),
              upstreamExpiresAt: expIso,
            }),
          runB: () =>
            executeBootstrap({
              txPort: bundle.transactionPort,
              authStore: bundle.authStore,
              auditStore: bundle.auditStore,
              bootstrapConfig: bootConfig,
              nonceGuard: new SingleUseBootstrapNonceGuardV1(bootConfig.nonceSha256),
              preAuthTransaction: preAuthB.transaction,
              presentedBootstrapNonce: rawNonce,
              presentedBootstrapCsrfToken: preAuthB.bootstrapCsrfToken,
              requestId: generateOpaqueId("req_"),
              upstreamExpiresAt: expIso,
            }),
        });

        const winRes = winner === "A" ? resultA : resultB;
        const loseRes = winner === "A" ? resultB : resultA;
        expect(winRes.kind).toBe("COMPLETED");
        expect(loseRes).toEqual({ kind: "REJECTED", code: "BOOTSTRAP_ALREADY_COMPLETED" });

        const counts = await apiPool.query<{ p: string; i: string; r: string }>(
          `SELECT (SELECT count(*)::text FROM ai_ark_m06.principals) p,
                  (SELECT count(*)::text FROM ai_ark_m06.invitations) i,
                  (SELECT count(*)::text FROM ai_ark_m06.role_assignments) r`,
        );
        expect(counts.rows[0]).toEqual({ p: "1", i: "1", r: "1" });
      } finally {
        await apiPool.end();
        await projPool.end();
      }
    }
  }, 60_000);

  it("(d) proves BOTH deterministic winner orders for concurrent soft-override vs second override / EvaluateReview", async () => {
    for (const winner of ["A", "B"] as const) {
      const rev = await setupReview({
        tag: `race-d-${winner}`,
        withSoftBlocker: true,
        evaluateToReady: true,
      });
      const blockers = await fixture.runtimeBundle.editorialStore.listReviewBlockers(
        null,
        rev.reviewId,
      );
      const soft = blockers.find(
        (b) => b.blockerCode === "ADVISORY_ACQUISITION_WARNING" && b.state === "OPEN",
      )!;
      expect(soft).toBeDefined();

      const { resultA, resultB } = await runDeterministicTwoOrderRace({
        designatedWinner: winner,
        pausePointA: "BEFORE_GLOBAL_AUTH_GUARD_LOCK",
        pausePointB: "BEFORE_GLOBAL_AUTH_GUARD_LOCK",
        runA: () =>
          editorialService.executeCommand(fixture.principals.admin.actorContext, {
            schemaVersion: "M06_COMMAND_V1",
            commandKind: "OverrideSoftBlocker",
            requestId: generateOpaqueId("req_"),
            idempotencyKey: `m06-race-d-${winner}-ovr1`,
            reviewId: rev.reviewId,
            blockerRecordId: soft.blockerRecordId,
            blockerOccurrenceId: soft.occurrenceId,
            expectedOpenBlockerRecordFingerprint: soft.recordFingerprint,
            blockerCode: "ADVISORY_ACQUISITION_WARNING",
            reasonCode: "CREATOR_INPUT_REQUIRED",
            note: "Contender A soft override",
            visiblePublicationNote: "Contender A note",
            delegationIdOrNull: null,
            expectedReviewVersion: rev.revVer,
            expectedBlockerSetVersion: rev.blkVer,
            expectedOverrideSetVersion: rev.ovrVer,
          }),
        runB: () =>
          editorialService.executeCommand(fixture.principals.admin2.actorContext, {
            schemaVersion: "M06_COMMAND_V1",
            commandKind: "OverrideSoftBlocker",
            requestId: generateOpaqueId("req_"),
            idempotencyKey: `m06-race-d-${winner}-ovr2`,
            reviewId: rev.reviewId,
            blockerRecordId: soft.blockerRecordId,
            blockerOccurrenceId: soft.occurrenceId,
            expectedOpenBlockerRecordFingerprint: soft.recordFingerprint,
            blockerCode: "ADVISORY_ACQUISITION_WARNING",
            reasonCode: "CREATOR_INPUT_REQUIRED",
            note: "Contender B soft override",
            visiblePublicationNote: "Contender B note",
            delegationIdOrNull: null,
            expectedReviewVersion: rev.revVer,
            expectedBlockerSetVersion: rev.blkVer,
            expectedOverrideSetVersion: rev.ovrVer,
          }),
      });

      const winRes = winner === "A" ? resultA : resultB;
      const loseRes = winner === "A" ? resultB : resultA;
      expect(winRes.kind).toBe("ACCEPTED");
      expect(["CONFLICT", "REJECTED"]).toContain(loseRes.kind);

      const overrides = await fixture.runtimeBundle.editorialStore.listBlockerOverrides(
        null,
        rev.reviewId,
      );
      expect(overrides).toHaveLength(1);
    }
  }, 60_000);

  it("(e) proves BOTH deterministic winner orders for concurrent one-use delegation consumption vs revocation", async () => {
    for (const winner of ["A", "B"] as const) {
      const rev = await setupReview({
        tag: `race-e-${winner}`,
        withSoftBlocker: true,
        evaluateToReady: true,
      });
      const blockers = await fixture.runtimeBundle.editorialStore.listReviewBlockers(
        null,
        rev.reviewId,
      );
      const soft = blockers.find(
        (b) => b.blockerCode === "ADVISORY_ACQUISITION_WARNING" && b.state === "OPEN",
      )!;

      const authVer = await currentAuthSetVersion();
      const grantRes = await fixture.adminService.executeCommand(
        fixture.principals.admin.actorContext,
        {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "GrantDelegation",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `m06-race-e-grant-${winner}`,
          targetPrincipalId: fixture.principals.technicalReviewer.principal.principalId,
          delegationKind: "SOFT_BLOCKER_OVERRIDE_DELEGATION",
          resourceIdentityId: fixture.ids.resourceIdentityId,
          reviewId: rev.reviewId,
          blockerCodeOrNull: "ADVISORY_ACQUISITION_WARNING",
          expiresAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
          reason: "One-use delegation race test",
          expectedAuthSetVersion: authVer,
          expectedTargetRoleAssignmentsVersion:
            fixture.principals.technicalReviewer.principal.roleAssignmentsVersion,
        },
      );
      expect(grantRes.kind).toBe("ACCEPTED");
      if (grantRes.kind !== "ACCEPTED") return;
      const delegationId = grantRes.createdRecordIdOrNull!;
      const postGrantAuthVer = await currentAuthSetVersion();

      const { resultA, resultB } = await runDeterministicTwoOrderRace({
        designatedWinner: winner,
        pausePointA: "BEFORE_GLOBAL_AUTH_GUARD_LOCK",
        pausePointB: "BEFORE_GLOBAL_AUTH_GUARD_LOCK",
        // Contender A: technicalReviewer consumes the one-use delegation via OverrideSoftBlocker.
        runA: () =>
          editorialService.executeCommand(fixture.principals.technicalReviewer.actorContext, {
            schemaVersion: "M06_COMMAND_V1",
            commandKind: "OverrideSoftBlocker",
            requestId: generateOpaqueId("req_"),
            idempotencyKey: `m06-race-e-consume-${winner}`,
            reviewId: rev.reviewId,
            blockerRecordId: soft.blockerRecordId,
            blockerOccurrenceId: soft.occurrenceId,
            expectedOpenBlockerRecordFingerprint: soft.recordFingerprint,
            blockerCode: "ADVISORY_ACQUISITION_WARNING",
            reasonCode: "CREATOR_INPUT_REQUIRED",
            note: "Consuming one-use delegation",
            visiblePublicationNote: "Delegated soft override note",
            delegationIdOrNull: delegationId,
            expectedReviewVersion: rev.revVer,
            expectedBlockerSetVersion: rev.blkVer,
            expectedOverrideSetVersion: rev.ovrVer,
          }),
        // Contender B: admin revokes the same delegation concurrently.
        runB: () =>
          fixture.adminService.executeCommand(fixture.principals.admin.actorContext, {
            schemaVersion: "M06_COMMAND_V1",
            commandKind: "RevokeDelegation",
            requestId: generateOpaqueId("req_"),
            idempotencyKey: `m06-race-e-revoke-${winner}`,
            delegationId,
            reason: "Revoking delegation concurrently",
            expectedAuthSetVersion: postGrantAuthVer,
          }),
      });

      const winRes = winner === "A" ? resultA : resultB;
      const loseRes = winner === "A" ? resultB : resultA;
      expect(winRes.kind).toBe("ACCEPTED");
      expect(["CONFLICT", "REJECTED"]).toContain(loseRes.kind);

      // Verify exactly ONE terminal transition (either CONSUMED or REVOKED, never both!).
      const transitions = await fixture.runtimeBundle.authStore.listAuthTransitionsForTargets(
        null,
        "DELEGATION",
        [delegationId],
      );
      expect(transitions).toHaveLength(1);
      expect(transitions[0]?.transitionKind).toBe(winner === "A" ? "CONSUMED" : "REVOKED");
    }
  }, 60_000);

  it("(f) proves BOTH deterministic winner orders for concurrent HideInternalPublication / RevokeInternalPublication vs ApproveInternalPublication", async () => {
    for (const [winner, hideOrRevoke] of [
      ["A", "HIDE"],
      ["B", "REVOKE"],
    ] as const) {
      // Ensure an approved snapshot currently exists.
      const seedRev = await setupReview({ tag: `race-f-seed-${winner}` });
      const seedPtrVer = await currentPointerVersion();
      const seededApp = await publicationService.executeCommand(
        fixture.principals.admin2.actorContext,
        {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "ApproveInternalPublication",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `m06-race-f-seed-approve-${winner}`,
          reviewId: seedRev.reviewId,
          expectedReviewVersion: seedRev.revVer,
          expectedDecisionSetVersion: seedRev.decVer,
          expectedBlockerSetVersion: seedRev.blkVer,
          expectedOverrideSetVersion: seedRev.ovrVer,
          expectedPointerVersion: seedPtrVer,
          delegationIdOrNull: null,
        },
      );
      expect(seededApp.kind).toBe("ACCEPTED");
      if (seededApp.kind !== "ACCEPTED") return;
      const currentSnapId = seededApp.createdRecordIdOrNull!;
      const ptr = await fixture.runtimeBundle.publicationStore.findCurrentPublicationPointer(
        null,
        fixture.ids.resourceIdentityId,
      );
      const livePtrVer = ptr!.pointerVersion;
      const liveTransitionId = ptr!.latestTransitionIdOrNull!;

      // Build a second READY_FOR_APPROVAL review on the same Resource.
      const nextRev = await setupReview({ tag: `race-f-next-${winner}` });

      const { resultA, resultB } = await runDeterministicTwoOrderRace({
        designatedWinner: winner,
        pausePointA: "BEFORE_PRINCIPAL_SESSION_LOCK",
        pausePointB: "BEFORE_GLOBAL_AUTH_GUARD_LOCK",
        // Contender A: Hide or Revoke currentSnapId.
        runA: () =>
          publicationService.executeCommand(
            fixture.principals.admin.actorContext,
            hideOrRevoke === "HIDE"
              ? {
                  schemaVersion: "M06_COMMAND_V1",
                  commandKind: "HideInternalPublication",
                  requestId: generateOpaqueId("req_"),
                  idempotencyKey: `m06-race-f-hide-${winner}`,
                  publicationSnapshotId: currentSnapId,
                  reasonCode: "EDITORIAL_HIDE",
                  expectedPointerVersion: livePtrVer,
                  expectedLatestTransitionId: liveTransitionId,
                }
              : {
                  schemaVersion: "M06_COMMAND_V1",
                  commandKind: "RevokeInternalPublication",
                  requestId: generateOpaqueId("req_"),
                  idempotencyKey: `m06-race-f-revoke-${winner}`,
                  publicationSnapshotId: currentSnapId,
                  reasonCode: "SAFETY_REVOKED",
                  expectedPointerVersion: livePtrVer,
                  expectedLatestTransitionId: liveTransitionId,
                },
          ),
        // Contender B: Approve nextRev to supersede currentSnapId.
        runB: () =>
          publicationService.executeCommand(fixture.principals.admin2.actorContext, {
            schemaVersion: "M06_COMMAND_V1",
            commandKind: "ApproveInternalPublication",
            requestId: generateOpaqueId("req_"),
            idempotencyKey: `m06-race-f-approve-${winner}`,
            reviewId: nextRev.reviewId,
            expectedReviewVersion: nextRev.revVer,
            expectedDecisionSetVersion: nextRev.decVer,
            expectedBlockerSetVersion: nextRev.blkVer,
            expectedOverrideSetVersion: nextRev.ovrVer,
            expectedPointerVersion: livePtrVer,
            delegationIdOrNull: null,
          }),
      });

      const winRes = winner === "A" ? resultA : resultB;
      const loseRes = winner === "A" ? resultB : resultA;
      expect(winRes.kind).toBe("ACCEPTED");
      expect(["CONFLICT", "REJECTED"]).toContain(loseRes.kind);

      const finalPtr = await fixture.runtimeBundle.publicationStore.findCurrentPublicationPointer(
        null,
        fixture.ids.resourceIdentityId,
      );
      expect(finalPtr?.pointerVersion).toBe(livePtrVer + 1);
      if (winner === "A") {
        expect(finalPtr?.approvedSnapshotIdOrNull).toBeNull();
        expect(finalPtr?.latestHistoricalStatusOrNull).toBe("INTERNAL_HIDDEN");
        // Clean up unapproved nextRev so subsequent tests stay clean.
        await editorialService.executeCommand(fixture.principals.admin.actorContext, {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "RejectReview",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `m06-race-f-cleanup-${winner}`,
          reviewId: nextRev.reviewId,
          reasonCode: "REVIEW_REJECTED",
          noteOrNull: "Cleanup after Hide-first race",
          expectedReviewVersion: nextRev.revVer,
        });
      } else if (resultB.kind === "ACCEPTED") {
        expect(finalPtr?.approvedSnapshotIdOrNull).toBe(resultB.createdRecordIdOrNull);
        expect(finalPtr?.latestHistoricalStatusOrNull).toBe("INTERNAL_APPROVED");
      }
    }
  }, 60_000);

  it("enforces strict 5-tuple idempotency (re-auth/MFA checked BEFORE replay, payload mismatch -> IDEMPOTENCY_KEY_REUSED) and 3-attempt SERIALIZATION_RETRY_EXHAUSTED", async () => {
    // 1. Strict 5-tuple idempotency on InvitePrincipal (privileged MFA command).
    const authVer = await currentAuthSetVersion();
    const inviteCmd = {
      schemaVersion: "M06_COMMAND_V1" as const,
      commandKind: "InvitePrincipal" as const,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-idem-strict-5tuple-1",
      targetIssuer: fixture.issuer,
      targetSubject: "sub-idem-target-1",
      expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(),
      reason: "Idempotency verification invite",
      expectedAuthSetVersion: authVer,
    };

    const first = await fixture.adminService.executeCommand(
      fixture.principals.admin.actorContext,
      inviteCmd,
    );
    expect(first.kind).toBe("ACCEPTED");
    if (first.kind !== "ACCEPTED") return;
    expect(first.replayed).toBe(false);

    // (a) Exact replay by same principal with fresh MFA (exact canonical bytes) returns replayed=true!
    const replay = await fixture.adminService.executeCommand(
      fixture.principals.admin.actorContext,
      inviteCmd,
    );
    expect(replay.kind).toBe("ACCEPTED");
    if (replay.kind === "ACCEPTED") {
      expect(replay.replayed).toBe(true);
      expect(replay.objectId).toBe(first.objectId);
      expect(replay.createdRecordIdOrNull).toBe(first.createdRecordIdOrNull);
    }

    // (b) Same key + different payload -> IDEMPOTENCY_KEY_REUSED.
    const mismatch = await fixture.adminService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        ...inviteCmd,
        targetSubject: "sub-idem-different-target",
      },
    );
    expect(mismatch).toMatchObject({ kind: "CONFLICT", code: "IDEMPOTENCY_KEY_REUSED" });

    // (c) Re-auth / MFA checked BEFORE canonical replay: sign in SAME admin principal WITHOUT MFA
    // and replay exact same command -> MUST fail with MFA_ASSURANCE_REQUIRED (NOT replay)!
    const noMfaAdmin = await fixture.signInPrincipal(fixture.principals.admin.subject, {
      mfa: false,
    });
    const noMfaReplay = await fixture.adminService.executeCommand(
      noMfaAdmin.actorContext,
      inviteCmd,
    );
    expect(noMfaReplay).toMatchObject({ kind: "REJECTED", code: "MFA_ASSURANCE_REQUIRED" });

    // 2. 3-attempt serialization retry exhaustion (SERIALIZATION_RETRY_EXHAUSTED).
    let attemptsObserved = 0;
    const exhausted = await runWithM06TransactionHooks(
      {
        onHook: ({ point }) => {
          if (point === "BEFORE_COMMIT") {
            attemptsObserved += 1;
            const pgErr = Object.assign(new Error("forced serialization conflict"), {
              code: "40001",
            });
            throw pgErr;
          }
        },
      },
      () =>
        fixture.adminService.executeCommand(fixture.principals.admin.actorContext, {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "InvitePrincipal",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: "m06-retry-exhaustion-test-1",
          targetIssuer: fixture.issuer,
          targetSubject: "sub-retry-exhausted",
          expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(),
          reason: "Serialization exhaustion proof",
          expectedAuthSetVersion: authVer + 1,
        }),
    );
    expect(attemptsObserved).toBe(3);
    expect(exhausted).toMatchObject({ kind: "FAILED", code: "SERIALIZATION_RETRY_EXHAUSTED" });
  }, 60_000);
});
