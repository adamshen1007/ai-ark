import { z } from "zod";

import {
  M06ActorOrSystemSchema,
  M06AssuranceLevelSchema,
  M06CapabilitySchema,
  M06DelegationKindSchema,
  M06RoleSchema,
  M06RoleScopeKindSchema,
  M06SessionRevokeReasonSchema,
} from "./auth.js";
import {
  M06AuthenticationErrorCodeSchema,
  M06AuthorizationErrorCodeSchema,
  M06CommandKindSchema,
} from "./commands.js";
import {
  M06BlockerCodeSchema,
  M06FieldDecisionSchema,
  M06ReasonCodeSchema,
  M06SoftBlockerCodeSchema,
} from "./editorial.js";
import {
  boundedSafeScalarString,
  type DistributiveOmit,
  fingerprintM06,
  M06AuditEventIdSchema,
  M06AuthTransitionIdSchema,
  M06BlockerOccurrenceIdSchema,
  M06BlockerRecordIdSchema,
  M06DecisionIdSchema,
  M06DelegationIdSchema,
  M06DraftRevisionIdSchema,
  M06EvidenceItemIdSchema,
  M06InvitationIdSchema,
  M06NonNegativeIntSchema,
  M06NoteIdSchema,
  M06OidcTransactionIdSchema,
  M06OutboxEventIdSchema,
  M06OverrideIdSchema,
  M06PositiveIntSchema,
  M06PredecessorIdSchema,
  M06PrincipalIdSchema,
  M06PublicationSnapshotIdSchema,
  M06PublicationStatusTransitionIdSchema,
  M06RequestIdSchema,
  M06ReviewIdSchema,
  M06RoleAssignmentIdSchema,
  M06SessionIdSchema,
  M06Sha256Schema,
  M06TimestampSchema,
  omitKeys,
} from "./primitives.js";
import {
  M06PublicationTransitionReasonCodeSchema,
  M06ReplacementKindSchema,
} from "./publication.js";
import { M06MaterialFieldKeySchema } from "./registry.js";

const strictObject = z.strictObject;

export const M06_AUDIT_SCOPE_KINDS = ["GLOBAL_AUTH", "PRINCIPAL", "RESOURCE"] as const;
export const M06AuditScopeKindSchema = z.enum(M06_AUDIT_SCOPE_KINDS);
export type M06AuditScopeKind = z.infer<typeof M06AuditScopeKindSchema>;

export const M06_GLOBAL_AUTH_SCOPE_ID = "global-auth" as const;

export const M06_REQUIRED_AUDIT_EVENT_TYPES = [
  "BOOTSTRAP_COMPLETED",
  "AUTHENTICATION_DENIED",
  "SESSION_AUTHENTICATED",
  "SESSION_REVOKED",
  "AUTHORIZATION_DENIED",
  "REVIEW_OPENED",
  "FIELD_DECISION_RECORDED",
  "REVIEWER_NOTE_ADDED",
  "BLOCKER_OPENED",
  "BLOCKER_RESOLVED",
  "REVIEW_READY",
  "REVIEW_REJECTED",
  "IDENTITY_RECONCILED",
  "PUBLICATION_APPROVED",
  "PUBLICATION_SUPERSEDED",
  "PUBLICATION_HIDDEN",
  "PUBLICATION_REVOKED",
  "ROLE_ASSIGNED",
  "ROLE_REVOKED",
  "RESTRICTED_EVIDENCE_ACCESSED",
] as const;

export const M06_ADDITIONAL_AUDIT_EVENT_TYPES = [
  "BLOCKER_SOFT_OVERRIDE_RECORDED",
  "INVITATION_CREATED",
  "INVITATION_CONSUMED",
  "INVITATION_REVOKED",
  "DELEGATION_GRANTED",
  "DELEGATION_CONSUMED",
  "DELEGATION_REVOKED",
] as const;

