import { z } from "zod";

import {
  boundedSafeScalarString,
  fingerprintM06,
  M06_LIMITS,
  M06AuthTransitionIdSchema,
  M06DelegationIdSchema,
  M06InvitationIdSchema,
  M06IssuerSchema,
  M06OidcTransactionIdSchema,
  M06OverrideNoteSchema,
  M06PositiveIntSchema,
  M06PredecessorIdSchema,
  M06PrincipalIdSchema,
  M06PublicationSnapshotIdSchema,
  M06ReviewIdSchema,
  M06RoleAssignmentIdSchema,
  M06SessionIdSchema,
  M06Sha256Schema,
  M06SubjectSchema,
  M06TimestampSchema,
  omitKeys,
} from "./primitives.js";

const strictObject = z.strictObject;

export const M06_ROLES = [
  "ADMIN",
  "EDITOR",
  "TECHNICAL_REVIEWER",
  "VALIDATION_RESEARCHER",
  "VIEWER",
] as const;
export const M06RoleSchema = z.enum(M06_ROLES);
export type M06Role = z.infer<typeof M06RoleSchema>;

export const M06_CAPABILITIES = [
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
] as const;
export const M06CapabilitySchema = z.enum(M06_CAPABILITIES);
export type M06Capability = z.infer<typeof M06CapabilitySchema>;

export const M06_PRIVILEGED_MFA_CAPABILITIES = [
  "APPROVE_INTERNAL",
  "OVERRIDE_SOFT_BLOCKER",
  "HIDE_OR_REVOKE",
  "ROLE_MANAGE",
] as const;

export const M06_ROLE_SCOPE_KINDS = ["GLOBAL", "RESOURCE"] as const;
export const M06RoleScopeKindSchema = z.enum(M06_ROLE_SCOPE_KINDS);
export type M06RoleScopeKind = z.infer<typeof M06RoleScopeKindSchema>;

export const M06_DELEGATION_KINDS = [
  "TECHNICAL_APPROVAL_DELEGATION",
  "SOFT_BLOCKER_OVERRIDE_DELEGATION",
] as const;
export const M06DelegationKindSchema = z.enum(M06_DELEGATION_KINDS);
export type M06DelegationKind = z.infer<typeof M06DelegationKindSchema>;

export const M06_PRINCIPAL_STATUSES = ["ACTIVE", "DISABLED"] as const;
export const M06PrincipalStatusSchema = z.enum(M06_PRINCIPAL_STATUSES);
export type M06PrincipalStatus = z.infer<typeof M06PrincipalStatusSchema>;

export const M06_ASSURANCE_LEVELS = ["STANDARD", "MFA"] as const;
export const M06AssuranceLevelSchema = z.enum(M06_ASSURANCE_LEVELS);
export type M06AssuranceLevel = z.infer<typeof M06AssuranceLevelSchema>;

export const M06_SOFT_BLOCKER_CODES_FOR_AUTH = [
  "NONMATERIAL_CREATOR_CLARIFICATION",
  "NONMATERIAL_SOURCE_BYTES_UNAVAILABLE",
  "ADVISORY_ACQUISITION_WARNING",
] as const;
const M06SoftBlockerCodeAuthSchema = z.enum(M06_SOFT_BLOCKER_CODES_FOR_AUTH);

export const M06AssuranceV1Schema = strictObject({
  level: M06AssuranceLevelSchema,
  acrOrNull: boundedSafeScalarString(1, 200).nullable(),
  amr: z.array(boundedSafeScalarString(1, 64)).max(16),
  mfaVerifiedAtOrNull: M06TimestampSchema.nullable(),
}).superRefine((value, context) => {
  if ((value.level === "MFA") !== (value.mfaVerifiedAtOrNull !== null)) {
    context.addIssue({
      code: "custom",
      message: "MFA assurance level must match mfaVerifiedAtOrNull presence",
    });
  }
});
export type M06AssuranceV1 = z.infer<typeof M06AssuranceV1Schema>;

export const AuthenticatedPrincipalV1Schema = strictObject({
  principalId: M06PrincipalIdSchema,
  issuer: M06IssuerSchema,
  subject: M06SubjectSchema,
  sessionId: M06SessionIdSchema,
  authTime: M06TimestampSchema,
  expiresAt: M06TimestampSchema,
  assurance: M06AssuranceV1Schema,
  firstInvitationId: M06InvitationIdSchema,
  roleAssignmentsVersion: M06PositiveIntSchema,
}).superRefine((value, context) => {
  if (Date.parse(value.expiresAt) <= Date.parse(value.authTime)) {
    context.addIssue({ code: "custom", message: "session expiresAt must be after authTime" });
  }
});
export type AuthenticatedPrincipalV1 = z.infer<typeof AuthenticatedPrincipalV1Schema>;

