import {
  AuthTransitionV1Schema,
  canonicalJsonM03,
  compareUnsignedUtf8,
  DelegationGrantV1Schema,
  GlobalAuthGuardV1Schema,
  InvitationGrantV1Schema,
  M06AssuranceV1Schema,
  PreAuthTransactionV1Schema,
  PrincipalRecordV1Schema,
  RoleAssignmentV1Schema,
  SessionRecordV1Schema,
  type AuthTransitionV1,
  type DelegationGrantV1,
  type GlobalAuthGuardV1,
  type InvitationGrantV1,
  type M06AuthStorePortV1,
  type M06AuthTransitionTargetKind,
  type M06SerializableTxContextV1,
  type M06SessionRevokeReason,
  type PreAuthTransactionV1,
  type PrincipalRecordV1,
  type RoleAssignmentV1,
  type SessionRecordV1,
} from "@ai-ark/contracts";
import type { Pool, PoolClient } from "pg";

import {
  assertM06LockOrder,
  databaseErrorCode,
  emitM06LockHook,
  getActiveM06TxClient,
  M06_LOCK_STAGE,
  M06PersistenceError,
  normalizePgTimestampIso,
  parsePgSafeBigInt,
  withM06ApiReadClient,
  type M06ApiAuthorityOptionsV1,
} from "./postgres-m06-authority.js";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const MAX_PREAUTH_RECORDS = 4096;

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
      `Stored ${label} canonical payload is not valid UTF-8 JSON`,
      { cause: error },
    );
  }
  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success || canonicalJsonM03(parsed.data) !== decoded) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      `Stored ${label} canonical payload failed schema or canonical-byte verification`,
    );
  }
  return parsed.data;
}

interface PrincipalRow {
  principal_id: string;
  issuer: string;
  subject: string;
  first_invitation_id: string;
  status: string;
  role_assignments_version: string;
  created_at: Date | string;
  updated_at: Date | string;
}

function parsePrincipalRow(row: PrincipalRow): PrincipalRecordV1 {
  const parsed = PrincipalRecordV1Schema.safeParse({
    schemaVersion: "M06_PRINCIPAL_V1",
    principalId: row.principal_id,
    issuer: row.issuer,
    subject: row.subject,
    firstInvitationId: row.first_invitation_id,
    status: row.status,
    roleAssignmentsVersion: parsePgSafeBigInt(row.role_assignments_version),
    createdAt: normalizePgTimestampIso(row.created_at),
    updatedAt: normalizePgTimestampIso(row.updated_at),
  });
  if (!parsed.success) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored principal row failed schema validation",
    );
  }
  return parsed.data;
}

interface SessionRow {
  session_id: string;
  principal_id: string;
  session_token_sha256: string;
  csrf_token_sha256: string;
  role_assignments_version: string;
  auth_time: Date | string;
  expires_at: Date | string;
  last_seen_at: Date | string;
  assurance_level: string;
  assurance_payload: Buffer;
  session_version: string;
  revoked_at_or_null: Date | string | null;
  revoked_reason_or_null: string | null;
}

function parseSessionRow(row: SessionRow): SessionRecordV1 {
  const assurance = decodeCanonicalPayload(
    row.assurance_payload,
    M06AssuranceV1Schema,
    "session.assurance_payload",
  );
  if (assurance.level !== row.assurance_level) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored session assurance_level column diverged from canonical payload",
    );
  }
  const parsed = SessionRecordV1Schema.safeParse({
    schemaVersion: "M06_SESSION_V1",
    sessionId: row.session_id,
    principalId: row.principal_id,
    sessionTokenSha256: row.session_token_sha256,
    csrfTokenSha256: row.csrf_token_sha256,
    roleAssignmentsVersion: parsePgSafeBigInt(row.role_assignments_version),
    authTime: normalizePgTimestampIso(row.auth_time),
    expiresAt: normalizePgTimestampIso(row.expires_at),
    lastSeenAt: normalizePgTimestampIso(row.last_seen_at),
    assurance,
    sessionVersion: parsePgSafeBigInt(row.session_version),
    revokedAtOrNull:
      row.revoked_at_or_null === null ? null : normalizePgTimestampIso(row.revoked_at_or_null),
    revokedReasonOrNull: row.revoked_reason_or_null,
  });
  if (!parsed.success) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored session row failed schema validation",
    );
  }
  return parsed.data;
}

