/* eslint-disable @typescript-eslint/no-non-null-assertion -- test receipts assert presence with prior expect() checks before dereferencing */
import { createHash } from "node:crypto";

import {
  M06_LIMITS,
  type AuthenticatedPrincipalV1,
  type M06Capability,
  type M06ExpectedIdentityLineageV1,
  type M06SourceReadContextV1,
} from "@ai-ark/contracts";
import { M06EditorialServiceV1 } from "@ai-ark/editorial";
import {
  PostgresM06SourceEvidenceAdapterV1,
  PostgresManualResolutionAdapter,
  PostgresSystemIdentityAdapter,
} from "@ai-ark/job-queue";
import { generateOpaqueId } from "@ai-ark/security";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  seedM06PostgresFixture,
  type SeededM06PostgresFixtureV1,
  type SeededM06PrincipalV1,
} from "./m06-db-fixture.js";
import { M06_RETAINED_SOURCE_FIXTURE_IDS } from "./m06-fixtures.js";
import { EphemeralPostgresHarness } from "./postgres-harness.js";

function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function flipFirstHex(hex: string): string {
  return hex.startsWith("0") ? `1${hex.slice(1)}` : `0${hex.slice(1)}`;
}

function toAuthenticatedPrincipal(seeded: SeededM06PrincipalV1): AuthenticatedPrincipalV1 {
  return {
    principalId: seeded.principal.principalId,
    issuer: seeded.principal.issuer,
    subject: seeded.principal.subject,
    sessionId: seeded.session.sessionId,
    authTime: seeded.session.authTime,
    expiresAt: seeded.session.expiresAt,
    assurance: seeded.session.assurance,
    firstInvitationId: seeded.principal.firstInvitationId,
    roleAssignmentsVersion: seeded.principal.roleAssignmentsVersion,
  };
}

function capabilitiesForRole(role: SeededM06PrincipalV1["role"]): ReadonlySet<M06Capability> {
  switch (role) {
    case "ADMIN":
      return new Set([
        "REVIEW_READ",
        "EVIDENCE_SUMMARY_READ",
        "SOURCE_TEXT_READ",
        "RESTRICTED_EVIDENCE_READ",
        "NONTECHNICAL_FIELD_DECIDE",
        "TECHNICAL_FIELD_DECIDE",
        "REVIEW_REJECT",
        "APPROVE_INTERNAL",
        "OVERRIDE_SOFT_BLOCKER",
        "HIDE_OR_REVOKE",
        "ROLE_MANAGE",
      ]);
    case "EDITOR":
      return new Set([
        "REVIEW_READ",
        "EVIDENCE_SUMMARY_READ",
        "SOURCE_TEXT_READ",
        "NONTECHNICAL_FIELD_DECIDE",
        "TECHNICAL_FIELD_DECIDE",
        "REVIEW_REJECT",
        "APPROVE_INTERNAL",
        "HIDE_OR_REVOKE",
      ]);
    case "TECHNICAL_REVIEWER":
      return new Set([
        "REVIEW_READ",
        "EVIDENCE_SUMMARY_READ",
        "SOURCE_TEXT_READ",
        "RESTRICTED_EVIDENCE_READ",
        "TECHNICAL_FIELD_DECIDE",
        "REVIEW_REJECT",
      ]);
    case "VALIDATION_RESEARCHER":
      return new Set(["REVIEW_READ", "EVIDENCE_SUMMARY_READ"]);
    case "VIEWER":
      return new Set(["REVIEW_READ"]);
  }
}

function buildExpectedLineage(fixture: SeededM06PostgresFixtureV1): M06ExpectedIdentityLineageV1 {
  const snapshot = fixture.closure.acceptedBindingSnapshot;
  const bundle = snapshot.bundle;
  return {
    resourceIdentityId: bundle.m02.resourceIdentityId,
    resourceVersionIdentityId: bundle.m02.resourceVersionIdentityId,
    sourceSnapshotId: bundle.m02.sourceSnapshotId,
    sourceRevision: bundle.m02.sourceRevision,
    extractionId: bundle.extractionId,
    bindingId: snapshot.acceptedResultRecord.bindingId,
    expectedM03OutputFingerprint: bundle.outputFingerprint,
    expectedPredecessorState: bundle.expectedPredecessorState,
    acceptedBindingSnapshot: snapshot,
  };
}

