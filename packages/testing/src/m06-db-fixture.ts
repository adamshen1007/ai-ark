import { createHash, randomBytes } from "node:crypto";

import {
  canonicalJsonM03,
  sha256HexM06,
  type EvidenceBindingRequestV1,
  type HistoricalDraftClosureReadPortV1,
  type M05HistoricalDraftClosureV1,
  type M06AssuranceV1,
  type M06Role,
  type M06RoleScopeKind,
  type ObjectStorage,
  type PrincipalRecordV1,
  type SessionRecordV1,
} from "@ai-ark/contracts";
import {
  m03LogicalProjection,
  projectEvidenceBinding,
  type EvidenceBindingCandidateV1,
} from "@ai-ark/evidence";
import {
  createM06PostgresRuntimeBundle,
  PostgresDraftPersistenceAdapterV1,
  PostgresEvidencePersistenceAdapterV1,
  type M06PostgresRuntimeBundleV1,
} from "@ai-ark/job-queue";
import {
  completeAuthenticatedSignIn,
  createBootstrapConfirmPreAuthTransaction,
  executeBootstrap,
  generateOpaqueId,
  M06AdminServiceV1,
  SingleUseBootstrapNonceGuardV1,
  type M06ActorSessionContextV1,
} from "@ai-ark/security";
import { Pool } from "pg";

// @ts-expect-error JavaScript migration CLI module has no TypeScript declaration file.
import { migrate as rawDbMigrate } from "../../../scripts/db-migrate.mjs";
import { seedM02ProductionGraph } from "./m02-postgres-fixture.js";
import {
  M03_GENUINE_ACQUISITION_RESULT,
  M03_GENUINE_EXPECTED_PREDECESSOR_STATE,
  M03_GENUINE_FIXTURE_IDS,
  M03_GENUINE_FIXTURE_TIMESTAMPS,
} from "./m03-genuine-bundle-fixture.js";
import {
  createM06AiAssistedDraftClosureFixture,
  createM06DeterministicDraftClosureFixture,
  createM06RetainedSourceStorageFixture,
  M06_DEFAULT_ORDINARY_SKILL_MD,
  M06_FIXTURE_AI_PROVIDER_CONFIG,
  type M06RetainedSourceStorageFixtureV1,
  type M06VerifiedDraftClosureFixtureV1,
} from "./m06-fixtures.js";
import type { EphemeralPostgresHarness } from "./postgres-harness.js";

const runDbMigrate = rawDbMigrate as (
  env: Readonly<Record<string, string>>,
) => Promise<{ readonly appliedFrom: number; readonly total: number }>;

const sha256Hex = (value: string | Uint8Array): string =>
  createHash("sha256").update(value).digest("hex");

const canonicalBytes = (value: unknown): Buffer => Buffer.from(canonicalJsonM03(value), "utf8");

export const M06_DEFAULT_FIXTURE_ISSUER = "https://idp.m06-fixture.example.invalid" as const;

export const M06_DEFAULT_FIXTURE_SUBJECTS = Object.freeze({
  admin: "sub-m06-admin-1",
  admin2: "sub-m06-admin-2",
  editor: "sub-m06-editor-1",
  technicalReviewer: "sub-m06-tech-reviewer-1",
  validationResearcher: "sub-m06-validation-researcher-1",
  viewer: "sub-m06-viewer-1",
} as const);

export interface SeededM06PrincipalV1 {
  readonly roleKey: keyof typeof M06_DEFAULT_FIXTURE_SUBJECTS;
  readonly role: M06Role;
  readonly scopeKind: M06RoleScopeKind;
  readonly resourceIdentityIdOrNull: string | null;
  readonly issuer: string;
  readonly subject: string;
  readonly principal: PrincipalRecordV1;
  readonly session: SessionRecordV1;
  readonly rawSessionToken: string;
  readonly rawCsrfToken: string;
  readonly actorContext: M06ActorSessionContextV1;
}

export interface SeedM06PostgresFixtureOptionsV1 {
  readonly ownerPool?: Pool;
  readonly schema?: string;
  readonly sentinel?: string;
  readonly issuer?: string;
  readonly processSecret?: string;
  readonly cursorHmacSecret?: string;
  readonly draftFixture?: M06VerifiedDraftClosureFixtureV1;
  readonly includeAiAssistedDraft?: boolean;
  readonly ordinarySkillMdText?: string;
  readonly useCorruptObjectStorage?: boolean;
  readonly migrateFn?: (
    env: Readonly<Record<string, string>>,
  ) => Promise<{ readonly appliedFrom: number; readonly total: number }>;
}

