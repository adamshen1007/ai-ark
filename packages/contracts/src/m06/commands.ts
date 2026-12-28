import { z } from "zod";

import { canonicalJsonM03 } from "../m03-normalization.js";
import {
  AcceptedBindingSnapshotV1Schema,
  DraftRevisionV1Schema,
  fingerprintM05,
  GenerateDraftRequestV1Schema,
  M05InputManifestV1Schema,
  M05PolicyArtifactsV1Schema,
} from "../m05.js";
import { M06DelegationKindSchema, M06RoleSchema, M06RoleScopeKindSchema } from "./auth.js";
import {
  EditProgramV1Schema,
  M06BlockerCodeSchema,
  M06FieldDecisionSchema,
  M06ReasonCodeSchema,
  M06SoftBlockerCodeSchema,
} from "./editorial.js";
import {
  fingerprintM06,
  M06BlockerOccurrenceIdSchema,
  M06BlockerRecordIdSchema,
  M06DelegationIdSchema,
  M06DraftRevisionIdSchema,
  M06EncodedIdempotencyKeySchema,
  M06GitSha40Schema,
  M06IdempotencyKeySchema,
  M06InternalNoteSchema,
  M06InvitationIdSchema,
  M06IssuerSchema,
  M06NonNegativeIntSchema,
  M06OverrideNoteSchema,
  M06PositiveIntSchema,
  M06PredecessorIdSchema,
  M06PrincipalIdSchema,
  M06PublicationSnapshotIdSchema,
  M06PublicationStatusTransitionIdSchema,
  M06RequestIdSchema,
  M06ReviewIdSchema,
  M06RoleAssignmentIdSchema,
  M06Sha256Schema,
  M06SubjectSchema,
  M06TimestampSchema,
  M06VisiblePublicationNoteTextSchema,
  omitKeys,
  sha256HexM06,
} from "./primitives.js";
import { M06MaterialFieldKeySchema } from "./registry.js";

const strictObject = z.strictObject;

export const M06_MALFORMED_ERROR_CODES = [
  "REQUEST_TOO_LARGE",
  "JSON_INVALID",
  "SCHEMA_INVALID",
  "CSRF_INVALID",
] as const;
export const M06MalformedErrorCodeSchema = z.enum(M06_MALFORMED_ERROR_CODES);
export type M06MalformedErrorCode = z.infer<typeof M06MalformedErrorCodeSchema>;

export const M06_AUTHENTICATION_ERROR_CODES = [
  "AUTH_REQUIRED",
  "AUTH_INVALID",
  "AUTH_EXPIRED",
  "SESSION_REVOKED",
  "AUTH_PROVIDER_UNCONFIGURED",
  "INVITATION_REQUIRED",
  "INVITATION_REVOKED",
  "MFA_ASSURANCE_REQUIRED",
  "BOOTSTRAP_CONFIGURATION_INVALID",
  "BOOTSTRAP_ALREADY_COMPLETED",
] as const;
export const M06AuthenticationErrorCodeSchema = z.enum(M06_AUTHENTICATION_ERROR_CODES);
export type M06AuthenticationErrorCode = z.infer<typeof M06AuthenticationErrorCodeSchema>;

export const M06_AUTHORIZATION_ERROR_CODES = [
  "ROLE_NOT_AUTHORIZED",
  "OBJECT_NOT_AUTHORIZED",
  "STATE_NOT_AUTHORIZED",
  "DELEGATION_REQUIRED",
  "DELEGATION_EXPIRED",
  "SEPARATION_OF_DUTIES_REQUIRED",
] as const;
export const M06AuthorizationErrorCodeSchema = z.enum(M06_AUTHORIZATION_ERROR_CODES);
export type M06AuthorizationErrorCode = z.infer<typeof M06AuthorizationErrorCodeSchema>;

export const M06_CONFLICT_ERROR_CODES = [
  "REVIEW_CONFLICT",
  "FIELD_CONFLICT",
  "POINTER_CONFLICT",
  "AUTHORIZATION_CONFLICT",
  "IDEMPOTENCY_KEY_REUSED",
] as const;
export const M06ConflictErrorCodeSchema = z.enum(M06_CONFLICT_ERROR_CODES);
export type M06ConflictErrorCode = z.infer<typeof M06ConflictErrorCodeSchema>;

