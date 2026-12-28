import {
  canonicalJsonM03,
  CurrentPublicationPointerV1Schema,
  M06_LIMITS,
  OutboxDeliveryStateV1Schema,
  PrivatePublicationProvenanceV1Schema,
  PublicationOutboxEventV1Schema,
  PublicationSnapshotV1Schema,
  PublicationStatusTransitionV1Schema,
  type CurrentPublicationPointerV1,
  type M06OutboxProjectionStorePortV1,
  type M06PublicationStorePortV1,
  type M06SerializableTxContextV1,
  type OutboxDeliveryStateV1,
  type PrivatePublicationProvenanceV1,
  type PublicationOutboxEventV1,
  type PublicationSnapshotV1,
  type PublicationStatusTransitionV1,
} from "@ai-ark/contracts";
import type { Pool, PoolClient } from "pg";

import {
  assertM06ProjectionPoolAuthority,
  databaseErrorCode,
  getActiveM06TxClient,
  M06PersistenceError,
  normalizePgTimestampIso,
  parsePgSafeBigInt,
  safeRollback,
  withM06ApiReadClient,
  type M06ApiAuthorityOptionsV1,
  type M06ProjectionAuthorityOptionsV1,
} from "./postgres-m06-authority.js";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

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

interface PublicationSnapshotRow {
  publication_snapshot_id: string;
  resource_identity_id: string;
  resource_version_identity_id: string;
  source_snapshot_id: string;
  source_revision: string;
  draft_revision_id: string;
  editorial_review_id: string;
  predecessor_publication_snapshot_id_or_null: string | null;
  replacement_kind: string;
  content_fingerprint: string;
  provenance_fingerprint: string;
  private_provenance_fingerprint: string;
  publication_policy_version: string;
  field_registry_fingerprint: string;
  approved_by_principal_id: string;
  approved_at: Date | string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseSnapshotRow(row: PublicationSnapshotRow): PublicationSnapshotV1 {
  const record = decodeCanonicalPayload(
    row.canonical_payload,
    PublicationSnapshotV1Schema,
    "publication_snapshots",
  );
  if (
    record.publicationSnapshotId !== row.publication_snapshot_id ||
    record.resourceIdentityId !== row.resource_identity_id ||
    record.resourceVersionIdentityId !== row.resource_version_identity_id ||
    record.sourceSnapshotId !== row.source_snapshot_id ||
    record.sourceRevision !== row.source_revision ||
    record.draftRevisionId !== row.draft_revision_id ||
    record.editorialReviewId !== row.editorial_review_id ||
    record.predecessorPublicationSnapshotIdOrNull !==
      row.predecessor_publication_snapshot_id_or_null ||
    record.replacementKind !== row.replacement_kind ||
    record.contentFingerprint !== row.content_fingerprint ||
    record.provenanceFingerprint !== row.provenance_fingerprint ||
    record.privateProvenanceFingerprint !== row.private_provenance_fingerprint ||
    record.publicationPolicyVersion !== row.publication_policy_version ||
    record.fieldRegistryFingerprint !== row.field_registry_fingerprint ||
    record.approvedByPrincipalId !== row.approved_by_principal_id ||
    record.approvedAt !== normalizePgTimestampIso(row.approved_at) ||
    record.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored publication_snapshots indexed columns diverged from canonical payload",
    );
  }
  return record;
}

interface PrivateProvenanceRow {
  publication_snapshot_id: string;
  review_source_fingerprint: string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseProvenanceRow(row: PrivateProvenanceRow): PrivatePublicationProvenanceV1 {
  const record = decodeCanonicalPayload(
    row.canonical_payload,
    PrivatePublicationProvenanceV1Schema,
    "publication_provenance",
  );
  if (
    record.publicationSnapshotId !== row.publication_snapshot_id ||
    record.reviewSourceFingerprint !== row.review_source_fingerprint ||
    record.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored publication_provenance indexed columns diverged from canonical payload",
    );
  }
  return record;
}

