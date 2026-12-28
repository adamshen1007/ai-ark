import type { ExpectedPredecessorStateV1 } from "../m03.js";
import type { EvidenceItemV1 } from "../m04.js";
import type { AcceptedBindingSnapshotV1 } from "../m05.js";
import type { AuditChainHeadV1, AuditEventV1, M06AuditScopeKind } from "./audit.js";
import type {
  AuthenticatedPrincipalV1,
  AuthTransitionV1,
  DelegationGrantV1,
  GlobalAuthGuardV1,
  InvitationGrantV1,
  M06AssuranceV1,
  M06AuthTransitionTargetKind,
  M06Capability,
  M06ReturnTarget,
  M06SessionRevokeReason,
  PreAuthTransactionV1,
  PrincipalRecordV1,
  RoleAssignmentV1,
  SessionRecordV1,
} from "./auth.js";
import type {
  M05HistoricalDraftClosureV1,
  M06AuthenticationErrorCode,
  M06IdempotencyRecordV1,
  M06IdempotencyTupleV1,
} from "./commands.js";
import type {
  BlockerOverrideV1,
  EditorialReviewWithGuardsV1,
  FieldReviewDecisionV1,
  M06HardBlockerCode,
  M06ResourceCommandGuardV1,
  M06ReviewState,
  ReviewBlockerV1,
  ReviewerNoteV1,
} from "./editorial.js";
import type {
  CurrentPublicationPointerV1,
  OutboxDeliveryStateV1,
  PrivatePublicationProvenanceV1,
  PublicationOutboxEventV1,
  PublicationSnapshotV1,
  PublicationStatusTransitionV1,
} from "./publication.js";

// ---------------------------------------------------------------------------
// Transaction Unit-of-Work handle (§9.1, §13)
// ---------------------------------------------------------------------------

export interface M06SerializableTxContextV1 {
  readonly txId: string;
  readonly attempt: number;
  readonly dbNowIso: string;
}

export interface M06TransactionPortV1 {
  withSerializableTransaction<T>(
    work: (tx: M06SerializableTxContextV1) => Promise<T>,
    options?: { readonly maxAttempts?: number },
  ): Promise<T>;
}

// ---------------------------------------------------------------------------
// Upstream M05 Historical Draft Closure Read Port (§5.1)
// ---------------------------------------------------------------------------

export type HistoricalDraftClosureReadResultV1 =
  | { readonly kind: "FOUND"; readonly closure: M05HistoricalDraftClosureV1 }
  | {
      readonly kind:
        | "NOT_FOUND"
        | "EXPECTED_REVISION_MISMATCH"
        | "AUTHORITY_INVALID"
        | "INTEGRITY_FAILED"
        | "UNAVAILABLE";
    };

export interface HistoricalDraftClosureReadPortV1 {
  readVerifiedClosure(
    revisionId: string,
    expectedRecordFingerprint: string,
    expectedInputFingerprint: string,
  ): Promise<HistoricalDraftClosureReadResultV1>;
}

// ---------------------------------------------------------------------------
// Upstream M02/M04 Identity Approval Closure Port (§5.2, §12)
// ---------------------------------------------------------------------------

export interface M06ExpectedIdentityLineageV1 {
  readonly resourceIdentityId: string;
  readonly resourceVersionIdentityId: string;
  readonly sourceSnapshotId: string;
  readonly sourceRevision: string;
  readonly extractionId: string;
  readonly bindingId: string;
  readonly expectedM03OutputFingerprint: string;
  readonly expectedPredecessorState: ExpectedPredecessorStateV1;
  readonly acceptedBindingSnapshot: AcceptedBindingSnapshotV1;
}

export type IdentityReconciliationResultV1 =
  | {
      readonly kind: "RECONCILED";
      readonly predecessorEpoch: number;
      readonly verifiedResourceIdentityVersion: string;
      readonly verifiedResourceVersionIdentityVersion: string;
    }
  | {
      readonly kind: "BLOCKED";
      readonly blockerCodes: readonly M06HardBlockerCode[];
    }
  | { readonly kind: "UNAVAILABLE" | "AUTHORITY_INVALID" };