export const M06_DOMAIN_REJECTION_ERROR_CODES = [
  "DRAFT_NOT_FOUND",
  "DRAFT_INTEGRITY_FAILED",
  "IDENTITY_RECONCILIATION_FAILED",
  "SOURCE_BYTES_UNAVAILABLE",
  "FIELD_UNKNOWN",
  "DECISION_INVALID",
  "EDIT_REQUIRES_NEW_CLAIM",
  "BLOCKER_NOT_OVERRIDABLE",
  "BLOCKERS_OPEN",
  "REVIEW_NOT_READY",
  "PUBLICATION_NOT_CURRENT",
  "LAST_ADMIN_REMOVAL_FORBIDDEN",
] as const;
export const M06DomainRejectionErrorCodeSchema = z.enum(M06_DOMAIN_REJECTION_ERROR_CODES);
export type M06DomainRejectionErrorCode = z.infer<typeof M06DomainRejectionErrorCodeSchema>;

export const M06_FAILURE_ERROR_CODES = [
  "PERSISTENCE_UNAVAILABLE",
  "PERSISTENCE_INTEGRITY_FAILED",
  "AUDIT_UNAVAILABLE",
  "CAPACITY_EXCEEDED",
  "SERIALIZATION_RETRY_EXHAUSTED",
  "CONTENT_HASH_COLLISION",
] as const;
export const M06FailureErrorCodeSchema = z.enum(M06_FAILURE_ERROR_CODES);
export type M06FailureErrorCode = z.infer<typeof M06FailureErrorCodeSchema>;

export const M06_ERROR_CODES = [
  ...M06_MALFORMED_ERROR_CODES,
  ...M06_AUTHENTICATION_ERROR_CODES,
  ...M06_AUTHORIZATION_ERROR_CODES,
  ...M06_CONFLICT_ERROR_CODES,
  ...M06_DOMAIN_REJECTION_ERROR_CODES,
  ...M06_FAILURE_ERROR_CODES,
] as const;
export const M06ErrorCodeSchema = z.enum(M06_ERROR_CODES);
export type M06ErrorCode = z.infer<typeof M06ErrorCodeSchema>;

export const M06_COMMAND_KINDS = [
  "OpenReview",
  "RecordFieldDecision",
  "AddReviewerNote",
  "EvaluateReview",
  "OverrideSoftBlocker",
  "RejectReview",
  "ApproveInternalPublication",
  "HideInternalPublication",
  "RevokeInternalPublication",
  "InvitePrincipal",
  "RevokeInvitation",
  "AssignRole",
  "RevokeRole",
  "GrantDelegation",
  "RevokeDelegation",
] as const;
export const M06CommandKindSchema = z.enum(M06_COMMAND_KINDS);
export type M06CommandKind = z.infer<typeof M06CommandKindSchema>;

export const M06_OBJECT_SCOPE_KINDS = [
  "GLOBAL_AUTH",
  "PRINCIPAL",
  "RESOURCE",
  "EDITORIAL_REVIEW",
  "PUBLICATION_SNAPSHOT",
  "DRAFT_REVISION",
] as const;
export const M06ObjectScopeKindSchema = z.enum(M06_OBJECT_SCOPE_KINDS);
export type M06ObjectScopeKind = z.infer<typeof M06ObjectScopeKindSchema>;

export const OpenReviewCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("OpenReview"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  draftRevisionId: M06DraftRevisionIdSchema,
  expectedDraftRecordFingerprint: M06Sha256Schema,
  expectedInputFingerprint: M06Sha256Schema,
  expectedResourceIdentityId: M06PredecessorIdSchema,
  expectedResourceVersionIdentityId: M06PredecessorIdSchema,
  expectedSourceSnapshotId: M06PredecessorIdSchema,
  expectedSourceRevision: M06GitSha40Schema,
  expectedResourceGuardVersionOrNull: M06PositiveIntSchema.nullable(),
});
export type OpenReviewCommandV1 = z.infer<typeof OpenReviewCommandV1Schema>;