interface StatusTransitionRow {
  transition_id: string;
  publication_snapshot_id: string;
  prior_transition_id_or_null: string | null;
  from_status_or_null: string | null;
  to_status: string;
  reason_code: string;
  actor_principal_id: string;
  occurred_at: Date | string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseStatusTransitionRow(row: StatusTransitionRow): PublicationStatusTransitionV1 {
  const record = decodeCanonicalPayload(
    row.canonical_payload,
    PublicationStatusTransitionV1Schema,
    "publication_status_transitions",
  );
  if (
    record.transitionId !== row.transition_id ||
    record.publicationSnapshotId !== row.publication_snapshot_id ||
    record.priorTransitionIdOrNull !== row.prior_transition_id_or_null ||
    record.fromStatusOrNull !== row.from_status_or_null ||
    record.toStatus !== row.to_status ||
    record.reasonCode !== row.reason_code ||
    record.actorPrincipalId !== row.actor_principal_id ||
    record.occurredAt !== normalizePgTimestampIso(row.occurred_at) ||
    record.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored publication_status_transitions indexed columns diverged from canonical payload",
    );
  }
  return record;
}

interface CurrentPublicationRow {
  resource_identity_id: string;
  approved_snapshot_id_or_null: string | null;
  latest_historical_snapshot_id_or_null: string | null;
  latest_historical_status_or_null: string | null;
  latest_transition_id_or_null: string | null;
  pointer_version: string;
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

interface OutboxEventRow {
  event_id: string;
  event_type: string;
  resource_identity_id: string;
  aggregate_version: string;
  payload_fingerprint: string;
  created_at: Date | string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseOutboxEventRow(row: OutboxEventRow): PublicationOutboxEventV1 {
  const record = decodeCanonicalPayload(
    row.canonical_payload,
    PublicationOutboxEventV1Schema,
    "outbox_events",
  );
  if (
    record.eventId !== row.event_id ||
    record.eventType !== row.event_type ||
    record.resourceIdentityId !== row.resource_identity_id ||
    record.aggregateVersion !== parsePgSafeBigInt(row.aggregate_version) ||
    record.payloadFingerprint !== row.payload_fingerprint ||
    record.createdAt !== normalizePgTimestampIso(row.created_at) ||
    record.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored outbox_events indexed columns diverged from canonical payload",
    );
  }
  return record;
}

interface OutboxDeliveryRow {
  event_id: string;
  status: string;
  attempt_count: number;
  lease_owner_or_null: string | null;
  lease_expires_at_or_null: Date | string | null;
  delivered_at_or_null: Date | string | null;
  last_error_code_or_null: string | null;
  delivery_version: string;
}

function parseOutboxDeliveryRow(row: OutboxDeliveryRow): OutboxDeliveryStateV1 {
  const parsed = OutboxDeliveryStateV1Schema.safeParse({
    eventId: row.event_id,
    status: row.status,
    attemptCount: row.attempt_count,
    leaseOwnerOrNull: row.lease_owner_or_null,
    leaseExpiresAtOrNull:
      row.lease_expires_at_or_null === null
        ? null
        : normalizePgTimestampIso(row.lease_expires_at_or_null),
    deliveredAtOrNull:
      row.delivered_at_or_null === null ? null : normalizePgTimestampIso(row.delivered_at_or_null),
    lastErrorCodeOrNull: row.last_error_code_or_null,
    deliveryVersion: parsePgSafeBigInt(row.delivery_version),
  });
  if (!parsed.success) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored outbox_delivery row failed schema validation",
    );
  }
  return parsed.data;
}

export interface PostgresM06PublicationStoreOptionsV1 {
  readonly authorityOptions?: M06ApiAuthorityOptionsV1;
}

