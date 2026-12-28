import {
  AuditChainHeadV1Schema,
  AuditEventV1Schema,
  canonicalJsonM03,
  compareUnsignedUtf8,
  type AuditChainHeadV1,
  type AuditEventV1,
  type M06AuditScopeKeyV1,
  type M06AuditScopeKind,
  type M06AuditStorePortV1,
  type M06SerializableTxContextV1,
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

function canonicalBytes(value: unknown): Buffer {
  return Buffer.from(canonicalJsonM03(value), "utf8");
}

function compareScopeKeys(left: M06AuditScopeKeyV1, right: M06AuditScopeKeyV1): number {
  const byKind = compareUnsignedUtf8(left.scopeKind, right.scopeKind);
  return byKind !== 0 ? byKind : compareUnsignedUtf8(left.scopeId, right.scopeId);
}

interface AuditHeadRow {
  scope_kind: string;
  scope_id: string;
  last_sequence: string;
  last_event_id_or_null: string | null;
  last_event_fingerprint_or_null: string | null;
}

function parseAuditHeadRow(row: AuditHeadRow): AuditChainHeadV1 {
  const parsed = AuditChainHeadV1Schema.safeParse({
    scopeKind: row.scope_kind,
    scopeId: row.scope_id,
    lastSequence: parsePgSafeBigInt(row.last_sequence),
    lastEventIdOrNull: row.last_event_id_or_null,
    lastEventFingerprintOrNull: row.last_event_fingerprint_or_null,
  });
  if (!parsed.success) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored audit_chain_heads row failed schema validation",
    );
  }
  return parsed.data;
}

interface AuditEventRow {
  event_id: string;
  scope_kind: string;
  scope_id: string;
  sequence: string;
  prior_event_fingerprint: string | null;
  event_type: string;
  actor_principal_id_or_system: string;
  session_id_or_null: string | null;
  request_id: string;
  subject_type: string;
  subject_id: string;
  occurred_at: Date | string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseAuditEventRow(row: AuditEventRow): AuditEventV1 {
  let decoded: string;
  let parsedJson: unknown;
  try {
    decoded = utf8Decoder.decode(row.canonical_payload);
    parsedJson = JSON.parse(decoded);
  } catch (error) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored audit_events canonical_payload is not valid UTF-8 JSON",
      { cause: error },
    );
  }
  const parsed = AuditEventV1Schema.safeParse(parsedJson);
  if (!parsed.success || canonicalJsonM03(parsed.data) !== decoded) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored audit_events canonical_payload failed schema or canonical-byte verification",
    );
  }
  const event = parsed.data;
  if (
    event.eventId !== row.event_id ||
    event.scopeKind !== row.scope_kind ||
    event.scopeId !== row.scope_id ||
    event.sequence !== parsePgSafeBigInt(row.sequence) ||
    event.priorEventFingerprint !== row.prior_event_fingerprint ||
    event.eventType !== row.event_type ||
    event.actorPrincipalIdOrSystem !== row.actor_principal_id_or_system ||
    event.sessionIdOrNull !== row.session_id_or_null ||
    event.requestId !== row.request_id ||
    event.subjectType !== row.subject_type ||
    event.subjectId !== row.subject_id ||
    event.occurredAt !== normalizePgTimestampIso(row.occurred_at) ||
    event.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored audit_events indexed columns diverged from canonical payload",
    );
  }
  return event;
}

export interface PostgresM06AuditStoreOptionsV1 {
  readonly authorityOptions?: M06ApiAuthorityOptionsV1;
}