export const RecordFieldDecisionCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("RecordFieldDecision"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  reviewId: M06ReviewIdSchema,
  fieldKey: M06MaterialFieldKeySchema,
  decision: M06FieldDecisionSchema,
  replacementOrNull: EditProgramV1Schema.nullable(),
  reasonCode: M06ReasonCodeSchema,
  noteOrNull: M06InternalNoteSchema.nullable(),
  expectedReviewVersion: M06PositiveIntSchema,
  expectedDecisionSetVersion: M06PositiveIntSchema,
  expectedFieldVersion: M06NonNegativeIntSchema,
}).superRefine((value, context) => {
  if ((value.decision === "EDIT") !== (value.replacementOrNull !== null)) {
    context.addIssue({
      code: "custom",
      message: "replacementOrNull must be present iff decision is EDIT",
    });
  }
  if (value.replacementOrNull !== null && value.replacementOrNull.fieldKey !== value.fieldKey) {
    context.addIssue({
      code: "custom",
      message: "EditProgramV1 fieldKey must match command fieldKey",
    });
  }
});
export type RecordFieldDecisionCommandV1 = z.infer<typeof RecordFieldDecisionCommandV1Schema>;

export const AddReviewerNoteCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("AddReviewerNote"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  reviewId: M06ReviewIdSchema,
  scopeFieldKeyOrNull: M06MaterialFieldKeySchema.nullable(),
  scopeBlockerIdOrNull: M06BlockerRecordIdSchema.nullable(),
  body: M06InternalNoteSchema,
  expectedReviewVersion: M06PositiveIntSchema,
  expectedNoteSetVersion: M06PositiveIntSchema,
}).superRefine((value, context) => {
  if (value.scopeFieldKeyOrNull !== null && value.scopeBlockerIdOrNull !== null) {
    context.addIssue({
      code: "custom",
      message: "note may scope to at most one of field or blocker",
    });
  }
});
export type AddReviewerNoteCommandV1 = z.infer<typeof AddReviewerNoteCommandV1Schema>;

export const EvaluateReviewCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("EvaluateReview"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  reviewId: M06ReviewIdSchema,
  expectedReviewVersion: M06PositiveIntSchema,
  expectedDecisionSetVersion: M06PositiveIntSchema,
  expectedBlockerSetVersion: M06PositiveIntSchema,
  expectedOverrideSetVersion: M06PositiveIntSchema,
});
export type EvaluateReviewCommandV1 = z.infer<typeof EvaluateReviewCommandV1Schema>;

export const OverrideSoftBlockerCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("OverrideSoftBlocker"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  reviewId: M06ReviewIdSchema,
  blockerRecordId: M06BlockerRecordIdSchema,
  blockerOccurrenceId: M06BlockerOccurrenceIdSchema,
  expectedOpenBlockerRecordFingerprint: M06Sha256Schema,
  blockerCode: M06SoftBlockerCodeSchema,
  reasonCode: M06ReasonCodeSchema,
  note: M06OverrideNoteSchema,
  visiblePublicationNote: M06VisiblePublicationNoteTextSchema,
  delegationIdOrNull: M06DelegationIdSchema.nullable(),
  expectedReviewVersion: M06PositiveIntSchema,
  expectedBlockerSetVersion: M06PositiveIntSchema,
  expectedOverrideSetVersion: M06PositiveIntSchema,
});
export type OverrideSoftBlockerCommandV1 = z.infer<typeof OverrideSoftBlockerCommandV1Schema>;

export const RejectReviewCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("RejectReview"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  reviewId: M06ReviewIdSchema,
  reasonCode: M06ReasonCodeSchema,
  noteOrNull: M06InternalNoteSchema.nullable(),
  expectedReviewVersion: M06PositiveIntSchema,
});
export type RejectReviewCommandV1 = z.infer<typeof RejectReviewCommandV1Schema>;

export const ApproveInternalPublicationCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("ApproveInternalPublication"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  reviewId: M06ReviewIdSchema,
  expectedReviewVersion: M06PositiveIntSchema,
  expectedDecisionSetVersion: M06PositiveIntSchema,
  expectedBlockerSetVersion: M06PositiveIntSchema,
  expectedOverrideSetVersion: M06PositiveIntSchema,
  expectedPointerVersion: M06PositiveIntSchema,
  delegationIdOrNull: M06DelegationIdSchema.nullable(),
});
export type ApproveInternalPublicationCommandV1 = z.infer<
  typeof ApproveInternalPublicationCommandV1Schema
>;

