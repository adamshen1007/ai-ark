import {
  AuditChainHeadV1Schema,
  AuditEventV1Schema,
  AuthTransitionV1Schema,
  compareUnsignedUtf8,
  computeAuditEventId,
  computeAuditEventRecordFingerprint,
  computeAuthTransitionFingerprint,
  computeInvitationGrantFingerprint,
  computeRoleAssignmentFingerprint,
  InvitationGrantV1Schema,
  M06_GLOBAL_AUTH_SCOPE_ID,
  M06_LIMITS,
  M06IssuerSchema,
  M06SubjectSchema,
  PrincipalRecordV1Schema,
  RoleAssignmentV1Schema,
  sha256HexM06,
  type AuditChainHeadV1,
  type AuditEventV1,
  type AuthTransitionV1,
  type InvitationGrantV1,
  type M06ActorOrSystem,
  type M06AuditEventType,
  type M06AuditSafeMetadataByEventType,
  type M06AuditScopeKeyV1,
  type M06AuditScopeKind,
  type M06AuditStorePortV1,
  type M06AuditSubjectType,
  type M06AuthenticationErrorCode,
  type M06AuthStorePortV1,
  type M06SerializableTxContextV1,
  type M06TransactionPortV1,
  type PreAuthTransactionV1,
  type PrincipalRecordV1,
  type RoleAssignmentV1,
  type SessionRecordV1,
} from "@ai-ark/contracts";

import { isMfaAssuranceFresh } from "./policy.js";
import { constantTimeEqualSha256Hex, createSessionRecord, generateOpaqueId } from "./session.js";

export type M06AuditEventDraftV1<T extends M06AuditEventType = M06AuditEventType> = {
  readonly [K in T]: {
    readonly scopeKind: M06AuditScopeKind;
    readonly scopeId: string;
    readonly eventType: K;
    readonly actorPrincipalIdOrSystem: M06ActorOrSystem;
    readonly sessionIdOrNull: string | null;
    readonly requestId: string;
    readonly subjectType: M06AuditSubjectType;
    readonly subjectId: string;
    readonly occurredAt: string;
    readonly safeMetadata: M06AuditSafeMetadataByEventType[K];
  };
}[T];

export class M06AuditUnavailableError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "M06AuditUnavailableError";
  }
}

export function compareAuditScopeKeys(left: M06AuditScopeKeyV1, right: M06AuditScopeKeyV1): number {
  const kindOrder = compareUnsignedUtf8(left.scopeKind, right.scopeKind);
  if (kindOrder !== 0) {
    return kindOrder;
  }
  return compareUnsignedUtf8(left.scopeId, right.scopeId);
}

function scopeMapKey(scopeKind: M06AuditScopeKind, scopeId: string): string {
  return `${scopeKind}\u0000${scopeId}`;
}

