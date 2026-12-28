import {
  appendAuditEventsTransactionalV1,
  AuditValidationError,
  type MultiScopeAuditEntryInputV1,
} from "@ai-ark/audit";
import {
  AddReviewerNoteCommandV1Schema,
  AuthTransitionV1Schema,
  canonicalJsonM03,
  compareUnsignedUtf8,
  computeAcceptedCommandResultFingerprint,
  computeAuthTransitionFingerprint,
  computeReviewerNoteFingerprint,
  EditorialReviewWithGuardsV1Schema,
  encodeM06IdempotencyKeyForDatabase,
  EvaluateReviewCommandV1Schema,
  fingerprintM06,
  isM06SoftBlockerCode,
  lookupM06MaterialFieldEntry,
  M06_EMPTY_OPAQUE_VERSIONS,
  M06_FIELD_REGISTRY_V1_SHA256,
  M06_FIELD_REGISTRY_VERSION,
  M06_HARD_BLOCKER_CODES,
  M06_LIMITS,
  M06CommandResultV1Schema,
  M06RequestIdSchema,
  OpenReviewCommandV1Schema,
  OverrideSoftBlockerCommandV1Schema,
  RecordFieldDecisionCommandV1Schema,
  RejectReviewCommandV1Schema,
  ReviewerNoteV1Schema,
  sha256HexM06,
  type AuthenticatedPrincipalV1,
  type AuthTransitionV1,
  type DelegationGrantV1,
  type EditorialReviewWithGuardsV1,
  type GlobalAuthGuardV1,
  type HistoricalDraftClosureReadPortV1,
  type IdentityApprovalClosurePortV1,
  type M05HistoricalDraftClosureV1,
  type M06AuditStorePortV1,
  type M06AuthenticationErrorCode,
  type M06AuthStorePortV1,
  type M06AuthorizationErrorCode,
  type M06Capability,
  type M06CommandResultV1,
  type M06EditorialStorePortV1,
  type M06ExpectedIdentityLineageV1,
  type M06IdempotencyTupleV1,
  type M06ObjectScopeKind,
  type M06OpaqueVersionsV1,
  type M06SerializableTxContextV1,
  type M06SoftBlockerCode,
  type M06TransactionPortV1,
  type RoleAssignmentV1,
  type SourceEvidenceReadPortV1,
} from "@ai-ark/contracts";
import {
  evaluateAuthorization,
  evaluateDelegationStatus,
  generateOpaqueId,
  getActiveRoleAssignments,
  isMfaAssuranceFresh,
  recordAuthenticationDeniedAudit,
  recordAuthorizationDeniedAudit,
  verifySession,
  type M06ActorSessionContextV1,
  type M06AuthorizationDecisionV1,
} from "@ai-ark/security";

import {
  evaluateEditorialBlockers,
  reconcileBlockerTransitions,
  resolveActiveBlockerState,
  validateAndBuildBlockerOverride,
  type M06AdvisoryAcquisitionWarningInputV1,
  type M06SevereSafetyFindingInputV1,
} from "./blockers.js";
import {
  buildNextFieldDecision,
  isFreeTextEditAttempt,
  resolveEffectiveDecisionsByField,
} from "./decisions.js";
import { deriveDraftFieldsFromClosure } from "./fields.js";

export type M06EditorialCommandV1 =
  | ReturnType<typeof OpenReviewCommandV1Schema.parse>
  | ReturnType<typeof RecordFieldDecisionCommandV1Schema.parse>
  | ReturnType<typeof AddReviewerNoteCommandV1Schema.parse>
  | ReturnType<typeof EvaluateReviewCommandV1Schema.parse>
  | ReturnType<typeof OverrideSoftBlockerCommandV1Schema.parse>
  | ReturnType<typeof RejectReviewCommandV1Schema.parse>;

export interface M06EditorialServiceDependenciesV1 {
  readonly txPort: M06TransactionPortV1;
  readonly editorialStore: M06EditorialStorePortV1;
  readonly authStore: M06AuthStorePortV1;
  readonly auditStore: M06AuditStorePortV1;
  readonly historicalDraftClosurePort: HistoricalDraftClosureReadPortV1;
  readonly identityApprovalClosurePort: IdentityApprovalClosurePortV1;
  readonly sourceEvidenceReadPort: SourceEvidenceReadPortV1;
  readonly maxSerializationAttempts?: number;
  readonly advisoryWarningsProvider?: (
    closure: M05HistoricalDraftClosureV1,
  ) => readonly M06AdvisoryAcquisitionWarningInputV1[];
  readonly severeSafetyFindingsProvider?: (
    closure: M05HistoricalDraftClosureV1,
  ) => readonly M06SevereSafetyFindingInputV1[];
}

interface EditorialDenialAuditV1 {
  readonly kind: "AUTHENTICATION_DENIED" | "AUTHORIZATION_DENIED";
  readonly errorCode: M06AuthorizationErrorCode | M06AuthenticationErrorCode;
  readonly actorPrincipalIdOrNull: string | null;
  readonly sessionIdOrNull: string | null;
  readonly requiredCapabilityOrNull: M06Capability | null;
  readonly resourceIdentityIdOrNull: string | null;
  readonly reviewIdOrNull: string | null;
  readonly preferredScopeKind: "PRINCIPAL" | "RESOURCE";
}

class EditorialRollbackSignal extends Error {
  public readonly result: M06CommandResultV1;
  public readonly denialAudit: EditorialDenialAuditV1 | undefined;

  public constructor(result: M06CommandResultV1, denialAudit?: EditorialDenialAuditV1) {
    super(result.kind);
    this.name = "EditorialRollbackSignal";
    this.result = result;
    this.denialAudit = denialAudit;
  }
}

class EditorialIdempotencyConflictRetrySignal extends Error {
  public constructor() {
    super("IDEMPOTENCY_CONFLICT_RETRY");
    this.name = "EditorialIdempotencyConflictRetrySignal";
  }
}

class EditorialAuditFailureError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "EditorialAuditFailureError";
  }
}

function sortedUniqueUtf8(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort(compareUnsignedUtf8);
}

function extractSafeRequestIdOrNull(raw: unknown): string | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const candidate = (raw as Record<string, unknown>).requestId;
  const parsed = M06RequestIdSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