export const HideInternalPublicationCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("HideInternalPublication"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  publicationSnapshotId: M06PublicationSnapshotIdSchema,
  reasonCode: z.literal("EDITORIAL_HIDE"),
  expectedPointerVersion: M06PositiveIntSchema,
  expectedLatestTransitionId: M06PublicationStatusTransitionIdSchema,
});
export type HideInternalPublicationCommandV1 = z.infer<
  typeof HideInternalPublicationCommandV1Schema
>;

export const RevokeInternalPublicationCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("RevokeInternalPublication"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  publicationSnapshotId: M06PublicationSnapshotIdSchema,
  reasonCode: z.enum(["EVIDENCE_REVOKED", "SAFETY_REVOKED", "IDENTITY_REVOKED"]),
  expectedPointerVersion: M06PositiveIntSchema,
  expectedLatestTransitionId: M06PublicationStatusTransitionIdSchema,
});
export type RevokeInternalPublicationCommandV1 = z.infer<
  typeof RevokeInternalPublicationCommandV1Schema
>;

export const InvitePrincipalCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("InvitePrincipal"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  targetIssuer: M06IssuerSchema,
  targetSubject: M06SubjectSchema,
  expiresAt: M06TimestampSchema,
  reason: M06OverrideNoteSchema,
  expectedAuthSetVersion: M06PositiveIntSchema,
});
export type InvitePrincipalCommandV1 = z.infer<typeof InvitePrincipalCommandV1Schema>;

export const RevokeInvitationCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("RevokeInvitation"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  invitationId: M06InvitationIdSchema,
  reason: M06OverrideNoteSchema,
  expectedAuthSetVersion: M06PositiveIntSchema,
});
export type RevokeInvitationCommandV1 = z.infer<typeof RevokeInvitationCommandV1Schema>;

export const AssignRoleCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("AssignRole"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  targetPrincipalId: M06PrincipalIdSchema,
  role: M06RoleSchema,
  scopeKind: M06RoleScopeKindSchema,
  resourceIdentityIdOrNull: M06PredecessorIdSchema.nullable(),
  reason: M06OverrideNoteSchema,
  expectedAuthSetVersion: M06PositiveIntSchema,
  expectedTargetRoleAssignmentsVersion: M06PositiveIntSchema,
}).superRefine((value, context) => {
  if ((value.scopeKind === "RESOURCE") !== (value.resourceIdentityIdOrNull !== null)) {
    context.addIssue({
      code: "custom",
      message: "resourceIdentityIdOrNull must be present iff scopeKind is RESOURCE",
    });
  }
});
export type AssignRoleCommandV1 = z.infer<typeof AssignRoleCommandV1Schema>;

export const RevokeRoleCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("RevokeRole"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  targetPrincipalId: M06PrincipalIdSchema,
  assignmentId: M06RoleAssignmentIdSchema,
  reason: M06OverrideNoteSchema,
  expectedAuthSetVersion: M06PositiveIntSchema,
  expectedTargetRoleAssignmentsVersion: M06PositiveIntSchema,
});
export type RevokeRoleCommandV1 = z.infer<typeof RevokeRoleCommandV1Schema>;

export const GrantDelegationCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("GrantDelegation"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  targetPrincipalId: M06PrincipalIdSchema,
  delegationKind: M06DelegationKindSchema,
  resourceIdentityId: M06PredecessorIdSchema,
  reviewId: M06ReviewIdSchema,
  blockerCodeOrNull: M06SoftBlockerCodeSchema.nullable(),
  expiresAt: M06TimestampSchema,
  reason: M06OverrideNoteSchema,
  expectedAuthSetVersion: M06PositiveIntSchema,
  expectedTargetRoleAssignmentsVersion: M06PositiveIntSchema,
}).superRefine((value, context) => {
  if (
    (value.delegationKind === "SOFT_BLOCKER_OVERRIDE_DELEGATION") !==
    (value.blockerCodeOrNull !== null)
  ) {
    context.addIssue({
      code: "custom",
      message:
        "blockerCodeOrNull must be present iff delegationKind is SOFT_BLOCKER_OVERRIDE_DELEGATION",
    });
  }
});
export type GrantDelegationCommandV1 = z.infer<typeof GrantDelegationCommandV1Schema>;

