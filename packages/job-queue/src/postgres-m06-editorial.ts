import { createHash } from "node:crypto";

import {
  BlockerOverrideV1Schema,
  canonicalJsonM03,
  compareUnsignedUtf8,
  CurrentPublicationPointerV1Schema,
  EditorialReviewWithGuardsV1Schema,
  ExpectedPredecessorStateV1Schema,
  FieldReviewDecisionV1Schema,
  M05HistoricalDraftClosureV1Schema,
  M06_LIMITS,
  M06IdempotencyRecordV1Schema,
  M06IdempotencyTupleV1Schema,
  M06ResourceCommandGuardV1Schema,
  ReviewBlockerV1Schema,
  ReviewerNoteV1Schema,
  type BlockerOverrideV1,
  type CurrentPublicationPointerV1,
  type EditorialReviewWithGuardsV1,
  type FieldReviewDecisionV1,
  type M05HistoricalDraftClosureV1,
  type M06EditorialStorePortV1,
  type M06IdempotencyRecordV1,
  type M06IdempotencyTupleV1,
  type M06ResourceCommandGuardV1,
  type M06SerializableTxContextV1,
  type ReviewBlockerV1,
  type ReviewerNoteV1,
} from "@ai-ark/contracts";
import type { Pool, PoolClient } from "pg";

import {
  assertM06LockOrder,
  databaseErrorCode,
  emitM06LockHook,
  getActiveM06TxClient,
  M06_LOCK_STAGE,
  M06PersistenceError,
  M06RetryableUniqueLossError,
  normalizePgTimestampIso,
  parsePgSafeBigInt,
  withM06ApiReadClient,
  type M06ApiAuthorityOptionsV1,
} from "./postgres-m06-authority.js";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function sha256Hex(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalBytes(value: unknown): Buffer {
  return Buffer.from(canonicalJsonM03(value), "utf8");
}

function decodeCanonicalPayload<T>(
  payload: Buffer,
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  label: string,
): T {
  let decoded: string;
  let parsedJson: unknown;
  try {
    decoded = utf8Decoder.decode(payload);
    parsedJson = JSON.parse(decoded);
  } catch (error) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      `Stored ${label} canonical_payload is not valid UTF-8 JSON`,
      { cause: error },
    );
  }
  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success || canonicalJsonM03(parsed.data) !== decoded) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      `Stored ${label} canonical_payload failed schema or canonical-byte verification`,
    );
  }
  return parsed.data;
}

interface ResourceGuardRow {
  resource_identity_id: string;
  guard_version: string;
}

interface CurrentPublicationRow {
  resource_identity_id: string;
  approved_snapshot_id_or_null: string | null;
  latest_historical_snapshot_id_or_null: string | null;
  latest_historical_status_or_null: string | null;
  latest_transition_id_or_null: string | null;
  pointer_version: string;
}

function parseGuardRow(row: ResourceGuardRow): M06ResourceCommandGuardV1 {
  const parsed = M06ResourceCommandGuardV1Schema.safeParse({
    resourceIdentityId: row.resource_identity_id,
    guardVersion: parsePgSafeBigInt(row.guard_version),
  });
  if (!parsed.success) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored resource_command_guards row failed schema validation",
    );
  }
  return parsed.data;
}

function parsePointerRow(row: CurrentPublicationRow): CurrentPublicationPointerV1 {
  const parsed = CurrentPublicationPointerV1Schema.safeParse({
    resourceIdentityId: row.resource_identity_id,
    approvedSnapshotIdOrNull: row.approved_snapshot_id_or_null,
    latestHistoricalSnapshotIdOrNull: row.latest_historical_snapshot_id_or_null,
    latestHistoricalStatusOrNull: row.latest_historical_status_or_null,
    latestTransitionIdOrNull: row.latest_transition_id_or_null,
    pointerVersion: parsePgSafeBigInt(row.pointer_version),
  });
  if (!parsed.success) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored current_publications row failed schema validation",
    );
  }
  return parsed.data;
}

interface EditorialReviewRow {
  review_id: string;
  draft_revision_id: string;
  draft_record_fingerprint: string;
  review_source_fingerprint: string;
  resource_identity_id: string;
  resource_version_identity_id: string;
  source_snapshot_id: string;
  source_revision: string;
  field_registry_version: string;
  field_registry_fingerprint: string;
  expected_predecessor_state_payload: Buffer;
  state: string;
  record_version: string;
  decision_set_version: string;
  blocker_set_version: string;
  note_set_version: string;
  override_set_version: string;
  opened_by: string;
  opened_at: Date | string;
  ready_at_or_null: Date | string | null;
  closed_at_or_null: Date | string | null;
}

function parseEditorialReviewRow(row: EditorialReviewRow): EditorialReviewWithGuardsV1 {
  const expectedPredecessorState = decodeCanonicalPayload(
    row.expected_predecessor_state_payload,
    ExpectedPredecessorStateV1Schema,
    "editorial_reviews.expected_predecessor_state_payload",
  );
  const parsed = EditorialReviewWithGuardsV1Schema.safeParse({
    review: {
      reviewId: row.review_id,
      draftRevisionId: row.draft_revision_id,
      draftRecordFingerprint: row.draft_record_fingerprint,
      reviewSourceFingerprint: row.review_source_fingerprint,
      resourceIdentityId: row.resource_identity_id,
      resourceVersionIdentityId: row.resource_version_identity_id,
      sourceSnapshotId: row.source_snapshot_id,
      sourceRevision: row.source_revision,
      state: row.state,
      recordVersion: parsePgSafeBigInt(row.record_version),
      decisionSetVersion: parsePgSafeBigInt(row.decision_set_version),
      blockerSetVersion: parsePgSafeBigInt(row.blocker_set_version),
      openedBy: row.opened_by,
      openedAt: normalizePgTimestampIso(row.opened_at),
      readyAtOrNull:
        row.ready_at_or_null === null ? null : normalizePgTimestampIso(row.ready_at_or_null),
      closedAtOrNull:
        row.closed_at_or_null === null ? null : normalizePgTimestampIso(row.closed_at_or_null),
    },
    noteSetVersion: parsePgSafeBigInt(row.note_set_version),
    overrideSetVersion: parsePgSafeBigInt(row.override_set_version),
    fieldRegistryVersion: row.field_registry_version,
    fieldRegistryFingerprint: row.field_registry_fingerprint,
    expectedPredecessorState,
  });
  if (!parsed.success) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored editorial_reviews row failed schema validation",
    );
  }
  return parsed.data;
}