export interface IdentityApprovalClosurePortV1 {
  reconcileWithSharedFence(
    tx: M06SerializableTxContextV1,
    expected: M06ExpectedIdentityLineageV1,
  ): Promise<IdentityReconciliationResultV1>;
  preflightReadOnly(
    expected: M06ExpectedIdentityLineageV1,
  ): Promise<IdentityReconciliationResultV1>;
}

// ---------------------------------------------------------------------------
// Upstream M01/Object-Storage Source Evidence Read Port (§5.3)
// ---------------------------------------------------------------------------

export interface M06SourceReadContextV1 {
  readonly principal: AuthenticatedPrincipalV1;
  readonly resourceIdentityId: string;
  readonly reviewId: string;
  readonly reviewState: M06ReviewState;
  readonly sourceSnapshotId: string;
  readonly sourceRevision: string;
  readonly capabilities: ReadonlySet<M06Capability>;
  readonly requestId: string;
}

export interface M06RetainedSourceEntrySummaryV1 {
  readonly sourceEntryId: string;
  readonly sourceDocumentIdOrNull: string | null;
  readonly normalizedPathOrRedacted: string;
  readonly disposition:
    | "RETAINED_TEXT"
    | "BINARY_METADATA_ONLY"
    | "EXCLUDED_METADATA_ONLY"
    | "OVERSIZED_METADATA_ONLY"
    | "UNSAFE_METADATA_ONLY"
    | "WITHHELD_METADATA_ONLY";
  readonly byteLength: number;
  readonly contentFingerprintOrNull: string | null;
  readonly readable: boolean;
  readonly redacted: boolean;
  readonly warnings: readonly string[];
}

export type M06SourceEntriesResultV1 =
  | {
      readonly kind: "OK";
      readonly sourceSnapshotId: string;
      readonly sourceRevision: string;
      readonly entries: readonly M06RetainedSourceEntrySummaryV1[];
    }
  | { readonly kind: "NOT_FOUND" | "UNAUTHORIZED" | "UNAVAILABLE" };

export type M06SourceDocumentWindowResultV1 =
  | {
      readonly kind: "OK";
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
      readonly kind:
        | "WITHHELD"
        | "REDACTED_RESTRICTED_TECHNICAL"
        | "SOURCE_BYTES_UNAVAILABLE"
        | "NOT_FOUND"
        | "CURSOR_INVALID"
        | "UNAUTHORIZED"
        | "AUDIT_UNAVAILABLE"
        | "UNAVAILABLE";
    };

export type M06EvidenceLocatorReadResultV1 =
  | {
      readonly kind: "SUMMARY_ONLY";
      readonly evidenceItemId: string;
      readonly evidenceType: EvidenceItemV1["evidenceType"];
      readonly contentFingerprint: string;
      readonly locatorTypeOrRedacted: string;
      readonly visibilityState: "ORDINARY" | "RESTRICTED_TECHNICAL" | "WITHHELD" | "UNAVAILABLE";
      readonly redacted: boolean;
    }
  | {
      readonly kind: "ORDINARY_TEXT" | "RESTRICTED_TECHNICAL_TEXT";
      readonly evidenceItemId: string;
      readonly evidenceType: EvidenceItemV1["evidenceType"];
      readonly contentFingerprint: string;
      readonly locatorTypeOrRedacted: string;
      readonly startByte: number;
      readonly endByte: number;
      readonly lineCount: number;
      readonly text: string;
      readonly nextCursorOrNull: string | null;
    }
  | {
      readonly kind:
        | "WITHHELD"
        | "REDACTED_RESTRICTED_TECHNICAL"
        | "SOURCE_BYTES_UNAVAILABLE"
        | "NOT_FOUND"
        | "CURSOR_INVALID"
        | "UNAUTHORIZED"
        | "AUDIT_UNAVAILABLE"
        | "UNAVAILABLE";
    };

