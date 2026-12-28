import { readFile } from "node:fs/promises";

import { assertSafeAuditMetadata, buildAuditEventV1, AuditValidationError } from "@ai-ark/audit";
import {
  ApproveInternalPublicationCommandV1Schema,
  M06_HARD_BLOCKER_CODES,
  M06_LIMITS,
  M06CommandV1Schema,
  M06InternalNoteSchema,
  M06OverrideNoteSchema,
  M06VisiblePublicationNoteTextSchema,
  OverrideSoftBlockerCommandV1Schema,
  RecordFieldDecisionCommandV1Schema,
  type AuthenticatedPrincipalV1,
  type ReviewBlockerV1,
  type RoleAssignmentV1,
  type SessionRecordV1,
} from "@ai-ark/contracts";
import {
  isFreeTextEditAttempt,
  M06EditorialServiceV1,
  resolveActiveBlockerState,
  validateAndBuildBlockerOverride,
} from "@ai-ark/editorial";
import * as SecurityMainBarrel from "@ai-ark/security";
import {
  applyM06SecurityHeaders,
  checkRawBodyByteLimit,
  createLoopbackTestCookieConfig,
  createProductionCookieConfig,
  evaluateAuthorization,
  generateOpaqueId,
  hasForbiddenCorsHeaders,
  M06_CSRF_HEADER_NAME,
  validateBootstrapPostRequest,
  validateCookieConfig,
  validatePostSessionMutationRequest,
} from "@ai-ark/security";
import {
  createSignedTestAssertion,
  TestAuthenticatorV1,
} from "@ai-ark/security/test-authenticator";
import { describe, expect, it } from "vitest";

import { M06_FIXTURE_DEFAULT_NOW_ISO } from "./m06-fixtures.js";

function makePrincipal(
  overrides: Partial<AuthenticatedPrincipalV1> = {},
): AuthenticatedPrincipalV1 {
  return {
    principalId: generateOpaqueId("pri_"),
    issuer: "https://idp.example.invalid",
    subject: "sub-adversarial-1",
    sessionId: generateOpaqueId("ses_"),
    authTime: M06_FIXTURE_DEFAULT_NOW_ISO,
    expiresAt: "2026-06-01T18:00:00.000Z",
    assurance: {
      level: "MFA",
      acrOrNull: "urn:m06:mfa",
      amr: ["pwd", "mfa", "hwk"],
      mfaVerifiedAtOrNull: M06_FIXTURE_DEFAULT_NOW_ISO,
    },
    firstInvitationId: generateOpaqueId("inv_"),
    roleAssignmentsVersion: 1,
    ...overrides,
  };
}

function makeRoleAssignment(
  principalId: string,
  role: RoleAssignmentV1["role"],
  scopeKind: RoleAssignmentV1["scopeKind"],
  resourceIdentityIdOrNull: string | null,
): RoleAssignmentV1 {
  return {
    schemaVersion: "M06_ROLE_ASSIGNMENT_V1",
    assignmentId: generateOpaqueId("ras_"),
    principalId,
    role,
    scopeKind,
    resourceIdentityIdOrNull,
    grantedByPrincipalIdOrSystem: "SYSTEM",
    reason: "Adversarial test role assignment",
    grantedAt: M06_FIXTURE_DEFAULT_NOW_ISO,
    recordFingerprint: "a".repeat(64),
  };
}