export const M06_AUDIT_EVENT_TYPES = [
  ...M06_REQUIRED_AUDIT_EVENT_TYPES,
  ...M06_ADDITIONAL_AUDIT_EVENT_TYPES,
] as const;
export const M06AuditEventTypeSchema = z.enum(M06_AUDIT_EVENT_TYPES);
export type M06AuditEventType = z.infer<typeof M06AuditEventTypeSchema>;

export const M06_AUDIT_SUBJECT_TYPES = [
  "GLOBAL_AUTH",
  "PRINCIPAL",
  "INVITATION",
  "ROLE_ASSIGNMENT",
  "DELEGATION",
  "SESSION",
  "EDITORIAL_REVIEW",
  "FIELD_DECISION",
  "REVIEWER_NOTE",
  "REVIEW_BLOCKER",
  "BLOCKER_OVERRIDE",
  "PUBLICATION_SNAPSHOT",
  "SOURCE_EVIDENCE",
] as const;
export const M06AuditSubjectTypeSchema = z.enum(M06_AUDIT_SUBJECT_TYPES);
export type M06AuditSubjectType = z.infer<typeof M06AuditSubjectTypeSchema>;

export const M06_QUERY_KINDS = [
  "GetEditorialReview",
  "ListSourceEntries",
  "ReadSourceDocument",
  "ReadEvidenceLocator",
  "GetPublicationSnapshot",
  "AuthOidcStart",
  "AuthOidcCallback",
  "AuthBootstrap",
  "AuthLogout",
] as const;
export const M06QueryKindSchema = z.enum(M06_QUERY_KINDS);
export type M06QueryKind = z.infer<typeof M06QueryKindSchema>;