export class PostgresM06PublicationStoreV1 implements M06PublicationStorePortV1 {
  public constructor(
    private readonly apiPool: Pool,
    private readonly options: PostgresM06PublicationStoreOptionsV1 = {},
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

  public async insertPublicationSnapshot(
    tx: M06SerializableTxContextV1,
    snapshot: PublicationSnapshotV1,
  ): Promise<void> {
    const validated = PublicationSnapshotV1Schema.parse(snapshot);
    const client = getActiveM06TxClient(tx);
    try {
      await client.query(
        `INSERT INTO ai_ark_m06.publication_snapshots (
           publication_snapshot_id, resource_identity_id, resource_version_identity_id,
           source_snapshot_id, source_revision, draft_revision_id, editorial_review_id,
           predecessor_publication_snapshot_id_or_null, replacement_kind,
           content_fingerprint, provenance_fingerprint, private_provenance_fingerprint,
           publication_policy_version, field_registry_fingerprint,
           approved_by_principal_id, approved_at, canonical_payload, record_fingerprint
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9,
           $10, $11, $12, $13, $14, $15, $16, $17, $18
         )`,
        [
          validated.publicationSnapshotId,
          validated.resourceIdentityId,
          validated.resourceVersionIdentityId,
          validated.sourceSnapshotId,
          validated.sourceRevision,
          validated.draftRevisionId,
          validated.editorialReviewId,
          validated.predecessorPublicationSnapshotIdOrNull,
          validated.replacementKind,
          validated.contentFingerprint,
          validated.provenanceFingerprint,
          validated.privateProvenanceFingerprint,
          validated.publicationPolicyVersion,
          validated.fieldRegistryFingerprint,
          validated.approvedByPrincipalId,
          validated.approvedAt,
          canonicalBytes(validated),
          validated.recordFingerprint,
        ],
      );
    } catch (error) {
      if (databaseErrorCode(error) === "23505") {
        throw new M06PersistenceError("CONTENT_HASH_COLLISION", "PUBLICATION_SNAPSHOT_CONFLICT", {
          cause: error,
        });
      }
      throw error;
    }
  }

  public async insertPrivatePublicationProvenance(
    tx: M06SerializableTxContextV1,
    provenance: PrivatePublicationProvenanceV1,
  ): Promise<void> {
    const validated = PrivatePublicationProvenanceV1Schema.parse(provenance);
    const client = getActiveM06TxClient(tx);
    await client.query(
      `INSERT INTO ai_ark_m06.publication_provenance (
         publication_snapshot_id, review_source_fingerprint, canonical_payload, record_fingerprint
       ) VALUES ($1, $2, $3, $4)`,
      [
        validated.publicationSnapshotId,
        validated.reviewSourceFingerprint,
        canonicalBytes(validated),
        validated.recordFingerprint,
      ],
    );
  }

  public async insertPublicationStatusTransition(
    tx: M06SerializableTxContextV1,
    transition: PublicationStatusTransitionV1,
  ): Promise<void> {
    const validated = PublicationStatusTransitionV1Schema.parse(transition);
    const client = getActiveM06TxClient(tx);
    try {
      await client.query(
        `INSERT INTO ai_ark_m06.publication_status_transitions (
           transition_id, publication_snapshot_id, prior_transition_id_or_null,
           from_status_or_null, to_status, reason_code, actor_principal_id,
           occurred_at, canonical_payload, record_fingerprint
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          validated.transitionId,
          validated.publicationSnapshotId,
          validated.priorTransitionIdOrNull,
          validated.fromStatusOrNull,
          validated.toStatus,
          validated.reasonCode,
          validated.actorPrincipalId,
          validated.occurredAt,
          canonicalBytes(validated),
          validated.recordFingerprint,
        ],
      );
    } catch (error) {
      if (databaseErrorCode(error) === "23505") {
        throw new M06PersistenceError("CONFLICT", "PUBLICATION_STATUS_TRANSITION_CONFLICT", {
          cause: error,
        });
      }
      throw error;
    }
  }

  public async updateCurrentPublicationPointer(
    tx: M06SerializableTxContextV1,
    expectedPointerVersion: number,
    next: CurrentPublicationPointerV1,
  ): Promise<void> {
    const validated = CurrentPublicationPointerV1Schema.parse(next);
    if (validated.pointerVersion !== expectedPointerVersion + 1) {
      throw new M06PersistenceError("CONFLICT", "CURRENT_PUBLICATION_POINTER_VERSION_MISMATCH");
    }
    const client = getActiveM06TxClient(tx);
    const res = await client.query(
      `UPDATE ai_ark_m06.current_publications
          SET approved_snapshot_id_or_null = $1,
              latest_historical_snapshot_id_or_null = $2,
              latest_historical_status_or_null = $3,
              latest_transition_id_or_null = $4,
              pointer_version = $5
        WHERE resource_identity_id = $6
          AND pointer_version = $7`,
      [
        validated.approvedSnapshotIdOrNull,
        validated.latestHistoricalSnapshotIdOrNull,
        validated.latestHistoricalStatusOrNull,
        validated.latestTransitionIdOrNull,
        validated.pointerVersion,
        validated.resourceIdentityId,
        expectedPointerVersion,
      ],
    );
    if (res.rowCount !== 1) {
      throw new M06PersistenceError("CONFLICT", "CURRENT_PUBLICATION_POINTER_CONFLICT");
    }
  }

  public async insertOutboxEvent(
    tx: M06SerializableTxContextV1,
    event: PublicationOutboxEventV1,
  ): Promise<void> {
    const validated = PublicationOutboxEventV1Schema.parse(event);
    const client = getActiveM06TxClient(tx);
    await client.query(
      `INSERT INTO ai_ark_m06.outbox_events (
         event_id, event_type, resource_identity_id, aggregate_version,
         payload_fingerprint, created_at, canonical_payload, record_fingerprint
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        validated.eventId,
        validated.eventType,
        validated.resourceIdentityId,
        validated.aggregateVersion,
        validated.payloadFingerprint,
        validated.createdAt,
        canonicalBytes(validated),
        validated.recordFingerprint,
      ],
    );
  }

  public async findPublicationSnapshotById(
    txOrNull: M06SerializableTxContextV1 | null,
    publicationSnapshotId: string,
  ): Promise<PublicationSnapshotV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<PublicationSnapshotRow>(
        `SELECT publication_snapshot_id, resource_identity_id, resource_version_identity_id,
                source_snapshot_id, source_revision, draft_revision_id, editorial_review_id,
                predecessor_publication_snapshot_id_or_null, replacement_kind,
                content_fingerprint, provenance_fingerprint, private_provenance_fingerprint,
                publication_policy_version, field_registry_fingerprint,
                approved_by_principal_id, approved_at, canonical_payload, record_fingerprint
           FROM ai_ark_m06.publication_snapshots
          WHERE publication_snapshot_id = $1`,
        [publicationSnapshotId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parseSnapshotRow(row);
    });
  }

  public async findPrivatePublicationProvenance(
    txOrNull: M06SerializableTxContextV1 | null,
    publicationSnapshotId: string,
  ): Promise<PrivatePublicationProvenanceV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<PrivateProvenanceRow>(
        `SELECT publication_snapshot_id, review_source_fingerprint,
                canonical_payload, record_fingerprint
           FROM ai_ark_m06.publication_provenance
          WHERE publication_snapshot_id = $1`,
        [publicationSnapshotId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parseProvenanceRow(row);
    });
  }