interface FieldDecisionRow {
  decision_id: string;
  review_id: string;
  field_key: string;
  ordinal: number;
  supersedes_decision_id_or_null: string | null;
  decision: string;
  reason_code: string;
  reviewer_id: string;
  base_review_version: string;
  base_field_version: number;
  decided_at: Date | string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseFieldDecisionRow(row: FieldDecisionRow): FieldReviewDecisionV1 {
  const record = decodeCanonicalPayload(
    row.canonical_payload,
    FieldReviewDecisionV1Schema,
    "field_decisions",
  );
  if (
    record.decisionId !== row.decision_id ||
    record.reviewId !== row.review_id ||
    record.fieldKey !== row.field_key ||
    record.ordinal !== row.ordinal ||
    record.supersedesDecisionIdOrNull !== row.supersedes_decision_id_or_null ||
    record.decision !== row.decision ||
    record.reasonCode !== row.reason_code ||
    record.reviewerId !== row.reviewer_id ||
    record.baseReviewVersion !== parsePgSafeBigInt(row.base_review_version) ||
    record.baseFieldVersion !== row.base_field_version ||
    record.decidedAt !== normalizePgTimestampIso(row.decided_at) ||
    record.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored field_decisions indexed columns diverged from canonical payload",
    );
  }
  return record;
}

interface ReviewerNoteRow {
  note_id: string;
  review_id: string;
  scope_field_key_or_null: string | null;
  scope_blocker_id_or_null: string | null;
  author_principal_id: string;
  base_review_version: string;
  created_at: Date | string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseReviewerNoteRow(row: ReviewerNoteRow): ReviewerNoteV1 {
  const record = decodeCanonicalPayload(
    row.canonical_payload,
    ReviewerNoteV1Schema,
    "reviewer_notes",
  );
  if (
    record.noteId !== row.note_id ||
    record.reviewId !== row.review_id ||
    record.scopeFieldKeyOrNull !== row.scope_field_key_or_null ||
    record.scopeBlockerIdOrNull !== row.scope_blocker_id_or_null ||
    record.authorPrincipalId !== row.author_principal_id ||
    record.baseReviewVersion !== parsePgSafeBigInt(row.base_review_version) ||
    record.createdAt !== normalizePgTimestampIso(row.created_at) ||
    record.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored reviewer_notes indexed columns diverged from canonical payload",
    );
  }
  return record;
}

interface ReviewBlockerRow {
  blocker_record_id: string;
  occurrence_id: string;
  review_id: string;
  blocker_code: string;
  subject_key: string;
  policy_version: string;
  occurrence_ordinal: number;
  transition_ordinal: number;
  prior_blocker_record_id_or_null: string | null;
  supersedes_occurrence_id_or_null: string | null;
  state: string;
  condition_fingerprint: string;
  created_at: Date | string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseReviewBlockerRow(row: ReviewBlockerRow): ReviewBlockerV1 {
  const record = decodeCanonicalPayload(
    row.canonical_payload,
    ReviewBlockerV1Schema,
    "review_blockers",
  );
  if (
    record.blockerRecordId !== row.blocker_record_id ||
    record.occurrenceId !== row.occurrence_id ||
    record.reviewId !== row.review_id ||
    record.blockerCode !== row.blocker_code ||
    record.subjectKey !== row.subject_key ||
    record.policyVersion !== row.policy_version ||
    record.occurrenceOrdinal !== row.occurrence_ordinal ||
    record.transitionOrdinal !== row.transition_ordinal ||
    record.priorBlockerRecordIdOrNull !== row.prior_blocker_record_id_or_null ||
    record.supersedesOccurrenceIdOrNull !== row.supersedes_occurrence_id_or_null ||
    record.state !== row.state ||
    record.conditionFingerprint !== row.condition_fingerprint ||
    record.createdAt !== normalizePgTimestampIso(row.created_at) ||
    record.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored review_blockers indexed columns diverged from canonical payload",
    );
  }
  return record;
}

interface BlockerOverrideRow {
  override_id: string;
  review_id: string;
  blocker_occurrence_id: string;
  open_blocker_record_id: string;
  open_blocker_record_fingerprint: string;
  blocker_code: string;
  reason_code: string;
  authorized_by_principal_id: string;
  delegation_id_or_null: string | null;
  base_review_version: string;
  base_blocker_set_version: string;
  created_at: Date | string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseBlockerOverrideRow(row: BlockerOverrideRow): BlockerOverrideV1 {
  const record = decodeCanonicalPayload(
    row.canonical_payload,
    BlockerOverrideV1Schema,
    "blocker_overrides",
  );
  if (
    record.overrideId !== row.override_id ||
    record.reviewId !== row.review_id ||
    record.blockerOccurrenceId !== row.blocker_occurrence_id ||
    record.openBlockerRecordId !== row.open_blocker_record_id ||
    record.openBlockerRecordFingerprint !== row.open_blocker_record_fingerprint ||
    record.blockerCode !== row.blocker_code ||
    record.reasonCode !== row.reason_code ||
    record.authorizedByPrincipalId !== row.authorized_by_principal_id ||
    record.delegationIdOrNull !== row.delegation_id_or_null ||
    record.baseReviewVersion !== parsePgSafeBigInt(row.base_review_version) ||
    record.baseBlockerSetVersion !== parsePgSafeBigInt(row.base_blocker_set_version) ||
    record.createdAt !== normalizePgTimestampIso(row.created_at) ||
    record.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored blocker_overrides indexed columns diverged from canonical payload",
    );
  }
  return record;
}