export const M06AuditSafeMetadataSchemas = {
  BOOTSTRAP_COMPLETED: strictObject({
    authSetVersion: M06PositiveIntSchema,
    principalId: M06PrincipalIdSchema,
    invitationId: M06InvitationIdSchema,
    assignmentId: M06RoleAssignmentIdSchema,
    roleAssignmentsVersion: M06PositiveIntSchema,
  }),
  AUTHENTICATION_DENIED: strictObject({
    errorCode: M06AuthenticationErrorCodeSchema,
    routeKey: boundedSafeScalarString(1, 100),
    requestFingerprint: M06Sha256Schema,
    transactionIdOrNull: M06OidcTransactionIdSchema.nullable(),
  }),
  SESSION_AUTHENTICATED: strictObject({
    sessionId: M06SessionIdSchema,
    principalId: M06PrincipalIdSchema,
    roleAssignmentsVersion: M06PositiveIntSchema,
    assuranceLevel: M06AssuranceLevelSchema,
    isFirstSignIn: z.boolean(),
  }),
  SESSION_REVOKED: strictObject({
    sessionId: M06SessionIdSchema,
    principalId: M06PrincipalIdSchema,
    sessionVersion: M06PositiveIntSchema,
    reasonCode: M06SessionRevokeReasonSchema,
  }),
  AUTHORIZATION_DENIED: strictObject({
    errorCode: z.union([M06AuthorizationErrorCodeSchema, M06AuthenticationErrorCodeSchema]),
    commandOrQueryKind: z.union([M06CommandKindSchema, M06QueryKindSchema]),
    requiredCapabilityOrNull: M06CapabilitySchema.nullable(),
    resourceIdentityIdOrNull: M06PredecessorIdSchema.nullable(),
    reviewIdOrNull: M06ReviewIdSchema.nullable(),
  }),
  REVIEW_OPENED: strictObject({
    reviewId: M06ReviewIdSchema,
    draftRevisionId: M06DraftRevisionIdSchema,
    draftRecordFingerprint: M06Sha256Schema,
    reviewSourceFingerprint: M06Sha256Schema,
    resourceIdentityId: M06PredecessorIdSchema,
    resourceVersionIdentityId: M06PredecessorIdSchema,
    fieldRegistryFingerprint: M06Sha256Schema,
    recordVersion: M06PositiveIntSchema,
  }),
  FIELD_DECISION_RECORDED: strictObject({
    reviewId: M06ReviewIdSchema,
    fieldKey: M06MaterialFieldKeySchema,
    decisionId: M06DecisionIdSchema,
    ordinal: M06PositiveIntSchema,
    supersedesDecisionIdOrNull: M06DecisionIdSchema.nullable(),
    decision: M06FieldDecisionSchema,
    reasonCode: M06ReasonCodeSchema,
    decisionRecordFingerprint: M06Sha256Schema,
    reviewRecordVersion: M06PositiveIntSchema,
    decisionSetVersion: M06PositiveIntSchema,
  }),
  REVIEWER_NOTE_ADDED: strictObject({
    reviewId: M06ReviewIdSchema,
    noteId: M06NoteIdSchema,
    scopeFieldKeyOrNull: M06MaterialFieldKeySchema.nullable(),
    scopeBlockerIdOrNull: M06BlockerRecordIdSchema.nullable(),
    noteRecordFingerprint: M06Sha256Schema,
    reviewRecordVersion: M06PositiveIntSchema,
    noteSetVersion: M06PositiveIntSchema,
  }),
  BLOCKER_OPENED: strictObject({
    reviewId: M06ReviewIdSchema,
    blockerRecordId: M06BlockerRecordIdSchema,
    occurrenceId: M06BlockerOccurrenceIdSchema,
    blockerCode: M06BlockerCodeSchema,
    occurrenceOrdinal: M06PositiveIntSchema,
    transitionOrdinal: z.literal(1),
    supersedesOccurrenceIdOrNull: M06BlockerOccurrenceIdSchema.nullable(),
    conditionFingerprint: M06Sha256Schema,
    blockerSetVersion: M06PositiveIntSchema,
  }),
  BLOCKER_RESOLVED: strictObject({
    reviewId: M06ReviewIdSchema,
    blockerRecordId: M06BlockerRecordIdSchema,
    occurrenceId: M06BlockerOccurrenceIdSchema,
    blockerCode: M06BlockerCodeSchema,
    occurrenceOrdinal: M06PositiveIntSchema,
    transitionOrdinal: z.literal(2),
    priorBlockerRecordId: M06BlockerRecordIdSchema,
    conditionFingerprint: M06Sha256Schema,
    blockerSetVersion: M06PositiveIntSchema,
  }),
  REVIEW_READY: strictObject({
    reviewId: M06ReviewIdSchema,
    recordVersion: M06PositiveIntSchema,
    decisionSetVersion: M06PositiveIntSchema,
    blockerSetVersion: M06PositiveIntSchema,
    overrideSetVersion: M06PositiveIntSchema,
  }),
  REVIEW_REJECTED: strictObject({
    reviewId: M06ReviewIdSchema,
    reasonCode: M06ReasonCodeSchema,
    recordVersion: M06PositiveIntSchema,
  }),
  IDENTITY_RECONCILED: strictObject({
    reviewId: M06ReviewIdSchema,
    resourceIdentityId: M06PredecessorIdSchema,
    resourceVersionIdentityId: M06PredecessorIdSchema,
    sourceSnapshotId: M06PredecessorIdSchema,
    outcome: z.enum(["RECONCILED", "BLOCKED"]),
    blockerCodes: z.array(M06BlockerCodeSchema).max(17),
    predecessorEpochOrNull: M06PositiveIntSchema.nullable(),
  }),
  PUBLICATION_APPROVED: strictObject({
    reviewId: M06ReviewIdSchema,
    publicationSnapshotId: M06PublicationSnapshotIdSchema,
    predecessorPublicationSnapshotIdOrNull: M06PublicationSnapshotIdSchema.nullable(),
    replacementKind: M06ReplacementKindSchema,
    transitionId: M06PublicationStatusTransitionIdSchema,
    outboxEventId: M06OutboxEventIdSchema,
    pointerVersion: M06PositiveIntSchema,
    contentFingerprint: M06Sha256Schema,
    provenanceFingerprint: M06Sha256Schema,
    privateProvenanceFingerprint: M06Sha256Schema,
    delegationIdOrNull: M06DelegationIdSchema.nullable(),
  }),
  PUBLICATION_SUPERSEDED: strictObject({
    supersededSnapshotId: M06PublicationSnapshotIdSchema,
    successorSnapshotId: M06PublicationSnapshotIdSchema,
    transitionId: M06PublicationStatusTransitionIdSchema,
    reviewId: M06ReviewIdSchema,
    pointerVersion: M06PositiveIntSchema,
  }),
  PUBLICATION_HIDDEN: strictObject({
    publicationSnapshotId: M06PublicationSnapshotIdSchema,
    transitionId: M06PublicationStatusTransitionIdSchema,
    reasonCode: M06PublicationTransitionReasonCodeSchema,
    outboxEventId: M06OutboxEventIdSchema,
    pointerVersion: M06PositiveIntSchema,
  }),
  PUBLICATION_REVOKED: strictObject({
    publicationSnapshotId: M06PublicationSnapshotIdSchema,
    transitionId: M06PublicationStatusTransitionIdSchema,
    reasonCode: M06PublicationTransitionReasonCodeSchema,
    outboxEventId: M06OutboxEventIdSchema,
    pointerVersion: M06PositiveIntSchema,
  }),
  ROLE_ASSIGNED: strictObject({
    assignmentId: M06RoleAssignmentIdSchema,
    targetPrincipalId: M06PrincipalIdSchema,
    role: M06RoleSchema,
    scopeKind: M06RoleScopeKindSchema,
    resourceIdentityIdOrNull: M06PredecessorIdSchema.nullable(),
    authSetVersion: M06PositiveIntSchema,
    targetRoleAssignmentsVersion: M06PositiveIntSchema,
  }),
  ROLE_REVOKED: strictObject({
    assignmentId: M06RoleAssignmentIdSchema,
    transitionId: M06AuthTransitionIdSchema,
    targetPrincipalId: M06PrincipalIdSchema,
    role: M06RoleSchema,
    scopeKind: M06RoleScopeKindSchema,
    resourceIdentityIdOrNull: M06PredecessorIdSchema.nullable(),
    authSetVersion: M06PositiveIntSchema,
    targetRoleAssignmentsVersion: M06PositiveIntSchema,
  }),
  RESTRICTED_EVIDENCE_ACCESSED: strictObject({
    reviewId: M06ReviewIdSchema,
    resourceIdentityId: M06PredecessorIdSchema,
    sourceSnapshotId: M06PredecessorIdSchema,
    accessKind: z.enum(["RETAINED_DOCUMENT", "ORDINARY_EVIDENCE", "RESTRICTED_TECHNICAL_EVIDENCE"]),
    documentIdOrNull: M06PredecessorIdSchema.nullable(),
    evidenceItemIdOrNull: M06EvidenceItemIdSchema.nullable(),
    contentFingerprint: M06Sha256Schema,
    byteLength: M06NonNegativeIntSchema,
  }),
  BLOCKER_SOFT_OVERRIDE_RECORDED: strictObject({
    reviewId: M06ReviewIdSchema,
    overrideId: M06OverrideIdSchema,
    blockerOccurrenceId: M06BlockerOccurrenceIdSchema,
    openBlockerRecordId: M06BlockerRecordIdSchema,
    openBlockerRecordFingerprint: M06Sha256Schema,
    blockerCode: M06SoftBlockerCodeSchema,
    reasonCode: M06ReasonCodeSchema,
    delegationIdOrNull: M06DelegationIdSchema.nullable(),
    reviewRecordVersion: M06PositiveIntSchema,
    blockerSetVersion: M06PositiveIntSchema,
    overrideSetVersion: M06PositiveIntSchema,
  }),
  INVITATION_CREATED: strictObject({
    invitationId: M06InvitationIdSchema,
    authSetVersion: M06PositiveIntSchema,
    expiresAt: M06TimestampSchema,
    isBootstrap: z.boolean(),
  }),
  INVITATION_CONSUMED: strictObject({
    invitationId: M06InvitationIdSchema,
    transitionId: M06AuthTransitionIdSchema,
    principalId: M06PrincipalIdSchema,
    authSetVersion: M06PositiveIntSchema,
  }),
  INVITATION_REVOKED: strictObject({
    invitationId: M06InvitationIdSchema,
    transitionId: M06AuthTransitionIdSchema,
    authSetVersion: M06PositiveIntSchema,
  }),
  DELEGATION_GRANTED: strictObject({
    delegationId: M06DelegationIdSchema,
    targetPrincipalId: M06PrincipalIdSchema,
    delegationKind: M06DelegationKindSchema,
    resourceIdentityId: M06PredecessorIdSchema,
    reviewId: M06ReviewIdSchema,
    blockerCodeOrNull: M06SoftBlockerCodeSchema.nullable(),
    expiresAt: M06TimestampSchema,
    authSetVersion: M06PositiveIntSchema,
  }),
  DELEGATION_CONSUMED: strictObject({
    delegationId: M06DelegationIdSchema,
    transitionId: M06AuthTransitionIdSchema,
    targetPrincipalId: M06PrincipalIdSchema,
    delegationKind: M06DelegationKindSchema,
    resourceIdentityId: M06PredecessorIdSchema,
    reviewId: M06ReviewIdSchema,
    authSetVersion: M06PositiveIntSchema,
  }),
  DELEGATION_REVOKED: strictObject({
    delegationId: M06DelegationIdSchema,
    transitionId: M06AuthTransitionIdSchema,
    targetPrincipalId: M06PrincipalIdSchema,
    delegationKind: M06DelegationKindSchema,
    resourceIdentityId: M06PredecessorIdSchema,
    reviewId: M06ReviewIdSchema,
    authSetVersion: M06PositiveIntSchema,
  }),
} as const;

