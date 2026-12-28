import {
  AssignRoleCommandV1Schema,
  AuthTransitionV1Schema,
  canonicalJsonM03,
  compareUnsignedUtf8,
  computeAcceptedCommandResultFingerprint,
  computeAuthTransitionFingerprint,
  computeDelegationGrantFingerprint,
  computeInvitationGrantFingerprint,
  computeRoleAssignmentFingerprint,
  DelegationGrantV1Schema,
  encodeM06IdempotencyKeyForDatabase,
  GrantDelegationCommandV1Schema,
  InvitationGrantV1Schema,
  InvitePrincipalCommandV1Schema,
  M06_EMPTY_OPAQUE_VERSIONS,
  M06_GLOBAL_AUTH_SCOPE_ID,
  M06_LIMITS,
  M06CommandResultV1Schema,
  PrincipalRecordV1Schema,
  RevokeDelegationCommandV1Schema,
  RevokeInvitationCommandV1Schema,
  RevokeRoleCommandV1Schema,
  RoleAssignmentV1Schema,
  sha256HexM06,
  type AuthenticatedPrincipalV1,
  type AuthTransitionV1,
  type DelegationGrantV1,
  type InvitationGrantV1,
  type M06AuditStorePortV1,
  type M06AuthenticationErrorCode,
  type M06AuthStorePortV1,
  type M06CommandResultV1,
  type M06EditorialStorePortV1,
  type M06IdempotencyTupleV1,
  type M06ObjectScopeKind,
  type M06OpaqueVersionsV1,
  type M06SerializableTxContextV1,
  type M06TransactionPortV1,
  type M06VerifiedIdentityAssertionV1,
  type PrincipalRecordV1,
  type RoleAssignmentV1,
  type SessionRecordV1,
} from "@ai-ark/contracts";

import {
  appendScopedAuditEventsInTx,
  M06AuditUnavailableError,
  type M06AuditEventDraftV1,
} from "./bootstrap.js";
import { recordAuthenticationDeniedAudit, recordAuthorizationDeniedAudit } from "./denial-audit.js";
import {
  evaluateAuthorization,
  evaluateDelegationStatus,
  evaluateInvitationStatus,
  getActiveRoleAssignments,
} from "./policy.js";
import {
  createSessionRecord,
  generateOpaqueId,
  revokeSessionRecord,
  verifySession,
} from "./session.js";

export type M06AdminCommandV1 =
  | ReturnType<typeof InvitePrincipalCommandV1Schema.parse>
  | ReturnType<typeof RevokeInvitationCommandV1Schema.parse>
  | ReturnType<typeof AssignRoleCommandV1Schema.parse>
  | ReturnType<typeof RevokeRoleCommandV1Schema.parse>
  | ReturnType<typeof GrantDelegationCommandV1Schema.parse>
  | ReturnType<typeof RevokeDelegationCommandV1Schema.parse>;

export type M06IdempotencyStoreSubsetV1 = Pick<
  M06EditorialStorePortV1,
  "findCommandIdempotencyRecord" | "insertCommandIdempotencyRecord"
>;

export interface M06AdminServiceDependenciesV1 {
  readonly txPort: M06TransactionPortV1;
  readonly authStore: M06AuthStorePortV1;
  readonly auditStore: M06AuditStorePortV1;
  readonly idempotencyStore?: M06IdempotencyStoreSubsetV1;
}

export interface M06ActorSessionContextV1 {
  readonly actorSessionId: string;
  readonly actorPrincipalId: string;
}

interface AdminDenialAuditPayloadV1 {
  readonly kind: "AUTHENTICATION_DENIED" | "AUTHORIZATION_DENIED";
  readonly errorCode:
    | M06AuthenticationErrorCode
    | "ROLE_NOT_AUTHORIZED"
    | "OBJECT_NOT_AUTHORIZED"
    | "STATE_NOT_AUTHORIZED"
    | "DELEGATION_REQUIRED"
    | "DELEGATION_EXPIRED"
    | "SEPARATION_OF_DUTIES_REQUIRED";
  readonly actorPrincipalIdOrNull: string | null;
  readonly sessionIdOrNull: string | null;
}

class AdminCommandRollbackSignal extends Error {
  public readonly result: M06CommandResultV1;
  public readonly denialAudit: AdminDenialAuditPayloadV1 | undefined;

  public constructor(result: M06CommandResultV1, denialAudit?: AdminDenialAuditPayloadV1) {
    super(result.kind);
    this.name = "AdminCommandRollbackSignal";
    this.result = result;
    this.denialAudit = denialAudit;
  }
}

class AdminIdempotencyConflictRetrySignal extends Error {
  public constructor() {
    super("IDEMPOTENCY_CONFLICT_RETRY");
    this.name = "AdminIdempotencyConflictRetrySignal";
  }
}

function buildAcceptedResult(input: {
  readonly commandKind: M06AdminCommandV1["commandKind"];
  readonly requestId: string;
  readonly objectId: string;
  readonly versions: M06OpaqueVersionsV1;
  readonly createdRecordIdOrNull: string | null;
}): Extract<M06CommandResultV1, { readonly kind: "ACCEPTED" }> {
  const base = {
    schemaVersion: "M06_COMMAND_RESULT_V1" as const,
    kind: "ACCEPTED" as const,
    commandKind: input.commandKind,
    requestId: input.requestId,
    objectId: input.objectId,
    versions: input.versions,
    createdRecordIdOrNull: input.createdRecordIdOrNull,
  };
  return M06CommandResultV1Schema.parse({
    ...base,
    replayed: false,
    resultFingerprint: computeAcceptedCommandResultFingerprint(base),
  }) as Extract<M06CommandResultV1, { readonly kind: "ACCEPTED" }>;
}

function sortedUniqueUtf8(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort(compareUnsignedUtf8);
}

function resolveIdempotencyScope(command: M06AdminCommandV1): {
  readonly objectScopeKind: M06ObjectScopeKind;
  readonly objectScopeId: string;
} {
  switch (command.commandKind) {
    case "AssignRole":
    case "RevokeRole":
      return { objectScopeKind: "PRINCIPAL", objectScopeId: command.targetPrincipalId };
    case "InvitePrincipal":
    case "RevokeInvitation":
    case "GrantDelegation":
    case "RevokeDelegation":
      return { objectScopeKind: "GLOBAL_AUTH", objectScopeId: M06_GLOBAL_AUTH_SCOPE_ID };
  }
}

async function checkIdempotencyReplayInTx(
  tx: M06SerializableTxContextV1,
  idempotencyStore: M06IdempotencyStoreSubsetV1 | undefined,
  actor: AuthenticatedPrincipalV1,
  command: M06AdminCommandV1,
): Promise<
  | {
      readonly kind: "NEW";
      readonly tuple: M06IdempotencyTupleV1;
      readonly canonicalReqHex: string;
    }
  | { readonly kind: "REPLAYED"; readonly result: M06CommandResultV1 }
  | { readonly kind: "REUSED" }
  | { readonly kind: "INTEGRITY_FAILED" }