export async function appendScopedAuditEventsInTx(
  tx: M06SerializableTxContextV1,
  auditStore: M06AuditStorePortV1,
  drafts: readonly M06AuditEventDraftV1[],
): Promise<readonly AuditEventV1[]> {
  if (drafts.length === 0) {
    return [];
  }

  const uniqueScopes = new Map<string, M06AuditScopeKeyV1>();
  for (const draft of drafts) {
    const key = scopeMapKey(draft.scopeKind, draft.scopeId);
    if (!uniqueScopes.has(key)) {
      uniqueScopes.set(key, { scopeKind: draft.scopeKind, scopeId: draft.scopeId });
    }
  }

  const sortedScopes = [...uniqueScopes.values()].sort(compareAuditScopeKeys);
  let lockedHeads: readonly AuditChainHeadV1[];
  try {
    lockedHeads = await auditStore.lockHeadsInOrder(tx, sortedScopes);
  } catch {
    throw new M06AuditUnavailableError("Failed to lock audit chain heads");
  }

  const headMap = new Map<string, AuditChainHeadV1>();
  for (const head of lockedHeads) {
    headMap.set(scopeMapKey(head.scopeKind, head.scopeId), head);
  }

  for (const scope of sortedScopes) {
    if (!headMap.has(scopeMapKey(scope.scopeKind, scope.scopeId))) {
      throw new M06AuditUnavailableError("Missing audit chain head for target scope");
    }
  }

  const builtEvents: AuditEventV1[] = [];
  for (const draft of drafts) {
    const mapKey = scopeMapKey(draft.scopeKind, draft.scopeId);
    const currentHead = headMap.get(mapKey);
    if (currentHead === undefined) {
      throw new M06AuditUnavailableError("Audit chain head absent during event construction");
    }
    const sequence = currentHead.lastSequence + 1;
    const priorEventFingerprint = currentHead.lastEventFingerprintOrNull;
    const preimage = {
      scopeKind: draft.scopeKind,
      scopeId: draft.scopeId,
      sequence,
      priorEventFingerprint,
      eventType: draft.eventType,
      actorPrincipalIdOrSystem: draft.actorPrincipalIdOrSystem,
      sessionIdOrNull: draft.sessionIdOrNull,
      requestId: draft.requestId,
      subjectType: draft.subjectType,
      subjectId: draft.subjectId,
      occurredAt: draft.occurredAt,
      safeMetadata: draft.safeMetadata,
    } as Parameters<typeof computeAuditEventId>[0];

    const eventId = computeAuditEventId(preimage);
    const withId = {
      ...preimage,
      eventId,
    } as Parameters<typeof computeAuditEventRecordFingerprint>[0];
    const recordFingerprint = computeAuditEventRecordFingerprint(withId);
    const validated = AuditEventV1Schema.parse({
      ...withId,
      recordFingerprint,
    });
    builtEvents.push(validated);

    const nextHead = AuditChainHeadV1Schema.parse({
      scopeKind: draft.scopeKind,
      scopeId: draft.scopeId,
      lastSequence: sequence,
      lastEventIdOrNull: eventId,
      lastEventFingerprintOrNull: recordFingerprint,
    });
    headMap.set(mapKey, nextHead);
  }

  const updatedHeads = sortedScopes.map((scope) => {
    const head = headMap.get(scopeMapKey(scope.scopeKind, scope.scopeId));
    if (head === undefined) {
      throw new M06AuditUnavailableError("Missing updated audit chain head");
    }
    return head;
  });

  try {
    await auditStore.appendEvents(tx, builtEvents, updatedHeads);
  } catch {
    throw new M06AuditUnavailableError("Failed to append canonical audit events");
  }

  return builtEvents;
}

export interface M06BootstrapEnvInputV1 {
  readonly bootstrapIssuer: string | undefined;
  readonly bootstrapSubject: string | undefined;
  readonly bootstrapNonce: string | undefined;
}

export interface M06BootstrapConfigV1 {
  readonly issuer: string;
  readonly subject: string;
  readonly nonceSha256: string;
}

export type M06BootstrapStartupValidationResultV1 =
  | {
      readonly ok: true;
      readonly mode: "ALREADY_BOOTSTRAPPED";
      readonly configOrNull: null;
    }
  | {
      readonly ok: true;
      readonly mode: "BOOTSTRAP_REQUIRED";
      readonly configOrNull: M06BootstrapConfigV1;
    }
  | {
      readonly ok: false;
      readonly code: "BOOTSTRAP_CONFIGURATION_INVALID";
      readonly reason: string;
    };

const hex256Pattern = /^[0-9a-fA-F]{64}$/u;
const base64Url256Pattern = /^[A-Za-z0-9_-]{43}$/u;

export function isValid256BitBootstrapNonce(rawNonce: string): boolean {
  if (hex256Pattern.test(rawNonce)) {
    return true;
  }
  if (base64Url256Pattern.test(rawNonce)) {
    return Buffer.from(rawNonce, "base64url").byteLength === 32;
  }
  return false;
}

