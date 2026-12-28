import { createHash } from "node:crypto";

import {
  canonicalJsonM03,
  M06_ADDITIONAL_AUDIT_EVENT_TYPES,
  M06_AUDIT_EVENT_TYPES,
  M06_GLOBAL_AUTH_SCOPE_ID,
  M06_REQUIRED_AUDIT_EVENT_TYPES,
  omitKeys,
  type AuditChainHeadV1,
  type AuditEventV1,
  type M06AuditEventType,
  type M06AuditSafeMetadataByEventType,
  type M06AuditScopeKind,
  type M06AuditSubjectType,
  type M06SerializableTxContextV1,
} from "@ai-ark/contracts";
import { describe, expect, it } from "vitest";

import {
  appendAuditEventsTransactionalV1,
  assertSafeAuditMetadata,
  assertValidAuditChainV1,
  AuditValidationError,
  buildAuditEventV1,
  buildMultiScopeAuditEventsV1,
  compareAuditScopeKeysV1,
  createEmptyAuditChainHeadV1,
  InMemoryM06AuditStoreV1,
  sortAndDedupeAuditScopeKeysV1,
  validateAuditScopeKeyV1,
  verifyAuditChainV1,
} from "./index.js";

const HEX_32_A = "a".repeat(32);
const HEX_32_B = "b".repeat(32);
const HEX_64_1 = "1".repeat(64);
const HEX_64_2 = "2".repeat(64);
const HEX_64_3 = "3".repeat(64);
const HEX_64_4 = "4".repeat(64);

const PRINCIPAL_A = `pri_${HEX_32_A}`;
const PRINCIPAL_B = `pri_${HEX_32_B}`;
const SESSION_A = `ses_${HEX_32_A}`;
const REQUEST_A = `req_${HEX_32_A}`;
const REQUEST_B = `req_${HEX_32_B}`;
const INVITATION_A = `inv_${HEX_32_A}`;
const ASSIGNMENT_A = `ras_${HEX_32_A}`;
const DELEGATION_A = `del_${HEX_32_A}`;
const AUTH_TRANSITION_A = `atr_${HEX_32_A}`;
const OIDC_TX_A = `otx_${HEX_32_A}`;
const REVIEW_A = `rev_${HEX_32_A}`;
const DECISION_1 = `dec_${HEX_32_A}`;
const DECISION_2 = `dec_${HEX_32_B}`;
const NOTE_A = `not_${HEX_32_A}`;
const BLOCKER_1 = `blk_${HEX_32_A}`;
const BLOCKER_2 = `blk_${HEX_32_B}`;
const OCCURRENCE_1 = `boc_${HEX_32_A}`;
const OVERRIDE_A = `ovr_${HEX_32_A}`;
const DRAFT_REV_A = `drv_${HEX_64_1}`;
const EVIDENCE_A = `evi_${HEX_64_1}`;
const PUB_SNAP_1 = `pub_${HEX_64_1}`;
const PUB_SNAP_2 = `pub_${HEX_64_2}`;
const PUB_TRANS_1 = `pst_${HEX_64_1}`;
const OUTBOX_EVT_1 = `evt_${HEX_64_1}`;
const RESOURCE_A = "res_alpha_001";
const RESOURCE_B = "res_beta_002";
const RESOURCE_VER_A = "rvi_alpha_001";
const SNAPSHOT_A = "snap_alpha_001";
const DOCUMENT_A = "doc_alpha_001";
const NOW_ISO = "2026-12-26T14:00:00.000Z";
const EXPIRES_ISO = "2026-12-26T22:00:00.000Z";

function sha256Canonical(value: unknown): string {
  return createHash("sha256").update(canonicalJsonM03(value), "utf8").digest("hex");
}

function makeTx(dbNowIso = NOW_ISO): M06SerializableTxContextV1 {
  return { txId: "tx_audit_unit_1", attempt: 1, dbNowIso };
}

interface EventFixture<T extends M06AuditEventType = M06AuditEventType> {
  readonly scopeKind: M06AuditScopeKind;
  readonly scopeId: string;
  readonly actorPrincipalIdOrSystem: string;
  readonly sessionIdOrNull: string | null;
  readonly subjectType: M06AuditSubjectType;
  readonly subjectId: string;
  readonly safeMetadata: M06AuditSafeMetadataByEventType[T];
}