export class PostgresM06AuditStoreV1 implements M06AuditStorePortV1 {
  public constructor(
    private readonly apiPool: Pool,
    private readonly options: PostgresM06AuditStoreOptionsV1 = {},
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

  public async initializeHead(
    tx: M06SerializableTxContextV1,
    scopeKind: M06AuditScopeKind,
    scopeId: string,
  ): Promise<{ readonly head: AuditChainHeadV1; readonly created: boolean }> {
    const emptyHead = AuditChainHeadV1Schema.parse({
      scopeKind,
      scopeId,
      lastSequence: 0,
      lastEventIdOrNull: null,
      lastEventFingerprintOrNull: null,
    });
    // Validate monotonic lock stage without pinning lastKeyByStage, because callers
    // (bootstrap, first sign-in) initialize PRINCIPAL head under global_auth_guard
    // immediately before lockHeadsInOrder locks [GLOBAL_AUTH, PRINCIPAL] in order.
    assertM06LockOrder(tx, M06_LOCK_STAGE.AUDIT_CHAIN_HEADS);
    await emitM06LockHook(tx, "BEFORE_AUDIT_HEAD_LOCK", `${scopeKind}:${scopeId}`);
    const client = getActiveM06TxClient(tx);

    const existing = await client.query<AuditHeadRow>(
      `SELECT scope_kind, scope_id, last_sequence::text,
              last_event_id_or_null, last_event_fingerprint_or_null
         FROM ai_ark_m06.audit_chain_heads
        WHERE scope_kind = $1 AND scope_id = $2
          FOR UPDATE`,
      [scopeKind, scopeId],
    );
    const existingRow = existing.rows[0];
    if (existingRow !== undefined) {
      await emitM06LockHook(tx, "AFTER_AUDIT_HEAD_LOCK", `${scopeKind}:${scopeId}`);
      return { head: parseAuditHeadRow(existingRow), created: false };
    }

    try {
      await client.query(
        `INSERT INTO ai_ark_m06.audit_chain_heads (
           scope_kind, scope_id, last_sequence,
           last_event_id_or_null, last_event_fingerprint_or_null
         ) VALUES ($1, $2, 0, NULL, NULL)`,
        [emptyHead.scopeKind, emptyHead.scopeId],
      );
    } catch (error) {
      if (databaseErrorCode(error) === "23505") {
        // M06_SPEC §10 & §12: unique loser must roll back its entire transaction and retry under the guard.
        throw new M06RetryableUniqueLossError("AUDIT_CHAIN_HEAD_INIT_UNIQUE_LOSS");
      }
      throw new M06PersistenceError("AUDIT_UNAVAILABLE", "Failed to initialize audit chain head", {
        cause: error,
      });
    }

    await emitM06LockHook(tx, "AFTER_AUDIT_HEAD_LOCK", `${scopeKind}:${scopeId}`);
    return { head: emptyHead, created: true };
  }

  public async lockHeadsInOrder(
    tx: M06SerializableTxContextV1,
    scopes: readonly M06AuditScopeKeyV1[],
  ): Promise<readonly AuditChainHeadV1[]> {
    const dedupedMap = new Map<string, M06AuditScopeKeyV1>();
    for (const scope of scopes) {
      dedupedMap.set(`${scope.scopeKind}\0${scope.scopeId}`, scope);
    }
    const sortedScopes = [...dedupedMap.values()].sort(compareScopeKeys);
    if (sortedScopes.length === 0) return [];

    const client = getActiveM06TxClient(tx);
    const lockedHeads: AuditChainHeadV1[] = [];

    for (const scope of sortedScopes) {
      const orderKey = `${scope.scopeKind}\0${scope.scopeId}`;
      assertM06LockOrder(tx, M06_LOCK_STAGE.AUDIT_CHAIN_HEADS, orderKey);
      await emitM06LockHook(tx, "BEFORE_AUDIT_HEAD_LOCK", `${scope.scopeKind}:${scope.scopeId}`);
      const res = await client.query<AuditHeadRow>(
        `SELECT scope_kind, scope_id, last_sequence::text,
                last_event_id_or_null, last_event_fingerprint_or_null
           FROM ai_ark_m06.audit_chain_heads
          WHERE scope_kind = $1 AND scope_id = $2
            FOR UPDATE`,
        [scope.scopeKind, scope.scopeId],
      );
      const row = res.rows[0];
      if (res.rowCount !== 1 || row === undefined) {
        throw new M06PersistenceError(
          "AUDIT_UNAVAILABLE",
          `Audit chain head missing for ${scope.scopeKind}:${scope.scopeId}`,
        );
      }
      await emitM06LockHook(tx, "AFTER_AUDIT_HEAD_LOCK", `${scope.scopeKind}:${scope.scopeId}`);
      lockedHeads.push(parseAuditHeadRow(row));
    }

    return lockedHeads;
  }

  public async appendEvents(
    tx: M06SerializableTxContextV1,
    events: readonly AuditEventV1[],
    updatedHeads: readonly AuditChainHeadV1[],
  ): Promise<void> {
    if (events.length === 0 && updatedHeads.length === 0) return;
    const validatedEvents = events.map((event) => AuditEventV1Schema.parse(event));
    const validatedHeads = updatedHeads.map((head) => AuditChainHeadV1Schema.parse(head));
    const client = getActiveM06TxClient(tx);

    try {
      for (const event of validatedEvents) {
        await client.query(
          `INSERT INTO ai_ark_m06.audit_events (
             event_id, scope_kind, scope_id, sequence, prior_event_fingerprint,
             event_type, actor_principal_id_or_system, session_id_or_null,
             request_id, subject_type, subject_id, occurred_at,
             canonical_payload, record_fingerprint
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [
            event.eventId,
            event.scopeKind,
            event.scopeId,
            event.sequence,
            event.priorEventFingerprint,
            event.eventType,
            event.actorPrincipalIdOrSystem,
            event.sessionIdOrNull,
            event.requestId,
            event.subjectType,
            event.subjectId,
            event.occurredAt,
            canonicalBytes(event),
            event.recordFingerprint,
          ],
        );
      }

      for (const head of validatedHeads) {
        const res = await client.query(
          `UPDATE ai_ark_m06.audit_chain_heads
              SET last_sequence = $1,
                  last_event_id_or_null = $2,
                  last_event_fingerprint_or_null = $3
            WHERE scope_kind = $4
              AND scope_id = $5
              AND last_sequence < $1`,
          [
            head.lastSequence,
            head.lastEventIdOrNull,
            head.lastEventFingerprintOrNull,
            head.scopeKind,
            head.scopeId,
          ],
        );
        if (res.rowCount !== 1) {
          throw new M06PersistenceError(
            "AUDIT_UNAVAILABLE",
            `Audit chain head CAS update failed for ${head.scopeKind}:${head.scopeId}`,
          );
        }
      }
    } catch (error) {
      if (error instanceof M06PersistenceError) throw error;
      const pgCode = databaseErrorCode(error);
      if (pgCode === "40001" || pgCode === "40P01") {
        throw error;
      }
      throw new M06PersistenceError("AUDIT_UNAVAILABLE", "Failed to append audit events", {
        cause: error,
      });
    }
  }

  public async readHead(
    txOrNull: M06SerializableTxContextV1 | null,
    scopeKind: M06AuditScopeKind,
    scopeId: string,
  ): Promise<AuditChainHeadV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<AuditHeadRow>(
        `SELECT scope_kind, scope_id, last_sequence::text,
                last_event_id_or_null, last_event_fingerprint_or_null
           FROM ai_ark_m06.audit_chain_heads
          WHERE scope_kind = $1 AND scope_id = $2`,
        [scopeKind, scopeId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parseAuditHeadRow(row);
    });
  }

  public async readChain(
    scopeKind: M06AuditScopeKind,
    scopeId: string,
  ): Promise<readonly AuditEventV1[]> {
    return withM06ApiReadClient(this.apiPool, this.options.authorityOptions, async (client) => {
      const res = await client.query<AuditEventRow>(
        `SELECT event_id, scope_kind, scope_id, sequence::text, prior_event_fingerprint,
                event_type, actor_principal_id_or_system, session_id_or_null,
                request_id, subject_type, subject_id, occurred_at,
                canonical_payload, record_fingerprint
           FROM ai_ark_m06.audit_events
          WHERE scope_kind = $1 AND scope_id = $2
          ORDER BY ai_ark_m06.audit_events.sequence ASC`,
        [scopeKind, scopeId],
      );
      const events = res.rows.map(parseAuditEventRow);
      let expectedSequence = 1;
      let expectedPrior: string | null = null;
      for (const event of events) {
        if (event.sequence !== expectedSequence || event.priorEventFingerprint !== expectedPrior) {
          throw new M06PersistenceError(
            "PERSISTENCE_INTEGRITY_FAILED",
            "Audit chain continuity verification failed",
          );
        }
        expectedSequence += 1;
        expectedPrior = event.recordFingerprint;
      }
      return events;
    });
  }
}