  public async listPublicationStatusTransitions(
    txOrNull: M06SerializableTxContextV1 | null,
    publicationSnapshotId: string,
  ): Promise<readonly PublicationStatusTransitionV1[]> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<StatusTransitionRow>(
        `SELECT transition_id, publication_snapshot_id, prior_transition_id_or_null,
                from_status_or_null, to_status, reason_code, actor_principal_id,
                occurred_at, canonical_payload, record_fingerprint
           FROM ai_ark_m06.publication_status_transitions
          WHERE publication_snapshot_id = $1
          ORDER BY occurred_at ASC, transition_id COLLATE "C"`,
        [publicationSnapshotId],
      );
      const transitions = res.rows.map(parseStatusTransitionRow);
      if (transitions.length === 0) return [];
      // Order transitions strictly along the linked priorTransitionIdOrNull chain starting from null.
      const byPrior = new Map<string | null, PublicationStatusTransitionV1>();
      for (const transition of transitions) {
        if (byPrior.has(transition.priorTransitionIdOrNull)) {
          throw new M06PersistenceError(
            "PERSISTENCE_INTEGRITY_FAILED",
            "Forked publication_status_transitions chain detected",
          );
        }
        byPrior.set(transition.priorTransitionIdOrNull, transition);
      }
      const ordered: PublicationStatusTransitionV1[] = [];
      let cursor: string | null = null;
      while (ordered.length < transitions.length) {
        const next = byPrior.get(cursor);
        if (next === undefined) {
          throw new M06PersistenceError(
            "PERSISTENCE_INTEGRITY_FAILED",
            "Disconnected publication_status_transitions chain detected",
          );
        }
        ordered.push(next);
        cursor = next.transitionId;
      }
      return ordered;
    });
  }

  public async findCurrentPublicationPointer(
    txOrNull: M06SerializableTxContextV1 | null,
    resourceIdentityId: string,
  ): Promise<CurrentPublicationPointerV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<CurrentPublicationRow>(
        `SELECT resource_identity_id, approved_snapshot_id_or_null,
                latest_historical_snapshot_id_or_null, latest_historical_status_or_null,
                latest_transition_id_or_null, pointer_version::text
           FROM ai_ark_m06.current_publications
          WHERE resource_identity_id = $1`,
        [resourceIdentityId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parsePointerRow(row);
    });
  }

  public async listOutboxEventsForResource(
    txOrNull: M06SerializableTxContextV1 | null,
    resourceIdentityId: string,
  ): Promise<readonly PublicationOutboxEventV1[]> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<OutboxEventRow>(
        `SELECT event_id, event_type, resource_identity_id, aggregate_version::text,
                payload_fingerprint, created_at, canonical_payload, record_fingerprint
           FROM ai_ark_m06.outbox_events
          WHERE resource_identity_id = $1
          ORDER BY ai_ark_m06.outbox_events.aggregate_version ASC`,
        [resourceIdentityId],
      );
      return res.rows.map(parseOutboxEventRow);
    });
  }
}