export interface SeededM06PostgresFixtureV1 {
  readonly schema: string;
  readonly sentinel: string;
  readonly issuer: string;
  readonly processSecret: string;
  readonly cursorHmacSecret: string;
  readonly migrationOwnerRole: string;
  readonly migrationOwnerOid: string;
  readonly migrationEnv: Readonly<Record<string, string>>;
  readonly pools: {
    readonly owner: Pool;
    readonly m04: Pool;
    readonly m05: Pool;
    readonly m06Api: Pool;
    readonly m06Projection: Pool;
  };
  readonly runtimeBundle: M06PostgresRuntimeBundleV1;
  readonly adminService: M06AdminServiceV1;
  readonly historicalDraftReadPort: HistoricalDraftClosureReadPortV1;
  readonly m05Adapter: PostgresDraftPersistenceAdapterV1;
  readonly m04Adapter: PostgresEvidencePersistenceAdapterV1;
  readonly objectStorage: ObjectStorage;
  readonly retainedSource: M06RetainedSourceStorageFixtureV1;
  readonly draftFixture: M06VerifiedDraftClosureFixtureV1;
  readonly aiDraftFixtureOrNull: M06VerifiedDraftClosureFixtureV1 | null;
  readonly closure: M05HistoricalDraftClosureV1;
  readonly ids: {
    readonly resourceIdentityId: string;
    readonly resourceVersionIdentityId: string;
    readonly sourceSnapshotId: string;
    readonly sourceRevision: string;
    readonly extractionId: string;
    readonly bindingId: string;
    readonly draftRevisionId: string;
    readonly draftRecordFingerprint: string;
    readonly draftInputFingerprint: string;
  };
  readonly principals: {
    readonly admin: SeededM06PrincipalV1;
    readonly admin2: SeededM06PrincipalV1;
    readonly editor: SeededM06PrincipalV1;
    readonly technicalReviewer: SeededM06PrincipalV1;
    readonly validationResearcher: SeededM06PrincipalV1;
    readonly viewer: SeededM06PrincipalV1;
  };
  readonly signInPrincipal: (
    subject: string,
    options?: { readonly mfa?: boolean; readonly authTime?: Date; readonly issuer?: string },
  ) => Promise<{
    readonly principal: PrincipalRecordV1;
    readonly session: SessionRecordV1;
    readonly rawSessionToken: string;
    readonly rawCsrfToken: string;
    readonly actorContext: M06ActorSessionContextV1;
  }>;
  readonly cleanup: () => Promise<void>;
}

function quoteIdentifier(identifier: string): string {
  if (!/^[a-z][a-z0-9_]{0,62}$/u.test(identifier)) {
    throw new Error(`M06_DB_FIXTURE_INVALID_IDENTIFIER:${identifier}`);
  }
  return `"${identifier}"`;
}

function buildM04CandidateFromClosure(
  fixture: M06VerifiedDraftClosureFixtureV1,
  idempotencyKey: string,
): EvidenceBindingCandidateV1 {
  const bundle = fixture.bundle;
  const request: EvidenceBindingRequestV1 = {
    schemaVersion: "M04_EVIDENCE_BINDING_REQUEST_V1",
    idempotencyKey,
    extractionId: bundle.extractionId,
    expectedM03OutputFingerprint: bundle.outputFingerprint,
    expectedResourceIdentityId: bundle.m02.resourceIdentityId,
    expectedResourceVersionIdentityId: bundle.m02.resourceVersionIdentityId,
    expectedSourceSnapshotId: bundle.m02.sourceSnapshotId,
    expectedSourceRevision: bundle.m02.sourceRevision,
    expectedPredecessorState: bundle.expectedPredecessorState,
    evidencePolicyVersion: "m04-evidence-policy-v1",
    materialFieldRegistryVersion: "m04-material-fields-v1",
  };
  const requestPayload = canonicalBytes(request);
  const semanticRequest = Object.fromEntries(
    Object.entries(request).filter(([key]) => key !== "idempotencyKey"),
  );
  const bundlePayload = canonicalBytes(bundle);
  const logicalPayload = canonicalBytes(m03LogicalProjection(bundle));
  return {
    request,
    requestCanonicalPayload: requestPayload,
    requestFingerprint: sha256Hex(requestPayload),
    semanticRequestFingerprint: sha256Hex(canonicalBytes(semanticRequest)),
    bundle,
    bundleCanonicalPayload: bundlePayload,
    bundleCanonicalSha256: sha256Hex(bundlePayload),
    logicalPayload,
    logicalPayloadSha256: sha256Hex(logicalPayload),
    ...projectEvidenceBinding(bundle),
  };
}

