import {
  detectAlwaysWithheldSensitiveClasses,
  M05_SECTION_KEYS,
  M06ReviewIdSchema,
  type AuthenticatedPrincipalV1,
  type BlockerOverrideV1,
  type DelegationGrantV1,
  type DraftFieldV1,
  type EditorialReviewV1,
  type EvidenceItemV1,
  type FieldReviewDecisionV1,
  type M06AuditStorePortV1,
  type M06AuthStorePortV1,
  type M06Capability,
  type M06EditorialStorePortV1,
  type M06PublicationStatus,
  type M06PublicationStorePortV1,
  type M06QueryKind,
  type M06RetainedSourceEntrySummaryV1,
  type M06Role,
  type M06SourceReadContextV1,
  type M06TransactionPortV1,
  type PublicationSnapshotV1,
  type ReviewBlockerV1,
  type ReviewerNoteV1,
  type RoleAssignmentV1,
  type SourceEvidenceReadPortV1,
} from "@ai-ark/contracts";
import {
  deriveDraftFieldsFromClosure,
  hasPriorMaterialDecisionOrOverride,
} from "@ai-ark/editorial";
import type { M06PublicationServiceV1 } from "@ai-ark/publication";
import {
  computeEffectiveCapabilitiesForResource,
  evaluateAuthorization,
  evaluateDelegationStatus,
  getActiveRoleAssignments,
  isMfaAssuranceFresh,
  M06_ROLE_CAPABILITIES,
  recordAuthorizationDeniedAudit,
} from "@ai-ark/security";
import {
  buildApprovedPreviewViewModel,
  buildApprovedPreviewViewModelFromSummary,
  buildBlockerSummaryViewModels,
  buildDraftFieldViewModel,
  buildEvidenceLocatorViewFromPortResult,
  buildSourceDocumentViewFromPortResult,
  M06_UNAPPROVED_DRAFT_BANNER_TEXT,
  type DraftPreviewViewModelV1,
  type EditorialWorkspaceViewModelV1,
  type InspectorPaneViewModelV1,
  type UiDraftFieldItemViewModelV1,
  type UiDraftSectionViewModelV1,
  type UiEvidenceSummaryItemV1,
  type UiSourceDocumentViewV1,
} from "@ai-ark/ui";

import { EDITORIAL_CSS_ASSET_PATH, PROGRESSIVE_CLIENT_ASSET_PATH } from "./ssr.js";

const ALWAYS_WITHHELD_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)\.env(?:\.[^/]+)?$/iu,
  /(?:^|\/)id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/iu,
  /\.(?:pem|key|p12|pfx|jks|keystore)$/iu,
  /(?:^|\/)(?:credentials|secrets)\.(?:json|ya?ml|toml|txt|ini)$/iu,
];

const RESTRICTED_TECHNICAL_WARNING_MARKERS = new Set([
  "RESTRICTED_TECHNICAL",
  "SECURITY_FINDING",
  "SAFETY_FINDING",
  "INTERNAL_ARCHITECTURE",
  "NON_PUBLIC_CONFIG",
]);

function extractEvidenceLocatorPathOrNull(item: EvidenceItemV1): string | null {
  const locator = item.locatorOrNull;
  if (locator === null) {
    return null;
  }
  if ("path" in locator && typeof locator.path === "string") {
    return locator.path;
  }
  return null;
}

export function classifyEvidenceSummaryItemForSourcePane(
  item: EvidenceItemV1,
  backingEntry: M06RetainedSourceEntrySummaryV1 | undefined,
): UiEvidenceSummaryItemV1 {
  const locatorIsSensitive = item.locatorOrNull?.type === "SENSITIVE_LOCATOR";
  const locatorPath = extractEvidenceLocatorPathOrNull(item);
  const pathAlwaysWithheld =
    locatorPath !== null &&
    (ALWAYS_WITHHELD_PATH_PATTERNS.some((pattern) => pattern.test(locatorPath)) ||
      detectAlwaysWithheldSensitiveClasses(locatorPath).length > 0);
  const excerptAlwaysWithheld =
    item.excerptOrNull !== null &&
    detectAlwaysWithheldSensitiveClasses(item.excerptOrNull).length > 0;
  const entryAlwaysWithheld = backingEntry?.disposition === "WITHHELD_METADATA_ONLY";

  const isAlwaysWithheld = entryAlwaysWithheld || pathAlwaysWithheld || excerptAlwaysWithheld;
  const hasRestrictedWarning =
    backingEntry?.warnings.some((code) =>
      RESTRICTED_TECHNICAL_WARNING_MARKERS.has(code.toUpperCase()),
    ) ?? false;
  const isRestrictedTechnical = !isAlwaysWithheld && (locatorIsSensitive || hasRestrictedWarning);

  const visibilityState: UiEvidenceSummaryItemV1["visibilityState"] = isAlwaysWithheld
    ? "WITHHELD"
    : isRestrictedTechnical
      ? "RESTRICTED_TECHNICAL"
      : "ORDINARY";

  return {
    evidenceItemId: item.id,
    evidenceType: item.evidenceType,
    locatorTypeOrRedacted:
      isAlwaysWithheld || locatorIsSensitive ? "REDACTED" : (item.locatorOrNull?.type ?? "NONE"),
    contentFingerprint: item.contentFingerprint,
    visibilityState,
    redacted: isAlwaysWithheld || isRestrictedTechnical,
    warnings: backingEntry !== undefined ? [...backingEntry.warnings] : [],
  };
}