export interface M06EvidenceAvailabilityResultV1 {
  readonly unavailableEvidenceItemIds: readonly string[];
  readonly unavailableDocumentIds: readonly string[];
}

export interface SourceEvidenceReadPortV1 {
  listRetainedEntries(ctx: M06SourceReadContextV1): Promise<M06SourceEntriesResultV1>;
  readRetainedDocument(
    ctx: M06SourceReadContextV1,
    documentId: string,
    cursorOrNull: string | null,
  ): Promise<M06SourceDocumentWindowResultV1>;
  readEvidenceLocator(
    ctx: M06SourceReadContextV1,
    evidenceItemId: string,
    cursorOrNull: string | null,
  ): Promise<M06EvidenceLocatorReadResultV1>;
  checkEvidenceBytesAvailability(
    sourceSnapshotId: string,
    sourceRevision: string,
    evidenceItems: readonly EvidenceItemV1[],
  ): Promise<M06EvidenceAvailabilityResultV1>;
}

// ---------------------------------------------------------------------------
// Authenticator Port (§4.1)
// ---------------------------------------------------------------------------

export interface M06OidcStartInputV1 {
  readonly returnTarget: M06ReturnTarget;
  readonly issuer?: string;
}

export interface M06OidcStartResultV1 {
  readonly authorizationUrl: string;
  readonly transaction: PreAuthTransactionV1;
  readonly signedPreAuthCookieValue: string;
}

export interface M06OidcCallbackVerificationInputV1 {
  readonly code: string;
  readonly state: string;
  readonly issOrNull: string | null;
  readonly transaction: PreAuthTransactionV1;
  readonly unsealedPkceVerifier: string;
  readonly expectedRedirectUri: string;
  readonly now: Date;
}

export interface M06VerifiedIdentityAssertionV1 {
  readonly issuer: string;
  readonly subject: string;
  readonly authTime: string;
  readonly upstreamExpiresAt: string;
  readonly assurance: M06AssuranceV1;
}

export type M06AuthVerificationResultV1 =
  | { readonly kind: "VERIFIED"; readonly identity: M06VerifiedIdentityAssertionV1 }
  | { readonly kind: "DENIED"; readonly code: M06AuthenticationErrorCode };

export interface AuthenticatorV1 {
  readonly adapterKind: "OIDC" | "TEST";
  startAuth(input: M06OidcStartInputV1): Promise<M06OidcStartResultV1>;
  exchangeAndVerifyCallback(
    input: M06OidcCallbackVerificationInputV1,
  ): Promise<M06AuthVerificationResultV1>;
  verifyTestAssertion?(assertion: string, now: Date): Promise<M06AuthVerificationResultV1>;
}

// ---------------------------------------------------------------------------
// Audit Store Port (§10)
// ---------------------------------------------------------------------------

export interface M06AuditScopeKeyV1 {
  readonly scopeKind: M06AuditScopeKind;
  readonly scopeId: string;
}

export interface M06AuditStorePortV1 {
  initializeHead(
    tx: M06SerializableTxContextV1,
    scopeKind: M06AuditScopeKind,
    scopeId: string,
  ): Promise<{ readonly head: AuditChainHeadV1; readonly created: boolean }>;
  lockHeadsInOrder(
    tx: M06SerializableTxContextV1,
    scopes: readonly M06AuditScopeKeyV1[],
  ): Promise<readonly AuditChainHeadV1[]>;
  appendEvents(
    tx: M06SerializableTxContextV1,
    events: readonly AuditEventV1[],
    updatedHeads: readonly AuditChainHeadV1[],
  ): Promise<void>;
  readHead(
    txOrNull: M06SerializableTxContextV1 | null,
    scopeKind: M06AuditScopeKind,
    scopeId: string,
  ): Promise<AuditChainHeadV1 | undefined>;
  readChain(scopeKind: M06AuditScopeKind, scopeId: string): Promise<readonly AuditEventV1[]>;
}