interface CommandRequestRow {
  principal_id: string;
  command_kind: string;
  object_scope_kind: string;
  object_scope_id: string;
  encoded_key: string;
  request_fingerprint: string;
  canonical_request: Buffer;
  canonical_result: Buffer;
  result_sha256: string;
  created_at: Date | string;
}

function parseCommandRequestRow(row: CommandRequestRow): M06IdempotencyRecordV1 {
  if (
    sha256Hex(row.canonical_request) !== row.request_fingerprint ||
    sha256Hex(row.canonical_result) !== row.result_sha256
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored command_requests hash does not match canonical bytes",
    );
  }
  const parsed = M06IdempotencyRecordV1Schema.safeParse({
    principalId: row.principal_id,
    commandKind: row.command_kind,
    objectScopeKind: row.object_scope_kind,
    objectScopeId: row.object_scope_id,
    encodedKey: row.encoded_key,
    requestFingerprint: row.request_fingerprint,
    canonicalRequestBytesHex: row.canonical_request.toString("hex"),
    canonicalResultBytesHex: row.canonical_result.toString("hex"),
    resultSha256: row.result_sha256,
    createdAt: normalizePgTimestampIso(row.created_at),
  });
  if (!parsed.success) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored command_requests row failed schema validation",
    );
  }
  return parsed.data;
}

async function readAndValidateReviewSourceOnClient(
  client: PoolClient,
  reviewSourceFingerprint: string,
): Promise<
  { readonly closure: M05HistoricalDraftClosureV1; readonly rawBytes: Buffer } | undefined
> {
  const sourceRes = await client.query<{
    review_source_fingerprint: string;
    draft_revision_id: string;
    draft_record_fingerprint: string;
    input_fingerprint: string;
    byte_length: string;
    chunk_count: number;
    canonical_manifest: Buffer;
    manifest_sha256: string;
  }>(
    `SELECT review_source_fingerprint, draft_revision_id, draft_record_fingerprint,
            input_fingerprint, byte_length::text, chunk_count, canonical_manifest, manifest_sha256
       FROM ai_ark_m06.review_sources
      WHERE review_source_fingerprint = $1`,
    [reviewSourceFingerprint],
  );
  const parent = sourceRes.rows[0];
  if (parent === undefined) return undefined;

  if (sha256Hex(parent.canonical_manifest) !== parent.manifest_sha256) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored review_sources manifest_sha256 mismatch",
    );
  }
  let manifestText: string;
  let manifestObj: Record<string, unknown>;
  try {
    manifestText = utf8Decoder.decode(parent.canonical_manifest);
    const parsedManifest: unknown = JSON.parse(manifestText);
    if (
      parsedManifest === null ||
      typeof parsedManifest !== "object" ||
      Array.isArray(parsedManifest)
    ) {
      throw new Error("manifest not object");
    }
    manifestObj = parsedManifest as Record<string, unknown>;
  } catch (error) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored review_sources canonical_manifest is invalid UTF-8 JSON",
      { cause: error },
    );
  }
  if (canonicalJsonM03(manifestObj) !== manifestText) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored review_sources canonical_manifest is not canonical JSON",
    );
  }
  const expectedByteLength = parsePgSafeBigInt(parent.byte_length);
  const chunkHashes = manifestObj.chunkHashes;
  if (
    manifestObj.schemaVersion !== "M06_REVIEW_SOURCE_MANIFEST_V1" ||
    manifestObj.reviewSourceFingerprint !== parent.review_source_fingerprint ||
    manifestObj.draftRevisionId !== parent.draft_revision_id ||
    manifestObj.draftRecordFingerprint !== parent.draft_record_fingerprint ||
    manifestObj.inputFingerprint !== parent.input_fingerprint ||
    manifestObj.byteLength !== expectedByteLength ||
    manifestObj.chunkCount !== parent.chunk_count ||
    !Array.isArray(chunkHashes) ||
    chunkHashes.length !== parent.chunk_count
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored review_sources manifest fields diverged from parent row",
    );
  }

  const chunkRes = await client.query<{
    ordinal: number;
    payload: Buffer;
    payload_sha256: string;
  }>(
    `SELECT ordinal, payload, payload_sha256
       FROM ai_ark_m06.review_source_chunks
      WHERE review_source_fingerprint = $1
      ORDER BY ordinal ASC`,
    [reviewSourceFingerprint],
  );
  if (chunkRes.rows.length !== parent.chunk_count) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored review_source_chunks count mismatch",
    );
  }

  const buffers: Buffer[] = [];
  for (let index = 0; index < chunkRes.rows.length; index += 1) {
    const chunk = chunkRes.rows[index];
    if (
      chunk?.ordinal !== index ||
      (index < parent.chunk_count - 1 &&
        chunk.payload.byteLength !== M06_LIMITS.reviewSourceChunkBytes) ||
      sha256Hex(chunk.payload) !== chunk.payload_sha256 ||
      chunkHashes[index] !== chunk.payload_sha256
    ) {
      throw new M06PersistenceError(
        "PERSISTENCE_INTEGRITY_FAILED",
        `Stored review_source_chunks integrity failure at ordinal ${String(index)}`,
      );
    }
    buffers.push(chunk.payload);
  }

  const fullPayload = Buffer.concat(buffers);
  if (
    fullPayload.byteLength !== expectedByteLength ||
    sha256Hex(fullPayload) !== reviewSourceFingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Reconstructed review_sources payload failed length or SHA-256 verification",
    );
  }

  const closure = decodeCanonicalPayload(
    fullPayload,
    M05HistoricalDraftClosureV1Schema,
    "review_sources",
  );
  if (
    closure.draftRevision.revisionId !== parent.draft_revision_id ||
    closure.draftRevision.recordFingerprint !== parent.draft_record_fingerprint ||
    closure.inputFingerprint !== parent.input_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored review_sources closure diverged from indexed draft lineage columns",
    );
  }
  return { closure, rawBytes: fullPayload };
}