export interface EditorialReviewQueryDependenciesV1 {
  readonly txPort?: M06TransactionPortV1;
  readonly auditStore?: M06AuditStorePortV1;
  readonly authStore: M06AuthStorePortV1;
  readonly editorialStore: M06EditorialStorePortV1;
  readonly publicationStore: M06PublicationStorePortV1;
  readonly publicationService: M06PublicationServiceV1;
  readonly sourceEvidenceReadPort: SourceEvidenceReadPortV1;
}

export interface EditorialReviewJsonPayloadV1 {
  readonly schemaVersion: "M06_EDITORIAL_REVIEW_QUERY_V1";
  readonly accessTier: "EDITORIAL" | "RESEARCHER_APPROVED" | "VIEWER_APPROVED";
  readonly review: EditorialReviewV1;
  readonly noteSetVersionOrNull: number | null;
  readonly overrideSetVersionOrNull: number | null;
  readonly pointerVersion: number;
  readonly fields: readonly DraftFieldV1[];
  readonly decisions: readonly FieldReviewDecisionV1[];
  readonly notes: readonly ReviewerNoteV1[];
  readonly blockers: readonly ReviewBlockerV1[];
  readonly overrides: readonly BlockerOverrideV1[];
  readonly approvedSnapshotOrNull: {
    readonly publicationSnapshotId: string;
    readonly resourceIdentityId: string;
    readonly resourceVersionIdentityId: string;
    readonly sourceSnapshotId: string;
    readonly sourceRevision: string;
    readonly replacementKind: PublicationSnapshotV1["replacementKind"];
    readonly approvedContent: PublicationSnapshotV1["approvedContent"];
    readonly contentFingerprint: string;
    readonly approvedAt: string;
    readonly recordFingerprint: string;
    readonly publicProvenanceSummaryOrNull: PublicationSnapshotV1["publicProvenanceSummary"] | null;
  } | null;
}

export type EditorialReviewQueryOutcomeV1 =
  | {
      readonly kind: "OK";
      readonly jsonPayload: EditorialReviewJsonPayloadV1;
      readonly buildViewModel: (options: {
        readonly csrfToken: string;
        readonly selectedFieldKeyOrNull: string | null;
        readonly selectedDocumentIdOrNull: string | null;
        readonly selectedEvidenceItemIdOrNull: string | null;
        readonly cursorOrNull: string | null;
      }) => Promise<EditorialWorkspaceViewModelV1>;
    }
  | { readonly kind: "NOT_FOUND" }
  | { readonly kind: "REJECTED"; readonly code: "ROLE_NOT_AUTHORIZED" }
  | {
      readonly kind: "FAILED";
      readonly code: "PERSISTENCE_INTEGRITY_FAILED" | "PERSISTENCE_UNAVAILABLE";
    };

export interface AuthorizedReviewSourceContextResultV1 {
  readonly kind: "OK";
  readonly sourceCtx: M06SourceReadContextV1;
  readonly reviewResourceIdentityId: string;
}

export type ResolveReviewSourceContextOutcomeV1 =
  | AuthorizedReviewSourceContextResultV1
  | { readonly kind: "NOT_FOUND" }
  | { readonly kind: "REJECTED"; readonly code: "ROLE_NOT_AUTHORIZED" }
  | { readonly kind: "FAILED"; readonly code: "PERSISTENCE_UNAVAILABLE" };

async function loadActiveRolesForPrincipal(
  authStore: M06AuthStorePortV1,
  principalId: string,
): Promise<readonly RoleAssignmentV1[]> {
  const assignments = await authStore.listRoleAssignmentsForPrincipal(null, principalId);
  const transitions = await authStore.listAuthTransitionsForTargets(
    null,
    "ROLE_ASSIGNMENT",
    assignments.map((assignment) => assignment.assignmentId),
  );
  return getActiveRoleAssignments(assignments, transitions);
}

async function loadActiveDelegationsForPrincipalReview(
  authStore: M06AuthStorePortV1,
  principalId: string,
  reviewId: string,
  now: Date,
): Promise<readonly DelegationGrantV1[]> {
  const delegations = await authStore.listDelegationsForPrincipalReview(
    null,
    principalId,
    reviewId,
  );
  if (delegations.length === 0) {
    return [];
  }
  const transitions = await authStore.listAuthTransitionsForTargets(
    null,
    "DELEGATION",
    delegations.map((delegation) => delegation.delegationId),
  );
  return delegations.filter(
    (delegation) => evaluateDelegationStatus(delegation, transitions, now).status === "ACTIVE",
  );
}

