import {
  M06_CAPABILITIES,
  M06_LIMITS,
  M06_PRIVILEGED_MFA_CAPABILITIES,
  M06_ROLES,
  type AuthenticatedPrincipalV1,
  type AuthTransitionV1,
  type DelegationGrantV1,
  type InvitationGrantV1,
  type M06AssuranceV1,
  type M06AuthorizationErrorCode,
  type M06Capability,
  type M06DelegationKind,
  type M06PublicationStatus,
  type M06ReviewState,
  type M06Role,
  type M06SoftBlockerCode,
  type RoleAssignmentV1,
} from "@ai-ark/contracts";

export type M06RoleCapabilityGrantKind =
  | "ALLOW"
  | "ASSIGNED_RESOURCE"
  | "ASSIGNED_RESOURCE_APPROVED_ONLY"
  | "CONDITIONAL_DELEGATION"
  | "GLOBAL_ONLY"
  | "DENY";

export type M06RoleCapabilityMatrixV1 = Readonly<
  Record<M06Role, Readonly<Record<M06Capability, M06RoleCapabilityGrantKind>>>
>;

/**
 * Exact closed 5x11 RBAC matrix from M06_SPEC.md §4.2.
 */
export const M06_ROLE_CAPABILITIES: M06RoleCapabilityMatrixV1 = Object.freeze({
  ADMIN: Object.freeze({
    REVIEW_READ: "ALLOW",
    EVIDENCE_SUMMARY_READ: "ALLOW",
    SOURCE_TEXT_READ: "ALLOW",
    RESTRICTED_EVIDENCE_READ: "ALLOW",
    NONTECHNICAL_FIELD_DECIDE: "ALLOW",
    TECHNICAL_FIELD_DECIDE: "ALLOW",
    REVIEW_REJECT: "ALLOW",
    APPROVE_INTERNAL: "ALLOW",
    OVERRIDE_SOFT_BLOCKER: "ALLOW",
    HIDE_OR_REVOKE: "ALLOW",
    ROLE_MANAGE: "GLOBAL_ONLY",
  }),
  EDITOR: Object.freeze({
    REVIEW_READ: "ASSIGNED_RESOURCE",
    EVIDENCE_SUMMARY_READ: "ASSIGNED_RESOURCE",
    SOURCE_TEXT_READ: "ASSIGNED_RESOURCE",
    RESTRICTED_EVIDENCE_READ: "DENY",
    NONTECHNICAL_FIELD_DECIDE: "ASSIGNED_RESOURCE",
    TECHNICAL_FIELD_DECIDE: "ASSIGNED_RESOURCE",
    REVIEW_REJECT: "ASSIGNED_RESOURCE",
    APPROVE_INTERNAL: "ASSIGNED_RESOURCE",
    OVERRIDE_SOFT_BLOCKER: "DENY",
    HIDE_OR_REVOKE: "ASSIGNED_RESOURCE",
    ROLE_MANAGE: "DENY",
  }),
  TECHNICAL_REVIEWER: Object.freeze({
    REVIEW_READ: "ASSIGNED_RESOURCE",
    EVIDENCE_SUMMARY_READ: "ASSIGNED_RESOURCE",
    SOURCE_TEXT_READ: "ASSIGNED_RESOURCE",
    RESTRICTED_EVIDENCE_READ: "ASSIGNED_RESOURCE",
    NONTECHNICAL_FIELD_DECIDE: "DENY",
    TECHNICAL_FIELD_DECIDE: "ASSIGNED_RESOURCE",
    REVIEW_REJECT: "ASSIGNED_RESOURCE",
    APPROVE_INTERNAL: "CONDITIONAL_DELEGATION",
    OVERRIDE_SOFT_BLOCKER: "CONDITIONAL_DELEGATION",
    HIDE_OR_REVOKE: "DENY",
    ROLE_MANAGE: "DENY",
  }),
  VALIDATION_RESEARCHER: Object.freeze({
    REVIEW_READ: "ASSIGNED_RESOURCE_APPROVED_ONLY",
    EVIDENCE_SUMMARY_READ: "ASSIGNED_RESOURCE_APPROVED_ONLY",
    SOURCE_TEXT_READ: "DENY",
    RESTRICTED_EVIDENCE_READ: "DENY",
    NONTECHNICAL_FIELD_DECIDE: "DENY",
    TECHNICAL_FIELD_DECIDE: "DENY",
    REVIEW_REJECT: "DENY",
    APPROVE_INTERNAL: "DENY",
    OVERRIDE_SOFT_BLOCKER: "DENY",
    HIDE_OR_REVOKE: "DENY",
    ROLE_MANAGE: "DENY",
  }),
  VIEWER: Object.freeze({
    REVIEW_READ: "ASSIGNED_RESOURCE_APPROVED_ONLY",
    EVIDENCE_SUMMARY_READ: "DENY",
    SOURCE_TEXT_READ: "DENY",
    RESTRICTED_EVIDENCE_READ: "DENY",
    NONTECHNICAL_FIELD_DECIDE: "DENY",
    TECHNICAL_FIELD_DECIDE: "DENY",
    REVIEW_REJECT: "DENY",
    APPROVE_INTERNAL: "DENY",
    OVERRIDE_SOFT_BLOCKER: "DENY",
    HIDE_OR_REVOKE: "DENY",
    ROLE_MANAGE: "DENY",
  }),
});