export const RevokeDelegationCommandV1Schema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_V1"),
  commandKind: z.literal("RevokeDelegation"),
  requestId: M06RequestIdSchema,
  idempotencyKey: M06IdempotencyKeySchema,
  delegationId: M06DelegationIdSchema,
  reason: M06OverrideNoteSchema,
  expectedAuthSetVersion: M06PositiveIntSchema,
});
export type RevokeDelegationCommandV1 = z.infer<typeof RevokeDelegationCommandV1Schema>;

export const M06CommandV1Schema = z.discriminatedUnion("commandKind", [
  OpenReviewCommandV1Schema,
  RecordFieldDecisionCommandV1Schema,
  AddReviewerNoteCommandV1Schema,
  EvaluateReviewCommandV1Schema,
  OverrideSoftBlockerCommandV1Schema,
  RejectReviewCommandV1Schema,
  ApproveInternalPublicationCommandV1Schema,
  HideInternalPublicationCommandV1Schema,
  RevokeInternalPublicationCommandV1Schema,
  InvitePrincipalCommandV1Schema,
  RevokeInvitationCommandV1Schema,
  AssignRoleCommandV1Schema,
  RevokeRoleCommandV1Schema,
  GrantDelegationCommandV1Schema,
  RevokeDelegationCommandV1Schema,
]);
export type M06CommandV1 = z.infer<typeof M06CommandV1Schema>;

export const M06OpaqueVersionsV1Schema = strictObject({
  authSetVersionOrNull: M06PositiveIntSchema.nullable(),
  targetRoleAssignmentsVersionOrNull: M06PositiveIntSchema.nullable(),
  resourceGuardVersionOrNull: M06PositiveIntSchema.nullable(),
  reviewVersionOrNull: M06PositiveIntSchema.nullable(),
  decisionSetVersionOrNull: M06PositiveIntSchema.nullable(),
  blockerSetVersionOrNull: M06PositiveIntSchema.nullable(),
  noteSetVersionOrNull: M06PositiveIntSchema.nullable(),
  overrideSetVersionOrNull: M06PositiveIntSchema.nullable(),
  fieldVersionOrNull: M06NonNegativeIntSchema.nullable(),
  pointerVersionOrNull: M06PositiveIntSchema.nullable(),
});
export type M06OpaqueVersionsV1 = z.infer<typeof M06OpaqueVersionsV1Schema>;

export const M06_EMPTY_OPAQUE_VERSIONS: M06OpaqueVersionsV1 = Object.freeze({
  authSetVersionOrNull: null,
  targetRoleAssignmentsVersionOrNull: null,
  resourceGuardVersionOrNull: null,
  reviewVersionOrNull: null,
  decisionSetVersionOrNull: null,
  blockerSetVersionOrNull: null,
  noteSetVersionOrNull: null,
  overrideSetVersionOrNull: null,
  fieldVersionOrNull: null,
  pointerVersionOrNull: null,
});

export function computeAcceptedCommandResultFingerprint(
  result: Omit<
    Extract<M06CommandResultV1, { readonly kind: "ACCEPTED" }>,
    "resultFingerprint" | "replayed"
  >,
): string {
  return fingerprintM06(result);
}

const acceptedCommandResultSchema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_RESULT_V1"),
  kind: z.literal("ACCEPTED"),
  commandKind: M06CommandKindSchema,
  requestId: M06RequestIdSchema,
  replayed: z.boolean(),
  objectId: M06PredecessorIdSchema,
  versions: M06OpaqueVersionsV1Schema,
  createdRecordIdOrNull: M06PredecessorIdSchema.nullable(),
  resultFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  const expected = computeAcceptedCommandResultFingerprint(
    omitKeys(value, ["resultFingerprint", "replayed"]),
  );
  if (value.resultFingerprint !== expected) {
    context.addIssue({ code: "custom", message: "ACCEPTED command resultFingerprint mismatch" });
  }
});

const rejectedCommandResultSchema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_RESULT_V1"),
  kind: z.literal("REJECTED"),
  requestIdOrNull: M06RequestIdSchema.nullable(),
  code: z.union([
    M06AuthenticationErrorCodeSchema,
    M06AuthorizationErrorCodeSchema,
    M06DomainRejectionErrorCodeSchema,
  ]),
  blockerCodes: z.array(M06BlockerCodeSchema).max(17),
});

const conflictCommandResultSchema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_RESULT_V1"),
  kind: z.literal("CONFLICT"),
  requestId: M06RequestIdSchema,
  code: M06ConflictErrorCodeSchema,
  currentVersionsOrNull: M06OpaqueVersionsV1Schema.nullable(),
});