const ALL_27_FIXTURES: { readonly [K in M06AuditEventType]: EventFixture<K> } = {
  BOOTSTRAP_COMPLETED: {
    scopeKind: "GLOBAL_AUTH",
    scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
    actorPrincipalIdOrSystem: "SYSTEM",
    sessionIdOrNull: null,
    subjectType: "GLOBAL_AUTH",
    subjectId: M06_GLOBAL_AUTH_SCOPE_ID,
    safeMetadata: {
      authSetVersion: 1,
      principalId: PRINCIPAL_A,
      invitationId: INVITATION_A,
      assignmentId: ASSIGNMENT_A,
      roleAssignmentsVersion: 1,
    },
  },
  AUTHENTICATION_DENIED: {
    scopeKind: "GLOBAL_AUTH",
    scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
    actorPrincipalIdOrSystem: "SYSTEM",
    sessionIdOrNull: null,
    subjectType: "GLOBAL_AUTH",
    subjectId: M06_GLOBAL_AUTH_SCOPE_ID,
    safeMetadata: {
      errorCode: "AUTH_INVALID",
      routeKey: "GET /auth/oidc/callback",
      requestFingerprint: HEX_64_1,
      transactionIdOrNull: OIDC_TX_A,
    },
  },
  SESSION_AUTHENTICATED: {
    scopeKind: "PRINCIPAL",
    scopeId: PRINCIPAL_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "SESSION",
    subjectId: SESSION_A,
    safeMetadata: {
      sessionId: SESSION_A,
      principalId: PRINCIPAL_A,
      roleAssignmentsVersion: 1,
      assuranceLevel: "MFA",
      isFirstSignIn: true,
    },
  },
  SESSION_REVOKED: {
    scopeKind: "PRINCIPAL",
    scopeId: PRINCIPAL_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "SESSION",
    subjectId: SESSION_A,
    safeMetadata: {
      sessionId: SESSION_A,
      principalId: PRINCIPAL_A,
      sessionVersion: 2,
      reasonCode: "LOGOUT",
    },
  },
  AUTHORIZATION_DENIED: {
    scopeKind: "PRINCIPAL",
    scopeId: PRINCIPAL_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "PRINCIPAL",
    subjectId: PRINCIPAL_A,
    safeMetadata: {
      errorCode: "ROLE_NOT_AUTHORIZED",
      commandOrQueryKind: "ApproveInternalPublication",
      requiredCapabilityOrNull: "APPROVE_INTERNAL",
      resourceIdentityIdOrNull: RESOURCE_A,
      reviewIdOrNull: REVIEW_A,
    },
  },
  REVIEW_OPENED: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "EDITORIAL_REVIEW",
    subjectId: REVIEW_A,
    safeMetadata: {
      reviewId: REVIEW_A,
      draftRevisionId: DRAFT_REV_A,
      draftRecordFingerprint: HEX_64_1,
      reviewSourceFingerprint: HEX_64_2,
      resourceIdentityId: RESOURCE_A,
      resourceVersionIdentityId: RESOURCE_VER_A,
      fieldRegistryFingerprint: HEX_64_3,
      recordVersion: 1,
    },
  },
  FIELD_DECISION_RECORDED: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "FIELD_DECISION",
    subjectId: DECISION_1,
    safeMetadata: {
      reviewId: REVIEW_A,
      fieldKey: "IDENTITY/canonical_skill_name/items[*].text",
      decisionId: DECISION_1,
      ordinal: 1,
      supersedesDecisionIdOrNull: null,
      decision: "ACCEPT",
      reasonCode: "SOURCE_CONFIRMED",
      decisionRecordFingerprint: HEX_64_1,
      reviewRecordVersion: 2,
      decisionSetVersion: 1,
    },
  },
  REVIEWER_NOTE_ADDED: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "REVIEWER_NOTE",
    subjectId: NOTE_A,
    safeMetadata: {
      reviewId: REVIEW_A,
      noteId: NOTE_A,
      scopeFieldKeyOrNull: "IDENTITY/canonical_skill_name/items[*].text",
      scopeBlockerIdOrNull: null,
      noteRecordFingerprint: HEX_64_1,
      reviewRecordVersion: 3,
      noteSetVersion: 1,
    },
  },
  BLOCKER_OPENED: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "REVIEW_BLOCKER",
    subjectId: BLOCKER_1,
    safeMetadata: {
      reviewId: REVIEW_A,
      blockerRecordId: BLOCKER_1,
      occurrenceId: OCCURRENCE_1,
      blockerCode: "ADVISORY_ACQUISITION_WARNING",
      occurrenceOrdinal: 1,
      transitionOrdinal: 1,
      supersedesOccurrenceIdOrNull: null,
      conditionFingerprint: HEX_64_1,
      blockerSetVersion: 1,
    },
  },
  BLOCKER_RESOLVED: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "REVIEW_BLOCKER",
    subjectId: BLOCKER_2,
    safeMetadata: {
      reviewId: REVIEW_A,
      blockerRecordId: BLOCKER_2,
      occurrenceId: OCCURRENCE_1,
      blockerCode: "ADVISORY_ACQUISITION_WARNING",
      occurrenceOrdinal: 1,
      transitionOrdinal: 2,
      priorBlockerRecordId: BLOCKER_1,
      conditionFingerprint: HEX_64_1,
      blockerSetVersion: 2,
    },
  },
  REVIEW_READY: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "EDITORIAL_REVIEW",
    subjectId: REVIEW_A,
    safeMetadata: {
      reviewId: REVIEW_A,
      recordVersion: 4,
      decisionSetVersion: 1,
      blockerSetVersion: 2,
      overrideSetVersion: 1,
    },
  },
  REVIEW_REJECTED: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "EDITORIAL_REVIEW",
    subjectId: REVIEW_A,
    safeMetadata: {
      reviewId: REVIEW_A,
      reasonCode: "REVIEW_REJECTED",
      recordVersion: 5,
    },
  },
  IDENTITY_RECONCILED: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "EDITORIAL_REVIEW",
    subjectId: REVIEW_A,
    safeMetadata: {
      reviewId: REVIEW_A,
      resourceIdentityId: RESOURCE_A,
      resourceVersionIdentityId: RESOURCE_VER_A,
      sourceSnapshotId: SNAPSHOT_A,
      outcome: "RECONCILED",
      blockerCodes: [],
      predecessorEpochOrNull: 7,
    },
  },
  PUBLICATION_APPROVED: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "PUBLICATION_SNAPSHOT",
    subjectId: PUB_SNAP_1,
    safeMetadata: {
      reviewId: REVIEW_A,
      publicationSnapshotId: PUB_SNAP_1,
      predecessorPublicationSnapshotIdOrNull: null,
      replacementKind: "INITIAL",
      transitionId: PUB_TRANS_1,
      outboxEventId: OUTBOX_EVT_1,
      pointerVersion: 2,
      contentFingerprint: HEX_64_1,
      provenanceFingerprint: HEX_64_2,
      privateProvenanceFingerprint: HEX_64_3,
      delegationIdOrNull: null,
    },
  },
  PUBLICATION_SUPERSEDED: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "PUBLICATION_SNAPSHOT",
    subjectId: PUB_SNAP_1,
    safeMetadata: {
      supersededSnapshotId: PUB_SNAP_1,
      successorSnapshotId: PUB_SNAP_2,
      transitionId: PUB_TRANS_1,
      reviewId: REVIEW_A,
      pointerVersion: 3,
    },
  },
  PUBLICATION_HIDDEN: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "PUBLICATION_SNAPSHOT",
    subjectId: PUB_SNAP_1,
    safeMetadata: {
      publicationSnapshotId: PUB_SNAP_1,
      transitionId: PUB_TRANS_1,
      reasonCode: "EDITORIAL_HIDE",
      outboxEventId: OUTBOX_EVT_1,
      pointerVersion: 4,
    },
  },
  PUBLICATION_REVOKED: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "PUBLICATION_SNAPSHOT",
    subjectId: PUB_SNAP_1,
    safeMetadata: {
      publicationSnapshotId: PUB_SNAP_1,
      transitionId: PUB_TRANS_1,
      reasonCode: "SAFETY_REVOKED",
      outboxEventId: OUTBOX_EVT_1,
      pointerVersion: 5,
    },
  },
  ROLE_ASSIGNED: {
    scopeKind: "GLOBAL_AUTH",
    scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "ROLE_ASSIGNMENT",
    subjectId: ASSIGNMENT_A,
    safeMetadata: {
      assignmentId: ASSIGNMENT_A,
      targetPrincipalId: PRINCIPAL_B,
      role: "EDITOR",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
      authSetVersion: 2,
      targetRoleAssignmentsVersion: 1,
    },
  },
  ROLE_REVOKED: {
    scopeKind: "GLOBAL_AUTH",
    scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "ROLE_ASSIGNMENT",
    subjectId: ASSIGNMENT_A,
    safeMetadata: {
      assignmentId: ASSIGNMENT_A,
      transitionId: AUTH_TRANSITION_A,
      targetPrincipalId: PRINCIPAL_B,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: RESOURCE_A,
      authSetVersion: 3,
      targetRoleAssignmentsVersion: 2,
    },
  },
  RESTRICTED_EVIDENCE_ACCESSED: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "SOURCE_EVIDENCE",
    subjectId: EVIDENCE_A,
    safeMetadata: {
      reviewId: REVIEW_A,
      resourceIdentityId: RESOURCE_A,
      sourceSnapshotId: SNAPSHOT_A,
      accessKind: "RESTRICTED_TECHNICAL_EVIDENCE",
      documentIdOrNull: DOCUMENT_A,
      evidenceItemIdOrNull: EVIDENCE_A,
      contentFingerprint: HEX_64_4,
      byteLength: 512,
    },
  },
  BLOCKER_SOFT_OVERRIDE_RECORDED: {
    scopeKind: "RESOURCE",
    scopeId: RESOURCE_A,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "BLOCKER_OVERRIDE",
    subjectId: OVERRIDE_A,
    safeMetadata: {
      reviewId: REVIEW_A,
      overrideId: OVERRIDE_A,
      blockerOccurrenceId: OCCURRENCE_1,
      openBlockerRecordId: BLOCKER_1,
      openBlockerRecordFingerprint: HEX_64_1,
      blockerCode: "ADVISORY_ACQUISITION_WARNING",
      reasonCode: "SOURCE_CONFIRMED",
      delegationIdOrNull: null,
      reviewRecordVersion: 3,
      blockerSetVersion: 1,
      overrideSetVersion: 1,
    },
  },
  INVITATION_CREATED: {
    scopeKind: "GLOBAL_AUTH",
    scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "INVITATION",
    subjectId: INVITATION_A,
    safeMetadata: {
      invitationId: INVITATION_A,
      authSetVersion: 2,
      expiresAt: EXPIRES_ISO,
      isBootstrap: false,
    },
  },
  INVITATION_CONSUMED: {
    scopeKind: "GLOBAL_AUTH",
    scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
    actorPrincipalIdOrSystem: PRINCIPAL_B,
    sessionIdOrNull: SESSION_A,
    subjectType: "INVITATION",
    subjectId: INVITATION_A,
    safeMetadata: {
      invitationId: INVITATION_A,
      transitionId: AUTH_TRANSITION_A,
      principalId: PRINCIPAL_B,
      authSetVersion: 3,
    },
  },
  INVITATION_REVOKED: {
    scopeKind: "GLOBAL_AUTH",
    scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "INVITATION",
    subjectId: INVITATION_A,
    safeMetadata: {
      invitationId: INVITATION_A,
      transitionId: AUTH_TRANSITION_A,
      authSetVersion: 4,
    },
  },
  DELEGATION_GRANTED: {
    scopeKind: "GLOBAL_AUTH",
    scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "DELEGATION",
    subjectId: DELEGATION_A,
    safeMetadata: {
      delegationId: DELEGATION_A,
      targetPrincipalId: PRINCIPAL_B,
      delegationKind: "SOFT_BLOCKER_OVERRIDE_DELEGATION",
      resourceIdentityId: RESOURCE_A,
      reviewId: REVIEW_A,
      blockerCodeOrNull: "ADVISORY_ACQUISITION_WARNING",
      expiresAt: EXPIRES_ISO,
      authSetVersion: 5,
    },
  },
  DELEGATION_CONSUMED: {
    scopeKind: "PRINCIPAL",
    scopeId: PRINCIPAL_B,
    actorPrincipalIdOrSystem: PRINCIPAL_B,
    sessionIdOrNull: SESSION_A,
    subjectType: "DELEGATION",
    subjectId: DELEGATION_A,
    safeMetadata: {
      delegationId: DELEGATION_A,
      transitionId: AUTH_TRANSITION_A,
      targetPrincipalId: PRINCIPAL_B,
      delegationKind: "TECHNICAL_APPROVAL_DELEGATION",
      resourceIdentityId: RESOURCE_A,
      reviewId: REVIEW_A,
      authSetVersion: 6,
    },
  },
  DELEGATION_REVOKED: {
    scopeKind: "GLOBAL_AUTH",
    scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
    actorPrincipalIdOrSystem: PRINCIPAL_A,
    sessionIdOrNull: SESSION_A,
    subjectType: "DELEGATION",
    subjectId: DELEGATION_A,
    safeMetadata: {
      delegationId: DELEGATION_A,
      transitionId: AUTH_TRANSITION_A,
      targetPrincipalId: PRINCIPAL_B,
      delegationKind: "TECHNICAL_APPROVAL_DELEGATION",
      resourceIdentityId: RESOURCE_A,
      reviewId: REVIEW_A,
      authSetVersion: 7,
    },
  },
};