> {
  const scope = resolveIdempotencyScope(command);
  const tuple: M06IdempotencyTupleV1 = {
    principalId: actor.principalId,
    commandKind: command.commandKind,
    objectScopeKind: scope.objectScopeKind,
    objectScopeId: scope.objectScopeId,
    encodedKey: encodeM06IdempotencyKeyForDatabase(command.idempotencyKey),
  };
  const canonicalReqBytes = Buffer.from(canonicalJsonM03(command), "utf8");
  const canonicalReqHex = canonicalReqBytes.toString("hex");
  if (idempotencyStore === undefined) {
    return { kind: "NEW", tuple, canonicalReqHex };
  }
  const existing = await idempotencyStore.findCommandIdempotencyRecord(tx, tuple);
  if (existing === undefined) {
    return { kind: "NEW", tuple, canonicalReqHex };
  }
  // Exact canonical byte equality (never hash equality alone, §7).
  if (existing.canonicalRequestBytesHex !== canonicalReqHex) {
    return { kind: "REUSED" };
  }
  const storedResultBytes = Buffer.from(existing.canonicalResultBytesHex, "hex");
  if (sha256HexM06(storedResultBytes) !== existing.resultSha256) {
    return { kind: "INTEGRITY_FAILED" };
  }
  try {
    const parsed = M06CommandResultV1Schema.parse(JSON.parse(storedResultBytes.toString("utf8")));
    if (parsed.kind !== "ACCEPTED") {
      return { kind: "INTEGRITY_FAILED" };
    }
    return {
      kind: "REPLAYED",
      result: {
        ...parsed,
        replayed: true,
      },
    };
  } catch {
    return { kind: "INTEGRITY_FAILED" };
  }
}

async function persistIdempotencyRecordInTx(
  tx: M06SerializableTxContextV1,
  idempotencyStore: M06IdempotencyStoreSubsetV1 | undefined,
  tuple: M06IdempotencyTupleV1,
  canonicalReqHex: string,
  acceptedResult: Extract<M06CommandResultV1, { readonly kind: "ACCEPTED" }>,
): Promise<void> {
  if (idempotencyStore === undefined) {
    return;
  }
  const reqBytes = Buffer.from(canonicalReqHex, "hex");
  const canonicalResultBytes = Buffer.from(canonicalJsonM03(acceptedResult), "utf8");
  const insertOutcome = await idempotencyStore.insertCommandIdempotencyRecord(tx, {
    ...tuple,
    requestFingerprint: sha256HexM06(reqBytes),
    canonicalRequestBytesHex: canonicalReqHex,
    canonicalResultBytesHex: canonicalResultBytes.toString("hex"),
    resultSha256: sha256HexM06(canonicalResultBytes),
    createdAt: tx.dbNowIso,
  });
  if (insertOutcome === "CONFLICT") {
    throw new AdminIdempotencyConflictRetrySignal();
  }
}

export class M06AdminServiceV1 {
  readonly #deps: M06AdminServiceDependenciesV1;

  public constructor(deps: M06AdminServiceDependenciesV1) {
    this.#deps = deps;
  }

