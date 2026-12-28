import type {
  BlockerOverrideV1,
  ClaimEvidenceLinkV1,
  ClaimV1,
  DraftFieldV1,
  EditorialReviewV1,
  FieldReviewDecisionV1,
  M06BlockerCode,
  M06Capability,
  M06ErrorCode,
  M06EvidenceLocatorReadResultV1,
  M06MaterialFieldKey,
  M06ReasonCode,
  M06RetainedSourceEntrySummaryV1,
  M06Role,
  M06SectionKey,
  M06SourceDocumentWindowResultV1,
  PublicationSnapshotV1,
  ReviewBlockerV1,
  ReviewerNoteV1,
  VisiblePublicationNoteV1,
} from "@ai-ark/contracts";
import {
  detectAlwaysWithheldSensitiveClasses,
  isM06SoftBlockerCode,
  M05_SECTION_KEYS,
} from "@ai-ark/contracts";

export const M06_UNAPPROVED_DRAFT_BANNER_TEXT =
  "AI-generated draft — human review required" as const;

export const M06_APPROVED_PREVIEW_BADGE_TEXT = "INTERNAL_APPROVED" as const;

export const M06_APPROVED_PREVIEW_NOTICE_TEXT =
  "Internal Approved Preview — Immutable Snapshot (Not Publicly Published)" as const;

export const M06_CSRF_HEADER_NAME = "X-M06-CSRF-Token" as const;

export const M06_SECTION_LABELS: Readonly<Record<M06SectionKey, string>> = Object.freeze({
  IDENTITY: "Identity",
  OUTCOME_STATEMENT: "Outcome Statement",
  BEST_FOR: "Best For",
  NOT_IDEAL_FOR: "Not Ideal For",
  CAPABILITIES: "Capabilities",
  SUGGESTED_TASKS: "Suggested Tasks",
  USE_CASES: "Use Cases",
  INSTALLATION: "Installation",
  COMPATIBILITY: "Compatibility",
  DEPENDENCIES: "Dependencies",
  PERMISSIONS: "Permissions",
  LIMITATIONS: "Limitations",
  MAINTENANCE: "Maintenance",
  SOURCE_AND_EVIDENCE: "Source and Evidence",
});