export function validateBootstrapStartupConfig(input: {
  readonly env: M06BootstrapEnvInputV1;
  readonly hasActiveGlobalAdmin: boolean;
  readonly bootstrapCompleted: boolean;
}): M06BootstrapStartupValidationResultV1 {
  const issuer = input.env.bootstrapIssuer?.trim() ?? "";
  const subject = input.env.bootstrapSubject?.trim() ?? "";
  const nonce = input.env.bootstrapNonce?.trim() ?? "";
  const anyProvided = issuer.length > 0 || subject.length > 0 || nonce.length > 0;

  if (input.bootstrapCompleted || input.hasActiveGlobalAdmin) {
    if (anyProvided) {
      return {
        ok: false,
        code: "BOOTSTRAP_CONFIGURATION_INVALID",
        reason: "Bootstrap configuration must be cleared after initial bootstrap completes",
      };
    }
    return {
      ok: true,
      mode: "ALREADY_BOOTSTRAPPED",
      configOrNull: null,
    };
  }

  if (issuer.length === 0 || subject.length === 0 || nonce.length === 0) {
    return {
      ok: false,
      code: "BOOTSTRAP_CONFIGURATION_INVALID",
      reason:
        "Non-bootstrapped startup requires M06_BOOTSTRAP_ISSUER, M06_BOOTSTRAP_SUBJECT, and 256-bit M06_BOOTSTRAP_NONCE",
    };
  }

  if (!M06IssuerSchema.safeParse(issuer).success) {
    return {
      ok: false,
      code: "BOOTSTRAP_CONFIGURATION_INVALID",
      reason: "M06_BOOTSTRAP_ISSUER is invalid",
    };
  }

  if (!M06SubjectSchema.safeParse(subject).success) {
    return {
      ok: false,
      code: "BOOTSTRAP_CONFIGURATION_INVALID",
      reason: "M06_BOOTSTRAP_SUBJECT is invalid",
    };
  }

  if (!isValid256BitBootstrapNonce(nonce)) {
    return {
      ok: false,
      code: "BOOTSTRAP_CONFIGURATION_INVALID",
      reason: "M06_BOOTSTRAP_NONCE must be a 256-bit secret (64 hex or 43 base64url characters)",
    };
  }

  return {
    ok: true,
    mode: "BOOTSTRAP_REQUIRED",
    configOrNull: Object.freeze({
      issuer,
      subject,
      nonceSha256: sha256HexM06(nonce),
    }),
  };
}

export class SingleUseBootstrapNonceGuardV1 {
  readonly #expectedNonceSha256: string;
  #consumed = false;

  public constructor(expectedNonceSha256: string) {
    this.#expectedNonceSha256 = expectedNonceSha256;
  }

  public get isConsumed(): boolean {
    return this.#consumed;
  }

  public verify(presentedNonce: string): boolean {
    if (this.#consumed || presentedNonce.length === 0) {
      return false;
    }
    return constantTimeEqualSha256Hex(sha256HexM06(presentedNonce), this.#expectedNonceSha256);
  }

  public revoke(): void {
    this.#consumed = true;
  }
}

export interface M06BootstrapExecutionInputV1 {
  readonly txPort: M06TransactionPortV1;
  readonly authStore: M06AuthStorePortV1;
  readonly auditStore: M06AuditStorePortV1;
  readonly bootstrapConfig: M06BootstrapConfigV1;
  readonly nonceGuard?: SingleUseBootstrapNonceGuardV1;
  readonly preAuthTransaction: PreAuthTransactionV1;
  readonly presentedBootstrapNonce: string;
  readonly presentedBootstrapCsrfToken: string;
  readonly requestId: string;
  readonly upstreamExpiresAt: string;
}

export type M06BootstrapExecutionResultV1 =
  | {
      readonly kind: "COMPLETED";
      readonly principal: PrincipalRecordV1;
      readonly invitation: InvitationGrantV1;
      readonly roleAssignment: RoleAssignmentV1;
      readonly session: SessionRecordV1;
      readonly rawSessionToken: string;
      readonly rawCsrfToken: string;
      readonly maxAgeSeconds: number;
      readonly authSetVersion: number;
    }
  | {
      readonly kind: "REJECTED";
      readonly code: M06AuthenticationErrorCode | "CSRF_INVALID";
    }
  | {
      readonly kind: "FAILED";
      readonly code: "AUDIT_UNAVAILABLE" | "PERSISTENCE_UNAVAILABLE";
    };

class BootstrapRollbackSignal extends Error {
  public readonly result: Extract<M06BootstrapExecutionResultV1, { readonly kind: "REJECTED" }>;