  public async executeCommand(
    actorContext: M06ActorSessionContextV1,
    rawCommand: unknown,
  ): Promise<M06CommandResultV1> {
    const parsed = this.#parseAdminCommand(rawCommand);
    if (!parsed.ok) {
      return {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "SCHEMA_INVALID",
      };
    }
    const command = parsed.command;

    // On concurrent 5-tuple idempotency unique conflict, roll back completely and execute one
    // fresh authorized transaction to validate & replay the incumbent (§13).
    for (let idempotencyPass = 0; idempotencyPass < 2; idempotencyPass += 1) {
      try {
        return await this.#deps.txPort.withSerializableTransaction(async (tx) => {
          const dbNow = new Date(tx.dbNowIso);

          // Lock order step 1: singleton global_auth_guard.
          const guard = await this.#deps.authStore.lockGlobalAuthGuard(tx);

          // Determine principals to lock in canonical unsigned UTF-8 order (lock order step 2).
          const principalIdsToLock: string[] = [actorContext.actorPrincipalId];
          let delegationForRevoke: DelegationGrantV1 | undefined;
          if (
            command.commandKind === "AssignRole" ||
            command.commandKind === "RevokeRole" ||
            command.commandKind === "GrantDelegation"
          ) {
            principalIdsToLock.push(command.targetPrincipalId);
          } else if (command.commandKind === "RevokeDelegation") {
            delegationForRevoke = await this.#deps.authStore.findDelegationById(
              tx,
              command.delegationId,
            );
            if (delegationForRevoke !== undefined) {
              principalIdsToLock.push(delegationForRevoke.principalId);
            }
          }

          const locked = await this.#deps.authStore.lockPrincipalsAndSessionsInOrder(
            tx,
            sortedUniqueUtf8(principalIdsToLock),
            [actorContext.actorSessionId],
          );

          const principalById = new Map(
            locked.principals.map((principal) => [principal.principalId, principal]),
          );
          const actorPrincipal = principalById.get(actorContext.actorPrincipalId);
          const actorSession = locked.sessions.find(
            (session) => session.sessionId === actorContext.actorSessionId,
          );

          // Re-verify session on every command (§4.1, §7).
          const sessionCheck = verifySession({
            session: actorSession,
            principal: actorPrincipal,
            now: dbNow,
          });
          if (!sessionCheck.ok) {
            throw new AdminCommandRollbackSignal(
              {
                schemaVersion: "M06_COMMAND_RESULT_V1",
                kind: "REJECTED",
                requestIdOrNull: command.requestId,
                code: sessionCheck.code,
                blockerCodes: [],
              },
              {
                kind: "AUTHENTICATION_DENIED",
                errorCode: sessionCheck.code,
                actorPrincipalIdOrNull: actorPrincipal?.principalId ?? null,
                sessionIdOrNull: null,
              },
            );
          }
          const actor = sessionCheck.principal;

          // Authorize global ADMIN + fresh MFA (§4.2).
          const actorAssignments = await this.#deps.authStore.listRoleAssignmentsForPrincipal(
            tx,
            actor.principalId,
          );
          const actorTransitions = await this.#deps.authStore.listAuthTransitionsForTargets(
            tx,
            "ROLE_ASSIGNMENT",
            actorAssignments.map((assignment) => assignment.assignmentId),
          );
          const activeActorRoles = getActiveRoleAssignments(actorAssignments, actorTransitions);

          const authDecision = evaluateAuthorization({
            principal: actor,
            activeRoles: activeActorRoles,
            requiredCapability: "ROLE_MANAGE",
            resourceIdentityIdOrNull: null,
            now: dbNow,
          });
          if (!authDecision.allowed) {
            throw new AdminCommandRollbackSignal(
              {
                schemaVersion: "M06_COMMAND_RESULT_V1",
                kind: "REJECTED",
                requestIdOrNull: command.requestId,
                code: authDecision.code,
                blockerCodes: [],
              },
              {
                kind: "AUTHORIZATION_DENIED",
                errorCode: authDecision.code,
                actorPrincipalIdOrNull: actor.principalId,
                sessionIdOrNull: actor.sessionId,
              },
            );
          }

          // Idempotency check AFTER full re-auth/re-authz/MFA (§7).
          const idempotency = await checkIdempotencyReplayInTx(
            tx,
            this.#deps.idempotencyStore,
            actor,
            command,
          );
          if (idempotency.kind === "REPLAYED") {
            return idempotency.result;
          }
          if (idempotency.kind === "REUSED") {
            throw new AdminCommandRollbackSignal({
              schemaVersion: "M06_COMMAND_RESULT_V1",
              kind: "CONFLICT",
              requestId: command.requestId,
              code: "IDEMPOTENCY_KEY_REUSED",
              currentVersionsOrNull: null,
            });
          }
          if (idempotency.kind === "INTEGRITY_FAILED") {
            throw new AdminCommandRollbackSignal({
              schemaVersion: "M06_COMMAND_RESULT_V1",
              kind: "FAILED",
              requestIdOrNull: command.requestId,
              code: "PERSISTENCE_INTEGRITY_FAILED",
            });
          }

          // Global authSetVersion OCC guard.
          if (command.expectedAuthSetVersion !== guard.authSetVersion) {
            const targetPrincipal =
              "targetPrincipalId" in command
                ? principalById.get(command.targetPrincipalId)
                : undefined;
            throw new AdminCommandRollbackSignal({
              schemaVersion: "M06_COMMAND_RESULT_V1",
              kind: "CONFLICT",
              requestId: command.requestId,
              code: "AUTHORIZATION_CONFLICT",
              currentVersionsOrNull: {
                ...M06_EMPTY_OPAQUE_VERSIONS,
                authSetVersionOrNull: guard.authSetVersion,
                targetRoleAssignmentsVersionOrNull: targetPrincipal?.roleAssignmentsVersion ?? null,
              },
            });
          }

          const nextAuthSetVersion = guard.authSetVersion + 1;

          let acceptedResult: Extract<M06CommandResultV1, { readonly kind: "ACCEPTED" }>;
          switch (command.commandKind) {
            case "InvitePrincipal":
              acceptedResult = await this.#handleInvitePrincipal(
                tx,
                actor,
                command,
                guard.authSetVersion,
                nextAuthSetVersion,
                dbNow,
              );
              break;
            case "RevokeInvitation":
              acceptedResult = await this.#handleRevokeInvitation(
                tx,
                actor,
                command,
                guard.authSetVersion,
                nextAuthSetVersion,
              );
              break;
            case "AssignRole":
              acceptedResult = await this.#handleAssignRole(
                tx,
                actor,
                command,
                principalById.get(command.targetPrincipalId),
                guard.authSetVersion,
                nextAuthSetVersion,
              );
              break;
            case "RevokeRole":
              acceptedResult = await this.#handleRevokeRole(
                tx,
                actor,
                command,
                principalById.get(command.targetPrincipalId),
                guard.authSetVersion,
                nextAuthSetVersion,
              );
              break;
            case "GrantDelegation":
              acceptedResult = await this.#handleGrantDelegation(
                tx,
                actor,
                command,
                principalById.get(command.targetPrincipalId),
                guard.authSetVersion,
                nextAuthSetVersion,
                dbNow,
              );
              break;
            case "RevokeDelegation":
              acceptedResult = await this.#handleRevokeDelegation(
                tx,
                actor,
                command,
                delegationForRevoke,
                guard.authSetVersion,
                nextAuthSetVersion,
              );
              break;
          }

          await persistIdempotencyRecordInTx(
            tx,
            this.#deps.idempotencyStore,
            idempotency.tuple,
            idempotency.canonicalReqHex,
            acceptedResult,
          );

          return acceptedResult;
        });
      } catch (error) {
        if (error instanceof AdminIdempotencyConflictRetrySignal) {
          if (idempotencyPass === 0) {
            continue;
          }
          return {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "CONFLICT",
            requestId: command.requestId,
            code: "IDEMPOTENCY_KEY_REUSED",
            currentVersionsOrNull: null,
          };
        }
        if (error instanceof AdminCommandRollbackSignal) {
          if (error.denialAudit !== undefined) {
            if (error.denialAudit.kind === "AUTHORIZATION_DENIED") {
              await recordAuthorizationDeniedAudit({
                txPort: this.#deps.txPort,
                auditStore: this.#deps.auditStore,
                actorPrincipalId:
                  error.denialAudit.actorPrincipalIdOrNull ?? actorContext.actorPrincipalId,
                sessionIdOrNull: error.denialAudit.sessionIdOrNull,
                requestId: command.requestId,
                errorCode: error.denialAudit.errorCode,
                commandOrQueryKind: command.commandKind,
                requiredCapabilityOrNull: "ROLE_MANAGE",
                resourceIdentityIdOrNull: null,
                reviewIdOrNull: null,
                preferredScopeKind: "PRINCIPAL",
              });
            } else {
              await recordAuthenticationDeniedAudit({
                txPort: this.#deps.txPort,
                auditStore: this.#deps.auditStore,
                errorCode: error.denialAudit.errorCode as M06AuthenticationErrorCode,
                routeKey: `ADMIN:${command.commandKind}`,
                requestId: command.requestId,
                transactionIdOrNull: null,
                knownPrincipalIdOrNull: error.denialAudit.actorPrincipalIdOrNull,
              });
            }
          }
          return error.result;
        }
        if (error instanceof M06AuditUnavailableError) {
          return {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "FAILED",
            requestIdOrNull: command.requestId,
            code: "AUDIT_UNAVAILABLE",
          };
        }
        const errCode =
          error !== null && typeof error === "object" && "code" in error
            ? (error as { readonly code?: unknown }).code
            : undefined;
        if (
          errCode === "SERIALIZATION_RETRY_EXHAUSTED" ||
          errCode === "40001" ||
          errCode === "40P01"
        ) {
          return {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "FAILED",
            requestIdOrNull: command.requestId,
            code: "SERIALIZATION_RETRY_EXHAUSTED",
          };
        }
        return {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "FAILED",
          requestIdOrNull: command.requestId,
          code: "PERSISTENCE_UNAVAILABLE",
        };
      }
    }

    return {
      schemaVersion: "M06_COMMAND_RESULT_V1",
      kind: "FAILED",
      requestIdOrNull: command.requestId,
      code: "PERSISTENCE_UNAVAILABLE",
    };
  }

  #parseAdminCommand(
    raw: unknown,
  ): { readonly ok: true; readonly command: M06AdminCommandV1 } | { readonly ok: false } {
    if (typeof raw !== "object" || raw === null || !("commandKind" in raw)) {
      return { ok: false };
    }
    const kind = (raw as { readonly commandKind: unknown }).commandKind;
    switch (kind) {
      case "InvitePrincipal": {
        const res = InvitePrincipalCommandV1Schema.safeParse(raw);
        return res.success ? { ok: true, command: res.data } : { ok: false };
      }
      case "RevokeInvitation": {
        const res = RevokeInvitationCommandV1Schema.safeParse(raw);
        return res.success ? { ok: true, command: res.data } : { ok: false };
      }
      case "AssignRole": {
        const res = AssignRoleCommandV1Schema.safeParse(raw);
        return res.success ? { ok: true, command: res.data } : { ok: false };
      }
      case "RevokeRole": {
        const res = RevokeRoleCommandV1Schema.safeParse(raw);
        return res.success ? { ok: true, command: res.data } : { ok: false };
      }
      case "GrantDelegation": {
        const res = GrantDelegationCommandV1Schema.safeParse(raw);
        return res.success ? { ok: true, command: res.data } : { ok: false };
      }
      case "RevokeDelegation": {
        const res = RevokeDelegationCommandV1Schema.safeParse(raw);
        return res.success ? { ok: true, command: res.data } : { ok: false };
      }
      default:
        return { ok: false };
    }
  }

  async #handleInvitePrincipal(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    command: Extract<M06AdminCommandV1, { readonly commandKind: "InvitePrincipal" }>,
    currentAuthSetVersion: number,
    nextAuthSetVersion: number,
    dbNow: Date,
  ): Promise<Extract<M06CommandResultV1, { readonly kind: "ACCEPTED" }>> {
    if (Date.parse(command.expiresAt) <= dbNow.getTime()) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: command.requestId,
        code: "SCHEMA_INVALID",
      });
    }

    const invitationId = generateOpaqueId("inv_");
    const body = {
      schemaVersion: "M06_INVITATION_GRANT_V1" as const,
      invitationId,
      issuer: command.targetIssuer,
      subject: command.targetSubject,
      expiresAt: command.expiresAt,
      isBootstrap: false,
      reason: command.reason,
      createdByPrincipalIdOrSystem: actor.principalId,
      createdAt: tx.dbNowIso,
    };
    const invitation: InvitationGrantV1 = InvitationGrantV1Schema.parse({
      ...body,
      recordFingerprint: computeInvitationGrantFingerprint(body),
    });

    await this.#deps.authStore.insertInvitation(tx, invitation);
    await this.#deps.authStore.updateGlobalAuthGuard(tx, currentAuthSetVersion, {
      id: "global-auth",
      authSetVersion: nextAuthSetVersion,
      bootstrapCompleted: true,
    });

    await appendScopedAuditEventsInTx(tx, this.#deps.auditStore, [
      {
        scopeKind: "GLOBAL_AUTH",
        scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
        eventType: "INVITATION_CREATED",
        actorPrincipalIdOrSystem: actor.principalId,
        sessionIdOrNull: actor.sessionId,
        requestId: command.requestId,
        subjectType: "INVITATION",
        subjectId: invitationId,
        occurredAt: tx.dbNowIso,
        safeMetadata: {
          invitationId,
          authSetVersion: nextAuthSetVersion,
          expiresAt: command.expiresAt,
          isBootstrap: false,
        },
      },
    ]);

    return buildAcceptedResult({
      commandKind: "InvitePrincipal",
      requestId: command.requestId,
      objectId: invitationId,
      versions: {
        ...M06_EMPTY_OPAQUE_VERSIONS,
        authSetVersionOrNull: nextAuthSetVersion,
      },
      createdRecordIdOrNull: invitationId,
    });
  }

  async #handleRevokeInvitation(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    command: Extract<M06AdminCommandV1, { readonly commandKind: "RevokeInvitation" }>,
    currentAuthSetVersion: number,
    nextAuthSetVersion: number,
  ): Promise<Extract<M06CommandResultV1, { readonly kind: "ACCEPTED" }>> {
    const invitation = await this.#deps.authStore.findInvitationById(tx, command.invitationId);
    if (invitation === undefined) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    const transitions = await this.#deps.authStore.listAuthTransitionsForTargets(tx, "INVITATION", [
      invitation.invitationId,
    ]);
    const existingTerminal = transitions.find(
      (transition) => transition.targetId === invitation.invitationId,
    );
    if (existingTerminal !== undefined) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "STATE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    const transitionId = generateOpaqueId("atr_");
    const transitionBody = {
      schemaVersion: "M06_AUTH_TRANSITION_V1" as const,
      transitionId,
      targetKind: "INVITATION" as const,
      targetId: invitation.invitationId,
      transitionKind: "REVOKED" as const,
      reason: command.reason,
      actorPrincipalIdOrSystem: actor.principalId,
      relatedReviewIdOrNull: null,
      relatedSnapshotIdOrNull: null,
      occurredAt: tx.dbNowIso,
    };
    const transition: AuthTransitionV1 = AuthTransitionV1Schema.parse({
      ...transitionBody,
      recordFingerprint: computeAuthTransitionFingerprint(transitionBody),
    });

    await this.#deps.authStore.insertAuthTransition(tx, transition);
    await this.#deps.authStore.updateGlobalAuthGuard(tx, currentAuthSetVersion, {
      id: "global-auth",
      authSetVersion: nextAuthSetVersion,
      bootstrapCompleted: true,
    });

    await appendScopedAuditEventsInTx(tx, this.#deps.auditStore, [
      {
        scopeKind: "GLOBAL_AUTH",
        scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
        eventType: "INVITATION_REVOKED",
        actorPrincipalIdOrSystem: actor.principalId,
        sessionIdOrNull: actor.sessionId,
        requestId: command.requestId,
        subjectType: "INVITATION",
        subjectId: invitation.invitationId,
        occurredAt: tx.dbNowIso,
        safeMetadata: {
          invitationId: invitation.invitationId,
          transitionId,
          authSetVersion: nextAuthSetVersion,
        },
      },
    ]);

    return buildAcceptedResult({
      commandKind: "RevokeInvitation",
      requestId: command.requestId,
      objectId: invitation.invitationId,
      versions: {
        ...M06_EMPTY_OPAQUE_VERSIONS,
        authSetVersionOrNull: nextAuthSetVersion,
      },
      createdRecordIdOrNull: transitionId,
    });
  }

  async #handleAssignRole(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    command: Extract<M06AdminCommandV1, { readonly commandKind: "AssignRole" }>,
    targetPrincipal: PrincipalRecordV1 | undefined,
    currentAuthSetVersion: number,
    nextAuthSetVersion: number,
  ): Promise<Extract<M06CommandResultV1, { readonly kind: "ACCEPTED" }>> {
    if (command.targetPrincipalId === actor.principalId) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "ROLE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }
    if (targetPrincipal === undefined) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }
    if (targetPrincipal.status !== "ACTIVE") {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "STATE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }
    if (command.expectedTargetRoleAssignmentsVersion !== targetPrincipal.roleAssignmentsVersion) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "AUTHORIZATION_CONFLICT",
        currentVersionsOrNull: {
          ...M06_EMPTY_OPAQUE_VERSIONS,
          authSetVersionOrNull: currentAuthSetVersion,
          targetRoleAssignmentsVersionOrNull: targetPrincipal.roleAssignmentsVersion,
        },
      });
    }

    const existingAssignments = await this.#deps.authStore.listRoleAssignmentsForPrincipal(
      tx,
      targetPrincipal.principalId,
    );
    const existingTransitions = await this.#deps.authStore.listAuthTransitionsForTargets(
      tx,
      "ROLE_ASSIGNMENT",
      existingAssignments.map((assignment) => assignment.assignmentId),
    );
    const activeAssignments = getActiveRoleAssignments(existingAssignments, existingTransitions);

    if (activeAssignments.length >= M06_LIMITS.maxActiveRolesPerPrincipal) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "CAPACITY_EXCEEDED",
      });
    }

    const duplicate = activeAssignments.find(
      (assignment) =>
        assignment.role === command.role &&
        assignment.scopeKind === command.scopeKind &&
        assignment.resourceIdentityIdOrNull === command.resourceIdentityIdOrNull,
    );
    if (duplicate !== undefined) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "AUTHORIZATION_CONFLICT",
        currentVersionsOrNull: {
          ...M06_EMPTY_OPAQUE_VERSIONS,
          authSetVersionOrNull: currentAuthSetVersion,
          targetRoleAssignmentsVersionOrNull: targetPrincipal.roleAssignmentsVersion,
        },
      });
    }

    const assignmentId = generateOpaqueId("ras_");
    const body = {
      schemaVersion: "M06_ROLE_ASSIGNMENT_V1" as const,
      assignmentId,
      principalId: targetPrincipal.principalId,
      role: command.role,
      scopeKind: command.scopeKind,
      resourceIdentityIdOrNull: command.resourceIdentityIdOrNull,
      reason: command.reason,
      grantedByPrincipalIdOrSystem: actor.principalId,
      grantedAt: tx.dbNowIso,
    };
    const assignment: RoleAssignmentV1 = RoleAssignmentV1Schema.parse({
      ...body,
      recordFingerprint: computeRoleAssignmentFingerprint(body),
    });

    const nextTargetVersion = targetPrincipal.roleAssignmentsVersion + 1;
    const updatedPrincipal: PrincipalRecordV1 = PrincipalRecordV1Schema.parse({
      ...targetPrincipal,
      roleAssignmentsVersion: nextTargetVersion,
      updatedAt: tx.dbNowIso,
    });

    await this.#deps.authStore.insertRoleAssignment(tx, assignment);
    await this.#deps.authStore.updatePrincipal(
      tx,
      targetPrincipal.roleAssignmentsVersion,
      updatedPrincipal,
    );
    await this.#deps.authStore.revokeAllSessionsForPrincipal(
      tx,
      targetPrincipal.principalId,
      tx.dbNowIso,
      "ROLE_CHANGED",
    );
    await this.#deps.authStore.updateGlobalAuthGuard(tx, currentAuthSetVersion, {
      id: "global-auth",
      authSetVersion: nextAuthSetVersion,
      bootstrapCompleted: true,
    });

    const auditDrafts: M06AuditEventDraftV1[] = [];
    if (command.scopeKind === "GLOBAL") {
      auditDrafts.push({
        scopeKind: "GLOBAL_AUTH",
        scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
        eventType: "ROLE_ASSIGNED",
        actorPrincipalIdOrSystem: actor.principalId,
        sessionIdOrNull: actor.sessionId,
        requestId: command.requestId,
        subjectType: "ROLE_ASSIGNMENT",
        subjectId: assignmentId,
        occurredAt: tx.dbNowIso,
        safeMetadata: {
          assignmentId,
          targetPrincipalId: targetPrincipal.principalId,
          role: command.role,
          scopeKind: command.scopeKind,
          resourceIdentityIdOrNull: command.resourceIdentityIdOrNull,
          authSetVersion: nextAuthSetVersion,
          targetRoleAssignmentsVersion: nextTargetVersion,
        },
      });
    }
    auditDrafts.push({
      scopeKind: "PRINCIPAL",
      scopeId: targetPrincipal.principalId,
      eventType: "ROLE_ASSIGNED",
      actorPrincipalIdOrSystem: actor.principalId,
      sessionIdOrNull: actor.sessionId,
      requestId: command.requestId,
      subjectType: "ROLE_ASSIGNMENT",
      subjectId: assignmentId,
      occurredAt: tx.dbNowIso,
      safeMetadata: {
        assignmentId,
        targetPrincipalId: targetPrincipal.principalId,
        role: command.role,
        scopeKind: command.scopeKind,
        resourceIdentityIdOrNull: command.resourceIdentityIdOrNull,
        authSetVersion: nextAuthSetVersion,
        targetRoleAssignmentsVersion: nextTargetVersion,
      },
    });

    await appendScopedAuditEventsInTx(tx, this.#deps.auditStore, auditDrafts);

    return buildAcceptedResult({
      commandKind: "AssignRole",
      requestId: command.requestId,
      objectId: targetPrincipal.principalId,
      versions: {
        ...M06_EMPTY_OPAQUE_VERSIONS,
        authSetVersionOrNull: nextAuthSetVersion,
        targetRoleAssignmentsVersionOrNull: nextTargetVersion,
      },
      createdRecordIdOrNull: assignmentId,
    });
  }

  async #handleRevokeRole(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    command: Extract<M06AdminCommandV1, { readonly commandKind: "RevokeRole" }>,
    targetPrincipal: PrincipalRecordV1 | undefined,
    currentAuthSetVersion: number,
    nextAuthSetVersion: number,
  ): Promise<Extract<M06CommandResultV1, { readonly kind: "ACCEPTED" }>> {
    if (targetPrincipal === undefined) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }
    if (command.expectedTargetRoleAssignmentsVersion !== targetPrincipal.roleAssignmentsVersion) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "AUTHORIZATION_CONFLICT",
        currentVersionsOrNull: {
          ...M06_EMPTY_OPAQUE_VERSIONS,
          authSetVersionOrNull: currentAuthSetVersion,
          targetRoleAssignmentsVersionOrNull: targetPrincipal.roleAssignmentsVersion,
        },
      });
    }

    const targetAssignments = await this.#deps.authStore.listRoleAssignmentsForPrincipal(
      tx,
      targetPrincipal.principalId,
    );
    const assignment = targetAssignments.find(
      (entry) => entry.assignmentId === command.assignmentId,
    );
    if (assignment === undefined) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    const transitions = await this.#deps.authStore.listAuthTransitionsForTargets(
      tx,
      "ROLE_ASSIGNMENT",
      [assignment.assignmentId],
    );
    if (transitions.some((transition) => transition.targetId === assignment.assignmentId)) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "STATE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    // Last active global ADMIN removal protection (§4.2, §7).
    if (assignment.role === "ADMIN" && assignment.scopeKind === "GLOBAL") {
      const allGlobalAdmins = await this.#deps.authStore.listAllGlobalAdminAssignments(tx);
      const allAdminTransitions = await this.#deps.authStore.listAuthTransitionsForTargets(
        tx,
        "ROLE_ASSIGNMENT",
        allGlobalAdmins.map((entry) => entry.assignmentId),
      );
      const remainingActiveAdmins = getActiveRoleAssignments(
        allGlobalAdmins,
        allAdminTransitions,
      ).filter((entry) => entry.assignmentId !== assignment.assignmentId);

      let activeRemainingPrincipalCount = 0;
      const checkedPrincipals = new Set<string>();
      for (const candidate of remainingActiveAdmins) {
        if (checkedPrincipals.has(candidate.principalId)) {
          continue;
        }
        checkedPrincipals.add(candidate.principalId);
        const candidatePrincipal = await this.#deps.authStore.findPrincipalById(
          tx,
          candidate.principalId,
        );
        if (candidatePrincipal?.status === "ACTIVE") {
          activeRemainingPrincipalCount += 1;
        }
      }

      if (activeRemainingPrincipalCount === 0) {
        throw new AdminCommandRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: command.requestId,
          code: "LAST_ADMIN_REMOVAL_FORBIDDEN",
          blockerCodes: [],
        });
      }
    }

    // Require a different global ADMIN for role changes (§4.2).
    if (command.targetPrincipalId === actor.principalId) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "ROLE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    const transitionId = generateOpaqueId("atr_");
    const transitionBody = {
      schemaVersion: "M06_AUTH_TRANSITION_V1" as const,
      transitionId,
      targetKind: "ROLE_ASSIGNMENT" as const,
      targetId: assignment.assignmentId,
      transitionKind: "REVOKED" as const,
      reason: command.reason,
      actorPrincipalIdOrSystem: actor.principalId,
      relatedReviewIdOrNull: null,
      relatedSnapshotIdOrNull: null,
      occurredAt: tx.dbNowIso,
    };
    const transition: AuthTransitionV1 = AuthTransitionV1Schema.parse({
      ...transitionBody,
      recordFingerprint: computeAuthTransitionFingerprint(transitionBody),
    });

    const nextTargetVersion = targetPrincipal.roleAssignmentsVersion + 1;
    const updatedPrincipal: PrincipalRecordV1 = PrincipalRecordV1Schema.parse({
      ...targetPrincipal,
      roleAssignmentsVersion: nextTargetVersion,
      updatedAt: tx.dbNowIso,
    });

    await this.#deps.authStore.insertAuthTransition(tx, transition);
    await this.#deps.authStore.updatePrincipal(
      tx,
      targetPrincipal.roleAssignmentsVersion,
      updatedPrincipal,
    );
    await this.#deps.authStore.revokeAllSessionsForPrincipal(
      tx,
      targetPrincipal.principalId,
      tx.dbNowIso,
      "ROLE_CHANGED",
    );
    await this.#deps.authStore.updateGlobalAuthGuard(tx, currentAuthSetVersion, {
      id: "global-auth",
      authSetVersion: nextAuthSetVersion,
      bootstrapCompleted: true,
    });

    const auditDrafts: M06AuditEventDraftV1[] = [];
    if (assignment.scopeKind === "GLOBAL") {
      auditDrafts.push({
        scopeKind: "GLOBAL_AUTH",
        scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
        eventType: "ROLE_REVOKED",
        actorPrincipalIdOrSystem: actor.principalId,
        sessionIdOrNull: actor.sessionId,
        requestId: command.requestId,
        subjectType: "ROLE_ASSIGNMENT",
        subjectId: assignment.assignmentId,
        occurredAt: tx.dbNowIso,
        safeMetadata: {
          assignmentId: assignment.assignmentId,
          transitionId,
          targetPrincipalId: targetPrincipal.principalId,
          role: assignment.role,
          scopeKind: assignment.scopeKind,
          resourceIdentityIdOrNull: assignment.resourceIdentityIdOrNull,
          authSetVersion: nextAuthSetVersion,
          targetRoleAssignmentsVersion: nextTargetVersion,
        },
      });
    }
    auditDrafts.push({
      scopeKind: "PRINCIPAL",
      scopeId: targetPrincipal.principalId,
      eventType: "ROLE_REVOKED",
      actorPrincipalIdOrSystem: actor.principalId,
      sessionIdOrNull: actor.sessionId,
      requestId: command.requestId,
      subjectType: "ROLE_ASSIGNMENT",
      subjectId: assignment.assignmentId,
      occurredAt: tx.dbNowIso,
      safeMetadata: {
        assignmentId: assignment.assignmentId,
        transitionId,
        targetPrincipalId: targetPrincipal.principalId,
        role: assignment.role,
        scopeKind: assignment.scopeKind,
        resourceIdentityIdOrNull: assignment.resourceIdentityIdOrNull,
        authSetVersion: nextAuthSetVersion,
        targetRoleAssignmentsVersion: nextTargetVersion,
      },
    });

    await appendScopedAuditEventsInTx(tx, this.#deps.auditStore, auditDrafts);

    return buildAcceptedResult({
      commandKind: "RevokeRole",
      requestId: command.requestId,
      objectId: targetPrincipal.principalId,
      versions: {
        ...M06_EMPTY_OPAQUE_VERSIONS,
        authSetVersionOrNull: nextAuthSetVersion,
        targetRoleAssignmentsVersionOrNull: nextTargetVersion,
      },
      createdRecordIdOrNull: transitionId,
    });
  }

  async #handleGrantDelegation(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    command: Extract<M06AdminCommandV1, { readonly commandKind: "GrantDelegation" }>,
    targetPrincipal: PrincipalRecordV1 | undefined,
    currentAuthSetVersion: number,
    nextAuthSetVersion: number,
    dbNow: Date,
  ): Promise<Extract<M06CommandResultV1, { readonly kind: "ACCEPTED" }>> {
    // Self-granted delegation is strictly forbidden (§4.2).
    if (command.targetPrincipalId === actor.principalId) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "ROLE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }
    if (targetPrincipal === undefined) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }
    if (targetPrincipal.status !== "ACTIVE") {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "STATE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }
    if (command.expectedTargetRoleAssignmentsVersion !== targetPrincipal.roleAssignmentsVersion) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "AUTHORIZATION_CONFLICT",
        currentVersionsOrNull: {
          ...M06_EMPTY_OPAQUE_VERSIONS,
          authSetVersionOrNull: currentAuthSetVersion,
          targetRoleAssignmentsVersionOrNull: targetPrincipal.roleAssignmentsVersion,
        },
      });
    }

    // Target must hold an active TECHNICAL_REVIEWER assignment covering this resource.
    const targetAssignments = await this.#deps.authStore.listRoleAssignmentsForPrincipal(
      tx,
      targetPrincipal.principalId,
    );
    const targetTransitions = await this.#deps.authStore.listAuthTransitionsForTargets(
      tx,
      "ROLE_ASSIGNMENT",
      targetAssignments.map((entry) => entry.assignmentId),
    );
    const activeTargetRoles = getActiveRoleAssignments(targetAssignments, targetTransitions);
    const hasTechReviewerScope = activeTargetRoles.some(
      (assignment) =>
        assignment.role === "TECHNICAL_REVIEWER" &&
        (assignment.scopeKind === "GLOBAL" ||
          assignment.resourceIdentityIdOrNull === command.resourceIdentityId),
    );
    if (!hasTechReviewerScope) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "ROLE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    // Delegation expiry must be > 0 and <= 24 hours (§4.2).
    const ttlMs = Date.parse(command.expiresAt) - dbNow.getTime();
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > M06_LIMITS.maxDelegationHours * 3600_000) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: command.requestId,
        code: "SCHEMA_INVALID",
      });
    }

    const delegationId = generateOpaqueId("del_");
    const body = {
      schemaVersion: "M06_DELEGATION_GRANT_V1" as const,
      delegationId,
      principalId: targetPrincipal.principalId,
      delegationKind: command.delegationKind,
      resourceIdentityId: command.resourceIdentityId,
      reviewId: command.reviewId,
      blockerCodeOrNull: command.blockerCodeOrNull,
      reason: command.reason,
      grantedByPrincipalId: actor.principalId,
      grantedAt: tx.dbNowIso,
      expiresAt: command.expiresAt,
    };
    const delegation: DelegationGrantV1 = DelegationGrantV1Schema.parse({
      ...body,
      recordFingerprint: computeDelegationGrantFingerprint(body),
    });

    await this.#deps.authStore.insertDelegation(tx, delegation);
    await this.#deps.authStore.updateGlobalAuthGuard(tx, currentAuthSetVersion, {
      id: "global-auth",
      authSetVersion: nextAuthSetVersion,
      bootstrapCompleted: true,
    });

    const safeMetadata = {
      delegationId,
      targetPrincipalId: targetPrincipal.principalId,
      delegationKind: command.delegationKind,
      resourceIdentityId: command.resourceIdentityId,
      reviewId: command.reviewId,
      blockerCodeOrNull: command.blockerCodeOrNull,
      expiresAt: command.expiresAt,
      authSetVersion: nextAuthSetVersion,
    };
    const auditDrafts: M06AuditEventDraftV1[] = [
      {
        scopeKind: "GLOBAL_AUTH",
        scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
        eventType: "DELEGATION_GRANTED",
        actorPrincipalIdOrSystem: actor.principalId,
        sessionIdOrNull: actor.sessionId,
        requestId: command.requestId,
        subjectType: "DELEGATION",
        subjectId: delegationId,
        occurredAt: tx.dbNowIso,
        safeMetadata,
      },
      {
        scopeKind: "PRINCIPAL",
        scopeId: targetPrincipal.principalId,
        eventType: "DELEGATION_GRANTED",
        actorPrincipalIdOrSystem: actor.principalId,
        sessionIdOrNull: actor.sessionId,
        requestId: command.requestId,
        subjectType: "DELEGATION",
        subjectId: delegationId,
        occurredAt: tx.dbNowIso,
        safeMetadata,
      },
    ];

    const resourceHead = await this.#deps.auditStore.readHead(
      tx,
      "RESOURCE",
      command.resourceIdentityId,
    );
    if (resourceHead !== undefined) {
      auditDrafts.push({
        scopeKind: "RESOURCE",
        scopeId: command.resourceIdentityId,
        eventType: "DELEGATION_GRANTED",
        actorPrincipalIdOrSystem: actor.principalId,
        sessionIdOrNull: actor.sessionId,
        requestId: command.requestId,
        subjectType: "DELEGATION",
        subjectId: delegationId,
        occurredAt: tx.dbNowIso,
        safeMetadata,
      });
    }

    await appendScopedAuditEventsInTx(tx, this.#deps.auditStore, auditDrafts);

    return buildAcceptedResult({
      commandKind: "GrantDelegation",
      requestId: command.requestId,
      objectId: delegationId,
      versions: {
        ...M06_EMPTY_OPAQUE_VERSIONS,
        authSetVersionOrNull: nextAuthSetVersion,
        targetRoleAssignmentsVersionOrNull: targetPrincipal.roleAssignmentsVersion,
      },
      createdRecordIdOrNull: delegationId,
    });
  }

  async #handleRevokeDelegation(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    command: Extract<M06AdminCommandV1, { readonly commandKind: "RevokeDelegation" }>,
    delegation: DelegationGrantV1 | undefined,
    currentAuthSetVersion: number,
    nextAuthSetVersion: number,
  ): Promise<Extract<M06CommandResultV1, { readonly kind: "ACCEPTED" }>> {
    if (delegation === undefined) {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    const transitions = await this.#deps.authStore.listAuthTransitionsForTargets(tx, "DELEGATION", [
      delegation.delegationId,
    ]);
    const status = evaluateDelegationStatus(delegation, transitions, new Date(tx.dbNowIso));
    if (status.status === "REVOKED" || status.status === "CONSUMED") {
      throw new AdminCommandRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "STATE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    const transitionId = generateOpaqueId("atr_");
    const transitionBody = {
      schemaVersion: "M06_AUTH_TRANSITION_V1" as const,
      transitionId,
      targetKind: "DELEGATION" as const,
      targetId: delegation.delegationId,
      transitionKind: "REVOKED" as const,
      reason: command.reason,
      actorPrincipalIdOrSystem: actor.principalId,
      relatedReviewIdOrNull: delegation.reviewId,
      relatedSnapshotIdOrNull: null,
      occurredAt: tx.dbNowIso,
    };
    const transition: AuthTransitionV1 = AuthTransitionV1Schema.parse({
      ...transitionBody,
      recordFingerprint: computeAuthTransitionFingerprint(transitionBody),
    });

    await this.#deps.authStore.insertAuthTransition(tx, transition);
    await this.#deps.authStore.updateGlobalAuthGuard(tx, currentAuthSetVersion, {
      id: "global-auth",
      authSetVersion: nextAuthSetVersion,
      bootstrapCompleted: true,
    });

    const safeMetadata = {
      delegationId: delegation.delegationId,
      transitionId,
      targetPrincipalId: delegation.principalId,
      delegationKind: delegation.delegationKind,
      resourceIdentityId: delegation.resourceIdentityId,
      reviewId: delegation.reviewId,
      authSetVersion: nextAuthSetVersion,
    };
    const auditDrafts: M06AuditEventDraftV1[] = [
      {
        scopeKind: "GLOBAL_AUTH",
        scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
        eventType: "DELEGATION_REVOKED",
        actorPrincipalIdOrSystem: actor.principalId,
        sessionIdOrNull: actor.sessionId,
        requestId: command.requestId,
        subjectType: "DELEGATION",
        subjectId: delegation.delegationId,
        occurredAt: tx.dbNowIso,
        safeMetadata,
      },
      {
        scopeKind: "PRINCIPAL",
        scopeId: delegation.principalId,
        eventType: "DELEGATION_REVOKED",
        actorPrincipalIdOrSystem: actor.principalId,
        sessionIdOrNull: actor.sessionId,
        requestId: command.requestId,
        subjectType: "DELEGATION",
        subjectId: delegation.delegationId,
        occurredAt: tx.dbNowIso,
        safeMetadata,
      },
    ];

    const resourceHead = await this.#deps.auditStore.readHead(
      tx,
      "RESOURCE",
      delegation.resourceIdentityId,
    );
    if (resourceHead !== undefined) {
      auditDrafts.push({
        scopeKind: "RESOURCE",
        scopeId: delegation.resourceIdentityId,
        eventType: "DELEGATION_REVOKED",
        actorPrincipalIdOrSystem: actor.principalId,
        sessionIdOrNull: actor.sessionId,
        requestId: command.requestId,
        subjectType: "DELEGATION",
        subjectId: delegation.delegationId,
        occurredAt: tx.dbNowIso,
        safeMetadata,
      });
    }

    await appendScopedAuditEventsInTx(tx, this.#deps.auditStore, auditDrafts);

    return buildAcceptedResult({
      commandKind: "RevokeDelegation",
      requestId: command.requestId,
      objectId: delegation.delegationId,
      versions: {
        ...M06_EMPTY_OPAQUE_VERSIONS,
        authSetVersionOrNull: nextAuthSetVersion,
      },
      createdRecordIdOrNull: transitionId,
    });
  }
}