export type M06AuditSafeMetadataByEventType = {
  readonly [K in M06AuditEventType]: z.infer<(typeof M06AuditSafeMetadataSchemas)[K]>;
};

const auditBaseFields = {
  eventId: M06AuditEventIdSchema,
  scopeKind: M06AuditScopeKindSchema,
  scopeId: boundedSafeScalarString(1, 2000),
  sequence: M06PositiveIntSchema,
  priorEventFingerprint: M06Sha256Schema.nullable(),
  actorPrincipalIdOrSystem: M06ActorOrSystemSchema,
  sessionIdOrNull: M06SessionIdSchema.nullable(),
  requestId: M06RequestIdSchema,
  subjectType: M06AuditSubjectTypeSchema,
  subjectId: boundedSafeScalarString(1, 2000),
  occurredAt: M06TimestampSchema,
  recordFingerprint: M06Sha256Schema,
} as const;

function makeAuditEventVariant<T extends M06AuditEventType>(eventType: T) {
  return strictObject({
    ...auditBaseFields,
    eventType: z.literal(eventType),
    safeMetadata: M06AuditSafeMetadataSchemas[eventType],
  });
}

const auditEventUnion = z.discriminatedUnion("eventType", [
  makeAuditEventVariant("BOOTSTRAP_COMPLETED"),
  makeAuditEventVariant("AUTHENTICATION_DENIED"),
  makeAuditEventVariant("SESSION_AUTHENTICATED"),
  makeAuditEventVariant("SESSION_REVOKED"),
  makeAuditEventVariant("AUTHORIZATION_DENIED"),
  makeAuditEventVariant("REVIEW_OPENED"),
  makeAuditEventVariant("FIELD_DECISION_RECORDED"),
  makeAuditEventVariant("REVIEWER_NOTE_ADDED"),
  makeAuditEventVariant("BLOCKER_OPENED"),
  makeAuditEventVariant("BLOCKER_RESOLVED"),
  makeAuditEventVariant("REVIEW_READY"),
  makeAuditEventVariant("REVIEW_REJECTED"),
  makeAuditEventVariant("IDENTITY_RECONCILED"),
  makeAuditEventVariant("PUBLICATION_APPROVED"),
  makeAuditEventVariant("PUBLICATION_SUPERSEDED"),
  makeAuditEventVariant("PUBLICATION_HIDDEN"),
  makeAuditEventVariant("PUBLICATION_REVOKED"),
  makeAuditEventVariant("ROLE_ASSIGNED"),
  makeAuditEventVariant("ROLE_REVOKED"),
  makeAuditEventVariant("RESTRICTED_EVIDENCE_ACCESSED"),
  makeAuditEventVariant("BLOCKER_SOFT_OVERRIDE_RECORDED"),
  makeAuditEventVariant("INVITATION_CREATED"),
  makeAuditEventVariant("INVITATION_CONSUMED"),
  makeAuditEventVariant("INVITATION_REVOKED"),
  makeAuditEventVariant("DELEGATION_GRANTED"),
  makeAuditEventVariant("DELEGATION_CONSUMED"),
  makeAuditEventVariant("DELEGATION_REVOKED"),
]);