interface InvitationRow {
  invitation_id: string;
  issuer: string;
  subject: string;
  expires_at: Date | string;
  is_bootstrap: boolean;
  created_by_principal_id_or_system: string;
  created_at: Date | string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseInvitationRow(row: InvitationRow): InvitationGrantV1 {
  const record = decodeCanonicalPayload(
    row.canonical_payload,
    InvitationGrantV1Schema,
    "invitations",
  );
  if (
    record.invitationId !== row.invitation_id ||
    record.issuer !== row.issuer ||
    record.subject !== row.subject ||
    record.expiresAt !== normalizePgTimestampIso(row.expires_at) ||
    record.isBootstrap !== row.is_bootstrap ||
    record.createdByPrincipalIdOrSystem !== row.created_by_principal_id_or_system ||
    record.createdAt !== normalizePgTimestampIso(row.created_at) ||
    record.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored invitation indexed columns diverged from canonical payload",
    );
  }
  return record;
}

interface RoleAssignmentRow {
  assignment_id: string;
  principal_id: string;
  role: string;
  scope_kind: string;
  resource_identity_id_or_null: string | null;
  granted_by_principal_id_or_system: string;
  granted_at: Date | string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseRoleAssignmentRow(row: RoleAssignmentRow): RoleAssignmentV1 {
  const record = decodeCanonicalPayload(
    row.canonical_payload,
    RoleAssignmentV1Schema,
    "role_assignments",
  );
  if (
    record.assignmentId !== row.assignment_id ||
    record.principalId !== row.principal_id ||
    record.role !== row.role ||
    record.scopeKind !== row.scope_kind ||
    record.resourceIdentityIdOrNull !== row.resource_identity_id_or_null ||
    record.grantedByPrincipalIdOrSystem !== row.granted_by_principal_id_or_system ||
    record.grantedAt !== normalizePgTimestampIso(row.granted_at) ||
    record.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored role_assignments indexed columns diverged from canonical payload",
    );
  }
  return record;
}

interface DelegationRow {
  delegation_id: string;
  principal_id: string;
  delegation_kind: string;
  resource_identity_id: string;
  review_id: string;
  blocker_code_or_null: string | null;
  granted_by_principal_id: string;
  granted_at: Date | string;
  expires_at: Date | string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseDelegationRow(row: DelegationRow): DelegationGrantV1 {
  const record = decodeCanonicalPayload(
    row.canonical_payload,
    DelegationGrantV1Schema,
    "delegations",
  );
  if (
    record.delegationId !== row.delegation_id ||
    record.principalId !== row.principal_id ||
    record.delegationKind !== row.delegation_kind ||
    record.resourceIdentityId !== row.resource_identity_id ||
    record.reviewId !== row.review_id ||
    record.blockerCodeOrNull !== row.blocker_code_or_null ||
    record.grantedByPrincipalId !== row.granted_by_principal_id ||
    record.grantedAt !== normalizePgTimestampIso(row.granted_at) ||
    record.expiresAt !== normalizePgTimestampIso(row.expires_at) ||
    record.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored delegations indexed columns diverged from canonical payload",
    );
  }
  return record;
}

interface AuthTransitionRow {
  transition_id: string;
  target_kind: string;
  target_id: string;
  transition_kind: string;
  actor_principal_id_or_system: string;
  related_review_id_or_null: string | null;
  related_snapshot_id_or_null: string | null;
  occurred_at: Date | string;
  canonical_payload: Buffer;
  record_fingerprint: string;
}