function buildMfaAssurance(nowIso: string, mfa: boolean): M06AssuranceV1 {
  if (mfa) {
    return {
      level: "MFA",
      acrOrNull: "urn:m06:mfa",
      amr: ["pwd", "mfa", "hwk"],
      mfaVerifiedAtOrNull: nowIso,
    };
  }
  return {
    level: "STANDARD",
    acrOrNull: null,
    amr: ["pwd"],
    mfaVerifiedAtOrNull: null,
  };
}

async function readCurrentAuthSetVersion(apiPool: Pool): Promise<number> {
  const result = await apiPool.query<{ auth_set_version: string }>(
    "SELECT auth_set_version::text FROM ai_ark_m06.global_auth_guard WHERE id = 'global-auth'",
  );
  const raw = result.rows[0]?.auth_set_version;
  if (raw === undefined) {
    throw new Error("M06_DB_FIXTURE_GLOBAL_AUTH_GUARD_MISSING");
  }
  return Number.parseInt(raw, 10);
}

/**
 * Applies migrations 001–005 to a disposable PostgreSQL harness, seeds a complete
 * verified M01→M02→M03→M04→M05 lineage plus retained M01 objects, bootstraps the
 * initial global ADMIN, creates all standard M06 test principals (`admin`, `admin2`,
 * `editor`, `technicalReviewer`, `validationResearcher`, `viewer`), and returns
 * ready-to-use pools, runtime bundle, read ports, and authenticated sessions.
 */