const SAFE_ERROR_MESSAGES: Readonly<Record<M06ErrorCode, string>> = Object.freeze({
  REQUEST_TOO_LARGE: "Request payload exceeds the maximum permitted byte limit.",
  JSON_INVALID: "Request body is not valid JSON.",
  SCHEMA_INVALID: "Request payload failed strict schema validation.",
  CSRF_INVALID: "Security token validation failed. Reload the page and retry.",
  AUTH_REQUIRED: "Authentication is required to access this internal editorial workspace.",
  AUTH_INVALID: "Authentication credentials could not be verified.",
  AUTH_EXPIRED: "Your session has expired. Sign in again to continue.",
  SESSION_REVOKED: "Your session was revoked. Sign in again to continue.",
  AUTH_PROVIDER_UNCONFIGURED: "Identity provider configuration is not available.",
  INVITATION_REQUIRED: "An active single-use invitation is required for first sign-in.",
  INVITATION_REVOKED: "The invitation is no longer active.",
  MFA_ASSURANCE_REQUIRED:
    "Recent MFA verification (within 15 minutes) is required for this action.",
  BOOTSTRAP_CONFIGURATION_INVALID: "Bootstrap configuration is incomplete or invalid.",
  BOOTSTRAP_ALREADY_COMPLETED: "Initial administrator bootstrap has already been completed.",
  ROLE_NOT_AUTHORIZED: "Your assigned role does not permit this action.",
  OBJECT_NOT_AUTHORIZED: "You are not authorized for this resource.",
  STATE_NOT_AUTHORIZED: "This action is not permitted in the current review or snapshot state.",
  DELEGATION_REQUIRED: "An active single-use delegation is required for this action.",
  DELEGATION_EXPIRED: "The delegation is expired or no longer valid.",
  SEPARATION_OF_DUTIES_REQUIRED:
    "Two-person separation of duties required: you cannot approve a review where you recorded a decision or override.",
  REVIEW_CONFLICT:
    "The review changed while you were editing. The latest server state has been loaded.",
  FIELD_CONFLICT:
    "This field changed while you were editing. Focus has been restored to the affected field.",
  POINTER_CONFLICT:
    "The publication pointer changed concurrently. Reload to inspect the latest version.",
  AUTHORIZATION_CONFLICT:
    "Authorization state changed concurrently. Reload and verify your permissions.",
  IDEMPOTENCY_KEY_REUSED: "This idempotency key was already used with a different command payload.",
  DRAFT_NOT_FOUND: "The requested draft revision could not be found.",
  DRAFT_INTEGRITY_FAILED: "Upstream draft integrity verification failed.",
  IDENTITY_RECONCILIATION_FAILED: "Predecessor identity reconciliation blocked this action.",
  SOURCE_BYTES_UNAVAILABLE: "Retained source bytes are unavailable or failed fingerprint checks.",
  FIELD_UNKNOWN: "The specified field key is not in the frozen M06 field registry.",
  DECISION_INVALID: "The field decision violates M06 decision or required-atom rules.",
  EDIT_REQUIRES_NEW_CLAIM:
    "Free-form wording changes are not permitted; create a new upstream Claim and draft instead.",
  BLOCKER_NOT_OVERRIDABLE: "This blocker is a hard blocker and cannot be overridden.",
  BLOCKERS_OPEN: "Open blockers prevent this transition until resolved or validly overridden.",
  REVIEW_NOT_READY: "Review must be evaluated and in READY_FOR_APPROVAL state before approval.",
  PUBLICATION_NOT_CURRENT: "The target publication snapshot is not the current approved snapshot.",
  LAST_ADMIN_REMOVAL_FORBIDDEN: "Cannot remove the last active global administrator.",
  PERSISTENCE_UNAVAILABLE: "Persistence layer is temporarily unavailable. Retry shortly.",
  PERSISTENCE_INTEGRITY_FAILED: "Stored canonical record integrity check failed.",
  AUDIT_UNAVAILABLE: "Audit log append failed; action was denied to preserve audit integrity.",
  CAPACITY_EXCEEDED: "Review capacity limit was exceeded.",
  SERIALIZATION_RETRY_EXHAUSTED: "Concurrent transaction retries were exhausted. Please retry.",
  CONTENT_HASH_COLLISION: "Canonical content hash integrity mismatch detected.",
});

export function sanitizeUiErrorMessage(code: string): string {
  const lookup: Readonly<Record<string, string | undefined>> = SAFE_ERROR_MESSAGES;
  return lookup[code] ?? "An internal editorial error occurred. Reload and retry.";
}

export function formatFingerprintPrefix(sha256: string, length = 12): string {
  const safeHex = /^[a-f0-9]+$/u.test(sha256) ? sha256 : "invalid";
  return safeHex.slice(0, Math.max(4, Math.min(64, length)));
}

export function toFieldDomId(fieldKey: string): string {
  const slug = fieldKey
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return `field-card-${slug || "unknown"}`;
}

export function toSectionDomId(sectionKey: M06SectionKey, mode: "draft" | "approved"): string {
  return `${mode}-section-${sectionKey}`;
}

export function sanitizeMetadataDisplayText(value: string): string {
  if (detectAlwaysWithheldSensitiveClasses(value).length > 0) {
    return "[WITHHELD]";
  }
  return value;
}

export interface UiActorSummaryV1 {
  readonly principalId: string;
  readonly activeRoles: readonly M06Role[];
  readonly capabilities: readonly M06Capability[];
  readonly mfaFresh: boolean;
}

export interface UiErrorBannerItemV1 {
  readonly code: M06ErrorCode;
  readonly message: string;
  readonly fieldKeyOrNull: M06MaterialFieldKey | null;
}

export interface UiStatusBannerV1 {
  readonly tone: "neutral" | "success" | "warning" | "error";
  readonly message: string;
  readonly liveMode: "polite" | "assertive";
}