export type AuditEventV1 = z.infer<typeof auditEventUnion>;

export function computeAuditEventId(
  event: DistributiveOmit<AuditEventV1, "eventId" | "recordFingerprint">,
): string {
  return `aud_${fingerprintM06(event)}`;
}

export function computeAuditEventRecordFingerprint(
  event: DistributiveOmit<AuditEventV1, "recordFingerprint">,
): string {
  return fingerprintM06(event);
}

export const AuditEventV1Schema = auditEventUnion.superRefine((value, context) => {
  if (value.scopeKind === "GLOBAL_AUTH" && value.scopeId !== M06_GLOBAL_AUTH_SCOPE_ID) {
    context.addIssue({
      code: "custom",
      message: `GLOBAL_AUTH scope requires scopeId "${M06_GLOBAL_AUTH_SCOPE_ID}"`,
    });
  }
  if (value.scopeKind === "PRINCIPAL" && !M06PrincipalIdSchema.safeParse(value.scopeId).success) {
    context.addIssue({
      code: "custom",
      message: "PRINCIPAL scope requires valid pri_ principalId as scopeId",
    });
  }
  if ((value.sequence === 1) !== (value.priorEventFingerprint === null)) {
    context.addIssue({
      code: "custom",
      message: "priorEventFingerprint must be null iff sequence is 1",
    });
  }
  if (value.actorPrincipalIdOrSystem === "SYSTEM" && value.sessionIdOrNull !== null) {
    context.addIssue({
      code: "custom",
      message: "SYSTEM audit events must have null sessionIdOrNull",
    });
  }
  const expectedId = `aud_${fingerprintM06(omitKeys(value, ["eventId", "recordFingerprint"]))}`;
  if (value.eventId !== expectedId) {
    context.addIssue({ code: "custom", message: "AuditEventV1 eventId preimage mismatch" });
  }
  const expectedRecordFingerprint = fingerprintM06(omitKeys(value, ["recordFingerprint"]));
  if (value.recordFingerprint !== expectedRecordFingerprint) {
    context.addIssue({ code: "custom", message: "AuditEventV1 recordFingerprint mismatch" });
  }
});