const malformedCommandResultSchema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_RESULT_V1"),
  kind: z.literal("MALFORMED"),
  requestIdOrNull: M06RequestIdSchema.nullable(),
  code: M06MalformedErrorCodeSchema,
});

const failedCommandResultSchema = strictObject({
  schemaVersion: z.literal("M06_COMMAND_RESULT_V1"),
  kind: z.literal("FAILED"),
  requestIdOrNull: M06RequestIdSchema.nullable(),
  code: M06FailureErrorCodeSchema,
});

export const M06CommandResultV1Schema = z.discriminatedUnion("kind", [
  acceptedCommandResultSchema,
  rejectedCommandResultSchema,
  conflictCommandResultSchema,
  malformedCommandResultSchema,
  failedCommandResultSchema,
]);
export type M06CommandResultV1 = z.infer<typeof M06CommandResultV1Schema>;

export const M06IdempotencyTupleV1Schema = strictObject({
  principalId: M06PrincipalIdSchema,
  commandKind: M06CommandKindSchema,
  objectScopeKind: M06ObjectScopeKindSchema,
  objectScopeId: M06PredecessorIdSchema,
  encodedKey: M06EncodedIdempotencyKeySchema,
});
export type M06IdempotencyTupleV1 = z.infer<typeof M06IdempotencyTupleV1Schema>;

export const M06IdempotencyRecordV1Schema = strictObject({
  principalId: M06PrincipalIdSchema,
  commandKind: M06CommandKindSchema,
  objectScopeKind: M06ObjectScopeKindSchema,
  objectScopeId: M06PredecessorIdSchema,
  encodedKey: M06EncodedIdempotencyKeySchema,
  requestFingerprint: M06Sha256Schema,
  canonicalRequestBytesHex: z.string().regex(/^(?:[0-9a-f]{2})+$/u),
  canonicalResultBytesHex: z.string().regex(/^(?:[0-9a-f]{2})+$/u),
  resultSha256: M06Sha256Schema,
  createdAt: M06TimestampSchema,
});
export type M06IdempotencyRecordV1 = z.infer<typeof M06IdempotencyRecordV1Schema>;

export const M05PersistedInputV1Schema = strictObject({
  schemaVersion: z.literal("M05_PERSISTED_INPUT_V1"),
  source: AcceptedBindingSnapshotV1Schema,
  policy: M05PolicyArtifactsV1Schema,
});
export type M05PersistedInputV1 = z.infer<typeof M05PersistedInputV1Schema>;

export function computeM05HistoricalDraftClosureRecordFingerprint(
  closure: Omit<M05HistoricalDraftClosureV1, "recordFingerprint">,
): string {
  return fingerprintM05(closure);
}