export type UiSourceDocumentViewV1 =
  | { readonly kind: "NONE_SELECTED" }
  | {
      readonly kind: "DOCUMENT_TEXT";
      readonly sourceSnapshotId: string;
      readonly sourceRevision: string;
      readonly documentId: string;
      readonly contentFingerprint: string;
      readonly startByte: number;
      readonly endByte: number;
      readonly totalBytes: number;
      readonly lineCount: number;
      readonly text: string;
      readonly nextCursorOrNull: string | null;
    }
  | {
      readonly kind: "EVIDENCE_TEXT";
      readonly visibility: "ORDINARY_TEXT" | "RESTRICTED_TECHNICAL_TEXT";
      readonly evidenceItemId: string;
      readonly evidenceType: string;
      readonly contentFingerprint: string;
      readonly locatorTypeOrRedacted: string;
      readonly startByte: number;
      readonly endByte: number;
      readonly lineCount: number;
      readonly text: string;
      readonly nextCursorOrNull: string | null;
    }
  | {
      readonly kind: "SUMMARY_ONLY";
      readonly evidenceItemId: string;
      readonly evidenceType: string;
      readonly contentFingerprint: string;
      readonly locatorTypeOrRedacted: string;
      readonly visibilityState: "ORDINARY" | "RESTRICTED_TECHNICAL" | "WITHHELD" | "UNAVAILABLE";
      readonly redacted: boolean;
    }
  | {
      readonly kind: "REDACTED_RESTRICTED_TECHNICAL";
      readonly targetId: string;
      readonly canRequestRestrictedEvidence: boolean;
      readonly requestPathOrNull: string | null;
    }
  | {
      readonly kind: "WITHHELD";
      readonly targetId: string;
    }
  | {
      readonly kind: "SOURCE_BYTES_UNAVAILABLE";
      readonly targetId: string;
    }
  | {
      readonly kind: "UNAVAILABLE_STATE";
      readonly reason:
        "NOT_FOUND" | "CURSOR_INVALID" | "UNAUTHORIZED" | "AUDIT_UNAVAILABLE" | "UNAVAILABLE";
    };

export interface UiEvidenceSummaryItemV1 {
  readonly evidenceItemId: string;
  readonly evidenceType: string;
  readonly locatorTypeOrRedacted: string;
  readonly contentFingerprint: string;
  readonly visibilityState: "ORDINARY" | "RESTRICTED_TECHNICAL" | "WITHHELD" | "UNAVAILABLE";
  readonly redacted: boolean;
  readonly warnings: readonly string[];
}

export interface SourcePaneViewModelV1 {
  readonly reviewId: string;
  readonly sourceSnapshotId: string;
  readonly sourceRevision: string;
  readonly entries: readonly M06RetainedSourceEntrySummaryV1[];
  readonly selectedDocumentIdOrNull: string | null;
  readonly selectedEvidenceItemIdOrNull: string | null;
  readonly documentView: UiSourceDocumentViewV1;
  readonly evidenceItems: readonly UiEvidenceSummaryItemV1[];
  readonly acquisitionWarnings: readonly string[];
  readonly canReadSourceText: boolean;
  readonly canRequestRestrictedEvidence: boolean;
  readonly csrfToken: string;
}

export interface UiBlockerOverrideSummaryV1 {
  readonly overrideId: string;
  readonly reasonCode: M06ReasonCode;
  readonly visiblePublicationNote: string;
  readonly authorizedByPrincipalId: string;
  readonly createdAt: string;
}

export interface UiBlockerSummaryItemV1 {
  readonly blockerRecordId: string;
  readonly occurrenceId: string;
  readonly blockerCode: M06BlockerCode;
  readonly severity: "HARD" | "SOFT";
  readonly subjectKey: string;
  readonly state: "OPEN" | "RESOLVED";
  readonly occurrenceOrdinal: number;
  readonly recordFingerprint: string;
  readonly overrideOrNull: UiBlockerOverrideSummaryV1 | null;
}

export interface UiClaimMetadataV1 {
  readonly claimId: string;
  readonly fieldKey: string;
  readonly claimClass: ClaimV1["claimClass"];
  readonly status: ClaimV1["status"];
  readonly supportState: "SUPPORTED" | "QUALIFIED" | "AMBIGUOUS" | "REVIEW_REQUIRED";
  readonly internalConfidenceOrNull: number | null;
  readonly conflictIds: readonly string[];
  readonly warningCodes: readonly string[];
}