const privilegedMfaCapabilitySet: ReadonlySet<M06Capability> = new Set(
  M06_PRIVILEGED_MFA_CAPABILITIES,
);

export function isPrivilegedMfaCapability(capability: M06Capability): boolean {
  return privilegedMfaCapabilitySet.has(capability);
}

export function isMfaAssuranceFresh(
  assurance: M06AssuranceV1,
  now: Date,
  maxAgeMinutes: number = M06_LIMITS.mfaFreshnessMinutes,
): boolean {
  if (assurance.level !== "MFA" || assurance.mfaVerifiedAtOrNull === null) {
    return false;
  }
  if (assurance.acrOrNull === null && assurance.amr.length === 0) {
    return false;
  }
  const verifiedMs = Date.parse(assurance.mfaVerifiedAtOrNull);
  const nowMs = now.getTime();
  if (!Number.isFinite(verifiedMs) || !Number.isFinite(nowMs)) {
    return false;
  }
  const ageMs = nowMs - verifiedMs;
  return ageMs >= 0 && ageMs <= maxAgeMinutes * 60 * 1000;
}

export function getActiveRoleAssignments(
  assignments: readonly RoleAssignmentV1[],
  transitions: readonly AuthTransitionV1[],
): readonly RoleAssignmentV1[] {
  const revokedIds = new Set<string>();
  for (const transition of transitions) {
    if (transition.targetKind === "ROLE_ASSIGNMENT" && transition.transitionKind === "REVOKED") {
      revokedIds.add(transition.targetId);
    }
  }
  return assignments.filter((assignment) => !revokedIds.has(assignment.assignmentId));
}

export type M06GrantStatusV1 =
  { readonly status: "ACTIVE" } | { readonly status: "REVOKED" | "CONSUMED" | "EXPIRED" };

export function evaluateInvitationStatus(
  invitation: InvitationGrantV1,
  transitions: readonly AuthTransitionV1[],
  now: Date,
): M06GrantStatusV1 {
  for (const transition of transitions) {
    if (transition.targetKind === "INVITATION" && transition.targetId === invitation.invitationId) {
      if (transition.transitionKind === "REVOKED") {
        return { status: "REVOKED" };
      }
      return { status: "CONSUMED" };
    }
  }
  if (Date.parse(invitation.expiresAt) <= now.getTime()) {
    return { status: "EXPIRED" };
  }
  return { status: "ACTIVE" };
}