async function emitQueryAuthzDeniedIfConfigured(input: {
  readonly deps: EditorialReviewQueryDependenciesV1;
  readonly actor: AuthenticatedPrincipalV1;
  readonly requestId: string;
  readonly errorCode:
    | "ROLE_NOT_AUTHORIZED"
    | "OBJECT_NOT_AUTHORIZED"
    | "STATE_NOT_AUTHORIZED"
    | "DELEGATION_REQUIRED"
    | "DELEGATION_EXPIRED"
    | "SEPARATION_OF_DUTIES_REQUIRED"
    | "MFA_ASSURANCE_REQUIRED";
  readonly queryKind: M06QueryKind;
  readonly requiredCapability: M06Capability;
  readonly resourceIdentityIdOrNull: string | null;
  readonly reviewIdOrNull: string | null;
  readonly preferredScopeKind: "PRINCIPAL" | "RESOURCE";
}): Promise<void> {
  if (input.deps.txPort === undefined || input.deps.auditStore === undefined) {
    return;
  }
  await recordAuthorizationDeniedAudit({
    txPort: input.deps.txPort,
    auditStore: input.deps.auditStore,
    actorPrincipalId: input.actor.principalId,
    sessionIdOrNull: input.actor.sessionId,
    requestId: input.requestId,
    errorCode: input.errorCode,
    commandOrQueryKind: input.queryKind,
    requiredCapabilityOrNull: input.requiredCapability,
    resourceIdentityIdOrNull: input.resourceIdentityIdOrNull,
    reviewIdOrNull: input.reviewIdOrNull,
    preferredScopeKind: input.preferredScopeKind,
  });
}

async function resolveCurrentPublicationStateForReview(
  publicationStore: M06PublicationStorePortV1,
  review: EditorialReviewV1,
): Promise<{
  readonly pointerVersion: number;
  readonly isCurrentlyApproved: boolean;
  readonly currentApprovedSnapshotOrNull: PublicationSnapshotV1 | null;
  readonly publicationStatusOrNull: M06PublicationStatus | null;
}> {
  const pointer = await publicationStore.findCurrentPublicationPointer(
    null,
    review.resourceIdentityId,
  );
  const pointerVersion = pointer?.pointerVersion ?? 1;

  if (pointer === undefined) {
    return {
      pointerVersion,
      isCurrentlyApproved: false,
      currentApprovedSnapshotOrNull: null,
      publicationStatusOrNull: null,
    };
  }

  let currentApprovedSnapshot: PublicationSnapshotV1 | undefined;
  if (
    pointer.approvedSnapshotIdOrNull !== null &&
    pointer.latestHistoricalStatusOrNull === "INTERNAL_APPROVED"
  ) {
    currentApprovedSnapshot = await publicationStore.findPublicationSnapshotById(
      null,
      pointer.approvedSnapshotIdOrNull,
    );
  }

  // Strictly bind approved status to THIS review.reviewId so a superseded historical review
  // NEVER inherits a successor review's INTERNAL_APPROVED snapshot (M06-AC-05, M06-AC-13).
  if (
    review.state === "APPROVED" &&
    currentApprovedSnapshot?.editorialReviewId === review.reviewId
  ) {
    return {
      pointerVersion,
      isCurrentlyApproved: true,
      currentApprovedSnapshotOrNull: currentApprovedSnapshot,
      publicationStatusOrNull: "INTERNAL_APPROVED",
    };
  }

  if (review.state === "APPROVED") {
    if (
      currentApprovedSnapshot !== undefined &&
      currentApprovedSnapshot.editorialReviewId !== review.reviewId
    ) {
      return {
        pointerVersion,
        isCurrentlyApproved: false,
        currentApprovedSnapshotOrNull: null,
        publicationStatusOrNull: "SUPERSEDED",
      };
    }
    const historicalStatus =
      pointer.latestHistoricalStatusOrNull !== null &&
      pointer.latestHistoricalStatusOrNull !== "INTERNAL_APPROVED"
        ? pointer.latestHistoricalStatusOrNull
        : null;
    return {
      pointerVersion,
      isCurrentlyApproved: false,
      currentApprovedSnapshotOrNull: null,
      publicationStatusOrNull: historicalStatus,
    };
  }

  return {
    pointerVersion,
    isCurrentlyApproved: false,
    currentApprovedSnapshotOrNull: null,
    publicationStatusOrNull: null,
  };
}

function principalHasEditorialDraftReadAuthority(
  activeRoles: readonly RoleAssignmentV1[],
  resourceIdentityId: string,
): boolean {
  return activeRoles.some((assignment) => {
    const scopeMatches =
      assignment.scopeKind === "GLOBAL" ||
      assignment.resourceIdentityIdOrNull === resourceIdentityId;
    if (!scopeMatches) {
      return false;
    }
    const grant = M06_ROLE_CAPABILITIES[assignment.role].REVIEW_READ;
    return grant === "ALLOW" || grant === "ASSIGNED_RESOURCE";
  });
}

