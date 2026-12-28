import {
  appendAuditEventsTransactionalV1,
  AuditValidationError,
  type MultiScopeAuditEntryInputV1,
} from "@ai-ark/audit";
import {
  ApproveInternalPublicationCommandV1Schema,
  AuthTransitionV1Schema,
  canonicalJsonM03,
  compareUnsignedUtf8,
  computeAcceptedCommandResultFingerprint,
  computeAuthTransitionFingerprint,
  CurrentPublicationPointerV1Schema,
  EditorialReviewWithGuardsV1Schema,
  encodeM06IdempotencyKeyForDatabase,
  fingerprintM06,
  HideInternalPublicationCommandV1Schema,
  M05HistoricalDraftClosureV1Schema,
  M06_EMPTY_OPAQUE_VERSIONS,
  M06_LIMITS,
  M06CommandResultV1Schema,
  M06PublicationSnapshotIdSchema,
  M06RequestIdSchema,
  PublicationSnapshotV1Schema,
  PublicationStatusTransitionV1Schema,
  RevokeInternalPublicationCommandV1Schema,
  sha256HexM06,
  type ApprovedContentV1,
  type AuthenticatedPrincipalV1,
  type CurrentPublicationPointerV1,
  type DraftFieldV1,
  type EditorialReviewWithGuardsV1,
  type FieldReviewDecisionV1,
  type GlobalAuthGuardV1,
  type IdentityApprovalClosurePortV1,
  type M05HistoricalDraftClosureV1,
  type M06AuditStorePortV1,
  type M06AuthenticationErrorCode,
  type M06AuthorizationErrorCode,
  type M06AuthStorePortV1,
  type M06BlockerCode,
  type M06CommandResultV1,
  type M06EditorialStorePortV1,
  type M06ExpectedIdentityLineageV1,
  type M06IdempotencyTupleV1,
  type M06MaterialFieldKey,
  type M06ObjectScopeKind,
  type M06OpaqueVersionsV1,
  type M06PublicationStatus,
  type M06PublicationStorePortV1,
  type M06ReplacementKind,
  type M06ResourceCommandGuardV1,
  type M06SerializableTxContextV1,
  type M06TransactionPortV1,
  type PublicationSnapshotV1,
  type PublicationStatusTransitionV1,
  type PublicProvenanceSummaryV1,
  type RoleAssignmentV1,
  type SourceEvidenceReadPortV1,
} from "@ai-ark/contracts";
import {
  areNontechnicalFieldsComplete,
  deriveDraftFieldsFromClosure,
  evaluateEditorialBlockers,
  hasPriorMaterialDecisionOrOverride,
  resolveActiveBlockerState,
  resolveEffectiveDecisionsByField,
  type M06AdvisoryAcquisitionWarningInputV1,
  type M06SevereSafetyFindingInputV1,
  type ResolvedActiveBlockerStateV1,
} from "@ai-ark/editorial";
import {
  evaluateAuthorization,
  evaluateDelegationStatus,
  generateOpaqueId,
  getActiveRoleAssignments,
  isMfaAssuranceFresh,
  M06_ROLE_CAPABILITIES,
  recordAuthenticationDeniedAudit,
  recordAuthorizationDeniedAudit,
  verifySession,
  type M06ActorSessionContextV1,
} from "@ai-ark/security";

import {
  assemblePublicationArtifactV1,
  buildPublicationOutboxEventV1,
  buildPublicationStatusTransitionV1,
} from "./assembly.js";

export type M06PublicationCommandV1 =
  | ReturnType<typeof ApproveInternalPublicationCommandV1Schema.parse>
  | ReturnType<typeof HideInternalPublicationCommandV1Schema.parse>
  | ReturnType<typeof RevokeInternalPublicationCommandV1Schema.parse>;

export interface M06PublicationServiceDependenciesV1 {
  readonly txPort: M06TransactionPortV1;
  readonly publicationStore: M06PublicationStorePortV1;
  readonly editorialStore: M06EditorialStorePortV1;
  readonly authStore: M06AuthStorePortV1;
  readonly auditStore: M06AuditStorePortV1;
  readonly identityApprovalClosurePort: IdentityApprovalClosurePortV1;
  readonly sourceEvidenceReadPort: SourceEvidenceReadPortV1;
  readonly maxSerializationAttempts?: number;
  readonly nowProvider?: () => Date;
  readonly advisoryWarningsProvider?: (
    closure: M05HistoricalDraftClosureV1,
  ) => readonly M06AdvisoryAcquisitionWarningInputV1[];
  readonly severeSafetyFindingsProvider?: (
    closure: M05HistoricalDraftClosureV1,
  ) => readonly M06SevereSafetyFindingInputV1[];
}

export interface M06QueryPublicationSnapshotOptionsV1 {
  readonly now?: Date;
  readonly approvedOnly?: boolean;
}

export type M06PublicationSnapshotQueryResultV1 =
  | {
      readonly kind: "FOUND";
      readonly publicationSnapshotId: string;
      readonly resourceIdentityId: string;
      readonly resourceVersionIdentityId: string;
      readonly sourceSnapshotId: string;
      readonly sourceRevision: string;
      readonly replacementKind: M06ReplacementKind;
      readonly currentStatus: M06PublicationStatus;
      readonly pointerVersion: number;
      readonly approvedContent: ApprovedContentV1;
      readonly contentFingerprint: string;
      readonly approvedAt: string;
      readonly recordFingerprint: string;
      readonly publicProvenanceSummaryOrNull: PublicProvenanceSummaryV1 | null;
      readonly snapshotOrNull: PublicationSnapshotV1 | null;
    }
  | { readonly kind: "NOT_FOUND" }
  | {
      readonly kind: "REJECTED";
      readonly code: M06AuthenticationErrorCode | M06AuthorizationErrorCode;
    }
  | {
      readonly kind: "FAILED";
      readonly code: "PERSISTENCE_INTEGRITY_FAILED" | "PERSISTENCE_UNAVAILABLE";
    };

interface PublicationDenialAuditV1 {
  readonly kind: "AUTHENTICATION_DENIED" | "AUTHORIZATION_DENIED";
  readonly errorCode: M06AuthorizationErrorCode | M06AuthenticationErrorCode;
  readonly actorPrincipalIdOrNull: string | null;
  readonly sessionIdOrNull: string | null;
  readonly requiredCapabilityOrNull: "REVIEW_READ" | "APPROVE_INTERNAL" | "HIDE_OR_REVOKE" | null;
  readonly resourceIdentityIdOrNull: string | null;
  readonly reviewIdOrNull: string | null;
  readonly preferredScopeKind: "PRINCIPAL" | "RESOURCE";
}

class PublicationRollbackSignal extends Error {
  public readonly result: M06CommandResultV1;
  public readonly denialAudit: PublicationDenialAuditV1 | undefined;

  public constructor(result: M06CommandResultV1, denialAudit?: PublicationDenialAuditV1) {
    super(result.kind);
    this.name = "PublicationRollbackSignal";
    this.result = result;
    this.denialAudit = denialAudit;
  }
}

class PublicationIdempotencyConflictRetrySignal extends Error {
  public constructor() {
    super("IDEMPOTENCY_CONFLICT_RETRY");
    this.name = "PublicationIdempotencyConflictRetrySignal";
  }
}

class PublicationAuditFailureError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "PublicationAuditFailureError";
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
  readonly commandKind: M06PublicationCommandV1["commandKind"];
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

function buildReviewAndPointerVersions(
  reviewState: EditorialReviewWithGuardsV1,
  guard: M06ResourceCommandGuardV1,
  pointer: CurrentPublicationPointerV1,
  overrides?: Partial<M06OpaqueVersionsV1>,
): M06OpaqueVersionsV1 {
  return {
    ...M06_EMPTY_OPAQUE_VERSIONS,
    resourceGuardVersionOrNull: guard.guardVersion,
    reviewVersionOrNull: reviewState.review.recordVersion,
    decisionSetVersionOrNull: reviewState.review.decisionSetVersion,
    blockerSetVersionOrNull: reviewState.review.blockerSetVersion,
    noteSetVersionOrNull: reviewState.noteSetVersion,
    overrideSetVersionOrNull: reviewState.overrideSetVersion,
    pointerVersionOrNull: pointer.pointerVersion,
    ...overrides,
  };
}