export function evaluateDelegationStatus(
  delegation: DelegationGrantV1,
  transitions: readonly AuthTransitionV1[],
  now: Date,
): M06GrantStatusV1 {
  for (const transition of transitions) {
    if (transition.targetKind === "DELEGATION" && transition.targetId === delegation.delegationId) {
      if (transition.transitionKind === "REVOKED") {
        return { status: "REVOKED" };
      }
      return { status: "CONSUMED" };
    }
  }
  const grantedMs = Date.parse(delegation.grantedAt);
  const expiresMs = Date.parse(delegation.expiresAt);
  const maxTtlMs = M06_LIMITS.maxDelegationHours * 60 * 60 * 1000;
  if (
    !Number.isFinite(grantedMs) ||
    !Number.isFinite(expiresMs) ||
    expiresMs - grantedMs <= 0 ||
    expiresMs - grantedMs > maxTtlMs ||
    expiresMs <= now.getTime()
  ) {
    return { status: "EXPIRED" };
  }
  return { status: "ACTIVE" };
}

export interface M06AuthorizationInputV1 {
  readonly principal: AuthenticatedPrincipalV1;
  readonly activeRoles: readonly RoleAssignmentV1[];
  readonly activeDelegations?: readonly DelegationGrantV1[];
  readonly delegationTransitions?: readonly AuthTransitionV1[];
  readonly requiredCapability: M06Capability;
  readonly resourceIdentityIdOrNull: string | null;
  readonly reviewIdOrNull?: string | null;
  readonly reviewStateOrNull?: M06ReviewState | null;
  readonly publicationStatusOrNull?: M06PublicationStatus | null;
  readonly softBlockerCodeOrNull?: M06SoftBlockerCode | null;
  readonly delegationIdOrNull?: string | null;
  readonly hasPriorMaterialDecisionOrOverride?: boolean;
  readonly isNontechnicalFieldsCompleteByEditor?: boolean;
  readonly granterActiveGlobalAdminPrincipalIds?: ReadonlySet<string>;
  readonly now: Date;
}

export type M06AuthorizationDenialCodeV1 = M06AuthorizationErrorCode | "MFA_ASSURANCE_REQUIRED";

export type M06AuthorizationDecisionV1 =
  | {
      readonly allowed: true;
      readonly grantedVia: "ROLE" | "DELEGATION";
      readonly matchedRole: M06Role;
      readonly matchedAssignmentId: string;
      readonly matchedDelegationOrNull: DelegationGrantV1 | null;
    }
  | {
      readonly allowed: false;
      readonly code: M06AuthorizationDenialCodeV1;
    };

function roleMatchesResource(assignment: RoleAssignmentV1, resourceIdentityId: string): boolean {
  if (assignment.scopeKind === "GLOBAL") {
    return true;
  }
  return assignment.resourceIdentityIdOrNull === resourceIdentityId;
}

function isApprovedObjectState(
  reviewStateOrNull: M06ReviewState | null | undefined,
  publicationStatusOrNull: M06PublicationStatus | null | undefined,
): boolean {
  if (publicationStatusOrNull !== "INTERNAL_APPROVED") {
    return false;
  }
  if (reviewStateOrNull !== undefined && reviewStateOrNull !== null) {
    return reviewStateOrNull === "APPROVED";
  }
  return true;
}

function isCommandStateAllowed(
  capability: M06Capability,
  reviewStateOrNull: M06ReviewState | null | undefined,
  publicationStatusOrNull: M06PublicationStatus | null | undefined,
): boolean {
  switch (capability) {
    case "NONTECHNICAL_FIELD_DECIDE":
    case "TECHNICAL_FIELD_DECIDE":
      return (
        reviewStateOrNull === undefined ||
        reviewStateOrNull === null ||
        reviewStateOrNull === "OPEN"
      );
    case "REVIEW_REJECT":
    case "OVERRIDE_SOFT_BLOCKER":
      return (
        reviewStateOrNull === undefined ||
        reviewStateOrNull === null ||
        reviewStateOrNull === "OPEN" ||
        reviewStateOrNull === "READY_FOR_APPROVAL"
      );
    case "APPROVE_INTERNAL":
      return (
        reviewStateOrNull === undefined ||
        reviewStateOrNull === null ||
        reviewStateOrNull === "READY_FOR_APPROVAL"
      );
    case "HIDE_OR_REVOKE":
      return (
        publicationStatusOrNull === undefined ||
        publicationStatusOrNull === null ||
        publicationStatusOrNull === "INTERNAL_APPROVED"
      );
    default:
      return true;
  }
}