export const GlobalAuthGuardV1Schema = strictObject({
  id: z.literal("global-auth"),
  authSetVersion: M06PositiveIntSchema,
  bootstrapCompleted: z.boolean(),
});
export type GlobalAuthGuardV1 = z.infer<typeof GlobalAuthGuardV1Schema>;

export const PrincipalRecordV1Schema = strictObject({
  schemaVersion: z.literal("M06_PRINCIPAL_V1"),
  principalId: M06PrincipalIdSchema,
  issuer: M06IssuerSchema,
  subject: M06SubjectSchema,
  firstInvitationId: M06InvitationIdSchema,
  status: M06PrincipalStatusSchema,
  roleAssignmentsVersion: M06PositiveIntSchema,
  createdAt: M06TimestampSchema,
  updatedAt: M06TimestampSchema,
});
export type PrincipalRecordV1 = z.infer<typeof PrincipalRecordV1Schema>;

export const M06ActorOrSystemSchema = z.union([z.literal("SYSTEM"), M06PrincipalIdSchema]);
export type M06ActorOrSystem = z.infer<typeof M06ActorOrSystemSchema>;

export function computeInvitationGrantFingerprint(
  grant: Omit<InvitationGrantV1, "recordFingerprint">,
): string {
  return fingerprintM06(grant);
}

export const InvitationGrantV1Schema = strictObject({
  schemaVersion: z.literal("M06_INVITATION_GRANT_V1"),
  invitationId: M06InvitationIdSchema,
  issuer: M06IssuerSchema,
  subject: M06SubjectSchema,
  expiresAt: M06TimestampSchema,
  isBootstrap: z.boolean(),
  reason: M06OverrideNoteSchema,
  createdByPrincipalIdOrSystem: M06ActorOrSystemSchema,
  createdAt: M06TimestampSchema,
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  if (Date.parse(value.expiresAt) <= Date.parse(value.createdAt)) {
    context.addIssue({ code: "custom", message: "invitation expiresAt must be after createdAt" });
  }
  if (value.isBootstrap && value.createdByPrincipalIdOrSystem !== "SYSTEM") {
    context.addIssue({ code: "custom", message: "bootstrap invitation must be created by SYSTEM" });
  }
  if (!value.isBootstrap && value.createdByPrincipalIdOrSystem === "SYSTEM") {
    context.addIssue({
      code: "custom",
      message: "non-bootstrap invitation must be created by an authenticated principal",
    });
  }
  const expected = computeInvitationGrantFingerprint(omitKeys(value, ["recordFingerprint"]));
  if (value.recordFingerprint !== expected) {
    context.addIssue({ code: "custom", message: "invitation recordFingerprint mismatch" });
  }
});
export type InvitationGrantV1 = z.infer<typeof InvitationGrantV1Schema>;

export function computeRoleAssignmentFingerprint(
  assignment: Omit<RoleAssignmentV1, "recordFingerprint">,
): string {
  return fingerprintM06(assignment);
}

export const RoleAssignmentV1Schema = strictObject({
  schemaVersion: z.literal("M06_ROLE_ASSIGNMENT_V1"),
  assignmentId: M06RoleAssignmentIdSchema,
  principalId: M06PrincipalIdSchema,
  role: M06RoleSchema,
  scopeKind: M06RoleScopeKindSchema,
  resourceIdentityIdOrNull: M06PredecessorIdSchema.nullable(),
  reason: M06OverrideNoteSchema,
  grantedByPrincipalIdOrSystem: M06ActorOrSystemSchema,
  grantedAt: M06TimestampSchema,
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  if ((value.scopeKind === "RESOURCE") !== (value.resourceIdentityIdOrNull !== null)) {
    context.addIssue({
      code: "custom",
      message: "resourceIdentityIdOrNull presence must match RESOURCE scopeKind",
    });
  }
  if (value.grantedByPrincipalIdOrSystem === value.principalId) {
    context.addIssue({ code: "custom", message: "self-granted role assignment is forbidden" });
  }
  const expected = computeRoleAssignmentFingerprint(omitKeys(value, ["recordFingerprint"]));
  if (value.recordFingerprint !== expected) {
    context.addIssue({ code: "custom", message: "role assignment recordFingerprint mismatch" });
  }
});
export type RoleAssignmentV1 = z.infer<typeof RoleAssignmentV1Schema>;

export function computeDelegationGrantFingerprint(
  grant: Omit<DelegationGrantV1, "recordFingerprint">,
): string {
  return fingerprintM06(grant);
}