function resolveIdempotencyScope(command: M06PublicationCommandV1): {
  readonly objectScopeKind: M06ObjectScopeKind;
  readonly objectScopeId: string;
} {
  if (command.commandKind === "ApproveInternalPublication") {
    return { objectScopeKind: "EDITORIAL_REVIEW", objectScopeId: command.reviewId };
  }
  return { objectScopeKind: "PUBLICATION_SNAPSHOT", objectScopeId: command.publicationSnapshotId };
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
  if (error instanceof AuditValidationError || error instanceof PublicationAuditFailureError) {
    return true;
  }
  if (error !== null && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (code === "AUDIT_UNAVAILABLE") return true;
  }
  return false;
}

/**
 * Validates the complete contiguous status-transition chain for one publication snapshot
 * (initial null -> INTERNAL_APPROVED, plus at most one terminal transition).
 */
function resolveSnapshotStatusChain(
  publicationSnapshotId: string,
  transitions: readonly PublicationStatusTransitionV1[],
):
  | {
      readonly ok: true;
      readonly ordered: readonly PublicationStatusTransitionV1[];
      readonly latest: PublicationStatusTransitionV1;
    }
  | { readonly ok: false } {
  if (transitions.length === 0 || transitions.length > 2) {
    return { ok: false };
  }
  const parsedList: PublicationStatusTransitionV1[] = [];
  for (const raw of transitions) {
    const parsed = PublicationStatusTransitionV1Schema.safeParse(raw);
    if (!parsed.success || parsed.data.publicationSnapshotId !== publicationSnapshotId) {
      return { ok: false };
    }
    parsedList.push(parsed.data);
  }

  const initial = parsedList.find(
    (entry) =>
      entry.fromStatusOrNull === null &&
      entry.priorTransitionIdOrNull === null &&
      entry.toStatus === "INTERNAL_APPROVED",
  );
  if (initial === undefined) {
    return { ok: false };
  }
  if (parsedList.length === 1) {
    return { ok: true, ordered: [initial], latest: initial };
  }

  const terminal = parsedList.find((entry) => entry.transitionId !== initial.transitionId);
  if (
    terminal?.priorTransitionIdOrNull !== initial.transitionId ||
    terminal.fromStatusOrNull !== "INTERNAL_APPROVED" ||
    terminal.toStatus === "INTERNAL_APPROVED"
  ) {
    return { ok: false };
  }
  return { ok: true, ordered: [initial, terminal], latest: terminal };
}

export class M06PublicationServiceV1 {
  readonly #deps: M06PublicationServiceDependenciesV1;

  public constructor(deps: M06PublicationServiceDependenciesV1) {
    this.#deps = deps;
  }