export function evaluateAuthorization(input: M06AuthorizationInputV1): M06AuthorizationDecisionV1 {
  const principalRoles = input.activeRoles.filter(
    (assignment) => assignment.principalId === input.principal.principalId,
  );

  // ROLE_MANAGE is global ADMIN only + fresh MFA.
  if (input.requiredCapability === "ROLE_MANAGE") {
    const globalAdmin = principalRoles.find(
      (assignment) => assignment.role === "ADMIN" && assignment.scopeKind === "GLOBAL",
    );
    if (globalAdmin === undefined) {
      return { allowed: false, code: "ROLE_NOT_AUTHORIZED" };
    }
    if (!isMfaAssuranceFresh(input.principal.assurance, input.now)) {
      return { allowed: false, code: "MFA_ASSURANCE_REQUIRED" };
    }
    return {
      allowed: true,
      grantedVia: "ROLE",
      matchedRole: "ADMIN",
      matchedAssignmentId: globalAdmin.assignmentId,
      matchedDelegationOrNull: null,
    };
  }

  // All non-ROLE_MANAGE capabilities require a resolved single resourceIdentityId.
  const resourceId = input.resourceIdentityIdOrNull;
  if (resourceId === null || resourceId.length === 0) {
    return { allowed: false, code: "OBJECT_NOT_AUTHORIZED" };
  }

  // Check whether any active role held by this principal anywhere can grant this capability.
  const capableRolesAnywhere = principalRoles.filter(
    (assignment) => M06_ROLE_CAPABILITIES[assignment.role][input.requiredCapability] !== "DENY",
  );
  if (capableRolesAnywhere.length === 0) {
    return { allowed: false, code: "ROLE_NOT_AUTHORIZED" };
  }

  // Filter to roles whose scope matches this resourceIdentityId.
  const matchingCapableRoles = capableRolesAnywhere.filter((assignment) =>
    roleMatchesResource(assignment, resourceId),
  );
  if (matchingCapableRoles.length === 0) {
    return { allowed: false, code: "OBJECT_NOT_AUTHORIZED" };
  }

  // Union of assignments picks the strongest applicable grant kind.
  const directRole = matchingCapableRoles.find((assignment) => {
    const grant = M06_ROLE_CAPABILITIES[assignment.role][input.requiredCapability];
    return grant === "ALLOW" || grant === "ASSIGNED_RESOURCE";
  });

  const approvedOnlyRole = matchingCapableRoles.find(
    (assignment) =>
      M06_ROLE_CAPABILITIES[assignment.role][input.requiredCapability] ===
      "ASSIGNED_RESOURCE_APPROVED_ONLY",
  );

  const conditionalRole = matchingCapableRoles.find(
    (assignment) =>
      M06_ROLE_CAPABILITIES[assignment.role][input.requiredCapability] === "CONDITIONAL_DELEGATION",
  );

  // State check for approved-only read roles when no direct role covers the capability.
  if (directRole === undefined && approvedOnlyRole !== undefined) {
    if (!isApprovedObjectState(input.reviewStateOrNull, input.publicationStatusOrNull)) {
      return { allowed: false, code: "STATE_NOT_AUTHORIZED" };
    }
    return {
      allowed: true,
      grantedVia: "ROLE",
      matchedRole: approvedOnlyRole.role,
      matchedAssignmentId: approvedOnlyRole.assignmentId,
      matchedDelegationOrNull: null,
    };
  }

  // State authorization for review/publication commands.
  if (
    !isCommandStateAllowed(
      input.requiredCapability,
      input.reviewStateOrNull,
      input.publicationStatusOrNull,
    )
  ) {
    return { allowed: false, code: "STATE_NOT_AUTHORIZED" };
  }

  // Privileged commands require fresh MFA (<= 15 min).
  if (
    isPrivilegedMfaCapability(input.requiredCapability) &&
    !isMfaAssuranceFresh(input.principal.assurance, input.now)
  ) {
    return { allowed: false, code: "MFA_ASSURANCE_REQUIRED" };
  }

  // Two-person Separation of Duties on approval.
  if (
    input.requiredCapability === "APPROVE_INTERNAL" &&
    input.hasPriorMaterialDecisionOrOverride === true
  ) {
    return { allowed: false, code: "SEPARATION_OF_DUTIES_REQUIRED" };
  }

  // Direct role grant (ADMIN or EDITOR for APPROVE_INTERNAL/HIDE_OR_REVOKE, etc.).
  if (directRole !== undefined) {
    return {
      allowed: true,
      grantedVia: "ROLE",
      matchedRole: directRole.role,
      matchedAssignmentId: directRole.assignmentId,
      matchedDelegationOrNull: null,
    };
  }

  // Conditional TECHNICAL_REVIEWER delegation path.
  if (conditionalRole === undefined) {
    return { allowed: false, code: "ROLE_NOT_AUTHORIZED" };
  }

  const requiredDelegationKind: M06DelegationKind =
    input.requiredCapability === "APPROVE_INTERNAL"
      ? "TECHNICAL_APPROVAL_DELEGATION"
      : "SOFT_BLOCKER_OVERRIDE_DELEGATION";

  const reviewId = input.reviewIdOrNull ?? null;
  if (reviewId === null || reviewId.length === 0) {
    return { allowed: false, code: "DELEGATION_REQUIRED" };
  }
  if (
    requiredDelegationKind === "SOFT_BLOCKER_OVERRIDE_DELEGATION" &&
    (input.softBlockerCodeOrNull === null || input.softBlockerCodeOrNull === undefined)
  ) {
    return { allowed: false, code: "DELEGATION_REQUIRED" };
  }

  const transitions = input.delegationTransitions ?? [];
  const scopeMatchingDelegations = (input.activeDelegations ?? []).filter((delegation) => {
    if (delegation.principalId !== input.principal.principalId) {
      return false;
    }
    if (delegation.delegationKind !== requiredDelegationKind) {
      return false;
    }
    if (delegation.resourceIdentityId !== resourceId) {
      return false;
    }
    if (delegation.reviewId !== reviewId) {
      return false;
    }
    // Never self-granted.
    if (delegation.grantedByPrincipalId === input.principal.principalId) {
      return false;
    }
    // Must be granted by a different global ADMIN when admin roster is supplied.
    if (
      input.granterActiveGlobalAdminPrincipalIds !== undefined &&
      !input.granterActiveGlobalAdminPrincipalIds.has(delegation.grantedByPrincipalId)
    ) {
      return false;
    }
    if (
      input.delegationIdOrNull !== undefined &&
      input.delegationIdOrNull !== null &&
      delegation.delegationId !== input.delegationIdOrNull
    ) {
      return false;
    }
    if (requiredDelegationKind === "SOFT_BLOCKER_OVERRIDE_DELEGATION") {
      return delegation.blockerCodeOrNull === input.softBlockerCodeOrNull;
    }
    return delegation.blockerCodeOrNull === null;
  });

  let sawExpired = false;
  const activeMatches: DelegationGrantV1[] = [];
  for (const delegation of scopeMatchingDelegations) {
    const status = evaluateDelegationStatus(delegation, transitions, input.now);
    if (status.status === "ACTIVE") {
      activeMatches.push(delegation);
    } else if (status.status === "EXPIRED") {
      sawExpired = true;
    }
  }

  activeMatches.sort((left, right) => left.delegationId.localeCompare(right.delegationId));
  const selectedDelegation = activeMatches[0];
  if (selectedDelegation === undefined) {
    return { allowed: false, code: sawExpired ? "DELEGATION_EXPIRED" : "DELEGATION_REQUIRED" };
  }

  // Conditional TECHNICAL_REVIEWER approval additionally requires completed effective Editor
  // decisions on every nontechnical material field (§4.2).
  if (
    requiredDelegationKind === "TECHNICAL_APPROVAL_DELEGATION" &&
    input.isNontechnicalFieldsCompleteByEditor !== true
  ) {
    return { allowed: false, code: "STATE_NOT_AUTHORIZED" };
  }

  return {
    allowed: true,
    grantedVia: "DELEGATION",
    matchedRole: conditionalRole.role,
    matchedAssignmentId: conditionalRole.assignmentId,
    matchedDelegationOrNull: selectedDelegation,
  };
}