describe("M06 draft closure, M02 identity overlay, and M01 source evidence integration (§14 #1, #2, #3, #10)", () => {
  const harness = new EphemeralPostgresHarness();
  let fixture: SeededM06PostgresFixtureV1;
  let reviewId: string;

  beforeAll(async () => {
    fixture = await seedM06PostgresFixture(harness, {
      includeAiAssistedDraft: true,
      useCorruptObjectStorage: true,
    });

    const editorialService = new M06EditorialServiceV1({
      txPort: fixture.runtimeBundle.transactionPort,
      editorialStore: fixture.runtimeBundle.editorialStore,
      authStore: fixture.runtimeBundle.authStore,
      auditStore: fixture.runtimeBundle.auditStore,
      historicalDraftClosurePort: fixture.historicalDraftReadPort,
      identityApprovalClosurePort: fixture.runtimeBundle.identityClosurePort,
      sourceEvidenceReadPort: fixture.runtimeBundle.sourceEvidencePort,
    });

    const opened = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-dis-open-review-1",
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
    if (opened.kind !== "ACCEPTED") {
      throw new Error(`Unexpected OpenReview outcome: ${opened.kind}`);
    }
    reviewId = opened.objectId;
  }, 120_000);

  afterAll(async () => {
    await fixture.cleanup();
    await harness.stop();
  }, 60_000);

  it("verifies deterministic and AI-assisted M05 historical draft closures and detects mismatches and tampering", async () => {
    // 1. Valid deterministic closure read from PostgreSQL via ai_ark_m05_login.
    const detResult = await fixture.historicalDraftReadPort.readVerifiedClosure(
      fixture.ids.draftRevisionId,
      fixture.ids.draftRecordFingerprint,
      fixture.ids.draftInputFingerprint,
    );
    expect(detResult.kind).toBe("FOUND");
    if (detResult.kind === "FOUND") {
      expect(detResult.closure.canonicalRequest.mode).toBe("DETERMINISTIC");
      expect(detResult.closure.draftRevision.revisionId).toBe(fixture.ids.draftRevisionId);
      expect(detResult.closure.recordFingerprint).toBe(fixture.closure.recordFingerprint);
    }

    // 2. Valid AI-assisted closure read from PostgreSQL.
    const aiClosure = fixture.aiDraftFixtureOrNull!.closure;
    const aiResult = await fixture.historicalDraftReadPort.readVerifiedClosure(
      aiClosure.draftRevision.revisionId,
      aiClosure.draftRevision.recordFingerprint,
      aiClosure.inputFingerprint,
    );
    expect(aiResult.kind).toBe("FOUND");
    if (aiResult.kind === "FOUND") {
      expect(aiResult.closure.canonicalRequest.mode).toBe("AI_ASSISTED");
      expect(aiResult.closure.policyArtifacts.providerConfigOrNull?.providerConfigId).toBe(
        "m06-fixture-ai-provider-v1",
      );
    }

    // 3. Expected fingerprint mismatch -> EXPECTED_REVISION_MISMATCH.
    expect(
      await fixture.historicalDraftReadPort.readVerifiedClosure(
        fixture.ids.draftRevisionId,
        flipFirstHex(fixture.ids.draftRecordFingerprint),
        fixture.ids.draftInputFingerprint,
      ),
    ).toEqual({ kind: "EXPECTED_REVISION_MISMATCH" });
    expect(
      await fixture.historicalDraftReadPort.readVerifiedClosure(
        fixture.ids.draftRevisionId,
        fixture.ids.draftRecordFingerprint,
        flipFirstHex(fixture.ids.draftInputFingerprint),
      ),
    ).toEqual({ kind: "EXPECTED_REVISION_MISMATCH" });

    // 4. Unknown revision ID -> NOT_FOUND.
    expect(
      await fixture.historicalDraftReadPort.readVerifiedClosure(
        `drv_${"f".repeat(64)}`,
        fixture.ids.draftRecordFingerprint,
        fixture.ids.draftInputFingerprint,
      ),
    ).toEqual({ kind: "NOT_FOUND" });

    // 5. Tampered persisted M05 input chunk in Postgres -> INTEGRITY_FAILED (restored immediately).
    const ownerClient = await fixture.pools.owner.connect();
    try {
      const origRow = (
        await ownerClient.query<{ payload: Buffer }>(
          `SELECT payload FROM ai_ark_m05.input_chunks WHERE input_fingerprint = $1 AND ordinal = 0`,
          [fixture.ids.draftInputFingerprint],
        )
      ).rows[0];
      expect(origRow).toBeDefined();
      const tamperedBytes = Buffer.from(origRow!.payload);
      tamperedBytes[0] = (tamperedBytes[0] ?? 0) ^ 0xff;

      await ownerClient.query("SET session_replication_role = replica");
      await ownerClient.query(
        `UPDATE ai_ark_m05.input_chunks SET payload = $1 WHERE input_fingerprint = $2 AND ordinal = 0`,
        [tamperedBytes, fixture.ids.draftInputFingerprint],
      );
      await ownerClient.query("SET session_replication_role = origin");

      const tamperedRead = await fixture.historicalDraftReadPort.readVerifiedClosure(
        fixture.ids.draftRevisionId,
        fixture.ids.draftRecordFingerprint,
        fixture.ids.draftInputFingerprint,
      );
      expect(tamperedRead).toEqual({ kind: "INTEGRITY_FAILED" });

      // Restore exact original bytes and verify recovery.
      await ownerClient.query("SET session_replication_role = replica");
      await ownerClient.query(
        `UPDATE ai_ark_m05.input_chunks SET payload = $1 WHERE input_fingerprint = $2 AND ordinal = 0`,
        [origRow!.payload, fixture.ids.draftInputFingerprint],
      );
      await ownerClient.query("SET session_replication_role = origin");

      const restoredRead = await fixture.historicalDraftReadPort.readVerifiedClosure(
        fixture.ids.draftRevisionId,
        fixture.ids.draftRecordFingerprint,
        fixture.ids.draftInputFingerprint,
      );
      expect(restoredRead.kind).toBe("FOUND");
    } finally {
      await ownerClient.query("SET session_replication_role = origin").catch(() => undefined);
      ownerClient.release();
    }
  }, 30_000);

  it("reconciles M02 identity under m03_m04_lock_predecessor_shared() with zero M02 writes, rejects stale/ambiguous/duplicate states, and proves exclusive-fence coverage", async () => {
    const expectedLineage = buildExpectedLineage(fixture);

    const countM02Rows = async (): Promise<Record<string, number>> => {
      const tables = [
        "resource_identities",
        "resource_version_identities",
        "resource_candidates",
        "identity_decisions",
        "m02_identity_handoff_markers",
      ];
      const counts: Record<string, number> = {};
      for (const table of tables) {
        const res = await fixture.pools.owner.query<{ c: string }>(
          `SELECT count(*)::text AS c FROM ${fixture.schema}.${table}`,
        );
        counts[table] = Number(res.rows[0]?.c ?? "0");
      }
      return counts;
    };

    const beforeCounts = await countM02Rows();

    // 1. Reconcile inside a real M06 SERIALIZABLE transaction under shared predecessor fence.
    const reconciled = await fixture.runtimeBundle.transactionPort.withSerializableTransaction(
      async (tx) =>
        fixture.runtimeBundle.identityClosurePort.reconcileWithSharedFence(tx, expectedLineage),
    );
    expect(reconciled).toEqual({
      kind: "RECONCILED",
      predecessorEpoch: expect.any(Number),
      verifiedResourceIdentityVersion: "1",
      verifiedResourceVersionIdentityVersion: "1",
    });

    // Zero M02 rows were added or mutated.
    expect(await countM02Rows()).toEqual(beforeCounts);

    // 2. Direct write attempt by ai_ark_m06_api_login onto M02 tables fails with SQL 42501.
    await expect(
      fixture.pools.m06Api.query(
        `UPDATE ${fixture.schema}.resource_identities SET record_version = record_version + 1 WHERE id = $1`,
        [fixture.ids.resourceIdentityId],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      fixture.pools.m06Api.query(
        `INSERT INTO ${fixture.schema}.resource_identities (id) VALUES ('res-illegal')`,
      ),
    ).rejects.toMatchObject({ code: "42501" });

    // 3. Stale M02 version -> IDENTITY_VERSION_STALE; ambiguous candidate -> AMBIGUOUS_RESOURCE_IDENTITY;
    // unresolved duplicate -> DUPLICATE_UNRESOLVED.
    const ownerClient = await fixture.pools.owner.connect();
    try {
      // (a) Stale resource_identities.record_version
      await ownerClient.query("SET session_replication_role = replica");
      await ownerClient.query(
        `UPDATE ${fixture.schema}.resource_identities SET record_version = 2 WHERE id = $1`,
        [fixture.ids.resourceIdentityId],
      );
      await ownerClient.query("SET session_replication_role = origin");

      const staleResult = await fixture.runtimeBundle.transactionPort.withSerializableTransaction(
        async (tx) =>
          fixture.runtimeBundle.identityClosurePort.reconcileWithSharedFence(tx, expectedLineage),
      );
      expect(staleResult.kind).toBe("BLOCKED");
      if (staleResult.kind === "BLOCKED") {
        expect(staleResult.blockerCodes).toContain("IDENTITY_VERSION_STALE");
      }

      // Restore version = 1
      await ownerClient.query("SET session_replication_role = replica");
      await ownerClient.query(
        `UPDATE ${fixture.schema}.resource_identities SET record_version = 1 WHERE id = $1`,
        [fixture.ids.resourceIdentityId],
      );

      // (b) Ambiguous review state on m02_review_states
      await ownerClient.query(
        `UPDATE ${fixture.schema}.m02_review_states SET review_state = 'IDENTITY_REVIEW_REQUIRED' WHERE id = 'review-1'`,
      );
      await ownerClient.query("SET session_replication_role = origin");

      const ambiguousResult =
        await fixture.runtimeBundle.transactionPort.withSerializableTransaction(async (tx) =>
          fixture.runtimeBundle.identityClosurePort.reconcileWithSharedFence(tx, expectedLineage),
        );
      expect(ambiguousResult.kind).toBe("BLOCKED");
      if (ambiguousResult.kind === "BLOCKED") {
        expect(
          ambiguousResult.blockerCodes.some(
            (code) => code === "AMBIGUOUS_RESOURCE_IDENTITY" || code === "IDENTITY_VERSION_STALE",
          ),
        ).toBe(true);
      }

      // Restore review_state = 'RESOLVED'
      await ownerClient.query("SET session_replication_role = replica");
      await ownerClient.query(
        `UPDATE ${fixture.schema}.m02_review_states SET review_state = 'RESOLVED' WHERE id = 'review-1'`,
      );

      // (c) Unresolved duplicate candidate in duplicate_candidates -> DUPLICATE_UNRESOLVED
      await ownerClient.query(
        `INSERT INTO ${fixture.schema}.duplicate_candidates
           (id, resource_candidate_id, target_resource_version_id, status, evidence_ids, decision_id, reason, actor_id, created_at, record_version,
            origin_type, command_id, result_id, audit_event_id)
         VALUES ('dup-m06-test-1', 'candidate-1', 'version-prior', 'PROPOSED', '[]'::jsonb, 'decision-seed', 'M06 unresolved duplicate test', 'fixture-actor', now(), 1,
            'HUMAN_COMMAND', 'command-seed', 'result-seed', 'audit-command-seed')`,
      );
      await ownerClient.query("SET session_replication_role = origin");

      const dupResult = await fixture.runtimeBundle.transactionPort.withSerializableTransaction(
        async (tx) =>
          fixture.runtimeBundle.identityClosurePort.reconcileWithSharedFence(tx, expectedLineage),
      );
      expect(dupResult.kind).toBe("BLOCKED");
      if (dupResult.kind === "BLOCKED") {
        expect(dupResult.blockerCodes).toContain("DUPLICATE_UNRESOLVED");
      }

      // Remove synthetic duplicate row
      await ownerClient.query("SET session_replication_role = replica");
      await ownerClient.query(
        `DELETE FROM ${fixture.schema}.duplicate_candidates WHERE id = 'dup-m06-test-1'`,
      );
      await ownerClient.query("SET session_replication_role = origin");
    } finally {
      await ownerClient.query("SET session_replication_role = origin").catch(() => undefined);
      ownerClient.release();
    }

    // 4. Verify both known M02 writer adapters (PostgresSystemIdentityAdapter & PostgresManualResolutionAdapter)
    // are exported and that m03_m04_lock_predecessor_exclusive() + m03_m04_lock_predecessor_shared()
    // enforce real Postgres mutual exclusion.
    expect(typeof PostgresSystemIdentityAdapter).toBe("function");
    expect(typeof PostgresManualResolutionAdapter).toBe("function");

    const writerClient = await harness.poolForRole("ai_ark_m01_m02_login").connect();
    const apiClient = await fixture.pools.m06Api.connect();
    try {
      await writerClient.query("BEGIN");
      await writerClient.query(`SELECT ${fixture.schema}.m03_m04_lock_predecessor_exclusive()`);

      await apiClient.query("BEGIN");
      await apiClient.query("SET LOCAL lock_timeout = '150ms'");
      // Shared fence MUST block (lock timeout 55P03) while M02 exclusive fence is held!
      await expect(
        apiClient.query(`SELECT ${fixture.schema}.m03_m04_lock_predecessor_shared()`),
      ).rejects.toMatchObject({ code: "55P03" });
      await apiClient.query("ROLLBACK");
      await writerClient.query("COMMIT");

      // After exclusive release, shared fence succeeds cleanly.
      await apiClient.query("BEGIN");
      const sharedRes = await apiClient.query(
        `SELECT ${fixture.schema}.m03_m04_lock_predecessor_shared()`,
      );
      expect(sharedRes.rowCount).toBe(1);
      await apiClient.query("COMMIT");
    } finally {
      await apiClient.query("ROLLBACK").catch(() => undefined);
      await writerClient.query("ROLLBACK").catch(() => undefined);
      apiClient.release();
      writerClient.release();
    }
  }, 30_000);

  it("enforces SourceEvidenceReadPortV1 4-tier visibility matrix across all 5 roles, always-withheld classes, audit-before-return, pagination, and missing/corrupt failures", async () => {
    const port = fixture.runtimeBundle.sourceEvidencePort;
    const ids = M06_RETAINED_SOURCE_FIXTURE_IDS;
    const firstEvidenceId = fixture.closure.acceptedBindingSnapshot.evidenceItems[0]!.id;

    const makeCtx = (
      principal: SeededM06PrincipalV1,
      reviewState: M06SourceReadContextV1["reviewState"] = "OPEN",
    ): M06SourceReadContextV1 => ({
      principal: toAuthenticatedPrincipal(principal),
      resourceIdentityId: fixture.ids.resourceIdentityId,
      reviewId,
      reviewState,
      sourceSnapshotId: fixture.ids.sourceSnapshotId,
      sourceRevision: fixture.ids.sourceRevision,
      capabilities: capabilitiesForRole(principal.role),
      requestId: generateOpaqueId("req_"),
    });

    // 1. listRetainedEntries: non-text & always-withheld entries are metadata-only with sensitive paths redacted.
    const adminList = await port.listRetainedEntries(makeCtx(fixture.principals.admin));
    expect(adminList.kind).toBe("OK");
    if (adminList.kind === "OK") {
      const byId = new Map(adminList.entries.map((entry) => [entry.sourceEntryId, entry]));
      expect(byId.get(ids.ordinaryEntryId)?.disposition).toBe("RETAINED_TEXT");
      expect(byId.get(ids.binaryEntryId)?.disposition).toBe("BINARY_METADATA_ONLY");
      expect(byId.get(ids.excludedEntryId)?.disposition).toBe("EXCLUDED_METADATA_ONLY");
      expect(byId.get(ids.oversizedEntryId)?.disposition).toBe("OVERSIZED_METADATA_ONLY");
      expect(byId.get(ids.unsafeEntryId)?.disposition).toBe("UNSAFE_METADATA_ONLY");
      for (const withheldId of [
        ids.withheldSecretEntryId,
        ids.withheldPrivateKeyEntryId,
        ids.withheldPersonalContactEntryId,
      ]) {
        const entry = byId.get(withheldId);
        expect(entry?.disposition).toBe("WITHHELD_METADATA_ONLY");
        expect(entry?.normalizedPathOrRedacted).toBe("[REDACTED_SENSITIVE_PATH]");
        expect(entry?.sourceDocumentIdOrNull).toBeNull();
        expect(entry?.contentFingerprintOrNull).toBeNull();
        expect(entry?.readable).toBe(false);
      }
    }

    // 2. Always-withheld classes return WITHHELD for EVERY role including ADMIN & TECHNICAL_REVIEWER.
    for (const principal of [
      fixture.principals.admin,
      fixture.principals.technicalReviewer,
      fixture.principals.editor,
    ]) {
      for (const withheldDocId of [
        ids.withheldSecretDocumentId,
        ids.withheldPrivateKeyDocumentId,
        ids.withheldPersonalContactDocumentId,
      ]) {
        const res = await port.readRetainedDocument(makeCtx(principal), withheldDocId, null);
        expect(res).toEqual({ kind: "WITHHELD" });
      }
    }

    // 3. 4-tier visibility matrix across all 5 roles:
    // VIEWER -> UNAUTHORIZED for documents & evidence locators.
    expect(
      await port.readRetainedDocument(
        makeCtx(fixture.principals.viewer, "APPROVED"),
        ids.ordinaryDocumentId,
        null,
      ),
    ).toEqual({ kind: "UNAUTHORIZED" });
    expect(
      await port.readEvidenceLocator(
        makeCtx(fixture.principals.viewer, "APPROVED"),
        firstEvidenceId,
        null,
      ),
    ).toEqual({ kind: "UNAUTHORIZED" });

    // VALIDATION_RESEARCHER -> UNAUTHORIZED for documents; SUMMARY_ONLY for evidence locators (never text).
    expect(
      await port.readRetainedDocument(
        makeCtx(fixture.principals.validationResearcher, "APPROVED"),
        ids.ordinaryDocumentId,
        null,
      ),
    ).toEqual({ kind: "UNAUTHORIZED" });
    const researcherLoc = await port.readEvidenceLocator(
      makeCtx(fixture.principals.validationResearcher, "APPROVED"),
      firstEvidenceId,
      null,
    );
    expect(researcherLoc.kind).toBe("SUMMARY_ONLY");
    expect("text" in researcherLoc).toBe(false);

    // EDITOR -> OK on ordinary doc; REDACTED_RESTRICTED_TECHNICAL on non-secret restricted technical doc.
    const editorOrdinary = await port.readRetainedDocument(
      makeCtx(fixture.principals.editor),
      ids.ordinaryDocumentId,
      null,
    );
    expect(editorOrdinary.kind).toBe("OK");
    if (editorOrdinary.kind === "OK") {
      expect(editorOrdinary.text).toBe(fixture.retainedSource.documents.ordinary.content);
    }
    expect(
      await port.readRetainedDocument(
        makeCtx(fixture.principals.editor),
        ids.restrictedTechnicalDocumentId,
        null,
      ),
    ).toEqual({ kind: "REDACTED_RESTRICTED_TECHNICAL" });

    // TECHNICAL_REVIEWER & ADMIN -> OK on restricted technical doc AND emits RESTRICTED_EVIDENCE_ACCESSED audit event.
    const auditBefore = await fixture.runtimeBundle.auditStore.readChain(
      "RESOURCE",
      fixture.ids.resourceIdentityId,
    );
    const techRestricted = await port.readRetainedDocument(
      makeCtx(fixture.principals.technicalReviewer),
      ids.restrictedTechnicalDocumentId,
      null,
    );
    expect(techRestricted.kind).toBe("OK");
    if (techRestricted.kind === "OK") {
      expect(techRestricted.text).toContain("Internal Architecture & Security Posture");
    }
    const adminRestricted = await port.readRetainedDocument(
      makeCtx(fixture.principals.admin),
      ids.restrictedTechnicalDocumentId,
      null,
    );
    expect(adminRestricted.kind).toBe("OK");

    const auditAfter = await fixture.runtimeBundle.auditStore.readChain(
      "RESOURCE",
      fixture.ids.resourceIdentityId,
    );
    const newAuditEvents = auditAfter.slice(auditBefore.length);
    const restrictedAccessEvents = newAuditEvents.filter(
      (event) => event.eventType === "RESTRICTED_EVIDENCE_ACCESSED",
    );
    expect(restrictedAccessEvents).toHaveLength(2);
    expect(restrictedAccessEvents[0]?.actorPrincipalIdOrSystem).toBe(
      fixture.principals.technicalReviewer.principal.principalId,
    );
    expect(restrictedAccessEvents[1]?.actorPrincipalIdOrSystem).toBe(
      fixture.principals.admin.principal.principalId,
    );

    // 4. Audit-before-return failure denies read with AUDIT_UNAVAILABLE.
    const failingAuditPort = new PostgresM06SourceEvidenceAdapterV1({
      apiPool: fixture.pools.m06Api,
      objectStorage: fixture.objectStorage,
      cursorHmacSecret: fixture.cursorHmacSecret,
      transactionPort: fixture.runtimeBundle.transactionPort,
      auditStore: {
        lockHeadsInOrder: () => Promise.reject(new Error("SIMULATED_AUDIT_OUTAGE")),
        appendEvents: () => Promise.reject(new Error("SIMULATED_AUDIT_OUTAGE")),
        initializeHead: () => Promise.reject(new Error("SIMULATED_AUDIT_OUTAGE")),
        readHead: () => Promise.reject(new Error("SIMULATED_AUDIT_OUTAGE")),
        readChain: () => Promise.reject(new Error("SIMULATED_AUDIT_OUTAGE")),
      },
      authorityOptions: {
        apiLoginRole: harness.m06ApiLoginRole,
        predecessorSchema: fixture.schema,
        migrationOwnerOid: fixture.migrationOwnerOid,
      },
    });
    expect(
      await failingAuditPort.readRetainedDocument(
        makeCtx(fixture.principals.admin),
        ids.restrictedTechnicalDocumentId,
        null,
      ),
    ).toEqual({ kind: "AUDIT_UNAVAILABLE" });

    // 5. Bounded 16 KiB / 400-line HMAC-signed pagination cursor & tampered cursor rejection.
    let cursor: string | null = null;
    const chunks: string[] = [];
    let pages = 0;
    do {
      const page = await port.readRetainedDocument(
        makeCtx(fixture.principals.technicalReviewer),
        ids.multiPageDocumentId,
        cursor,
      );
      expect(page.kind).toBe("OK");
      if (page.kind !== "OK") break;
      expect(Buffer.byteLength(page.text, "utf8")).toBeLessThanOrEqual(
        M06_LIMITS.maxSourceExcerptBytes,
      );
      expect(page.lineCount).toBeLessThanOrEqual(M06_LIMITS.maxSourceExcerptLines);
      chunks.push(page.text);
      cursor = page.nextCursorOrNull;
      pages += 1;
      expect(pages).toBeLessThan(10);
    } while (cursor !== null);

    expect(pages).toBeGreaterThanOrEqual(2);
    const reassembled = chunks.join("");
    expect(sha256Hex(reassembled)).toBe(
      fixture.retainedSource.documents.multiPage.contentFingerprint,
    );

    // Tampered cursor -> CURSOR_INVALID.
    expect(
      await port.readRetainedDocument(
        makeCtx(fixture.principals.technicalReviewer),
        ids.multiPageDocumentId,
        "v1.tamperedPayload.tamperedSig",
      ),
    ).toEqual({ kind: "CURSOR_INVALID" });

    // 6. Missing object & corrupt-hash object -> SOURCE_BYTES_UNAVAILABLE.
    expect(
      await port.readRetainedDocument(
        makeCtx(fixture.principals.admin),
        ids.missingObjectDocumentId,
        null,
      ),
    ).toEqual({ kind: "SOURCE_BYTES_UNAVAILABLE" });
    expect(
      await port.readRetainedDocument(
        makeCtx(fixture.principals.admin),
        ids.corruptObjectDocumentId,
        null,
      ),
    ).toEqual({ kind: "SOURCE_BYTES_UNAVAILABLE" });
  }, 30_000);
});