  /**
   * Executes one of the 3 M06 publication commands (`ApproveInternalPublication`,
   * `HideInternalPublication`, `RevokeInternalPublication`).
   */
  public async executeCommand(
    actorContext: M06ActorSessionContextV1,
    rawCommand: unknown,
  ): Promise<M06CommandResultV1> {
    const parsed = this.#parsePublicationCommand(rawCommand);
    if (!parsed.ok) {
      return parsed.result;
    }
    const command = parsed.command;

    // Capture approvedAt ONCE before serialization retries and reuse across up to 3 attempts (§9.2).
    let capturedApprovedAt: string | undefined =
      command.commandKind === "ApproveInternalPublication" && this.#deps.nowProvider !== undefined
        ? this.#deps.nowProvider().toISOString()
        : undefined;

    // On concurrent 5-tuple idempotency unique conflict, roll back completely and execute one
    // fresh authorized transaction to validate & return the incumbent (§13).
    for (let idempotencyPass = 0; idempotencyPass < 2; idempotencyPass += 1) {
      try {
        return await this.#deps.txPort.withSerializableTransaction(
          async (tx) => {
            if (
              command.commandKind === "ApproveInternalPublication" &&
              capturedApprovedAt === undefined
            ) {
              capturedApprovedAt = tx.dbNowIso;
            }
            return this.#executeInTx(tx, actorContext, command, capturedApprovedAt);
          },
          {
            maxAttempts: this.#deps.maxSerializationAttempts ?? M06_LIMITS.maxSerializationAttempts,
          },
        );
      } catch (error) {
        if (error instanceof PublicationIdempotencyConflictRetrySignal && idempotencyPass === 0) {
          continue;
        }
        if (error instanceof PublicationRollbackSignal) {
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
                routeKey: `PUBLICATION:${command.commandKind}`,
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

  /**
   * Authorized internal query for one publication snapshot by opaque ID (`GET /internal/publication-snapshots/{snapshotId}`).
   * Enforces role/scope authz and M06-AC-13: unapproved, hidden, revoked, or superseded snapshots
   * are NEVER returned from the approved query, returning `NOT_FOUND` (404-equivalent) to prevent
   * existence oracles. `VIEWER` receives `approvedContent` without `publicProvenanceSummary`.
   */
  public async queryInternalPublicationSnapshot(
    actorContext: M06ActorSessionContextV1,
    publicationSnapshotId: string,
    options: M06QueryPublicationSnapshotOptionsV1 = {},
  ): Promise<M06PublicationSnapshotQueryResultV1> {
    const now = options.now ?? this.#deps.nowProvider?.() ?? new Date();
    const approvedOnly = options.approvedOnly ?? true;

    try {
      const principal = await this.#deps.authStore.findPrincipalById(
        null,
        actorContext.actorPrincipalId,
      );
      const session = await this.#deps.authStore.findSessionById(null, actorContext.actorSessionId);
      const sessionCheck = verifySession({ session, principal, now });
      if (!sessionCheck.ok) {
        await recordAuthenticationDeniedAudit({
          txPort: this.#deps.txPort,
          auditStore: this.#deps.auditStore,
          errorCode: sessionCheck.code,
          routeKey: "GET /internal/publication-snapshots/:snapshotId",
          requestId: generateOpaqueId("req_"),
          transactionIdOrNull: null,
          knownPrincipalIdOrNull: principal?.principalId ?? null,
        });
        return { kind: "REJECTED", code: sessionCheck.code };
      }
      const actor = sessionCheck.principal;

      const actorAssignments = await this.#deps.authStore.listRoleAssignmentsForPrincipal(
        null,
        actor.principalId,
      );
      const actorRoleTransitions = await this.#deps.authStore.listAuthTransitionsForTargets(
        null,
        "ROLE_ASSIGNMENT",
        actorAssignments.map((assignment) => assignment.assignmentId),
      );
      const activeRoles = getActiveRoleAssignments(actorAssignments, actorRoleTransitions);

      // Fail closed before snapshot lookup if principal holds no REVIEW_READ-capable role anywhere.
      const hasAnyReadCapableRole = activeRoles.some(
        (assignment) => M06_ROLE_CAPABILITIES[assignment.role].REVIEW_READ !== "DENY",
      );
      if (!hasAnyReadCapableRole) {
        await recordAuthorizationDeniedAudit({
          txPort: this.#deps.txPort,
          auditStore: this.#deps.auditStore,
          actorPrincipalId: actor.principalId,
          sessionIdOrNull: actor.sessionId,
          requestId: generateOpaqueId("req_"),
          errorCode: "ROLE_NOT_AUTHORIZED",
          commandOrQueryKind: "GetPublicationSnapshot",
          requiredCapabilityOrNull: "REVIEW_READ",
          resourceIdentityIdOrNull: null,
          reviewIdOrNull: null,
          preferredScopeKind: "PRINCIPAL",
        });
        return { kind: "REJECTED", code: "ROLE_NOT_AUTHORIZED" };
      }

      if (!M06PublicationSnapshotIdSchema.safeParse(publicationSnapshotId).success) {
        return { kind: "NOT_FOUND" };
      }

      const rawSnapshot = await this.#deps.publicationStore.findPublicationSnapshotById(
        null,
        publicationSnapshotId,
      );
      if (rawSnapshot === undefined) {
        return { kind: "NOT_FOUND" };
      }

      const parsedSnapshot = PublicationSnapshotV1Schema.safeParse(rawSnapshot);
      if (!parsedSnapshot.success) {
        return { kind: "FAILED", code: "PERSISTENCE_INTEGRITY_FAILED" };
      }
      const snapshot = parsedSnapshot.data;

      const rawPointer = await this.#deps.publicationStore.findCurrentPublicationPointer(
        null,
        snapshot.resourceIdentityId,
      );
      const transitions = await this.#deps.publicationStore.listPublicationStatusTransitions(
        null,
        snapshot.publicationSnapshotId,
      );
      const chainResult = resolveSnapshotStatusChain(snapshot.publicationSnapshotId, transitions);
      if (!chainResult.ok || rawPointer === undefined) {
        return { kind: "FAILED", code: "PERSISTENCE_INTEGRITY_FAILED" };
      }
      const parsedPointer = CurrentPublicationPointerV1Schema.safeParse(rawPointer);
      if (!parsedPointer.success) {
        return { kind: "FAILED", code: "PERSISTENCE_INTEGRITY_FAILED" };
      }
      const pointer = parsedPointer.data;
      const currentStatus = chainResult.latest.toStatus;
      const isCurrentlyApproved =
        currentStatus === "INTERNAL_APPROVED" &&
        pointer.approvedSnapshotIdOrNull === snapshot.publicationSnapshotId &&
        pointer.latestHistoricalStatusOrNull === "INTERNAL_APPROVED";

      // M06-AC-13: Unapproved, hidden, revoked, or superseded content is NEVER reachable via approved query.
      if (approvedOnly && !isCurrentlyApproved) {
        return { kind: "NOT_FOUND" };
      }

      const readAuth = evaluateAuthorization({
        principal: actor,
        activeRoles,
        requiredCapability: "REVIEW_READ",
        resourceIdentityIdOrNull: snapshot.resourceIdentityId,
        publicationStatusOrNull: isCurrentlyApproved ? "INTERNAL_APPROVED" : currentStatus,
        now,
      });
      if (!readAuth.allowed) {
        await recordAuthorizationDeniedAudit({
          txPort: this.#deps.txPort,
          auditStore: this.#deps.auditStore,
          actorPrincipalId: actor.principalId,
          sessionIdOrNull: actor.sessionId,
          requestId: generateOpaqueId("req_"),
          errorCode: readAuth.code,
          commandOrQueryKind: "GetPublicationSnapshot",
          requiredCapabilityOrNull: "REVIEW_READ",
          resourceIdentityIdOrNull: snapshot.resourceIdentityId,
          reviewIdOrNull: null,
          preferredScopeKind: "RESOURCE",
          subjectType: "PUBLICATION_SNAPSHOT",
          subjectId: snapshot.publicationSnapshotId,
        });
        // Return 404-equivalent NOT_FOUND to avoid existence disclosure across resources/states.
        return { kind: "NOT_FOUND" };
      }

      const evidenceSummaryAuth = evaluateAuthorization({
        principal: actor,
        activeRoles,
        requiredCapability: "EVIDENCE_SUMMARY_READ",
        resourceIdentityIdOrNull: snapshot.resourceIdentityId,
        publicationStatusOrNull: isCurrentlyApproved ? "INTERNAL_APPROVED" : currentStatus,
        now,
      });

      return {
        kind: "FOUND",
        publicationSnapshotId: snapshot.publicationSnapshotId,
        resourceIdentityId: snapshot.resourceIdentityId,
        resourceVersionIdentityId: snapshot.resourceVersionIdentityId,
        sourceSnapshotId: snapshot.sourceSnapshotId,
        sourceRevision: snapshot.sourceRevision,
        replacementKind: snapshot.replacementKind,
        currentStatus,
        pointerVersion: pointer.pointerVersion,
        approvedContent: snapshot.approvedContent,
        contentFingerprint: snapshot.contentFingerprint,
        approvedAt: snapshot.approvedAt,
        recordFingerprint: snapshot.recordFingerprint,
        publicProvenanceSummaryOrNull: evidenceSummaryAuth.allowed
          ? snapshot.publicProvenanceSummary
          : null,
        snapshotOrNull: evidenceSummaryAuth.allowed ? snapshot : null,
      };
    } catch {
      return { kind: "FAILED", code: "PERSISTENCE_UNAVAILABLE" };
    }
  }

  #parsePublicationCommand(
    rawCommand: unknown,
  ):
    | { readonly ok: true; readonly command: M06PublicationCommandV1 }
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

    const commandKind = (rawCommand as Record<string, unknown>).commandKind;
    switch (commandKind) {
      case "ApproveInternalPublication": {
        const parsed = ApproveInternalPublicationCommandV1Schema.safeParse(rawCommand);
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
      case "HideInternalPublication": {
        const parsed = HideInternalPublicationCommandV1Schema.safeParse(rawCommand);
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
      case "RevokeInternalPublication": {
        const parsed = RevokeInternalPublicationCommandV1Schema.safeParse(rawCommand);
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
    command: M06PublicationCommandV1,
    capturedApprovedAt: string | undefined,
  ): Promise<M06CommandResultV1> {
    const dbNow = new Date(tx.dbNowIso);

    // Lock order step 1 (§9.1, §13): approval MUST lock global_auth_guard first.
    let globalAuthGuard: GlobalAuthGuardV1 | undefined;
    if (command.commandKind === "ApproveInternalPublication") {
      globalAuthGuard = await this.#deps.authStore.lockGlobalAuthGuard(tx);
    }

    // Lock order step 2 (§9.1, §13): lock mutable principal & session rows in unsigned UTF-8 order.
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
      throw new PublicationRollbackSignal(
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

    // Read immutable role assignments & transitions without locking clauses.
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
      case "ApproveInternalPublication":
        return this.#handleApproveInternalPublication(
          tx,
          actor,
          activeRoles,
          globalAuthGuard,
          command,
          dbNow,
          capturedApprovedAt ?? tx.dbNowIso,
        );
      case "HideInternalPublication":
        return this.#handleHideOrRevoke(tx, actor, activeRoles, command, dbNow);
      case "RevokeInternalPublication":
        return this.#handleHideOrRevoke(tx, actor, activeRoles, command, dbNow);
    }
  }

  async #checkIdempotencyReplay(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    command: M06PublicationCommandV1,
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
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "IDEMPOTENCY_KEY_REUSED",
        currentVersionsOrNull: null,
      });
    }

    const storedResultBytes = Buffer.from(existing.canonicalResultBytesHex, "hex");
    if (sha256HexM06(storedResultBytes) !== existing.resultSha256) {
      throw new PublicationRollbackSignal({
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
      throw new PublicationRollbackSignal({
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
      throw new PublicationIdempotencyConflictRetrySignal();
    }
  }

  async #appendAudit(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    requestId: string,
    entries: readonly MultiScopeAuditEntryInputV1[],
    occurredAt?: string,
  ): Promise<void> {
    try {
      await appendAuditEventsTransactionalV1(this.#deps.auditStore, tx, {
        requestId,
        actorPrincipalIdOrSystem: actor.principalId,
        sessionIdOrNull: actor.sessionId,
        entries,
        ...(occurredAt !== undefined ? { occurredAt } : {}),
      });
    } catch (error) {
      if (error instanceof AuditValidationError) {
        throw error;
      }
      throw new PublicationAuditFailureError(
        error instanceof Error ? error.message : "audit append failed",
      );
    }
  }

  async #evaluateNontechnicalCompleteByEditor(
    tx: M06SerializableTxContextV1,
    resourceIdentityId: string,
    fields: readonly DraftFieldV1[],
    effectiveByField: ReadonlyMap<M06MaterialFieldKey, FieldReviewDecisionV1>,
    activeBlockerState: ResolvedActiveBlockerStateV1,
  ): Promise<boolean> {
    const reviewerIds = new Set<string>();
    for (const field of fields) {
      if (field.fieldClass !== "NONTECHNICAL") continue;
      const decision = effectiveByField.get(field.fieldKey);
      if (decision !== undefined) {
        reviewerIds.add(decision.reviewerId);
      }
    }

    const editorPrincipalIds = new Set<string>();
    for (const reviewerId of reviewerIds) {
      const assignments = await this.#deps.authStore.listRoleAssignmentsForPrincipal(
        tx,
        reviewerId,
      );
      const transitions = await this.#deps.authStore.listAuthTransitionsForTargets(
        tx,
        "ROLE_ASSIGNMENT",
        assignments.map((assignment) => assignment.assignmentId),
      );
      const active = getActiveRoleAssignments(assignments, transitions);
      const isEditorForResource = active.some(
        (role) =>
          role.role === "EDITOR" &&
          (role.scopeKind === "GLOBAL" || role.resourceIdentityIdOrNull === resourceIdentityId),
      );
      if (isEditorForResource) {
        editorPrincipalIds.add(reviewerId);
      }
    }

    if (
      areNontechnicalFieldsComplete(fields, effectiveByField, (id) => editorPrincipalIds.has(id))
    ) {
      return true;
    }

    // Permit optional nontechnical fields excluded under an explicitly overridden soft blocker (§8)
    // provided every nontechnical field's effective decision was made by an Editor.
    for (const field of fields) {
      if (field.fieldClass !== "NONTECHNICAL") continue;
      const effective = effectiveByField.get(field.fieldKey);
      if (effective === undefined || !editorPrincipalIds.has(effective.reviewerId)) {
        return false;
      }
      const isPermittedTerminal =
        effective.decision === "ACCEPT" ||
        effective.decision === "EDIT" ||
        (effective.decision === "HIDE" && field.hidePolicy === "OPTIONAL_HIDE");
      if (isPermittedTerminal) {
        continue;
      }
      if (
        effective.decision === "REQUEST_CREATOR_CLARIFICATION" &&
        field.hidePolicy === "OPTIONAL_HIDE"
      ) {
        const openSoft = activeBlockerState.openSoftBlockers.find(
          (blocker) =>
            blocker.blockerCode === "NONMATERIAL_CREATOR_CLARIFICATION" &&
            blocker.subjectKey === field.fieldKey,
        );
        if (
          openSoft !== undefined &&
          activeBlockerState.effectiveOverrideByOccurrenceId.has(openSoft.occurrenceId)
        ) {
          continue;
        }
      }
      return false;
    }

    return true;
  }

  async #handleApproveInternalPublication(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    activeRoles: readonly RoleAssignmentV1[],
    globalAuthGuard: GlobalAuthGuardV1 | undefined,
    command: ReturnType<typeof ApproveInternalPublicationCommandV1Schema.parse>,
    dbNow: Date,
    approvedAt: string,
  ): Promise<M06CommandResultV1> {
    if (globalAuthGuard === undefined) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    // Locate review (unlocked preview to resolve resourceIdentityId & closure for authz/fence).
    const previewReview = await this.#deps.editorialStore.findEditorialReviewById(
      tx,
      command.reviewId,
    );
    if (previewReview === undefined) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    const rawClosure = await this.#deps.editorialStore.readReviewSourceClosure(
      tx,
      previewReview.review.reviewSourceFingerprint,
    );
    if (rawClosure === undefined) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }
    const parsedClosure = M05HistoricalDraftClosureV1Schema.safeParse(rawClosure);
    if (
      !parsedClosure.success ||
      fingerprintM06(parsedClosure.data) !== previewReview.review.reviewSourceFingerprint
    ) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }
    const closure = parsedClosure.data;

    // Load immutable delegations, global admins, and review decisions/blockers/overrides WITHOUT locking.
    const delegations = await this.#deps.authStore.listDelegationsForPrincipalReview(
      tx,
      actor.principalId,
      previewReview.review.reviewId,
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

    const preDecisions = await this.#deps.editorialStore.listFieldDecisions(
      tx,
      previewReview.review.reviewId,
    );
    const preBlockers = await this.#deps.editorialStore.listReviewBlockers(
      tx,
      previewReview.review.reviewId,
    );
    const preOverrides = await this.#deps.editorialStore.listBlockerOverrides(
      tx,
      previewReview.review.reviewId,
    );

    const preResolvedDecisions = resolveEffectiveDecisionsByField(
      preDecisions,
      previewReview.review.reviewId,
    );
    const preActiveBlockers = resolveActiveBlockerState(
      previewReview.review.reviewId,
      preBlockers,
      preOverrides,
    );
    const preDerived = deriveDraftFieldsFromClosure(closure);

    const preHasPriorDecisionOrOverride = hasPriorMaterialDecisionOrOverride(
      actor.principalId,
      preDecisions,
      preOverrides,
    );

    const preNontechnicalComplete =
      preDerived.ok && preResolvedDecisions.ok && preActiveBlockers.ok
        ? await this.#evaluateNontechnicalCompleteByEditor(
            tx,
            previewReview.review.resourceIdentityId,
            preDerived.fields,
            preResolvedDecisions.resolved.effectiveByField,
            preActiveBlockers.state,
          )
        : false;

    // Pre-idempotency authz/MFA/SoD/delegation check (§7, §9.1 step 1).
    // Pass reviewStateOrNull: null here so an authorized caller replaying an already-APPROVED command
    // reaches the 5-tuple idempotency replay check; state authorization is enforced after row locks (§4.2).
    const preAuthDecision = evaluateAuthorization({
      principal: actor,
      activeRoles,
      activeDelegations: delegations,
      delegationTransitions,
      requiredCapability: "APPROVE_INTERNAL",
      resourceIdentityIdOrNull: previewReview.review.resourceIdentityId,
      reviewIdOrNull: previewReview.review.reviewId,
      reviewStateOrNull: null,
      delegationIdOrNull: command.delegationIdOrNull,
      hasPriorMaterialDecisionOrOverride: preHasPriorDecisionOrOverride,
      isNontechnicalFieldsCompleteByEditor: preNontechnicalComplete,
      granterActiveGlobalAdminPrincipalIds,
      now: dbNow,
    });

    if (!preAuthDecision.allowed) {
      // Allow crash-after-commit idempotency replay ONLY when the actor still holds fresh MFA,
      // an active TECHNICAL_REVIEWER role on this resource, no SoD violation, and the exact
      // TECHNICAL_APPROVAL_DELEGATION was CONSUMED (never REVOKED or EXPIRED) by this actor on this review.
      const canCheckConsumedDelegationReplay =
        preAuthDecision.code === "DELEGATION_REQUIRED" &&
        !preHasPriorDecisionOrOverride &&
        isMfaAssuranceFresh(actor.assurance, dbNow) &&
        activeRoles.some(
          (role) =>
            role.role === "TECHNICAL_REVIEWER" &&
            (role.scopeKind === "GLOBAL" ||
              role.resourceIdentityIdOrNull === previewReview.review.resourceIdentityId),
        ) &&
        delegations.some((delegation) => {
          if (
            delegation.delegationKind !== "TECHNICAL_APPROVAL_DELEGATION" ||
            delegation.resourceIdentityId !== previewReview.review.resourceIdentityId ||
            delegation.reviewId !== previewReview.review.reviewId ||
            (command.delegationIdOrNull !== null &&
              delegation.delegationId !== command.delegationIdOrNull)
          ) {
            return false;
          }
          const status = evaluateDelegationStatus(delegation, delegationTransitions, dbNow);
          if (status.status !== "CONSUMED") return false;
          if (Date.parse(delegation.expiresAt) <= dbNow.getTime()) return false;
          return delegationTransitions.some(
            (transition) =>
              transition.targetKind === "DELEGATION" &&
              transition.targetId === delegation.delegationId &&
              transition.transitionKind === "CONSUMED" &&
              transition.actorPrincipalIdOrSystem === actor.principalId &&
              transition.relatedReviewIdOrNull === previewReview.review.reviewId,
          );
        });

      if (canCheckConsumedDelegationReplay) {
        const replayCheck = await this.#checkIdempotencyReplay(tx, actor, command);
        if (replayCheck.kind === "REPLAYED") {
          return replayCheck.result;
        }
      }

      throw new PublicationRollbackSignal(
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: command.requestId,
          code: preAuthDecision.code,
          blockerCodes: [],
        },
        {
          kind: "AUTHORIZATION_DENIED",
          errorCode: preAuthDecision.code,
          actorPrincipalIdOrNull: actor.principalId,
          sessionIdOrNull: actor.sessionId,
          requiredCapabilityOrNull: "APPROVE_INTERNAL",
          resourceIdentityIdOrNull: previewReview.review.resourceIdentityId,
          reviewIdOrNull: previewReview.review.reviewId,
          preferredScopeKind: "RESOURCE",
        },
      );
    }

    // Verify result-read visibility before idempotency replay (§7).
    const readVisibility = evaluateAuthorization({
      principal: actor,
      activeRoles,
      requiredCapability: "REVIEW_READ",
      resourceIdentityIdOrNull: previewReview.review.resourceIdentityId,
      reviewIdOrNull: previewReview.review.reviewId,
      reviewStateOrNull: null,
      now: dbNow,
    });
    if (!readVisibility.allowed) {
      throw new PublicationRollbackSignal(
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: command.requestId,
          code: readVisibility.code,
          blockerCodes: [],
        },
        {
          kind: "AUTHORIZATION_DENIED",
          errorCode: readVisibility.code,
          actorPrincipalIdOrNull: actor.principalId,
          sessionIdOrNull: actor.sessionId,
          requiredCapabilityOrNull: "REVIEW_READ",
          resourceIdentityIdOrNull: previewReview.review.resourceIdentityId,
          reviewIdOrNull: previewReview.review.reviewId,
          preferredScopeKind: "RESOURCE",
        },
      );
    }

    // 5-tuple idempotency replay check AFTER full auth/authz/MFA/SoD validation (§7).
    const idempotency = await this.#checkIdempotencyReplay(tx, actor, command);
    if (idempotency.kind === "REPLAYED") {
      return idempotency.result;
    }

    // Lock order step 3 (§9.1 steps 2 & 4, §13): acquire global predecessor shared fence on the
    // SAME physical connection and reconcile M02/M04 lineage (zero M02 writes).
    const identityReconciliation =
      await this.#deps.identityApprovalClosurePort.reconcileWithSharedFence(
        tx,
        buildExpectedIdentityLineage(closure),
      );

    // Lock order step 4 (§9.1 step 2, §13): lock resource_command_guards, current_publications,
    // and editorial_reviews in unsigned UTF-8 order.
    const lockedGuardAndPointer = await this.#deps.editorialStore.lockResourceGuardAndPointer(
      tx,
      previewReview.review.resourceIdentityId,
    );
    const siblingReviews = await this.#deps.editorialStore.listNonTerminalReviewsByResourceVersion(
      tx,
      previewReview.review.resourceVersionIdentityId,
    );
    const reviewIdsToLock = sortedUniqueUtf8([
      command.reviewId,
      ...siblingReviews.map((candidate) => candidate.review.reviewId),
    ]);
    const lockedReviews = await this.#deps.editorialStore.lockEditorialReviewsInOrder(
      tx,
      reviewIdsToLock,
    );
    const reviewState = lockedReviews.find(
      (candidate) => candidate.review.reviewId === command.reviewId,
    );
    if (lockedGuardAndPointer === undefined || reviewState === undefined) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    const parsedPointer = CurrentPublicationPointerV1Schema.safeParse(
      lockedGuardAndPointer.pointer,
    );
    if (
      !parsedPointer.success ||
      reviewState.review.resourceIdentityId !== previewReview.review.resourceIdentityId ||
      reviewState.review.reviewSourceFingerprint !== previewReview.review.reviewSourceFingerprint
    ) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }
    const pointer = parsedPointer.data;

    // State authorization after row locks (§4.2, §7).
    if (reviewState.review.state === "OPEN") {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "REVIEW_NOT_READY",
        blockerCodes: [],
      });
    }
    if (reviewState.review.state !== "READY_FOR_APPROVAL") {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "STATE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }

    // OCC version guards (§7, §9.1 step 3, §13).
    if (
      command.expectedReviewVersion !== reviewState.review.recordVersion ||
      command.expectedDecisionSetVersion !== reviewState.review.decisionSetVersion ||
      command.expectedBlockerSetVersion !== reviewState.review.blockerSetVersion ||
      command.expectedOverrideSetVersion !== reviewState.overrideSetVersion
    ) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "REVIEW_CONFLICT",
        currentVersionsOrNull: buildReviewAndPointerVersions(
          reviewState,
          lockedGuardAndPointer.guard,
          pointer,
        ),
      });
    }

    if (command.expectedPointerVersion !== pointer.pointerVersion) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "POINTER_CONFLICT",
        currentVersionsOrNull: buildReviewAndPointerVersions(
          reviewState,
          lockedGuardAndPointer.guard,
          pointer,
        ),
      });
    }

    // Step 3 (post-lock): re-read & integrity-validate immutable decisions/blockers/overrides WITHOUT locking.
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
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    const activeBlockerStateResult = resolveActiveBlockerState(
      reviewState.review.reviewId,
      existingBlockers,
      existingOverrides,
    );
    if (!activeBlockerStateResult.ok) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }
    const activeBlockerState = activeBlockerStateResult.state;

    // Re-check SoD against post-lock decisions/overrides.
    const hasPriorDecisionOrOverride = hasPriorMaterialDecisionOrOverride(
      actor.principalId,
      existingDecisions,
      existingOverrides,
    );
    if (hasPriorDecisionOrOverride) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "SEPARATION_OF_DUTIES_REQUIRED",
        blockerCodes: [],
      });
    }

    const derived = deriveDraftFieldsFromClosure(closure);
    if (!derived.ok) {
      if (derived.code === "CAPACITY_EXCEEDED") {
        throw new PublicationRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "FAILED",
          requestIdOrNull: command.requestId,
          code: "CAPACITY_EXCEEDED",
        });
      }
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    const isNontechnicalComplete = await this.#evaluateNontechnicalCompleteByEditor(
      tx,
      reviewState.review.resourceIdentityId,
      derived.fields,
      resolvedDecisions.resolved.effectiveByField,
      activeBlockerState,
    );
    const postLockAuth = evaluateAuthorization({
      principal: actor,
      activeRoles,
      activeDelegations: delegations,
      delegationTransitions,
      requiredCapability: "APPROVE_INTERNAL",
      resourceIdentityIdOrNull: reviewState.review.resourceIdentityId,
      reviewIdOrNull: reviewState.review.reviewId,
      reviewStateOrNull: reviewState.review.state,
      delegationIdOrNull: command.delegationIdOrNull,
      hasPriorMaterialDecisionOrOverride: hasPriorDecisionOrOverride,
      isNontechnicalFieldsCompleteByEditor: isNontechnicalComplete,
      granterActiveGlobalAdminPrincipalIds,
      now: dbNow,
    });
    if (!postLockAuth.allowed) {
      throw new PublicationRollbackSignal(
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: command.requestId,
          code: postLockAuth.code,
          blockerCodes: [],
        },
        {
          kind: "AUTHORIZATION_DENIED",
          errorCode: postLockAuth.code,
          actorPrincipalIdOrNull: actor.principalId,
          sessionIdOrNull: actor.sessionId,
          requiredCapabilityOrNull: "APPROVE_INTERNAL",
          resourceIdentityIdOrNull: reviewState.review.resourceIdentityId,
          reviewIdOrNull: reviewState.review.reviewId,
          preferredScopeKind: "RESOURCE",
        },
      );
    }

    // Step 4: verify M02/M04 identity reconciliation outcome (stale/ambiguous fails and rolls back!).
    if (identityReconciliation.kind !== "RECONCILED") {
      if (identityReconciliation.kind === "BLOCKED") {
        throw new PublicationRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: command.requestId,
          code: "IDENTITY_RECONCILIATION_FAILED",
          blockerCodes: [...new Set(identityReconciliation.blockerCodes)],
        });
      }
      if (identityReconciliation.kind === "UNAVAILABLE") {
        throw new PublicationRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "FAILED",
          requestIdOrNull: command.requestId,
          code: "PERSISTENCE_UNAVAILABLE",
        });
      }
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "IDENTITY_RECONCILIATION_FAILED",
        blockerCodes: ["UPSTREAM_INTEGRITY_FAILED"],
      });
    }

    // Step 5: deterministically re-evaluate ALL blockers, overrides, required atoms, and coverage.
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

    const blockingCodes = new Set<M06BlockerCode>();
    if (!evaluated.allMaterialFieldsDecided) {
      blockingCodes.add("INCOMPLETE_FIELD_DECISIONS");
    }
    for (const hard of evaluated.hardConditions) {
      blockingCodes.add(hard.blockerCode);
    }
    for (const openHard of activeBlockerState.openHardBlockers) {
      blockingCodes.add(openHard.blockerCode);
    }
    for (const unoverridden of activeBlockerState.unoverriddenSoftBlockers) {
      blockingCodes.add(unoverridden.blockerCode);
    }
    // Every currently evaluated soft condition must match a currently OPEN soft blocker with an
    // effective valid BlockerOverrideV1 matching its exact occurrence and conditionFingerprint.
    for (const softCondition of evaluated.softConditions) {
      const matchingOpen = activeBlockerState.openSoftBlockers.find(
        (blocker) =>
          blocker.blockerCode === softCondition.blockerCode &&
          blocker.subjectKey === softCondition.subjectKey &&
          blocker.conditionFingerprint === softCondition.conditionFingerprint,
      );
      if (
        matchingOpen === undefined ||
        !activeBlockerState.effectiveOverrideByOccurrenceId.has(matchingOpen.occurrenceId)
      ) {
        blockingCodes.add(softCondition.blockerCode);
      }
    }

    if (blockingCodes.size > 0) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "BLOCKERS_OPEN",
        blockerCodes: [...blockingCodes],
      });
    }

    // Step 9 (prep): determine replacementKind from current_publications pointer (§9.3).
    let replacementKind: M06ReplacementKind;
    let predecessorSnapshotIdOrNull: string | null;
    let shouldSupersedePriorApproved = false;

    if (
      pointer.approvedSnapshotIdOrNull === null &&
      pointer.latestHistoricalSnapshotIdOrNull === null &&
      pointer.latestHistoricalStatusOrNull === null &&
      pointer.latestTransitionIdOrNull === null
    ) {
      replacementKind = "INITIAL";
      predecessorSnapshotIdOrNull = null;
    } else if (
      pointer.approvedSnapshotIdOrNull !== null &&
      pointer.latestHistoricalSnapshotIdOrNull === pointer.approvedSnapshotIdOrNull &&
      pointer.latestHistoricalStatusOrNull === "INTERNAL_APPROVED" &&
      pointer.latestTransitionIdOrNull !== null
    ) {
      replacementKind = "SUPERSEDES_APPROVED";
      predecessorSnapshotIdOrNull = pointer.approvedSnapshotIdOrNull;
      shouldSupersedePriorApproved = true;
    } else if (
      pointer.approvedSnapshotIdOrNull === null &&
      pointer.latestHistoricalSnapshotIdOrNull !== null &&
      pointer.latestHistoricalStatusOrNull === "INTERNAL_HIDDEN" &&
      pointer.latestTransitionIdOrNull !== null
    ) {
      replacementKind = "CORRECTS_HIDDEN";
      predecessorSnapshotIdOrNull = pointer.latestHistoricalSnapshotIdOrNull;
    } else if (
      pointer.approvedSnapshotIdOrNull === null &&
      pointer.latestHistoricalSnapshotIdOrNull !== null &&
      pointer.latestHistoricalStatusOrNull === "REVOKED" &&
      pointer.latestTransitionIdOrNull !== null
    ) {
      replacementKind = "CORRECTS_REVOKED";
      predecessorSnapshotIdOrNull = pointer.latestHistoricalSnapshotIdOrNull;
    } else {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    // Validate incumbent predecessor snapshot and transition chain when replacing/correcting.
    if (predecessorSnapshotIdOrNull !== null) {
      const predecessorSnapshot = await this.#deps.publicationStore.findPublicationSnapshotById(
        tx,
        predecessorSnapshotIdOrNull,
      );
      const predecessorTransitions =
        await this.#deps.publicationStore.listPublicationStatusTransitions(
          tx,
          predecessorSnapshotIdOrNull,
        );
      const chainCheck = resolveSnapshotStatusChain(
        predecessorSnapshotIdOrNull,
        predecessorTransitions,
      );
      if (
        predecessorSnapshot === undefined ||
        !chainCheck.ok ||
        chainCheck.latest.transitionId !== pointer.latestTransitionIdOrNull ||
        chainCheck.latest.toStatus !== pointer.latestHistoricalStatusOrNull
      ) {
        throw new PublicationRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "FAILED",
          requestIdOrNull: command.requestId,
          code: "PERSISTENCE_INTEGRITY_FAILED",
        });
      }
    }

    // Steps 6–8: assemble normalized ApprovedContentV1, PublicProvenanceSummaryV1,
    // PrivatePublicationProvenanceV1, and PublicationSnapshotV1.
    const assembledResult = assemblePublicationArtifactV1({
      reviewState,
      closure,
      derivedFields: derived,
      effectiveDecisionsByField: resolvedDecisions.resolved.effectiveByField,
      activeBlockerState,
      predecessorPublicationSnapshotIdOrNull: predecessorSnapshotIdOrNull,
      replacementKind,
      approvedByPrincipalId: actor.principalId,
      approvedAt,
    });
    if (!assembledResult.ok) {
      if (assembledResult.code === "CAPACITY_EXCEEDED") {
        throw new PublicationRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "FAILED",
          requestIdOrNull: command.requestId,
          code: "CAPACITY_EXCEEDED",
        });
      }
      if (assembledResult.code === "BLOCKERS_OPEN") {
        throw new PublicationRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: command.requestId,
          code: "BLOCKERS_OPEN",
          blockerCodes: [...assembledResult.blockerCodes],
        });
      }
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    const { snapshot, privateProvenance } = assembledResult.artifact;

    // Detect content-hash collision on publicationSnapshotId (§13).
    const existingSameId = await this.#deps.publicationStore.findPublicationSnapshotById(
      tx,
      snapshot.publicationSnapshotId,
    );
    if (existingSameId !== undefined) {
      if (canonicalJsonM03(existingSameId) !== canonicalJsonM03(snapshot)) {
        throw new PublicationRollbackSignal({
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "FAILED",
          requestIdOrNull: command.requestId,
          code: "CONTENT_HASH_COLLISION",
        });
      }
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    // Step 9: build PublicationStatusTransitionV1 record(s).
    const newApprovalTransition = buildPublicationStatusTransitionV1({
      publicationSnapshotId: snapshot.publicationSnapshotId,
      priorTransitionIdOrNull: null,
      fromStatusOrNull: null,
      toStatus: "INTERNAL_APPROVED",
      reasonCode: "INITIAL_APPROVAL",
      actorPrincipalId: actor.principalId,
      occurredAt: approvedAt,
    });

    const supersededTransition: PublicationStatusTransitionV1 | null =
      shouldSupersedePriorApproved &&
      predecessorSnapshotIdOrNull !== null &&
      pointer.latestTransitionIdOrNull !== null
        ? buildPublicationStatusTransitionV1({
            publicationSnapshotId: predecessorSnapshotIdOrNull,
            priorTransitionIdOrNull: pointer.latestTransitionIdOrNull,
            fromStatusOrNull: "INTERNAL_APPROVED",
            toStatus: "SUPERSEDED",
            reasonCode: "NEW_APPROVED_REVISION",
            actorPrincipalId: actor.principalId,
            occurredAt: approvedAt,
          })
        : null;

    // Step 10: CAS current_publications pointer.
    const nextPointer = CurrentPublicationPointerV1Schema.parse({
      resourceIdentityId: reviewState.review.resourceIdentityId,
      approvedSnapshotIdOrNull: snapshot.publicationSnapshotId,
      latestHistoricalSnapshotIdOrNull: snapshot.publicationSnapshotId,
      latestHistoricalStatusOrNull: "INTERNAL_APPROVED",
      latestTransitionIdOrNull: newApprovalTransition.transitionId,
      pointerVersion: pointer.pointerVersion + 1,
    });

    // Step 12 (prep): build exactly 1 PublicationOutboxEventV1 (§9.4).
    const outboxEvent = buildPublicationOutboxEventV1({
      eventType:
        supersededTransition !== null
          ? "PUBLICATION_SNAPSHOT_SUPERSEDED_AND_APPROVED_V1"
          : "PUBLICATION_SNAPSHOT_APPROVED_V1",
      resourceIdentityId: reviewState.review.resourceIdentityId,
      publicationSnapshotIds:
        predecessorSnapshotIdOrNull !== null
          ? [predecessorSnapshotIdOrNull, snapshot.publicationSnapshotId]
          : [snapshot.publicationSnapshotId],
      transitionIds:
        supersededTransition !== null
          ? [supersededTransition.transitionId, newApprovalTransition.transitionId]
          : [newApprovalTransition.transitionId],
      payload: {
        approvedSnapshotIdOrNull: snapshot.publicationSnapshotId,
        latestHistoricalSnapshotId: snapshot.publicationSnapshotId,
        latestHistoricalStatus: "INTERNAL_APPROVED",
        pointerVersion: nextPointer.pointerVersion,
      },
      createdAt: approvedAt,
    });

    // Persist snapshot, private provenance, status transitions, pointer CAS, and outbox event.
    await this.#deps.publicationStore.insertPublicationSnapshot(tx, snapshot);
    await this.#deps.publicationStore.insertPrivatePublicationProvenance(tx, privateProvenance);
    if (supersededTransition !== null) {
      await this.#deps.publicationStore.insertPublicationStatusTransition(tx, supersededTransition);
    }
    await this.#deps.publicationStore.insertPublicationStatusTransition(tx, newApprovalTransition);
    await this.#deps.publicationStore.updateCurrentPublicationPointer(
      tx,
      pointer.pointerVersion,
      nextPointer,
    );
    await this.#deps.publicationStore.insertOutboxEvent(tx, outboxEvent);

    // Step 11: transition target review -> APPROVED and supersede any sibling nonterminal reviews.
    const nextReviewState = EditorialReviewWithGuardsV1Schema.parse({
      ...reviewState,
      review: {
        ...reviewState.review,
        state: "APPROVED",
        recordVersion: reviewState.review.recordVersion + 1,
        closedAtOrNull: approvedAt,
      },
    });
    await this.#deps.editorialStore.updateEditorialReview(
      tx,
      reviewState.review.recordVersion,
      nextReviewState,
    );

    for (const sibling of lockedReviews) {
      if (sibling.review.reviewId === reviewState.review.reviewId) continue;
      if (sibling.review.state !== "OPEN" && sibling.review.state !== "READY_FOR_APPROVAL") {
        continue;
      }
      const supersededSibling = EditorialReviewWithGuardsV1Schema.parse({
        ...sibling,
        review: {
          ...sibling.review,
          state: "SUPERSEDED",
          recordVersion: sibling.review.recordVersion + 1,
          closedAtOrNull: approvedAt,
        },
      });
      await this.#deps.editorialStore.updateEditorialReview(
        tx,
        sibling.review.recordVersion,
        supersededSibling,
      );
    }

    const nextGuard = await this.#deps.editorialStore.incrementResourceCommandGuard(
      tx,
      reviewState.review.resourceIdentityId,
      lockedGuardAndPointer.guard.guardVersion,
    );

    // Consume one-use TECHNICAL_APPROVAL_DELEGATION atomically when authorized via delegation.
    const auditEntries: MultiScopeAuditEntryInputV1[] = [];
    const matchedDelegation = postLockAuth.matchedDelegationOrNull;
    let nextAuthSetVersionOrNull: number | null = null;

    if (matchedDelegation !== null) {
      const nextAuthSetVersion = globalAuthGuard.authSetVersion + 1;
      nextAuthSetVersionOrNull = nextAuthSetVersion;
      const consumeTransitionId = generateOpaqueId("atr_");
      const consumeBase = {
        schemaVersion: "M06_AUTH_TRANSITION_V1" as const,
        transitionId: consumeTransitionId,
        targetKind: "DELEGATION" as const,
        targetId: matchedDelegation.delegationId,
        transitionKind: "CONSUMED" as const,
        reason: "Consumed for internal publication approval",
        actorPrincipalIdOrSystem: actor.principalId,
        relatedReviewIdOrNull: reviewState.review.reviewId,
        relatedSnapshotIdOrNull: snapshot.publicationSnapshotId,
        occurredAt: approvedAt,
      };
      const consumeTransition = AuthTransitionV1Schema.parse({
        ...consumeBase,
        recordFingerprint: computeAuthTransitionFingerprint(consumeBase),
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
          transitionId: consumeTransitionId,
          targetPrincipalId: actor.principalId,
          delegationKind: matchedDelegation.delegationKind,
          resourceIdentityId: reviewState.review.resourceIdentityId,
          reviewId: reviewState.review.reviewId,
          authSetVersion: nextAuthSetVersion,
        },
      });
    }

    // Step 12 (Lock order step 5): append RESOURCE (+ PRINCIPAL) audit events & update heads.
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
        outcome: "RECONCILED",
        blockerCodes: [],
        predecessorEpochOrNull: identityReconciliation.predecessorEpoch,
      },
    });

    if (supersededTransition !== null && predecessorSnapshotIdOrNull !== null) {
      auditEntries.push({
        scopeKind: "RESOURCE",
        scopeId: reviewState.review.resourceIdentityId,
        eventType: "PUBLICATION_SUPERSEDED",
        subjectType: "PUBLICATION_SNAPSHOT",
        subjectId: predecessorSnapshotIdOrNull,
        safeMetadata: {
          supersededSnapshotId: predecessorSnapshotIdOrNull,
          successorSnapshotId: snapshot.publicationSnapshotId,
          transitionId: supersededTransition.transitionId,
          reviewId: reviewState.review.reviewId,
          pointerVersion: nextPointer.pointerVersion,
        },
      });
    }

    auditEntries.push({
      scopeKind: "RESOURCE",
      scopeId: reviewState.review.resourceIdentityId,
      eventType: "PUBLICATION_APPROVED",
      subjectType: "PUBLICATION_SNAPSHOT",
      subjectId: snapshot.publicationSnapshotId,
      safeMetadata: {
        reviewId: reviewState.review.reviewId,
        publicationSnapshotId: snapshot.publicationSnapshotId,
        predecessorPublicationSnapshotIdOrNull: predecessorSnapshotIdOrNull,
        replacementKind,
        transitionId: newApprovalTransition.transitionId,
        outboxEventId: outboxEvent.eventId,
        pointerVersion: nextPointer.pointerVersion,
        contentFingerprint: snapshot.contentFingerprint,
        provenanceFingerprint: snapshot.provenanceFingerprint,
        privateProvenanceFingerprint: snapshot.privateProvenanceFingerprint,
        delegationIdOrNull: matchedDelegation?.delegationId ?? null,
      },
    });

    await this.#appendAudit(tx, actor, command.requestId, auditEntries, approvedAt);

    const acceptedResult = buildAcceptedResult({
      commandKind: "ApproveInternalPublication",
      requestId: command.requestId,
      objectId: reviewState.review.reviewId,
      versions: buildReviewAndPointerVersions(nextReviewState, nextGuard, nextPointer, {
        authSetVersionOrNull: nextAuthSetVersionOrNull,
      }),
      createdRecordIdOrNull: snapshot.publicationSnapshotId,
    });

    await this.#persistIdempotencyRecord(
      tx,
      idempotency.tuple,
      idempotency.canonicalReqHex,
      acceptedResult,
    );

    // Step 13: return to commit atomically.
    return acceptedResult;
  }

  async #handleHideOrRevoke(
    tx: M06SerializableTxContextV1,
    actor: AuthenticatedPrincipalV1,
    activeRoles: readonly RoleAssignmentV1[],
    command:
      | ReturnType<typeof HideInternalPublicationCommandV1Schema.parse>
      | ReturnType<typeof RevokeInternalPublicationCommandV1Schema.parse>,
    dbNow: Date,
  ): Promise<M06CommandResultV1> {
    const rawSnapshot = await this.#deps.publicationStore.findPublicationSnapshotById(
      tx,
      command.publicationSnapshotId,
    );
    if (rawSnapshot === undefined) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "OBJECT_NOT_AUTHORIZED",
        blockerCodes: [],
      });
    }
    const parsedSnapshot = PublicationSnapshotV1Schema.safeParse(rawSnapshot);
    if (!parsedSnapshot.success) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }
    const snapshot = parsedSnapshot.data;

    // Pre-idempotency authz + fresh MFA check (§4.2, §7).
    const preAuth = evaluateAuthorization({
      principal: actor,
      activeRoles,
      requiredCapability: "HIDE_OR_REVOKE",
      resourceIdentityIdOrNull: snapshot.resourceIdentityId,
      publicationStatusOrNull: null,
      now: dbNow,
    });
    if (!preAuth.allowed) {
      throw new PublicationRollbackSignal(
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: command.requestId,
          code: preAuth.code,
          blockerCodes: [],
        },
        {
          kind: "AUTHORIZATION_DENIED",
          errorCode: preAuth.code,
          actorPrincipalIdOrNull: actor.principalId,
          sessionIdOrNull: actor.sessionId,
          requiredCapabilityOrNull: "HIDE_OR_REVOKE",
          resourceIdentityIdOrNull: snapshot.resourceIdentityId,
          reviewIdOrNull: null,
          preferredScopeKind: "RESOURCE",
        },
      );
    }

    // 5-tuple idempotency replay check AFTER auth/authz/MFA (§7).
    const idempotency = await this.#checkIdempotencyReplay(tx, actor, command);
    if (idempotency.kind === "REPLAYED") {
      return idempotency.result;
    }

    // Lock order step 4 (§13): lock resource_command_guards & current_publications.
    const lockedGuardAndPointer = await this.#deps.editorialStore.lockResourceGuardAndPointer(
      tx,
      snapshot.resourceIdentityId,
    );
    if (lockedGuardAndPointer === undefined) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    const parsedPointer = CurrentPublicationPointerV1Schema.safeParse(
      lockedGuardAndPointer.pointer,
    );
    if (!parsedPointer.success) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }
    const pointer = parsedPointer.data;

    const currentVersions: M06OpaqueVersionsV1 = {
      ...M06_EMPTY_OPAQUE_VERSIONS,
      resourceGuardVersionOrNull: lockedGuardAndPointer.guard.guardVersion,
      pointerVersionOrNull: pointer.pointerVersion,
    };

    // OCC pointer version check.
    if (command.expectedPointerVersion !== pointer.pointerVersion) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "POINTER_CONFLICT",
        currentVersionsOrNull: currentVersions,
      });
    }

    // Verify snapshot is currently INTERNAL_APPROVED.
    if (
      pointer.approvedSnapshotIdOrNull !== snapshot.publicationSnapshotId ||
      pointer.latestHistoricalStatusOrNull !== "INTERNAL_APPROVED" ||
      pointer.latestTransitionIdOrNull === null
    ) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: command.requestId,
        code: "PUBLICATION_NOT_CURRENT",
        blockerCodes: [],
      });
    }

    // OCC snapshot status transition version check.
    if (command.expectedLatestTransitionId !== pointer.latestTransitionIdOrNull) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "CONFLICT",
        requestId: command.requestId,
        code: "POINTER_CONFLICT",
        currentVersionsOrNull: currentVersions,
      });
    }

    const existingTransitions = await this.#deps.publicationStore.listPublicationStatusTransitions(
      tx,
      snapshot.publicationSnapshotId,
    );
    const chainCheck = resolveSnapshotStatusChain(
      snapshot.publicationSnapshotId,
      existingTransitions,
    );
    if (
      !chainCheck.ok ||
      chainCheck.latest.transitionId !== command.expectedLatestTransitionId ||
      chainCheck.latest.toStatus !== "INTERNAL_APPROVED"
    ) {
      throw new PublicationRollbackSignal({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: command.requestId,
        code: "PERSISTENCE_INTEGRITY_FAILED",
      });
    }

    // Post-lock state authorization (§4.2).
    const postAuth = evaluateAuthorization({
      principal: actor,
      activeRoles,
      requiredCapability: "HIDE_OR_REVOKE",
      resourceIdentityIdOrNull: snapshot.resourceIdentityId,
      publicationStatusOrNull: "INTERNAL_APPROVED",
      now: dbNow,
    });
    if (!postAuth.allowed) {
      throw new PublicationRollbackSignal(
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: command.requestId,
          code: postAuth.code,
          blockerCodes: [],
        },
        {
          kind: "AUTHORIZATION_DENIED",
          errorCode: postAuth.code,
          actorPrincipalIdOrNull: actor.principalId,
          sessionIdOrNull: actor.sessionId,
          requiredCapabilityOrNull: "HIDE_OR_REVOKE",
          resourceIdentityIdOrNull: snapshot.resourceIdentityId,
          reviewIdOrNull: null,
          preferredScopeKind: "RESOURCE",
        },
      );
    }

    const isHide = command.commandKind === "HideInternalPublication";
    const toStatus: "INTERNAL_HIDDEN" | "REVOKED" = isHide ? "INTERNAL_HIDDEN" : "REVOKED";

    // Append terminal PublicationStatusTransitionV1 (§9.3).
    const terminalTransition = buildPublicationStatusTransitionV1({
      publicationSnapshotId: snapshot.publicationSnapshotId,
      priorTransitionIdOrNull: command.expectedLatestTransitionId,
      fromStatusOrNull: "INTERNAL_APPROVED",
      toStatus,
      reasonCode: command.reasonCode,
      actorPrincipalId: actor.principalId,
      occurredAt: tx.dbNowIso,
    });

    // Clear ONLY approvedSnapshotIdOrNull while PRESERVING latestHistoricalSnapshotIdOrNull (§9.3).
    const nextPointer = CurrentPublicationPointerV1Schema.parse({
      resourceIdentityId: snapshot.resourceIdentityId,
      approvedSnapshotIdOrNull: null,
      latestHistoricalSnapshotIdOrNull: snapshot.publicationSnapshotId,
      latestHistoricalStatusOrNull: toStatus,
      latestTransitionIdOrNull: terminalTransition.transitionId,
      pointerVersion: pointer.pointerVersion + 1,
    });

    // Emit exactly 1 PublicationOutboxEventV1 (§9.4).
    const outboxEvent = buildPublicationOutboxEventV1({
      eventType: isHide ? "PUBLICATION_SNAPSHOT_HIDDEN_V1" : "PUBLICATION_SNAPSHOT_REVOKED_V1",
      resourceIdentityId: snapshot.resourceIdentityId,
      publicationSnapshotIds: [snapshot.publicationSnapshotId],
      transitionIds: [terminalTransition.transitionId],
      payload: {
        approvedSnapshotIdOrNull: null,
        latestHistoricalSnapshotId: snapshot.publicationSnapshotId,
        latestHistoricalStatus: toStatus,
        pointerVersion: nextPointer.pointerVersion,
      },
      createdAt: tx.dbNowIso,
    });

    await this.#deps.publicationStore.insertPublicationStatusTransition(tx, terminalTransition);
    await this.#deps.publicationStore.updateCurrentPublicationPointer(
      tx,
      pointer.pointerVersion,
      nextPointer,
    );
    await this.#deps.publicationStore.insertOutboxEvent(tx, outboxEvent);
    const nextGuard = await this.#deps.editorialStore.incrementResourceCommandGuard(
      tx,
      snapshot.resourceIdentityId,
      lockedGuardAndPointer.guard.guardVersion,
    );

    // Lock order step 5: append RESOURCE audit event.
    await this.#appendAudit(
      tx,
      actor,
      command.requestId,
      [
        {
          scopeKind: "RESOURCE",
          scopeId: snapshot.resourceIdentityId,
          eventType: isHide ? "PUBLICATION_HIDDEN" : "PUBLICATION_REVOKED",
          subjectType: "PUBLICATION_SNAPSHOT",
          subjectId: snapshot.publicationSnapshotId,
          safeMetadata: {
            publicationSnapshotId: snapshot.publicationSnapshotId,
            transitionId: terminalTransition.transitionId,
            reasonCode: command.reasonCode,
            outboxEventId: outboxEvent.eventId,
            pointerVersion: nextPointer.pointerVersion,
          },
        },
      ],
      tx.dbNowIso,
    );

    const acceptedResult = buildAcceptedResult({
      commandKind: command.commandKind,
      requestId: command.requestId,
      objectId: snapshot.publicationSnapshotId,
      versions: {
        ...M06_EMPTY_OPAQUE_VERSIONS,
        resourceGuardVersionOrNull: nextGuard.guardVersion,
        pointerVersionOrNull: nextPointer.pointerVersion,
      },
      createdRecordIdOrNull: terminalTransition.transitionId,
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