export function computeEffectiveCapabilitiesForResource(input: {
  readonly principal: AuthenticatedPrincipalV1;
  readonly activeRoles: readonly RoleAssignmentV1[];
  readonly activeDelegations?: readonly DelegationGrantV1[];
  readonly delegationTransitions?: readonly AuthTransitionV1[];
  readonly resourceIdentityIdOrNull: string | null;
  readonly reviewIdOrNull?: string | null;
  readonly reviewStateOrNull?: M06ReviewState | null;
  readonly publicationStatusOrNull?: M06PublicationStatus | null;
  readonly hasPriorMaterialDecisionOrOverride?: boolean;
  readonly isNontechnicalFieldsCompleteByEditor?: boolean;
  readonly granterActiveGlobalAdminPrincipalIds?: ReadonlySet<string>;
  readonly now: Date;
}): ReadonlySet<M06Capability> {
  const granted = new Set<M06Capability>();
  for (const capability of M06_CAPABILITIES) {
    const authInput: M06AuthorizationInputV1 = {
      principal: input.principal,
      activeRoles: input.activeRoles,
      requiredCapability: capability,
      resourceIdentityIdOrNull: input.resourceIdentityIdOrNull,
      now: input.now,
      ...(input.activeDelegations !== undefined
        ? { activeDelegations: input.activeDelegations }
        : {}),
      ...(input.delegationTransitions !== undefined
        ? { delegationTransitions: input.delegationTransitions }
        : {}),
      ...(input.reviewIdOrNull !== undefined ? { reviewIdOrNull: input.reviewIdOrNull } : {}),
      ...(input.reviewStateOrNull !== undefined
        ? { reviewStateOrNull: input.reviewStateOrNull }
        : {}),
      ...(input.publicationStatusOrNull !== undefined
        ? { publicationStatusOrNull: input.publicationStatusOrNull }
        : {}),
      ...(input.hasPriorMaterialDecisionOrOverride !== undefined
        ? { hasPriorMaterialDecisionOrOverride: input.hasPriorMaterialDecisionOrOverride }
        : {}),
      ...(input.isNontechnicalFieldsCompleteByEditor !== undefined
        ? { isNontechnicalFieldsCompleteByEditor: input.isNontechnicalFieldsCompleteByEditor }
        : {}),
      ...(input.granterActiveGlobalAdminPrincipalIds !== undefined
        ? { granterActiveGlobalAdminPrincipalIds: input.granterActiveGlobalAdminPrincipalIds }
        : {}),
    };
    const decision = evaluateAuthorization(authInput);
    if (decision.allowed) {
      granted.add(capability);
    }
  }
  return granted;
}

export function listAllM06Roles(): readonly M06Role[] {
  return M06_ROLES;
}

export function listAllM06Capabilities(): readonly M06Capability[] {
  return M06_CAPABILITIES;
}