export interface UiEvidenceLinkViewV1 {
  readonly linkId: string;
  readonly claimId: string;
  readonly evidenceItemId: string;
  readonly relationship: ClaimEvidenceLinkV1["relationship"];
}

export interface UiDraftFieldItemViewModelV1 {
  readonly field: DraftFieldV1;
  readonly fieldVersion: number;
  readonly effectiveDecisionOrNull: FieldReviewDecisionV1 | null;
  readonly decisionHistory: readonly FieldReviewDecisionV1[];
  readonly claims: readonly UiClaimMetadataV1[];
  readonly evidenceLinks: readonly UiEvidenceLinkViewV1[];
  readonly conflicts: readonly string[];
  readonly warningCodes: readonly string[];
  readonly canDecide: boolean;
}

export interface UiSyntheticProvenanceItemV1 {
  readonly atomId: string;
  readonly text: string;
  readonly displayClass: "PROVENANCE_METADATA";
}

export interface UiDraftSectionViewModelV1 {
  readonly key: M06SectionKey;
  readonly state: "PRESENT" | "NOT_PROVIDED" | "WITHHELD";
  readonly omittedItemCount: number;
  readonly fields: readonly UiDraftFieldItemViewModelV1[];
  readonly syntheticProvenanceItemOrNull: UiSyntheticProvenanceItemV1 | null;
}

export interface DraftPreviewViewModelV1 {
  readonly kind: "UNAPPROVED_DRAFT";
  readonly bannerText: typeof M06_UNAPPROVED_DRAFT_BANNER_TEXT;
  readonly review: EditorialReviewV1;
  readonly draftMode: "DETERMINISTIC" | "AI_ASSISTED";
  readonly noteSetVersion: number;
  readonly overrideSetVersion: number;
  readonly pointerVersion: number;
  readonly sections: readonly UiDraftSectionViewModelV1[];
  readonly selectedFieldKeyOrNull: M06MaterialFieldKey | null;
  readonly blockers: readonly UiBlockerSummaryItemV1[];
  readonly hardOpenCount: number;
  readonly softOpenUnoverriddenCount: number;
  readonly softOpenOverriddenCount: number;
}

export interface UiApprovedItemViewModelV1 {
  readonly fieldKey: string;
  readonly atomId: string;
  readonly text: string;
  readonly displayClass: string;
  readonly qualifierCodes: readonly string[];
  readonly separatorAfterOrNull: string | null;
  readonly provenance: {
    readonly decisionIdOrNull: string | null;
    readonly claimIds: readonly string[];
    readonly evidenceItemIds: readonly string[];
    readonly interpretationClass: string;
  } | null;
}

export interface UiApprovedSectionViewModelV1 {
  readonly key: M06SectionKey;
  readonly state: "PRESENT" | "NOT_PROVIDED";
  readonly items: readonly UiApprovedItemViewModelV1[];
}

export interface ApprovedPreviewViewModelV1 {
  readonly kind: "INTERNAL_APPROVED_SNAPSHOT";
  readonly statusBadge: typeof M06_APPROVED_PREVIEW_BADGE_TEXT;
  readonly noticeText: typeof M06_APPROVED_PREVIEW_NOTICE_TEXT;
  readonly publicationSnapshotId: string;
  readonly resourceIdentityId: string;
  readonly resourceVersionIdentityId: string;
  readonly sourceSnapshotId: string;
  readonly sourceRevision: string;
  readonly replacementKind: PublicationSnapshotV1["replacementKind"];
  readonly predecessorPublicationSnapshotIdOrNull: string | null;
  readonly contentFingerprint: string;
  readonly provenanceFingerprint: string | null;
  readonly approvedByPrincipalId: string | null;
  readonly approvedAt: string;
  readonly sections: readonly UiApprovedSectionViewModelV1[];
  readonly visiblePublicationNotes: readonly VisiblePublicationNoteV1[];
}