function buildAcceptedResult(input: {
  readonly commandKind: M06EditorialCommandV1["commandKind"];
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

function buildReviewVersions(
  reviewState: EditorialReviewWithGuardsV1,
  overrides?: Partial<M06OpaqueVersionsV1>,
): M06OpaqueVersionsV1 {
  return {
    ...M06_EMPTY_OPAQUE_VERSIONS,
    reviewVersionOrNull: reviewState.review.recordVersion,
    decisionSetVersionOrNull: reviewState.review.decisionSetVersion,
    blockerSetVersionOrNull: reviewState.review.blockerSetVersion,
    noteSetVersionOrNull: reviewState.noteSetVersion,
    overrideSetVersionOrNull: reviewState.overrideSetVersion,
    ...overrides,
  };
}

function resolveIdempotencyScope(command: M06EditorialCommandV1): {
  readonly objectScopeKind: M06ObjectScopeKind;
  readonly objectScopeId: string;
} {
  if (command.commandKind === "OpenReview") {
    return { objectScopeKind: "DRAFT_REVISION", objectScopeId: command.draftRevisionId };
  }
  return { objectScopeKind: "EDITORIAL_REVIEW", objectScopeId: command.reviewId };
}

function buildExpectedIdentityLineage(
  closure: M05HistoricalDraftClosureV1,
): M06ExpectedIdentityLineageV1 {
  const snapshot = closure.acceptedBindingSnapshot;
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

function isSerializationExhaustedError(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "SERIALIZATION_RETRY_EXHAUSTED" || code === "40001" || code === "40P01";
}

function isAuditError(error: unknown): boolean {
  if (error instanceof AuditValidationError || error instanceof EditorialAuditFailureError) {
    return true;
  }
  if (error !== null && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (code === "AUDIT_UNAVAILABLE") return true;
  }
  return false;
}

export class M06EditorialServiceV1 {
  readonly #deps: M06EditorialServiceDependenciesV1;

  public constructor(deps: M06EditorialServiceDependenciesV1) {
    this.#deps = deps;
  }

  public async executeCommand(
    actorContext: M06ActorSessionContextV1,
    rawCommand: unknown,
  ): Promise<M06CommandResultV1> {
    const parsed = this.#parseEditorialCommand(rawCommand);
    if (!parsed.ok) {
      return parsed.result;
    }
    const command = parsed.command;

    // On concurrent 5-tuple idempotency unique conflict, roll back completely and execute one
    // fresh authorized transaction to validate & return the incumbent (§13).
    for (let idempotencyPass = 0; idempotencyPass < 2; idempotencyPass += 1) {
      try {
        return await this.#deps.txPort.withSerializableTransaction(
          async (tx) => this.#executeInTx(tx, actorContext, command),
          {
            maxAttempts: this.#deps.maxSerializationAttempts ?? M06_LIMITS.maxSerializationAttempts,
          },
        );
      } catch (error) {
        if (error instanceof EditorialIdempotencyConflictRetrySignal && idempotencyPass === 0) {
          continue;
        }
        if (error instanceof EditorialRollbackSignal) {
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
                requiredCapabilityOrNull: error.denialAudit.requiredCapabilityOrNull,
                resourceIdentityIdOrNull: error.denialAudit.resourceIdentityIdOrNull,
                reviewIdOrNull: error.denialAudit.reviewIdOrNull,
                preferredScopeKind: error.denialAudit.preferredScopeKind,
              });
            } else {
              await recordAuthenticationDeniedAudit({
                txPort: this.#deps.txPort,
                auditStore: this.#deps.auditStore,
                errorCode: error.denialAudit.errorCode as M06AuthenticationErrorCode,
                routeKey: `EDITORIAL:${command.commandKind}`,
                requestId: command.requestId,
                transactionIdOrNull: null,
                knownPrincipalIdOrNull: error.denialAudit.actorPrincipalIdOrNull,
              });
            }
          }
          return error.result;
        }
        if (isAuditError(error)) {
          return {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "FAILED",
            requestIdOrNull: command.requestId,
            code: "AUDIT_UNAVAILABLE",
          };
        }
        if (isSerializationExhaustedError(error)) {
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

  #parseEditorialCommand(
    rawCommand: unknown,
  ):
    | { readonly ok: true; readonly command: M06EditorialCommandV1 }
    | { readonly ok: false; readonly result: M06CommandResultV1 } {
    const requestIdOrNull = extractSafeRequestIdOrNull(rawCommand);
    if (rawCommand === null || typeof rawCommand !== "object" || Array.isArray(rawCommand)) {
      return {
        ok: false,
        result: {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "MALFORMED",
          requestIdOrNull,
          code: "SCHEMA_INVALID",
        },
      };
    }

    const record = rawCommand as Record<string, unknown>;
    const commandKind = record.commandKind;

    // Detect free-text/wording/URL/new-fact EDIT attempts before generic schema rejection (§6.3).
    if (
      commandKind === "RecordFieldDecision" &&
      record.decision === "EDIT" &&
      isFreeTextEditAttempt(record.replacementOrNull)
    ) {
      return {
        ok: false,
        result: {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull,
          code: "EDIT_REQUIRES_NEW_CLAIM",
          blockerCodes: [],
        },
      };
    }

    // Detect hard-blocker override attempts before generic schema rejection (§8).
    if (
      commandKind === "OverrideSoftBlocker" &&
      typeof record.blockerCode === "string" &&
      (M06_HARD_BLOCKER_CODES as readonly string[]).includes(record.blockerCode)
    ) {
      return {
        ok: false,
        result: {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull,
          code: "BLOCKER_NOT_OVERRIDABLE",
          blockerCodes: [],
        },
      };
    }

    switch (commandKind) {
      case "OpenReview": {
        const parsed = OpenReviewCommandV1Schema.safeParse(rawCommand);
        return parsed.success
          ? { ok: true, command: parsed.data }
          : {
              ok: false,
              result: {
                schemaVersion: "M06_COMMAND_RESULT_V1",
                kind: "MALFORMED",
                requestIdOrNull,
                code: "SCHEMA_INVALID",
              },
            };
      }
      case "RecordFieldDecision": {
        const parsed = RecordFieldDecisionCommandV1Schema.safeParse(rawCommand);
        return parsed.success
          ? { ok: true, command: parsed.data }
          : {
              ok: false,
              result: {
                schemaVersion: "M06_COMMAND_RESULT_V1",
                kind: "MALFORMED",
                requestIdOrNull,
                code: "SCHEMA_INVALID",
              },
            };
      }
      case "AddReviewerNote": {
        const parsed = AddReviewerNoteCommandV1Schema.safeParse(rawCommand);
        return parsed.success
          ? { ok: true, command: parsed.data }
          : {
              ok: false,
              result: {
                schemaVersion: "M06_COMMAND_RESULT_V1",
                kind: "MALFORMED",
                requestIdOrNull,
                code: "SCHEMA_INVALID",
              },
            };
      }
      case "EvaluateReview": {
        const parsed = EvaluateReviewCommandV1Schema.safeParse(rawCommand);
        return parsed.success
          ? { ok: true, command: parsed.data }
          : {
              ok: false,
              result: {
                schemaVersion: "M06_COMMAND_RESULT_V1",
                kind: "MALFORMED",
                requestIdOrNull,
                code: "SCHEMA_INVALID",
              },
            };
      }
      case "OverrideSoftBlocker": {
        const parsed = OverrideSoftBlockerCommandV1Schema.safeParse(rawCommand);
        return parsed.success
          ? { ok: true, command: parsed.data }
          : {
              ok: false,
              result: {
                schemaVersion: "M06_COMMAND_RESULT_V1",
                kind: "MALFORMED",
                requestIdOrNull,
                code: "SCHEMA_INVALID",
              },
            };
      }
      case "RejectReview": {
        const parsed = RejectReviewCommandV1Schema.safeParse(rawCommand);
        return parsed.success
          ? { ok: true, command: parsed.data }
          : {
              ok: false,
              result: {
                schemaVersion: "M06_COMMAND_RESULT_V1",
                kind: "MALFORMED",
                requestIdOrNull,
                code: "SCHEMA_INVALID",
              },
            };
      }
      default:
        return {
          ok: false,
          result: {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "MALFORMED",
            requestIdOrNull,
            code: "SCHEMA_INVALID",
          },
        };
    }
  }

  async #executeInTx(
    tx: M06SerializableTxContextV1,
    actorContext: M06ActorSessionContextV1,
    command: M06EditorialCommandV1,
  ): Promise<M06CommandResultV1> {
    const dbNow = new Date(tx.dbNowIso);

    // Lock order step 1 (§13): lock global_auth_guard before principal/session when auth state
    // may be mutated (OverrideSoftBlocker delegation consumption).
    let globalAuthGuard: GlobalAuthGuardV1 | undefined;
    if (command.commandKind === "OverrideSoftBlocker") {
      globalAuthGuard = await this.#deps.authStore.lockGlobalAuthGuard(tx);
    }

    // Lock order step 2 (§13): lock actor principal & session in unsigned UTF-8 order.
    const lockedAuth = await this.#deps.authStore.lockPrincipalsAndSessionsInOrder(
      tx,
      sortedUniqueUtf8([actorContext.actorPrincipalId]),
      sortedUniqueUtf8([actorContext.actorSessionId]),
    );
    const actorPrincipal = lockedAuth.principals.find(
      (principal) => principal.principalId === actorContext.actorPrincipalId,
    );
    const actorSession = lockedAuth.sessions.find(
      (session) => session.sessionId === actorContext.actorSessionId,
    );

    const sessionCheck = verifySession({
      session: actorSession,
      principal: actorPrincipal,
      now: dbNow,
    });
    if (!sessionCheck.ok) {
      throw new EditorialRollbackSignal(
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
          requiredCapabilityOrNull: null,
          resourceIdentityIdOrNull: null,
          reviewIdOrNull: null,
          preferredScopeKind: "PRINCIPAL",
        },
      );
    }
    const actor = sessionCheck.principal;

    // Load active role assignments for actor.
    const actorAssignments = await this.#deps.authStore.listRoleAssignmentsForPrincipal(
      tx,
      actor.principalId,
    );
    const actorRoleTransitions = await this.#deps.authStore.listAuthTransitionsForTargets(
      tx,
      "ROLE_ASSIGNMENT",
      actorAssignments.map((assignment) => assignment.assignmentId),
    );
    const activeRoles = getActiveRoleAssignments(actorAssignments, actorRoleTransitions);

    switch (command.commandKind) {
      case "OpenReview":
        return this.#handleOpenReview(tx, actor, activeRoles, command, dbNow);
      case "RecordFieldDecision":
        return this.#handleRecordFieldDecision(tx, actor, activeRoles, command, dbNow);
      case "AddReviewerNote":
        return this.#handleAddReviewerNote(tx, actor, activeRoles, command, dbNow);
      case "EvaluateReview":
        return this.#handleEvaluateReview(tx, actor, activeRoles, command, dbNow);
      case "OverrideSoftBlocker":
        return this.#handleOverrideSoftBlocker(
          tx,
          actor,
          activeRoles,
          globalAuthGuard,
          command,
          dbNow,
        );
      case "RejectReview":
        return this.#handleRejectReview(tx, actor, activeRoles, command, dbNow);
    }
  }

  async #checkIdempotencyReplay(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    command: M06EditorialCommandV1,
  ): Promise<
    | {
        readonly kind: "NEW";
        readonly tuple: M06IdempotencyTupleV1;
        readonly canonicalReqHex: string;
      }
    | { readonly kind: "REPLAYED"; readonly result: M06CommandResultV1 }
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

    const existing = await this.#deps.editorialStore.findCommandIdempotencyRecord(tx, tuple);
    if (existing === undefined) {
      return { kind: "NEW", tuple, canonicalReqHex };
    }

    // Exact canonical byte equality (never hash equality alone, §7).
    if (existing.canonicalRequestBytesHex !== canonicalReqHex) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "IDEMPOTENCY_KEY_REUSED",
        currentVersionsOrNull: null,
      });
    }

    const storedResultBytes = Buffer.from(existing.canonicalResultBytesHex, "hex");
    if (sha256HexM06(storedResultBytes) !== existing.resultSha256) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    try {
      const parsed = M06CommandResultV1Schema.parse(JSON.parse(storedResultBytes.toString("utf8")));
      if (parsed.kind !== "ACCEPTED") {
        throw new Error("stored idempotency result is not ACCEPTED");
      }
      return {
        kind: "REPLAYED",
        result: {
          ...parsed,
          replayed: true,
        },
      };
    } catch {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }
  }

  async #persistIdempotencyRecord(
    tx: M06SerializableTxContextV1,
    tuple: M06IdempotencyTupleV1,
    canonicalReqHex: string,
    acceptedResult: Extract<M06CommandResultV1, { readonly kind: "ACCEPTED" }>,
  ): Promise<void> {
    const reqBytes = Buffer.from(canonicalReqHex, "hex");
    const canonicalResultBytes = Buffer.from(canonicalJsonM03(acceptedResult), "utf8");
    const outcome = await this.#deps.editorialStore.insertCommandIdempotencyRecord(tx, {
      ...tuple,
      requestFingerprint: sha256HexM06(reqBytes),
      canonicalRequestBytesHex: canonicalReqHex,
      canonicalResultBytesHex: canonicalResultBytes.toString("hex"),
      resultSha256: sha256HexM06(canonicalResultBytes),
      createdAt: tx.dbNowIso,
    });
    if (outcome === "CONFLICT") {
      throw new EditorialIdempotencyConflictRetrySignal();
    }
  }

  async #appendAudit(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    requestId: string,
    entries: readonly MultiScopeAuditEntryInputV1[],
  ): Promise<void> {
    try {
      await appendAuditEventsTransactionalV1(this.#deps.auditStore, tx, {
        requestId,
        actorPrincipalIdOrSystem: actor.principalId,
        sessionIdOrNull: actor.sessionId,
        entries,
      });
    } catch (error) {
      if (error instanceof AuditValidationError) {
        throw error;
      }
      throw new EditorialAuditFailureError(
        error instanceof Error ? error.message : "audit append failed",
      );
    }
  }

  #assertAuthorizedForCapability(input: {
    readonly actor: AuthenticatedPrincipalV1;
    readonly activeRoles: readonly RoleAssignmentV1[];
    readonly requiredCapability: M06Capability;
    readonly resourceIdentityId: string;
    readonly reviewIdOrNull: string | null;
    readonly reviewStateOrNull: EditorialReviewWithGuardsV1["review"]["state"] | null;
    readonly requestId: string;
    readonly dbNow: Date;
    readonly activeDelegations?: readonly DelegationGrantV1[];
    readonly delegationTransitions?: readonly AuthTransitionV1[];
    readonly softBlockerCodeOrNull?: M06SoftBlockerCode | null;
    readonly delegationIdOrNull?: string | null;
    readonly granterActiveGlobalAdminPrincipalIds?: ReadonlySet<string>;
  }): Extract<M06AuthorizationDecisionV1, { readonly allowed: true }> {
    const decision = evaluateAuthorization({
      principal: input.actor,
      activeRoles: input.activeRoles,
      requiredCapability: input.requiredCapability,
      resourceIdentityIdOrNull: input.resourceIdentityId,
      reviewIdOrNull: input.reviewIdOrNull,
      reviewStateOrNull: input.reviewStateOrNull,
      now: input.dbNow,
      ...(input.activeDelegations !== undefined
        ? { activeDelegations: input.activeDelegations }
        : {}),
      ...(input.delegationTransitions !== undefined
        ? { delegationTransitions: input.delegationTransitions }
        : {}),
      ...(input.softBlockerCodeOrNull !== undefined
        ? { softBlockerCodeOrNull: input.softBlockerCodeOrNull }
        : {}),
      ...(input.delegationIdOrNull !== undefined
        ? { delegationIdOrNull: input.delegationIdOrNull }
        : {}),
      ...(input.granterActiveGlobalAdminPrincipalIds !== undefined
        ? { granterActiveGlobalAdminPrincipalIds: input.granterActiveGlobalAdminPrincipalIds }
        : {}),
    });

    if (!decision.allowed) {
      throw new EditorialRollbackSignal(
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: input.requestId,
          code: decision.code,
          blockerCodes: [],
        },
        {
          kind: "AUTHORIZATION_DENIED",
          errorCode: decision.code,
          actorPrincipalIdOrNull: input.actor.principalId,
          sessionIdOrNull: input.actor.sessionId,
          requiredCapabilityOrNull: input.requiredCapability,
          resourceIdentityIdOrNull: input.resourceIdentityId,
          reviewIdOrNull: input.reviewIdOrNull,
          preferredScopeKind: input.reviewIdOrNull !== null ? "RESOURCE" : "PRINCIPAL",
        },
      );
    }

    return decision;
  }

  async #handleOpenReview(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    activeRoles: readonly RoleAssignmentV1[],
    command: ReturnType<typeof OpenReviewCommandV1Schema.parse>,
    dbNow: Date,
  ): Promise<M06CommandResultV1> {
    // Authorize before reading M05 draft closure to prevent existence disclosure (§7).
    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: "TECHNICAL_FIELD_DECIDE",
      resourceIdentityId: command.expectedResourceIdentityId,
      reviewIdOrNull: null,
      reviewStateOrNull: null,
      requestId: command.requestId,
      dbNow,
    });
    // Also verify result-read visibility for replay safety (§7).
    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: "REVIEW_READ",
      resourceIdentityId: command.expectedResourceIdentityId,
      reviewIdOrNull: null,
      reviewStateOrNull: null,
      requestId: command.requestId,
      dbNow,
    });

    // 5-tuple idempotency replay check AFTER auth/authz (§7).
    const idempotency = await this.#checkIdempotencyReplay(tx, actor, command);
    if (idempotency.kind === "REPLAYED") {
      return idempotency.result;
    }

    // Read & verify immutable M05 historical draft closure (§5.1).
    const closureResult = await this.#deps.historicalDraftClosurePort.readVerifiedClosure(
      command.draftRevisionId,
      command.expectedDraftRecordFingerprint,
      command.expectedInputFingerprint,
    );
    if (closureResult.kind === "NOT_FOUND") {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "DRAFT_NOT_FOUND",
        blockerCodes: [],
      });
    }
    if (closureResult.kind === "UNAVAILABLE") {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_UNAVAILABLE",
      });
    }
    if (closureResult.kind !== "FOUND") {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "DRAFT_INTEGRITY_FAILED",
        blockerCodes: [],
      });
    }

    const closure = closureResult.closure;
    const lineage = closure.draftRevision.provenanceIndex.lineage;
    if (
      closure.draftRevision.revisionId !== command.draftRevisionId ||
      closure.draftRevision.recordFingerprint !== command.expectedDraftRecordFingerprint ||
      closure.inputFingerprint !== command.expectedInputFingerprint ||
      lineage.resourceIdentityId !== command.expectedResourceIdentityId ||
      lineage.resourceVersionIdentityId !== command.expectedResourceVersionIdentityId ||
      lineage.sourceSnapshotId !== command.expectedSourceSnapshotId ||
      lineage.sourceRevision !== command.expectedSourceRevision
    ) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "DRAFT_INTEGRITY_FAILED",
        blockerCodes: [],
      });
    }

    // Validate derived fields against frozen M06_FIELD_REGISTRY_V1 & recomputed M05 items.
    const derived = deriveDraftFieldsFromClosure(closure);
    if (!derived.ok) {
      if (derived.code === "CAPACITY_EXCEEDED") {
        throw new EditorialRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "FAILED",
          requestIdOrNull: command.requestId,
          code: "CAPACITY_EXCEEDED",
        });
      }
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "DRAFT_INTEGRITY_FAILED",
        blockerCodes: [],
      });
    }

    // Lock order step 4 (§12, §13): ensure/lock per-Resource command guard & nullable pointer.
    const ensured = await this.#deps.editorialStore.ensureResourceCommandGuardAndPointer(
      tx,
      lineage.resourceIdentityId,
    );
    if (
      command.expectedResourceGuardVersionOrNull !== null &&
      ensured.guard.guardVersion !== command.expectedResourceGuardVersionOrNull
    ) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "REVIEW_CONFLICT",
        currentVersionsOrNull: {
          ...M06_EMPTY_OPAQUE_VERSIONS,
          resourceGuardVersionOrNull: ensured.guard.guardVersion,
          pointerVersionOrNull: ensured.pointer.pointerVersion,
        },
      });
    }

    // Enforce ≤1 nonterminal review per draftRevisionId (§6.1).
    const existingNonTerminal =
      await this.#deps.editorialStore.findNonTerminalReviewByDraftRevisionId(
        tx,
        command.draftRevisionId,
      );
    if (existingNonTerminal !== undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "REVIEW_CONFLICT",
        currentVersionsOrNull: buildReviewVersions(existingNonTerminal, {
          resourceGuardVersionOrNull: ensured.guard.guardVersion,
          pointerVersionOrNull: ensured.pointer.pointerVersion,
        }),
      });
    }

    // Initialize RESOURCE audit head before inserting review and its first event (§10, §12).
    try {
      await this.#deps.auditStore.initializeHead(tx, "RESOURCE", lineage.resourceIdentityId);
    } catch {
      throw new EditorialAuditFailureError("failed to initialize RESOURCE audit head");
    }

    // Persist immutable copied M05 closure chunks (§5.1).
    const reviewSourceFingerprint = fingerprintM06(closure);
    await this.#deps.editorialStore.saveReviewSourceClosure(tx, reviewSourceFingerprint, closure);

    const reviewId = generateOpaqueId("rev_");
    const reviewState = EditorialReviewWithGuardsV1Schema.parse({
      review: {
        reviewId,
        draftRevisionId: closure.draftRevision.revisionId,
        draftRecordFingerprint: closure.draftRevision.recordFingerprint,
        reviewSourceFingerprint,
        resourceIdentityId: lineage.resourceIdentityId,
        resourceVersionIdentityId: lineage.resourceVersionIdentityId,
        sourceSnapshotId: lineage.sourceSnapshotId,
        sourceRevision: lineage.sourceRevision,
        state: "OPEN",
        recordVersion: 1,
        decisionSetVersion: 1,
        blockerSetVersion: 1,
        openedBy: actor.principalId,
        openedAt: tx.dbNowIso,
        readyAtOrNull: null,
        closedAtOrNull: null,
      },
      noteSetVersion: 1,
      overrideSetVersion: 1,
      fieldRegistryVersion: M06_FIELD_REGISTRY_VERSION,
      fieldRegistryFingerprint: M06_FIELD_REGISTRY_V1_SHA256,
      expectedPredecessorState: closure.acceptedBindingSnapshot.bundle.expectedPredecessorState,
    });

    await this.#deps.editorialStore.insertEditorialReview(tx, reviewState);
    const updatedGuard = await this.#deps.editorialStore.incrementResourceCommandGuard(
      tx,
      lineage.resourceIdentityId,
      ensured.guard.guardVersion,
    );

    // Run initial deterministic blocker evaluation.
    const identityPreflight = await this.#deps.identityApprovalClosurePort.preflightReadOnly(
      buildExpectedIdentityLineage(closure),
    );
    const evidenceAvailability =
      await this.#deps.sourceEvidenceReadPort.checkEvidenceBytesAvailability(
        lineage.sourceSnapshotId,
        lineage.sourceRevision,
        closure.acceptedBindingSnapshot.evidenceItems,
      );

    const evaluated = evaluateEditorialBlockers({
      reviewId,
      closure,
      derivedFieldsResult: derived,
      effectiveDecisionsByField: new Map(),
      identityReconciliation: identityPreflight,
      evidenceAvailability,
      ...(this.#deps.advisoryWarningsProvider !== undefined
        ? { advisoryAcquisitionWarnings: this.#deps.advisoryWarningsProvider(closure) }
        : {}),
      ...(this.#deps.severeSafetyFindingsProvider !== undefined
        ? { severeSourceSafetyFindings: this.#deps.severeSafetyFindingsProvider(closure) }
        : {}),
    });

    const reconciled = reconcileBlockerTransitions({
      reviewId,
      existingBlockers: [],
      evaluatedConditions: evaluated.conditions,
      createdAt: tx.dbNowIso,
    });
    if (!reconciled.ok) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: reconciled.code,
      });
    }

    for (const blocker of reconciled.newRecords) {
      await this.#deps.editorialStore.insertReviewBlocker(tx, blocker);
    }

    // Lock order step 5: append RESOURCE audit events.
    const auditEntries: MultiScopeAuditEntryInputV1[] = [
      {
        scopeKind: "RESOURCE",
        scopeId: lineage.resourceIdentityId,
        eventType: "REVIEW_OPENED",
        subjectType: "EDITORIAL_REVIEW",
        subjectId: reviewId,
        safeMetadata: {
          reviewId,
          draftRevisionId: closure.draftRevision.revisionId,
          draftRecordFingerprint: closure.draftRevision.recordFingerprint,
          reviewSourceFingerprint,
          resourceIdentityId: lineage.resourceIdentityId,
          resourceVersionIdentityId: lineage.resourceVersionIdentityId,
          fieldRegistryFingerprint: M06_FIELD_REGISTRY_V1_SHA256,
          recordVersion: reviewState.review.recordVersion,
        },
      },
    ];

    if (identityPreflight.kind === "RECONCILED" || identityPreflight.kind === "BLOCKED") {
      auditEntries.push({
        scopeKind: "RESOURCE",
        scopeId: lineage.resourceIdentityId,
        eventType: "IDENTITY_RECONCILED",
        subjectType: "EDITORIAL_REVIEW",
        subjectId: reviewId,
        safeMetadata: {
          reviewId,
          resourceIdentityId: lineage.resourceIdentityId,
          resourceVersionIdentityId: lineage.resourceVersionIdentityId,
          sourceSnapshotId: lineage.sourceSnapshotId,
          outcome: identityPreflight.kind,
          blockerCodes:
            identityPreflight.kind === "BLOCKED"
              ? [...new Set(identityPreflight.blockerCodes)]
              : [],
          predecessorEpochOrNull:
            identityPreflight.kind === "RECONCILED" ? identityPreflight.predecessorEpoch : null,
        },
      });
    }

    for (const opened of reconciled.openedRecords) {
      auditEntries.push({
        scopeKind: "RESOURCE",
        scopeId: lineage.resourceIdentityId,
        eventType: "BLOCKER_OPENED",
        subjectType: "REVIEW_BLOCKER",
        subjectId: opened.blockerRecordId,
        safeMetadata: {
          reviewId,
          blockerRecordId: opened.blockerRecordId,
          occurrenceId: opened.occurrenceId,
          blockerCode: opened.blockerCode,
          occurrenceOrdinal: opened.occurrenceOrdinal,
          transitionOrdinal: 1,
          supersedesOccurrenceIdOrNull: opened.supersedesOccurrenceIdOrNull,
          conditionFingerprint: opened.conditionFingerprint,
          blockerSetVersion: reviewState.review.blockerSetVersion,
        },
      });
    }

    await this.#appendAudit(tx, actor, command.requestId, auditEntries);

    const acceptedResult = buildAcceptedResult({
      commandKind: "OpenReview",
      requestId: command.requestId,
      objectId: reviewId,
      versions: buildReviewVersions(reviewState, {
        resourceGuardVersionOrNull: updatedGuard.guardVersion,
        pointerVersionOrNull: ensured.pointer.pointerVersion,
      }),
      createdRecordIdOrNull: reviewId,
    });
    await this.#persistIdempotencyRecord(
      tx,
      idempotency.tuple,
      idempotency.canonicalReqHex,
      acceptedResult,
    );
    return acceptedResult;
  }

  async #handleRecordFieldDecision(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    activeRoles: readonly RoleAssignmentV1[],
    command: ReturnType<typeof RecordFieldDecisionCommandV1Schema.parse>,
    dbNow: Date,
  ): Promise<M06CommandResultV1> {
    const registryEntry = lookupM06MaterialFieldEntry(command.fieldKey);
    if (registryEntry === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: command.requestId,
        code: "SCHEMA_INVALID",
      });
    }

    const preview = await this.#deps.editorialStore.findEditorialReviewById(tx, command.reviewId);
    if (preview === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    // Authorize capability over resource BEFORE idempotency replay check (§7).
    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: registryEntry.requiredCapability,
      resourceIdentityId: preview.review.resourceIdentityId,
      reviewIdOrNull: preview.review.reviewId,
      reviewStateOrNull: null,
      requestId: command.requestId,
      dbNow,
    });
    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: "REVIEW_READ",
      resourceIdentityId: preview.review.resourceIdentityId,
      reviewIdOrNull: preview.review.reviewId,
      reviewStateOrNull: null,
      requestId: command.requestId,
      dbNow,
    });

    const idempotency = await this.#checkIdempotencyReplay(tx, actor, command);
    if (idempotency.kind === "REPLAYED") {
      return idempotency.result;
    }

    // Lock order step 4 (§13): resource guard & pointer, then editorial_reviews.
    const lockedGuard = await this.#deps.editorialStore.lockResourceGuardAndPointer(
      tx,
      preview.review.resourceIdentityId,
    );
    const lockedReviews = await this.#deps.editorialStore.lockEditorialReviewsInOrder(tx, [
      command.reviewId,
    ]);
    const reviewState = lockedReviews[0];
    if (lockedGuard === undefined || reviewState === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    // State authorization after row locks (§4.2): field decisions require OPEN review.
    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: registryEntry.requiredCapability,
      resourceIdentityId: reviewState.review.resourceIdentityId,
      reviewIdOrNull: reviewState.review.reviewId,
      reviewStateOrNull: reviewState.review.state,
      requestId: command.requestId,
      dbNow,
    });

    // OCC review/decisionSet versions.
    if (
      command.expectedReviewVersion !== reviewState.review.recordVersion ||
      command.expectedDecisionSetVersion !== reviewState.review.decisionSetVersion
    ) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "REVIEW_CONFLICT",
        currentVersionsOrNull: buildReviewVersions(reviewState),
      });
    }

    // Load and validate immutable source closure & derived fields.
    const closure = await this.#deps.editorialStore.readReviewSourceClosure(
      tx,
      reviewState.review.reviewSourceFingerprint,
    );
    if (closure === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }
    const derived = deriveDraftFieldsFromClosure(closure);
    if (!derived.ok) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    const field = derived.fieldByKey.get(command.fieldKey);
    if (field === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "FIELD_UNKNOWN",
        blockerCodes: [],
      });
    }

    const existingDecisions = await this.#deps.editorialStore.listFieldDecisions(
      tx,
      reviewState.review.reviewId,
    );
    if (existingDecisions.length >= M06_LIMITS.maxDecisionsPerReview) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "CAPACITY_EXCEEDED",
      });
    }

    const resolvedDecisions = resolveEffectiveDecisionsByField(
      existingDecisions,
      reviewState.review.reviewId,
    );
    if (!resolvedDecisions.ok) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    const priorDecisionOrNull =
      resolvedDecisions.resolved.effectiveByField.get(command.fieldKey) ?? null;

    const built = buildNextFieldDecision({
      reviewId: reviewState.review.reviewId,
      field,
      priorDecisionOrNull,
      expectedFieldVersion: command.expectedFieldVersion,
      decision: command.decision,
      replacementOrNull: command.replacementOrNull,
      reasonCode: command.reasonCode,
      noteOrNull: command.noteOrNull,
      reviewerId: actor.principalId,
      baseReviewVersion: reviewState.review.recordVersion,
      decidedAt: tx.dbNowIso,
    });
    if (!built.ok) {
      if (built.code === "FIELD_CONFLICT") {
        throw new EditorialRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "CONFLICT",
          requestId: command.requestId,
          code: "FIELD_CONFLICT",
          currentVersionsOrNull: buildReviewVersions(reviewState, {
            fieldVersionOrNull: built.currentFieldVersion ?? priorDecisionOrNull?.ordinal ?? 0,
          }),
        });
      }
      if (built.code === "SCHEMA_INVALID") {
        throw new EditorialRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "MALFORMED",
          requestIdOrNull: command.requestId,
          code: "SCHEMA_INVALID",
        });
      }
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: built.code,
        blockerCodes: [],
      });
    }

    const decisionRecord = built.record;
    const nextReviewState = EditorialReviewWithGuardsV1Schema.parse({
      ...reviewState,
      review: {
        ...reviewState.review,
        recordVersion: reviewState.review.recordVersion + 1,
        decisionSetVersion: reviewState.review.decisionSetVersion + 1,
      },
    });

    await this.#deps.editorialStore.updateEditorialReview(
      tx,
      reviewState.review.recordVersion,
      nextReviewState,
    );
    await this.#deps.editorialStore.insertFieldDecision(tx, decisionRecord);

    // Lock order step 5: append RESOURCE audit event.
    await this.#appendAudit(tx, actor, command.requestId, [
      {
        scopeKind: "RESOURCE",
        scopeId: reviewState.review.resourceIdentityId,
        eventType: "FIELD_DECISION_RECORDED",
        subjectType: "FIELD_DECISION",
        subjectId: decisionRecord.decisionId,
        safeMetadata: {
          reviewId: reviewState.review.reviewId,
          fieldKey: decisionRecord.fieldKey,
          decisionId: decisionRecord.decisionId,
          ordinal: decisionRecord.ordinal,
          supersedesDecisionIdOrNull: decisionRecord.supersedesDecisionIdOrNull,
          decision: decisionRecord.decision,
          reasonCode: decisionRecord.reasonCode,
          decisionRecordFingerprint: decisionRecord.recordFingerprint,
          reviewRecordVersion: nextReviewState.review.recordVersion,
          decisionSetVersion: nextReviewState.review.decisionSetVersion,
        },
      },
    ]);

    const acceptedResult = buildAcceptedResult({
      commandKind: "RecordFieldDecision",
      requestId: command.requestId,
      objectId: reviewState.review.reviewId,
      versions: buildReviewVersions(nextReviewState, {
        fieldVersionOrNull: decisionRecord.ordinal,
      }),
      createdRecordIdOrNull: decisionRecord.decisionId,
    });
    await this.#persistIdempotencyRecord(
      tx,
      idempotency.tuple,
      idempotency.canonicalReqHex,
      acceptedResult,
    );
    return acceptedResult;
  }

  async #handleAddReviewerNote(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    activeRoles: readonly RoleAssignmentV1[],
    command: ReturnType<typeof AddReviewerNoteCommandV1Schema.parse>,
    dbNow: Date,
  ): Promise<M06CommandResultV1> {
    const preview = await this.#deps.editorialStore.findEditorialReviewById(tx, command.reviewId);
    if (preview === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: "TECHNICAL_FIELD_DECIDE",
      resourceIdentityId: preview.review.resourceIdentityId,
      reviewIdOrNull: preview.review.reviewId,
      reviewStateOrNull: null,
      requestId: command.requestId,
      dbNow,
    });
    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: "REVIEW_READ",
      resourceIdentityId: preview.review.resourceIdentityId,
      reviewIdOrNull: preview.review.reviewId,
      reviewStateOrNull: null,
      requestId: command.requestId,
      dbNow,
    });

    const idempotency = await this.#checkIdempotencyReplay(tx, actor, command);
    if (idempotency.kind === "REPLAYED") {
      return idempotency.result;
    }

    // Lock order step 4 (§13).
    const lockedGuard = await this.#deps.editorialStore.lockResourceGuardAndPointer(
      tx,
      preview.review.resourceIdentityId,
    );
    const lockedReviews = await this.#deps.editorialStore.lockEditorialReviewsInOrder(tx, [
      command.reviewId,
    ]);
    const reviewState = lockedReviews[0];
    if (lockedGuard === undefined || reviewState === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    // Notes allowed only on nonterminal reviews (OPEN | READY_FOR_APPROVAL).
    if (reviewState.review.state !== "OPEN" && reviewState.review.state !== "READY_FOR_APPROVAL") {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "STATE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    if (
      command.expectedReviewVersion !== reviewState.review.recordVersion ||
      command.expectedNoteSetVersion !== reviewState.noteSetVersion
    ) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "REVIEW_CONFLICT",
        currentVersionsOrNull: buildReviewVersions(reviewState),
      });
    }

    const existingNotes = await this.#deps.editorialStore.listReviewerNotes(
      tx,
      reviewState.review.reviewId,
    );
    if (existingNotes.length >= M06_LIMITS.maxNotesPerReview) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "CAPACITY_EXCEEDED",
      });
    }

    if (command.scopeFieldKeyOrNull !== null) {
      const closure = await this.#deps.editorialStore.readReviewSourceClosure(
        tx,
        reviewState.review.reviewSourceFingerprint,
      );
      if (closure === undefined) {
        throw new EditorialRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "FAILED",
          requestIdOrNull: command.requestId,
          code: "PERSISTENCE_INTEGRITY_FAILED",
        });
      }
      const derived = deriveDraftFieldsFromClosure(closure);
      if (!derived.ok || !derived.fieldByKey.has(command.scopeFieldKeyOrNull)) {
        throw new EditorialRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: command.requestId,
          code: "FIELD_UNKNOWN",
          blockerCodes: [],
        });
      }
    }

    if (command.scopeBlockerIdOrNull !== null) {
      const existingBlockers = await this.#deps.editorialStore.listReviewBlockers(
        tx,
        reviewState.review.reviewId,
      );
      const exists = existingBlockers.some(
        (blocker) => blocker.blockerRecordId === command.scopeBlockerIdOrNull,
      );
      if (!exists) {
        throw new EditorialRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: command.requestId,
          code: "DECISION_INVALID",
          blockerCodes: [],
        });
      }
    }

    const noteId = generateOpaqueId("not_");
    const noteBase = {
      schemaVersion: "M06_REVIEWER_NOTE_V1" as const,
      noteId,
      reviewId: reviewState.review.reviewId,
      scopeFieldKeyOrNull: command.scopeFieldKeyOrNull,
      scopeBlockerIdOrNull: command.scopeBlockerIdOrNull,
      body: command.body,
      authorPrincipalId: actor.principalId,
      baseReviewVersion: reviewState.review.recordVersion,
      createdAt: tx.dbNowIso,
    };
    const note = ReviewerNoteV1Schema.parse({
      ...noteBase,
      recordFingerprint: computeReviewerNoteFingerprint(noteBase),
    });

    const nextReviewState = EditorialReviewWithGuardsV1Schema.parse({
      ...reviewState,
      noteSetVersion: reviewState.noteSetVersion + 1,
      review: {
        ...reviewState.review,
        recordVersion: reviewState.review.recordVersion + 1,
      },
    });

    await this.#deps.editorialStore.updateEditorialReview(
      tx,
      reviewState.review.recordVersion,
      nextReviewState,
    );
    await this.#deps.editorialStore.insertReviewerNote(tx, note);

    await this.#appendAudit(tx, actor, command.requestId, [
      {
        scopeKind: "RESOURCE",
        scopeId: reviewState.review.resourceIdentityId,
        eventType: "REVIEWER_NOTE_ADDED",
        subjectType: "REVIEWER_NOTE",
        subjectId: note.noteId,
        safeMetadata: {
          reviewId: reviewState.review.reviewId,
          noteId: note.noteId,
          scopeFieldKeyOrNull: note.scopeFieldKeyOrNull,
          scopeBlockerIdOrNull: note.scopeBlockerIdOrNull,
          noteRecordFingerprint: note.recordFingerprint,
          reviewRecordVersion: nextReviewState.review.recordVersion,
          noteSetVersion: nextReviewState.noteSetVersion,
        },
      },
    ]);

    const acceptedResult = buildAcceptedResult({
      commandKind: "AddReviewerNote",
      requestId: command.requestId,
      objectId: reviewState.review.reviewId,
      versions: buildReviewVersions(nextReviewState),
      createdRecordIdOrNull: note.noteId,
    });
    await this.#persistIdempotencyRecord(
      tx,
      idempotency.tuple,
      idempotency.canonicalReqHex,
      acceptedResult,
    );
    return acceptedResult;
  }

  async #handleEvaluateReview(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    activeRoles: readonly RoleAssignmentV1[],
    command: ReturnType<typeof EvaluateReviewCommandV1Schema.parse>,
    dbNow: Date,
  ): Promise<M06CommandResultV1> {
    const preview = await this.#deps.editorialStore.findEditorialReviewById(tx, command.reviewId);
    if (preview === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: "TECHNICAL_FIELD_DECIDE",
      resourceIdentityId: preview.review.resourceIdentityId,
      reviewIdOrNull: preview.review.reviewId,
      reviewStateOrNull: null,
      requestId: command.requestId,
      dbNow,
    });
    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: "REVIEW_READ",
      resourceIdentityId: preview.review.resourceIdentityId,
      reviewIdOrNull: preview.review.reviewId,
      reviewStateOrNull: null,
      requestId: command.requestId,
      dbNow,
    });

    const idempotency = await this.#checkIdempotencyReplay(tx, actor, command);
    if (idempotency.kind === "REPLAYED") {
      return idempotency.result;
    }

    const closure = await this.#deps.editorialStore.readReviewSourceClosure(
      tx,
      preview.review.reviewSourceFingerprint,
    );
    if (closure === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    // Lock order step 3 (§13): global predecessor shared fence for M02 reconciliation.
    const identityReconciliation =
      await this.#deps.identityApprovalClosurePort.reconcileWithSharedFence(
        tx,
        buildExpectedIdentityLineage(closure),
      );

    // Lock order step 4 (§13): resource guard & pointer, then editorial_reviews.
    const lockedGuard = await this.#deps.editorialStore.lockResourceGuardAndPointer(
      tx,
      preview.review.resourceIdentityId,
    );
    const lockedReviews = await this.#deps.editorialStore.lockEditorialReviewsInOrder(tx, [
      command.reviewId,
    ]);
    const reviewState = lockedReviews[0];
    if (lockedGuard === undefined || reviewState === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    if (reviewState.review.state !== "OPEN" && reviewState.review.state !== "READY_FOR_APPROVAL") {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "STATE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    if (
      command.expectedReviewVersion !== reviewState.review.recordVersion ||
      command.expectedDecisionSetVersion !== reviewState.review.decisionSetVersion ||
      command.expectedBlockerSetVersion !== reviewState.review.blockerSetVersion ||
      command.expectedOverrideSetVersion !== reviewState.overrideSetVersion
    ) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "REVIEW_CONFLICT",
        currentVersionsOrNull: buildReviewVersions(reviewState),
      });
    }

    const existingDecisions = await this.#deps.editorialStore.listFieldDecisions(
      tx,
      reviewState.review.reviewId,
    );
    const existingBlockers = await this.#deps.editorialStore.listReviewBlockers(
      tx,
      reviewState.review.reviewId,
    );
    const existingOverrides = await this.#deps.editorialStore.listBlockerOverrides(
      tx,
      reviewState.review.reviewId,
    );

    const resolvedDecisions = resolveEffectiveDecisionsByField(
      existingDecisions,
      reviewState.review.reviewId,
    );
    if (!resolvedDecisions.ok) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    const derived = deriveDraftFieldsFromClosure(closure);
    const evidenceAvailability =
      await this.#deps.sourceEvidenceReadPort.checkEvidenceBytesAvailability(
        reviewState.review.sourceSnapshotId,
        reviewState.review.sourceRevision,
        closure.acceptedBindingSnapshot.evidenceItems,
      );

    const evaluated = evaluateEditorialBlockers({
      reviewId: reviewState.review.reviewId,
      closure,
      derivedFieldsResult: derived,
      effectiveDecisionsByField: resolvedDecisions.resolved.effectiveByField,
      identityReconciliation,
      evidenceAvailability,
      ...(this.#deps.advisoryWarningsProvider !== undefined
        ? { advisoryAcquisitionWarnings: this.#deps.advisoryWarningsProvider(closure) }
        : {}),
      ...(this.#deps.severeSafetyFindingsProvider !== undefined
        ? { severeSourceSafetyFindings: this.#deps.severeSafetyFindingsProvider(closure) }
        : {}),
    });

    const reconciled = reconcileBlockerTransitions({
      reviewId: reviewState.review.reviewId,
      existingBlockers,
      evaluatedConditions: evaluated.conditions,
      createdAt: tx.dbNowIso,
    });
    if (!reconciled.ok) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: reconciled.code,
      });
    }

    const postActiveState = resolveActiveBlockerState(
      reviewState.review.reviewId,
      reconciled.allBlockersAfter,
      existingOverrides,
    );
    if (!postActiveState.ok) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    const canBeReady =
      evaluated.allMaterialFieldsDecided && !postActiveState.state.hasUnresolvedBlockingConditions;

    if (canBeReady) {
      // Enforce ≤1 READY_FOR_APPROVAL review per resourceVersionIdentityId (§6.1).
      const siblingReviews =
        await this.#deps.editorialStore.listNonTerminalReviewsByResourceVersion(
          tx,
          reviewState.review.resourceVersionIdentityId,
        );
      const conflictingReady = siblingReviews.find(
        (candidate) =>
          candidate.review.reviewId !== reviewState.review.reviewId &&
          candidate.review.state === "READY_FOR_APPROVAL",
      );
      if (conflictingReady !== undefined) {
        throw new EditorialRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "CONFLICT",
          requestId: command.requestId,
          code: "REVIEW_CONFLICT",
          currentVersionsOrNull: buildReviewVersions(reviewState),
        });
      }
    }

    const nextBlockerSetVersion =
      reconciled.newRecords.length > 0
        ? reviewState.review.blockerSetVersion + 1
        : reviewState.review.blockerSetVersion;
    const nextState = canBeReady ? ("READY_FOR_APPROVAL" as const) : ("OPEN" as const);
    const nextReadyAtOrNull = canBeReady ? (reviewState.review.readyAtOrNull ?? tx.dbNowIso) : null;

    const nextReviewState = EditorialReviewWithGuardsV1Schema.parse({
      ...reviewState,
      review: {
        ...reviewState.review,
        state: nextState,
        recordVersion: reviewState.review.recordVersion + 1,
        blockerSetVersion: nextBlockerSetVersion,
        readyAtOrNull: nextReadyAtOrNull,
      },
    });

    await this.#deps.editorialStore.updateEditorialReview(
      tx,
      reviewState.review.recordVersion,
      nextReviewState,
    );
    for (const blocker of reconciled.newRecords) {
      await this.#deps.editorialStore.insertReviewBlocker(tx, blocker);
    }

    // Lock order step 5: append RESOURCE audit events.
    const auditEntries: MultiScopeAuditEntryInputV1[] = [];
    if (identityReconciliation.kind === "RECONCILED" || identityReconciliation.kind === "BLOCKED") {
      auditEntries.push({
        scopeKind: "RESOURCE",
        scopeId: reviewState.review.resourceIdentityId,
        eventType: "IDENTITY_RECONCILED",
        subjectType: "EDITORIAL_REVIEW",
        subjectId: reviewState.review.reviewId,
        safeMetadata: {
          reviewId: reviewState.review.reviewId,
          resourceIdentityId: reviewState.review.resourceIdentityId,
          resourceVersionIdentityId: reviewState.review.resourceVersionIdentityId,
          sourceSnapshotId: reviewState.review.sourceSnapshotId,
          outcome: identityReconciliation.kind,
          blockerCodes:
            identityReconciliation.kind === "BLOCKED"
              ? [...new Set(identityReconciliation.blockerCodes)]
              : [],
          predecessorEpochOrNull:
            identityReconciliation.kind === "RECONCILED"
              ? identityReconciliation.predecessorEpoch
              : null,
        },
      });
    }

    for (const resolved of reconciled.resolvedRecords) {
      if (resolved.priorBlockerRecordIdOrNull === null) {
        throw new EditorialRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "FAILED",
          requestIdOrNull: command.requestId,
          code: "PERSISTENCE_INTEGRITY_FAILED",
        });
      }
      auditEntries.push({
        scopeKind: "RESOURCE",
        scopeId: reviewState.review.resourceIdentityId,
        eventType: "BLOCKER_RESOLVED",
        subjectType: "REVIEW_BLOCKER",
        subjectId: resolved.blockerRecordId,
        safeMetadata: {
          reviewId: reviewState.review.reviewId,
          blockerRecordId: resolved.blockerRecordId,
          occurrenceId: resolved.occurrenceId,
          blockerCode: resolved.blockerCode,
          occurrenceOrdinal: resolved.occurrenceOrdinal,
          transitionOrdinal: 2,
          priorBlockerRecordId: resolved.priorBlockerRecordIdOrNull,
          conditionFingerprint: resolved.conditionFingerprint,
          blockerSetVersion: nextBlockerSetVersion,
        },
      });
    }

    for (const opened of reconciled.openedRecords) {
      auditEntries.push({
        scopeKind: "RESOURCE",
        scopeId: reviewState.review.resourceIdentityId,
        eventType: "BLOCKER_OPENED",
        subjectType: "REVIEW_BLOCKER",
        subjectId: opened.blockerRecordId,
        safeMetadata: {
          reviewId: reviewState.review.reviewId,
          blockerRecordId: opened.blockerRecordId,
          occurrenceId: opened.occurrenceId,
          blockerCode: opened.blockerCode,
          occurrenceOrdinal: opened.occurrenceOrdinal,
          transitionOrdinal: 1,
          supersedesOccurrenceIdOrNull: opened.supersedesOccurrenceIdOrNull,
          conditionFingerprint: opened.conditionFingerprint,
          blockerSetVersion: nextBlockerSetVersion,
        },
      });
    }

    if (nextState === "READY_FOR_APPROVAL") {
      auditEntries.push({
        scopeKind: "RESOURCE",
        scopeId: reviewState.review.resourceIdentityId,
        eventType: "REVIEW_READY",
        subjectType: "EDITORIAL_REVIEW",
        subjectId: reviewState.review.reviewId,
        safeMetadata: {
          reviewId: reviewState.review.reviewId,
          recordVersion: nextReviewState.review.recordVersion,
          decisionSetVersion: nextReviewState.review.decisionSetVersion,
          blockerSetVersion: nextReviewState.review.blockerSetVersion,
          overrideSetVersion: nextReviewState.overrideSetVersion,
        },
      });
    }

    if (auditEntries.length > 0) {
      await this.#appendAudit(tx, actor, command.requestId, auditEntries);
    }

    const acceptedResult = buildAcceptedResult({
      commandKind: "EvaluateReview",
      requestId: command.requestId,
      objectId: reviewState.review.reviewId,
      versions: buildReviewVersions(nextReviewState),
      createdRecordIdOrNull: null,
    });
    await this.#persistIdempotencyRecord(
      tx,
      idempotency.tuple,
      idempotency.canonicalReqHex,
      acceptedResult,
    );
    return acceptedResult;
  }

  async #handleOverrideSoftBlocker(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    activeRoles: readonly RoleAssignmentV1[],
    globalAuthGuard: GlobalAuthGuardV1 | undefined,
    command: ReturnType<typeof OverrideSoftBlockerCommandV1Schema.parse>,
    dbNow: Date,
  ): Promise<M06CommandResultV1> {
    if (globalAuthGuard === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    if (!isM06SoftBlockerCode(command.blockerCode)) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "BLOCKER_NOT_OVERRIDABLE",
        blockerCodes: [],
      });
    }

    const preview = await this.#deps.editorialStore.findEditorialReviewById(tx, command.reviewId);
    if (preview === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    // Load delegations & active global admin granter set under global_auth_guard.
    const delegations = await this.#deps.authStore.listDelegationsForPrincipalReview(
      tx,
      actor.principalId,
      preview.review.reviewId,
    );
    const delegationTransitions = await this.#deps.authStore.listAuthTransitionsForTargets(
      tx,
      "DELEGATION",
      delegations.map((delegation) => delegation.delegationId),
    );
    const globalAdminAssignments = await this.#deps.authStore.listAllGlobalAdminAssignments(tx);
    const globalAdminTransitions = await this.#deps.authStore.listAuthTransitionsForTargets(
      tx,
      "ROLE_ASSIGNMENT",
      globalAdminAssignments.map((assignment) => assignment.assignmentId),
    );
    const activeGlobalAdmins = getActiveRoleAssignments(
      globalAdminAssignments,
      globalAdminTransitions,
    );
    const granterActiveGlobalAdminPrincipalIds = new Set(
      activeGlobalAdmins.map((assignment) => assignment.principalId),
    );

    // Check result-read visibility first.
    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: "REVIEW_READ",
      resourceIdentityId: preview.review.resourceIdentityId,
      reviewIdOrNull: preview.review.reviewId,
      reviewStateOrNull: null,
      requestId: command.requestId,
      dbNow,
    });

    // Evaluate OVERRIDE_SOFT_BLOCKER authorization (enforces MFA + ADMIN or exact delegation).
    const authCheck = evaluateAuthorization({
      principal: actor,
      activeRoles,
      activeDelegations: delegations,
      delegationTransitions,
      requiredCapability: "OVERRIDE_SOFT_BLOCKER",
      resourceIdentityIdOrNull: preview.review.resourceIdentityId,
      reviewIdOrNull: preview.review.reviewId,
      reviewStateOrNull: null,
      softBlockerCodeOrNull: command.blockerCode,
      delegationIdOrNull: command.delegationIdOrNull,
      granterActiveGlobalAdminPrincipalIds,
      now: dbNow,
    });

    if (!authCheck.allowed) {
      // Allow crash-after-commit idempotency replay ONLY if the actor still holds fresh MFA,
      // an active TECHNICAL_REVIEWER role on this resource, and the exact delegation was
      // CONSUMED (never REVOKED or EXPIRED) by this actor on this review (§7, §13).
      const canCheckConsumedDelegationReplay =
        authCheck.code === "DELEGATION_REQUIRED" &&
        isMfaAssuranceFresh(actor.assurance, dbNow) &&
        activeRoles.some(
          (role) =>
            role.role === "TECHNICAL_REVIEWER" &&
            (role.scopeKind === "GLOBAL" ||
              role.resourceIdentityIdOrNull === preview.review.resourceIdentityId),
        ) &&
        delegations.some((delegation) => {
          if (
            delegation.delegationKind !== "SOFT_BLOCKER_OVERRIDE_DELEGATION" ||
            delegation.resourceIdentityId !== preview.review.resourceIdentityId ||
            delegation.reviewId !== preview.review.reviewId ||
            delegation.blockerCodeOrNull !== command.blockerCode ||
            (command.delegationIdOrNull !== null &&
              delegation.delegationId !== command.delegationIdOrNull)
          ) {
            return false;
          }
          const status = evaluateDelegationStatus(delegation, delegationTransitions, dbNow);
          if (status.status !== "CONSUMED") return false;
          if (Date.parse(delegation.expiresAt) <= dbNow.getTime()) return false;
          return delegationTransitions.some(
            (tr) =>
              tr.targetKind === "DELEGATION" &&
              tr.targetId === delegation.delegationId &&
              tr.transitionKind === "CONSUMED" &&
              tr.actorPrincipalIdOrSystem === actor.principalId &&
              tr.relatedReviewIdOrNull === preview.review.reviewId,
          );
        });

      if (canCheckConsumedDelegationReplay) {
        const replayCheck = await this.#checkIdempotencyReplay(tx, actor, command);
        if (replayCheck.kind === "REPLAYED") {
          return replayCheck.result;
        }
      }

      throw new EditorialRollbackSignal(
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: command.requestId,
          code: authCheck.code,
          blockerCodes: [],
        },
        {
          kind: "AUTHORIZATION_DENIED",
          errorCode: authCheck.code,
          actorPrincipalIdOrNull: actor.principalId,
          sessionIdOrNull: actor.sessionId,
          requiredCapabilityOrNull: "OVERRIDE_SOFT_BLOCKER",
          resourceIdentityIdOrNull: preview.review.resourceIdentityId,
          reviewIdOrNull: preview.review.reviewId,
          preferredScopeKind: "RESOURCE",
        },
      );
    }

    // 5-tuple idempotency replay check AFTER full auth/authz/MFA (§7).
    const idempotency = await this.#checkIdempotencyReplay(tx, actor, command);
    if (idempotency.kind === "REPLAYED") {
      return idempotency.result;
    }

    // Lock order step 4 (§13): resource guard & pointer, then editorial_reviews.
    const lockedGuard = await this.#deps.editorialStore.lockResourceGuardAndPointer(
      tx,
      preview.review.resourceIdentityId,
    );
    const lockedReviews = await this.#deps.editorialStore.lockEditorialReviewsInOrder(tx, [
      command.reviewId,
    ]);
    const reviewState = lockedReviews[0];
    if (lockedGuard === undefined || reviewState === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    if (reviewState.review.state !== "OPEN" && reviewState.review.state !== "READY_FOR_APPROVAL") {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "STATE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    if (
      command.expectedReviewVersion !== reviewState.review.recordVersion ||
      command.expectedBlockerSetVersion !== reviewState.review.blockerSetVersion ||
      command.expectedOverrideSetVersion !== reviewState.overrideSetVersion
    ) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "REVIEW_CONFLICT",
        currentVersionsOrNull: buildReviewVersions(reviewState),
      });
    }

    const existingBlockers = await this.#deps.editorialStore.listReviewBlockers(
      tx,
      reviewState.review.reviewId,
    );
    const existingOverrides = await this.#deps.editorialStore.listBlockerOverrides(
      tx,
      reviewState.review.reviewId,
    );

    const activeStateResult = resolveActiveBlockerState(
      reviewState.review.reviewId,
      existingBlockers,
      existingOverrides,
    );
    if (!activeStateResult.ok) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    const matchedDelegation = authCheck.matchedDelegationOrNull;
    const overrideResult = validateAndBuildBlockerOverride({
      reviewId: reviewState.review.reviewId,
      activeBlockerState: activeStateResult.state,
      blockerRecordId: command.blockerRecordId,
      blockerOccurrenceId: command.blockerOccurrenceId,
      expectedOpenBlockerRecordFingerprint: command.expectedOpenBlockerRecordFingerprint,
      blockerCode: command.blockerCode,
      reasonCode: command.reasonCode,
      note: command.note,
      visiblePublicationNote: command.visiblePublicationNote,
      authorizedByPrincipalId: actor.principalId,
      delegationIdOrNull: matchedDelegation?.delegationId ?? null,
      baseReviewVersion: reviewState.review.recordVersion,
      baseBlockerSetVersion: reviewState.review.blockerSetVersion,
      createdAt: tx.dbNowIso,
    });
    if (!overrideResult.ok) {
      if (overrideResult.code === "CAPACITY_EXCEEDED") {
        throw new EditorialRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "FAILED",
          requestIdOrNull: command.requestId,
          code: "CAPACITY_EXCEEDED",
        });
      }
      if (overrideResult.code === "SCHEMA_INVALID") {
        throw new EditorialRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "MALFORMED",
          requestIdOrNull: command.requestId,
          code: "SCHEMA_INVALID",
        });
      }
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "BLOCKER_NOT_OVERRIDABLE",
        blockerCodes: [],
      });
    }

    const override = overrideResult.override;
    const auditEntries: MultiScopeAuditEntryInputV1[] = [];
    let nextAuthSetVersionOrNull: number | null = null;

    // Atomically consume one-use delegation when authorized via delegation (§4.2).
    if (matchedDelegation !== null) {
      const nextAuthSetVersion = globalAuthGuard.authSetVersion + 1;
      nextAuthSetVersionOrNull = nextAuthSetVersion;
      const transitionId = generateOpaqueId("atr_");
      const transitionBase = {
        schemaVersion: "M06_AUTH_TRANSITION_V1" as const,
        transitionId,
        targetKind: "DELEGATION" as const,
        targetId: matchedDelegation.delegationId,
        transitionKind: "CONSUMED" as const,
        reason: "Consumed for soft blocker override",
        actorPrincipalIdOrSystem: actor.principalId,
        relatedReviewIdOrNull: reviewState.review.reviewId,
        relatedSnapshotIdOrNull: null,
        occurredAt: tx.dbNowIso,
      };
      const consumeTransition = AuthTransitionV1Schema.parse({
        ...transitionBase,
        recordFingerprint: computeAuthTransitionFingerprint(transitionBase),
      });

      await this.#deps.authStore.insertAuthTransition(tx, consumeTransition);
      await this.#deps.authStore.updateGlobalAuthGuard(tx, globalAuthGuard.authSetVersion, {
        ...globalAuthGuard,
        authSetVersion: nextAuthSetVersion,
      });

      auditEntries.push({
        scopeKind: "PRINCIPAL",
        scopeId: actor.principalId,
        eventType: "DELEGATION_CONSUMED",
        subjectType: "DELEGATION",
        subjectId: matchedDelegation.delegationId,
        safeMetadata: {
          delegationId: matchedDelegation.delegationId,
          transitionId,
          targetPrincipalId: actor.principalId,
          delegationKind: matchedDelegation.delegationKind,
          resourceIdentityId: reviewState.review.resourceIdentityId,
          reviewId: reviewState.review.reviewId,
          authSetVersion: nextAuthSetVersion,
        },
      });
    }

    const nextReviewState = EditorialReviewWithGuardsV1Schema.parse({
      ...reviewState,
      overrideSetVersion: reviewState.overrideSetVersion + 1,
      review: {
        ...reviewState.review,
        recordVersion: reviewState.review.recordVersion + 1,
      },
    });

    await this.#deps.editorialStore.updateEditorialReview(
      tx,
      reviewState.review.recordVersion,
      nextReviewState,
    );
    await this.#deps.editorialStore.insertBlockerOverride(tx, override);

    auditEntries.push({
      scopeKind: "RESOURCE",
      scopeId: reviewState.review.resourceIdentityId,
      eventType: "BLOCKER_SOFT_OVERRIDE_RECORDED",
      subjectType: "BLOCKER_OVERRIDE",
      subjectId: override.overrideId,
      safeMetadata: {
        reviewId: reviewState.review.reviewId,
        overrideId: override.overrideId,
        blockerOccurrenceId: override.blockerOccurrenceId,
        openBlockerRecordId: override.openBlockerRecordId,
        openBlockerRecordFingerprint: override.openBlockerRecordFingerprint,
        blockerCode: override.blockerCode,
        reasonCode: override.reasonCode,
        delegationIdOrNull: override.delegationIdOrNull,
        reviewRecordVersion: nextReviewState.review.recordVersion,
        blockerSetVersion: nextReviewState.review.blockerSetVersion,
        overrideSetVersion: nextReviewState.overrideSetVersion,
      },
    });

    // Lock order step 5: append audit events in canonical (scopeKind, scopeId) order.
    await this.#appendAudit(tx, actor, command.requestId, auditEntries);

    const acceptedResult = buildAcceptedResult({
      commandKind: "OverrideSoftBlocker",
      requestId: command.requestId,
      objectId: reviewState.review.reviewId,
      versions: buildReviewVersions(nextReviewState, {
        authSetVersionOrNull: nextAuthSetVersionOrNull,
      }),
      createdRecordIdOrNull: override.overrideId,
    });
    await this.#persistIdempotencyRecord(
      tx,
      idempotency.tuple,
      idempotency.canonicalReqHex,
      acceptedResult,
    );
    return acceptedResult;
  }

  async #handleRejectReview(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    activeRoles: readonly RoleAssignmentV1[],
    command: ReturnType<typeof RejectReviewCommandV1Schema.parse>,
    dbNow: Date,
  ): Promise<M06CommandResultV1> {
    const preview = await this.#deps.editorialStore.findEditorialReviewById(tx, command.reviewId);
    if (preview === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    // Check capability & read visibility before idempotency replay (§7).
    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: "REVIEW_REJECT",
      resourceIdentityId: preview.review.resourceIdentityId,
      reviewIdOrNull: preview.review.reviewId,
      reviewStateOrNull: null,
      requestId: command.requestId,
      dbNow,
    });
    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: "REVIEW_READ",
      resourceIdentityId: preview.review.resourceIdentityId,
      reviewIdOrNull: preview.review.reviewId,
      reviewStateOrNull: null,
      requestId: command.requestId,
      dbNow,
    });

    const idempotency = await this.#checkIdempotencyReplay(tx, actor, command);
    if (idempotency.kind === "REPLAYED") {
      return idempotency.result;
    }

    // Lock order step 4 (§13).
    const lockedGuard = await this.#deps.editorialStore.lockResourceGuardAndPointer(
      tx,
      preview.review.resourceIdentityId,
    );
    const lockedReviews = await this.#deps.editorialStore.lockEditorialReviewsInOrder(tx, [
      command.reviewId,
    ]);
    const reviewState = lockedReviews[0];
    if (lockedGuard === undefined || reviewState === undefined) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    // State check after row locks (§4.2): reject requires OPEN or READY_FOR_APPROVAL.
    this.#assertAuthorizedForCapability({
      actor,
      activeRoles,
      requiredCapability: "REVIEW_REJECT",
      resourceIdentityId: reviewState.review.resourceIdentityId,
      reviewIdOrNull: reviewState.review.reviewId,
      reviewStateOrNull: reviewState.review.state,
      requestId: command.requestId,
      dbNow,
    });

    if (command.expectedReviewVersion !== reviewState.review.recordVersion) {
      throw new EditorialRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "REVIEW_CONFLICT",
        currentVersionsOrNull: buildReviewVersions(reviewState),
      });
    }

    const nextReviewState = EditorialReviewWithGuardsV1Schema.parse({
      ...reviewState,
      review: {
        ...reviewState.review,
        state: "REJECTED",
        recordVersion: reviewState.review.recordVersion + 1,
        closedAtOrNull: tx.dbNowIso,
      },
    });

    await this.#deps.editorialStore.updateEditorialReview(
      tx,
      reviewState.review.recordVersion,
      nextReviewState,
    );

    await this.#appendAudit(tx, actor, command.requestId, [
      {
        scopeKind: "RESOURCE",
        scopeId: reviewState.review.resourceIdentityId,
        eventType: "REVIEW_REJECTED",
        subjectType: "EDITORIAL_REVIEW",
        subjectId: reviewState.review.reviewId,
        safeMetadata: {
          reviewId: reviewState.review.reviewId,
          reasonCode: command.reasonCode,
          recordVersion: nextReviewState.review.recordVersion,
        },
      },
    ]);

    const acceptedResult = buildAcceptedResult({
      commandKind: "RejectReview",
      requestId: command.requestId,
      objectId: reviewState.review.reviewId,
      versions: buildReviewVersions(nextReviewState),
      createdRecordIdOrNull: null,
    });
    await this.#persistIdempotencyRecord(
      tx,
      idempotency.tuple,
      idempotency.canonicalReqHex,
      acceptedResult,
    );
    return acceptedResult;
  }
}