export async function seedM06PostgresFixture(
  harness: EphemeralPostgresHarness,
  options: SeedM06PostgresFixtureOptionsV1 = {},
): Promise<SeededM06PostgresFixtureV1> {
  const schema = options.schema ?? "public";
  const sentinel = options.sentinel ?? `m06-fixture-sentinel-${randomBytes(6).toString("hex")}`;
  const issuer = options.issuer ?? M06_DEFAULT_FIXTURE_ISSUER;
  const processSecret =
    options.processSecret ?? "m06-fixture-process-secret-32-bytes-minimum-value";
  const cursorHmacSecret =
    options.cursorHmacSecret ?? "m06-fixture-cursor-hmac-secret-32-bytes-minimum";

  let ownerPool: Pool;
  let createdLocalOwnerPool = false;
  if (options.ownerPool !== undefined) {
    ownerPool = options.ownerPool;
  } else {
    let alreadyStarted: boolean;
    try {
      harness.connectionUri();
      alreadyStarted = true;
    } catch {
      alreadyStarted = false;
    }
    if (alreadyStarted) {
      ownerPool = new Pool({ connectionString: harness.connectionUri(), max: 4 });
      createdLocalOwnerPool = true;
    } else {
      ownerPool = await harness.start();
    }
  }

  const migrationOwner = (
    await ownerPool.query<{ oid: string; role_name: string }>(
      "SELECT oid::text, current_user AS role_name FROM pg_roles WHERE rolname = current_user",
    )
  ).rows[0];
  if (migrationOwner === undefined) {
    throw new Error("M06_DB_FIXTURE_MIGRATION_OWNER_MISSING");
  }
  const migrationOwnerRole = migrationOwner.role_name;
  const migrationOwnerOid = migrationOwner.oid;

  const database = (
    await ownerPool.query<{ current_database: string }>("SELECT current_database()")
  ).rows[0]?.current_database;
  if (database === undefined || !/^[A-Za-z0-9_]+$/u.test(database)) {
    throw new Error("M06_DB_FIXTURE_DATABASE_INVALID");
  }
  await ownerPool.query(`COMMENT ON DATABASE ${database} IS 'ai-ark-m04-disposable:${sentinel}'`);

  const migrationEnv = harness.migrationEnv({ schema, sentinel });
  const migrate = options.migrateFn ?? runDbMigrate;
  await migrate(migrationEnv);

  const draftFixture =
    options.draftFixture ?? (await createM06DeterministicDraftClosureFixture({ multiAtom: true }));
  const aiDraftFixtureOrNull =
    options.includeAiAssistedDraft === true
      ? await createM06AiAssistedDraftClosureFixture({
          snapshot: draftFixture.snapshot,
          idempotencyKey: "m06-db-fixture-ai-draft-key",
          regenerationToken: "m06-db-fixture-ai-draft-gen",
        })
      : null;

  const retainedSource = await createM06RetainedSourceStorageFixture({
    sourceSnapshotId: draftFixture.bundle.m02.sourceSnapshotId,
    ordinarySkillMdText: options.ordinarySkillMdText ?? M06_DEFAULT_ORDINARY_SKILL_MD,
  });

  const bundleDocumentRef = draftFixture.bundle.sourceReferences.find(
    (ref) => ref.kind === "DOCUMENT",
  );
  if (
    bundleDocumentRef !== undefined &&
    bundleDocumentRef.contentHash !== retainedSource.documents.ordinary.contentFingerprint
  ) {
    throw new Error("M06_DB_FIXTURE_ORDINARY_DOCUMENT_HASH_MISMATCH");
  }

  // Seed M01/M02 predecessor graph in the configured predecessor schema.
  await seedM02ProductionGraph(ownerPool, schema);
  const ownerClient = await ownerPool.connect();
  try {
    const schemaSql = quoteIdentifier(schema);
    await ownerClient.query(`SET search_path TO ${schemaSql}, public`);
    const snapshotId = M03_GENUINE_FIXTURE_IDS.sourceSnapshotId;
    const revision = M03_GENUINE_FIXTURE_IDS.sourceRevision;
    const rootSha = "a".repeat(64);
    const contentSha = "c".repeat(64);

    await ownerClient.query(
      `INSERT INTO source_snapshots
         (id, identity_key, provider, provider_repository_id, immutable_revision,
          acquisition_policy_version, acquired_at)
       VALUES ($1, 'm04-key', 'github', 'repo-1', $2, 'acquisition-v1', $3)`,
      [snapshotId, revision, M03_GENUINE_FIXTURE_TIMESTAMPS.acquiredAt],
    );

    for (const entry of retainedSource.entries) {
      if (entry.kind === "UTF8_DOCUMENT") {
        const doc = entry.document;
        await ownerClient.query(
          `INSERT INTO m01_source_entries
             (id, source_snapshot_id, original_path, normalized_path, entry_kind, byte_length,
              disposition, reason_codes, content_fingerprint)
           VALUES ($1, $2, $3, $4, 'file', $5, $6, $7::jsonb, $8)`,
          [
            doc.sourceEntryId,
            snapshotId,
            doc.originalPath,
            doc.normalizedPath,
            doc.byteLength,
            doc.disposition,
            JSON.stringify(doc.reasonCodes),
            doc.contentFingerprint,
          ],
        );
        await ownerClient.query(
          `INSERT INTO m01_source_documents
             (id, source_snapshot_id, source_entry_id, document_type, encoding, line_count,
              content_fingerprint)
           VALUES ($1, $2, $3, 'UTF8_TEXT', 'utf-8', $4, $5)`,
          [
            doc.sourceDocumentId,
            snapshotId,
            doc.sourceEntryId,
            doc.lineCount,
            doc.contentFingerprint,
          ],
        );
      } else {
        const meta = entry.entry;
        await ownerClient.query(
          `INSERT INTO m01_source_entries
             (id, source_snapshot_id, original_path, normalized_path, entry_kind, byte_length,
              disposition, reason_codes, content_fingerprint)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
          [
            meta.sourceEntryId,
            snapshotId,
            meta.originalPath,
            meta.normalizedPathOrNull,
            meta.entryKind,
            meta.byteLength,
            meta.disposition,
            JSON.stringify(meta.reasonCodes),
            meta.contentFingerprintOrNull,
          ],
        );
      }
    }

    await ownerClient.query("SET session_replication_role = replica");
    try {
      await ownerClient.query(
        `UPDATE acquisition_jobs
            SET status = 'COMPLETED',
                current_stage = 'INVENTORYING_SOURCE',
                source_snapshot_id = $1,
                cancellation_requested = false,
                record_version = 1
          WHERE id = 'job-1'`,
        [snapshotId],
      );
      await ownerClient.query(
        `INSERT INTO acquisition_results(job_id, source_snapshot_id, result, created_at)
         VALUES ('job-1', $1, $2::jsonb, $3)`,
        [
          snapshotId,
          JSON.stringify(M03_GENUINE_ACQUISITION_RESULT),
          M03_GENUINE_FIXTURE_TIMESTAMPS.acquisitionResultCreatedAt,
        ],
      );
      await ownerClient.query(
        `UPDATE repository_candidate_groups SET source_snapshot_id = $1 WHERE id = 'group-1'`,
        [snapshotId],
      );
      await ownerClient.query(
        `UPDATE repository_classification_runs SET source_snapshot_id = $1 WHERE id = 'run-1'`,
        [snapshotId],
      );
      await ownerClient.query(
        "DELETE FROM classification_evidence_references WHERE classification_run_id = 'run-1'",
      );
      await ownerClient.query(
        `UPDATE candidate_roots
            SET source_snapshot_id = $1,
                normalized_root_path = '.',
                candidate_root_fingerprint = $2,
                candidate_content_fingerprint = $3,
                state = 'ACTIVE',
                record_version = 1
          WHERE id = 'root-1'`,
        [snapshotId, rootSha, contentSha],
      );
      await ownerClient.query(
        `UPDATE candidate_root_ownership
            SET source_snapshot_id = $1,
                source_entry_id = $2,
                ownership = 'OWNED'
          WHERE id = 'ownership-1'`,
        [snapshotId, M03_GENUINE_FIXTURE_IDS.sourceEntryId],
      );
      await ownerClient.query(
        `UPDATE repository_candidate_root_order
            SET source_snapshot_id = $1,
                root_ordinal = 0
          WHERE id = 'root-order-1'`,
        [snapshotId],
      );
      await ownerClient.query(
        `UPDATE resource_candidates
            SET source_snapshot_id = $1,
                candidate_root_fingerprint = $2,
                candidate_content_fingerprint = $3,
                identity_outcome = 'NEW_RESOURCE',
                status = 'IDENTITY_RESOLVED',
                resource_identity_id = 'resource-existing',
                resource_version_identity_id = 'version-prior',
                record_version = 1
          WHERE id = 'candidate-1'`,
        [snapshotId, rootSha, contentSha],
      );
      await ownerClient.query(
        `UPDATE resource_version_identities
            SET first_observed_source_snapshot_id = $1,
                first_observed_source_revision = $2,
                first_observed_candidate_root_id = 'root-1'
          WHERE first_observed_candidate_root_id = 'root-1'`,
        [snapshotId, revision],
      );
      await ownerClient.query(
        `UPDATE m02_jobs
            SET source_snapshot_id = $1,
                operation_scope = 'FULL_PIPELINE',
                current_stage = 'RESOLVING_IDENTITY',
                review_state = 'RESOLVED',
                supersession_state = 'CONTROLLING',
                controlling_classification_decision_id = 'run-1',
                record_version = 1
          WHERE id = 'job-1'`,
        [snapshotId],
      );
      await ownerClient.query(
        `UPDATE identity_decisions
            SET outcome = 'NEW_RESOURCE',
                matched_tier = NULL,
                confidence = 1,
                identity_policy_version = 'identity-v1',
                decision_source = 'HUMAN_COMMAND',
                state = 'ACTIVE',
                record_version = 1
          WHERE id = 'decision-seed'`,
      );
      await ownerClient.query(
        `UPDATE m02_review_states
            SET group_id = 'group-1',
                resource_candidate_id = 'candidate-1',
                review_state = 'RESOLVED',
                source_snapshot_id = $1,
                controlling_job_id = 'job-1',
                superseded_by_review_id = NULL,
                record_version = 1
          WHERE id = 'review-1'`,
        [snapshotId],
      );
      await ownerClient.query(
        `INSERT INTO resource_source_links
           (id, source_repository_id, normalized_root_path, target_resource_version_id,
            relationship, evidence_ids, decision_id, reason, actor_id, created_at, state,
            record_version, origin_type, command_id, result_id, audit_event_id)
         VALUES ('source-link-1', 'source-main', '.', 'version-prior', 'PRIMARY', '[]',
           'decision-seed', 'M06 integration fixture', 'fixture-editor', $1, 'ACTIVE', 1,
           'HUMAN_COMMAND', 'command-seed', 'result-seed', 'audit-command-seed')`,
        [M03_GENUINE_FIXTURE_TIMESTAMPS.observedAt],
      );
      await ownerClient.query(
        `INSERT INTO resource_version_observations
           (id, resource_version_identity_id, source_snapshot_id, candidate_root_id,
            resource_source_link_id, source_repository_id, provider, provider_repository_id,
            normalized_root_path, immutable_revision, observed_at,
            origin_type, command_id, result_id, audit_event_id)
         VALUES ('observation-1', 'version-prior', $1, 'root-1', 'source-link-1',
           'source-main', 'github', 'repo-1', '.', $2, $3,
           'HUMAN_COMMAND', 'command-seed', 'result-seed', 'audit-command-seed')`,
        [snapshotId, revision, M03_GENUINE_FIXTURE_TIMESTAMPS.observedAt],
      );
      await ownerClient.query(
        `INSERT INTO m02_identity_handoff_markers
           (id, resource_candidate_id, resource_identity_id, resource_version_identity_id,
            controlling_m02_job_id, source_snapshot_id, identity_decision_id, origin_type,
            command_id, result_id, audit_event_id, logical_key, controlling_job_state, state,
            created_at, record_version)
         VALUES ('handoff-1', 'candidate-1', 'resource-existing', 'version-prior', 'job-1', $1,
           'decision-seed', 'HUMAN_COMMAND', 'command-seed', 'result-seed', 'audit-command-seed',
           'handoff-key', 'CONTROLLING', 'ACTIVE', $2, 1)`,
        [snapshotId, M03_GENUINE_FIXTURE_TIMESTAMPS.observedAt],
      );
    } finally {
      await ownerClient.query("SET session_replication_role = origin");
    }
  } finally {
    ownerClient.release();
  }

  // Persist M04 accepted binding via the actual M04 runtime login pool.
  const m04Pool = harness.poolForRole("ai_ark_m04_login");
  const m04Adapter = await PostgresEvidencePersistenceAdapterV1.open(m04Pool, {
    schema,
    loginRole: "ai_ark_m04_login",
    peerLoginRole: "ai_ark_m01_m02_login",
    now: () => new Date("2026-01-01T00:00:00.000Z"),
  });
  const m04Candidate = buildM04CandidateFromClosure(draftFixture, "m06-db-fixture-m04-seed");
  const m04Result = await m04Adapter.persistAccepted(m04Candidate);
  if (m04Result.kind !== "ACCEPTED") {
    throw new Error(`M06_DB_FIXTURE_M04_SEED_FAILED:${m04Result.kind}`);
  }

  // Persist M05 draft revision(s) via the actual M05 runtime login pool.
  const m05Pool = harness.poolForRole("ai_ark_m05_login");
  const m05Adapter = await PostgresDraftPersistenceAdapterV1.open(m05Pool, {
    loginRole: "ai_ark_m05_login",
    migrationOwnerRole,
    migrationOwnerOid,
    predecessorSchema: schema,
    predecessorLoginRoles: ["ai_ark_m04_login", "ai_ark_m01_m02_login"],
    trustedProviderConfigs: [M06_FIXTURE_AI_PROVIDER_CONFIG],
  });
  await m05Adapter.persistAccepted(draftFixture.candidate);
  if (aiDraftFixtureOrNull !== null) {
    await m05Adapter.persistAccepted(aiDraftFixtureOrNull.candidate);
  }
  const historicalDraftReadPort = m05Adapter.asHistoricalDraftClosureReadPort();
  const verifiedRead = await historicalDraftReadPort.readVerifiedClosure(
    draftFixture.closure.draftRevision.revisionId,
    draftFixture.closure.draftRevision.recordFingerprint,
    draftFixture.closure.inputFingerprint,
  );
  if (verifiedRead.kind !== "FOUND") {
    throw new Error(`M06_DB_FIXTURE_M05_READ_VERIFY_FAILED:${verifiedRead.kind}`);
  }

  // Create M06 runtime bundle under least-privilege M06 API and projection login pools.
  const m06ApiPool = harness.poolForM06Api();
  const m06ProjectionPool = harness.poolForM06Projection();
  const objectStorage: ObjectStorage =
    options.useCorruptObjectStorage === true
      ? retainedSource.storageWithCorruptObject
      : retainedSource.storage;

  const runtimeBundle = createM06PostgresRuntimeBundle(
    m06ApiPool,
    m06ProjectionPool,
    objectStorage,
    {
      cursorHmacSecret,
      apiAuthorityOptions: {
        apiLoginRole: harness.m06ApiLoginRole,
        predecessorSchema: schema,
        migrationOwnerOid,
      },
      projectionAuthorityOptions: {
        projectionLoginRole: harness.m06ProjectionLoginRole,
        predecessorSchema: schema,
        migrationOwnerOid,
      },
    },
  );

  const adminService = new M06AdminServiceV1({
    txPort: runtimeBundle.transactionPort,
    authStore: runtimeBundle.authStore,
    auditStore: runtimeBundle.auditStore,
    idempotencyStore: runtimeBundle.editorialStore,
  });

  // Bootstrap initial global ADMIN via the real fail-closed bootstrap flow.
  const now = new Date();
  const nowIso = now.toISOString();
  const upstreamExpiresAtIso = new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString();
  const bootstrapNonce = randomBytes(32).toString("hex");
  const bootstrapConfig = {
    issuer,
    subject: M06_DEFAULT_FIXTURE_SUBJECTS.admin,
    nonceSha256: sha256HexM06(bootstrapNonce),
  };
  const nonceGuard = new SingleUseBootstrapNonceGuardV1(bootstrapConfig.nonceSha256);
  const bootstrapPreAuth = createBootstrapConfirmPreAuthTransaction({
    issuer,
    verifiedSubject: M06_DEFAULT_FIXTURE_SUBJECTS.admin,
    verifiedAssurance: buildMfaAssurance(nowIso, true),
    returnTarget: "/",
    processSecret,
    now,
  });
  let lastBootstrapTxError: unknown;
  const diagnosticTxPort = {
    withSerializableTransaction: async <T>(
      work: Parameters<typeof runtimeBundle.transactionPort.withSerializableTransaction<T>>[0],
      txOptions?: Parameters<
        typeof runtimeBundle.transactionPort.withSerializableTransaction<T>
      >[1],
    ): Promise<T> => {
      try {
        return await runtimeBundle.transactionPort.withSerializableTransaction(work, txOptions);
      } catch (err) {
        lastBootstrapTxError = err;
        throw err;
      }
    },
  };
  const bootstrapResult = await executeBootstrap({
    txPort: diagnosticTxPort,
    authStore: runtimeBundle.authStore,
    auditStore: runtimeBundle.auditStore,
    bootstrapConfig,
    nonceGuard,
    preAuthTransaction: bootstrapPreAuth.transaction,
    presentedBootstrapNonce: bootstrapNonce,
    presentedBootstrapCsrfToken: bootstrapPreAuth.bootstrapCsrfToken,
    requestId: generateOpaqueId("req_"),
    upstreamExpiresAt: upstreamExpiresAtIso,
  });
  if (bootstrapResult.kind !== "COMPLETED") {
    const detail =
      lastBootstrapTxError instanceof Error
        ? ` (${lastBootstrapTxError.name}: ${lastBootstrapTxError.message})`
        : "";
    throw new Error(
      `M06_DB_FIXTURE_BOOTSTRAP_FAILED:${bootstrapResult.kind}:${bootstrapResult.code}${detail}`,
    );
  }

  const adminSeeded: SeededM06PrincipalV1 = {
    roleKey: "admin",
    role: "ADMIN",
    scopeKind: "GLOBAL",
    resourceIdentityIdOrNull: null,
    issuer,
    subject: M06_DEFAULT_FIXTURE_SUBJECTS.admin,
    principal: bootstrapResult.principal,
    session: bootstrapResult.session,
    rawSessionToken: bootstrapResult.rawSessionToken,
    rawCsrfToken: bootstrapResult.rawCsrfToken,
    actorContext: {
      actorPrincipalId: bootstrapResult.principal.principalId,
      actorSessionId: bootstrapResult.session.sessionId,
    },
  };

  const signInPrincipal: SeededM06PostgresFixtureV1["signInPrincipal"] = async (
    subject,
    signInOptions = {},
  ) => {
    const authTime = signInOptions.authTime ?? new Date();
    const authTimeIso = authTime.toISOString();
    const expIso = new Date(authTime.getTime() + 8 * 60 * 60 * 1000).toISOString();
    const result = await completeAuthenticatedSignIn({
      txPort: runtimeBundle.transactionPort,
      authStore: runtimeBundle.authStore,
      auditStore: runtimeBundle.auditStore,
      verifiedIdentity: {
        issuer: signInOptions.issuer ?? issuer,
        subject,
        authTime: authTimeIso,
        upstreamExpiresAt: expIso,
        assurance: buildMfaAssurance(authTimeIso, signInOptions.mfa ?? true),
      },
      requestId: generateOpaqueId("req_"),
    });
    if (result.kind !== "AUTHENTICATED") {
      throw new Error(`M06_DB_FIXTURE_SIGN_IN_FAILED:${subject}:${result.kind}:${result.code}`);
    }
    return {
      principal: result.principal,
      session: result.session,
      rawSessionToken: result.rawSessionToken,
      rawCsrfToken: result.rawCsrfToken,
      actorContext: {
        actorPrincipalId: result.principal.principalId,
        actorSessionId: result.session.sessionId,
      },
    };
  };

  const resourceIdentityId = draftFixture.bundle.m02.resourceIdentityId;
  const inviteExpiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

  const provisionPrincipal = async (spec: {
    readonly roleKey: Exclude<keyof typeof M06_DEFAULT_FIXTURE_SUBJECTS, "admin">;
    readonly role: M06Role;
    readonly scopeKind: M06RoleScopeKind;
    readonly resourceIdentityIdOrNull: string | null;
  }): Promise<SeededM06PrincipalV1> => {
    const subject = M06_DEFAULT_FIXTURE_SUBJECTS[spec.roleKey];
    const inviteAuthVersion = await readCurrentAuthSetVersion(m06ApiPool);
    const inviteRes = await adminService.executeCommand(adminSeeded.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "InvitePrincipal",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: `m06-fixture-invite-${spec.roleKey}`,
      targetIssuer: issuer,
      targetSubject: subject,
      expiresAt: inviteExpiresAt,
      reason: `Seed M06 test principal ${spec.roleKey}`,
      expectedAuthSetVersion: inviteAuthVersion,
    });
    if (inviteRes.kind !== "ACCEPTED") {
      throw new Error(
        `M06_DB_FIXTURE_INVITE_FAILED:${spec.roleKey}:${inviteRes.kind}:${"code" in inviteRes ? inviteRes.code : ""}`,
      );
    }

    // First sign-in creates principal, initializes PRINCIPAL audit head, and consumes invitation.
    const firstSignIn = await signInPrincipal(subject, { mfa: true });

    const assignAuthVersion = await readCurrentAuthSetVersion(m06ApiPool);
    const assignRes = await adminService.executeCommand(adminSeeded.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "AssignRole",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: `m06-fixture-assign-${spec.roleKey}`,
      targetPrincipalId: firstSignIn.principal.principalId,
      role: spec.role,
      scopeKind: spec.scopeKind,
      resourceIdentityIdOrNull: spec.resourceIdentityIdOrNull,
      reason: `Assign ${spec.role} role for M06 test principal ${spec.roleKey}`,
      expectedAuthSetVersion: assignAuthVersion,
      expectedTargetRoleAssignmentsVersion: firstSignIn.principal.roleAssignmentsVersion,
    });
    if (assignRes.kind !== "ACCEPTED") {
      throw new Error(
        `M06_DB_FIXTURE_ASSIGN_ROLE_FAILED:${spec.roleKey}:${assignRes.kind}:${"code" in assignRes ? assignRes.code : ""}`,
      );
    }

    // Role change revokes prior sessions; re-authenticate to return a live active session.
    const activeSignIn = await signInPrincipal(subject, { mfa: true });
    return {
      roleKey: spec.roleKey,
      role: spec.role,
      scopeKind: spec.scopeKind,
      resourceIdentityIdOrNull: spec.resourceIdentityIdOrNull,
      issuer,
      subject,
      ...activeSignIn,
    };
  };

  const admin2 = await provisionPrincipal({
    roleKey: "admin2",
    role: "ADMIN",
    scopeKind: "GLOBAL",
    resourceIdentityIdOrNull: null,
  });
  const editor = await provisionPrincipal({
    roleKey: "editor",
    role: "EDITOR",
    scopeKind: "RESOURCE",
    resourceIdentityIdOrNull: resourceIdentityId,
  });
  const technicalReviewer = await provisionPrincipal({
    roleKey: "technicalReviewer",
    role: "TECHNICAL_REVIEWER",
    scopeKind: "RESOURCE",
    resourceIdentityIdOrNull: resourceIdentityId,
  });
  const validationResearcher = await provisionPrincipal({
    roleKey: "validationResearcher",
    role: "VALIDATION_RESEARCHER",
    scopeKind: "RESOURCE",
    resourceIdentityIdOrNull: resourceIdentityId,
  });
  const viewer = await provisionPrincipal({
    roleKey: "viewer",
    role: "VIEWER",
    scopeKind: "RESOURCE",
    resourceIdentityIdOrNull: resourceIdentityId,
  });

  // Preserve expected predecessor state reference check so tests can compare directly.
  void M03_GENUINE_EXPECTED_PREDECESSOR_STATE;

  return {
    schema,
    sentinel,
    issuer,
    processSecret,
    cursorHmacSecret,
    migrationOwnerRole,
    migrationOwnerOid,
    migrationEnv,
    pools: {
      owner: ownerPool,
      m04: m04Pool,
      m05: m05Pool,
      m06Api: m06ApiPool,
      m06Projection: m06ProjectionPool,
    },
    runtimeBundle,
    adminService,
    historicalDraftReadPort,
    m05Adapter,
    m04Adapter,
    objectStorage,
    retainedSource,
    draftFixture,
    aiDraftFixtureOrNull,
    closure: verifiedRead.closure,
    ids: {
      resourceIdentityId,
      resourceVersionIdentityId: draftFixture.bundle.m02.resourceVersionIdentityId,
      sourceSnapshotId: draftFixture.bundle.m02.sourceSnapshotId,
      sourceRevision: draftFixture.bundle.m02.sourceRevision,
      extractionId: draftFixture.bundle.extractionId,
      bindingId: draftFixture.snapshot.acceptedResultRecord.bindingId,
      draftRevisionId: verifiedRead.closure.draftRevision.revisionId,
      draftRecordFingerprint: verifiedRead.closure.draftRevision.recordFingerprint,
      draftInputFingerprint: verifiedRead.closure.inputFingerprint,
    },
    principals: {
      admin: adminSeeded,
      admin2,
      editor,
      technicalReviewer,
      validationResearcher,
      viewer,
    },
    signInPrincipal,
    cleanup: async () => {
      if (createdLocalOwnerPool) {
        await ownerPool.end();
      }
    },
  };
}