export interface ApprovedPreviewSummaryInputV1 {
  readonly publicationSnapshotId: string;
  readonly resourceIdentityId: string;
  readonly resourceVersionIdentityId: string;
  readonly sourceSnapshotId: string;
  readonly sourceRevision: string;
  readonly replacementKind: PublicationSnapshotV1["replacementKind"];
  readonly predecessorPublicationSnapshotIdOrNull?: string | null;
  readonly approvedContent: PublicationSnapshotV1["approvedContent"];
  readonly contentFingerprint: string;
  readonly provenanceFingerprintOrNull?: string | null;
  readonly approvedByPrincipalIdOrNull?: string | null;
  readonly approvedAt: string;
  readonly publicProvenanceSummaryOrNull: PublicationSnapshotV1["publicProvenanceSummary"] | null;
}

export interface UiAvailableDelegationsV1 {
  readonly approvalDelegationIdOrNull: string | null;
  readonly overrideDelegationByBlockerCode: Readonly<Record<string, string>>;
}

export interface InspectorPaneViewModelV1 {
  readonly review: EditorialReviewV1;
  readonly noteSetVersion: number;
  readonly overrideSetVersion: number;
  readonly pointerVersion: number;
  readonly selectedFieldOrNull: UiDraftFieldItemViewModelV1 | null;
  readonly notes: readonly ReviewerNoteV1[];
  readonly openSoftBlockers: readonly UiBlockerSummaryItemV1[];
  readonly canEvaluate: boolean;
  readonly canOverrideSoftBlocker: boolean;
  readonly canReject: boolean;
  readonly canApprove: boolean;
  readonly canAddNote: boolean;
  readonly actorHasPriorMaterialDecisionOrOverride: boolean;
  readonly mfaFresh: boolean;
  readonly availableDelegations: UiAvailableDelegationsV1;
  readonly csrfToken: string;
  readonly conflictFieldKeyOrNull: M06MaterialFieldKey | null;
}

export interface EditorialWorkspaceViewModelV1 {
  readonly mode: "DRAFT" | "APPROVED";
  readonly actor: UiActorSummaryV1;
  readonly review: EditorialReviewV1;
  readonly sourcePane: SourcePaneViewModelV1;
  readonly previewPane: DraftPreviewViewModelV1 | ApprovedPreviewViewModelV1;
  readonly inspectorPane: InspectorPaneViewModelV1 | null;
  readonly statusBannerOrNull: UiStatusBannerV1 | null;
  readonly errors: readonly UiErrorBannerItemV1[];
  readonly csrfToken: string;
  readonly stylesheetHref: string;
  readonly clientScriptHref: string;
}

export function buildSourceDocumentViewFromPortResult(
  documentId: string,
  result: M06SourceDocumentWindowResultV1,
  options?: {
    readonly canRequestRestrictedEvidence?: boolean;
    readonly requestPathOrNull?: string | null;
  },
): UiSourceDocumentViewV1 {
  if (result.kind === "OK") {
    return {
      kind: "DOCUMENT_TEXT",
      sourceSnapshotId: result.sourceSnapshotId,
      sourceRevision: result.sourceRevision,
      documentId: result.documentId,
      contentFingerprint: result.contentFingerprint,
      startByte: result.startByte,
      endByte: result.endByte,
      totalBytes: result.totalBytes,
      lineCount: result.lineCount,
      text: result.text,
      nextCursorOrNull: result.nextCursorOrNull,
    };
  }
  if (result.kind === "WITHHELD") {
    return { kind: "WITHHELD", targetId: documentId };
  }
  if (result.kind === "SOURCE_BYTES_UNAVAILABLE") {
    return { kind: "SOURCE_BYTES_UNAVAILABLE", targetId: documentId };
  }
  if (result.kind === "REDACTED_RESTRICTED_TECHNICAL") {
    return {
      kind: "REDACTED_RESTRICTED_TECHNICAL",
      targetId: documentId,
      canRequestRestrictedEvidence: options?.canRequestRestrictedEvidence === true,
      requestPathOrNull: options?.requestPathOrNull ?? null,
    };
  }
  return { kind: "UNAVAILABLE_STATE", reason: result.kind };
}