function buildFixtureEvent<T extends M06AuditEventType>(
  eventType: T,
  head?: AuditChainHeadV1,
  requestId = REQUEST_A,
) {
  const fixture = ALL_27_FIXTURES[eventType];
  const resolvedHead = head ?? createEmptyAuditChainHeadV1(fixture.scopeKind, fixture.scopeId);
  return buildAuditEventV1({
    head: resolvedHead,
    eventType,
    actorPrincipalIdOrSystem: fixture.actorPrincipalIdOrSystem,
    sessionIdOrNull: fixture.sessionIdOrNull,
    requestId,
    subjectType: fixture.subjectType,
    subjectId: fixture.subjectId,
    occurredAt: NOW_ISO,
    safeMetadata: fixture.safeMetadata,
  });
}

describe("@ai-ark/audit", () => {
  describe("all 27 closed audit event types and exact canonical preimages", () => {
    it("enumerates exactly 20 required and 7 additional event types (27 total)", () => {
      expect(M06_REQUIRED_AUDIT_EVENT_TYPES).toHaveLength(20);
      expect(M06_ADDITIONAL_AUDIT_EVENT_TYPES).toHaveLength(7);
      expect(M06_AUDIT_EVENT_TYPES).toHaveLength(27);
      expect(new Set(M06_AUDIT_EVENT_TYPES).size).toBe(27);
      expect(M06_AUDIT_EVENT_TYPES).not.toContain("BLOCKER_OVERRIDE");
      expect(M06_AUDIT_EVENT_TYPES).toContain("BLOCKER_SOFT_OVERRIDE_RECORDED");
    });

    it("deterministically builds every one of the 27 event types with exact eventId and recordFingerprint", () => {
      for (const eventType of M06_AUDIT_EVENT_TYPES) {
        const first = buildFixtureEvent(eventType);
        const second = buildFixtureEvent(eventType);

        expect(first.event).toEqual(second.event);
        expect(first.nextHead).toEqual(second.nextHead);
        expect(first.event.sequence).toBe(1);
        expect(first.event.priorEventFingerprint).toBeNull();

        const expectedEventId = `aud_${sha256Canonical(
          omitKeys(first.event, ["eventId", "recordFingerprint"]),
        )}`;
        const expectedRecordFingerprint = sha256Canonical(
          omitKeys(first.event, ["recordFingerprint"]),
        );

        expect(first.event.eventId).toBe(expectedEventId);
        expect(first.event.recordFingerprint).toBe(expectedRecordFingerprint);
        expect(first.nextHead.lastSequence).toBe(1);
        expect(first.nextHead.lastEventIdOrNull).toBe(expectedEventId);
        expect(first.nextHead.lastEventFingerprintOrNull).toBe(expectedRecordFingerprint);

        const verified = verifyAuditChainV1(
          first.event.scopeKind,
          first.event.scopeId,
          first.nextHead,
          [first.event],
        );
        expect(verified.valid).toBe(true);
      }
    });
  });

  describe("3-scope semantics, canonical ordering, and multi-scope event construction", () => {
    it("enforces exact GLOBAL_AUTH, PRINCIPAL, and RESOURCE scopeId rules", () => {
      expect(validateAuditScopeKeyV1("GLOBAL_AUTH", "global-auth")).toEqual({
        scopeKind: "GLOBAL_AUTH",
        scopeId: "global-auth",
      });
      expect(() => validateAuditScopeKeyV1("GLOBAL_AUTH", "other")).toThrow(AuditValidationError);
      expect(() => validateAuditScopeKeyV1("PRINCIPAL", "not-a-principal")).toThrow(
        AuditValidationError,
      );
      expect(validateAuditScopeKeyV1("PRINCIPAL", PRINCIPAL_A)).toEqual({
        scopeKind: "PRINCIPAL",
        scopeId: PRINCIPAL_A,
      });
      expect(validateAuditScopeKeyV1("RESOURCE", RESOURCE_A)).toEqual({
        scopeKind: "RESOURCE",
        scopeId: RESOURCE_A,
      });
      expect(() => validateAuditScopeKeyV1("RESOURCE", "   ")).toThrow(AuditValidationError);
    });

    it("rejects event types placed in disallowed scopes and mismatched RESOURCE metadata", () => {
      const globalHead = createEmptyAuditChainHeadV1("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
      expect(() =>
        buildAuditEventV1({
          head: globalHead,
          eventType: "REVIEW_OPENED",
          actorPrincipalIdOrSystem: PRINCIPAL_A,
          sessionIdOrNull: SESSION_A,
          requestId: REQUEST_A,
          subjectType: "EDITORIAL_REVIEW",
          subjectId: REVIEW_A,
          occurredAt: NOW_ISO,
          safeMetadata: ALL_27_FIXTURES.REVIEW_OPENED.safeMetadata,
        }),
      ).toThrow(/not allowed in scope GLOBAL_AUTH/);

      const wrongResourceHead = createEmptyAuditChainHeadV1("RESOURCE", RESOURCE_B);
      expect(() =>
        buildAuditEventV1({
          head: wrongResourceHead,
          eventType: "REVIEW_OPENED",
          actorPrincipalIdOrSystem: PRINCIPAL_A,
          sessionIdOrNull: SESSION_A,
          requestId: REQUEST_A,
          subjectType: "EDITORIAL_REVIEW",
          subjectId: REVIEW_A,
          occurredAt: NOW_ISO,
          safeMetadata: ALL_27_FIXTURES.REVIEW_OPENED.safeMetadata,
        }),
      ).toThrow(/must match safeMetadata\.resourceIdentityId/);
    });

    it("rejects SYSTEM actor events with non-null sessionIdOrNull", () => {
      const globalHead = createEmptyAuditChainHeadV1("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
      expect(() =>
        buildAuditEventV1({
          head: globalHead,
          eventType: "AUTHENTICATION_DENIED",
          actorPrincipalIdOrSystem: "SYSTEM",
          sessionIdOrNull: SESSION_A,
          requestId: REQUEST_A,
          subjectType: "GLOBAL_AUTH",
          subjectId: M06_GLOBAL_AUTH_SCOPE_ID,
          occurredAt: NOW_ISO,
          safeMetadata: ALL_27_FIXTURES.AUTHENTICATION_DENIED.safeMetadata,
        }),
      ).toThrow(AuditValidationError);
    });

    it("sorts and deduplicates scope keys in exact (scopeKind, unsigned-UTF-8 scopeId) order", () => {
      const ordered = sortAndDedupeAuditScopeKeysV1([
        { scopeKind: "RESOURCE", scopeId: RESOURCE_B },
        { scopeKind: "PRINCIPAL", scopeId: PRINCIPAL_B },
        { scopeKind: "GLOBAL_AUTH", scopeId: M06_GLOBAL_AUTH_SCOPE_ID },
        { scopeKind: "RESOURCE", scopeId: RESOURCE_A },
        { scopeKind: "PRINCIPAL", scopeId: PRINCIPAL_A },
        { scopeKind: "GLOBAL_AUTH", scopeId: M06_GLOBAL_AUTH_SCOPE_ID },
      ]);
      expect(ordered).toEqual([
        { scopeKind: "GLOBAL_AUTH", scopeId: M06_GLOBAL_AUTH_SCOPE_ID },
        { scopeKind: "PRINCIPAL", scopeId: PRINCIPAL_A },
        { scopeKind: "PRINCIPAL", scopeId: PRINCIPAL_B },
        { scopeKind: "RESOURCE", scopeId: RESOURCE_A },
        { scopeKind: "RESOURCE", scopeId: RESOURCE_B },
      ]);
      expect(
        compareAuditScopeKeysV1(
          { scopeKind: "GLOBAL_AUTH", scopeId: M06_GLOBAL_AUTH_SCOPE_ID },
          { scopeKind: "PRINCIPAL", scopeId: PRINCIPAL_A },
        ),
      ).toBeLessThan(0);
    });

    it("builds multi-scope events with distinct eventIds, shared requestId, and contiguous same-scope sequencing", () => {
      const globalHead = createEmptyAuditChainHeadV1("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
      const principalHead = createEmptyAuditChainHeadV1("PRINCIPAL", PRINCIPAL_B);
      const resourceHead = createEmptyAuditChainHeadV1("RESOURCE", RESOURCE_A);

      const multiScope = buildMultiScopeAuditEventsV1({
        heads: [resourceHead, principalHead, globalHead],
        requestId: REQUEST_A,
        occurredAt: NOW_ISO,
        actorPrincipalIdOrSystem: PRINCIPAL_A,
        sessionIdOrNull: SESSION_A,
        entries: [
          {
            scopeKind: "GLOBAL_AUTH",
            scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
            eventType: "ROLE_ASSIGNED",
            subjectType: "ROLE_ASSIGNMENT",
            subjectId: ASSIGNMENT_A,
            safeMetadata: ALL_27_FIXTURES.ROLE_ASSIGNED.safeMetadata,
          },
          {
            scopeKind: "PRINCIPAL",
            scopeId: PRINCIPAL_B,
            eventType: "ROLE_ASSIGNED",
            subjectType: "ROLE_ASSIGNMENT",
            subjectId: ASSIGNMENT_A,
            safeMetadata: ALL_27_FIXTURES.ROLE_ASSIGNED.safeMetadata,
          },
          {
            scopeKind: "RESOURCE",
            scopeId: RESOURCE_A,
            eventType: "PUBLICATION_SUPERSEDED",
            subjectType: "PUBLICATION_SNAPSHOT",
            subjectId: PUB_SNAP_1,
            safeMetadata: ALL_27_FIXTURES.PUBLICATION_SUPERSEDED.safeMetadata,
          },
          {
            scopeKind: "RESOURCE",
            scopeId: RESOURCE_A,
            eventType: "PUBLICATION_APPROVED",
            subjectType: "PUBLICATION_SNAPSHOT",
            subjectId: PUB_SNAP_2,
            safeMetadata: {
              ...ALL_27_FIXTURES.PUBLICATION_APPROVED.safeMetadata,
              publicationSnapshotId: PUB_SNAP_2,
              predecessorPublicationSnapshotIdOrNull: PUB_SNAP_1,
              replacementKind: "SUPERSEDES_APPROVED",
            },
          },
        ],
      });

      expect(multiScope.events).toHaveLength(4);
      const eventIds = multiScope.events.map((event) => event.eventId);
      expect(new Set(eventIds).size).toBe(4);
      for (const event of multiScope.events) {
        expect(event.requestId).toBe(REQUEST_A);
        expect(event.occurredAt).toBe(NOW_ISO);
      }

      const [globalEvent, principalEvent, supersededEvent, approvedEvent] = multiScope.events;
      expect(globalEvent?.eventId).not.toBe(principalEvent?.eventId);
      expect(supersededEvent?.sequence).toBe(1);
      expect(supersededEvent?.priorEventFingerprint).toBeNull();
      expect(approvedEvent?.sequence).toBe(2);
      expect(approvedEvent?.priorEventFingerprint).toBe(supersededEvent?.recordFingerprint);

      // updatedHeads must be sorted in canonical (scopeKind, unsigned-UTF-8 scopeId) order
      expect(multiScope.updatedHeads.map((head) => `${head.scopeKind}:${head.scopeId}`)).toEqual([
        `GLOBAL_AUTH:${M06_GLOBAL_AUTH_SCOPE_ID}`,
        `PRINCIPAL:${PRINCIPAL_B}`,
        `RESOURCE:${RESOURCE_A}`,
      ]);
      expect(multiScope.updatedHeads[2]?.lastSequence).toBe(2);
      expect(multiScope.updatedHeads[2]?.lastEventIdOrNull).toBe(approvedEvent?.eventId);
    });

    it("rejects multi-scope events targeting an absent head", () => {
      const globalHead = createEmptyAuditChainHeadV1("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
      expect(() =>
        buildMultiScopeAuditEventsV1({
          heads: [globalHead],
          requestId: REQUEST_A,
          occurredAt: NOW_ISO,
          actorPrincipalIdOrSystem: PRINCIPAL_A,
          sessionIdOrNull: SESSION_A,
          entries: [
            {
              scopeKind: "PRINCIPAL",
              scopeId: PRINCIPAL_A,
              eventType: "SESSION_AUTHENTICATED",
              subjectType: "SESSION",
              subjectId: SESSION_A,
              safeMetadata: ALL_27_FIXTURES.SESSION_AUTHENTICATED.safeMetadata,
            },
          ],
        }),
      ).toThrow(AuditValidationError);
    });
  });

  describe("assertSafeAuditMetadata closed-schema and sensitive-data rejection", () => {
    it("rejects forbidden keys covering source text, edit atoms, notes, tokens, cookies, idempotency keys, auth codes, provider errors, contacts, SQL, and role claims", () => {
      const forbiddenAdditions: readonly Record<string, unknown>[] = [
        { sourceExcerpt: "README raw text" },
        { sourceText: "const x = 1;" },
        { editOutput: "Clarified summary" },
        { selectedAtomIds: [`dat_${HEX_64_1}`] },
        { atoms: ["atom text"] },
        { note: "internal editorial note" },
        { visiblePublicationNote: "caveat text" },
        { token: "opaque-session-token" },
        { accessToken: "secret-access" },
        { cookie: "__Host-m06-session=abc" },
        { idempotencyKey: "idem-123" },
        { authCode: "oauth-code-123" },
        { pkceVerifier: "verifier-123" },
        { providerError: "upstream 500 error" },
        { email: "reviewer@example.com" },
        { phone: "+1-555-010-9999" },
        { sql: "SELECT 1 FROM principals" },
        { roleClaims: ["superadmin"] },
      ];

      for (const extra of forbiddenAdditions) {
        let caught: unknown;
        try {
          assertSafeAuditMetadata("REVIEW_REJECTED", {
            ...ALL_27_FIXTURES.REVIEW_REJECTED.safeMetadata,
            ...extra,
          });
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(AuditValidationError);
        expect((caught as AuditValidationError).code).toBe("AUDIT_METADATA_UNSAFE");
      }
    });

    it("rejects unknown non-forbidden keys via strict schema validation", () => {
      let caught: unknown;
      try {
        assertSafeAuditMetadata("REVIEW_REJECTED", {
          ...ALL_27_FIXTURES.REVIEW_REJECTED.safeMetadata,
          unexpectedExtraField: 123,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AuditValidationError);
      expect((caught as AuditValidationError).code).toBe("AUDIT_METADATA_INVALID");
    });

    it("rejects sensitive or unsafe content embedded inside string fields", () => {
      const unsafeRouteKeys = [
        "GET /auth/oidc/callback?code=secret_code_123",
        "POST /auth/bootstrap\nX-Injected: true",
        "__Host-m06-session=abcdef1234567890",
        "Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345",
        "user@example.com",
        "+1-415-555-1234",
        "SELECT * FROM ai_ark_m06.principals",
        "DROP TABLE audit_events -- wipe",
        "invalid_grant from provider",
        "Error: connection refused",
        "<script>alert(1)</script>",
        "https://attacker.example/leak",
        `GET /route/\u202Ereverse`,
        `dat_${HEX_64_1}`,
      ];

      for (const unsafeValue of unsafeRouteKeys) {
        let caught: unknown;
        try {
          assertSafeAuditMetadata("AUTHENTICATION_DENIED", {
            errorCode: "AUTH_INVALID",
            routeKey: unsafeValue,
            requestFingerprint: HEX_64_1,
            transactionIdOrNull: null,
          });
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(AuditValidationError);
        expect((caught as AuditValidationError).code).toBe("AUDIT_METADATA_UNSAFE");
      }
    });

    it("enforces cross-field metadata invariants", () => {
      // GLOBAL role assignment cannot include resourceIdentityIdOrNull
      expect(() =>
        assertSafeAuditMetadata("ROLE_ASSIGNED", {
          ...ALL_27_FIXTURES.ROLE_ASSIGNED.safeMetadata,
          scopeKind: "GLOBAL",
          resourceIdentityIdOrNull: RESOURCE_A,
        }),
      ).toThrow(AuditValidationError);

      // TECHNICAL_APPROVAL_DELEGATION must have null blockerCodeOrNull
      expect(() =>
        assertSafeAuditMetadata("DELEGATION_GRANTED", {
          ...ALL_27_FIXTURES.DELEGATION_GRANTED.safeMetadata,
          delegationKind: "TECHNICAL_APPROVAL_DELEGATION",
          blockerCodeOrNull: "ADVISORY_ACQUISITION_WARNING",
        }),
      ).toThrow(AuditValidationError);

      // RECONCILED identity cannot include blockers
      expect(() =>
        assertSafeAuditMetadata("IDENTITY_RECONCILED", {
          ...ALL_27_FIXTURES.IDENTITY_RECONCILED.safeMetadata,
          outcome: "RECONCILED",
          blockerCodes: ["AMBIGUOUS_RESOURCE_IDENTITY"],
        }),
      ).toThrow(AuditValidationError);

      // INITIAL publication cannot carry a predecessor snapshot
      expect(() =>
        assertSafeAuditMetadata("PUBLICATION_APPROVED", {
          ...ALL_27_FIXTURES.PUBLICATION_APPROVED.safeMetadata,
          replacementKind: "INITIAL",
          predecessorPublicationSnapshotIdOrNull: PUB_SNAP_2,
        }),
      ).toThrow(AuditValidationError);

      // Ordinal 2 decision requires supersedesDecisionIdOrNull
      expect(() =>
        assertSafeAuditMetadata("FIELD_DECISION_RECORDED", {
          ...ALL_27_FIXTURES.FIELD_DECISION_RECORDED.safeMetadata,
          ordinal: 2,
          supersedesDecisionIdOrNull: null,
        }),
      ).toThrow(AuditValidationError);
    });
  });

  describe("verifyAuditChainV1 tamper and continuity detection", () => {
    function buildThreeEventResourceChain(): {
      readonly head: AuditChainHeadV1;
      readonly events: readonly AuditEventV1[];
    } {
      const h0 = createEmptyAuditChainHeadV1("RESOURCE", RESOURCE_A);
      const b1 = buildFixtureEvent("REVIEW_OPENED", h0, REQUEST_A);
      const b2 = buildFixtureEvent("FIELD_DECISION_RECORDED", b1.nextHead, REQUEST_A);
      const b3 = buildAuditEventV1({
        head: b2.nextHead,
        eventType: "FIELD_DECISION_RECORDED",
        actorPrincipalIdOrSystem: PRINCIPAL_A,
        sessionIdOrNull: SESSION_A,
        requestId: REQUEST_B,
        subjectType: "FIELD_DECISION",
        subjectId: DECISION_2,
        occurredAt: NOW_ISO,
        safeMetadata: {
          ...ALL_27_FIXTURES.FIELD_DECISION_RECORDED.safeMetadata,
          decisionId: DECISION_2,
          ordinal: 2,
          supersedesDecisionIdOrNull: DECISION_1,
          decisionRecordFingerprint: HEX_64_2,
          reviewRecordVersion: 3,
          decisionSetVersion: 2,
        },
      });
      return { head: b3.nextHead, events: [b1.event, b2.event, b3.event] };
    }

    it("verifies empty chains and valid multi-event chains", () => {
      const emptyHead = createEmptyAuditChainHeadV1("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
      const emptyResult = verifyAuditChainV1(
        "GLOBAL_AUTH",
        M06_GLOBAL_AUTH_SCOPE_ID,
        emptyHead,
        [],
      );
      expect(emptyResult.valid).toBe(true);
      if (emptyResult.valid) {
        expect(emptyResult.eventCount).toBe(0);
      }

      const { head, events } = buildThreeEventResourceChain();
      const validResult = verifyAuditChainV1("RESOURCE", RESOURCE_A, head, events);
      expect(validResult.valid).toBe(true);
      expect(() => {
        assertValidAuditChainV1("RESOURCE", RESOURCE_A, head, events);
      }).not.toThrow();
    });

    it("detects row removal, reordering, payload tampering, and head mismatch", () => {
      const { head, events } = buildThreeEventResourceChain();
      const [e1, e2, e3] = events;
      expect(e1).toBeDefined();
      expect(e2).toBeDefined();
      expect(e3).toBeDefined();
      if (!e1 || !e2 || !e3) {
        return;
      }

      // 1. Row removal (middle event dropped)
      const removed = verifyAuditChainV1("RESOURCE", RESOURCE_A, head, [e1, e3]);
      expect(removed.valid).toBe(false);
      if (!removed.valid) {
        const codes = removed.issues.map((issue) => issue.code);
        expect(codes).toContain("EVENT_COUNT_MISMATCH");
        expect(codes).toContain("SEQUENCE_DISCONTINUITY");
        expect(codes).toContain("PRIOR_FINGERPRINT_MISMATCH");
      }

      // 2. Row reorder (swapped events 2 and 3)
      const reordered = verifyAuditChainV1("RESOURCE", RESOURCE_A, head, [e1, e3, e2]);
      expect(reordered.valid).toBe(false);
      if (!reordered.valid) {
        const codes = reordered.issues.map((issue) => issue.code);
        expect(codes).toContain("SEQUENCE_DISCONTINUITY");
        expect(codes).toContain("PRIOR_FINGERPRINT_MISMATCH");
        expect(codes).toContain("HEAD_LAST_EVENT_ID_MISMATCH");
      }

      // 3. Payload tampering on event 2 (changes occurredAt without recomputing hashes)
      const tamperedE2: AuditEventV1 = {
        ...e2,
        occurredAt: "2026-12-26T15:00:00.000Z",
      };
      const tampered = verifyAuditChainV1("RESOURCE", RESOURCE_A, head, [e1, tamperedE2, e3]);
      expect(tampered.valid).toBe(false);
      if (!tampered.valid) {
        const codes = tampered.issues.map((issue) => issue.code);
        expect(codes).toContain("EVENT_ID_MISMATCH");
        expect(codes).toContain("RECORD_FINGERPRINT_MISMATCH");
      }

      // 4. Re-hashed middle event breaks downstream priorEventFingerprint link
      const rehashedE2 = buildAuditEventV1({
        head: {
          scopeKind: "RESOURCE",
          scopeId: RESOURCE_A,
          lastSequence: 1,
          lastEventIdOrNull: e1.eventId,
          lastEventFingerprintOrNull: e1.recordFingerprint,
        },
        eventType: "FIELD_DECISION_RECORDED",
        actorPrincipalIdOrSystem: PRINCIPAL_A,
        sessionIdOrNull: SESSION_A,
        requestId: REQUEST_A,
        subjectType: "FIELD_DECISION",
        subjectId: DECISION_1,
        occurredAt: "2026-12-26T15:00:00.000Z",
        safeMetadata: ALL_27_FIXTURES.FIELD_DECISION_RECORDED.safeMetadata,
      }).event;
      const brokenLink = verifyAuditChainV1("RESOURCE", RESOURCE_A, head, [e1, rehashedE2, e3]);
      expect(brokenLink.valid).toBe(false);
      if (!brokenLink.valid) {
        expect(brokenLink.issues.map((issue) => issue.code)).toContain(
          "PRIOR_FINGERPRINT_MISMATCH",
        );
      }

      // 5. Head lastEventFingerprint mismatch
      const badHead: AuditChainHeadV1 = {
        ...head,
        lastEventFingerprintOrNull: HEX_64_4,
      };
      const headMismatch = verifyAuditChainV1("RESOURCE", RESOURCE_A, badHead, events);
      expect(headMismatch.valid).toBe(false);
      if (!headMismatch.valid) {
        expect(headMismatch.issues.map((issue) => issue.code)).toContain(
          "HEAD_LAST_FINGERPRINT_MISMATCH",
        );
      }

      expect(() => {
        assertValidAuditChainV1("RESOURCE", RESOURCE_A, badHead, events);
      }).toThrow(AuditValidationError);
    });
  });

  describe("InMemoryM06AuditStoreV1 and transactional append helper", () => {
    it("pre-seeds GLOBAL_AUTH head, initializes PRINCIPAL/RESOURCE heads idempotently, and appends atomically", async () => {
      const store = new InMemoryM06AuditStoreV1();
      const tx = makeTx();

      const globalHead = await store.readHead(tx, "GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
      expect(globalHead).toEqual({
        scopeKind: "GLOBAL_AUTH",
        scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
        lastSequence: 0,
        lastEventIdOrNull: null,
        lastEventFingerprintOrNull: null,
      });

      const initP1 = await store.initializeHead(tx, "PRINCIPAL", PRINCIPAL_A);
      expect(initP1.created).toBe(true);
      const initP2 = await store.initializeHead(tx, "PRINCIPAL", PRINCIPAL_A);
      expect(initP2.created).toBe(false);
      expect(initP2.head).toEqual(initP1.head);

      const initR1 = await store.initializeHead(tx, "RESOURCE", RESOURCE_A);
      expect(initR1.created).toBe(true);

      // Transactional multi-scope append locks heads in canonical order and uses tx.dbNowIso
      const appended = await appendAuditEventsTransactionalV1(store, tx, {
        requestId: REQUEST_A,
        actorPrincipalIdOrSystem: "SYSTEM",
        sessionIdOrNull: null,
        entries: [
          {
            scopeKind: "PRINCIPAL",
            scopeId: PRINCIPAL_A,
            eventType: "BOOTSTRAP_COMPLETED",
            subjectType: "PRINCIPAL",
            subjectId: PRINCIPAL_A,
            safeMetadata: ALL_27_FIXTURES.BOOTSTRAP_COMPLETED.safeMetadata,
          },
          {
            scopeKind: "GLOBAL_AUTH",
            scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
            eventType: "BOOTSTRAP_COMPLETED",
            subjectType: "GLOBAL_AUTH",
            subjectId: M06_GLOBAL_AUTH_SCOPE_ID,
            safeMetadata: ALL_27_FIXTURES.BOOTSTRAP_COMPLETED.safeMetadata,
          },
        ],
      });

      expect(appended.events).toHaveLength(2);
      expect(appended.events[0]?.occurredAt).toBe(NOW_ISO);
      expect(appended.updatedHeads.map((head) => head.scopeKind)).toEqual([
        "GLOBAL_AUTH",
        "PRINCIPAL",
      ]);

      const globalChain = await store.readChain("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
      const principalChain = await store.readChain("PRINCIPAL", PRINCIPAL_A);
      expect(globalChain).toHaveLength(1);
      expect(principalChain).toHaveLength(1);
      expect(globalChain[0]?.eventId).not.toBe(principalChain[0]?.eventId);
      expect(globalChain[0]?.requestId).toBe(principalChain[0]?.requestId);

      const allVerifications = store.verifyAllChains();
      expect(allVerifications).toHaveLength(3);
      for (const verification of allVerifications) {
        expect(verification.valid).toBe(true);
      }
    });

    it("fails closed on absent heads, simulated AUDIT_UNAVAILABLE, stale sequences, and supports snapshot rollback", async () => {
      const store = new InMemoryM06AuditStoreV1({ seedGlobalAuthHead: false });
      const tx = makeTx();

      await expect(
        store.lockHeadsInOrder(tx, [
          { scopeKind: "GLOBAL_AUTH", scopeId: M06_GLOBAL_AUTH_SCOPE_ID },
        ]),
      ).rejects.toThrow(/does not exist/);

      await store.initializeHead(tx, "GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
      const snapshotBefore = store.createSnapshot();

      // Simulate audit append unavailability (must leave store unchanged)
      store.setFailNextAppend(true);
      await expect(
        appendAuditEventsTransactionalV1(store, tx, {
          requestId: REQUEST_A,
          actorPrincipalIdOrSystem: "SYSTEM",
          sessionIdOrNull: null,
          entries: [
            {
              scopeKind: "GLOBAL_AUTH",
              scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
              eventType: "AUTHENTICATION_DENIED",
              subjectType: "GLOBAL_AUTH",
              subjectId: M06_GLOBAL_AUTH_SCOPE_ID,
              safeMetadata: ALL_27_FIXTURES.AUTHENTICATION_DENIED.safeMetadata,
            },
          ],
        }),
      ).rejects.toMatchObject({ code: "AUDIT_UNAVAILABLE" });

      expect(await store.readChain("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID)).toHaveLength(0);

      // Next append succeeds cleanly
      const built = await appendAuditEventsTransactionalV1(store, tx, {
        requestId: REQUEST_A,
        actorPrincipalIdOrSystem: "SYSTEM",
        sessionIdOrNull: null,
        entries: [
          {
            scopeKind: "GLOBAL_AUTH",
            scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
            eventType: "AUTHENTICATION_DENIED",
            subjectType: "GLOBAL_AUTH",
            subjectId: M06_GLOBAL_AUTH_SCOPE_ID,
            safeMetadata: ALL_27_FIXTURES.AUTHENTICATION_DENIED.safeMetadata,
          },
        ],
      });
      expect(await store.readChain("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID)).toHaveLength(1);

      // Re-appending the same event fails with conflict and preserves chain length 1
      await expect(store.appendEvents(tx, built.events, built.updatedHeads)).rejects.toMatchObject({
        code: "AUDIT_STORE_CONFLICT",
      });
      expect(await store.readChain("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID)).toHaveLength(1);

      // Snapshot restore cleanly rolls back
      store.restoreSnapshot(snapshotBefore);
      expect(await store.readChain("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID)).toHaveLength(0);
      const restoredHead = await store.readHead(null, "GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
      expect(restoredHead?.lastSequence).toBe(0);
    });
  });
});