function parseAuthTransitionRow(row: AuthTransitionRow): AuthTransitionV1 {
  const record = decodeCanonicalPayload(
    row.canonical_payload,
    AuthTransitionV1Schema,
    "auth_transitions",
  );
  if (
    record.transitionId !== row.transition_id ||
    record.targetKind !== row.target_kind ||
    record.targetId !== row.target_id ||
    record.transitionKind !== row.transition_kind ||
    record.actorPrincipalIdOrSystem !== row.actor_principal_id_or_system ||
    record.relatedReviewIdOrNull !== row.related_review_id_or_null ||
    record.relatedSnapshotIdOrNull !== row.related_snapshot_id_or_null ||
    record.occurredAt !== normalizePgTimestampIso(row.occurred_at) ||
    record.recordFingerprint !== row.record_fingerprint
  ) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "Stored auth_transitions indexed columns diverged from canonical payload",
    );
  }
  return record;
}

export interface PostgresM06AuthStoreOptionsV1 {
  readonly authorityOptions?: M06ApiAuthorityOptionsV1;
}

export class PostgresM06AuthStoreV1 implements M06AuthStorePortV1 {
  private readonly preAuthTransactions = new Map<string, PreAuthTransactionV1>();

  public constructor(
    private readonly apiPool: Pool,
    private readonly options: PostgresM06AuthStoreOptionsV1 = {},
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

  public async lockGlobalAuthGuard(tx: M06SerializableTxContextV1): Promise<GlobalAuthGuardV1> {
    assertM06LockOrder(tx, M06_LOCK_STAGE.GLOBAL_AUTH_GUARD, "global-auth");
    await emitM06LockHook(tx, "BEFORE_GLOBAL_AUTH_GUARD_LOCK", "global-auth");
    const client = getActiveM06TxClient(tx);
    const result = await client.query<{
      id: string;
      auth_set_version: string;
      bootstrap_completed: boolean;
    }>(
      `SELECT id, auth_set_version::text, bootstrap_completed
         FROM ai_ark_m06.global_auth_guard
        WHERE id = 'global-auth'
          FOR UPDATE`,
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined) {
      throw new M06PersistenceError(
        "PERSISTENCE_INTEGRITY_FAILED",
        "Seeded global_auth_guard singleton is missing",
      );
    }
    await emitM06LockHook(tx, "AFTER_GLOBAL_AUTH_GUARD_LOCK", "global-auth");
    return GlobalAuthGuardV1Schema.parse({
      id: row.id,
      authSetVersion: parsePgSafeBigInt(row.auth_set_version),
      bootstrapCompleted: row.bootstrap_completed,
    });
  }

  public async updateGlobalAuthGuard(
    tx: M06SerializableTxContextV1,
    expectedAuthSetVersion: number,
    next: GlobalAuthGuardV1,
  ): Promise<GlobalAuthGuardV1> {
    const validated = GlobalAuthGuardV1Schema.parse(next);
    if (validated.authSetVersion !== expectedAuthSetVersion + 1) {
      throw new M06PersistenceError("CONFLICT", "GLOBAL_AUTH_GUARD_VERSION_MISMATCH");
    }
    const client = getActiveM06TxClient(tx);
    const result = await client.query<{
      id: string;
      auth_set_version: string;
      bootstrap_completed: boolean;
    }>(
      `UPDATE ai_ark_m06.global_auth_guard
          SET auth_set_version = $1,
              bootstrap_completed = $2
        WHERE id = 'global-auth'
          AND auth_set_version = $3
       RETURNING id, auth_set_version::text, bootstrap_completed`,
      [validated.authSetVersion, validated.bootstrapCompleted, expectedAuthSetVersion],
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined) {
      throw new M06PersistenceError("CONFLICT", "GLOBAL_AUTH_GUARD_VERSION_CONFLICT");
    }
    return GlobalAuthGuardV1Schema.parse({
      id: row.id,
      authSetVersion: parsePgSafeBigInt(row.auth_set_version),
      bootstrapCompleted: row.bootstrap_completed,
    });
  }

  public async lockPrincipalsAndSessionsInOrder(
    tx: M06SerializableTxContextV1,
    principalIds: readonly string[],
    sessionIds: readonly string[],
  ): Promise<{
    readonly principals: readonly PrincipalRecordV1[];
    readonly sessions: readonly SessionRecordV1[];
  }> {
    const sortedPrincipalIds = [...new Set(principalIds)].sort(compareUnsignedUtf8);
    const sortedSessionIds = [...new Set(sessionIds)].sort(compareUnsignedUtf8);
    assertM06LockOrder(tx, M06_LOCK_STAGE.PRINCIPALS_AND_SESSIONS);
    await emitM06LockHook(
      tx,
      "BEFORE_PRINCIPAL_SESSION_LOCK",
      `${sortedPrincipalIds.join(",")}|${sortedSessionIds.join(",")}`,
    );
    const client = getActiveM06TxClient(tx);

    const principals: PrincipalRecordV1[] = [];
    if (sortedPrincipalIds.length > 0) {
      const res = await client.query<PrincipalRow>(
        `SELECT principal_id, issuer, subject, first_invitation_id, status,
                role_assignments_version::text, created_at, updated_at
           FROM ai_ark_m06.principals
          WHERE principal_id = ANY($1::text[])
          ORDER BY principal_id COLLATE "C"
            FOR UPDATE`,
        [sortedPrincipalIds],
      );
      for (const row of res.rows) {
        principals.push(parsePrincipalRow(row));
      }
    }

    const sessions: SessionRecordV1[] = [];
    if (sortedSessionIds.length > 0) {
      const res = await client.query<SessionRow>(
        `SELECT session_id, principal_id, session_token_sha256, csrf_token_sha256,
                role_assignments_version::text, auth_time, expires_at, last_seen_at,
                assurance_level, assurance_payload, session_version::text,
                revoked_at_or_null, revoked_reason_or_null
           FROM ai_ark_m06.sessions
          WHERE session_id = ANY($1::text[])
          ORDER BY session_id COLLATE "C"
            FOR UPDATE`,
        [sortedSessionIds],
      );
      for (const row of res.rows) {
        sessions.push(parseSessionRow(row));
      }
    }

    await emitM06LockHook(
      tx,
      "AFTER_PRINCIPAL_SESSION_LOCK",
      `${sortedPrincipalIds.join(",")}|${sortedSessionIds.join(",")}`,
    );
    return { principals, sessions };
  }

  public async findPrincipalByIssuerSubject(
    txOrNull: M06SerializableTxContextV1 | null,
    issuer: string,
    subject: string,
  ): Promise<PrincipalRecordV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<PrincipalRow>(
        `SELECT principal_id, issuer, subject, first_invitation_id, status,
                role_assignments_version::text, created_at, updated_at
           FROM ai_ark_m06.principals
          WHERE issuer = $1 AND subject = $2`,
        [issuer, subject],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parsePrincipalRow(row);
    });
  }

  public async findPrincipalById(
    txOrNull: M06SerializableTxContextV1 | null,
    principalId: string,
  ): Promise<PrincipalRecordV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<PrincipalRow>(
        `SELECT principal_id, issuer, subject, first_invitation_id, status,
                role_assignments_version::text, created_at, updated_at
           FROM ai_ark_m06.principals
          WHERE principal_id = $1`,
        [principalId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parsePrincipalRow(row);
    });
  }

  public async insertPrincipal(
    tx: M06SerializableTxContextV1,
    principal: PrincipalRecordV1,
  ): Promise<void> {
    const validated = PrincipalRecordV1Schema.parse(principal);
    const client = getActiveM06TxClient(tx);
    await client.query(
      `INSERT INTO ai_ark_m06.principals (
         principal_id, issuer, subject, first_invitation_id, status,
         role_assignments_version, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        validated.principalId,
        validated.issuer,
        validated.subject,
        validated.firstInvitationId,
        validated.status,
        validated.roleAssignmentsVersion,
        validated.createdAt,
        validated.updatedAt,
      ],
    );
  }

  public async updatePrincipal(
    tx: M06SerializableTxContextV1,
    expectedRoleAssignmentsVersion: number,
    next: PrincipalRecordV1,
  ): Promise<void> {
    const validated = PrincipalRecordV1Schema.parse(next);
    if (validated.roleAssignmentsVersion !== expectedRoleAssignmentsVersion + 1) {
      throw new M06PersistenceError("CONFLICT", "PRINCIPAL_VERSION_MISMATCH");
    }
    const client = getActiveM06TxClient(tx);
    const res = await client.query(
      `UPDATE ai_ark_m06.principals
          SET status = $1,
              role_assignments_version = $2,
              updated_at = $3
        WHERE principal_id = $4
          AND role_assignments_version = $5`,
      [
        validated.status,
        validated.roleAssignmentsVersion,
        validated.updatedAt,
        validated.principalId,
        expectedRoleAssignmentsVersion,
      ],
    );
    if (res.rowCount !== 1) {
      throw new M06PersistenceError("CONFLICT", "PRINCIPAL_VERSION_CONFLICT");
    }
  }

  public async countAllAuthRecordsForBootstrap(tx: M06SerializableTxContextV1): Promise<{
    readonly principals: number;
    readonly invitations: number;
    readonly roleAssignments: number;
  }> {
    const client = getActiveM06TxClient(tx);
    const row = (
      await client.query<{
        principals: string;
        invitations: string;
        role_assignments: string;
      }>(
        `SELECT (SELECT count(*)::text FROM ai_ark_m06.principals) principals,
                (SELECT count(*)::text FROM ai_ark_m06.invitations) invitations,
                (SELECT count(*)::text FROM ai_ark_m06.role_assignments) role_assignments`,
      )
    ).rows[0];
    if (row === undefined) {
      throw new M06PersistenceError("PERSISTENCE_UNAVAILABLE", "Bootstrap count query failed");
    }
    return {
      principals: parsePgSafeBigInt(row.principals),
      invitations: parsePgSafeBigInt(row.invitations),
      roleAssignments: parsePgSafeBigInt(row.role_assignments),
    };
  }

  public async insertInvitation(
    tx: M06SerializableTxContextV1,
    invitation: InvitationGrantV1,
  ): Promise<void> {
    const validated = InvitationGrantV1Schema.parse(invitation);
    const client = getActiveM06TxClient(tx);
    await client.query(
      `INSERT INTO ai_ark_m06.invitations (
         invitation_id, issuer, subject, expires_at, is_bootstrap,
         created_by_principal_id_or_system, created_at, canonical_payload, record_fingerprint
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        validated.invitationId,
        validated.issuer,
        validated.subject,
        validated.expiresAt,
        validated.isBootstrap,
        validated.createdByPrincipalIdOrSystem,
        validated.createdAt,
        canonicalBytes(validated),
        validated.recordFingerprint,
      ],
    );
  }

  public async findInvitationById(
    txOrNull: M06SerializableTxContextV1 | null,
    invitationId: string,
  ): Promise<InvitationGrantV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<InvitationRow>(
        `SELECT invitation_id, issuer, subject, expires_at, is_bootstrap,
                created_by_principal_id_or_system, created_at, canonical_payload, record_fingerprint
           FROM ai_ark_m06.invitations
          WHERE invitation_id = $1`,
        [invitationId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parseInvitationRow(row);
    });
  }

  public async listInvitationsForIssuerSubject(
    tx: M06SerializableTxContextV1,
    issuer: string,
    subject: string,
  ): Promise<readonly InvitationGrantV1[]> {
    const client = getActiveM06TxClient(tx);
    const res = await client.query<InvitationRow>(
      `SELECT invitation_id, issuer, subject, expires_at, is_bootstrap,
              created_by_principal_id_or_system, created_at, canonical_payload, record_fingerprint
         FROM ai_ark_m06.invitations
        WHERE issuer = $1 AND subject = $2
        ORDER BY created_at ASC, invitation_id COLLATE "C"`,
      [issuer, subject],
    );
    return res.rows.map(parseInvitationRow);
  }

  public async insertRoleAssignment(
    tx: M06SerializableTxContextV1,
    assignment: RoleAssignmentV1,
  ): Promise<void> {
    const validated = RoleAssignmentV1Schema.parse(assignment);
    const client = getActiveM06TxClient(tx);
    await client.query(
      `INSERT INTO ai_ark_m06.role_assignments (
         assignment_id, principal_id, role, scope_kind, resource_identity_id_or_null,
         granted_by_principal_id_or_system, granted_at, canonical_payload, record_fingerprint
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        validated.assignmentId,
        validated.principalId,
        validated.role,
        validated.scopeKind,
        validated.resourceIdentityIdOrNull,
        validated.grantedByPrincipalIdOrSystem,
        validated.grantedAt,
        canonicalBytes(validated),
        validated.recordFingerprint,
      ],
    );
  }

  public async listRoleAssignmentsForPrincipal(
    txOrNull: M06SerializableTxContextV1 | null,
    principalId: string,
  ): Promise<readonly RoleAssignmentV1[]> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<RoleAssignmentRow>(
        `SELECT assignment_id, principal_id, role, scope_kind, resource_identity_id_or_null,
                granted_by_principal_id_or_system, granted_at, canonical_payload, record_fingerprint
           FROM ai_ark_m06.role_assignments
          WHERE principal_id = $1
          ORDER BY granted_at ASC, assignment_id COLLATE "C"`,
        [principalId],
      );
      return res.rows.map(parseRoleAssignmentRow);
    });
  }

  public async listAllGlobalAdminAssignments(
    tx: M06SerializableTxContextV1,
  ): Promise<readonly RoleAssignmentV1[]> {
    const client = getActiveM06TxClient(tx);
    const res = await client.query<RoleAssignmentRow>(
      `SELECT assignment_id, principal_id, role, scope_kind, resource_identity_id_or_null,
              granted_by_principal_id_or_system, granted_at, canonical_payload, record_fingerprint
         FROM ai_ark_m06.role_assignments
        WHERE role = 'ADMIN' AND scope_kind = 'GLOBAL'
        ORDER BY granted_at ASC, assignment_id COLLATE "C"`,
    );
    return res.rows.map(parseRoleAssignmentRow);
  }

  public async insertDelegation(
    tx: M06SerializableTxContextV1,
    delegation: DelegationGrantV1,
  ): Promise<void> {
    const validated = DelegationGrantV1Schema.parse(delegation);
    const client = getActiveM06TxClient(tx);
    await client.query(
      `INSERT INTO ai_ark_m06.delegations (
         delegation_id, principal_id, delegation_kind, resource_identity_id, review_id,
         blocker_code_or_null, granted_by_principal_id, granted_at, expires_at,
         canonical_payload, record_fingerprint
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        validated.delegationId,
        validated.principalId,
        validated.delegationKind,
        validated.resourceIdentityId,
        validated.reviewId,
        validated.blockerCodeOrNull,
        validated.grantedByPrincipalId,
        validated.grantedAt,
        validated.expiresAt,
        canonicalBytes(validated),
        validated.recordFingerprint,
      ],
    );
  }

  public async findDelegationById(
    txOrNull: M06SerializableTxContextV1 | null,
    delegationId: string,
  ): Promise<DelegationGrantV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<DelegationRow>(
        `SELECT delegation_id, principal_id, delegation_kind, resource_identity_id, review_id,
                blocker_code_or_null, granted_by_principal_id, granted_at, expires_at,
                canonical_payload, record_fingerprint
           FROM ai_ark_m06.delegations
          WHERE delegation_id = $1`,
        [delegationId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parseDelegationRow(row);
    });
  }

  public async listDelegationsForPrincipalReview(
    txOrNull: M06SerializableTxContextV1 | null,
    principalId: string,
    reviewId: string,
  ): Promise<readonly DelegationGrantV1[]> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<DelegationRow>(
        `SELECT delegation_id, principal_id, delegation_kind, resource_identity_id, review_id,
                blocker_code_or_null, granted_by_principal_id, granted_at, expires_at,
                canonical_payload, record_fingerprint
           FROM ai_ark_m06.delegations
          WHERE principal_id = $1 AND review_id = $2
          ORDER BY granted_at ASC, delegation_id COLLATE "C"`,
        [principalId, reviewId],
      );
      return res.rows.map(parseDelegationRow);
    });
  }

  public async insertAuthTransition(
    tx: M06SerializableTxContextV1,
    transition: AuthTransitionV1,
  ): Promise<void> {
    const validated = AuthTransitionV1Schema.parse(transition);
    const client = getActiveM06TxClient(tx);
    try {
      await client.query(
        `INSERT INTO ai_ark_m06.auth_transitions (
           transition_id, target_kind, target_id, transition_kind,
           actor_principal_id_or_system, related_review_id_or_null, related_snapshot_id_or_null,
           occurred_at, canonical_payload, record_fingerprint
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          validated.transitionId,
          validated.targetKind,
          validated.targetId,
          validated.transitionKind,
          validated.actorPrincipalIdOrSystem,
          validated.relatedReviewIdOrNull,
          validated.relatedSnapshotIdOrNull,
          validated.occurredAt,
          canonicalBytes(validated),
          validated.recordFingerprint,
        ],
      );
    } catch (error) {
      if (databaseErrorCode(error) === "23505") {
        throw new M06PersistenceError("CONFLICT", "AUTH_TRANSITION_ALREADY_EXISTS", {
          cause: error,
        });
      }
      throw error;
    }
  }

  public async listAuthTransitionsForTargets(
    txOrNull: M06SerializableTxContextV1 | null,
    targetKind: M06AuthTransitionTargetKind,
    targetIds: readonly string[],
  ): Promise<readonly AuthTransitionV1[]> {
    if (targetIds.length === 0) return [];
    const uniqueTargets = [...new Set(targetIds)].sort(compareUnsignedUtf8);
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<AuthTransitionRow>(
        `SELECT transition_id, target_kind, target_id, transition_kind,
                actor_principal_id_or_system, related_review_id_or_null, related_snapshot_id_or_null,
                occurred_at, canonical_payload, record_fingerprint
           FROM ai_ark_m06.auth_transitions
          WHERE target_kind = $1 AND target_id = ANY($2::text[])
          ORDER BY occurred_at ASC, transition_id COLLATE "C"`,
        [targetKind, uniqueTargets],
      );
      return res.rows.map(parseAuthTransitionRow);
    });
  }

  public async insertSession(
    tx: M06SerializableTxContextV1,
    session: SessionRecordV1,
  ): Promise<void> {
    const validated = SessionRecordV1Schema.parse(session);
    const client = getActiveM06TxClient(tx);
    await client.query(
      `INSERT INTO ai_ark_m06.sessions (
         session_id, principal_id, session_token_sha256, csrf_token_sha256,
         role_assignments_version, auth_time, expires_at, last_seen_at,
         assurance_level, assurance_payload, session_version,
         revoked_at_or_null, revoked_reason_or_null
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        validated.sessionId,
        validated.principalId,
        validated.sessionTokenSha256,
        validated.csrfTokenSha256,
        validated.roleAssignmentsVersion,
        validated.authTime,
        validated.expiresAt,
        validated.lastSeenAt,
        validated.assurance.level,
        canonicalBytes(validated.assurance),
        validated.sessionVersion,
        validated.revokedAtOrNull,
        validated.revokedReasonOrNull,
      ],
    );
  }

  public async findSessionByTokenSha256(
    txOrNull: M06SerializableTxContextV1 | null,
    sessionTokenSha256: string,
  ): Promise<SessionRecordV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<SessionRow>(
        `SELECT session_id, principal_id, session_token_sha256, csrf_token_sha256,
                role_assignments_version::text, auth_time, expires_at, last_seen_at,
                assurance_level, assurance_payload, session_version::text,
                revoked_at_or_null, revoked_reason_or_null
           FROM ai_ark_m06.sessions
          WHERE session_token_sha256 = $1`,
        [sessionTokenSha256],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parseSessionRow(row);
    });
  }

  public async findSessionById(
    txOrNull: M06SerializableTxContextV1 | null,
    sessionId: string,
  ): Promise<SessionRecordV1 | undefined> {
    return this.runRead(txOrNull, async (client) => {
      const res = await client.query<SessionRow>(
        `SELECT session_id, principal_id, session_token_sha256, csrf_token_sha256,
                role_assignments_version::text, auth_time, expires_at, last_seen_at,
                assurance_level, assurance_payload, session_version::text,
                revoked_at_or_null, revoked_reason_or_null
           FROM ai_ark_m06.sessions
          WHERE session_id = $1`,
        [sessionId],
      );
      const row = res.rows[0];
      return row === undefined ? undefined : parseSessionRow(row);
    });
  }

  public async updateSession(
    tx: M06SerializableTxContextV1,
    expectedSessionVersion: number,
    next: SessionRecordV1,
  ): Promise<void> {
    const validated = SessionRecordV1Schema.parse(next);
    if (validated.sessionVersion !== expectedSessionVersion + 1) {
      throw new M06PersistenceError("CONFLICT", "SESSION_VERSION_MISMATCH");
    }
    const client = getActiveM06TxClient(tx);
    const res = await client.query(
      `UPDATE ai_ark_m06.sessions
          SET last_seen_at = $1,
              revoked_at_or_null = $2,
              revoked_reason_or_null = $3,
              session_version = $4
        WHERE session_id = $5
          AND session_version = $6`,
      [
        validated.lastSeenAt,
        validated.revokedAtOrNull,
        validated.revokedReasonOrNull,
        validated.sessionVersion,
        validated.sessionId,
        expectedSessionVersion,
      ],
    );
    if (res.rowCount !== 1) {
      throw new M06PersistenceError("CONFLICT", "SESSION_VERSION_CONFLICT");
    }
  }

  public async revokeAllSessionsForPrincipal(
    tx: M06SerializableTxContextV1,
    principalId: string,
    revokedAt: string,
    reason: M06SessionRevokeReason,
  ): Promise<number> {
    const client = getActiveM06TxClient(tx);
    const res = await client.query(
      `UPDATE ai_ark_m06.sessions
          SET revoked_at_or_null = $1,
              revoked_reason_or_null = $2,
              session_version = session_version + 1
        WHERE principal_id = $3
          AND revoked_at_or_null IS NULL`,
      [revokedAt, reason, principalId],
    );
    return res.rowCount ?? 0;
  }

  private purgeExpiredPreAuth(nowMs: number): void {
    for (const [id, record] of this.preAuthTransactions.entries()) {
      if (Date.parse(record.expiresAt) <= nowMs) {
        this.preAuthTransactions.delete(id);
      }
    }
  }

  public savePreAuthTransaction(record: PreAuthTransactionV1): Promise<void> {
    const validated = PreAuthTransactionV1Schema.parse(record);
    this.purgeExpiredPreAuth(Date.now());
    if (
      !this.preAuthTransactions.has(validated.transactionId) &&
      this.preAuthTransactions.size >= MAX_PREAUTH_RECORDS
    ) {
      const oldestKey = this.preAuthTransactions.keys().next().value;
      if (oldestKey !== undefined) {
        this.preAuthTransactions.delete(oldestKey);
      }
    }
    this.preAuthTransactions.set(validated.transactionId, structuredClone(validated));
    return Promise.resolve();
  }

  public consumePreAuthTransaction(
    transactionId: string,
    consumedAt: string,
  ): Promise<PreAuthTransactionV1 | undefined> {
    const consumedMs = Date.parse(consumedAt);
    if (!Number.isFinite(consumedMs)) {
      return Promise.resolve(undefined);
    }
    this.purgeExpiredPreAuth(consumedMs);
    const existing = this.preAuthTransactions.get(transactionId);
    if (existing === undefined) {
      return Promise.resolve(undefined);
    }
    // Always remove immediately so replay is impossible and sealed verifier material is evicted.
    this.preAuthTransactions.delete(transactionId);
    if (existing.consumedAtOrNull !== null || consumedMs >= Date.parse(existing.expiresAt)) {
      return Promise.resolve(undefined);
    }
    const consumed = PreAuthTransactionV1Schema.parse({
      ...existing,
      consumedAtOrNull: consumedAt,
    });
    return Promise.resolve(consumed);
  }

  public deletePreAuthTransaction(transactionId: string): Promise<void> {
    this.preAuthTransactions.delete(transactionId);
    return Promise.resolve();
  }
}