export function buildEvidenceLocatorViewFromPortResult(
  evidenceItemId: string,
  result: M06EvidenceLocatorReadResultV1,
  options?: {
    readonly canRequestRestrictedEvidence?: boolean;
    readonly requestPathOrNull?: string | null;
  },
): UiSourceDocumentViewV1 {
  if (result.kind === "SUMMARY_ONLY") {
    return {
      kind: "SUMMARY_ONLY",
      evidenceItemId: result.evidenceItemId,
      evidenceType: result.evidenceType,
      contentFingerprint: result.contentFingerprint,
      locatorTypeOrRedacted: sanitizeMetadataDisplayText(result.locatorTypeOrRedacted),
      visibilityState: result.visibilityState,
      redacted: result.redacted,
    };
  }
  if (result.kind === "ORDINARY_TEXT" || result.kind === "RESTRICTED_TECHNICAL_TEXT") {
    return {
      kind: "EVIDENCE_TEXT",
      visibility: result.kind,
      evidenceItemId: result.evidenceItemId,
      evidenceType: result.evidenceType,
      contentFingerprint: result.contentFingerprint,
      locatorTypeOrRedacted: sanitizeMetadataDisplayText(result.locatorTypeOrRedacted),
      startByte: result.startByte,
      endByte: result.endByte,
      lineCount: result.lineCount,
      text: result.text,
      nextCursorOrNull: result.nextCursorOrNull,
    };
  }
  if (result.kind === "WITHHELD") {
    return { kind: "WITHHELD", targetId: evidenceItemId };
  }
  if (result.kind === "SOURCE_BYTES_UNAVAILABLE") {
    return { kind: "SOURCE_BYTES_UNAVAILABLE", targetId: evidenceItemId };
  }
  if (result.kind === "REDACTED_RESTRICTED_TECHNICAL") {
    return {
      kind: "REDACTED_RESTRICTED_TECHNICAL",
      targetId: evidenceItemId,
      canRequestRestrictedEvidence: options?.canRequestRestrictedEvidence === true,
      requestPathOrNull: options?.requestPathOrNull ?? null,
    };
  }
  return { kind: "UNAVAILABLE_STATE", reason: result.kind };
}

export function buildBlockerSummaryViewModels(
  blockers: readonly ReviewBlockerV1[],
  overrides: readonly BlockerOverrideV1[],
): readonly UiBlockerSummaryItemV1[] {
  const bySemanticKey = new Map<string, ReviewBlockerV1[]>();
  for (const record of blockers) {
    const key = `${record.reviewId}::${record.blockerCode}::${record.subjectKey}::${record.policyVersion}`;
    const bucket = bySemanticKey.get(key) ?? [];
    bucket.push(record);
    bySemanticKey.set(key, bucket);
  }

  const overridesByOccurrence = new Map<string, BlockerOverrideV1>();
  for (const override of overrides) {
    overridesByOccurrence.set(override.blockerOccurrenceId, override);
  }

  const summaries: UiBlockerSummaryItemV1[] = [];
  for (const chainRecords of bySemanticKey.values()) {
    const byPrior = new Map<string | null, ReviewBlockerV1>();
    for (const record of chainRecords) {
      byPrior.set(record.priorBlockerRecordIdOrNull, record);
    }
    let current = byPrior.get(null);
    let tail: ReviewBlockerV1 | undefined = current;
    const visited = new Set<string>();
    while (current !== undefined && !visited.has(current.blockerRecordId)) {
      visited.add(current.blockerRecordId);
      tail = current;
      current = byPrior.get(current.blockerRecordId);
    }
    if (tail === undefined) {
      continue;
    }

    const matchedOverride =
      tail.state === "OPEN" ? overridesByOccurrence.get(tail.occurrenceId) : undefined;
    const validOverride =
      matchedOverride?.openBlockerRecordId === tail.blockerRecordId &&
      matchedOverride.openBlockerRecordFingerprint === tail.recordFingerprint
        ? {
            overrideId: matchedOverride.overrideId,
            reasonCode: matchedOverride.reasonCode,
            visiblePublicationNote: sanitizeMetadataDisplayText(
              matchedOverride.visiblePublicationNote,
            ),
            authorizedByPrincipalId: matchedOverride.authorizedByPrincipalId,
            createdAt: matchedOverride.createdAt,
          }
        : null;

    summaries.push({
      blockerRecordId: tail.blockerRecordId,
      occurrenceId: tail.occurrenceId,
      blockerCode: tail.blockerCode,
      severity: isM06SoftBlockerCode(tail.blockerCode) ? "SOFT" : "HARD",
      subjectKey: sanitizeMetadataDisplayText(tail.subjectKey),
      state: tail.state,
      occurrenceOrdinal: tail.occurrenceOrdinal,
      recordFingerprint: tail.recordFingerprint,
      overrideOrNull: validOverride,
    });
  }

  return summaries;
}

