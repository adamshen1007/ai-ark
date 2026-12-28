import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  computeAuthTransitionFingerprint,
  computeDelegationGrantFingerprint,
  computeRoleAssignmentFingerprint,
  M06_CAPABILITIES,
  M06_GLOBAL_AUTH_SCOPE_ID,
  M06_LIMITS,
  M06_ROLES,
  type AuditChainHeadV1,
  type AuditEventV1,
  type AuthenticatedPrincipalV1,
  type AuthTransitionV1,
  type DelegationGrantV1,
  type GlobalAuthGuardV1,
  type InvitationGrantV1,
  type M06AuditScopeKeyV1,
  type M06AuditScopeKind,
  type M06AuditStorePortV1,
  type M06AuthStorePortV1,
  type M06AuthTransitionTargetKind,
  type M06Capability,
  type M06IdempotencyRecordV1,
  type M06IdempotencyTupleV1,
  type M06Role,
  type M06SerializableTxContextV1,
  type M06SessionRevokeReason,
  type M06TransactionPortV1,
  type PreAuthTransactionV1,
  type PrincipalRecordV1,
  type RoleAssignmentV1,
  type SessionRecordV1,
} from "@ai-ark/contracts";

import * as securityBarrel from "./index.js";
import {
  applyM06SecurityHeaders,
  checkRawBodyByteLimit,
  completeAuthenticatedSignIn,
  computeEffectiveCapabilitiesForResource,
  computeSessionExpiry,
  constantTimeEqualSha256Hex,
  constantTimeEqualUtf8,
  createBootstrapConfirmPreAuthTransaction,
  createLoopbackTestCookieConfig,
  createOidcPreAuthTransaction,
  createProductionCookieConfig,
  createSessionRecord,
  evaluateAuthorization,
  executeBootstrap,
  generate256BitTokenBase64Url,
  generate256BitTokenHex,
  generateOpaqueId,
  generatePkcePair,
  getSingleCookieValue,
  hasForbiddenCorsHeaders,
  isMfaAssuranceFresh,
  logoutSession,
  M06_CONTENT_SECURITY_POLICY,
  M06_PROD_PREAUTH_COOKIE_NAME,
  M06_PROD_SESSION_COOKIE_NAME,
  M06_ROLE_CAPABILITIES,
  M06_TEST_PREAUTH_COOKIE_NAME,
  M06_TEST_SESSION_COOKIE_NAME,
  M06AdminServiceV1,
  parseReturnTarget,
  revokeSessionRecord,
  sealPkceVerifier,
  serializeClearPreAuthCookie,
  serializeClearSessionCookie,
  serializePreAuthCookie,
  serializeSessionCookie,
  signPreAuthHandle,
  SingleUseBootstrapNonceGuardV1,
  touchSession,
  unsealPkceVerifier,
  validateBootstrapPostRequest,
  validateBootstrapStartupConfig,
  validateCookieConfig,
  validateOidcCallbackQueryParams,
  validatePostSessionMutationRequest,
  verifyExactOrigin,
  verifyPreAuthHandle,
  verifySession,
  verifySessionCsrfToken,
  type M06IdempotencyStoreSubsetV1,
} from "./index.js";
import { createSignedTestAssertion, TestAuthenticatorV1 } from "./test-authenticator.js";

const ISSUER = "https://idp.example.test";
const RESOURCE_A = "res_identity_alpha_001";
const RESOURCE_B = "res_identity_beta_002";
const REVIEW_1 = "rev_11111111111111111111111111111111";
const REVIEW_2 = "rev_22222222222222222222222222222222";
const BASE_NOW = new Date("2026-12-26T12:00:00.000Z");

function makePrincipal(overrides?: Partial<AuthenticatedPrincipalV1>): AuthenticatedPrincipalV1 {
  return {
    principalId: "pri_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    issuer: ISSUER,
    subject: "user-1",
    sessionId: "ses_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    authTime: "2026-12-26T11:55:00.000Z",
    expiresAt: "2026-12-26T19:55:00.000Z",
    assurance: {
      level: "MFA",
      acrOrNull: "urn:mfa:webauthn",
      amr: ["pwd", "hwk"],
      mfaVerifiedAtOrNull: "2026-12-26T11:55:00.000Z",
    },
    firstInvitationId: "inv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    roleAssignmentsVersion: 1,
    ...overrides,
  };
}

function makeRoleAssignment(input: {
  readonly assignmentId?: string;
  readonly principalId: string;
  readonly role: M06Role;
  readonly scopeKind: "GLOBAL" | "RESOURCE";
  readonly resourceIdentityIdOrNull: string | null;
  readonly grantedBy?: string;
}): RoleAssignmentV1 {
  const body = {
    schemaVersion: "M06_ROLE_ASSIGNMENT_V1" as const,
    assignmentId: input.assignmentId ?? generateOpaqueId("ras_"),
    principalId: input.principalId,
    role: input.role,
    scopeKind: input.scopeKind,
    resourceIdentityIdOrNull: input.resourceIdentityIdOrNull,
    reason: "Unit test role assignment",
    grantedByPrincipalIdOrSystem: input.grantedBy ?? ("SYSTEM" as const),
    grantedAt: "2026-12-26T11:00:00.000Z",
  };
  return { ...body, recordFingerprint: computeRoleAssignmentFingerprint(body) };
}

function makeDelegation(input: {
  readonly delegationId?: string;
  readonly principalId: string;
  readonly delegationKind: "TECHNICAL_APPROVAL_DELEGATION" | "SOFT_BLOCKER_OVERRIDE_DELEGATION";
  readonly resourceIdentityId: string;
  readonly reviewId: string;
  readonly blockerCodeOrNull:
    | "NONMATERIAL_CREATOR_CLARIFICATION"
    | "NONMATERIAL_SOURCE_BYTES_UNAVAILABLE"
    | "ADVISORY_ACQUISITION_WARNING"
    | null;
  readonly grantedByPrincipalId: string;
  readonly grantedAt?: string;
  readonly expiresAt?: string;
}): DelegationGrantV1 {
  const body = {
    schemaVersion: "M06_DELEGATION_GRANT_V1" as const,
    delegationId: input.delegationId ?? generateOpaqueId("del_"),
    principalId: input.principalId,
    delegationKind: input.delegationKind,
    resourceIdentityId: input.resourceIdentityId,
    reviewId: input.reviewId,
    blockerCodeOrNull: input.blockerCodeOrNull,
    reason: "Unit test delegation",
    grantedByPrincipalId: input.grantedByPrincipalId,
    grantedAt: input.grantedAt ?? "2026-12-26T11:00:00.000Z",
    expiresAt: input.expiresAt ?? "2026-12-26T20:00:00.000Z",
  };
  return { ...body, recordFingerprint: computeDelegationGrantFingerprint(body) };
}

// ---------------------------------------------------------------------------
// In-memory transactional store for bootstrap & admin-service unit tests
// ---------------------------------------------------------------------------

interface InMemoryState {
  guard: GlobalAuthGuardV1;
  principals: Map<string, PrincipalRecordV1>;
  invitations: Map<string, InvitationGrantV1>;
  roleAssignments: Map<string, RoleAssignmentV1>;
  delegations: Map<string, DelegationGrantV1>;
  authTransitions: AuthTransitionV1[];
  sessions: Map<string, SessionRecordV1>;
  preAuths: Map<string, PreAuthTransactionV1>;
  auditHeads: Map<string, AuditChainHeadV1>;
  auditEvents: AuditEventV1[];
  idempotencyRecords: Map<string, M06IdempotencyRecordV1>;
}

function cloneState(state: InMemoryState): InMemoryState {
  return {
    guard: { ...state.guard },
    principals: new Map([...state.principals.entries()].map(([k, v]) => [k, { ...v }])),
    invitations: new Map([...state.invitations.entries()].map(([k, v]) => [k, { ...v }])),
    roleAssignments: new Map([...state.roleAssignments.entries()].map(([k, v]) => [k, { ...v }])),
    delegations: new Map([...state.delegations.entries()].map(([k, v]) => [k, { ...v }])),
    authTransitions: state.authTransitions.map((t) => ({ ...t })),
    sessions: new Map([...state.sessions.entries()].map(([k, v]) => [k, { ...v }])),
    preAuths: new Map([...state.preAuths.entries()].map(([k, v]) => [k, { ...v }])),
    auditHeads: new Map([...state.auditHeads.entries()].map(([k, v]) => [k, { ...v }])),
    auditEvents: state.auditEvents.map((e) => ({ ...e })),
    idempotencyRecords: new Map(
      [...state.idempotencyRecords.entries()].map(([k, v]) => [k, { ...v }]),
    ),
  };
}