export const M05HistoricalDraftClosureV1Schema = strictObject({
  schemaVersion: z.literal("M05_HISTORICAL_DRAFT_CLOSURE_V1"),
  canonicalRequest: GenerateDraftRequestV1Schema,
  draftRevision: DraftRevisionV1Schema,
  acceptedBindingSnapshot: AcceptedBindingSnapshotV1Schema,
  policyArtifacts: M05PolicyArtifactsV1Schema,
  inputManifest: M05InputManifestV1Schema,
  canonicalInput: M05PersistedInputV1Schema,
  canonicalInputSha256: M06Sha256Schema,
  canonicalRequestFingerprint: M06Sha256Schema,
  inputFingerprint: M06Sha256Schema,
  sourceFingerprint: M06Sha256Schema,
  policyFingerprint: M06Sha256Schema,
  generationFingerprint: M06Sha256Schema,
  outputFingerprint: M06Sha256Schema,
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  if (
    canonicalJsonM03(value.canonicalInput.source) !==
      canonicalJsonM03(value.acceptedBindingSnapshot) ||
    canonicalJsonM03(value.canonicalInput.policy) !== canonicalJsonM03(value.policyArtifacts)
  ) {
    context.addIssue({
      code: "custom",
      message: "canonicalInput bytes must equal acceptedBindingSnapshot and policyArtifacts",
    });
  }
  const canonicalRequestFingerprint = fingerprintM05(value.canonicalRequest);
  const canonicalInputSha256 = fingerprintM05(value.canonicalInput);
  const sourceFingerprint = fingerprintM05(value.acceptedBindingSnapshot);
  const promptArtifactSha256 = sha256HexM06(
    Buffer.from(value.policyArtifacts.promptUtf8Hex, "hex"),
  );
  const atomTemplateArtifactSha256 = sha256HexM06(
    Buffer.from(value.policyArtifacts.atomTemplateUtf8Hex, "hex"),
  );
  const providerConfigFingerprintOrNull =
    value.policyArtifacts.providerConfigOrNull === null
      ? null
      : fingerprintM05(value.policyArtifacts.providerConfigOrNull);
  const policyFingerprint = fingerprintM05({
    policyVersion: value.policyArtifacts.policyVersion,
    methodologyVersion: value.policyArtifacts.methodologyVersion,
    promptBundleVersion: value.policyArtifacts.promptBundleVersion,
    promptArtifactSha256,
    atomTemplateArtifactSha256,
    providerConfigFingerprintOrNull,
  });
  const inputFingerprint = fingerprintM05({
    schemaVersion: "M05_INPUT_V1",
    sourceFingerprint,
    policyFingerprint,
  });
  const generationFingerprint = fingerprintM05({
    schemaVersion: "M05_GENERATION_V1",
    inputFingerprint,
    mode: value.canonicalRequest.mode,
    regenerationToken: value.canonicalRequest.regenerationToken,
  });
  const outputFingerprint = fingerprintM05({
    schemaVersion: "M05_OUTPUT_V1",
    label: value.draftRevision.label,
    state: value.draftRevision.state,
    sections: value.draftRevision.sections,
    provenanceIndex: value.draftRevision.provenanceIndex,
  });
  const expectedDraftRecordFingerprint = fingerprintM05(
    omitKeys(value.draftRevision, ["recordFingerprint"]),
  );
  const expectedClosureRecordFingerprint = computeM05HistoricalDraftClosureRecordFingerprint(
    omitKeys(value, ["recordFingerprint"]),
  );

  if (value.canonicalRequestFingerprint !== canonicalRequestFingerprint) {
    context.addIssue({ code: "custom", message: "canonicalRequestFingerprint mismatch" });
  }
  if (
    value.canonicalInputSha256 !== canonicalInputSha256 ||
    value.inputManifest.payloadSha256 !== canonicalInputSha256
  ) {
    context.addIssue({ code: "custom", message: "canonicalInputSha256 mismatch" });
  }
  if (
    value.sourceFingerprint !== sourceFingerprint ||
    value.inputManifest.sourceFingerprint !== sourceFingerprint ||
    value.draftRevision.sourceFingerprint !== sourceFingerprint
  ) {
    context.addIssue({ code: "custom", message: "sourceFingerprint mismatch" });
  }
  if (
    value.policyFingerprint !== policyFingerprint ||
    value.inputManifest.policyFingerprint !== policyFingerprint ||
    value.draftRevision.policyFingerprint !== policyFingerprint
  ) {
    context.addIssue({ code: "custom", message: "policyFingerprint mismatch" });
  }
  if (
    value.inputFingerprint !== inputFingerprint ||
    value.inputManifest.inputFingerprint !== inputFingerprint ||
    value.draftRevision.inputFingerprint !== inputFingerprint
  ) {
    context.addIssue({ code: "custom", message: "inputFingerprint mismatch" });
  }
  if (
    value.generationFingerprint !== generationFingerprint ||
    value.draftRevision.generationFingerprint !== generationFingerprint
  ) {
    context.addIssue({ code: "custom", message: "generationFingerprint mismatch" });
  }
  if (
    value.outputFingerprint !== outputFingerprint ||
    value.draftRevision.outputFingerprint !== outputFingerprint
  ) {
    context.addIssue({ code: "custom", message: "outputFingerprint mismatch" });
  }
  if (value.draftRevision.recordFingerprint !== expectedDraftRecordFingerprint) {
    context.addIssue({ code: "custom", message: "draftRevision recordFingerprint mismatch" });
  }
  if (value.recordFingerprint !== expectedClosureRecordFingerprint) {
    context.addIssue({ code: "custom", message: "closure recordFingerprint mismatch" });
  }
});
export type M05HistoricalDraftClosureV1 = z.infer<typeof M05HistoricalDraftClosureV1Schema>;