export function buildDraftFieldViewModel(input: {
  readonly field: DraftFieldV1;
  readonly decisions: readonly FieldReviewDecisionV1[];
  readonly claims: readonly ClaimV1[];
  readonly links: readonly ClaimEvidenceLinkV1[];
  readonly canDecide: boolean;
}): UiDraftFieldItemViewModelV1 {
  const history = input.decisions
    .filter((decision) => decision.fieldKey === input.field.fieldKey)
    .slice()
    .sort((left, right) => left.ordinal - right.ordinal);

  const effectiveDecisionOrNull = history.at(-1) ?? null;
  const atomClaimIds = new Set<string>();
  const atomLinkIds = new Set<string>();
  for (const atom of input.field.atoms) {
    for (const claimId of atom.claimIds) atomClaimIds.add(claimId);
    for (const linkId of atom.evidenceLinkIds) atomLinkIds.add(linkId);
  }

  const matchedClaims: UiClaimMetadataV1[] = [];
  const conflictSet = new Set<string>();
  const warningSet = new Set<string>();

  for (const claim of input.claims) {
    if (!atomClaimIds.has(claim.id)) continue;
    for (const conflictId of claim.conflictIds) conflictSet.add(conflictId);
    for (const warningCode of claim.warningCodes) warningSet.add(warningCode);
    const supportState: UiClaimMetadataV1["supportState"] =
      claim.status === "SUPPORTED"
        ? "SUPPORTED"
        : claim.status === "SUPPORTED_WITH_QUALIFIER"
          ? "QUALIFIED"
          : claim.status === "AMBIGUOUS"
            ? "AMBIGUOUS"
            : "REVIEW_REQUIRED";
    matchedClaims.push({
      claimId: claim.id,
      fieldKey: claim.fieldKey,
      claimClass: claim.claimClass,
      status: claim.status,
      supportState,
      internalConfidenceOrNull: claim.confidenceOrNull,
      conflictIds: [...claim.conflictIds],
      warningCodes: [...claim.warningCodes],
    });
  }

  const evidenceLinks: UiEvidenceLinkViewV1[] = input.links
    .filter((link) => atomLinkIds.has(link.id) || atomClaimIds.has(link.claimId))
    .map((link) => ({
      linkId: link.id,
      claimId: link.claimId,
      evidenceItemId: link.evidenceItemId,
      relationship: link.relationship,
    }));

  return {
    field: input.field,
    fieldVersion: effectiveDecisionOrNull?.ordinal ?? 0,
    effectiveDecisionOrNull,
    decisionHistory: history,
    claims: matchedClaims,
    evidenceLinks,
    conflicts: [...conflictSet],
    warningCodes: [...warningSet],
    canDecide: input.canDecide,
  };
}