describe("M06 publication bypass & security adversarial suite (§14 #7)", () => {
  it("rejects forged actor, role, status, blocker, pointer, and outbox fields via strict command schemas", () => {
    const baseApprove = {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "ApproveInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "adv-forged-1",
      reviewId: generateOpaqueId("rev_"),
      expectedReviewVersion: 2,
      expectedDecisionSetVersion: 2,
      expectedBlockerSetVersion: 1,
      expectedOverrideSetVersion: 1,
      expectedPointerVersion: 1,
      delegationIdOrNull: null,
    };

    const forgedPayloads: readonly Record<string, unknown>[] = [
      { ...baseApprove, actorPrincipalId: generateOpaqueId("pri_") },
      { ...baseApprove, actorRole: "ADMIN" },
      { ...baseApprove, roles: ["ADMIN"] },
      { ...baseApprove, bypassSoD: true },
      { ...baseApprove, bypassBlockers: true },
      { ...baseApprove, publicationStatus: "INTERNAL_APPROVED" },
      { ...baseApprove, approvedSnapshotIdOrNull: `pub_${"a".repeat(64)}` },
      { ...baseApprove, outboxEventId: `evt_${"b".repeat(64)}` },
      { ...baseApprove, blockerOverrides: [] },
      { ...baseApprove, isAdmin: true },
    ];

    for (const forged of forgedPayloads) {
      expect(ApproveInternalPublicationCommandV1Schema.safeParse(forged).success).toBe(false);
      expect(M06CommandV1Schema.safeParse(forged).success).toBe(false);
    }

    // Mass-assignment into RecordFieldDecision also fails closed.
    const forgedDecision = {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "RecordFieldDecision",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "adv-decision-forged",
      reviewId: generateOpaqueId("rev_"),
      fieldKey: "CAPABILITIES/capabilities/items[*].text",
      decision: "ACCEPT",
      replacementOrNull: null,
      reasonCode: "SOURCE_CONFIRMED",
      noteOrNull: null,
      expectedReviewVersion: 1,
      expectedDecisionSetVersion: 1,
      expectedFieldVersion: 0,
      decidedByPrincipalId: generateOpaqueId("pri_"),
    };
    expect(RecordFieldDecisionCommandV1Schema.safeParse(forgedDecision).success).toBe(false);
  });

  it("rejects hard-blocker override attempts across all 14 hard blocker codes", () => {
    const reviewId = generateOpaqueId("rev_");
    const adminId = generateOpaqueId("pri_");

    expect(M06_HARD_BLOCKER_CODES).toHaveLength(14);
    for (const hardCode of M06_HARD_BLOCKER_CODES) {
      // 1. Command schema rejects every hard blocker code.
      const cmdParse = OverrideSoftBlockerCommandV1Schema.safeParse({
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "OverrideSoftBlocker",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `adv-hard-override-${hardCode}`,
        reviewId,
        blockerRecordId: generateOpaqueId("blk_"),
        blockerOccurrenceId: generateOpaqueId("boc_"),
        expectedOpenBlockerRecordFingerprint: "a".repeat(64),
        blockerCode: hardCode,
        reasonCode: "SOURCE_CONFIRMED",
        note: "Attempting to override a hard blocker",
        visiblePublicationNote: "Attempting visible note for hard blocker",
        delegationIdOrNull: null,
        expectedReviewVersion: 1,
        expectedBlockerSetVersion: 1,
        expectedOverrideSetVersion: 1,
      });
      expect(cmdParse.success).toBe(false);

      // 2. Domain override validator also rejects every hard blocker code with BLOCKER_NOT_OVERRIDABLE.
      const openHardRecord = {
        blockerRecordId: generateOpaqueId("blk_"),
        reviewId,
        blockerCode: hardCode,
        subjectKey: `subject:${hardCode}`,
        policyVersion: "m06-blocker-policy-v1",
        occurrenceId: generateOpaqueId("boc_"),
        occurrenceOrdinal: 1,
        transitionOrdinal: 1,
        priorBlockerRecordIdOrNull: null,
        supersedesOccurrenceIdOrNull: null,
        state: "OPEN",
        conditionFingerprint: "b".repeat(64),
        createdAt: M06_FIXTURE_DEFAULT_NOW_ISO,
        recordFingerprint: "c".repeat(64),
      } as ReviewBlockerV1;

      const activeState = resolveActiveBlockerState(reviewId, [openHardRecord], []);
      const domainRes = validateAndBuildBlockerOverride({
        reviewId,
        activeBlockerState: activeState.ok
          ? activeState.state
          : {
              chainsBySemanticKey: new Map(),
              tailBySemanticKey: new Map(),
              openBlockers: [openHardRecord],
              openHardBlockers: [openHardRecord],
              openSoftBlockers: [],
              effectiveOverrideByOccurrenceId: new Map(),
              effectiveOverrides: [],
              unoverriddenSoftBlockers: [],
              visiblePublicationNotes: [],
              hasUnresolvedBlockingConditions: true,
            },
        blockerRecordId: openHardRecord.blockerRecordId,
        blockerOccurrenceId: openHardRecord.occurrenceId,
        expectedOpenBlockerRecordFingerprint: openHardRecord.recordFingerprint,
        blockerCode: hardCode,
        reasonCode: "SOURCE_CONFIRMED",
        note: "Attempted hard blocker override",
        visiblePublicationNote: "Attempted visible note",
        authorizedByPrincipalId: adminId,
        delegationIdOrNull: null,
        baseReviewVersion: 1,
        baseBlockerSetVersion: 1,
        createdAt: M06_FIXTURE_DEFAULT_NOW_ISO,
      });
      expect(domainRes.ok).toBe(false);
      if (!domainRes.ok) {
        expect(domainRes.code).toBe("BLOCKER_NOT_OVERRIDABLE");
      }
    }
  });

  it("blocks free-text edit smuggling at detector and M06EditorialServiceV1 boundaries with EDIT_REQUIRES_NEW_CLAIM", async () => {
    const fieldKey = "CAPABILITIES/capabilities/items[*].text" as const;
    const validAtomId = `atm_${"a".repeat(64)}`;

    const smuggledReplacements: readonly unknown[] = [
      "Rewritten human summary text",
      { text: "Injected prose wording" },
      {
        schemaVersion: "M06_EDIT_PROGRAM_V1",
        fieldKey,
        selectedAtomIds: [validAtomId],
        joinLiteralOrNull: null,
        programFingerprint: "a".repeat(64),
        wording: "Smuggled grammar rewrite",
      },
      {
        schemaVersion: "M06_EDIT_PROGRAM_V1",
        fieldKey,
        selectedAtomIds: [validAtomId],
        joinLiteralOrNull: null,
        programFingerprint: "a".repeat(64),
        url: "https://evil.example.invalid/phish",
      },
      {
        schemaVersion: "M06_EDIT_PROGRAM_V1",
        fieldKey,
        selectedAtomIds: ["not-an-atom-id-free-text"],
        joinLiteralOrNull: null,
        programFingerprint: "a".repeat(64),
      },
      {
        schemaVersion: "M06_EDIT_PROGRAM_V1",
        fieldKey,
        selectedAtomIds: [validAtomId, `atm_${"b".repeat(64)}`],
        joinLiteralOrNull: " CUSTOM FREE TEXT SEPARATOR ",
        programFingerprint: "a".repeat(64),
      },
    ];

    for (const replacement of smuggledReplacements) {
      expect(isFreeTextEditAttempt(replacement)).toBe(true);
    }

    // Even before touching any DB, M06EditorialServiceV1 rejects free-text EDIT with EDIT_REQUIRES_NEW_CLAIM.
    const unusedPort = new Proxy(
      {},
      {
        get() {
          throw new Error("UNEXPECTED_STORE_ACCESS_ON_FREE_TEXT_EDIT");
        },
      },
    );
    const service = new M06EditorialServiceV1({
      txPort: unusedPort as never,
      editorialStore: unusedPort as never,
      authStore: unusedPort as never,
      auditStore: unusedPort as never,
      historicalDraftClosurePort: unusedPort as never,
      identityApprovalClosurePort: unusedPort as never,
      sourceEvidenceReadPort: unusedPort as never,
    });

    const result = await service.executeCommand(
      {
        actorPrincipalId: generateOpaqueId("pri_"),
        actorSessionId: generateOpaqueId("ses_"),
      },
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RecordFieldDecision",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "adv-free-text-edit-1",
        reviewId: generateOpaqueId("rev_"),
        fieldKey,
        decision: "EDIT",
        replacementOrNull: {
          schemaVersion: "M06_EDIT_PROGRAM_V1",
          fieldKey,
          selectedAtomIds: [validAtomId],
          joinLiteralOrNull: null,
          programFingerprint: "a".repeat(64),
          newFact: "Supports arbitrary unverified execution",
        },
        reasonCode: "COPY_CLARIFIED",
        noteOrNull: null,
        expectedReviewVersion: 1,
        expectedDecisionSetVersion: 1,
        expectedFieldVersion: 0,
      },
    );

    expect(result.kind).toBe("REJECTED");
    if (result.kind === "REJECTED") {
      expect(result.code).toBe("EDIT_REQUIRES_NEW_CLAIM");
    }
  });

  it("blocks secrets, PII, HTML/XSS, unsafe URLs, BiDi overrides, and control characters in notes, overrides, and audit metadata", () => {
    const syntheticPem = ["-----BEGIN ", "SYNTHETIC PRIVATE KEY-----"].join("");
    const syntheticAws = ["AKIA", "0000000000000001"].join("");
    const syntheticToken = ["ghp_", "0123456789abcdefghijklmno"].join("");

    const forbiddenPayloads = [
      `Leaked key ${syntheticAws}`,
      `Leaked token ${syntheticToken}`,
      `${syntheticPem} body`,
      "api_key=synthetic_adversarial_secret_999",
      "Contact maintainer@example.invalid for support",
      "Call +1 (555) 010-2345 immediately",
      "<script>alert(1)</script>",
      '<img src=x onerror="alert(1)">',
      "javascript:alert(1)",
      "Visit https://evil.example.invalid/exfil",
      "BiDi spoof \u202Egpj.exe",
      "BiDi isolate \u2066hidden\u2069",
      "NUL injection \u0000 payload",
      "BEL control \u0007 char",
    ];

    for (const payload of forbiddenPayloads) {
      expect(M06InternalNoteSchema.safeParse(payload).success).toBe(false);
      expect(M06OverrideNoteSchema.safeParse(payload).success).toBe(false);
      expect(M06VisiblePublicationNoteTextSchema.safeParse(payload).success).toBe(false);
    }

    // Closed audit metadata rejects unknown keys, raw notes, secrets, emails, tokens, and BiDi chars.
    expect(() =>
      assertSafeAuditMetadata("REVIEWER_NOTE_ADDED", {
        reviewId: generateOpaqueId("rev_"),
        noteId: generateOpaqueId("not_"),
        noteBody: "raw leaked text",
      }),
    ).toThrow(AuditValidationError);

    expect(() =>
      buildAuditEventV1({
        head: {
          scopeKind: "GLOBAL_AUTH",
          scopeId: "global-auth",
          lastSequence: 0,
          lastEventIdOrNull: null,
          lastEventFingerprintOrNull: null,
        },
        eventType: "AUTHENTICATION_DENIED",
        actorPrincipalIdOrSystem: "SYSTEM",
        sessionIdOrNull: null,
        subjectType: "GLOBAL_AUTH",
        subjectId: "auth\u202Espoof",
        requestId: generateOpaqueId("req_"),
        safeMetadata: {
          errorCode: "AUTH_INVALID",
          routeKey: "oidc-callback",
          requestFingerprint: "a".repeat(64),
          transactionIdOrNull: null,
        },
        occurredAt: M06_FIXTURE_DEFAULT_NOW_ISO,
      }),
    ).toThrow(AuditValidationError);
  });

  it("enforces TestAuthenticatorV1 production-mode rejection and excludes it from @ai-ark/security main barrel", async () => {
    // Main barrel MUST NEVER export TestAuthenticatorV1.
    expect("TestAuthenticatorV1" in SecurityMainBarrel).toBe(false);

    // Explicit flag false fails even in NODE_ENV=test.
    expect(
      () =>
        new TestAuthenticatorV1({
          allowTestAuthenticator: false,
          signingSecret: "test-secret",
        }),
    ).toThrow(/TestAuthenticatorV1/u);

    // Non-test NODE_ENV fails even when allowTestAuthenticator=true.
    const previousNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      expect(
        () =>
          new TestAuthenticatorV1({
            allowTestAuthenticator: true,
            signingSecret: "test-secret",
          }),
      ).toThrow(/TestAuthenticatorV1/u);

      process.env.NODE_ENV = "development";
      expect(
        () =>
          new TestAuthenticatorV1({
            allowTestAuthenticator: true,
            signingSecret: "test-secret",
          }),
      ).toThrow(/TestAuthenticatorV1/u);
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
    }

    // In test mode, tampered signature, unsigned headers, and expired assertions are denied.
    const auth = new TestAuthenticatorV1({
      allowTestAuthenticator: true,
      signingSecret: "m06-adv-test-secret",
      allowedIssuers: ["https://idp.example.invalid"],
    });
    const now = new Date(M06_FIXTURE_DEFAULT_NOW_ISO);
    const valid = createSignedTestAssertion(
      {
        issuer: "https://idp.example.invalid",
        subject: "sub-1",
        authTime: M06_FIXTURE_DEFAULT_NOW_ISO,
        expiresAt: "2026-06-01T12:04:00.000Z",
        assurance: {
          level: "MFA",
          acrOrNull: "urn:m06:mfa",
          amr: ["pwd", "mfa"],
          mfaVerifiedAtOrNull: M06_FIXTURE_DEFAULT_NOW_ISO,
        },
      },
      "m06-adv-test-secret",
    );
    expect((await auth.verifyTestAssertion(valid, now)).kind).toBe("VERIFIED");

    // Wrong secret / tampered signature denied.
    const wrongSig = createSignedTestAssertion(
      {
        issuer: "https://idp.example.invalid",
        subject: "sub-1",
        authTime: M06_FIXTURE_DEFAULT_NOW_ISO,
        expiresAt: "2026-06-01T12:04:00.000Z",
        assurance: {
          level: "MFA",
          acrOrNull: "urn:m06:mfa",
          amr: ["pwd", "mfa"],
          mfaVerifiedAtOrNull: M06_FIXTURE_DEFAULT_NOW_ISO,
        },
      },
      "wrong-secret",
    );
    expect(await auth.verifyTestAssertion(wrongSig, now)).toEqual({
      kind: "DENIED",
      code: "AUTH_INVALID",
    });

    // Expired assertion denied with AUTH_EXPIRED.
    const expired = await auth.verifyTestAssertion(valid, new Date("2026-06-01T12:05:00.000Z"));
    expect(expired).toEqual({ kind: "DENIED", code: "AUTH_EXPIRED" });

    // Unsigned raw string / X-User style spoof denied.
    expect(await auth.verifyTestAssertion("admin:global", now)).toEqual({
      kind: "DENIED",
      code: "AUTH_INVALID",
    });
  });

  it("enforces RBAC denial for AI/worker/non-approver roles and two-person SoD against self-approval", () => {
    const resourceId = "resource-existing";
    const now = new Date(M06_FIXTURE_DEFAULT_NOW_ISO);

    // VALIDATION_RESEARCHER, VIEWER, and undelegated TECHNICAL_REVIEWER CANNOT approve.
    for (const role of ["VALIDATION_RESEARCHER", "VIEWER", "TECHNICAL_REVIEWER"] as const) {
      const principal = makePrincipal();
      const decision = evaluateAuthorization({
        principal,
        activeRoles: [makeRoleAssignment(principal.principalId, role, "RESOURCE", resourceId)],
        activeDelegations: [],
        delegationTransitions: [],
        resourceIdentityIdOrNull: resourceId,
        reviewIdOrNull: generateOpaqueId("rev_"),
        requiredCapability: "APPROVE_INTERNAL",
        reviewStateOrNull: "READY_FOR_APPROVAL",
        hasPriorMaterialDecisionOrOverride: false,
        isNontechnicalFieldsCompleteByEditor: true,
        now,
      });
      expect(decision.allowed).toBe(false);
    }

    // EDITOR assigned to a DIFFERENT resource cannot approve this resource.
    const wrongScopeEditor = makePrincipal();
    const wrongScopeDecision = evaluateAuthorization({
      principal: wrongScopeEditor,
      activeRoles: [
        makeRoleAssignment(wrongScopeEditor.principalId, "EDITOR", "RESOURCE", "resource-other"),
      ],
      activeDelegations: [],
      delegationTransitions: [],
      resourceIdentityIdOrNull: resourceId,
      reviewIdOrNull: generateOpaqueId("rev_"),
      requiredCapability: "APPROVE_INTERNAL",
      reviewStateOrNull: "READY_FOR_APPROVAL",
      hasPriorMaterialDecisionOrOverride: false,
      isNontechnicalFieldsCompleteByEditor: true,
      now,
    });
    expect(wrongScopeDecision).toEqual({ allowed: false, code: "OBJECT_NOT_AUTHORIZED" });

    // Even a global ADMIN with fresh MFA CANNOT approve if they made ANY prior material decision or override (SoD).
    const admin = makePrincipal();
    const sodDecision = evaluateAuthorization({
      principal: admin,
      activeRoles: [makeRoleAssignment(admin.principalId, "ADMIN", "GLOBAL", null)],
      activeDelegations: [],
      delegationTransitions: [],
      resourceIdentityIdOrNull: resourceId,
      reviewIdOrNull: generateOpaqueId("rev_"),
      requiredCapability: "APPROVE_INTERNAL",
      reviewStateOrNull: "READY_FOR_APPROVAL",
      hasPriorMaterialDecisionOrOverride: true,
      isNontechnicalFieldsCompleteByEditor: true,
      now,
    });
    expect(sodDecision).toEqual({
      allowed: false,
      code: "SEPARATION_OF_DUTIES_REQUIRED",
    });

    // VIEWER cannot read evidence summaries, source text, or restricted evidence even on approved snapshots.
    const viewer = makePrincipal();
    for (const cap of [
      "EVIDENCE_SUMMARY_READ",
      "SOURCE_TEXT_READ",
      "RESTRICTED_EVIDENCE_READ",
    ] as const) {
      const res = evaluateAuthorization({
        principal: viewer,
        activeRoles: [makeRoleAssignment(viewer.principalId, "VIEWER", "RESOURCE", resourceId)],
        activeDelegations: [],
        delegationTransitions: [],
        resourceIdentityIdOrNull: resourceId,
        requiredCapability: cap,
        reviewStateOrNull: "APPROVED",
        now,
      });
      expect(res.allowed).toBe(false);
    }
  });

  it("enforces HTTP CSRF, Origin, Content-Type, body-size ceilings, security headers, and production cookie policy", () => {
    const csrfToken = "a".repeat(64);
    const csrfSha = SecurityMainBarrel.hashTokenSha256(csrfToken);
    const allowedOrigin = "https://editorial.internal.example";
    const session: SessionRecordV1 = {
      schemaVersion: "M06_SESSION_V1",
      sessionId: generateOpaqueId("ses_"),
      principalId: generateOpaqueId("pri_"),
      sessionTokenSha256: "b".repeat(64),
      csrfTokenSha256: csrfSha,
      roleAssignmentsVersion: 1,
      authTime: M06_FIXTURE_DEFAULT_NOW_ISO,
      lastSeenAt: M06_FIXTURE_DEFAULT_NOW_ISO,
      expiresAt: "2026-06-01T18:00:00.000Z",
      assurance: {
        level: "MFA",
        acrOrNull: "urn:m06:mfa",
        amr: ["pwd", "mfa"],
        mfaVerifiedAtOrNull: M06_FIXTURE_DEFAULT_NOW_ISO,
      },
      revokedAtOrNull: null,
      revokedReasonOrNull: null,
      sessionVersion: 1,
    };

    // Wrong Origin rejected with CSRF_INVALID.
    expect(
      validatePostSessionMutationRequest({
        originHeader: "https://evil.example.invalid",
        allowedOrigin,
        contentTypeHeader: "application/json",
        csrfHeader: csrfToken,
        session,
        rawBody: "{}",
      }),
    ).toEqual({ ok: false, code: "CSRF_INVALID" });

    // Non-JSON content type on post-session mutation rejected.
    expect(
      validatePostSessionMutationRequest({
        originHeader: allowedOrigin,
        allowedOrigin,
        contentTypeHeader: "application/x-www-form-urlencoded",
        csrfHeader: csrfToken,
        session,
        rawBody: "{}",
      }),
    ).toEqual({ ok: false, code: "SCHEMA_INVALID" });

    // Missing/wrong CSRF header rejected.
    expect(
      validatePostSessionMutationRequest({
        originHeader: allowedOrigin,
        allowedOrigin,
        contentTypeHeader: "application/json",
        csrfHeader: "c".repeat(64),
        session,
        rawBody: "{}",
      }),
    ).toEqual({ ok: false, code: "CSRF_INVALID" });

    // Bootstrap REJECTS application/json and requires application/x-www-form-urlencoded.
    expect(
      validateBootstrapPostRequest({
        originHeader: allowedOrigin,
        allowedOrigin,
        contentTypeHeader: "application/json",
        rawBody: "{}",
      }),
    ).toEqual({ ok: false, code: "SCHEMA_INVALID" });

    // Request body byte limits at exact boundary and one-over.
    expect(
      checkRawBodyByteLimit(
        new Uint8Array(M06_LIMITS.maxApprovalRequestBytes),
        M06_LIMITS.maxApprovalRequestBytes,
      ).ok,
    ).toBe(true);
    expect(
      checkRawBodyByteLimit(
        new Uint8Array(M06_LIMITS.maxApprovalRequestBytes + 1),
        M06_LIMITS.maxApprovalRequestBytes,
      ),
    ).toEqual({
      ok: false,
      code: "REQUEST_TOO_LARGE",
      byteLength: M06_LIMITS.maxApprovalRequestBytes + 1,
    });
    expect(
      checkRawBodyByteLimit(
        new Uint8Array(M06_LIMITS.maxRawRequestBytes),
        M06_LIMITS.maxRawRequestBytes,
      ).ok,
    ).toBe(true);
    expect(
      checkRawBodyByteLimit(
        new Uint8Array(M06_LIMITS.maxRawRequestBytes + 1),
        M06_LIMITS.maxRawRequestBytes,
      ),
    ).toEqual({
      ok: false,
      code: "REQUEST_TOO_LARGE",
      byteLength: M06_LIMITS.maxRawRequestBytes + 1,
    });

    // Security headers and CORS prohibition.
    const headers = new Headers();
    applyM06SecurityHeaders(headers);
    expect(headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(headers.get("Cache-Control")).toBe("no-store");
    expect(hasForbiddenCorsHeaders(headers)).toBe(false);
    expect(M06_CSRF_HEADER_NAME.toLowerCase()).toBe("x-m06-csrf-token");

    headers.set("Access-Control-Allow-Origin", "*");
    expect(hasForbiddenCorsHeaders(headers)).toBe(true);

    // Production cookie config rejects test cookie names and missing Secure flag.
    expect(() => {
      validateCookieConfig(createProductionCookieConfig(), {
        nodeEnv: "production",
        allowLoopbackTestCookies: false,
      });
    }).not.toThrow();
    expect(() => {
      validateCookieConfig(createLoopbackTestCookieConfig(), {
        nodeEnv: "production",
        allowLoopbackTestCookies: false,
      });
    }).toThrow(/forbidden/u);
    expect(() => {
      validateCookieConfig(createLoopbackTestCookieConfig(), {
        nodeEnv: "test",
        allowLoopbackTestCookies: true,
      });
    }).not.toThrow();
  });

  it("proves frozen M06 privilege manifests block projection escalation, identity-reader writes, and immutable-table UPDATE/DELETE", async () => {
    const loadJson = async (name: string) =>
      JSON.parse(
        await readFile(new URL(`../../job-queue/migrations/${name}`, import.meta.url), "utf8"),
      ) as {
        readonly groups: readonly {
          readonly role: string;
          readonly relations: readonly {
            readonly name: string;
            readonly operations: readonly string[];
            readonly updateColumns?: readonly string[];
          }[];
          readonly functions?: readonly string[];
        }[];
      };

    const apiManifest = await loadJson("005_m06_api_runtime_privileges.json");
    const overlayManifest = await loadJson("005_m06_identity_read_overlay.json");
    const projectionManifest = await loadJson("005_m06_projection_runtime_privileges.json");

    // 1. Projection role can ONLY touch outbox_events (SELECT) and outbox_delivery (SELECT/INSERT/column-UPDATE).
    const projRelations = projectionManifest.groups[0]?.relations ?? [];
    expect(projRelations.map((r) => r.name).sort()).toEqual(["outbox_delivery", "outbox_events"]);
    const outboxEvents = projRelations.find((r) => r.name === "outbox_events");
    expect(outboxEvents?.operations).toEqual(["SELECT"]);
    expect(
      projRelations.some((r) =>
        [
          "publication_snapshots",
          "publication_provenance",
          "publication_status_transitions",
          "current_publications",
          "audit_events",
          "audit_chain_heads",
          "editorial_reviews",
        ].includes(r.name),
      ),
    ).toBe(false);

    // 2. Identity reader overlay has strictly SELECT on exact 29 predecessor relations and ONLY m03_m04_lock_predecessor_shared().
    const overlayGroup = overlayManifest.groups[0];
    expect(overlayGroup?.relations).toHaveLength(29);
    for (const rel of overlayGroup?.relations ?? []) {
      expect(rel.operations).toEqual(["SELECT"]);
    }
    expect(overlayGroup?.functions).toEqual(["m03_m04_lock_predecessor_shared()"]);

    // 3. API role has NO UPDATE/DELETE/TRUNCATE on all 16 immutable tables, and NO DELETE/TRUNCATE anywhere.
    const immutableTables = new Set([
      "invitations",
      "role_assignments",
      "delegations",
      "auth_transitions",
      "review_sources",
      "review_source_chunks",
      "field_decisions",
      "reviewer_notes",
      "review_blockers",
      "blocker_overrides",
      "publication_snapshots",
      "publication_provenance",
      "publication_status_transitions",
      "command_requests",
      "audit_events",
      "outbox_events",
    ]);
    const apiRelations = apiManifest.groups[0]?.relations ?? [];
    for (const rel of apiRelations) {
      expect(rel.operations).not.toContain("DELETE");
      expect(rel.operations).not.toContain("TRUNCATE");
      if (immutableTables.has(rel.name)) {
        expect(rel.operations).toEqual(["SELECT", "INSERT"]);
        expect(rel.updateColumns ?? []).toEqual([]);
      }
    }
    // API role has ZERO access to outbox_delivery.
    expect(apiRelations.some((r) => r.name === "outbox_delivery")).toBe(false);
  });
});