class InMemoryM06Stores
  implements
    M06TransactionPortV1,
    M06AuthStorePortV1,
    M06AuditStorePortV1,
    M06IdempotencyStoreSubsetV1
{
  public state: InMemoryState;
  public dbNowIso = "2026-12-26T12:00:00.000Z";
  public failAuditAppend = false;

  public constructor() {
    this.state = {
      guard: { id: "global-auth", authSetVersion: 1, bootstrapCompleted: false },
      principals: new Map(),
      invitations: new Map(),
      roleAssignments: new Map(),
      delegations: new Map(),
      authTransitions: [],
      sessions: new Map(),
      preAuths: new Map(),
      auditHeads: new Map([
        [
          `GLOBAL_AUTH:${M06_GLOBAL_AUTH_SCOPE_ID}`,
          {
            scopeKind: "GLOBAL_AUTH",
            scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
            lastSequence: 0,
            lastEventIdOrNull: null,
            lastEventFingerprintOrNull: null,
          },
        ],
      ]),
      auditEvents: [],
      idempotencyRecords: new Map(),
    };
  }

  public async withSerializableTransaction<T>(
    work: (tx: M06SerializableTxContextV1) => Promise<T>,
  ): Promise<T> {
    const snapshot = cloneState(this.state);
    const tx: M06SerializableTxContextV1 = {
      txId: generateOpaqueId("tx_"),
      attempt: 1,
      dbNowIso: this.dbNowIso,
    };
    try {
      return await work(tx);
    } catch (error) {
      this.state = snapshot;
      throw error;
    }
  }

  // Audit store
  public initializeHead(
    _tx: M06SerializableTxContextV1,
    scopeKind: M06AuditScopeKind,
    scopeId: string,
  ): Promise<{ readonly head: AuditChainHeadV1; readonly created: boolean }> {
    const key = `${scopeKind}:${scopeId}`;
    const existing = this.state.auditHeads.get(key);
    if (existing !== undefined) {
      return Promise.resolve({ head: existing, created: false });
    }
    const head: AuditChainHeadV1 = {
      scopeKind,
      scopeId,
      lastSequence: 0,
      lastEventIdOrNull: null,
      lastEventFingerprintOrNull: null,
    };
    this.state.auditHeads.set(key, head);
    return Promise.resolve({ head, created: true });
  }

  public lockHeadsInOrder(
    _tx: M06SerializableTxContextV1,
    scopes: readonly M06AuditScopeKeyV1[],
  ): Promise<readonly AuditChainHeadV1[]> {
    const results: AuditChainHeadV1[] = [];
    for (const scope of scopes) {
      const head = this.state.auditHeads.get(`${scope.scopeKind}:${scope.scopeId}`);
      if (head !== undefined) {
        results.push({ ...head });
      }
    }
    return Promise.resolve(results);
  }

  public appendEvents(
    _tx: M06SerializableTxContextV1,
    events: readonly AuditEventV1[],
    updatedHeads: readonly AuditChainHeadV1[],
  ): Promise<void> {
    if (this.failAuditAppend) {
      return Promise.reject(new Error("simulated audit failure"));
    }
    for (const event of events) {
      this.state.auditEvents.push(event);
    }
    for (const head of updatedHeads) {
      this.state.auditHeads.set(`${head.scopeKind}:${head.scopeId}`, head);
    }
    return Promise.resolve();
  }

  public readHead(
    _txOrNull: M06SerializableTxContextV1 | null,
    scopeKind: M06AuditScopeKind,
    scopeId: string,
  ): Promise<AuditChainHeadV1 | undefined> {
    return Promise.resolve(this.state.auditHeads.get(`${scopeKind}:${scopeId}`));
  }

  public readChain(
    scopeKind: M06AuditScopeKind,
    scopeId: string,
  ): Promise<readonly AuditEventV1[]> {
    return Promise.resolve(
      this.state.auditEvents.filter(
        (event) => event.scopeKind === scopeKind && event.scopeId === scopeId,
      ),
    );
  }

  // Auth store
  public lockGlobalAuthGuard(): Promise<GlobalAuthGuardV1> {
    return Promise.resolve({ ...this.state.guard });
  }

  public updateGlobalAuthGuard(
    _tx: M06SerializableTxContextV1,
    expectedAuthSetVersion: number,
    next: GlobalAuthGuardV1,
  ): Promise<GlobalAuthGuardV1> {
    if (this.state.guard.authSetVersion !== expectedAuthSetVersion) {
      return Promise.reject(new Error("guard CAS mismatch"));
    }
    this.state.guard = { ...next };
    return Promise.resolve({ ...next });
  }

  public lockPrincipalsAndSessionsInOrder(
    _tx: M06SerializableTxContextV1,
    principalIds: readonly string[],
    sessionIds: readonly string[],
  ): Promise<{
    readonly principals: readonly PrincipalRecordV1[];
    readonly sessions: readonly SessionRecordV1[];
  }> {
    const principals = principalIds
      .map((id) => this.state.principals.get(id))
      .filter((entry): entry is PrincipalRecordV1 => entry !== undefined);
    const sessions = sessionIds
      .map((id) => this.state.sessions.get(id))
      .filter((entry): entry is SessionRecordV1 => entry !== undefined);
    return Promise.resolve({ principals, sessions });
  }

  public findPrincipalByIssuerSubject(
    _txOrNull: M06SerializableTxContextV1 | null,
    issuer: string,
    subject: string,
  ): Promise<PrincipalRecordV1 | undefined> {
    return Promise.resolve(
      [...this.state.principals.values()].find((p) => p.issuer === issuer && p.subject === subject),
    );
  }

  public findPrincipalById(
    _txOrNull: M06SerializableTxContextV1 | null,
    principalId: string,
  ): Promise<PrincipalRecordV1 | undefined> {
    return Promise.resolve(this.state.principals.get(principalId));
  }

  public insertPrincipal(
    _tx: M06SerializableTxContextV1,
    principal: PrincipalRecordV1,
  ): Promise<void> {
    this.state.principals.set(principal.principalId, principal);
    return Promise.resolve();
  }

  public updatePrincipal(
    _tx: M06SerializableTxContextV1,
    expectedRoleAssignmentsVersion: number,
    next: PrincipalRecordV1,
  ): Promise<void> {
    const existing = this.state.principals.get(next.principalId);
    if (existing?.roleAssignmentsVersion !== expectedRoleAssignmentsVersion) {
      return Promise.reject(new Error("principal CAS mismatch"));
    }
    this.state.principals.set(next.principalId, next);
    return Promise.resolve();
  }

  public countAllAuthRecordsForBootstrap(): Promise<{
    readonly principals: number;
    readonly invitations: number;
    readonly roleAssignments: number;
  }> {
    return Promise.resolve({
      principals: this.state.principals.size,
      invitations: this.state.invitations.size,
      roleAssignments: this.state.roleAssignments.size,
    });
  }

  public insertInvitation(
    _tx: M06SerializableTxContextV1,
    invitation: InvitationGrantV1,
  ): Promise<void> {
    this.state.invitations.set(invitation.invitationId, invitation);
    return Promise.resolve();
  }

  public findInvitationById(
    _txOrNull: M06SerializableTxContextV1 | null,
    invitationId: string,
  ): Promise<InvitationGrantV1 | undefined> {
    return Promise.resolve(this.state.invitations.get(invitationId));
  }

  public listInvitationsForIssuerSubject(
    _tx: M06SerializableTxContextV1,
    issuer: string,
    subject: string,
  ): Promise<readonly InvitationGrantV1[]> {
    return Promise.resolve(
      [...this.state.invitations.values()].filter(
        (inv) => inv.issuer === issuer && inv.subject === subject,
      ),
    );
  }

  public insertRoleAssignment(
    _tx: M06SerializableTxContextV1,
    assignment: RoleAssignmentV1,
  ): Promise<void> {
    this.state.roleAssignments.set(assignment.assignmentId, assignment);
    return Promise.resolve();
  }

  public listRoleAssignmentsForPrincipal(
    _txOrNull: M06SerializableTxContextV1 | null,
    principalId: string,
  ): Promise<readonly RoleAssignmentV1[]> {
    return Promise.resolve(
      [...this.state.roleAssignments.values()].filter((r) => r.principalId === principalId),
    );
  }

  public listAllGlobalAdminAssignments(): Promise<readonly RoleAssignmentV1[]> {
    return Promise.resolve(
      [...this.state.roleAssignments.values()].filter(
        (r) => r.role === "ADMIN" && r.scopeKind === "GLOBAL",
      ),
    );
  }

  public insertDelegation(
    _tx: M06SerializableTxContextV1,
    delegation: DelegationGrantV1,
  ): Promise<void> {
    this.state.delegations.set(delegation.delegationId, delegation);
    return Promise.resolve();
  }

  public findDelegationById(
    _txOrNull: M06SerializableTxContextV1 | null,
    delegationId: string,
  ): Promise<DelegationGrantV1 | undefined> {
    return Promise.resolve(this.state.delegations.get(delegationId));
  }

  public listDelegationsForPrincipalReview(
    _txOrNull: M06SerializableTxContextV1 | null,
    principalId: string,
    reviewId: string,
  ): Promise<readonly DelegationGrantV1[]> {
    return Promise.resolve(
      [...this.state.delegations.values()].filter(
        (d) => d.principalId === principalId && d.reviewId === reviewId,
      ),
    );
  }

  public insertAuthTransition(
    _tx: M06SerializableTxContextV1,
    transition: AuthTransitionV1,
  ): Promise<void> {
    this.state.authTransitions.push(transition);
    return Promise.resolve();
  }

  public listAuthTransitionsForTargets(
    _txOrNull: M06SerializableTxContextV1 | null,
    targetKind: M06AuthTransitionTargetKind,
    targetIds: readonly string[],
  ): Promise<readonly AuthTransitionV1[]> {
    const idSet = new Set(targetIds);
    return Promise.resolve(
      this.state.authTransitions.filter(
        (t) => t.targetKind === targetKind && idSet.has(t.targetId),
      ),
    );
  }

  public insertSession(_tx: M06SerializableTxContextV1, session: SessionRecordV1): Promise<void> {
    this.state.sessions.set(session.sessionId, session);
    return Promise.resolve();
  }

  public findSessionByTokenSha256(
    _txOrNull: M06SerializableTxContextV1 | null,
    sessionTokenSha256: string,
  ): Promise<SessionRecordV1 | undefined> {
    return Promise.resolve(
      [...this.state.sessions.values()].find((s) => s.sessionTokenSha256 === sessionTokenSha256),
    );
  }

  public findSessionById(
    _txOrNull: M06SerializableTxContextV1 | null,
    sessionId: string,
  ): Promise<SessionRecordV1 | undefined> {
    return Promise.resolve(this.state.sessions.get(sessionId));
  }

  public updateSession(
    _tx: M06SerializableTxContextV1,
    expectedSessionVersion: number,
    next: SessionRecordV1,
  ): Promise<void> {
    const existing = this.state.sessions.get(next.sessionId);
    if (existing?.sessionVersion !== expectedSessionVersion) {
      return Promise.reject(new Error("session CAS mismatch"));
    }
    this.state.sessions.set(next.sessionId, next);
    return Promise.resolve();
  }

  public revokeAllSessionsForPrincipal(
    _tx: M06SerializableTxContextV1,
    principalId: string,
    revokedAt: string,
    reason: M06SessionRevokeReason,
  ): Promise<number> {
    let count = 0;
    for (const [id, session] of this.state.sessions.entries()) {
      if (session.principalId === principalId && session.revokedAtOrNull === null) {
        this.state.sessions.set(id, revokeSessionRecord(session, revokedAt, reason));
        count += 1;
      }
    }
    return Promise.resolve(count);
  }

  public savePreAuthTransaction(record: PreAuthTransactionV1): Promise<void> {
    this.state.preAuths.set(record.transactionId, record);
    return Promise.resolve();
  }

  public consumePreAuthTransaction(
    transactionId: string,
    consumedAt: string,
  ): Promise<PreAuthTransactionV1 | undefined> {
    const existing = this.state.preAuths.get(transactionId);
    if (existing === undefined) {
      return Promise.resolve(undefined);
    }
    if (existing.consumedAtOrNull !== null) {
      return Promise.resolve(undefined);
    }
    const updated: PreAuthTransactionV1 = { ...existing, consumedAtOrNull: consumedAt };
    this.state.preAuths.set(transactionId, updated);
    return Promise.resolve(updated);
  }

  public deletePreAuthTransaction(transactionId: string): Promise<void> {
    this.state.preAuths.delete(transactionId);
    return Promise.resolve();
  }

  // Idempotency store subset
  #idemKey(tuple: M06IdempotencyTupleV1): string {
    return `${tuple.principalId}:${tuple.commandKind}:${tuple.objectScopeKind}:${tuple.objectScopeId}:${tuple.encodedKey}`;
  }

  public findCommandIdempotencyRecord(
    _txOrNull: M06SerializableTxContextV1 | null,
    key: M06IdempotencyTupleV1,
  ): Promise<M06IdempotencyRecordV1 | undefined> {
    return Promise.resolve(this.state.idempotencyRecords.get(this.#idemKey(key)));
  }

  public insertCommandIdempotencyRecord(
    _tx: M06SerializableTxContextV1,
    record: M06IdempotencyRecordV1,
  ): Promise<"INSERTED" | "CONFLICT"> {
    const mapKey = this.#idemKey(record);
    if (this.state.idempotencyRecords.has(mapKey)) {
      return Promise.resolve("CONFLICT");
    }
    this.state.idempotencyRecords.set(mapKey, record);
    return Promise.resolve("INSERTED");
  }
}

// ===========================================================================
// 1. RBAC Matrix, Scope, SoD, MFA Freshness, and Conditional Delegation
// ===========================================================================

describe("@ai-ark/security policy (5x11 RBAC, SoD, MFA, Delegation)", () => {
  it("enforces every cell of the exact 5x11 RBAC matrix", () => {
    expect(Object.keys(M06_ROLE_CAPABILITIES)).toEqual([...M06_ROLES]);
    for (const role of M06_ROLES) {
      expect(Object.keys(M06_ROLE_CAPABILITIES[role])).toEqual([...M06_CAPABILITIES]);
    }

    const expectedDirectAllow: Record<M06Role, readonly M06Capability[]> = {
      ADMIN: [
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
      ],
      EDITOR: [
        "REVIEW_READ",
        "EVIDENCE_SUMMARY_READ",
        "SOURCE_TEXT_READ",
        "NONTECHNICAL_FIELD_DECIDE",
        "TECHNICAL_FIELD_DECIDE",
        "REVIEW_REJECT",
        "APPROVE_INTERNAL",
        "HIDE_OR_REVOKE",
      ],
      TECHNICAL_REVIEWER: [
        "REVIEW_READ",
        "EVIDENCE_SUMMARY_READ",
        "SOURCE_TEXT_READ",
        "RESTRICTED_EVIDENCE_READ",
        "TECHNICAL_FIELD_DECIDE",
        "REVIEW_REJECT",
      ],
      VALIDATION_RESEARCHER: ["REVIEW_READ", "EVIDENCE_SUMMARY_READ"],
      VIEWER: ["REVIEW_READ"],
    };

    const principal = makePrincipal();

    for (const role of M06_ROLES) {
      const assignment = makeRoleAssignment({
        principalId: principal.principalId,
        role,
        scopeKind: role === "ADMIN" ? "GLOBAL" : "RESOURCE",
        resourceIdentityIdOrNull: role === "ADMIN" ? null : RESOURCE_A,
      });

      for (const capability of M06_CAPABILITIES) {
        const isApprovedOnlyRole = role === "VALIDATION_RESEARCHER" || role === "VIEWER";
        const reviewState =
          capability === "APPROVE_INTERNAL"
            ? "READY_FOR_APPROVAL"
            : isApprovedOnlyRole
              ? "APPROVED"
              : "OPEN";
        const publicationStatus =
          capability === "HIDE_OR_REVOKE" || isApprovedOnlyRole ? "INTERNAL_APPROVED" : null;

        const decision = evaluateAuthorization({
          principal,
          activeRoles: [assignment],
          requiredCapability: capability,
          resourceIdentityIdOrNull: capability === "ROLE_MANAGE" ? null : RESOURCE_A,
          reviewIdOrNull: REVIEW_1,
          reviewStateOrNull: capability === "HIDE_OR_REVOKE" ? null : reviewState,
          publicationStatusOrNull: publicationStatus,
          now: BASE_NOW,
        });

        const shouldAllowWithoutDelegation = expectedDirectAllow[role].includes(capability);
        if (shouldAllowWithoutDelegation) {
          expect(decision.allowed, `${role} should allow ${capability}`).toBe(true);
        } else {
          expect(decision.allowed, `${role} should deny ${capability} without delegation`).toBe(
            false,
          );
          if (
            role === "TECHNICAL_REVIEWER" &&
            (capability === "APPROVE_INTERNAL" || capability === "OVERRIDE_SOFT_BLOCKER")
          ) {
            expect(decision).toEqual({ allowed: false, code: "DELEGATION_REQUIRED" });
          } else {
            expect(decision).toEqual({ allowed: false, code: "ROLE_NOT_AUTHORIZED" });
          }
        }
      }
    }
  });

  it("enforces resource scope isolation, unresolved identity denial, and global-only ROLE_MANAGE", () => {
    const principal = makePrincipal();
    const editorOnA = makeRoleAssignment({
      principalId: principal.principalId,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: RESOURCE_A,
    });
    const resourceAdminOnA = makeRoleAssignment({
      principalId: principal.principalId,
      role: "ADMIN",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: RESOURCE_A,
    });
    const globalAdmin = makeRoleAssignment({
      principalId: principal.principalId,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
    });

    // Wrong resource -> OBJECT_NOT_AUTHORIZED
    expect(
      evaluateAuthorization({
        principal,
        activeRoles: [editorOnA],
        requiredCapability: "REVIEW_READ",
        resourceIdentityIdOrNull: RESOURCE_B,
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "OBJECT_NOT_AUTHORIZED" });

    // Unresolved identity -> OBJECT_NOT_AUTHORIZED even for global ADMIN
    expect(
      evaluateAuthorization({
        principal,
        activeRoles: [globalAdmin],
        requiredCapability: "REVIEW_READ",
        resourceIdentityIdOrNull: null,
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "OBJECT_NOT_AUTHORIZED" });

    // Resource-scoped ADMIN cannot ROLE_MANAGE
    expect(
      evaluateAuthorization({
        principal,
        activeRoles: [resourceAdminOnA],
        requiredCapability: "ROLE_MANAGE",
        resourceIdentityIdOrNull: null,
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "ROLE_NOT_AUTHORIZED" });
  });

  it("enforces approved-only read restrictions for VALIDATION_RESEARCHER and VIEWER", () => {
    const principal = makePrincipal();
    const researcherRole = makeRoleAssignment({
      principalId: principal.principalId,
      role: "VALIDATION_RESEARCHER",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: RESOURCE_A,
    });
    const viewerRole = makeRoleAssignment({
      principalId: principal.principalId,
      role: "VIEWER",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: RESOURCE_A,
    });

    // Unapproved review denied with STATE_NOT_AUTHORIZED
    for (const state of ["OPEN", "READY_FOR_APPROVAL", "REJECTED", "SUPERSEDED"] as const) {
      expect(
        evaluateAuthorization({
          principal,
          activeRoles: [researcherRole],
          requiredCapability: "EVIDENCE_SUMMARY_READ",
          resourceIdentityIdOrNull: RESOURCE_A,
          reviewStateOrNull: state,
          now: BASE_NOW,
        }),
      ).toEqual({ allowed: false, code: "STATE_NOT_AUTHORIZED" });

      expect(
        evaluateAuthorization({
          principal,
          activeRoles: [viewerRole],
          requiredCapability: "REVIEW_READ",
          resourceIdentityIdOrNull: RESOURCE_A,
          reviewStateOrNull: state,
          now: BASE_NOW,
        }),
      ).toEqual({ allowed: false, code: "STATE_NOT_AUTHORIZED" });
    }

    // VIEWER never gets EVIDENCE_SUMMARY_READ even when approved
    expect(
      evaluateAuthorization({
        principal,
        activeRoles: [viewerRole],
        requiredCapability: "EVIDENCE_SUMMARY_READ",
        resourceIdentityIdOrNull: RESOURCE_A,
        reviewStateOrNull: "APPROVED",
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "ROLE_NOT_AUTHORIZED" });

    // Missing state fails closed
    expect(
      evaluateAuthorization({
        principal,
        activeRoles: [viewerRole],
        requiredCapability: "REVIEW_READ",
        resourceIdentityIdOrNull: RESOURCE_A,
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "STATE_NOT_AUTHORIZED" });

    // Terminal reviewState="APPROVED" with non-approved/null/omitted publicationStatus MUST fail closed (M06-AC-05/AC-13)
    for (const nonApprovedStatus of ["INTERNAL_HIDDEN", "REVOKED", "SUPERSEDED", null] as const) {
      expect(
        evaluateAuthorization({
          principal,
          activeRoles: [viewerRole],
          requiredCapability: "REVIEW_READ",
          resourceIdentityIdOrNull: RESOURCE_A,
          reviewStateOrNull: "APPROVED",
          publicationStatusOrNull: nonApprovedStatus,
          now: BASE_NOW,
        }),
      ).toEqual({ allowed: false, code: "STATE_NOT_AUTHORIZED" });

      expect(
        evaluateAuthorization({
          principal,
          activeRoles: [researcherRole],
          requiredCapability: "REVIEW_READ",
          resourceIdentityIdOrNull: RESOURCE_A,
          reviewStateOrNull: "APPROVED",
          publicationStatusOrNull: nonApprovedStatus,
          now: BASE_NOW,
        }),
      ).toEqual({ allowed: false, code: "STATE_NOT_AUTHORIZED" });

      expect(
        evaluateAuthorization({
          principal,
          activeRoles: [researcherRole],
          requiredCapability: "EVIDENCE_SUMMARY_READ",
          resourceIdentityIdOrNull: RESOURCE_A,
          reviewStateOrNull: "APPROVED",
          publicationStatusOrNull: nonApprovedStatus,
          now: BASE_NOW,
        }),
      ).toEqual({ allowed: false, code: "STATE_NOT_AUTHORIZED" });
    }

    // Terminal reviewState="APPROVED" with omitted publicationStatusOrNull MUST also fail closed
    expect(
      evaluateAuthorization({
        principal,
        activeRoles: [viewerRole],
        requiredCapability: "REVIEW_READ",
        resourceIdentityIdOrNull: RESOURCE_A,
        reviewStateOrNull: "APPROVED",
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "STATE_NOT_AUTHORIZED" });
    expect(
      evaluateAuthorization({
        principal,
        activeRoles: [researcherRole],
        requiredCapability: "REVIEW_READ",
        resourceIdentityIdOrNull: RESOURCE_A,
        reviewStateOrNull: "APPROVED",
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "STATE_NOT_AUTHORIZED" });
  });

  it("enforces 15-minute MFA freshness on all 4 privileged capabilities", () => {
    const adminPrincipal = makePrincipal();
    const globalAdmin = makeRoleAssignment({
      principalId: adminPrincipal.principalId,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
    });

    const exactBoundaryNow = new Date("2026-12-26T12:10:00.000Z"); // 15m after 11:55
    const expiredNow = new Date("2026-12-26T12:10:00.001Z"); // 15m + 1ms

    expect(isMfaAssuranceFresh(adminPrincipal.assurance, exactBoundaryNow)).toBe(true);
    expect(isMfaAssuranceFresh(adminPrincipal.assurance, expiredNow)).toBe(false);

    const standardPrincipal = makePrincipal({
      assurance: {
        level: "STANDARD",
        acrOrNull: "urn:pwd",
        amr: ["pwd"],
        mfaVerifiedAtOrNull: null,
      },
    });

    const privilegedCaps: readonly M06Capability[] = [
      "APPROVE_INTERNAL",
      "OVERRIDE_SOFT_BLOCKER",
      "HIDE_OR_REVOKE",
      "ROLE_MANAGE",
    ];
    for (const cap of privilegedCaps) {
      const staleDecision = evaluateAuthorization({
        principal: adminPrincipal,
        activeRoles: [globalAdmin],
        requiredCapability: cap,
        resourceIdentityIdOrNull: cap === "ROLE_MANAGE" ? null : RESOURCE_A,
        reviewStateOrNull: cap === "APPROVE_INTERNAL" ? "READY_FOR_APPROVAL" : "OPEN",
        publicationStatusOrNull: cap === "HIDE_OR_REVOKE" ? "INTERNAL_APPROVED" : null,
        now: expiredNow,
      });
      expect(staleDecision).toEqual({ allowed: false, code: "MFA_ASSURANCE_REQUIRED" });

      const nonMfaDecision = evaluateAuthorization({
        principal: standardPrincipal,
        activeRoles: [globalAdmin],
        requiredCapability: cap,
        resourceIdentityIdOrNull: cap === "ROLE_MANAGE" ? null : RESOURCE_A,
        reviewStateOrNull: cap === "APPROVE_INTERNAL" ? "READY_FOR_APPROVAL" : "OPEN",
        publicationStatusOrNull: cap === "HIDE_OR_REVOKE" ? "INTERNAL_APPROVED" : null,
        now: BASE_NOW,
      });
      expect(nonMfaDecision).toEqual({ allowed: false, code: "MFA_ASSURANCE_REQUIRED" });
    }
  });

  it("enforces two-person Separation of Duties (SoD) on APPROVE_INTERNAL", () => {
    const editor = makePrincipal();
    const editorRole = makeRoleAssignment({
      principalId: editor.principalId,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: RESOURCE_A,
    });

    expect(
      evaluateAuthorization({
        principal: editor,
        activeRoles: [editorRole],
        requiredCapability: "APPROVE_INTERNAL",
        resourceIdentityIdOrNull: RESOURCE_A,
        reviewIdOrNull: REVIEW_1,
        reviewStateOrNull: "READY_FOR_APPROVAL",
        hasPriorMaterialDecisionOrOverride: true,
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "SEPARATION_OF_DUTIES_REQUIRED" });

    expect(
      evaluateAuthorization({
        principal: editor,
        activeRoles: [editorRole],
        requiredCapability: "APPROVE_INTERNAL",
        resourceIdentityIdOrNull: RESOURCE_A,
        reviewIdOrNull: REVIEW_1,
        reviewStateOrNull: "READY_FOR_APPROVAL",
        hasPriorMaterialDecisionOrOverride: false,
        now: BASE_NOW,
      }).allowed,
    ).toBe(true);
  });

  it("enforces conditional TECHNICAL_REVIEWER approval & soft-blocker override delegations", () => {
    const techReviewerId = "pri_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const adminId = "pri_cccccccccccccccccccccccccccccccc";
    const nonAdminId = "pri_dddddddddddddddddddddddddddddddd";
    const techReviewer = makePrincipal({ principalId: techReviewerId });
    const techRole = makeRoleAssignment({
      principalId: techReviewerId,
      role: "TECHNICAL_REVIEWER",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: RESOURCE_A,
    });
    const activeAdmins = new Set([adminId]);

    const validApprovalDelegation = makeDelegation({
      principalId: techReviewerId,
      delegationKind: "TECHNICAL_APPROVAL_DELEGATION",
      resourceIdentityId: RESOURCE_A,
      reviewId: REVIEW_1,
      blockerCodeOrNull: null,
      grantedByPrincipalId: adminId,
    });

    // Valid approval delegation + completed Editor nontechnical fields -> allowed
    const allowedApproval = evaluateAuthorization({
      principal: techReviewer,
      activeRoles: [techRole],
      activeDelegations: [validApprovalDelegation],
      requiredCapability: "APPROVE_INTERNAL",
      resourceIdentityIdOrNull: RESOURCE_A,
      reviewIdOrNull: REVIEW_1,
      reviewStateOrNull: "READY_FOR_APPROVAL",
      hasPriorMaterialDecisionOrOverride: false,
      isNontechnicalFieldsCompleteByEditor: true,
      granterActiveGlobalAdminPrincipalIds: activeAdmins,
      now: BASE_NOW,
    });
    expect(allowedApproval.allowed).toBe(true);
    if (allowedApproval.allowed) {
      expect(allowedApproval.grantedVia).toBe("DELEGATION");
      expect(allowedApproval.matchedDelegationOrNull?.delegationId).toBe(
        validApprovalDelegation.delegationId,
      );
    }

    // Missing completed Editor nontechnical fields -> STATE_NOT_AUTHORIZED
    expect(
      evaluateAuthorization({
        principal: techReviewer,
        activeRoles: [techRole],
        activeDelegations: [validApprovalDelegation],
        requiredCapability: "APPROVE_INTERNAL",
        resourceIdentityIdOrNull: RESOURCE_A,
        reviewIdOrNull: REVIEW_1,
        reviewStateOrNull: "READY_FOR_APPROVAL",
        hasPriorMaterialDecisionOrOverride: false,
        isNontechnicalFieldsCompleteByEditor: false,
        granterActiveGlobalAdminPrincipalIds: activeAdmins,
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "STATE_NOT_AUTHORIZED" });

    // Wrong review -> DELEGATION_REQUIRED
    expect(
      evaluateAuthorization({
        principal: techReviewer,
        activeRoles: [techRole],
        activeDelegations: [validApprovalDelegation],
        requiredCapability: "APPROVE_INTERNAL",
        resourceIdentityIdOrNull: RESOURCE_A,
        reviewIdOrNull: REVIEW_2,
        reviewStateOrNull: "READY_FOR_APPROVAL",
        isNontechnicalFieldsCompleteByEditor: true,
        granterActiveGlobalAdminPrincipalIds: activeAdmins,
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "DELEGATION_REQUIRED" });

    // Consumed delegation (one-use) -> DELEGATION_REQUIRED
    const consumedTransitionBody = {
      schemaVersion: "M06_AUTH_TRANSITION_V1" as const,
      transitionId: generateOpaqueId("atr_"),
      targetKind: "DELEGATION" as const,
      targetId: validApprovalDelegation.delegationId,
      transitionKind: "CONSUMED" as const,
      reason: "Consumed on approval",
      actorPrincipalIdOrSystem: techReviewerId,
      relatedReviewIdOrNull: REVIEW_1,
      relatedSnapshotIdOrNull: null,
      occurredAt: "2026-12-26T11:50:00.000Z",
    };
    const consumedTransition: AuthTransitionV1 = {
      ...consumedTransitionBody,
      recordFingerprint: computeAuthTransitionFingerprint(consumedTransitionBody),
    };
    expect(
      evaluateAuthorization({
        principal: techReviewer,
        activeRoles: [techRole],
        activeDelegations: [validApprovalDelegation],
        delegationTransitions: [consumedTransition],
        requiredCapability: "APPROVE_INTERNAL",
        resourceIdentityIdOrNull: RESOURCE_A,
        reviewIdOrNull: REVIEW_1,
        reviewStateOrNull: "READY_FOR_APPROVAL",
        isNontechnicalFieldsCompleteByEditor: true,
        granterActiveGlobalAdminPrincipalIds: activeAdmins,
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "DELEGATION_REQUIRED" });

    // Expired delegation -> DELEGATION_EXPIRED
    const expiredDelegation = makeDelegation({
      principalId: techReviewerId,
      delegationKind: "TECHNICAL_APPROVAL_DELEGATION",
      resourceIdentityId: RESOURCE_A,
      reviewId: REVIEW_1,
      blockerCodeOrNull: null,
      grantedByPrincipalId: adminId,
      grantedAt: "2026-12-26T10:00:00.000Z",
      expiresAt: "2026-12-26T11:59:59.000Z",
    });
    expect(
      evaluateAuthorization({
        principal: techReviewer,
        activeRoles: [techRole],
        activeDelegations: [expiredDelegation],
        requiredCapability: "APPROVE_INTERNAL",
        resourceIdentityIdOrNull: RESOURCE_A,
        reviewIdOrNull: REVIEW_1,
        reviewStateOrNull: "READY_FOR_APPROVAL",
        isNontechnicalFieldsCompleteByEditor: true,
        granterActiveGlobalAdminPrincipalIds: activeAdmins,
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "DELEGATION_EXPIRED" });

    // Self-granted delegation (forged) or non-admin granter -> DELEGATION_REQUIRED
    const selfDelegation: DelegationGrantV1 = {
      ...validApprovalDelegation,
      grantedByPrincipalId: techReviewerId,
    };
    const nonAdminDelegation = makeDelegation({
      principalId: techReviewerId,
      delegationKind: "TECHNICAL_APPROVAL_DELEGATION",
      resourceIdentityId: RESOURCE_A,
      reviewId: REVIEW_1,
      blockerCodeOrNull: null,
      grantedByPrincipalId: nonAdminId,
    });
    expect(
      evaluateAuthorization({
        principal: techReviewer,
        activeRoles: [techRole],
        activeDelegations: [selfDelegation, nonAdminDelegation],
        requiredCapability: "APPROVE_INTERNAL",
        resourceIdentityIdOrNull: RESOURCE_A,
        reviewIdOrNull: REVIEW_1,
        reviewStateOrNull: "READY_FOR_APPROVAL",
        isNontechnicalFieldsCompleteByEditor: true,
        granterActiveGlobalAdminPrincipalIds: activeAdmins,
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "DELEGATION_REQUIRED" });

    // Soft-blocker override requires exact blockerCode
    const overrideDelegation = makeDelegation({
      principalId: techReviewerId,
      delegationKind: "SOFT_BLOCKER_OVERRIDE_DELEGATION",
      resourceIdentityId: RESOURCE_A,
      reviewId: REVIEW_1,
      blockerCodeOrNull: "ADVISORY_ACQUISITION_WARNING",
      grantedByPrincipalId: adminId,
    });
    expect(
      evaluateAuthorization({
        principal: techReviewer,
        activeRoles: [techRole],
        activeDelegations: [overrideDelegation],
        requiredCapability: "OVERRIDE_SOFT_BLOCKER",
        resourceIdentityIdOrNull: RESOURCE_A,
        reviewIdOrNull: REVIEW_1,
        reviewStateOrNull: "OPEN",
        softBlockerCodeOrNull: "NONMATERIAL_CREATOR_CLARIFICATION",
        granterActiveGlobalAdminPrincipalIds: activeAdmins,
        now: BASE_NOW,
      }),
    ).toEqual({ allowed: false, code: "DELEGATION_REQUIRED" });

    expect(
      evaluateAuthorization({
        principal: techReviewer,
        activeRoles: [techRole],
        activeDelegations: [overrideDelegation],
        requiredCapability: "OVERRIDE_SOFT_BLOCKER",
        resourceIdentityIdOrNull: RESOURCE_A,
        reviewIdOrNull: REVIEW_1,
        reviewStateOrNull: "OPEN",
        softBlockerCodeOrNull: "ADVISORY_ACQUISITION_WARNING",
        granterActiveGlobalAdminPrincipalIds: activeAdmins,
        now: BASE_NOW,
      }).allowed,
    ).toBe(true);

    // Effective capability helper unions direct capabilities cleanly
    const caps = computeEffectiveCapabilitiesForResource({
      principal: techReviewer,
      activeRoles: [techRole],
      resourceIdentityIdOrNull: RESOURCE_A,
      reviewStateOrNull: "OPEN",
      now: BASE_NOW,
    });
    expect(caps.has("RESTRICTED_EVIDENCE_READ")).toBe(true);
    expect(caps.has("NONTECHNICAL_FIELD_DECIDE")).toBe(false);
  });
});

// ===========================================================================
// 2. Session, Crypto, Cookies, and HTTP Security Guards
// ===========================================================================

describe("@ai-ark/security session, cookies, and http-security", () => {
  it("generates 256-bit CSPRNG tokens, RFC 7636 S256 PKCE, and constant-time comparisons", () => {
    const hex = generate256BitTokenHex();
    expect(hex).toMatch(/^[a-f0-9]{64}$/u);
    const b64 = generate256BitTokenBase64Url();
    expect(Buffer.from(b64, "base64url").byteLength).toBe(32);

    const pkce = generatePkcePair();
    const expectedChallenge = createHash("sha256")
      .update(pkce.verifier, "ascii")
      .digest("base64url");
    expect(pkce.challenge).toBe(expectedChallenge);

    expect(constantTimeEqualUtf8("abc", "abc")).toBe(true);
    expect(constantTimeEqualUtf8("abc", "abd")).toBe(false);
    expect(constantTimeEqualUtf8("abc", "abcd")).toBe(false);
    expect(constantTimeEqualSha256Hex(hex, hex)).toBe(true);
    expect(constantTimeEqualSha256Hex(hex, "not-hex")).toBe(false);
  });

  it("seals and unseals PKCE verifiers with AES-256-GCM and signs preauth cookie handles", () => {
    const secret = generate256BitTokenHex();
    const txId = generateOpaqueId("otx_");
    const verifier = generate256BitTokenBase64Url();

    const sealed = sealPkceVerifier(verifier, secret, txId);
    expect(sealed).not.toContain(verifier);
    expect(unsealPkceVerifier(sealed, secret, txId)).toBe(verifier);
    expect(unsealPkceVerifier(sealed, "wrong-secret", txId)).toBeNull();
    expect(unsealPkceVerifier(sealed, secret, generateOpaqueId("otx_"))).toBeNull();
    expect(unsealPkceVerifier(`${sealed}tampered`, secret, txId)).toBeNull();

    const handle = signPreAuthHandle(txId, secret);
    expect(verifyPreAuthHandle(handle, secret)).toBe(txId);
    expect(verifyPreAuthHandle(handle, "wrong-secret")).toBeNull();
    expect(verifyPreAuthHandle(`${handle}x`, secret)).toBeNull();
  });

  it("enforces closed returnTarget allowlist and OIDC preauth transactions", () => {
    expect(parseReturnTarget(undefined)).toBe("/");
    expect(parseReturnTarget("")).toBe("/");
    expect(parseReturnTarget("/")).toBe("/");
    expect(parseReturnTarget(`/internal/editorial-reviews/${REVIEW_1}`)).toBe(
      `/internal/editorial-reviews/${REVIEW_1}`,
    );

    expect(parseReturnTarget("https://evil.example/")).toBeNull();
    expect(parseReturnTarget("//evil.example")).toBeNull();
    expect(parseReturnTarget(`/internal/editorial-reviews/${REVIEW_1}?x=1`)).toBeNull();
    expect(parseReturnTarget("/internal/admin")).toBeNull();

    const secret = generate256BitTokenHex();
    const preAuth = createOidcPreAuthTransaction({
      issuer: ISSUER,
      returnTarget: "/",
      processSecret: secret,
      now: BASE_NOW,
    });
    expect(preAuth.transaction.kind).toBe("OIDC_LOGIN");
    expect(verifyPreAuthHandle(preAuth.signedCookieValue, secret)).toBe(
      preAuth.transaction.transactionId,
    );
  });

  it("enforces session absolute 8h cap, upstream exp cap, 30m idle expiry, revocation, and roleAssignmentsVersion", () => {
    const principalRecord: PrincipalRecordV1 = {
      schemaVersion: "M06_PRINCIPAL_V1",
      principalId: "pri_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      issuer: ISSUER,
      subject: "user-1",
      firstInvitationId: "inv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      status: "ACTIVE",
      roleAssignmentsVersion: 1,
      createdAt: "2026-12-26T10:00:00.000Z",
      updatedAt: "2026-12-26T10:00:00.000Z",
    };

    // Upstream 24h capped to 8h
    const capped = computeSessionExpiry(
      new Date("2026-12-26T12:00:00.000Z"),
      new Date("2026-12-27T12:00:00.000Z"),
    );
    expect(capped.toISOString()).toBe("2026-12-26T20:00:00.000Z");

    // Upstream 2h respected when shorter than 8h
    const created = createSessionRecord({
      principal: principalRecord,
      authTime: BASE_NOW,
      upstreamExpiresAt: new Date("2026-12-26T14:00:00.000Z"),
      assurance: makePrincipal().assurance,
      now: BASE_NOW,
    });
    expect(created.session.expiresAt).toBe("2026-12-26T14:00:00.000Z");
    expect(verifySessionCsrfToken(created.session, created.rawCsrfToken)).toBe(true);
    expect(verifySessionCsrfToken(created.session, "wrong-csrf")).toBe(false);

    // Valid within 30m idle
    expect(
      verifySession({
        session: created.session,
        principal: principalRecord,
        now: new Date("2026-12-26T12:29:59.000Z"),
      }).ok,
    ).toBe(true);

    // Idle > 30m -> AUTH_EXPIRED
    expect(
      verifySession({
        session: created.session,
        principal: principalRecord,
        now: new Date("2026-12-26T12:30:01.000Z"),
      }),
    ).toEqual({ ok: false, code: "AUTH_EXPIRED" });

    // Touch resets idle window
    const touched = touchSession(created.session, "2026-12-26T12:25:00.000Z");
    expect(
      verifySession({
        session: touched,
        principal: principalRecord,
        now: new Date("2026-12-26T12:50:00.000Z"),
      }).ok,
    ).toBe(true);

    // Absolute expiry -> AUTH_EXPIRED
    const touchedNearEnd = touchSession(touched, "2026-12-26T13:55:00.000Z");
    expect(
      verifySession({
        session: touchedNearEnd,
        principal: principalRecord,
        now: new Date("2026-12-26T14:00:00.000Z"),
      }),
    ).toEqual({ ok: false, code: "AUTH_EXPIRED" });

    // Stale roleAssignmentsVersion -> SESSION_REVOKED
    expect(
      verifySession({
        session: created.session,
        principal: { ...principalRecord, roleAssignmentsVersion: 2 },
        now: BASE_NOW,
      }),
    ).toEqual({ ok: false, code: "SESSION_REVOKED" });

    // Disabled principal -> SESSION_REVOKED
    expect(
      verifySession({
        session: created.session,
        principal: { ...principalRecord, status: "DISABLED" },
        now: BASE_NOW,
      }),
    ).toEqual({ ok: false, code: "SESSION_REVOKED" });

    // Revoked session -> SESSION_REVOKED
    const revoked = revokeSessionRecord(created.session, "2026-12-26T12:05:00.000Z", "LOGOUT");
    expect(
      verifySession({
        session: revoked,
        principal: principalRecord,
        now: new Date("2026-12-26T12:06:00.000Z"),
      }),
    ).toEqual({ ok: false, code: "SESSION_REVOKED" });
  });

  it("validates production vs loopback-test cookies and rejects cookie tossing duplicates", () => {
    const prod = createProductionCookieConfig();
    const test = createLoopbackTestCookieConfig();

    expect(() => {
      validateCookieConfig(prod, { nodeEnv: "production", allowLoopbackTestCookies: false });
    }).not.toThrow();
    expect(() => {
      validateCookieConfig(test, { nodeEnv: "test", allowLoopbackTestCookies: true });
    }).not.toThrow();

    // Rejects loopback test cookies in production
    expect(() => {
      validateCookieConfig(test, { nodeEnv: "production", allowLoopbackTestCookies: true });
    }).toThrow();
    expect(() => {
      validateCookieConfig(test, { nodeEnv: "test", allowLoopbackTestCookies: false });
    }).toThrow();

    // Rejects missing Secure or test names in production mode
    expect(() => {
      validateCookieConfig(
        { ...prod, secure: false },
        { nodeEnv: "production", allowLoopbackTestCookies: false },
      );
    }).toThrow();
    expect(() => {
      validateCookieConfig(
        { ...prod, sessionCookieName: M06_TEST_SESSION_COOKIE_NAME },
        { nodeEnv: "production", allowLoopbackTestCookies: false },
      );
    }).toThrow();

    const prodSessionHeader = serializeSessionCookie(prod, "tok123", 3600);
    expect(prodSessionHeader).toBe(
      `${M06_PROD_SESSION_COOKIE_NAME}=tok123; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=3600`,
    );
    expect(prodSessionHeader).not.toContain("Domain=");

    const prodPreAuthHeader = serializePreAuthCookie(prod, "otx_1.sig", 300);
    expect(prodPreAuthHeader).toBe(
      `${M06_PROD_PREAUTH_COOKIE_NAME}=otx_1.sig; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=300`,
    );

    const testSessionHeader = serializeSessionCookie(test, "tok123", 3600);
    expect(testSessionHeader).toBe(
      `${M06_TEST_SESSION_COOKIE_NAME}=tok123; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600`,
    );
    expect(serializeClearSessionCookie(prod)).toContain("Max-Age=0");
    expect(serializeClearPreAuthCookie(test)).toContain(`${M06_TEST_PREAUTH_COOKIE_NAME}=`);

    expect(
      getSingleCookieValue(`${M06_PROD_SESSION_COOKIE_NAME}=abc`, M06_PROD_SESSION_COOKIE_NAME),
    ).toEqual({
      kind: "FOUND",
      value: "abc",
    });
    expect(
      getSingleCookieValue(
        `${M06_PROD_SESSION_COOKIE_NAME}=a; ${M06_PROD_SESSION_COOKIE_NAME}=b`,
        M06_PROD_SESSION_COOKIE_NAME,
      ),
    ).toEqual({ kind: "DUPLICATE" });
  });

  it("enforces Origin, CSRF, Content-Type, body size ceilings, callback params, and security headers", () => {
    const allowedOrigin = "https://editorial.ai-ark.internal";
    expect(verifyExactOrigin(allowedOrigin, allowedOrigin)).toBe(true);
    expect(verifyExactOrigin("https://evil.example", allowedOrigin)).toBe(false);
    expect(verifyExactOrigin("null", allowedOrigin)).toBe(false);
    expect(verifyExactOrigin(undefined, allowedOrigin)).toBe(false);

    const principalRecord: PrincipalRecordV1 = {
      schemaVersion: "M06_PRINCIPAL_V1",
      principalId: "pri_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      issuer: ISSUER,
      subject: "user-1",
      firstInvitationId: "inv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      status: "ACTIVE",
      roleAssignmentsVersion: 1,
      createdAt: "2026-12-26T10:00:00.000Z",
      updatedAt: "2026-12-26T10:00:00.000Z",
    };
    const { session, rawCsrfToken } = createSessionRecord({
      principal: principalRecord,
      authTime: BASE_NOW,
      upstreamExpiresAt: new Date("2026-12-26T18:00:00.000Z"),
      assurance: makePrincipal().assurance,
      now: BASE_NOW,
    });

    // Valid JSON post-session mutation
    expect(
      validatePostSessionMutationRequest({
        originHeader: allowedOrigin,
        allowedOrigin,
        contentTypeHeader: "application/json; charset=utf-8",
        csrfHeader: rawCsrfToken,
        session,
        rawBody: "{}",
      }).ok,
    ).toBe(true);

    // Wrong Origin or CSRF -> CSRF_INVALID
    expect(
      validatePostSessionMutationRequest({
        originHeader: "https://attacker.example",
        allowedOrigin,
        contentTypeHeader: "application/json",
        csrfHeader: rawCsrfToken,
        session,
        rawBody: "{}",
      }),
    ).toEqual({ ok: false, code: "CSRF_INVALID" });

    expect(
      validatePostSessionMutationRequest({
        originHeader: allowedOrigin,
        allowedOrigin,
        contentTypeHeader: "application/json",
        csrfHeader: "bad-csrf",
        session,
        rawBody: "{}",
      }),
    ).toEqual({ ok: false, code: "CSRF_INVALID" });

    // Form content-type rejected on post-session JSON mutation
    expect(
      validatePostSessionMutationRequest({
        originHeader: allowedOrigin,
        allowedOrigin,
        contentTypeHeader: "application/x-www-form-urlencoded",
        csrfHeader: rawCsrfToken,
        session,
        rawBody: "a=1",
      }),
    ).toEqual({ ok: false, code: "SCHEMA_INVALID" });

    // Body ceilings: 65536 general, 16384 approve
    expect(checkRawBodyByteLimit("a".repeat(M06_LIMITS.maxRawRequestBytes)).ok).toBe(true);
    expect(checkRawBodyByteLimit("a".repeat(M06_LIMITS.maxRawRequestBytes + 1))).toEqual({
      ok: false,
      code: "REQUEST_TOO_LARGE",
      byteLength: M06_LIMITS.maxRawRequestBytes + 1,
    });
    expect(
      validatePostSessionMutationRequest({
        originHeader: allowedOrigin,
        allowedOrigin,
        contentTypeHeader: "application/json",
        csrfHeader: rawCsrfToken,
        session,
        rawBody: "a".repeat(M06_LIMITS.maxApprovalRequestBytes + 1),
        isApprovalCommand: true,
      }),
    ).toEqual({ ok: false, code: "REQUEST_TOO_LARGE" });

    // Bootstrap form-only guard rejects JSON
    expect(
      validateBootstrapPostRequest({
        originHeader: "http://127.0.0.1:3000",
        allowedOrigin: "http://127.0.0.1:3000",
        contentTypeHeader: "application/x-www-form-urlencoded",
        rawBody: "nonce=abc&csrf=def",
      }).ok,
    ).toBe(true);
    expect(
      validateBootstrapPostRequest({
        originHeader: "http://127.0.0.1:3000",
        allowedOrigin: "http://127.0.0.1:3000",
        contentTypeHeader: "application/json",
        rawBody: "{}",
      }),
    ).toEqual({ ok: false, code: "SCHEMA_INVALID" });

    // Security headers strip CORS and set mandatory policies
    const headers = new Headers({ "Access-Control-Allow-Origin": "*" });
    expect(hasForbiddenCorsHeaders(headers)).toBe(true);
    applyM06SecurityHeaders(headers);
    expect(hasForbiddenCorsHeaders(headers)).toBe(false);
    expect(headers.get("Content-Security-Policy")).toBe(M06_CONTENT_SECURITY_POLICY);
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(headers.get("Cache-Control")).toBe("no-store");

    // OIDC callback query param allowlist
    expect(
      validateOidcCallbackQueryParams(new URLSearchParams("code=c1&state=s1&iss=https://idp")),
    ).toEqual({ ok: true, code: "c1", state: "s1", issOrNull: "https://idp" });
    expect(
      validateOidcCallbackQueryParams(new URLSearchParams("code=c1&state=s1&extra=1")),
    ).toEqual({ ok: false, code: "AUTH_INVALID" });
    expect(
      validateOidcCallbackQueryParams(new URLSearchParams("code=c1&code=c2&state=s1")),
    ).toEqual({ ok: false, code: "AUTH_INVALID" });
  });
});

// ===========================================================================
// 3. Bootstrap Startup Validation & Transactional Execution
// ===========================================================================

describe("@ai-ark/security bootstrap", () => {
  it("validates startup configuration fail-closed", () => {
    const validNonce = generate256BitTokenHex();

    // Missing all -> BOOTSTRAP_CONFIGURATION_INVALID
    expect(
      validateBootstrapStartupConfig({
        env: { bootstrapIssuer: undefined, bootstrapSubject: undefined, bootstrapNonce: undefined },
        hasActiveGlobalAdmin: false,
        bootstrapCompleted: false,
      }),
    ).toMatchObject({ ok: false, code: "BOOTSTRAP_CONFIGURATION_INVALID" });

    // Partial -> BOOTSTRAP_CONFIGURATION_INVALID
    expect(
      validateBootstrapStartupConfig({
        env: { bootstrapIssuer: ISSUER, bootstrapSubject: "admin-1", bootstrapNonce: undefined },
        hasActiveGlobalAdmin: false,
        bootstrapCompleted: false,
      }),
    ).toMatchObject({ ok: false, code: "BOOTSTRAP_CONFIGURATION_INVALID" });

    // Short nonce -> BOOTSTRAP_CONFIGURATION_INVALID
    expect(
      validateBootstrapStartupConfig({
        env: { bootstrapIssuer: ISSUER, bootstrapSubject: "admin-1", bootstrapNonce: "short" },
        hasActiveGlobalAdmin: false,
        bootstrapCompleted: false,
      }),
    ).toMatchObject({ ok: false, code: "BOOTSTRAP_CONFIGURATION_INVALID" });

    // Valid pre-bootstrap config
    const ok = validateBootstrapStartupConfig({
      env: { bootstrapIssuer: ISSUER, bootstrapSubject: "admin-1", bootstrapNonce: validNonce },
      hasActiveGlobalAdmin: false,
      bootstrapCompleted: false,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.mode).toBe("BOOTSTRAP_REQUIRED");
      expect(ok.configOrNull?.issuer).toBe(ISSUER);
    }

    // Rejected if supplied after bootstrap completed
    expect(
      validateBootstrapStartupConfig({
        env: { bootstrapIssuer: ISSUER, bootstrapSubject: "admin-1", bootstrapNonce: validNonce },
        hasActiveGlobalAdmin: true,
        bootstrapCompleted: true,
      }),
    ).toMatchObject({ ok: false, code: "BOOTSTRAP_CONFIGURATION_INVALID" });

    // Clean post-bootstrap startup
    expect(
      validateBootstrapStartupConfig({
        env: { bootstrapIssuer: undefined, bootstrapSubject: undefined, bootstrapNonce: undefined },
        hasActiveGlobalAdmin: true,
        bootstrapCompleted: true,
      }),
    ).toEqual({ ok: true, mode: "ALREADY_BOOTSTRAPPED", configOrNull: null });
  });

  it("executes one-time atomic bootstrap, emits multi-scope audit, rejects repeats, and rolls back on audit failure", async () => {
    const stores = new InMemoryM06Stores();
    const secret = generate256BitTokenHex();
    const rawNonce = generate256BitTokenHex();
    const validated = validateBootstrapStartupConfig({
      env: { bootstrapIssuer: ISSUER, bootstrapSubject: "founder-1", bootstrapNonce: rawNonce },
      hasActiveGlobalAdmin: false,
      bootstrapCompleted: false,
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok || validated.configOrNull === null) {
      throw new Error("expected valid bootstrap config");
    }
    const config = validated.configOrNull;
    const nonceGuard = new SingleUseBootstrapNonceGuardV1(config.nonceSha256);

    const preAuth = createBootstrapConfirmPreAuthTransaction({
      issuer: ISSUER,
      verifiedSubject: "founder-1",
      verifiedAssurance: makePrincipal().assurance,
      returnTarget: "/",
      processSecret: secret,
      now: BASE_NOW,
    });

    // Wrong CSRF rejected
    expect(
      await executeBootstrap({
        txPort: stores,
        authStore: stores,
        auditStore: stores,
        bootstrapConfig: config,
        nonceGuard,
        preAuthTransaction: preAuth.transaction,
        presentedBootstrapNonce: rawNonce,
        presentedBootstrapCsrfToken: "wrong-csrf",
        requestId: generateOpaqueId("req_"),
        upstreamExpiresAt: "2026-12-26T20:00:00.000Z",
      }),
    ).toEqual({ kind: "REJECTED", code: "CSRF_INVALID" });

    // Audit failure rolls back atomically
    stores.failAuditAppend = true;
    expect(
      await executeBootstrap({
        txPort: stores,
        authStore: stores,
        auditStore: stores,
        bootstrapConfig: config,
        nonceGuard,
        preAuthTransaction: preAuth.transaction,
        presentedBootstrapNonce: rawNonce,
        presentedBootstrapCsrfToken: preAuth.bootstrapCsrfToken,
        requestId: generateOpaqueId("req_"),
        upstreamExpiresAt: "2026-12-26T20:00:00.000Z",
      }),
    ).toEqual({ kind: "FAILED", code: "AUDIT_UNAVAILABLE" });
    expect(stores.state.principals.size).toBe(0);
    expect(stores.state.guard.bootstrapCompleted).toBe(false);
    expect(nonceGuard.isConsumed).toBe(false);

    // Succeeds once audit is available
    stores.failAuditAppend = false;
    const reqId = generateOpaqueId("req_");
    const result = await executeBootstrap({
      txPort: stores,
      authStore: stores,
      auditStore: stores,
      bootstrapConfig: config,
      nonceGuard,
      preAuthTransaction: preAuth.transaction,
      presentedBootstrapNonce: rawNonce,
      presentedBootstrapCsrfToken: preAuth.bootstrapCsrfToken,
      requestId: reqId,
      upstreamExpiresAt: "2026-12-26T20:00:00.000Z",
    });
    expect(result.kind).toBe("COMPLETED");
    expect(nonceGuard.isConsumed).toBe(true);
    expect(stores.state.guard.bootstrapCompleted).toBe(true);
    expect(stores.state.guard.authSetVersion).toBe(2);

    if (result.kind === "COMPLETED") {
      const globalEvents = await stores.readChain("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
      const principalEvents = await stores.readChain("PRINCIPAL", result.principal.principalId);
      expect(globalEvents.map((e) => e.eventType)).toEqual([
        "INVITATION_CREATED",
        "INVITATION_CONSUMED",
        "ROLE_ASSIGNED",
        "BOOTSTRAP_COMPLETED",
      ]);
      expect(principalEvents.map((e) => e.eventType)).toEqual([
        "BOOTSTRAP_COMPLETED",
        "ROLE_ASSIGNED",
        "SESSION_AUTHENTICATED",
      ]);
      expect(globalEvents.every((e) => e.requestId === reqId)).toBe(true);
      expect(principalEvents.every((e) => e.requestId === reqId)).toBe(true);
    }

    // Repeat bootstrap rejected with BOOTSTRAP_ALREADY_COMPLETED (even without nonceGuard)
    expect(
      await executeBootstrap({
        txPort: stores,
        authStore: stores,
        auditStore: stores,
        bootstrapConfig: config,
        preAuthTransaction: preAuth.transaction,
        presentedBootstrapNonce: rawNonce,
        presentedBootstrapCsrfToken: preAuth.bootstrapCsrfToken,
        requestId: generateOpaqueId("req_"),
        upstreamExpiresAt: "2026-12-26T20:00:00.000Z",
      }),
    ).toEqual({ kind: "REJECTED", code: "BOOTSTRAP_ALREADY_COMPLETED" });
  });
});

// ===========================================================================
// 4. Admin Service Commands, Last-Admin Protection, Sign-In, Logout, Idempotency
// ===========================================================================

describe("@ai-ark/security admin-service", () => {
  async function bootstrapAdmin(stores: InMemoryM06Stores) {
    const secret = generate256BitTokenHex();
    const rawNonce = generate256BitTokenHex();
    const validated = validateBootstrapStartupConfig({
      env: { bootstrapIssuer: ISSUER, bootstrapSubject: "admin-1", bootstrapNonce: rawNonce },
      hasActiveGlobalAdmin: false,
      bootstrapCompleted: false,
    });
    if (!validated.ok || validated.configOrNull === null) {
      throw new Error("bootstrap config failed");
    }
    const preAuth = createBootstrapConfirmPreAuthTransaction({
      issuer: ISSUER,
      verifiedSubject: "admin-1",
      verifiedAssurance: makePrincipal().assurance,
      returnTarget: "/",
      processSecret: secret,
      now: BASE_NOW,
    });
    const res = await executeBootstrap({
      txPort: stores,
      authStore: stores,
      auditStore: stores,
      bootstrapConfig: validated.configOrNull,
      preAuthTransaction: preAuth.transaction,
      presentedBootstrapNonce: rawNonce,
      presentedBootstrapCsrfToken: preAuth.bootstrapCsrfToken,
      requestId: generateOpaqueId("req_"),
      upstreamExpiresAt: "2026-12-26T20:00:00.000Z",
    });
    if (res.kind !== "COMPLETED") {
      throw new Error("bootstrap failed");
    }
    return res;
  }

  it("handles full admin lifecycle: invite, sign-in, role assign/revoke, last-admin protection, delegation, idempotency, and logout", async () => {
    const stores = new InMemoryM06Stores();
    const admin = await bootstrapAdmin(stores);
    const adminService = new M06AdminServiceV1({
      txPort: stores,
      authStore: stores,
      auditStore: stores,
      idempotencyStore: stores,
    });
    const adminActor = {
      actorPrincipalId: admin.principal.principalId,
      actorSessionId: admin.session.sessionId,
    };

    // 1. InvitePrincipal
    const inviteCmd = {
      schemaVersion: "M06_COMMAND_V1" as const,
      commandKind: "InvitePrincipal" as const,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "invite-tech-1",
      targetIssuer: ISSUER,
      targetSubject: "tech-1",
      expiresAt: "2026-12-27T12:00:00.000Z",
      reason: "Invite technical reviewer",
      expectedAuthSetVersion: 2,
    };
    const inviteRes = await adminService.executeCommand(adminActor, inviteCmd);
    expect(inviteRes.kind).toBe("ACCEPTED");

    // Exact idempotency replay returns replayed: true
    const inviteReplay = await adminService.executeCommand(adminActor, inviteCmd);
    expect(inviteReplay.kind).toBe("ACCEPTED");
    if (inviteReplay.kind === "ACCEPTED") {
      expect(inviteReplay.replayed).toBe(true);
    }

    // Same key with different payload -> IDEMPOTENCY_KEY_REUSED
    const inviteReuse = await adminService.executeCommand(adminActor, {
      ...inviteCmd,
      targetSubject: "tech-different",
    });
    expect(inviteReuse).toMatchObject({ kind: "CONFLICT", code: "IDEMPOTENCY_KEY_REUSED" });

    // 2. First sign-in consumes invitation; second sign-in creates rotated session without touching invitation
    const firstSignIn = await completeAuthenticatedSignIn({
      txPort: stores,
      authStore: stores,
      auditStore: stores,
      verifiedIdentity: {
        issuer: ISSUER,
        subject: "tech-1",
        authTime: "2026-12-26T12:00:00.000Z",
        upstreamExpiresAt: "2026-12-26T20:00:00.000Z",
        assurance: makePrincipal().assurance,
      },
      requestId: generateOpaqueId("req_"),
    });
    expect(firstSignIn.kind).toBe("AUTHENTICATED");
    if (firstSignIn.kind !== "AUTHENTICATED") {
      throw new Error("expected authenticated");
    }
    expect(firstSignIn.isFirstSignIn).toBe(true);

    const techPrincipalId = firstSignIn.principal.principalId;
    const techFirstSessionId = firstSignIn.session.sessionId;

    const secondSignIn = await completeAuthenticatedSignIn({
      txPort: stores,
      authStore: stores,
      auditStore: stores,
      verifiedIdentity: {
        issuer: ISSUER,
        subject: "tech-1",
        authTime: "2026-12-26T12:00:00.000Z",
        upstreamExpiresAt: "2026-12-26T20:00:00.000Z",
        assurance: makePrincipal().assurance,
      },
      requestId: generateOpaqueId("req_"),
    });
    expect(secondSignIn.kind).toBe("AUTHENTICATED");
    if (secondSignIn.kind === "AUTHENTICATED") {
      expect(secondSignIn.isFirstSignIn).toBe(false);
      expect(secondSignIn.session.sessionId).not.toBe(techFirstSessionId);
    }

    // Uninvited user denied
    expect(
      await completeAuthenticatedSignIn({
        txPort: stores,
        authStore: stores,
        auditStore: stores,
        verifiedIdentity: {
          issuer: ISSUER,
          subject: "stranger",
          authTime: "2026-12-26T12:00:00.000Z",
          upstreamExpiresAt: "2026-12-26T20:00:00.000Z",
          assurance: makePrincipal().assurance,
        },
        requestId: generateOpaqueId("req_"),
      }),
    ).toEqual({ kind: "DENIED", code: "INVITATION_REQUIRED" });

    // 3. Last active global ADMIN removal is forbidden!
    const lastAdminRevokeRes = await adminService.executeCommand(adminActor, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "RevokeRole",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "revoke-last-admin",
      targetPrincipalId: admin.principal.principalId,
      assignmentId: admin.roleAssignment.assignmentId,
      reason: "Attempt to remove last admin",
      expectedAuthSetVersion: stores.state.guard.authSetVersion,
      expectedTargetRoleAssignmentsVersion: 1,
    });
    expect(lastAdminRevokeRes).toMatchObject({
      kind: "REJECTED",
      code: "LAST_ADMIN_REMOVAL_FORBIDDEN",
    });

    // 4. Self-role-grant forbidden
    expect(
      await adminService.executeCommand(adminActor, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "AssignRole",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "self-assign",
        targetPrincipalId: admin.principal.principalId,
        role: "EDITOR",
        scopeKind: "GLOBAL",
        resourceIdentityIdOrNull: null,
        reason: "Self grant attempt",
        expectedAuthSetVersion: stores.state.guard.authSetVersion,
        expectedTargetRoleAssignmentsVersion: 1,
      }),
    ).toMatchObject({ kind: "REJECTED", code: "ROLE_NOT_AUTHORIZED" });

    // 5. AssignRole (RESOURCE TECHNICAL_REVIEWER) increments roleAssignmentsVersion and revokes existing target sessions
    const assignTechRes = await adminService.executeCommand(adminActor, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "AssignRole",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "assign-tech-res-a",
      targetPrincipalId: techPrincipalId,
      role: "TECHNICAL_REVIEWER",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: RESOURCE_A,
      reason: "Assign technical reviewer on resource A",
      expectedAuthSetVersion: stores.state.guard.authSetVersion,
      expectedTargetRoleAssignmentsVersion: 1,
    });
    expect(assignTechRes.kind).toBe("ACCEPTED");
    const updatedTechPrincipal = stores.state.principals.get(techPrincipalId);
    expect(updatedTechPrincipal?.roleAssignmentsVersion).toBe(2);
    // All previous sessions of techPrincipal must be revoked with ROLE_CHANGED
    const techOldSession = stores.state.sessions.get(techFirstSessionId);
    expect(techOldSession?.revokedReasonOrNull).toBe("ROLE_CHANGED");

    // 6. GrantDelegation: forbids self-grant; succeeds for tech reviewer with multi-scope audit (including RESOURCE if head exists)
    await stores.initializeHead(
      { txId: "tx_init", attempt: 1, dbNowIso: stores.dbNowIso },
      "RESOURCE",
      RESOURCE_A,
    );

    expect(
      await adminService.executeCommand(adminActor, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "GrantDelegation",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "self-delegation",
        targetPrincipalId: admin.principal.principalId,
        delegationKind: "TECHNICAL_APPROVAL_DELEGATION",
        resourceIdentityId: RESOURCE_A,
        reviewId: REVIEW_1,
        blockerCodeOrNull: null,
        expiresAt: "2026-12-26T20:00:00.000Z",
        reason: "Self grant attempt",
        expectedAuthSetVersion: stores.state.guard.authSetVersion,
        expectedTargetRoleAssignmentsVersion: 1,
      }),
    ).toMatchObject({ kind: "REJECTED", code: "ROLE_NOT_AUTHORIZED" });

    const grantDelRes = await adminService.executeCommand(adminActor, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "GrantDelegation",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "grant-del-1",
      targetPrincipalId: techPrincipalId,
      delegationKind: "TECHNICAL_APPROVAL_DELEGATION",
      resourceIdentityId: RESOURCE_A,
      reviewId: REVIEW_1,
      blockerCodeOrNull: null,
      expiresAt: "2026-12-26T20:00:00.000Z",
      reason: "Delegate review approval",
      expectedAuthSetVersion: stores.state.guard.authSetVersion,
      expectedTargetRoleAssignmentsVersion: 2,
    });
    expect(grantDelRes.kind).toBe("ACCEPTED");
    const resourceEvents = await stores.readChain("RESOURCE", RESOURCE_A);
    expect(resourceEvents.map((e) => e.eventType)).toEqual(["DELEGATION_GRANTED"]);

    // 7. RevokeDelegation
    if (grantDelRes.kind === "ACCEPTED") {
      const revokeDelRes = await adminService.executeCommand(adminActor, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RevokeDelegation",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "revoke-del-1",
        delegationId: grantDelRes.objectId,
        reason: "Revoke delegation",
        expectedAuthSetVersion: stores.state.guard.authSetVersion,
      });
      expect(revokeDelRes.kind).toBe("ACCEPTED");
    }

    // 8. Invite + RevokeInvitation denies sign-in with INVITATION_REVOKED
    const inv2Res = await adminService.executeCommand(adminActor, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "InvitePrincipal",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "invite-revoked-user",
      targetIssuer: ISSUER,
      targetSubject: "revoked-user",
      expiresAt: "2026-12-27T12:00:00.000Z",
      reason: "Temp invite",
      expectedAuthSetVersion: stores.state.guard.authSetVersion,
    });
    expect(inv2Res.kind).toBe("ACCEPTED");
    if (inv2Res.kind === "ACCEPTED") {
      const revInvRes = await adminService.executeCommand(adminActor, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RevokeInvitation",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "revoke-inv-2",
        invitationId: inv2Res.objectId,
        reason: "No longer needed",
        expectedAuthSetVersion: stores.state.guard.authSetVersion,
      });
      expect(revInvRes.kind).toBe("ACCEPTED");
    }
    expect(
      await completeAuthenticatedSignIn({
        txPort: stores,
        authStore: stores,
        auditStore: stores,
        verifiedIdentity: {
          issuer: ISSUER,
          subject: "revoked-user",
          authTime: "2026-12-26T12:00:00.000Z",
          upstreamExpiresAt: "2026-12-26T20:00:00.000Z",
          assurance: makePrincipal().assurance,
        },
        requestId: generateOpaqueId("req_"),
      }),
    ).toEqual({ kind: "DENIED", code: "INVITATION_REVOKED" });

    // 9. Logout revokes admin session, and subsequent replay is denied with SESSION_REVOKED (no disclosure!)
    const logoutRes = await logoutSession({
      txPort: stores,
      authStore: stores,
      auditStore: stores,
      principalId: admin.principal.principalId,
      sessionId: admin.session.sessionId,
      requestId: generateOpaqueId("req_"),
    });
    expect(logoutRes.kind).toBe("REVOKED");

    const replayAfterLogout = await adminService.executeCommand(adminActor, inviteCmd);
    expect(replayAfterLogout).toMatchObject({ kind: "REJECTED", code: "SESSION_REVOKED" });
    const adminPrincipalAuditAfterLogout = await stores.readChain(
      "PRINCIPAL",
      admin.principal.principalId,
    );
    expect(
      adminPrincipalAuditAfterLogout.some(
        (ev) =>
          ev.eventType === "AUTHENTICATION_DENIED" &&
          ev.safeMetadata.errorCode === "SESSION_REVOKED",
      ),
    ).toBe(true);
  });

  it("emits durable AUTHORIZATION_DENIED audit events and replays/rejects concurrent idempotency conflicts in M06AdminServiceV1", async () => {
    const stores = new InMemoryM06Stores();
    const boot = await bootstrapAdmin(stores);
    const adminActor = {
      actorPrincipalId: boot.principal.principalId,
      actorSessionId: boot.session.sessionId,
    };

    // 1. Non-admin principal attempting InvitePrincipal -> emits AUTHORIZATION_DENIED in PRINCIPAL scope
    const invNonAdmin = await new M06AdminServiceV1({
      txPort: stores,
      authStore: stores,
      auditStore: stores,
      idempotencyStore: stores,
    }).executeCommand(adminActor, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "InvitePrincipal",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "invite-non-admin-1",
      targetIssuer: ISSUER,
      targetSubject: "non-admin-sub",
      expiresAt: "2026-12-27T12:00:00.000Z",
      reason: "Non-admin principal",
      expectedAuthSetVersion: stores.state.guard.authSetVersion,
    });
    expect(invNonAdmin.kind).toBe("ACCEPTED");

    const nonAdminSignIn = await completeAuthenticatedSignIn({
      txPort: stores,
      authStore: stores,
      auditStore: stores,
      verifiedIdentity: {
        issuer: ISSUER,
        subject: "non-admin-sub",
        authTime: "2026-12-26T12:00:00.000Z",
        upstreamExpiresAt: "2026-12-26T20:00:00.000Z",
        assurance: makePrincipal().assurance,
      },
      requestId: generateOpaqueId("req_"),
    });
    expect(nonAdminSignIn.kind).toBe("AUTHENTICATED");
    if (nonAdminSignIn.kind !== "AUTHENTICATED") return;

    const deniedReqId = generateOpaqueId("req_");
    const deniedRes = await new M06AdminServiceV1({
      txPort: stores,
      authStore: stores,
      auditStore: stores,
      idempotencyStore: stores,
    }).executeCommand(
      {
        actorPrincipalId: nonAdminSignIn.principal.principalId,
        actorSessionId: nonAdminSignIn.session.sessionId,
      },
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "InvitePrincipal",
        requestId: deniedReqId,
        idempotencyKey: "unauthorized-invite-1",
        targetIssuer: ISSUER,
        targetSubject: "someone-else",
        expiresAt: "2026-12-27T12:00:00.000Z",
        reason: "Unauthorized attempt",
        expectedAuthSetVersion: stores.state.guard.authSetVersion,
      },
    );
    expect(deniedRes).toMatchObject({ kind: "REJECTED", code: "ROLE_NOT_AUTHORIZED" });
    const nonAdminAudit = await stores.readChain("PRINCIPAL", nonAdminSignIn.principal.principalId);
    expect(
      nonAdminAudit.some(
        (ev) =>
          ev.eventType === "AUTHORIZATION_DENIED" &&
          ev.requestId === deniedReqId &&
          ev.safeMetadata.errorCode === "ROLE_NOT_AUTHORIZED" &&
          ev.safeMetadata.commandOrQueryKind === "InvitePrincipal",
      ),
    ).toBe(true);

    // 2. Concurrent 5-tuple idempotency conflict: reload incumbent and replay when canonical bytes match
    const raceCmd = {
      schemaVersion: "M06_COMMAND_V1" as const,
      commandKind: "InvitePrincipal" as const,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "concurrent-race-key-2",
      targetIssuer: ISSUER,
      targetSubject: "race-target-user-2",
      expiresAt: "2026-12-27T12:00:00.000Z",
      reason: "Concurrent invite",
      expectedAuthSetVersion: stores.state.guard.authSetVersion,
    };

    const tupleKey = (tuple: Parameters<typeof stores.findCommandIdempotencyRecord>[1]): string =>
      `${tuple.principalId}|${tuple.commandKind}|${tuple.objectScopeKind}|${tuple.objectScopeId}|${tuple.encodedKey}`;
    const committedIncumbents = new Map<
      string,
      Parameters<typeof stores.insertCommandIdempotencyRecord>[1]
    >();

    let simulatedRaceConflictTriggered = false;
    const raceStore: Pick<
      InMemoryM06Stores,
      "findCommandIdempotencyRecord" | "insertCommandIdempotencyRecord"
    > = {
      findCommandIdempotencyRecord: (_tx, tuple) =>
        Promise.resolve(committedIncumbents.get(tupleKey(tuple))),
      insertCommandIdempotencyRecord: (_tx, record) => {
        if (!simulatedRaceConflictTriggered) {
          // Concurrent winner commits identical record right before loser's insert!
          committedIncumbents.set(tupleKey(record), record);
          simulatedRaceConflictTriggered = true;
          return Promise.resolve("CONFLICT" as const);
        }
        committedIncumbents.set(tupleKey(record), record);
        return Promise.resolve("INSERTED" as const);
      },
    };
    const raceService = new M06AdminServiceV1({
      txPort: stores,
      authStore: stores,
      auditStore: stores,
      idempotencyStore: raceStore,
    });
    const replayedWinner = await raceService.executeCommand(adminActor, raceCmd);
    expect(replayedWinner.kind).toBe("ACCEPTED");
    if (replayedWinner.kind === "ACCEPTED") {
      expect(replayedWinner.replayed).toBe(true);
    }

    // 3. Concurrent conflict with DIFFERENT canonical payload -> IDEMPOTENCY_KEY_REUSED
    let distinctPass = 0;
    const distinctCmd = {
      ...raceCmd,
      reason: "Different payload colliding on same 5-tuple",
      expectedAuthSetVersion: stores.state.guard.authSetVersion,
    };
    const distinctRaceStore: Pick<
      InMemoryM06Stores,
      "findCommandIdempotencyRecord" | "insertCommandIdempotencyRecord"
    > = {
      findCommandIdempotencyRecord: (_tx, tuple) => {
        distinctPass += 1;
        if (distinctPass === 1) {
          return Promise.resolve(undefined);
        }
        return Promise.resolve(committedIncumbents.get(tupleKey(tuple)));
      },
      insertCommandIdempotencyRecord: () => Promise.resolve("CONFLICT" as const),
    };
    const distinctRaceService = new M06AdminServiceV1({
      txPort: stores,
      authStore: stores,
      auditStore: stores,
      idempotencyStore: distinctRaceStore,
    });
    const conflictRes = await distinctRaceService.executeCommand(adminActor, distinctCmd);
    expect(conflictRes).toMatchObject({ kind: "CONFLICT", code: "IDEMPOTENCY_KEY_REUSED" });
  });
});

// ===========================================================================
// 5. TestAuthenticatorV1 Production Guard & Signed Fixture Verification
// ===========================================================================

describe("@ai-ark/security/test-authenticator", () => {
  it("is never exported from the main @ai-ark/security barrel", () => {
    expect("TestAuthenticatorV1" in securityBarrel).toBe(false);
    expect("createSignedTestAssertion" in securityBarrel).toBe(false);
  });

  it("throws immediately outside NODE_ENV=test or without allowTestAuthenticator=true", () => {
    const originalNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      expect(
        () =>
          new TestAuthenticatorV1({ allowTestAuthenticator: true, signingSecret: "test-secret" }),
      ).toThrow();

      process.env.NODE_ENV = "development";
      expect(
        () =>
          new TestAuthenticatorV1({ allowTestAuthenticator: true, signingSecret: "test-secret" }),
      ).toThrow();

      process.env.NODE_ENV = "test";
      expect(
        () =>
          new TestAuthenticatorV1({ allowTestAuthenticator: false, signingSecret: "test-secret" }),
      ).toThrow();

      expect(
        () => new TestAuthenticatorV1({ allowTestAuthenticator: true, signingSecret: "" }),
      ).toThrow();
    } finally {
      if (originalNodeEnv === undefined) {
        Reflect.deleteProperty(process.env, "NODE_ENV");
      } else {
        process.env.NODE_ENV = originalNodeEnv;
      }
    }
  });

  it("verifies valid short-lived HMAC-SHA256 fixture assertions and rejects tampered/expired/unsigned inputs", async () => {
    const secret = generate256BitTokenHex();
    const auth = new TestAuthenticatorV1({
      allowTestAuthenticator: true,
      signingSecret: secret,
      allowedIssuers: [ISSUER],
    });
    expect(auth.adapterKind).toBe("TEST");
    expect(auth.isConfigured).toBe(true);

    const assertion = createSignedTestAssertion(
      {
        issuer: ISSUER,
        subject: "reviewer-1",
        authTime: "2026-12-26T11:59:00.000Z",
        expiresAt: "2026-12-26T12:04:00.000Z",
        upstreamExpiresAt: "2026-12-26T18:00:00.000Z",
        assurance: makePrincipal().assurance,
      },
      secret,
    );

    const verified = await auth.verifyTestAssertion(assertion, BASE_NOW);
    expect(verified.kind).toBe("VERIFIED");
    if (verified.kind === "VERIFIED") {
      expect(verified.identity.subject).toBe("reviewer-1");
      expect(verified.identity.issuer).toBe(ISSUER);
    }

    // Expired -> AUTH_EXPIRED
    expect(await auth.verifyTestAssertion(assertion, new Date("2026-12-26T12:05:00.000Z"))).toEqual(
      { kind: "DENIED", code: "AUTH_EXPIRED" },
    );

    // Tampered signature -> AUTH_INVALID
    expect(await auth.verifyTestAssertion(`${assertion}x`, BASE_NOW)).toEqual({
      kind: "DENIED",
      code: "AUTH_INVALID",
    });

    // Wrong signing secret -> AUTH_INVALID
    const wrongSecretAssertion = createSignedTestAssertion(
      {
        issuer: ISSUER,
        subject: "reviewer-1",
        authTime: "2026-12-26T11:59:00.000Z",
        expiresAt: "2026-12-26T12:04:00.000Z",
        assurance: makePrincipal().assurance,
      },
      "different-secret",
    );
    expect(await auth.verifyTestAssertion(wrongSecretAssertion, BASE_NOW)).toEqual({
      kind: "DENIED",
      code: "AUTH_INVALID",
    });

    // Unsigned header string -> AUTH_INVALID
    expect(await auth.verifyTestAssertion("X-User: admin", BASE_NOW)).toEqual({
      kind: "DENIED",
      code: "AUTH_INVALID",
    });

    // Disallowed issuer -> AUTH_INVALID
    const wrongIssuerAssertion = createSignedTestAssertion(
      {
        issuer: "https://evil.example",
        subject: "reviewer-1",
        authTime: "2026-12-26T11:59:00.000Z",
        expiresAt: "2026-12-26T12:04:00.000Z",
        assurance: makePrincipal().assurance,
      },
      secret,
    );
    expect(await auth.verifyTestAssertion(wrongIssuerAssertion, BASE_NOW)).toEqual({
      kind: "DENIED",
      code: "AUTH_INVALID",
    });
  });
});