export interface PostgresM06OutboxProjectionStoreOptionsV1 {
  readonly authorityOptions?: M06ProjectionAuthorityOptionsV1;
}

export class PostgresM06OutboxProjectionStoreV1 implements M06OutboxProjectionStorePortV1 {
  public constructor(
    private readonly projectionPool: Pool,
    private readonly options: PostgresM06OutboxProjectionStoreOptionsV1 = {},
  ) {}

  private async withProjectionClient<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.projectionPool.connect();
    try {
      await assertM06ProjectionPoolAuthority(client, this.options.authorityOptions);
      return await work(client);
    } finally {
      client.release();
    }
  }

  public async readOutboxEvent(eventId: string): Promise<PublicationOutboxEventV1 | undefined> {
    return this.withProjectionClient(async (client) => {
      const res = await client.query<OutboxEventRow>(
        `SELECT event_id, event_type, resource_identity_id, aggregate_version::text,
                payload_fingerprint, created_at, canonical_payload, record_fingerprint
           FROM ai_ark_m06.outbox_events
          WHERE event_id = $1`,
        [eventId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parseOutboxEventRow(row);
    });
  }

  public async listPendingOutboxEvents(
    limit: number,
  ): Promise<readonly PublicationOutboxEventV1[]> {
    const boundedLimit = Math.max(1, Math.min(Math.trunc(limit), 1000));
    return this.withProjectionClient(async (client) => {
      const res = await client.query<OutboxEventRow>(
        `SELECT e.event_id, e.event_type, e.resource_identity_id, e.aggregate_version::text,
                e.payload_fingerprint, e.created_at, e.canonical_payload, e.record_fingerprint
           FROM ai_ark_m06.outbox_events e
           LEFT JOIN ai_ark_m06.outbox_delivery d ON d.event_id = e.event_id
          WHERE d.event_id IS NULL
             OR (d.status = 'PENDING' AND d.attempt_count < $2)
             OR (d.status = 'LEASED' AND d.lease_expires_at_or_null <= clock_timestamp() AND d.attempt_count < $2)
          ORDER BY e.created_at ASC, e.event_id COLLATE "C"
          LIMIT $1`,
        [boundedLimit, M06_LIMITS.maxOutboxAttempts],
      );
      return res.rows.map(parseOutboxEventRow);
    });
  }

  public async leaseOutboxDelivery(
    eventId: string,
    leaseOwner: string,
    leaseExpiresAt: string,
    nowIso: string,
  ): Promise<OutboxDeliveryStateV1 | undefined> {
    const nowMs = Date.parse(nowIso);
    const leaseMs = Date.parse(leaseExpiresAt);
    if (!Number.isFinite(nowMs) || !Number.isFinite(leaseMs) || leaseMs <= nowMs) {
      throw new M06PersistenceError("CONFLICT", "Invalid outbox lease timestamps");
    }

    for (let attempt = 1; attempt <= M06_LIMITS.maxSerializationAttempts; attempt += 1) {
      const client = await this.projectionPool.connect();
      try {
        await assertM06ProjectionPoolAuthority(client, this.options.authorityOptions);
        await client.query("BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE");

        const eventCheck = await client.query<{ event_id: string }>(
          `SELECT event_id FROM ai_ark_m06.outbox_events WHERE event_id = $1`,
          [eventId],
        );
        if (eventCheck.rowCount !== 1) {
          await client.query("COMMIT");
          return undefined;
        }

        const existingRes = await client.query<OutboxDeliveryRow>(
          `SELECT event_id, status, attempt_count, lease_owner_or_null,
                  lease_expires_at_or_null, delivered_at_or_null,
                  last_error_code_or_null, delivery_version::text
             FROM ai_ark_m06.outbox_delivery
            WHERE event_id = $1
              FOR UPDATE`,
          [eventId],
        );
        const existingRow = existingRes.rows[0];

        if (existingRow === undefined) {
          const inserted = await client.query<OutboxDeliveryRow>(
            `INSERT INTO ai_ark_m06.outbox_delivery (
               event_id, status, attempt_count, lease_owner_or_null,
               lease_expires_at_or_null, delivered_at_or_null,
               last_error_code_or_null, delivery_version
             ) VALUES ($1, 'LEASED', 1, $2, $3, NULL, NULL, 1)
             ON CONFLICT (event_id) DO NOTHING
             RETURNING event_id, status, attempt_count, lease_owner_or_null,
                       lease_expires_at_or_null, delivered_at_or_null,
                       last_error_code_or_null, delivery_version::text`,
            [eventId, leaseOwner, leaseExpiresAt],
          );
          const insertedRow = inserted.rows[0];
          await client.query("COMMIT");
          return insertedRow === undefined ? undefined : parseOutboxDeliveryRow(insertedRow);
        }

        const current = parseOutboxDeliveryRow(existingRow);
        if (current.status === "DELIVERED" || current.status === "DEAD_LETTERED") {
          await client.query("COMMIT");
          return undefined;
        }
        if (
          current.status === "LEASED" &&
          current.leaseExpiresAtOrNull !== null &&
          Date.parse(current.leaseExpiresAtOrNull) > nowMs
        ) {
          await client.query("COMMIT");
          return undefined;
        }
        if (current.attemptCount >= M06_LIMITS.maxOutboxAttempts) {
          await client.query("COMMIT");
          return undefined;
        }

        const updated = await client.query<OutboxDeliveryRow>(
          `UPDATE ai_ark_m06.outbox_delivery
              SET status = 'LEASED',
                  attempt_count = $1,
                  lease_owner_or_null = $2,
                  lease_expires_at_or_null = $3,
                  delivered_at_or_null = NULL,
                  delivery_version = $4
            WHERE event_id = $5
              AND delivery_version = $6
           RETURNING event_id, status, attempt_count, lease_owner_or_null,
                     lease_expires_at_or_null, delivered_at_or_null,
                     last_error_code_or_null, delivery_version::text`,
          [
            current.attemptCount + 1,
            leaseOwner,
            leaseExpiresAt,
            current.deliveryVersion + 1,
            eventId,
            current.deliveryVersion,
          ],
        );
        const updatedRow = updated.rows[0];
        await client.query("COMMIT");
        return updatedRow === undefined ? undefined : parseOutboxDeliveryRow(updatedRow);
      } catch (error) {
        await safeRollback(client);
        const code = databaseErrorCode(error);
        if (
          (code === "40001" || code === "40P01") &&
          attempt < M06_LIMITS.maxSerializationAttempts
        ) {
          continue;
        }
        throw error;
      } finally {
        client.release();
      }
    }
    return undefined;
  }

  public async markOutboxDelivered(
    eventId: string,
    expectedDeliveryVersion: number,
    deliveredAt: string,
  ): Promise<OutboxDeliveryStateV1> {
    return this.withProjectionClient(async (client) => {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE");
      try {
        const res = await client.query<OutboxDeliveryRow>(
          `UPDATE ai_ark_m06.outbox_delivery
              SET status = 'DELIVERED',
                  delivered_at_or_null = $1,
                  lease_owner_or_null = NULL,
                  lease_expires_at_or_null = NULL,
                  delivery_version = $2
            WHERE event_id = $3
              AND delivery_version = $4
              AND status = 'LEASED'
           RETURNING event_id, status, attempt_count, lease_owner_or_null,
                     lease_expires_at_or_null, delivered_at_or_null,
                     last_error_code_or_null, delivery_version::text`,
          [deliveredAt, expectedDeliveryVersion + 1, eventId, expectedDeliveryVersion],
        );
        const row = res.rows[0];
        if (res.rowCount !== 1 || row === undefined) {
          await safeRollback(client);
          throw new M06PersistenceError("CONFLICT", "OUTBOX_DELIVERY_VERSION_CONFLICT");
        }
        await client.query("COMMIT");
        return parseOutboxDeliveryRow(row);
      } catch (error) {
        await safeRollback(client);
        throw error;
      }
    });
  }

  public async markOutboxAttemptFailed(
    eventId: string,
    expectedDeliveryVersion: number,
    errorCode: string,
    nextStatus: "PENDING" | "DEAD_LETTERED",
  ): Promise<OutboxDeliveryStateV1> {
    return this.withProjectionClient(async (client) => {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE");
      try {
        const currentRes = await client.query<OutboxDeliveryRow>(
          `SELECT event_id, status, attempt_count, lease_owner_or_null,
                  lease_expires_at_or_null, delivered_at_or_null,
                  last_error_code_or_null, delivery_version::text
             FROM ai_ark_m06.outbox_delivery
            WHERE event_id = $1
              AND delivery_version = $2
              AND status = 'LEASED'
              FOR UPDATE`,
          [eventId, expectedDeliveryVersion],
        );
        const currentRow = currentRes.rows[0];
        if (currentRes.rowCount !== 1 || currentRow === undefined) {
          await safeRollback(client);
          throw new M06PersistenceError("CONFLICT", "OUTBOX_DELIVERY_VERSION_CONFLICT");
        }
        const effectiveStatus: "PENDING" | "DEAD_LETTERED" =
          currentRow.attempt_count >= M06_LIMITS.maxOutboxAttempts ? "DEAD_LETTERED" : nextStatus;

        const res = await client.query<OutboxDeliveryRow>(
          `UPDATE ai_ark_m06.outbox_delivery
              SET status = $1,
                  lease_owner_or_null = NULL,
                  lease_expires_at_or_null = NULL,
                  delivered_at_or_null = NULL,
                  last_error_code_or_null = $2,
                  delivery_version = $3
            WHERE event_id = $4
              AND delivery_version = $5
              AND status = 'LEASED'
           RETURNING event_id, status, attempt_count, lease_owner_or_null,
                     lease_expires_at_or_null, delivered_at_or_null,
                     last_error_code_or_null, delivery_version::text`,
          [
            effectiveStatus,
            errorCode.slice(0, 100),
            expectedDeliveryVersion + 1,
            eventId,
            expectedDeliveryVersion,
          ],
        );
        const row = res.rows[0];
        if (res.rowCount !== 1 || row === undefined) {
          await safeRollback(client);
          throw new M06PersistenceError("CONFLICT", "OUTBOX_DELIVERY_VERSION_CONFLICT");
        }
        await client.query("COMMIT");
        return parseOutboxDeliveryRow(row);
      } catch (error) {
        await safeRollback(client);
        throw error;
      }
    });
  }

  public async readOutboxDeliveryState(
    eventId: string,
  ): Promise<OutboxDeliveryStateV1 | undefined> {
    return this.withProjectionClient(async (client) => {
      const res = await client.query<OutboxDeliveryRow>(
        `SELECT event_id, status, attempt_count, lease_owner_or_null,
                lease_expires_at_or_null, delivered_at_or_null,
                last_error_code_or_null, delivery_version::text
           FROM ai_ark_m06.outbox_delivery
          WHERE event_id = $1`,
        [eventId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parseOutboxDeliveryRow(row);
    });
  }
}