export const AuditChainHeadV1Schema = strictObject({
  scopeKind: M06AuditScopeKindSchema,
  scopeId: boundedSafeScalarString(1, 2000),
  lastSequence: M06NonNegativeIntSchema,
  lastEventIdOrNull: M06AuditEventIdSchema.nullable(),
  lastEventFingerprintOrNull: M06Sha256Schema.nullable(),
}).superRefine((value, context) => {
  if (value.scopeKind === "GLOBAL_AUTH" && value.scopeId !== M06_GLOBAL_AUTH_SCOPE_ID) {
    context.addIssue({
      code: "custom",
      message: `GLOBAL_AUTH head requires scopeId "${M06_GLOBAL_AUTH_SCOPE_ID}"`,
    });
  }
  const empty =
    value.lastSequence === 0 &&
    value.lastEventIdOrNull === null &&
    value.lastEventFingerprintOrNull === null;
  const nonEmpty =
    value.lastSequence > 0 &&
    value.lastEventIdOrNull !== null &&
    value.lastEventFingerprintOrNull !== null;
  if (!empty && !nonEmpty) {
    context.addIssue({ code: "custom", message: "inconsistent AuditChainHeadV1 state" });
  }
});
export type AuditChainHeadV1 = z.infer<typeof AuditChainHeadV1Schema>;