export interface PostgresM06EditorialStoreOptionsV1 {
  readonly authorityOptions?: M06ApiAuthorityOptionsV1;
}

export class PostgresM06EditorialStoreV1 implements M06EditorialStorePortV1 {
  public constructor(
    private readonly apiPool: Pool,
    private readonly options: PostgresM06EditorialStoreOptionsV1 = {},
  ) {}

  private async runRead<T>(
    txOrNull: M06SerializableTxContextV1 | null,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    if (txOrNull !== null) {
      return work(getActiveM06TxClient(txOrNull));
    }
    return withM06ApiReadClient(this.apiPool, this.options.authorityOptions, work);
  }

  public async ensureResourceCommandGuardAndPointer(
    tx: M06SerializableTxContextV1,
    resourceIdentityId: string,
  ): Promise<{
    readonly guard: M06ResourceCommandGuardV1;
    readonly pointer: CurrentPublicationPointerV1;
    readonly created: boolean;
  }> {
    assertM06LockOrder(tx, M06_LOCK_STAGE.RESOURCE_GUARD_AND_POINTER, resourceIdentityId);
    await emitM06LockHook(tx, "BEFORE_RESOURCE_GUARD_LOCK", resourceIdentityId);
    const client = getActiveM06TxClient(tx);

    const existingGuardRes = await client.query<ResourceGuardRow>(
      `SELECT resource_identity_id, guard_version::text
         FROM ai_ark_m06.resource_command_guards
        WHERE resource_identity_id = $1
          FOR UPDATE`,
      [resourceIdentityId],
    );
    const existingGuardRow = existingGuardRes.rows[0];
    if (existingGuardRow !== undefined) {
      const pointerRes = await client.query<CurrentPublicationRow>(
        `SELECT resource_identity_id, approved_snapshot_id_or_null,
                latest_historical_snapshot_id_or_null, latest_historical_status_or_null,
                latest_transition_id_or_null, pointer_version::text
           FROM ai_ark_m06.current_publications
          WHERE resource_identity_id = $1
            FOR UPDATE`,
        [resourceIdentityId],
      );
      const pointerRow = pointerRes.rows[0];
      if (pointerRow === undefined) {
        throw new M06PersistenceError(
          "PERSISTENCE_INTEGRITY_FAILED",
          "resource_command_guards exists without matching current_publications row",
        );
      }
      await emitM06LockHook(tx, "AFTER_RESOURCE_GUARD_LOCK", resourceIdentityId);
      return {
        guard: parseGuardRow(existingGuardRow),
        pointer: parsePointerRow(pointerRow),
        created: false,
      };
    }

    try {
      await client.query(
        `INSERT INTO ai_ark_m06.resource_command_guards (resource_identity_id, guard_version)
         VALUES ($1, 1)`,
        [resourceIdentityId],
      );
      await client.query(
        `INSERT INTO ai_ark_m06.current_publications (
           resource_identity_id, approved_snapshot_id_or_null,
           latest_historical_snapshot_id_or_null, latest_historical_status_or_null,
           latest_transition_id_or_null, pointer_version
         ) VALUES ($1, NULL, NULL, NULL, NULL, 1)`,
        [resourceIdentityId],
      );
    } catch (error) {
      if (databaseErrorCode(error) === "23505") {
        // M06_SPEC §12: uniqueness loser rolls back completely and retries under the guard.
        throw new M06RetryableUniqueLossError("RESOURCE_GUARD_INIT_UNIQUE_LOSS");
      }
      throw error;
    }

    await emitM06LockHook(tx, "AFTER_RESOURCE_GUARD_LOCK", resourceIdentityId);
    return {
      guard: M06ResourceCommandGuardV1Schema.parse({ resourceIdentityId, guardVersion: 1 }),
      pointer: CurrentPublicationPointerV1Schema.parse({
        resourceIdentityId,
        approvedSnapshotIdOrNull: null,
        latestHistoricalSnapshotIdOrNull: null,
        latestHistoricalStatusOrNull: null,
        latestTransitionIdOrNull: null,
        pointerVersion: 1,
      }),
      created: true,
    };
  }

  public async lockResourceGuardAndPointer(
    tx: M06SerializableTxContextV1,
    resourceIdentityId: string,
  ): Promise<
    | {
        readonly guard: M06ResourceCommandGuardV1;
        readonly pointer: CurrentPublicationPointerV1;
      }
    | undefined
  > {
    assertM06LockOrder(tx, M06_LOCK_STAGE.RESOURCE_GUARD_AND_POINTER, resourceIdentityId);
    await emitM06LockHook(tx, "BEFORE_RESOURCE_GUARD_LOCK", resourceIdentityId);
    const client = getActiveM06TxClient(tx);

    const guardRes = await client.query<ResourceGuardRow>(
      `SELECT resource_identity_id, guard_version::text
         FROM ai_ark_m06.resource_command_guards
        WHERE resource_identity_id = $1
          FOR UPDATE`,
      [resourceIdentityId],
    );
    const guardRow = guardRes.rows[0];
    if (guardRow === undefined) {
      await emitM06LockHook(tx, "AFTER_RESOURCE_GUARD_LOCK", resourceIdentityId);
      return undefined;
    }

    const pointerRes = await client.query<CurrentPublicationRow>(
      `SELECT resource_identity_id, approved_snapshot_id_or_null,
              latest_historical_snapshot_id_or_null, latest_historical_status_or_null,
              latest_transition_id_or_null, pointer_version::text
         FROM ai_ark_m06.current_publications
        WHERE resource_identity_id = $1
          FOR UPDATE`,
      [resourceIdentityId],
    );
    const pointerRow = pointerRes.rows[0];
    if (pointerRow === undefined) {
      throw new M06PersistenceError(
        "PERSISTENCE_INTEGRITY_FAILED",
        "resource_command_guards exists without matching current_publications row",
      );
    }

    await emitM06LockHook(tx, "AFTER_RESOURCE_GUARD_LOCK", resourceIdentityId);
    return {
      guard: parseGuardRow(guardRow),
      pointer: parsePointerRow(pointerRow),
    };
  }