export async function resolveAuthorizedReviewSourceContext(input: {
  readonly deps: EditorialReviewQueryDependenciesV1;
  readonly actor: AuthenticatedPrincipalV1;
  readonly reviewId: string;
  readonly requestId: string;
  readonly queryKind?: M06QueryKind;
  readonly now: Date;
}): Promise<ResolveReviewSourceContextOutcomeV1> {
  const queryKind = input.queryKind ?? "ListSourceEntries";
  try {
    const activeRoles = await loadActiveRolesForPrincipal(
      input.deps.authStore,
      input.actor.principalId,
    );
    const hasAnyReadCapableRole = activeRoles.some(
      (assignment) => M06_ROLE_CAPABILITIES[assignment.role].REVIEW_READ !== "DENY",
    );
    if (!hasAnyReadCapableRole) {
      await emitQueryAuthzDeniedIfConfigured({
        deps: input.deps,
        actor: input.actor,
        requestId: input.requestId,
        errorCode: "ROLE_NOT_AUTHORIZED",
        queryKind,
        requiredCapability: "REVIEW_READ",
        resourceIdentityIdOrNull: null,
        reviewIdOrNull: null,
        preferredScopeKind: "PRINCIPAL",
      });
      return { kind: "REJECTED", code: "ROLE_NOT_AUTHORIZED" };
    }

    if (!M06ReviewIdSchema.safeParse(input.reviewId).success) {
      return { kind: "NOT_FOUND" };
    }
    const reviewWithGuards = await input.deps.editorialStore.findEditorialReviewById(
      null,
      input.reviewId,
    );
    if (reviewWithGuards === undefined) {
      return { kind: "NOT_FOUND" };
    }

    const review = reviewWithGuards.review;
    const pubState = await resolveCurrentPublicationStateForReview(
      input.deps.publicationStore,
      review,
    );

    const readDecision = evaluateAuthorization({
      principal: input.actor,
      activeRoles,
      requiredCapability: "REVIEW_READ",
      resourceIdentityIdOrNull: review.resourceIdentityId,
      reviewStateOrNull: review.state,
      publicationStatusOrNull: pubState.publicationStatusOrNull,
      now: input.now,
    });
    if (!readDecision.allowed) {
      await emitQueryAuthzDeniedIfConfigured({
        deps: input.deps,
        actor: input.actor,
        requestId: input.requestId,
        errorCode: readDecision.code,
        queryKind,
        requiredCapability: "REVIEW_READ",
        resourceIdentityIdOrNull: review.resourceIdentityId,
        reviewIdOrNull: review.reviewId,
        preferredScopeKind: "RESOURCE",
      });
      return { kind: "NOT_FOUND" };
    }

    const capabilities = computeEffectiveCapabilitiesForResource({
      principal: input.actor,
      activeRoles,
      resourceIdentityIdOrNull: review.resourceIdentityId,
      reviewIdOrNull: review.reviewId,
      reviewStateOrNull: review.state,
      publicationStatusOrNull: pubState.publicationStatusOrNull,
      now: input.now,
    });

    return {
      kind: "OK",
      reviewResourceIdentityId: review.resourceIdentityId,
      sourceCtx: {
        principal: input.actor,
        resourceIdentityId: review.resourceIdentityId,
        reviewId: review.reviewId,
        reviewState: review.state,
        sourceSnapshotId: review.sourceSnapshotId,
        sourceRevision: review.sourceRevision,
        capabilities,
        requestId: input.requestId,
      },
    };
  } catch {
    return { kind: "FAILED", code: "PERSISTENCE_UNAVAILABLE" };
  }
}