  public constructor(
    result: Extract<M06BootstrapExecutionResultV1, { readonly kind: "REJECTED" }>,
  ) {
    super(result.code);
    this.name = "BootstrapRollbackSignal";
    this.result = result;
  }
}

export async function executeBootstrap(
  input: M06BootstrapExecutionInputV1,
): Promise<M06BootstrapExecutionResultV1> {
  const { preAuthTransaction, bootstrapConfig } = input;
  if (
    preAuthTransaction.kind !== "BOOTSTRAP_CONFIRM" ||
    preAuthTransaction.bootstrapCsrfHashOrNull === null ||
    preAuthTransaction.verifiedSubjectOrNull === null ||
    preAuthTransaction.verifiedAssuranceOrNull === null
  ) {
    return { kind: "REJECTED", code: "AUTH_INVALID" };
  }

  if (
    input.presentedBootstrapCsrfToken.length === 0 ||
    !constantTimeEqualSha256Hex(
      sha256HexM06(input.presentedBootstrapCsrfToken),
      preAuthTransaction.bootstrapCsrfHashOrNull,
    )
  ) {
    return { kind: "REJECTED", code: "CSRF_INVALID" };
  }

  if (input.nonceGuard !== undefined) {
    if (input.nonceGuard.isConsumed) {
      return { kind: "REJECTED", code: "BOOTSTRAP_ALREADY_COMPLETED" };
    }
    if (!input.nonceGuard.verify(input.presentedBootstrapNonce)) {
      return { kind: "REJECTED", code: "AUTH_INVALID" };
    }
  } else if (
    input.presentedBootstrapNonce.length === 0 ||
    !constantTimeEqualSha256Hex(
      sha256HexM06(input.presentedBootstrapNonce),
      bootstrapConfig.nonceSha256,
    )
  ) {
    return { kind: "REJECTED", code: "AUTH_INVALID" };
  }

  if (
    preAuthTransaction.issuer !== bootstrapConfig.issuer ||
    preAuthTransaction.verifiedSubjectOrNull !== bootstrapConfig.subject
  ) {
    return { kind: "REJECTED", code: "AUTH_INVALID" };
  }

  const verifiedSubject = preAuthTransaction.verifiedSubjectOrNull;
  const verifiedAssurance = preAuthTransaction.verifiedAssuranceOrNull;

  try {
    const completed = await input.txPort.withSerializableTransaction(async (tx) => {
      const dbNow = new Date(tx.dbNowIso);
      if (Date.parse(preAuthTransaction.expiresAt) <= dbNow.getTime()) {
        throw new BootstrapRollbackSignal({ kind: "REJECTED", code: "AUTH_EXPIRED" });
      }
      if (!isMfaAssuranceFresh(verifiedAssurance, dbNow)) {
        throw new BootstrapRollbackSignal({ kind: "REJECTED", code: "MFA_ASSURANCE_REQUIRED" });
      }

      const upstreamExpiresDate = new Date(input.upstreamExpiresAt);
      if (
        !Number.isFinite(upstreamExpiresDate.getTime()) ||
        upstreamExpiresDate.getTime() <= dbNow.getTime()
      ) {
        throw new BootstrapRollbackSignal({ kind: "REJECTED", code: "AUTH_EXPIRED" });
      }

      // Lock order step 1: singleton global_auth_guard.
      const guard = await input.authStore.lockGlobalAuthGuard(tx);
      if (guard.bootstrapCompleted) {
        throw new BootstrapRollbackSignal({
          kind: "REJECTED",
          code: "BOOTSTRAP_ALREADY_COMPLETED",
        });
      }

      const counts = await input.authStore.countAllAuthRecordsForBootstrap(tx);
      if (counts.principals > 0 || counts.invitations > 0 || counts.roleAssignments > 0) {
        throw new BootstrapRollbackSignal({
          kind: "REJECTED",
          code: "BOOTSTRAP_ALREADY_COMPLETED",
        });
      }

      const principalId = generateOpaqueId("pri_");
      const invitationId = generateOpaqueId("inv_");
      const invitationTransitionId = generateOpaqueId("atr_");
      const assignmentId = generateOpaqueId("ras_");
      const nextAuthSetVersion = guard.authSetVersion + 1;

      const invitationExpiresAt = new Date(
        dbNow.getTime() + M06_LIMITS.preAuthTtlSeconds * 1000,
      ).toISOString();

      const invitationBody = {
        schemaVersion: "M06_INVITATION_GRANT_V1" as const,
        invitationId,
        issuer: bootstrapConfig.issuer,
        subject: verifiedSubject,
        expiresAt: invitationExpiresAt,
        isBootstrap: true,
        reason: "Initial M06 system bootstrap",
        createdByPrincipalIdOrSystem: "SYSTEM" as const,
        createdAt: tx.dbNowIso,
      };
      const invitation: InvitationGrantV1 = InvitationGrantV1Schema.parse({
        ...invitationBody,
        recordFingerprint: computeInvitationGrantFingerprint(invitationBody),
      });

      const principal: PrincipalRecordV1 = PrincipalRecordV1Schema.parse({
        schemaVersion: "M06_PRINCIPAL_V1",
        principalId,
        issuer: bootstrapConfig.issuer,
        subject: verifiedSubject,
        firstInvitationId: invitationId,
        status: "ACTIVE",
        roleAssignmentsVersion: 1,
        createdAt: tx.dbNowIso,
        updatedAt: tx.dbNowIso,
      });

      const consumeTransitionBody = {
        schemaVersion: "M06_AUTH_TRANSITION_V1" as const,
        transitionId: invitationTransitionId,
        targetKind: "INVITATION" as const,
        targetId: invitationId,
        transitionKind: "CONSUMED" as const,
        reason: "Consumed by initial M06 system bootstrap",
        actorPrincipalIdOrSystem: "SYSTEM" as const,
        relatedReviewIdOrNull: null,
        relatedSnapshotIdOrNull: null,
        occurredAt: tx.dbNowIso,
      };
      const consumeTransition: AuthTransitionV1 = AuthTransitionV1Schema.parse({
        ...consumeTransitionBody,
        recordFingerprint: computeAuthTransitionFingerprint(consumeTransitionBody),
      });

      const roleAssignmentBody = {
        schemaVersion: "M06_ROLE_ASSIGNMENT_V1" as const,
        assignmentId,
        principalId,
        role: "ADMIN" as const,
        scopeKind: "GLOBAL" as const,
        resourceIdentityIdOrNull: null,
        reason: "Initial M06 system bootstrap global Admin",
        grantedByPrincipalIdOrSystem: "SYSTEM" as const,
        grantedAt: tx.dbNowIso,
      };
      const roleAssignment: RoleAssignmentV1 = RoleAssignmentV1Schema.parse({
        ...roleAssignmentBody,
        recordFingerprint: computeRoleAssignmentFingerprint(roleAssignmentBody),
      });

      const createdSession = createSessionRecord({
        principal,
        authTime: dbNow,
        upstreamExpiresAt: upstreamExpiresDate,
        assurance: verifiedAssurance,
        now: dbNow,
      });

      await input.authStore.insertInvitation(tx, invitation);
      await input.authStore.insertPrincipal(tx, principal);
      await input.authStore.insertAuthTransition(tx, consumeTransition);
      await input.authStore.insertRoleAssignment(tx, roleAssignment);
      await input.authStore.insertSession(tx, createdSession.session);
      await input.authStore.updateGlobalAuthGuard(tx, guard.authSetVersion, {
        id: "global-auth",
        authSetVersion: nextAuthSetVersion,
        bootstrapCompleted: true,
      });

      // Initialize PRINCIPAL audit head under global_auth_guard before appending events (§10, §12).
      await input.auditStore.initializeHead(tx, "PRINCIPAL", principalId);

      const drafts: readonly M06AuditEventDraftV1[] = [
        {
          scopeKind: "GLOBAL_AUTH",
          scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
          eventType: "INVITATION_CREATED",
          actorPrincipalIdOrSystem: "SYSTEM",
          sessionIdOrNull: null,
          requestId: input.requestId,
          subjectType: "INVITATION",
          subjectId: invitationId,
          occurredAt: tx.dbNowIso,
          safeMetadata: {
            invitationId,
            authSetVersion: nextAuthSetVersion,
            expiresAt: invitationExpiresAt,
            isBootstrap: true,
          },
        },
        {
          scopeKind: "GLOBAL_AUTH",
          scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
          eventType: "INVITATION_CONSUMED",
          actorPrincipalIdOrSystem: "SYSTEM",
          sessionIdOrNull: null,
          requestId: input.requestId,
          subjectType: "INVITATION",
          subjectId: invitationId,
          occurredAt: tx.dbNowIso,
          safeMetadata: {
            invitationId,
            transitionId: invitationTransitionId,
            principalId,
            authSetVersion: nextAuthSetVersion,
          },
        },
        {
          scopeKind: "GLOBAL_AUTH",
          scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
          eventType: "ROLE_ASSIGNED",
          actorPrincipalIdOrSystem: "SYSTEM",
          sessionIdOrNull: null,
          requestId: input.requestId,
          subjectType: "ROLE_ASSIGNMENT",
          subjectId: assignmentId,
          occurredAt: tx.dbNowIso,
          safeMetadata: {
            assignmentId,
            targetPrincipalId: principalId,
            role: "ADMIN",
            scopeKind: "GLOBAL",
            resourceIdentityIdOrNull: null,
            authSetVersion: nextAuthSetVersion,
            targetRoleAssignmentsVersion: principal.roleAssignmentsVersion,
          },
        },
        {
          scopeKind: "GLOBAL_AUTH",
          scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
          eventType: "BOOTSTRAP_COMPLETED",
          actorPrincipalIdOrSystem: "SYSTEM",
          sessionIdOrNull: null,
          requestId: input.requestId,
          subjectType: "GLOBAL_AUTH",
          subjectId: M06_GLOBAL_AUTH_SCOPE_ID,
          occurredAt: tx.dbNowIso,
          safeMetadata: {
            authSetVersion: nextAuthSetVersion,
            principalId,
            invitationId,
            assignmentId,
            roleAssignmentsVersion: principal.roleAssignmentsVersion,
          },
        },
        {
          scopeKind: "PRINCIPAL",
          scopeId: principalId,
          eventType: "BOOTSTRAP_COMPLETED",
          actorPrincipalIdOrSystem: "SYSTEM",
          sessionIdOrNull: null,
          requestId: input.requestId,
          subjectType: "PRINCIPAL",
          subjectId: principalId,
          occurredAt: tx.dbNowIso,
          safeMetadata: {
            authSetVersion: nextAuthSetVersion,
            principalId,
            invitationId,
            assignmentId,
            roleAssignmentsVersion: principal.roleAssignmentsVersion,
          },
        },
        {
          scopeKind: "PRINCIPAL",
          scopeId: principalId,
          eventType: "ROLE_ASSIGNED",
          actorPrincipalIdOrSystem: "SYSTEM",
          sessionIdOrNull: null,
          requestId: input.requestId,
          subjectType: "ROLE_ASSIGNMENT",
          subjectId: assignmentId,
          occurredAt: tx.dbNowIso,
          safeMetadata: {
            assignmentId,
            targetPrincipalId: principalId,
            role: "ADMIN",
            scopeKind: "GLOBAL",
            resourceIdentityIdOrNull: null,
            authSetVersion: nextAuthSetVersion,
            targetRoleAssignmentsVersion: principal.roleAssignmentsVersion,
          },
        },
        {
          scopeKind: "PRINCIPAL",
          scopeId: principalId,
          eventType: "SESSION_AUTHENTICATED",
          actorPrincipalIdOrSystem: principalId,
          sessionIdOrNull: createdSession.session.sessionId,
          requestId: input.requestId,
          subjectType: "SESSION",
          subjectId: createdSession.session.sessionId,
          occurredAt: tx.dbNowIso,
          safeMetadata: {
            sessionId: createdSession.session.sessionId,
            principalId,
            roleAssignmentsVersion: principal.roleAssignmentsVersion,
            assuranceLevel: verifiedAssurance.level,
            isFirstSignIn: true,
          },
        },
      ];

      await appendScopedAuditEventsInTx(tx, input.auditStore, drafts);

      return {
        kind: "COMPLETED" as const,
        principal,
        invitation,
        roleAssignment,
        session: createdSession.session,
        rawSessionToken: createdSession.rawSessionToken,
        rawCsrfToken: createdSession.rawCsrfToken,
        maxAgeSeconds: createdSession.maxAgeSeconds,
        authSetVersion: nextAuthSetVersion,
      };
    });

    // Revoke in-memory one-time nonce immediately after atomic commit.
    input.nonceGuard?.revoke();
    return completed;
  } catch (error) {
    if (error instanceof BootstrapRollbackSignal) {
      if (error.result.code === "BOOTSTRAP_ALREADY_COMPLETED") {
        input.nonceGuard?.revoke();
      }
      return error.result;
    }
    if (error instanceof M06AuditUnavailableError) {
      return { kind: "FAILED", code: "AUDIT_UNAVAILABLE" };
    }
    return { kind: "FAILED", code: "PERSISTENCE_UNAVAILABLE" };
  }
}