export type M06SignInCompletionResultV1 =
  | {
      readonly kind: "AUTHENTICATED";
      readonly principal: PrincipalRecordV1;
      readonly session: SessionRecordV1;
      readonly rawSessionToken: string;
      readonly rawCsrfToken: string;
      readonly maxAgeSeconds: number;
      readonly isFirstSignIn: boolean;
    }
  | {
      readonly kind: "DENIED";
      readonly code: M06AuthenticationErrorCode;
    }
  | {
      readonly kind: "FAILED";
      readonly code: "AUDIT_UNAVAILABLE" | "PERSISTENCE_UNAVAILABLE";
    };

class SignInRollbackSignal extends Error {
  public readonly code: M06AuthenticationErrorCode;

  public constructor(code: M06AuthenticationErrorCode) {
    super(code);
    this.name = "SignInRollbackSignal";
    this.code = code;
  }
}

/**
 * Completes an OIDC or test-authenticator sign-in transactionally (§4.1):
 * - Existing active principal: issues a fresh rotated session without touching invitation state.
 * - First sign-in: requires one active, unexpired, single-use invitation bound to exact
 *   (issuer, subject), atomically creates the principal, initializes its PRINCIPAL audit head,
 *   consumes the invitation once, and issues a fresh session.
 */
export async function completeAuthenticatedSignIn(input: {
  readonly txPort: M06TransactionPortV1;
  readonly authStore: M06AuthStorePortV1;
  readonly auditStore: M06AuditStorePortV1;
  readonly verifiedIdentity: M06VerifiedIdentityAssertionV1;
  readonly requestId: string;
}): Promise<M06SignInCompletionResultV1> {
  try {
    return await input.txPort.withSerializableTransaction(async (tx) => {
      const dbNow = new Date(tx.dbNowIso);
      const authTime = new Date(input.verifiedIdentity.authTime);
      const upstreamExpiresAt = new Date(input.verifiedIdentity.upstreamExpiresAt);
      if (
        !Number.isFinite(authTime.getTime()) ||
        !Number.isFinite(upstreamExpiresAt.getTime()) ||
        upstreamExpiresAt.getTime() <= dbNow.getTime()
      ) {
        throw new SignInRollbackSignal("AUTH_EXPIRED");
      }

      const guard = await input.authStore.lockGlobalAuthGuard(tx);
      const existingPrincipal = await input.authStore.findPrincipalByIssuerSubject(
        tx,
        input.verifiedIdentity.issuer,
        input.verifiedIdentity.subject,
      );

      if (existingPrincipal !== undefined) {
        await input.authStore.lockPrincipalsAndSessionsInOrder(
          tx,
          [existingPrincipal.principalId],
          [],
        );
        if (existingPrincipal.status !== "ACTIVE") {
          throw new SignInRollbackSignal("SESSION_REVOKED");
        }
        const createdSession = createSessionRecord({
          principal: existingPrincipal,
          authTime,
          upstreamExpiresAt,
          assurance: input.verifiedIdentity.assurance,
          now: dbNow,
        });
        await input.authStore.insertSession(tx, createdSession.session);
        await appendScopedAuditEventsInTx(tx, input.auditStore, [
          {
            scopeKind: "PRINCIPAL",
            scopeId: existingPrincipal.principalId,
            eventType: "SESSION_AUTHENTICATED",
            actorPrincipalIdOrSystem: existingPrincipal.principalId,
            sessionIdOrNull: createdSession.session.sessionId,
            requestId: input.requestId,
            subjectType: "SESSION",
            subjectId: createdSession.session.sessionId,
            occurredAt: tx.dbNowIso,
            safeMetadata: {
              sessionId: createdSession.session.sessionId,
              principalId: existingPrincipal.principalId,
              roleAssignmentsVersion: existingPrincipal.roleAssignmentsVersion,
              assuranceLevel: input.verifiedIdentity.assurance.level,
              isFirstSignIn: false,
            },
          },
        ]);
        return {
          kind: "AUTHENTICATED" as const,
          principal: existingPrincipal,
          session: createdSession.session,
          rawSessionToken: createdSession.rawSessionToken,
          rawCsrfToken: createdSession.rawCsrfToken,
          maxAgeSeconds: createdSession.maxAgeSeconds,
          isFirstSignIn: false,
        };
      }

      // First sign-in requires one active, unexpired, single-use non-bootstrap invitation.
      const invitations = await input.authStore.listInvitationsForIssuerSubject(
        tx,
        input.verifiedIdentity.issuer,
        input.verifiedIdentity.subject,
      );
      const nonBootstrapInvitations = invitations.filter((inv) => !inv.isBootstrap);
      const invTransitions = await input.authStore.listAuthTransitionsForTargets(
        tx,
        "INVITATION",
        nonBootstrapInvitations.map((inv) => inv.invitationId),
      );

      let sawRevoked = false;
      const activeInvitations: InvitationGrantV1[] = [];
      for (const inv of nonBootstrapInvitations) {
        const status = evaluateInvitationStatus(inv, invTransitions, dbNow);
        if (status.status === "ACTIVE") {
          activeInvitations.push(inv);
        } else if (status.status === "REVOKED") {
          sawRevoked = true;
        }
      }
      activeInvitations.sort((left, right) =>
        compareUnsignedUtf8(left.invitationId, right.invitationId),
      );
      const invitation = activeInvitations[0];
      if (invitation === undefined) {
        throw new SignInRollbackSignal(sawRevoked ? "INVITATION_REVOKED" : "INVITATION_REQUIRED");
      }

      const principalId = generateOpaqueId("pri_");
      const transitionId = generateOpaqueId("atr_");
      const nextAuthSetVersion = guard.authSetVersion + 1;

      const principal: PrincipalRecordV1 = PrincipalRecordV1Schema.parse({
        schemaVersion: "M06_PRINCIPAL_V1",
        principalId,
        issuer: input.verifiedIdentity.issuer,
        subject: input.verifiedIdentity.subject,
        firstInvitationId: invitation.invitationId,
        status: "ACTIVE",
        roleAssignmentsVersion: 1,
        createdAt: tx.dbNowIso,
        updatedAt: tx.dbNowIso,
      });

      const consumeBody = {
        schemaVersion: "M06_AUTH_TRANSITION_V1" as const,
        transitionId,
        targetKind: "INVITATION" as const,
        targetId: invitation.invitationId,
        transitionKind: "CONSUMED" as const,
        reason: "Consumed on first principal sign-in",
        actorPrincipalIdOrSystem: principalId,
        relatedReviewIdOrNull: null,
        relatedSnapshotIdOrNull: null,
        occurredAt: tx.dbNowIso,
      };
      const consumeTransition: AuthTransitionV1 = AuthTransitionV1Schema.parse({
        ...consumeBody,
        recordFingerprint: computeAuthTransitionFingerprint(consumeBody),
      });

      const createdSession = createSessionRecord({
        principal,
        authTime,
        upstreamExpiresAt,
        assurance: input.verifiedIdentity.assurance,
        now: dbNow,
      });

      await input.authStore.insertPrincipal(tx, principal);
      await input.authStore.insertAuthTransition(tx, consumeTransition);
      await input.authStore.insertSession(tx, createdSession.session);
      await input.authStore.updateGlobalAuthGuard(tx, guard.authSetVersion, {
        id: "global-auth",
        authSetVersion: nextAuthSetVersion,
        bootstrapCompleted: guard.bootstrapCompleted,
      });
      await input.auditStore.initializeHead(tx, "PRINCIPAL", principalId);

      await appendScopedAuditEventsInTx(tx, input.auditStore, [
        {
          scopeKind: "GLOBAL_AUTH",
          scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
          eventType: "INVITATION_CONSUMED",
          actorPrincipalIdOrSystem: principalId,
          sessionIdOrNull: createdSession.session.sessionId,
          requestId: input.requestId,
          subjectType: "INVITATION",
          subjectId: invitation.invitationId,
          occurredAt: tx.dbNowIso,
          safeMetadata: {
            invitationId: invitation.invitationId,
            transitionId,
            principalId,
            authSetVersion: nextAuthSetVersion,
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
            assuranceLevel: input.verifiedIdentity.assurance.level,
            isFirstSignIn: true,
          },
        },
      ]);

      return {
        kind: "AUTHENTICATED" as const,
        principal,
        session: createdSession.session,
        rawSessionToken: createdSession.rawSessionToken,
        rawCsrfToken: createdSession.rawCsrfToken,
        maxAgeSeconds: createdSession.maxAgeSeconds,
        isFirstSignIn: true,
      };
    });
  } catch (error) {
    if (error instanceof SignInRollbackSignal) {
      return { kind: "DENIED", code: error.code };
    }
    if (error instanceof M06AuditUnavailableError) {
      return { kind: "FAILED", code: "AUDIT_UNAVAILABLE" };
    }
    return { kind: "FAILED", code: "PERSISTENCE_UNAVAILABLE" };
  }
}