export function buildApprovedPreviewViewModelFromSummary(
  summary: ApprovedPreviewSummaryInputV1,
): ApprovedPreviewViewModelV1 {
  const provenanceByPair = new Map<
    string,
    {
      readonly decisionIdOrNull: string | null;
      readonly claimIds: readonly string[];
      readonly evidenceItemIds: readonly string[];
      readonly interpretationClass: string;
    }
  >();

  if (summary.publicProvenanceSummaryOrNull !== null) {
    for (const binding of summary.publicProvenanceSummaryOrNull.fieldBindings) {
      provenanceByPair.set(`${binding.fieldKey}::${binding.atomId}`, {
        decisionIdOrNull: binding.decisionIdOrNull,
        claimIds: [...binding.claimIds],
        evidenceItemIds: [...binding.evidenceItemIds],
        interpretationClass: binding.interpretationClass,
      });
    }
  }

  const sectionsByKey = new Map(
    summary.approvedContent.sections.map((section) => [section.key, section]),
  );

  const sections: UiApprovedSectionViewModelV1[] = M05_SECTION_KEYS.map((sectionKey) => {
    const section = sectionsByKey.get(sectionKey);
    if (section === undefined || section.state === "NOT_PROVIDED") {
      return {
        key: sectionKey,
        state: "NOT_PROVIDED",
        items: [],
      };
    }

    const items: UiApprovedItemViewModelV1[] = section.items.map((item) => {
      const binding = provenanceByPair.get(`${item.fieldKey}::${item.atomId}`);
      return {
        fieldKey: item.fieldKey,
        atomId: item.atomId,
        text: item.text,
        displayClass: item.displayClass,
        qualifierCodes: [...item.qualifierCodes],
        separatorAfterOrNull: item.separatorAfterOrNull,
        provenance:
          summary.publicProvenanceSummaryOrNull === null
            ? null
            : (binding ?? {
                decisionIdOrNull: null,
                claimIds: [],
                evidenceItemIds: [],
                interpretationClass: "PROVENANCE_METADATA",
              }),
      };
    });

    return {
      key: sectionKey,
      state: "PRESENT",
      items,
    };
  });

  return {
    kind: "INTERNAL_APPROVED_SNAPSHOT",
    statusBadge: M06_APPROVED_PREVIEW_BADGE_TEXT,
    noticeText: M06_APPROVED_PREVIEW_NOTICE_TEXT,
    publicationSnapshotId: summary.publicationSnapshotId,
    resourceIdentityId: summary.resourceIdentityId,
    resourceVersionIdentityId: summary.resourceVersionIdentityId,
    sourceSnapshotId: summary.sourceSnapshotId,
    sourceRevision: summary.sourceRevision,
    replacementKind: summary.replacementKind,
    predecessorPublicationSnapshotIdOrNull: summary.predecessorPublicationSnapshotIdOrNull ?? null,
    contentFingerprint: summary.contentFingerprint,
    provenanceFingerprint:
      summary.publicProvenanceSummaryOrNull === null
        ? null
        : (summary.provenanceFingerprintOrNull ?? null),
    approvedByPrincipalId:
      summary.publicProvenanceSummaryOrNull === null
        ? null
        : (summary.approvedByPrincipalIdOrNull ?? null),
    approvedAt: summary.approvedAt,
    sections,
    visiblePublicationNotes: summary.approvedContent.visiblePublicationNotes.map((note) => ({
      blockerCode: note.blockerCode,
      note: note.note,
    })),
  };
}

/**
 * Builds the immutable Internal Approved Preview view model strictly from a
 * verified PublicationSnapshotV1. Draft labels, hidden atoms, internal notes,
 * private provenance, and confidence scores are structurally excluded.
 */
export function buildApprovedPreviewViewModel(
  snapshot: PublicationSnapshotV1,
): ApprovedPreviewViewModelV1 {
  return buildApprovedPreviewViewModelFromSummary({
    publicationSnapshotId: snapshot.publicationSnapshotId,
    resourceIdentityId: snapshot.resourceIdentityId,
    resourceVersionIdentityId: snapshot.resourceVersionIdentityId,
    sourceSnapshotId: snapshot.sourceSnapshotId,
    sourceRevision: snapshot.sourceRevision,
    replacementKind: snapshot.replacementKind,
    predecessorPublicationSnapshotIdOrNull: snapshot.predecessorPublicationSnapshotIdOrNull,
    approvedContent: snapshot.approvedContent,
    contentFingerprint: snapshot.contentFingerprint,
    provenanceFingerprintOrNull: snapshot.provenanceFingerprint,
    approvedByPrincipalIdOrNull: snapshot.approvedByPrincipalId,
    approvedAt: snapshot.approvedAt,
    publicProvenanceSummaryOrNull: snapshot.publicProvenanceSummary,
  });
}