export const DelegationGrantV1Schema = strictObject({
  schemaVersion: z.literal("M06_DELEGATION_GRANT_V1"),
  delegationId: M06DelegationIdSchema,
  principalId: M06PrincipalIdSchema,
  delegationKind: M06DelegationKindSchema,
  resourceIdentityId: M06PredecessorIdSchema,
  reviewId: M06ReviewIdSchema,
  blockerCodeOrNull: M06SoftBlockerCodeAuthSchema.nullable(),
  reason: M06OverrideNoteSchema,
  grantedByPrincipalId: M06PrincipalIdSchema,
  grantedAt: M06TimestampSchema,
  expiresAt: M06TimestampSchema,
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  if (value.grantedByPrincipalId === value.principalId) {
    context.addIssue({ code: "custom", message: "self-granted delegation is forbidden" });
  }
  if (
    (value.delegationKind === "SOFT_BLOCKER_OVERRIDE_DELEGATION") !==
    (value.blockerCodeOrNull !== null)
  ) {
    context.addIssue({
      code: "custom",
      message:
        "blockerCodeOrNull must be set iff delegationKind is SOFT_BLOCKER_OVERRIDE_DELEGATION",
    });
  }
  const ttlMs = Date.parse(value.expiresAt) - Date.parse(value.grantedAt);
  if (ttlMs <= 0 || ttlMs > M06_LIMITS.maxDelegationHours * 60 * 60 * 1000) {
    context.addIssue({
      code: "custom",
      message: "delegation expiry must be positive and at most 24 hours",
    });
  }
  const expected = computeDelegationGrantFingerprint(omitKeys(value, ["recordFingerprint"]));
  if (value.recordFingerprint !== expected) {
    context.addIssue({ code: "custom", message: "delegation recordFingerprint mismatch" });
  }
});
export type DelegationGrantV1 = z.infer<typeof DelegationGrantV1Schema>;

export const M06_AUTH_TRANSITION_TARGET_KINDS = [
  "INVITATION",
  "ROLE_ASSIGNMENT",
  "DELEGATION",
] as const;
export const M06AuthTransitionTargetKindSchema = z.enum(M06_AUTH_TRANSITION_TARGET_KINDS);
export type M06AuthTransitionTargetKind = z.infer<typeof M06AuthTransitionTargetKindSchema>;

export const M06_AUTH_TRANSITION_KINDS = ["CONSUMED", "REVOKED"] as const;
export const M06AuthTransitionKindSchema = z.enum(M06_AUTH_TRANSITION_KINDS);
export type M06AuthTransitionKind = z.infer<typeof M06AuthTransitionKindSchema>;

export function computeAuthTransitionFingerprint(
  transition: Omit<AuthTransitionV1, "recordFingerprint">,
): string {
  return fingerprintM06(transition);
}

export const AuthTransitionV1Schema = strictObject({
  schemaVersion: z.literal("M06_AUTH_TRANSITION_V1"),
  transitionId: M06AuthTransitionIdSchema,
  targetKind: M06AuthTransitionTargetKindSchema,
  targetId: z.union([M06InvitationIdSchema, M06RoleAssignmentIdSchema, M06DelegationIdSchema]),
  transitionKind: M06AuthTransitionKindSchema,
  reason: M06OverrideNoteSchema,
  actorPrincipalIdOrSystem: M06ActorOrSystemSchema,
  relatedReviewIdOrNull: M06ReviewIdSchema.nullable(),
  relatedSnapshotIdOrNull: M06PublicationSnapshotIdSchema.nullable(),
  occurredAt: M06TimestampSchema,
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  if (value.targetKind === "INVITATION" && !value.targetId.startsWith("inv_")) {
    context.addIssue({ code: "custom", message: "INVITATION transition requires inv_ targetId" });
  }
  if (value.targetKind === "ROLE_ASSIGNMENT") {
    if (!value.targetId.startsWith("ras_")) {
      context.addIssue({
        code: "custom",
        message: "ROLE_ASSIGNMENT transition requires ras_ targetId",
      });
    }
    if (value.transitionKind !== "REVOKED") {
      context.addIssue({
        code: "custom",
        message: "ROLE_ASSIGNMENT transition may only be REVOKED",
      });
    }
  }
  if (value.targetKind === "DELEGATION" && !value.targetId.startsWith("del_")) {
    context.addIssue({ code: "custom", message: "DELEGATION transition requires del_ targetId" });
  }
  const expected = computeAuthTransitionFingerprint(omitKeys(value, ["recordFingerprint"]));
  if (value.recordFingerprint !== expected) {
    context.addIssue({ code: "custom", message: "auth transition recordFingerprint mismatch" });
  }
});
export type AuthTransitionV1 = z.infer<typeof AuthTransitionV1Schema>;