export async function logoutSession(input: {
  readonly txPort: M06TransactionPortV1;
  readonly authStore: M06AuthStorePortV1;
  readonly auditStore: M06AuditStorePortV1;
  readonly principalId: string;
  readonly sessionId: string;
  readonly requestId: string;
}): Promise<
  | { readonly kind: "REVOKED"; readonly session: SessionRecordV1 }
  | { readonly kind: "DENIED"; readonly code: "AUTH_REQUIRED" | "SESSION_REVOKED" }
  | { readonly kind: "FAILED"; readonly code: "AUDIT_UNAVAILABLE" | "PERSISTENCE_UNAVAILABLE" }
> {
  try {
    return await input.txPort.withSerializableTransaction(async (tx) => {
      const locked = await input.authStore.lockPrincipalsAndSessionsInOrder(
        tx,
        [input.principalId],
        [input.sessionId],
      );
      const session = locked.sessions.find((entry) => entry.sessionId === input.sessionId);
      if (session === undefined) {
        throw new SignInRollbackSignal("AUTH_REQUIRED");
      }
      if (session.principalId !== input.principalId) {
        throw new SignInRollbackSignal("AUTH_REQUIRED");
      }
      if (session.revokedAtOrNull !== null) {
        throw new SignInRollbackSignal("SESSION_REVOKED");
      }
      const revoked = revokeSessionRecord(session, tx.dbNowIso, "LOGOUT");
      await input.authStore.updateSession(tx, session.sessionVersion, revoked);
      await appendScopedAuditEventsInTx(tx, input.auditStore, [
        {
          scopeKind: "PRINCIPAL",
          scopeId: input.principalId,
          eventType: "SESSION_REVOKED",
          actorPrincipalIdOrSystem: input.principalId,
          sessionIdOrNull: session.sessionId,
          requestId: input.requestId,
          subjectType: "SESSION",
          subjectId: session.sessionId,
          occurredAt: tx.dbNowIso,
          safeMetadata: {
            sessionId: session.sessionId,
            principalId: input.principalId,
            sessionVersion: revoked.sessionVersion,
            reasonCode: "LOGOUT",
          },
        },
      ]);
      return { kind: "REVOKED" as const, session: revoked };
    });
  } catch (error) {
    if (error instanceof SignInRollbackSignal) {
      return {
        kind: "DENIED",
        code: error.code === "SESSION_REVOKED" ? "SESSION_REVOKED" : "AUTH_REQUIRED",
      };
    }
    if (error instanceof M06AuditUnavailableError) {
      return { kind: "FAILED", code: "AUDIT_UNAVAILABLE" };
    }
    return { kind: "FAILED", code: "PERSISTENCE_UNAVAILABLE" };
  }
}