  public async incrementResourceCommandGuard(
    tx: M06SerializableTxContextV1,
    resourceIdentityId: string,
    expectedGuardVersion: number,
  ): Promise<M06ResourceCommandGuardV1> {
    const client = getActiveM06TxClient(tx);
    const res = await client.query<ResourceGuardRow>(
      `UPDATE ai_ark_m06.resource_command_guards
          SET guard_version = $1
        WHERE resource_identity_id = $2
          AND guard_version = $3
       RETURNING resource_identity_id, guard_version::text`,
      [expectedGuardVersion + 1, resourceIdentityId, expectedGuardVersion],
    );
    const row = res.rows[0];
    if (res.rowCount !== 1 || row === undefined) {
      throw new M06PersistenceError("CONFLICT", "RESOURCE_GUARD_VERSION_CONFLICT");
    }
    return parseGuardRow(row);
  }

  public async saveReviewSourceClosure(
    tx: M06SerializableTxContextV1,
    reviewSourceFingerprint: string,
    closure: M05HistoricalDraftClosureV1,
  ): Promise<void> {
    const validated = M05HistoricalDraftClosureV1Schema.parse(closure);
    const fullPayload = canonicalBytes(validated);
    const computedHash = sha256Hex(fullPayload);
    if (computedHash !== reviewSourceFingerprint) {
      throw new M06PersistenceError(
        "PERSISTENCE_INTEGRITY_FAILED",
        "reviewSourceFingerprint does not match canonical closure SHA-256",
      );
    }
    const client = getActiveM06TxClient(tx);

    // Check incumbent without locking (immutable table).
    const existing = await readAndValidateReviewSourceOnClient(client, reviewSourceFingerprint);
    if (existing !== undefined) {
      if (Buffer.compare(existing.rawBytes, fullPayload) !== 0) {
        throw new M06PersistenceError(
          "CONTENT_HASH_COLLISION",
          "Byte-distinct review_sources payload collided on reviewSourceFingerprint",
        );
      }
      return;
    }

    const chunkSize = M06_LIMITS.reviewSourceChunkBytes;
    const chunks: Buffer[] = [];
    const chunkHashes: string[] = [];
    for (let offset = 0; offset < fullPayload.byteLength; offset += chunkSize) {
      const slice = fullPayload.subarray(
        offset,
        Math.min(offset + chunkSize, fullPayload.byteLength),
      );
      chunks.push(slice);
      chunkHashes.push(sha256Hex(slice));
    }

    const manifest = {
      schemaVersion: "M06_REVIEW_SOURCE_MANIFEST_V1",
      reviewSourceFingerprint,
      draftRevisionId: validated.draftRevision.revisionId,
      draftRecordFingerprint: validated.draftRevision.recordFingerprint,
      inputFingerprint: validated.inputFingerprint,
      byteLength: fullPayload.byteLength,
      chunkCount: chunks.length,
      chunkHashes,
    };
    const manifestBytes = canonicalBytes(manifest);
    const manifestSha256 = sha256Hex(manifestBytes);

    try {
      await client.query(
        `INSERT INTO ai_ark_m06.review_sources (
           review_source_fingerprint, draft_revision_id, draft_record_fingerprint,
           input_fingerprint, byte_length, chunk_count, canonical_manifest, manifest_sha256
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          reviewSourceFingerprint,
          validated.draftRevision.revisionId,
          validated.draftRevision.recordFingerprint,
          validated.inputFingerprint,
          fullPayload.byteLength,
          chunks.length,
          manifestBytes,
          manifestSha256,
        ],
      );
      for (let ordinal = 0; ordinal < chunks.length; ordinal += 1) {
        const chunk = chunks[ordinal];
        const chunkHash = chunkHashes[ordinal];
        if (chunk === undefined || chunkHash === undefined) continue;
        await client.query(
          `INSERT INTO ai_ark_m06.review_source_chunks (
             review_source_fingerprint, ordinal, payload, payload_sha256
           ) VALUES ($1, $2, $3, $4)`,
          [reviewSourceFingerprint, ordinal, chunk, chunkHash],
        );
      }
    } catch (error) {
      if (databaseErrorCode(error) === "23505") {
        throw new M06RetryableUniqueLossError("REVIEW_SOURCE_UNIQUE_LOSS");
      }
      throw error;
    }
  }

  public async readReviewSourceClosure(
    txOrNull: M06SerializableTxContextV1 | null,
    reviewSourceFingerprint: string,
  ): Promise<M05HistoricalDraftClosureV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const result = await readAndValidateReviewSourceOnClient(client, reviewSourceFingerprint);
      return result?.closure;
    });
  }

  public async insertEditorialReview(
    tx: M06SerializableTxContextV1,
    reviewState: EditorialReviewWithGuardsV1,
  ): Promise<void> {
    const validated = EditorialReviewWithGuardsV1Schema.parse(reviewState);
    const r = validated.review;
    const client = getActiveM06TxClient(tx);
    try {
      await client.query(
        `INSERT INTO ai_ark_m06.editorial_reviews (
           review_id, draft_revision_id, draft_record_fingerprint, review_source_fingerprint,
           resource_identity_id, resource_version_identity_id, source_snapshot_id, source_revision,
           field_registry_version, field_registry_fingerprint, expected_predecessor_state_payload,
           state, record_version, decision_set_version, blocker_set_version,
           note_set_version, override_set_version, opened_by, opened_at,
           ready_at_or_null, closed_at_or_null
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
           $12, $13, $14, $15, $16, $17, $18, $19, $20, $21
         )`,
        [
          r.reviewId,
          r.draftRevisionId,
          r.draftRecordFingerprint,
          r.reviewSourceFingerprint,
          r.resourceIdentityId,
          r.resourceVersionIdentityId,
          r.sourceSnapshotId,
          r.sourceRevision,
          validated.fieldRegistryVersion,
          validated.fieldRegistryFingerprint,
          canonicalBytes(validated.expectedPredecessorState),
          r.state,
          r.recordVersion,
          r.decisionSetVersion,
          r.blockerSetVersion,
          validated.noteSetVersion,
          validated.overrideSetVersion,
          r.openedBy,
          r.openedAt,
          r.readyAtOrNull,
          r.closedAtOrNull,
        ],
      );
    } catch (error) {
      if (databaseErrorCode(error) === "23505") {
        throw new M06PersistenceError("CONFLICT", "EDITORIAL_REVIEW_UNIQUE_CONFLICT", {
          cause: error,
        });
      }
      throw error;
    }
  }

  public async lockEditorialReviewsInOrder(
    tx: M06SerializableTxContextV1,
    reviewIds: readonly string[],
  ): Promise<readonly EditorialReviewWithGuardsV1[]> {
    const sortedReviewIds = [...new Set(reviewIds)].sort(compareUnsignedUtf8);
    if (sortedReviewIds.length === 0) return [];
    const firstKey = sortedReviewIds[0];
    assertM06LockOrder(tx, M06_LOCK_STAGE.EDITORIAL_REVIEWS, firstKey);
    await emitM06LockHook(tx, "BEFORE_EDITORIAL_REVIEW_LOCK", sortedReviewIds.join(","));
    const client = getActiveM06TxClient(tx);

    const res = await client.query<EditorialReviewRow>(
      `SELECT review_id, draft_revision_id, draft_record_fingerprint, review_source_fingerprint,
              resource_identity_id, resource_version_identity_id, source_snapshot_id, source_revision,
              field_registry_version, field_registry_fingerprint, expected_predecessor_state_payload,
              state, record_version::text, decision_set_version::text, blocker_set_version::text,
              note_set_version::text, override_set_version::text, opened_by, opened_at,
              ready_at_or_null, closed_at_or_null
         FROM ai_ark_m06.editorial_reviews
        WHERE review_id = ANY($1::text[])
        ORDER BY review_id COLLATE "C"
          FOR UPDATE`,
      [sortedReviewIds],
    );
    await emitM06LockHook(tx, "AFTER_EDITORIAL_REVIEW_LOCK", sortedReviewIds.join(","));
    return res.rows.map(parseEditorialReviewRow);
  }

  public async findEditorialReviewById(
    txOrNull: M06SerializableTxContextV1 | null,
    reviewId: string,
  ): Promise<EditorialReviewWithGuardsV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<EditorialReviewRow>(
        `SELECT review_id, draft_revision_id, draft_record_fingerprint, review_source_fingerprint,
                resource_identity_id, resource_version_identity_id, source_snapshot_id, source_revision,
                field_registry_version, field_registry_fingerprint, expected_predecessor_state_payload,
                state, record_version::text, decision_set_version::text, blocker_set_version::text,
                note_set_version::text, override_set_version::text, opened_by, opened_at,
                ready_at_or_null, closed_at_or_null
           FROM ai_ark_m06.editorial_reviews
          WHERE review_id = $1`,
        [reviewId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parseEditorialReviewRow(row);
    });
  }

  public async findNonTerminalReviewByDraftRevisionId(
    txOrNull: M06SerializableTxContextV1 | null,
    draftRevisionId: string,
  ): Promise<EditorialReviewWithGuardsV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<EditorialReviewRow>(
        `SELECT review_id, draft_revision_id, draft_record_fingerprint, review_source_fingerprint,
                resource_identity_id, resource_version_identity_id, source_snapshot_id, source_revision,
                field_registry_version, field_registry_fingerprint, expected_predecessor_state_payload,
                state, record_version::text, decision_set_version::text, blocker_set_version::text,
                note_set_version::text, override_set_version::text, opened_by, opened_at,
                ready_at_or_null, closed_at_or_null
           FROM ai_ark_m06.editorial_reviews
          WHERE draft_revision_id = $1
            AND state IN ('OPEN', 'READY_FOR_APPROVAL')`,
        [draftRevisionId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parseEditorialReviewRow(row);
    });
  }

  public async listNonTerminalReviewsByResourceVersion(
    tx: M06SerializableTxContextV1,
    resourceVersionIdentityId: string,
  ): Promise<readonly EditorialReviewWithGuardsV1[]> {
    const client = getActiveM06TxClient(tx);
    const res = await client.query<EditorialReviewRow>(
      `SELECT review_id, draft_revision_id, draft_record_fingerprint, review_source_fingerprint,
              resource_identity_id, resource_version_identity_id, source_snapshot_id, source_revision,
              field_registry_version, field_registry_fingerprint, expected_predecessor_state_payload,
              state, record_version::text, decision_set_version::text, blocker_set_version::text,
              note_set_version::text, override_set_version::text, opened_by, opened_at,
              ready_at_or_null, closed_at_or_null
         FROM ai_ark_m06.editorial_reviews
        WHERE resource_version_identity_id = $1
          AND state IN ('OPEN', 'READY_FOR_APPROVAL')
        ORDER BY review_id COLLATE "C"`,
      [resourceVersionIdentityId],
    );
    return res.rows.map(parseEditorialReviewRow);
  }

  public async updateEditorialReview(
    tx: M06SerializableTxContextV1,
    expectedRecordVersion: number,
    next: EditorialReviewWithGuardsV1,
  ): Promise<void> {
    const validated = EditorialReviewWithGuardsV1Schema.parse(next);
    const r = validated.review;
    if (r.recordVersion !== expectedRecordVersion + 1) {
      throw new M06PersistenceError("CONFLICT", "EDITORIAL_REVIEW_VERSION_MISMATCH");
    }
    const client = getActiveM06TxClient(tx);
    try {
      const res = await client.query(
        `UPDATE ai_ark_m06.editorial_reviews
            SET state = $1,
                record_version = $2,
                decision_set_version = $3,
                blocker_set_version = $4,
                note_set_version = $5,
                override_set_version = $6,
                ready_at_or_null = $7,
                closed_at_or_null = $8
          WHERE review_id = $9
            AND record_version = $10`,
        [
          r.state,
          r.recordVersion,
          r.decisionSetVersion,
          r.blockerSetVersion,
          validated.noteSetVersion,
          validated.overrideSetVersion,
          r.readyAtOrNull,
          r.closedAtOrNull,
          r.reviewId,
          expectedRecordVersion,
        ],
      );
      if (res.rowCount !== 1) {
        throw new M06PersistenceError("CONFLICT", "EDITORIAL_REVIEW_VERSION_CONFLICT");
      }
    } catch (error) {
      if (databaseErrorCode(error) === "23505") {
        throw new M06PersistenceError("CONFLICT", "EDITORIAL_REVIEW_UNIQUE_CONFLICT", {
          cause: error,
        });
      }
      throw error;
    }
  }

  public async insertFieldDecision(
    tx: M06SerializableTxContextV1,
    decision: FieldReviewDecisionV1,
  ): Promise<void> {
    const validated = FieldReviewDecisionV1Schema.parse(decision);
    const client = getActiveM06TxClient(tx);
    try {
      await client.query(
        `INSERT INTO ai_ark_m06.field_decisions (
           decision_id, review_id, field_key, ordinal, supersedes_decision_id_or_null,
           decision, reason_code, reviewer_id, base_review_version, base_field_version,
           decided_at, canonical_payload, record_fingerprint
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          validated.decisionId,
          validated.reviewId,
          validated.fieldKey,
          validated.ordinal,
          validated.supersedesDecisionIdOrNull,
          validated.decision,
          validated.reasonCode,
          validated.reviewerId,
          validated.baseReviewVersion,
          validated.baseFieldVersion,
          validated.decidedAt,
          canonicalBytes(validated),
          validated.recordFingerprint,
        ],
      );
    } catch (error) {
      if (databaseErrorCode(error) === "23505") {
        throw new M06PersistenceError("CONFLICT", "FIELD_DECISION_CONFLICT", { cause: error });
      }
      throw error;
    }
  }