export const M06_SESSION_REVOKE_REASONS = [
  "LOGOUT",
  "PRINCIPAL_DISABLED",
  "ROLE_CHANGED",
  "INVITATION_REVOKED",
  "IDLE_EXPIRED",
  "ABSOLUTE_EXPIRED",
  "ADMIN_REVOKED",
] as const;
export const M06SessionRevokeReasonSchema = z.enum(M06_SESSION_REVOKE_REASONS);
export type M06SessionRevokeReason = z.infer<typeof M06SessionRevokeReasonSchema>;

export const SessionRecordV1Schema = strictObject({
  schemaVersion: z.literal("M06_SESSION_V1"),
  sessionId: M06SessionIdSchema,
  principalId: M06PrincipalIdSchema,
  sessionTokenSha256: M06Sha256Schema,
  csrfTokenSha256: M06Sha256Schema,
  roleAssignmentsVersion: M06PositiveIntSchema,
  authTime: M06TimestampSchema,
  expiresAt: M06TimestampSchema,
  lastSeenAt: M06TimestampSchema,
  assurance: M06AssuranceV1Schema,
  sessionVersion: M06PositiveIntSchema,
  revokedAtOrNull: M06TimestampSchema.nullable(),
  revokedReasonOrNull: M06SessionRevokeReasonSchema.nullable(),
}).superRefine((value, context) => {
  const maxLifetimeMs = M06_LIMITS.sessionMaxHours * 60 * 60 * 1000;
  const lifetimeMs = Date.parse(value.expiresAt) - Date.parse(value.authTime);
  if (lifetimeMs <= 0 || lifetimeMs > maxLifetimeMs) {
    context.addIssue({
      code: "custom",
      message: "session lifetime must be positive and at most 8 hours",
    });
  }
  if ((value.revokedAtOrNull === null) !== (value.revokedReasonOrNull === null)) {
    context.addIssue({
      code: "custom",
      message: "revokedAtOrNull and revokedReasonOrNull must match presence",
    });
  }
});
export type SessionRecordV1 = z.infer<typeof SessionRecordV1Schema>;

export const M06ReturnTargetSchema = z
  .string()
  .regex(/^(?:\/|\/internal\/editorial-reviews\/rev_[a-f0-9]{32})$/u);
export type M06ReturnTarget = z.infer<typeof M06ReturnTargetSchema>;

export const PreAuthTransactionV1Schema = strictObject({
  schemaVersion: z.literal("M06_PREAUTH_TRANSACTION_V1"),
  transactionId: M06OidcTransactionIdSchema,
  kind: z.enum(["OIDC_LOGIN", "BOOTSTRAP_CONFIRM"]),
  stateHash: M06Sha256Schema,
  nonceHash: M06Sha256Schema,
  pkceVerifierHashOrNull: M06Sha256Schema.nullable(),
  sealedPkceVerifierOrNull: boundedSafeScalarString(1, 4096).nullable(),
  bootstrapCsrfHashOrNull: M06Sha256Schema.nullable(),
  verifiedSubjectOrNull: M06SubjectSchema.nullable(),
  verifiedAssuranceOrNull: M06AssuranceV1Schema.nullable(),
  issuer: M06IssuerSchema,
  returnTarget: M06ReturnTargetSchema,
  createdAt: M06TimestampSchema,
  expiresAt: M06TimestampSchema,
  consumedAtOrNull: M06TimestampSchema.nullable(),
}).superRefine((value, context) => {
  const ttlMs = Date.parse(value.expiresAt) - Date.parse(value.createdAt);
  if (ttlMs <= 0 || ttlMs > M06_LIMITS.preAuthTtlSeconds * 1000) {
    context.addIssue({
      code: "custom",
      message: "pre-auth transaction TTL must be positive and at most 300 seconds",
    });
  }
  if (value.kind === "OIDC_LOGIN") {
    if (
      value.pkceVerifierHashOrNull === null ||
      value.sealedPkceVerifierOrNull === null ||
      value.bootstrapCsrfHashOrNull !== null
    ) {
      context.addIssue({
        code: "custom",
        message:
          "OIDC_LOGIN pre-auth transaction requires PKCE verifier and forbids bootstrap CSRF",
      });
    }
  } else if (
    value.bootstrapCsrfHashOrNull === null ||
    value.verifiedSubjectOrNull === null ||
    value.verifiedAssuranceOrNull === null ||
    value.pkceVerifierHashOrNull !== null ||
    value.sealedPkceVerifierOrNull !== null
  ) {
    context.addIssue({
      code: "custom",
      message:
        "BOOTSTRAP_CONFIRM pre-auth transaction requires bootstrap CSRF and verified subject/assurance",
    });
  }
});
export type PreAuthTransactionV1 = z.infer<typeof PreAuthTransactionV1Schema>;