// ---------------------------------------------------------------------------
// Auth Store Port (§4, §12)
// ---------------------------------------------------------------------------

export interface M06AuthStorePortV1 {
  lockGlobalAuthGuard(tx: M06SerializableTxContextV1): Promise<GlobalAuthGuardV1>;
  updateGlobalAuthGuard(
    tx: M06SerializableTxContextV1,
    expectedAuthSetVersion: number,
    next: GlobalAuthGuardV1,
  ): Promise<GlobalAuthGuardV1>;
  lockPrincipalsAndSessionsInOrder(
    tx: M06SerializableTxContextV1,
    principalIds: readonly string[],
    sessionIds: readonly string[],
  ): Promise<{
    readonly principals: readonly PrincipalRecordV1[];
    readonly sessions: readonly SessionRecordV1[];
  }>;
  findPrincipalByIssuerSubject(
    txOrNull: M06SerializableTxContextV1 | null,
    issuer: string,
    subject: string,
  ): Promise<PrincipalRecordV1 | undefined>;
  findPrincipalById(
    txOrNull: M06SerializableTxContextV1 | null,
    principalId: string,
  ): Promise<PrincipalRecordV1 | undefined>;
  insertPrincipal(tx: M06SerializableTxContextV1, principal: PrincipalRecordV1): Promise<void>;
  updatePrincipal(
    tx: M06SerializableTxContextV1,
    expectedRoleAssignmentsVersion: number,
    next: PrincipalRecordV1,
  ): Promise<void>;
  countAllAuthRecordsForBootstrap(tx: M06SerializableTxContextV1): Promise<{
    readonly principals: number;
    readonly invitations: number;
    readonly roleAssignments: number;
  }>;
  insertInvitation(tx: M06SerializableTxContextV1, invitation: InvitationGrantV1): Promise<void>;
  findInvitationById(
    txOrNull: M06SerializableTxContextV1 | null,
    invitationId: string,
  ): Promise<InvitationGrantV1 | undefined>;
  listInvitationsForIssuerSubject(
    tx: M06SerializableTxContextV1,
    issuer: string,
    subject: string,
  ): Promise<readonly InvitationGrantV1[]>;
  insertRoleAssignment(tx: M06SerializableTxContextV1, assignment: RoleAssignmentV1): Promise<void>;
  listRoleAssignmentsForPrincipal(
    txOrNull: M06SerializableTxContextV1 | null,
    principalId: string,
  ): Promise<readonly RoleAssignmentV1[]>;
  listAllGlobalAdminAssignments(
    tx: M06SerializableTxContextV1,
  ): Promise<readonly RoleAssignmentV1[]>;
  insertDelegation(tx: M06SerializableTxContextV1, delegation: DelegationGrantV1): Promise<void>;
  findDelegationById(
    txOrNull: M06SerializableTxContextV1 | null,
    delegationId: string,
  ): Promise<DelegationGrantV1 | undefined>;
  listDelegationsForPrincipalReview(
    txOrNull: M06SerializableTxContextV1 | null,
    principalId: string,
    reviewId: string,
  ): Promise<readonly DelegationGrantV1[]>;
  insertAuthTransition(tx: M06SerializableTxContextV1, transition: AuthTransitionV1): Promise<void>;
  listAuthTransitionsForTargets(
    txOrNull: M06SerializableTxContextV1 | null,
    targetKind: M06AuthTransitionTargetKind,
    targetIds: readonly string[],
  ): Promise<readonly AuthTransitionV1[]>;
  insertSession(tx: M06SerializableTxContextV1, session: SessionRecordV1): Promise<void>;
  findSessionByTokenSha256(
    txOrNull: M06SerializableTxContextV1 | null,
    sessionTokenSha256: string,
  ): Promise<SessionRecordV1 | undefined>;
  findSessionById(
    txOrNull: M06SerializableTxContextV1 | null,
    sessionId: string,
  ): Promise<SessionRecordV1 | undefined>;
  updateSession(
    tx: M06SerializableTxContextV1,
    expectedSessionVersion: number,
    next: SessionRecordV1,
  ): Promise<void>;
  revokeAllSessionsForPrincipal(
    tx: M06SerializableTxContextV1,
    principalId: string,
    revokedAt: string,
    reason: M06SessionRevokeReason,
  ): Promise<number>;
  savePreAuthTransaction(record: PreAuthTransactionV1): Promise<void>;
  consumePreAuthTransaction(
    transactionId: string,
    consumedAt: string,
  ): Promise<PreAuthTransactionV1 | undefined>;
  deletePreAuthTransaction(transactionId: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Editorial Store Port (§6, §7, §12)
// ---------------------------------------------------------------------------

export interface M06EditorialStorePortV1 {
  ensureResourceCommandGuardAndPointer(
    tx: M06SerializableTxContextV1,
    resourceIdentityId: string,
  ): Promise<{
    readonly guard: M06ResourceCommandGuardV1;
    readonly pointer: CurrentPublicationPointerV1;
    readonly created: boolean;
  }>;
  lockResourceGuardAndPointer(
    tx: M06SerializableTxContextV1,
    resourceIdentityId: string,
  ): Promise<
    | {
        readonly guard: M06ResourceCommandGuardV1;
        readonly pointer: CurrentPublicationPointerV1;
      }
    | undefined
  >;
  incrementResourceCommandGuard(
    tx: M06SerializableTxContextV1,
    resourceIdentityId: string,
    expectedGuardVersion: number,
  ): Promise<M06ResourceCommandGuardV1>;
  saveReviewSourceClosure(
    tx: M06SerializableTxContextV1,
    reviewSourceFingerprint: string,
    closure: M05HistoricalDraftClosureV1,
  ): Promise<void>;
  readReviewSourceClosure(
    txOrNull: M06SerializableTxContextV1 | null,
    reviewSourceFingerprint: string,
  ): Promise<M05HistoricalDraftClosureV1 | undefined>;
  insertEditorialReview(
    tx: M06SerializableTxContextV1,
    reviewState: EditorialReviewWithGuardsV1,
  ): Promise<void>;
  lockEditorialReviewsInOrder(
    tx: M06SerializableTxContextV1,
    reviewIds: readonly string[],
  ): Promise<readonly EditorialReviewWithGuardsV1[]>;
  findEditorialReviewById(
    txOrNull: M06SerializableTxContextV1 | null,
    reviewId: string,
  ): Promise<EditorialReviewWithGuardsV1 | undefined>;
  findNonTerminalReviewByDraftRevisionId(
    txOrNull: M06SerializableTxContextV1 | null,
    draftRevisionId: string,
  ): Promise<EditorialReviewWithGuardsV1 | undefined>;
  listNonTerminalReviewsByResourceVersion(
    tx: M06SerializableTxContextV1,
    resourceVersionIdentityId: string,
  ): Promise<readonly EditorialReviewWithGuardsV1[]>;
  updateEditorialReview(
    tx: M06SerializableTxContextV1,
    expectedRecordVersion: number,
    next: EditorialReviewWithGuardsV1,
  ): Promise<void>;
  insertFieldDecision(
    tx: M06SerializableTxContextV1,
    decision: FieldReviewDecisionV1,
  ): Promise<void>;
  listFieldDecisions(
    txOrNull: M06SerializableTxContextV1 | null,
    reviewId: string,
  ): Promise<readonly FieldReviewDecisionV1[]>;
  insertReviewerNote(tx: M06SerializableTxContextV1, note: ReviewerNoteV1): Promise<void>;
  listReviewerNotes(
    txOrNull: M06SerializableTxContextV1 | null,
    reviewId: string,
  ): Promise<readonly ReviewerNoteV1[]>;
  insertReviewBlocker(tx: M06SerializableTxContextV1, blocker: ReviewBlockerV1): Promise<void>;
  listReviewBlockers(
    txOrNull: M06SerializableTxContextV1 | null,
    reviewId: string,
  ): Promise<readonly ReviewBlockerV1[]>;
  insertBlockerOverride(tx: M06SerializableTxContextV1, override: BlockerOverrideV1): Promise<void>;
  listBlockerOverrides(
    txOrNull: M06SerializableTxContextV1 | null,
    reviewId: string,
  ): Promise<readonly BlockerOverrideV1[]>;
  insertCommandIdempotencyRecord(
    tx: M06SerializableTxContextV1,
    record: M06IdempotencyRecordV1,
  ): Promise<"INSERTED" | "CONFLICT">;
  findCommandIdempotencyRecord(
    txOrNull: M06SerializableTxContextV1 | null,
    key: M06IdempotencyTupleV1,
  ): Promise<M06IdempotencyRecordV1 | undefined>;
}

// ---------------------------------------------------------------------------
// Publication Store Port (§9, §12) & Projection-Only Outbox Port
// ---------------------------------------------------------------------------

export interface M06PublicationStorePortV1 {
  insertPublicationSnapshot(
    tx: M06SerializableTxContextV1,
    snapshot: PublicationSnapshotV1,
  ): Promise<void>;
  insertPrivatePublicationProvenance(
    tx: M06SerializableTxContextV1,
    provenance: PrivatePublicationProvenanceV1,
  ): Promise<void>;
  insertPublicationStatusTransition(
    tx: M06SerializableTxContextV1,
    transition: PublicationStatusTransitionV1,
  ): Promise<void>;
  updateCurrentPublicationPointer(
    tx: M06SerializableTxContextV1,
    expectedPointerVersion: number,
    next: CurrentPublicationPointerV1,
  ): Promise<void>;
  insertOutboxEvent(tx: M06SerializableTxContextV1, event: PublicationOutboxEventV1): Promise<void>;
  findPublicationSnapshotById(
    txOrNull: M06SerializableTxContextV1 | null,
    publicationSnapshotId: string,
  ): Promise<PublicationSnapshotV1 | undefined>;
  findPrivatePublicationProvenance(
    txOrNull: M06SerializableTxContextV1 | null,
    publicationSnapshotId: string,
  ): Promise<PrivatePublicationProvenanceV1 | undefined>;
  listPublicationStatusTransitions(
    txOrNull: M06SerializableTxContextV1 | null,
    publicationSnapshotId: string,
  ): Promise<readonly PublicationStatusTransitionV1[]>;
  findCurrentPublicationPointer(
    txOrNull: M06SerializableTxContextV1 | null,
    resourceIdentityId: string,
  ): Promise<CurrentPublicationPointerV1 | undefined>;
  listOutboxEventsForResource(
    txOrNull: M06SerializableTxContextV1 | null,
    resourceIdentityId: string,
  ): Promise<readonly PublicationOutboxEventV1[]>;
}

export interface M06OutboxProjectionStorePortV1 {
  readOutboxEvent(eventId: string): Promise<PublicationOutboxEventV1 | undefined>;
  listPendingOutboxEvents(limit: number): Promise<readonly PublicationOutboxEventV1[]>;
  leaseOutboxDelivery(
    eventId: string,
    leaseOwner: string,
    leaseExpiresAt: string,
    nowIso: string,
  ): Promise<OutboxDeliveryStateV1 | undefined>;
  markOutboxDelivered(
    eventId: string,
    expectedDeliveryVersion: number,
    deliveredAt: string,
  ): Promise<OutboxDeliveryStateV1>;
  markOutboxAttemptFailed(
    eventId: string,
    expectedDeliveryVersion: number,
    errorCode: string,
    nextStatus: "PENDING" | "DEAD_LETTERED",
  ): Promise<OutboxDeliveryStateV1>;
  readOutboxDeliveryState(eventId: string): Promise<OutboxDeliveryStateV1 | undefined>;
}