  public async listFieldDecisions(
    txOrNull: M06SerializableTxContextV1 | null,
    reviewId: string,
  ): Promise<readonly FieldReviewDecisionV1[]> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<FieldDecisionRow>(
        `SELECT decision_id, review_id, field_key, ordinal, supersedes_decision_id_or_null,
                decision, reason_code, reviewer_id, base_review_version::text, base_field_version,
                decided_at, canonical_payload, record_fingerprint
           FROM ai_ark_m06.field_decisions
          WHERE review_id = $1
          ORDER BY field_key COLLATE "C", ordinal ASC`,
        [reviewId],
      );
      return res.rows.map(parseFieldDecisionRow);
    });
  }

  public async insertReviewerNote(
    tx: M06SerializableTxContextV1,
    note: ReviewerNoteV1,
  ): Promise<void> {
    const validated = ReviewerNoteV1Schema.parse(note);
    const client = getActiveM06TxClient(tx);
    await client.query(
      `INSERT INTO ai_ark_m06.reviewer_notes (
         note_id, review_id, scope_field_key_or_null, scope_blocker_id_or_null,
         author_principal_id, base_review_version, created_at,
         canonical_payload, record_fingerprint
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        validated.noteId,
        validated.reviewId,
        validated.scopeFieldKeyOrNull,
        validated.scopeBlockerIdOrNull,
        validated.authorPrincipalId,
        validated.baseReviewVersion,
        validated.createdAt,
        canonicalBytes(validated),
        validated.recordFingerprint,
      ],
    );
  }

  public async listReviewerNotes(
    txOrNull: M06SerializableTxContextV1 | null,
    reviewId: string,
  ): Promise<readonly ReviewerNoteV1[]> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<ReviewerNoteRow>(
        `SELECT note_id, review_id, scope_field_key_or_null, scope_blocker_id_or_null,
                author_principal_id, base_review_version::text, created_at,
                canonical_payload, record_fingerprint
           FROM ai_ark_m06.reviewer_notes
          WHERE review_id = $1
          ORDER BY created_at ASC, note_id COLLATE "C"`,
        [reviewId],
      );
      return res.rows.map(parseReviewerNoteRow);
    });
  }

  public async insertReviewBlocker(
    tx: M06SerializableTxContextV1,
    blocker: ReviewBlockerV1,
  ): Promise<void> {
    const validated = ReviewBlockerV1Schema.parse(blocker);
    const client = getActiveM06TxClient(tx);
    await client.query(
      `INSERT INTO ai_ark_m06.review_blockers (
         blocker_record_id, occurrence_id, review_id, blocker_code, subject_key,
         policy_version, occurrence_ordinal, transition_ordinal,
         prior_blocker_record_id_or_null, supersedes_occurrence_id_or_null,
         state, condition_fingerprint, created_at, canonical_payload, record_fingerprint
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        validated.blockerRecordId,
        validated.occurrenceId,
        validated.reviewId,
        validated.blockerCode,
        validated.subjectKey,
        validated.policyVersion,
        validated.occurrenceOrdinal,
        validated.transitionOrdinal,
        validated.priorBlockerRecordIdOrNull,
        validated.supersedesOccurrenceIdOrNull,
        validated.state,
        validated.conditionFingerprint,
        validated.createdAt,
        canonicalBytes(validated),
        validated.recordFingerprint,
      ],
    );
  }

  public async listReviewBlockers(
    txOrNull: M06SerializableTxContextV1 | null,
    reviewId: string,
  ): Promise<readonly ReviewBlockerV1[]> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<ReviewBlockerRow>(
        `SELECT blocker_record_id, occurrence_id, review_id, blocker_code, subject_key,
                policy_version, occurrence_ordinal, transition_ordinal,
                prior_blocker_record_id_or_null, supersedes_occurrence_id_or_null,
                state, condition_fingerprint, created_at, canonical_payload, record_fingerprint
           FROM ai_ark_m06.review_blockers
          WHERE review_id = $1
          ORDER BY blocker_code COLLATE "C", subject_key COLLATE "C",
                   occurrence_ordinal ASC, transition_ordinal ASC`,
        [reviewId],
      );
      return res.rows.map(parseReviewBlockerRow);
    });
  }

  public async insertBlockerOverride(
    tx: M06SerializableTxContextV1,
    override: BlockerOverrideV1,
  ): Promise<void> {
    const validated = BlockerOverrideV1Schema.parse(override);
    const client = getActiveM06TxClient(tx);
    try {
      await client.query(
        `INSERT INTO ai_ark_m06.blocker_overrides (
           override_id, review_id, blocker_occurrence_id, open_blocker_record_id,
           open_blocker_record_fingerprint, blocker_code, reason_code,
           authorized_by_principal_id, delegation_id_or_null,
           base_review_version, base_blocker_set_version, created_at,
           canonical_payload, record_fingerprint
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          validated.overrideId,
          validated.reviewId,
          validated.blockerOccurrenceId,
          validated.openBlockerRecordId,
          validated.openBlockerRecordFingerprint,
          validated.blockerCode,
          validated.reasonCode,
          validated.authorizedByPrincipalId,
          validated.delegationIdOrNull,
          validated.baseReviewVersion,
          validated.baseBlockerSetVersion,
          validated.createdAt,
          canonicalBytes(validated),
          validated.recordFingerprint,
        ],
      );
    } catch (error) {
      if (databaseErrorCode(error) === "23505") {
        throw new M06PersistenceError("CONFLICT", "BLOCKER_OVERRIDE_CONFLICT", { cause: error });
      }
      throw error;
    }
  }

  public async listBlockerOverrides(
    txOrNull: M06SerializableTxContextV1 | null,
    reviewId: string,
  ): Promise<readonly BlockerOverrideV1[]> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<BlockerOverrideRow>(
        `SELECT override_id, review_id, blocker_occurrence_id, open_blocker_record_id,
                open_blocker_record_fingerprint, blocker_code, reason_code,
                authorized_by_principal_id, delegation_id_or_null,
                base_review_version::text, base_blocker_set_version::text, created_at,
                canonical_payload, record_fingerprint
           FROM ai_ark_m06.blocker_overrides
          WHERE review_id = $1
          ORDER BY created_at ASC, override_id COLLATE "C"`,
        [reviewId],
      );
      return res.rows.map(parseBlockerOverrideRow);
    });
  }

  public async insertCommandIdempotencyRecord(
    tx: M06SerializableTxContextV1,
    record: M06IdempotencyRecordV1,
  ): Promise<"INSERTED" | "CONFLICT"> {
    const validated = M06IdempotencyRecordV1Schema.parse(record);
    const requestBytes = Buffer.from(validated.canonicalRequestBytesHex, "hex");
    const resultBytes = Buffer.from(validated.canonicalResultBytesHex, "hex");
    if (
      sha256Hex(requestBytes) !== validated.requestFingerprint ||
      sha256Hex(resultBytes) !== validated.resultSha256
    ) {
      throw new M06PersistenceError(
        "PERSISTENCE_INTEGRITY_FAILED",
        "command_requests record fingerprint does not match canonical bytes",
      );
    }
    const client = getActiveM06TxClient(tx);
    const res = await client.query<{ principal_id: string }>(
      `INSERT INTO ai_ark_m06.command_requests (
         principal_id, command_kind, object_scope_kind, object_scope_id, encoded_key,
         request_fingerprint, canonical_request, canonical_result, result_sha256, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (principal_id, command_kind, object_scope_kind, object_scope_id, encoded_key)
       DO NOTHING
       RETURNING principal_id`,
      [
        validated.principalId,
        validated.commandKind,
        validated.objectScopeKind,
        validated.objectScopeId,
        validated.encodedKey,
        validated.requestFingerprint,
        requestBytes,
        resultBytes,
        validated.resultSha256,
        validated.createdAt,
      ],
    );
    return res.rowCount === 1 ? "INSERTED" : "CONFLICT";
  }

  public async findCommandIdempotencyRecord(
    txOrNull: M06SerializableTxContextV1 | null,
    key: M06IdempotencyTupleV1,
  ): Promise<M06IdempotencyRecordV1 | undefined> {
    const validatedKey = M06IdempotencyTupleV1Schema.parse(key);
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<CommandRequestRow>(
        `SELECT principal_id, command_kind, object_scope_kind, object_scope_id, encoded_key,
                request_fingerprint, canonical_request, canonical_result, result_sha256, created_at
           FROM ai_ark_m06.command_requests
          WHERE principal_id = $1
            AND command_kind = $2
            AND object_scope_kind = $3
            AND object_scope_id = $4
            AND encoded_key = $5`,
        [
          validatedKey.principalId,
          validatedKey.commandKind,
          validatedKey.objectScopeKind,
          validatedKey.objectScopeId,
          validatedKey.encodedKey,
        ],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parseCommandRequestRow(row);
    });
  }
}