export async function queryAuthorizedEditorialReview(input: {
  readonly deps: EditorialReviewQueryDependenciesV1;
  readonly actor: AuthenticatedPrincipalV1;
  readonly reviewId: string;
  readonly requestId: string;
  readonly now: Date;
}): Promise<EditorialReviewQueryOutcomeV1> {
  try {
    const activeRoles = await loadActiveRolesForPrincipal(
      input.deps.authStore,
      input.actor.principalId,
    );
    const hasAnyReadCapableRole = activeRoles.some(
      (assignment) => M06_ROLE_CAPABILITIES[assignment.role].REVIEW_READ !== "DENY",
    );
    if (!hasAnyReadCapableRole) {
      await emitQueryAuthzDeniedIfConfigured({
        deps: input.deps,
        actor: input.actor,
        requestId: input.requestId,
        errorCode: "ROLE_NOT_AUTHORIZED",
        queryKind: "GetEditorialReview",
        requiredCapability: "REVIEW_READ",
        resourceIdentityIdOrNull: null,
        reviewIdOrNull: null,
        preferredScopeKind: "PRINCIPAL",
      });
      return { kind: "REJECTED", code: "ROLE_NOT_AUTHORIZED" };
    }

    if (!M06ReviewIdSchema.safeParse(input.reviewId).success) {
      return { kind: "NOT_FOUND" };
    }
    const reviewWithGuards = await input.deps.editorialStore.findEditorialReviewById(
      null,
      input.reviewId,
    );
    if (reviewWithGuards === undefined) {
      return { kind: "NOT_FOUND" };
    }

    const review = reviewWithGuards.review;
    const pubState = await resolveCurrentPublicationStateForReview(
      input.deps.publicationStore,
      review,
    );
    const pointerVersion = pubState.pointerVersion;

    let approvedSnapshot: PublicationSnapshotV1 | null = null;
    let approvedSnapshotSummary: EditorialReviewJsonPayloadV1["approvedSnapshotOrNull"] = null;
    let isCurrentlyApproved = false;

    if (pubState.isCurrentlyApproved && pubState.currentApprovedSnapshotOrNull !== null) {
      const snapshotQuery = await input.deps.publicationService.queryInternalPublicationSnapshot(
        {
          actorPrincipalId: input.actor.principalId,
          actorSessionId: input.actor.sessionId,
        },
        pubState.currentApprovedSnapshotOrNull.publicationSnapshotId,
        { approvedOnly: true, now: input.now },
      );
      if (snapshotQuery.kind === "FOUND") {
        isCurrentlyApproved = true;
        approvedSnapshot = snapshotQuery.snapshotOrNull;
        approvedSnapshotSummary = {
          publicationSnapshotId: snapshotQuery.publicationSnapshotId,
          resourceIdentityId: snapshotQuery.resourceIdentityId,
          resourceVersionIdentityId: snapshotQuery.resourceVersionIdentityId,
          sourceSnapshotId: snapshotQuery.sourceSnapshotId,
          sourceRevision: snapshotQuery.sourceRevision,
          replacementKind: snapshotQuery.replacementKind,
          approvedContent: snapshotQuery.approvedContent,
          contentFingerprint: snapshotQuery.contentFingerprint,
          approvedAt: snapshotQuery.approvedAt,
          recordFingerprint: snapshotQuery.recordFingerprint,
          publicProvenanceSummaryOrNull: snapshotQuery.publicProvenanceSummaryOrNull,
        };
      }
    }

    const effectivePublicationStatus: M06PublicationStatus | null = isCurrentlyApproved
      ? "INTERNAL_APPROVED"
      : pubState.publicationStatusOrNull === "INTERNAL_APPROVED"
        ? null
        : pubState.publicationStatusOrNull;

    const readDecision = evaluateAuthorization({
      principal: input.actor,
      activeRoles,
      requiredCapability: "REVIEW_READ",
      resourceIdentityIdOrNull: review.resourceIdentityId,
      reviewStateOrNull: review.state,
      publicationStatusOrNull: effectivePublicationStatus,
      now: input.now,
    });
    if (!readDecision.allowed) {
      await emitQueryAuthzDeniedIfConfigured({
        deps: input.deps,
        actor: input.actor,
        requestId: input.requestId,
        errorCode: readDecision.code,
        queryKind: "GetEditorialReview",
        requiredCapability: "REVIEW_READ",
        resourceIdentityIdOrNull: review.resourceIdentityId,
        reviewIdOrNull: review.reviewId,
        preferredScopeKind: "RESOURCE",
      });
      // M06-AC-13 / §7: return 404 NOT_FOUND to avoid existence disclosure.
      return { kind: "NOT_FOUND" };
    }

    const hasEditorialDraftReadAuthority = principalHasEditorialDraftReadAuthority(
      activeRoles,
      review.resourceIdentityId,
    );

    // Non-editorial roles (VIEWER, VALIDATION_RESEARCHER) can NEVER view unapproved/hidden/revoked/superseded reviews.
    if (
      !hasEditorialDraftReadAuthority &&
      (!isCurrentlyApproved || approvedSnapshotSummary === null)
    ) {
      await emitQueryAuthzDeniedIfConfigured({
        deps: input.deps,
        actor: input.actor,
        requestId: input.requestId,
        errorCode: "STATE_NOT_AUTHORIZED",
        queryKind: "GetEditorialReview",
        requiredCapability: "REVIEW_READ",
        resourceIdentityIdOrNull: review.resourceIdentityId,
        reviewIdOrNull: review.reviewId,
        preferredScopeKind: "RESOURCE",
      });
      return { kind: "NOT_FOUND" };
    }

    const capabilities = computeEffectiveCapabilitiesForResource({
      principal: input.actor,
      activeRoles,
      resourceIdentityIdOrNull: review.resourceIdentityId,
      reviewIdOrNull: review.reviewId,
      reviewStateOrNull: review.state,
      publicationStatusOrNull: effectivePublicationStatus,
      now: input.now,
    });
    const canReadSourceText = capabilities.has("SOURCE_TEXT_READ");
    const canReadEvidenceSummary = capabilities.has("EVIDENCE_SUMMARY_READ");
    const canRequestRestricted = capabilities.has("RESTRICTED_EVIDENCE_READ");

    const accessTier: EditorialReviewJsonPayloadV1["accessTier"] = canReadSourceText
      ? "EDITORIAL"
      : canReadEvidenceSummary
        ? "RESEARCHER_APPROVED"
        : "VIEWER_APPROVED";

    const closure = await input.deps.editorialStore.readReviewSourceClosure(
      null,
      review.reviewSourceFingerprint,
    );
    if (closure === undefined) {
      return { kind: "FAILED", code: "PERSISTENCE_INTEGRITY_FAILED" };
    }
    const derivedFields = deriveDraftFieldsFromClosure(closure);
    if (!derivedFields.ok) {
      return { kind: "FAILED", code: "PERSISTENCE_INTEGRITY_FAILED" };
    }

    const [decisions, notes, blockers, overrides, activeDelegations] = await Promise.all([
      input.deps.editorialStore.listFieldDecisions(null, review.reviewId),
      input.deps.editorialStore.listReviewerNotes(null, review.reviewId),
      input.deps.editorialStore.listReviewBlockers(null, review.reviewId),
      input.deps.editorialStore.listBlockerOverrides(null, review.reviewId),
      loadActiveDelegationsForPrincipalReview(
        input.deps.authStore,
        input.actor.principalId,
        review.reviewId,
        input.now,
      ),
    ]);

    const jsonPayload: EditorialReviewJsonPayloadV1 =
      accessTier === "VIEWER_APPROVED"
        ? {
            schemaVersion: "M06_EDITORIAL_REVIEW_QUERY_V1",
            accessTier,
            review,
            noteSetVersionOrNull: null,
            overrideSetVersionOrNull: null,
            pointerVersion,
            fields: [],
            decisions: [],
            notes: [],
            blockers: [],
            overrides: [],
            approvedSnapshotOrNull: approvedSnapshotSummary,
          }
        : accessTier === "RESEARCHER_APPROVED"
          ? {
              schemaVersion: "M06_EDITORIAL_REVIEW_QUERY_V1",
              accessTier,
              review,
              noteSetVersionOrNull: null,
              overrideSetVersionOrNull: null,
              pointerVersion,
              fields: [],
              decisions: [],
              notes: [],
              blockers: [],
              overrides: [],
              approvedSnapshotOrNull: approvedSnapshotSummary,
            }
          : {
              schemaVersion: "M06_EDITORIAL_REVIEW_QUERY_V1",
              accessTier,
              review,
              noteSetVersionOrNull: reviewWithGuards.noteSetVersion,
              overrideSetVersionOrNull: reviewWithGuards.overrideSetVersion,
              pointerVersion,
              fields: derivedFields.fields,
              decisions,
              notes,
              blockers,
              overrides,
              approvedSnapshotOrNull: approvedSnapshotSummary,
            };

    const buildViewModel = async (options: {
      readonly csrfToken: string;
      readonly selectedFieldKeyOrNull: string | null;
      readonly selectedDocumentIdOrNull: string | null;
      readonly selectedEvidenceItemIdOrNull: string | null;
      readonly cursorOrNull: string | null;
    }): Promise<EditorialWorkspaceViewModelV1> => {
      const sourceCtx: M06SourceReadContextV1 = {
        principal: input.actor,
        resourceIdentityId: review.resourceIdentityId,
        reviewId: review.reviewId,
        reviewState: review.state,
        sourceSnapshotId: review.sourceSnapshotId,
        sourceRevision: review.sourceRevision,
        capabilities,
        requestId: input.requestId,
      };

      let entries: readonly M06RetainedSourceEntrySummaryV1[] = [];
      if (canReadSourceText || canReadEvidenceSummary) {
        const entryResult = await input.deps.sourceEvidenceReadPort.listRetainedEntries(sourceCtx);
        if (entryResult.kind === "OK") {
          entries = entryResult.entries;
        }
      }

      let documentView: UiSourceDocumentViewV1 = { kind: "NONE_SELECTED" };
      if (options.selectedDocumentIdOrNull !== null && canReadSourceText) {
        const docResult = await input.deps.sourceEvidenceReadPort.readRetainedDocument(
          sourceCtx,
          options.selectedDocumentIdOrNull,
          options.cursorOrNull,
        );
        documentView = buildSourceDocumentViewFromPortResult(
          options.selectedDocumentIdOrNull,
          docResult,
          { canRequestRestrictedEvidence: canRequestRestricted, requestPathOrNull: null },
        );
      } else if (
        options.selectedEvidenceItemIdOrNull !== null &&
        (canReadEvidenceSummary || canReadSourceText)
      ) {
        const evidenceResult = await input.deps.sourceEvidenceReadPort.readEvidenceLocator(
          sourceCtx,
          options.selectedEvidenceItemIdOrNull,
          options.cursorOrNull,
        );
        documentView = buildEvidenceLocatorViewFromPortResult(
          options.selectedEvidenceItemIdOrNull,
          evidenceResult,
          {
            canRequestRestrictedEvidence: canRequestRestricted,
            requestPathOrNull: `/internal/editorial-reviews/${encodeURIComponent(review.reviewId)}?evidence=${encodeURIComponent(options.selectedEvidenceItemIdOrNull)}`,
          },
        );
      }

      const entryBySourceEntryId = new Map<string, M06RetainedSourceEntrySummaryV1>(
        entries.map((entry) => [entry.sourceEntryId, entry]),
      );
      const entryByDocumentId = new Map<string, M06RetainedSourceEntrySummaryV1>();
      for (const entry of entries) {
        if (entry.sourceDocumentIdOrNull !== null) {
          entryByDocumentId.set(entry.sourceDocumentIdOrNull, entry);
        }
      }

      const evidenceSummaryItems: UiEvidenceSummaryItemV1[] = canReadEvidenceSummary
        ? closure.acceptedBindingSnapshot.evidenceItems.map((item) => {
            const backingEntry =
              (item.sourceEntryIdOrNull !== null
                ? entryBySourceEntryId.get(item.sourceEntryIdOrNull)
                : undefined) ??
              (item.sourceDocumentIdOrNull !== null
                ? entryByDocumentId.get(item.sourceDocumentIdOrNull)
                : undefined);
            return classifyEvidenceSummaryItemForSourcePane(item, backingEntry);
          })
        : [];

      const activeRoleNames: readonly M06Role[] = [
        ...new Set(
          activeRoles
            .filter(
              (assignment) =>
                assignment.scopeKind === "GLOBAL" ||
                assignment.resourceIdentityIdOrNull === review.resourceIdentityId,
            )
            .map((assignment) => assignment.role),
        ),
      ];
      const capabilityList: readonly M06Capability[] = [...capabilities];
      const mfaFresh = isMfaAssuranceFresh(input.actor.assurance, input.now);

      const isApprovedMode = isCurrentlyApproved && approvedSnapshotSummary !== null;
      if (isApprovedMode && approvedSnapshotSummary !== null) {
        const approvedPreviewPane =
          approvedSnapshot !== null
            ? buildApprovedPreviewViewModel(approvedSnapshot)
            : buildApprovedPreviewViewModelFromSummary(approvedSnapshotSummary);
        return {
          mode: "APPROVED",
          actor: {
            principalId: input.actor.principalId,
            activeRoles: activeRoleNames,
            capabilities: capabilityList,
            mfaFresh,
          },
          review,
          sourcePane: {
            reviewId: review.reviewId,
            sourceSnapshotId: review.sourceSnapshotId,
            sourceRevision: review.sourceRevision,
            entries,
            selectedDocumentIdOrNull: options.selectedDocumentIdOrNull,
            selectedEvidenceItemIdOrNull: options.selectedEvidenceItemIdOrNull,
            documentView,
            evidenceItems: evidenceSummaryItems,
            acquisitionWarnings: [],
            canReadSourceText,
            canRequestRestrictedEvidence: canRequestRestricted,
            csrfToken: options.csrfToken,
          },
          previewPane: approvedPreviewPane,
          inspectorPane: null,
          statusBannerOrNull: null,
          errors: [],
          csrfToken: options.csrfToken,
          stylesheetHref: EDITORIAL_CSS_ASSET_PATH,
          clientScriptHref: PROGRESSIVE_CLIENT_ASSET_PATH,
        };
      }

      if (!hasEditorialDraftReadAuthority) {
        throw new Error("EDITORIAL_DRAFT_ACCESS_FORBIDDEN");
      }

      const fieldVms: UiDraftFieldItemViewModelV1[] = derivedFields.fields.map((field) =>
        buildDraftFieldViewModel({
          field,
          decisions,
          claims: closure.acceptedBindingSnapshot.claims,
          links: closure.acceptedBindingSnapshot.links,
          canDecide: capabilities.has(field.requiredCapability),
        }),
      );
      const fieldVmByKey = new Map<string, UiDraftFieldItemViewModelV1>(
        fieldVms.map((vm) => [vm.field.fieldKey, vm]),
      );

      const selectedFieldOrNull: UiDraftFieldItemViewModelV1 | null =
        options.selectedFieldKeyOrNull !== null
          ? (fieldVmByKey.get(options.selectedFieldKeyOrNull) ?? fieldVms[0] ?? null)
          : (fieldVms[0] ?? null);

      const sectionsByKey = new Map(
        closure.draftRevision.sections.map((section) => [section.key, section]),
      );
      const sections: UiDraftSectionViewModelV1[] = M05_SECTION_KEYS.map((sectionKey) => {
        const section = sectionsByKey.get(sectionKey);
        const sectionFields = fieldVms.filter((vm) => vm.field.sectionKey === sectionKey);
        return {
          key: sectionKey,
          state: section?.state ?? "NOT_PROVIDED",
          omittedItemCount: section?.omittedItemCount ?? 0,
          fields: sectionFields,
          syntheticProvenanceItemOrNull:
            sectionKey === "SOURCE_AND_EVIDENCE"
              ? {
                  atomId: derivedFields.syntheticProvenance.item.atomId,
                  text: derivedFields.syntheticProvenance.item.text,
                  displayClass: "PROVENANCE_METADATA",
                }
              : null,
        };
      });

      const blockerSummaries = buildBlockerSummaryViewModels(blockers, overrides);
      const hardOpenCount = blockerSummaries.filter(
        (b) => b.severity === "HARD" && b.state === "OPEN",
      ).length;
      const softOpenOverriddenCount = blockerSummaries.filter(
        (b) => b.severity === "SOFT" && b.state === "OPEN" && b.overrideOrNull !== null,
      ).length;
      const softOpenUnoverriddenCount = blockerSummaries.filter(
        (b) => b.severity === "SOFT" && b.state === "OPEN" && b.overrideOrNull === null,
      ).length;

      const draftPreviewPane: DraftPreviewViewModelV1 = {
        kind: "UNAPPROVED_DRAFT",
        bannerText: M06_UNAPPROVED_DRAFT_BANNER_TEXT,
        review,
        draftMode: closure.canonicalRequest.mode,
        noteSetVersion: reviewWithGuards.noteSetVersion,
        overrideSetVersion: reviewWithGuards.overrideSetVersion,
        pointerVersion,
        sections,
        selectedFieldKeyOrNull: selectedFieldOrNull?.field.fieldKey ?? null,
        blockers: blockerSummaries,
        hardOpenCount,
        softOpenUnoverriddenCount,
        softOpenOverriddenCount,
      };

      const approvalDelegation = activeDelegations.find(
        (delegation) =>
          delegation.delegationKind === "TECHNICAL_APPROVAL_DELEGATION" &&
          delegation.resourceIdentityId === review.resourceIdentityId &&
          delegation.reviewId === review.reviewId,
      );
      const overrideDelegationByBlockerCode: Record<string, string> = {};
      for (const delegation of activeDelegations) {
        if (
          delegation.delegationKind === "SOFT_BLOCKER_OVERRIDE_DELEGATION" &&
          delegation.resourceIdentityId === review.resourceIdentityId &&
          delegation.reviewId === review.reviewId &&
          delegation.blockerCodeOrNull !== null
        ) {
          overrideDelegationByBlockerCode[delegation.blockerCodeOrNull] = delegation.delegationId;
        }
      }

      const canEvaluate =
        capabilities.has("NONTECHNICAL_FIELD_DECIDE") || capabilities.has("TECHNICAL_FIELD_DECIDE");
      const canOverrideSoftBlocker =
        capabilities.has("OVERRIDE_SOFT_BLOCKER") ||
        Object.keys(overrideDelegationByBlockerCode).length > 0;
      const canApprove = capabilities.has("APPROVE_INTERNAL") || approvalDelegation !== undefined;
      const canReject = capabilities.has("REVIEW_REJECT");
      const canAddNote = canEvaluate || canReject;

      const inspectorPane: InspectorPaneViewModelV1 = {
        review,
        noteSetVersion: reviewWithGuards.noteSetVersion,
        overrideSetVersion: reviewWithGuards.overrideSetVersion,
        pointerVersion,
        selectedFieldOrNull,
        notes,
        openSoftBlockers: blockerSummaries.filter(
          (b) => b.severity === "SOFT" && b.state === "OPEN",
        ),
        canEvaluate,
        canOverrideSoftBlocker,
        canReject,
        canApprove,
        canAddNote,
        actorHasPriorMaterialDecisionOrOverride: hasPriorMaterialDecisionOrOverride(
          input.actor.principalId,
          decisions,
          overrides,
        ),
        mfaFresh,
        availableDelegations: {
          approvalDelegationIdOrNull: approvalDelegation?.delegationId ?? null,
          overrideDelegationByBlockerCode,
        },
        csrfToken: options.csrfToken,
        conflictFieldKeyOrNull: null,
      };

      return {
        mode: "DRAFT",
        actor: {
          principalId: input.actor.principalId,
          activeRoles: activeRoleNames,
          capabilities: capabilityList,
          mfaFresh,
        },
        review,
        sourcePane: {
          reviewId: review.reviewId,
          sourceSnapshotId: review.sourceSnapshotId,
          sourceRevision: review.sourceRevision,
          entries,
          selectedDocumentIdOrNull: options.selectedDocumentIdOrNull,
          selectedEvidenceItemIdOrNull: options.selectedEvidenceItemIdOrNull,
          documentView,
          evidenceItems: evidenceSummaryItems,
          acquisitionWarnings: [],
          canReadSourceText,
          canRequestRestrictedEvidence: canRequestRestricted,
          csrfToken: options.csrfToken,
        },
        previewPane: draftPreviewPane,
        inspectorPane,
        statusBannerOrNull: null,
        errors: [],
        csrfToken: options.csrfToken,
        stylesheetHref: EDITORIAL_CSS_ASSET_PATH,
        clientScriptHref: PROGRESSIVE_CLIENT_ASSET_PATH,
      };
    };

    return { kind: "OK", jsonPayload, buildViewModel };
  } catch {
    return { kind: "FAILED", code: "PERSISTENCE_UNAVAILABLE" };
  }
}
