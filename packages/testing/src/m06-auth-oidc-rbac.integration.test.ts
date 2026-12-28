/* eslint-disable @typescript-eslint/no-non-null-assertion -- test receipts assert presence with prior expect() checks before dereferencing */
import { randomBytes } from "node:crypto";

import { verifyAuditChainV1 } from "@ai-ark/audit";
import { sha256HexM06 } from "@ai-ark/contracts";
import {
  deriveDraftFieldsFromClosure,
  M06EditorialServiceV1,
  type M06AdvisoryAcquisitionWarningInputV1,
} from "@ai-ark/editorial";
import { createM06PostgresRuntimeBundle, OidcAuthenticatorV1 } from "@ai-ark/job-queue";
import { DeterministicObjectStorage } from "@ai-ark/object-storage";
import { M06PublicationServiceV1 } from "@ai-ark/publication";
import {
  completeAuthenticatedSignIn,
  createBootstrapConfirmPreAuthTransaction,
  executeBootstrap,
  generateOpaqueId,
  SingleUseBootstrapNonceGuardV1,
  unsealPkceVerifier,
  validateBootstrapStartupConfig,
} from "@ai-ark/security";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// @ts-expect-error JavaScript migration CLI module has no TypeScript declaration file.
import { migrate as rawDbMigrate } from "../../../scripts/db-migrate.mjs";
import { seedM06PostgresFixture, type SeededM06PostgresFixtureV1 } from "./m06-db-fixture.js";
import { FakeOidcIssuerServerV1, type FakeOidcFaultKind } from "./m06-fake-oidc-issuer.js";
import { EphemeralPostgresHarness } from "./postgres-harness.js";

const runDbMigrate = rawDbMigrate as (
  env: Readonly<Record<string, string>>,
) => Promise<{ readonly appliedFrom: number; readonly total: number }>;

async function runOidcRoundTrip(
  authenticator: OidcAuthenticatorV1,
  processSecret: string,
  redirectUri: string,
) {
  const started = await authenticator.startAuth({ returnTarget: "/" });
  const authResponse = await fetch(started.authorizationUrl, { redirect: "manual" });
  expect(authResponse.status).toBe(302);
  const location = authResponse.headers.get("location");
  expect(location).toBeTruthy();
  const callbackUrl = new URL(location!);
  const code = callbackUrl.searchParams.get("code") ?? "";
  const state = callbackUrl.searchParams.get("state") ?? "";
  const issOrNull = callbackUrl.searchParams.get("iss");
  const unsealedVerifier = unsealPkceVerifier(
    started.transaction.sealedPkceVerifierOrNull ?? "",
    processSecret,
    started.transaction.transactionId,
  );
  expect(unsealedVerifier).not.toBeNull();
  return authenticator.exchangeAndVerifyCallback({
    code,
    state,
    issOrNull,
    transaction: started.transaction,
    unsealedPkceVerifier: unsealedVerifier!,
    expectedRedirectUri: redirectUri,
    now: new Date(),
  });
}

describe("M06 OIDC protocol, bootstrap, RBAC, MFA, SoD, delegations, and session revocation integration (§14 #5, #6, #8)", () => {
  const harness = new EphemeralPostgresHarness();
  const oidcServer = new FakeOidcIssuerServerV1();
  let fixture: SeededM06PostgresFixtureV1;

  beforeAll(async () => {
    await oidcServer.start();
    fixture = await seedM06PostgresFixture(harness, {
      includeAiAssistedDraft: true,
    });
  }, 120_000);

  afterAll(async () => {
    await fixture.cleanup();
    await oidcServer.stop();
    await harness.stop();
  }, 60_000);

  it("verifies OidcAuthenticatorV1 against real loopback FakeOidcIssuerServerV1 across RS256/ES256, JWKS rotation, and protocol faults", async () => {
    const processSecret = "m06-oidc-integration-process-secret-32-bytes";
    const clientId = "ai-ark-m06-editorial-client";
    const redirectUri = "http://127.0.0.1:4173/auth/oidc/callback";

    const createAuth = () =>
      new OidcAuthenticatorV1(
        oidcServer.createOidcAuthenticatorConfig({
          clientId,
          redirectUri,
          processSecret,
          jwksCacheTtlMs: 50,
          discoveryCacheTtlMs: 50,
        }),
      );

    // 1. Valid RS256 round-trip with MFA assurance.
    oidcServer.clearFault();
    oidcServer.setSigningAlgorithm("RS256");
    const auth = createAuth();
    const rsRes = await runOidcRoundTrip(auth, processSecret, redirectUri);
    expect(rsRes.kind).toBe("VERIFIED");
    if (rsRes.kind === "VERIFIED") {
      expect(rsRes.identity.issuer).toBe(oidcServer.issuer);
      expect(rsRes.identity.subject).toBe("sub-m06-admin-1");
      expect(rsRes.identity.assurance.level).toBe("MFA");
    }

    // 2. Valid ES256 round-trip.
    oidcServer.setSigningAlgorithm("ES256");
    const esRes = await runOidcRoundTrip(auth, processSecret, redirectUri);
    expect(esRes.kind).toBe("VERIFIED");

    // 3. JWKS key rotation (RS256 & ES256): rotated key verifies cleanly on fresh lookup.
    oidcServer.rotateKey("RS256", { retainPrevious: false });
    const rotatedRs = await runOidcRoundTrip(createAuth(), processSecret, redirectUri);
    expect(rotatedRs.kind).toBe("VERIFIED");

    oidcServer.rotateKey("ES256", { retainPrevious: false });
    const rotatedEs = await runOidcRoundTrip(createAuth(), processSecret, redirectUri);
    expect(rotatedEs.kind).toBe("VERIFIED");

    // 4. Exhaustive negative fault matrix.
    const invalidFaults: readonly FakeOidcFaultKind[] = [
      "ALG_NONE",
      "HS256_CONFUSION",
      "UNKNOWN_KID",
      "EMBEDDED_JWK_HEADER",
      "WRONG_ISS",
      "WRONG_AUD",
      "WRONG_AZP",
      "WRONG_NONCE",
      "WRONG_CALLBACK_ISS",
      "FUTURE_IAT",
      "FUTURE_NBF",
      "STALE_TOKEN_AGE",
      "JWKS_OUTAGE",
      "TOKEN_OUTAGE",
      "DISCOVERY_OUTAGE",
    ];
    for (const fault of invalidFaults) {
      oidcServer.setFault(fault);
      const freshAuth = createAuth();
      if (fault === "DISCOVERY_OUTAGE") {
        await expect(freshAuth.startAuth({ returnTarget: "/" })).rejects.toThrow();
      } else {
        const res = await runOidcRoundTrip(freshAuth, processSecret, redirectUri);
        expect(res.kind).toBe("DENIED");
      }
    }

    // EXPIRED token returns AUTH_EXPIRED.
    oidcServer.setFault("EXPIRED");
    const expiredRes = await runOidcRoundTrip(createAuth(), processSecret, redirectUri);
    expect(expiredRes).toEqual({ kind: "DENIED", code: "AUTH_EXPIRED" });

    // MISSING_MFA_AMR produces STANDARD assurance (not MFA).
    oidcServer.setFault("MISSING_MFA_AMR");
    const noMfaRes = await runOidcRoundTrip(createAuth(), processSecret, redirectUri);
    expect(noMfaRes.kind).toBe("VERIFIED");
    if (noMfaRes.kind === "VERIFIED") {
      expect(noMfaRes.identity.assurance.level).toBe("STANDARD");
    }

    oidcServer.clearFault();
  });

  it("enforces fail-closed first-admin bootstrap, atomic creation, and repeat BOOTSTRAP_ALREADY_COMPLETED on a fresh DB", async () => {
    // 1. Fail-closed startup config validation.
    expect(
      validateBootstrapStartupConfig({
        env: {
          bootstrapIssuer: "https://idp.example.invalid",
          bootstrapSubject: undefined,
          bootstrapNonce: undefined,
        },
        hasActiveGlobalAdmin: false,
        bootstrapCompleted: false,
      }),
    ).toMatchObject({ ok: false, code: "BOOTSTRAP_CONFIGURATION_INVALID" });

    const rawNonce = randomBytes(32).toString("hex");
    expect(
      validateBootstrapStartupConfig({
        env: {
          bootstrapIssuer: "https://idp.example.invalid",
          bootstrapSubject: "sub-bootstrap-admin",
          bootstrapNonce: rawNonce,
        },
        hasActiveGlobalAdmin: true,
        bootstrapCompleted: true,
      }),
    ).toMatchObject({ ok: false, code: "BOOTSTRAP_CONFIGURATION_INVALID" });

    const validStartup = validateBootstrapStartupConfig({
      env: {
        bootstrapIssuer: "https://idp.example.invalid",
        bootstrapSubject: "sub-bootstrap-admin",
        bootstrapNonce: rawNonce,
      },
      hasActiveGlobalAdmin: false,
      bootstrapCompleted: false,
    });
    expect(validStartup.ok).toBe(true);
    if (!validStartup.ok || validStartup.configOrNull === null) return;

    // 2. Create a clean disposable database in the same Postgres container and apply 001..005.
    const dbName = `m06_boot_${randomBytes(4).toString("hex")}`;
    const sentinel = `m06-boot-sentinel-${randomBytes(4).toString("hex")}`;
    await fixture.pools.owner.query(`CREATE DATABASE ${dbName}`);
    await fixture.pools.owner.query(
      `COMMENT ON DATABASE ${dbName} IS 'ai-ark-m04-disposable:${sentinel}'`,
    );
    const bootEnv = harness.migrationEnv({ databaseName: dbName, sentinel });
    await runDbMigrate(bootEnv);

    const bootApiPool = new Pool({ connectionString: harness.m06ApiRuntimeUri(dbName), max: 4 });
    const bootProjPool = new Pool({
      connectionString: harness.m06ProjectionRuntimeUri(dbName),
      max: 2,
    });
    try {
      const bundle = createM06PostgresRuntimeBundle(
        bootApiPool,
        bootProjPool,
        new DeterministicObjectStorage(),
        {
          cursorHmacSecret: "boot-cursor-secret-32-bytes-minimum",
          apiAuthorityOptions: {
            apiLoginRole: harness.m06ApiLoginRole,
            predecessorSchema: "public",
            migrationOwnerOid: fixture.migrationOwnerOid,
          },
          projectionAuthorityOptions: {
            projectionLoginRole: harness.m06ProjectionLoginRole,
            predecessorSchema: "public",
            migrationOwnerOid: fixture.migrationOwnerOid,
          },
        },
      );

      const now = new Date();
      const nowIso = now.toISOString();
      const preAuth = createBootstrapConfirmPreAuthTransaction({
        issuer: "https://idp.example.invalid",
        verifiedSubject: "sub-bootstrap-admin",
        verifiedAssurance: {
          level: "MFA",
          acrOrNull: "urn:m06:mfa",
          amr: ["pwd", "mfa"],
          mfaVerifiedAtOrNull: nowIso,
        },
        returnTarget: "/",
        processSecret: "boot-process-secret-32-bytes-minimum",
        now,
      });

      const nonceGuard = new SingleUseBootstrapNonceGuardV1(sha256HexM06(rawNonce));
      const firstBoot = await executeBootstrap({
        txPort: bundle.transactionPort,
        authStore: bundle.authStore,
        auditStore: bundle.auditStore,
        bootstrapConfig: validStartup.configOrNull,
        nonceGuard,
        preAuthTransaction: preAuth.transaction,
        presentedBootstrapNonce: rawNonce,
        presentedBootstrapCsrfToken: preAuth.bootstrapCsrfToken,
        requestId: generateOpaqueId("req_"),
        upstreamExpiresAt: new Date(now.getTime() + 4 * 60 * 60 * 1000).toISOString(),
      });
      expect(firstBoot.kind).toBe("COMPLETED");
      if (firstBoot.kind !== "COMPLETED") return;

      // Verify both GLOBAL_AUTH and PRINCIPAL audit chains exist and validate cleanly.
      const globalAudit = await bundle.auditStore.readChain("GLOBAL_AUTH", "global-auth");
      const principalAudit = await bundle.auditStore.readChain(
        "PRINCIPAL",
        firstBoot.principal.principalId,
      );
      expect(
        verifyAuditChainV1(
          "GLOBAL_AUTH",
          "global-auth",
          (await bundle.auditStore.readHead(null, "GLOBAL_AUTH", "global-auth"))!,
          globalAudit,
        ).valid,
      ).toBe(true);
      expect(
        verifyAuditChainV1(
          "PRINCIPAL",
          firstBoot.principal.principalId,
          (await bundle.auditStore.readHead(null, "PRINCIPAL", firstBoot.principal.principalId))!,
          principalAudit,
        ).valid,
      ).toBe(true);
      expect(globalAudit.some((e) => e.eventType === "BOOTSTRAP_COMPLETED")).toBe(true);

      // Repeat bootstrap attempt (even with a fresh guard and preauth) MUST return BOOTSTRAP_ALREADY_COMPLETED.
      const repeatPreAuth = createBootstrapConfirmPreAuthTransaction({
        issuer: "https://idp.example.invalid",
        verifiedSubject: "sub-bootstrap-admin",
        verifiedAssurance: {
          level: "MFA",
          acrOrNull: "urn:m06:mfa",
          amr: ["pwd", "mfa"],
          mfaVerifiedAtOrNull: nowIso,
        },
        returnTarget: "/",
        processSecret: "boot-process-secret-32-bytes-minimum",
        now,
      });
      const repeatBoot = await executeBootstrap({
        txPort: bundle.transactionPort,
        authStore: bundle.authStore,
        auditStore: bundle.auditStore,
        bootstrapConfig: validStartup.configOrNull,
        nonceGuard: new SingleUseBootstrapNonceGuardV1(sha256HexM06(rawNonce)),
        preAuthTransaction: repeatPreAuth.transaction,
        presentedBootstrapNonce: rawNonce,
        presentedBootstrapCsrfToken: repeatPreAuth.bootstrapCsrfToken,
        requestId: generateOpaqueId("req_"),
        upstreamExpiresAt: new Date(now.getTime() + 4 * 60 * 60 * 1000).toISOString(),
      });
      expect(repeatBoot).toEqual({ kind: "REJECTED", code: "BOOTSTRAP_ALREADY_COMPLETED" });
    } finally {
      await bootApiPool.end();
      await bootProjPool.end();
    }
  });

  it("enforces full 5-role RBAC matrix on Postgres, MFA freshness, conditional TECHNICAL_REVIEWER delegations, LAST_ADMIN_REMOVAL_FORBIDDEN, and immediate session revocation", async () => {
    const advisoryWarningsProvider = (
      closure: SeededM06PostgresFixtureV1["closure"],
    ): readonly M06AdvisoryAcquisitionWarningInputV1[] =>
      closure.draftRevision.revisionId === fixture.ids.draftRevisionId
        ? [
            {
              subjectKey: "acquisition:README.md:SOURCE_DISPOSITION_EXCLUDED",
              warningCode: "SOURCE_DISPOSITION_EXCLUDED",
              affectsRetainedOrMaterial: false,
            },
          ]
        : [];
    const editorialService = new M06EditorialServiceV1({
      txPort: fixture.runtimeBundle.transactionPort,
      editorialStore: fixture.runtimeBundle.editorialStore,
      authStore: fixture.runtimeBundle.authStore,
      auditStore: fixture.runtimeBundle.auditStore,
      historicalDraftClosurePort: fixture.historicalDraftReadPort,
      identityApprovalClosurePort: fixture.runtimeBundle.identityClosurePort,
      sourceEvidenceReadPort: fixture.runtimeBundle.sourceEvidencePort,
      advisoryWarningsProvider,
    });
    const publicationService = new M06PublicationServiceV1({
      txPort: fixture.runtimeBundle.transactionPort,
      publicationStore: fixture.runtimeBundle.publicationStore,
      editorialStore: fixture.runtimeBundle.editorialStore,
      authStore: fixture.runtimeBundle.authStore,
      auditStore: fixture.runtimeBundle.auditStore,
      identityApprovalClosurePort: fixture.runtimeBundle.identityClosurePort,
      sourceEvidenceReadPort: fixture.runtimeBundle.sourceEvidencePort,
      advisoryWarningsProvider,
    });

    const getAuthSetVersion = async () => {
      const r = await fixture.pools.m06Api.query<{ v: string }>(
        "SELECT auth_set_version::text AS v FROM ai_ark_m06.global_auth_guard WHERE id = 'global-auth'",
      );
      return Number(r.rows[0]!.v);
    };

    // 1. Uninvited user sign-in -> INVITATION_REQUIRED.
    const nowIso = new Date().toISOString();
    const uninvitedSignIn = await completeAuthenticatedSignIn({
      txPort: fixture.runtimeBundle.transactionPort,
      authStore: fixture.runtimeBundle.authStore,
      auditStore: fixture.runtimeBundle.auditStore,
      verifiedIdentity: {
        issuer: fixture.issuer,
        subject: "sub-never-invited",
        authTime: nowIso,
        upstreamExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
        assurance: {
          level: "MFA",
          acrOrNull: "urn:m06:mfa",
          amr: ["pwd", "mfa"],
          mfaVerifiedAtOrNull: nowIso,
        },
      },
      requestId: generateOpaqueId("req_"),
    });
    expect(uninvitedSignIn).toEqual({ kind: "DENIED", code: "INVITATION_REQUIRED" });

    // 2. MFA <= 15m freshness enforcement on privileged commands:
    // (a) STANDARD assurance (no MFA) -> MFA_ASSURANCE_REQUIRED
    const noMfaAdmin = await fixture.signInPrincipal(fixture.principals.admin.subject, {
      mfa: false,
    });
    const noMfaInvite = await fixture.adminService.executeCommand(noMfaAdmin.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "InvitePrincipal",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-rbac-no-mfa-invite",
      targetIssuer: fixture.issuer,
      targetSubject: "sub-mfa-denied-1",
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      reason: "Should fail without MFA",
      expectedAuthSetVersion: await getAuthSetVersion(),
    });
    expect(noMfaInvite).toMatchObject({ kind: "REJECTED", code: "MFA_ASSURANCE_REQUIRED" });

    // (b) Stale MFA (> 15 minutes old) -> MFA_ASSURANCE_REQUIRED
    const staleMfaAdmin = await fixture.signInPrincipal(fixture.principals.admin.subject, {
      mfa: true,
      authTime: new Date(Date.now() - 20 * 60 * 1000),
    });
    const staleMfaInvite = await fixture.adminService.executeCommand(staleMfaAdmin.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "InvitePrincipal",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-rbac-stale-mfa-invite",
      targetIssuer: fixture.issuer,
      targetSubject: "sub-mfa-denied-2",
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      reason: "Should fail with stale MFA",
      expectedAuthSetVersion: await getAuthSetVersion(),
    });
    expect(staleMfaInvite).toMatchObject({ kind: "REJECTED", code: "MFA_ASSURANCE_REQUIRED" });

    // 3. Open review and verify nontechnical/technical role split across all 5 roles.
    const opened = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-rbac-open-review-1",
      draftRevisionId: fixture.ids.draftRevisionId,
      expectedDraftRecordFingerprint: fixture.ids.draftRecordFingerprint,
      expectedInputFingerprint: fixture.ids.draftInputFingerprint,
      expectedResourceIdentityId: fixture.ids.resourceIdentityId,
      expectedResourceVersionIdentityId: fixture.ids.resourceVersionIdentityId,
      expectedSourceSnapshotId: fixture.ids.sourceSnapshotId,
      expectedSourceRevision: fixture.ids.sourceRevision,
      expectedResourceGuardVersionOrNull: null,
    });
    expect(opened.kind).toBe("ACCEPTED");
    if (opened.kind !== "ACCEPTED") return;
    const reviewId = opened.objectId;
    let revVer = opened.versions.reviewVersionOrNull!;
    let decVer = opened.versions.decisionSetVersionOrNull!;
    let blkVer = opened.versions.blockerSetVersionOrNull!;
    let ovrVer = opened.versions.overrideSetVersionOrNull!;

    // TECHNICAL_REVIEWER CANNOT decide nontechnical field -> ROLE_NOT_AUTHORIZED.
    const techOnNontech = await editorialService.executeCommand(
      fixture.principals.technicalReviewer.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RecordFieldDecision",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-rbac-tech-nontech-denied",
        reviewId,
        fieldKey: "IDENTITY/canonical_skill_name/items[*].text",
        decision: "ACCEPT",
        replacementOrNull: null,
        reasonCode: "SOURCE_CONFIRMED",
        noteOrNull: null,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedFieldVersion: 0,
      },
    );
    expect(techOnNontech).toMatchObject({ kind: "REJECTED", code: "ROLE_NOT_AUTHORIZED" });

    // VALIDATION_RESEARCHER and VIEWER CANNOT decide fields -> ROLE_NOT_AUTHORIZED.
    for (const deniedActor of [
      fixture.principals.validationResearcher.actorContext,
      fixture.principals.viewer.actorContext,
    ]) {
      const denied = await editorialService.executeCommand(deniedActor, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RecordFieldDecision",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `m06-rbac-readonly-denied-${deniedActor.actorPrincipalId}`,
        reviewId,
        fieldKey: "IDENTITY/canonical_skill_name/items[*].text",
        decision: "ACCEPT",
        replacementOrNull: null,
        reasonCode: "SOURCE_CONFIRMED",
        noteOrNull: null,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedFieldVersion: 0,
      });
      expect(denied).toMatchObject({ kind: "REJECTED", code: "ROLE_NOT_AUTHORIZED" });
    }

    // 4. Conditional TECHNICAL_REVIEWER soft-blocker override & approval delegations:
    // Have EDITOR decide ALL 23 fields (leaving zero prior decisions by TECHNICAL_REVIEWER for SoD,
    // and marking IDENTITY/categories as REQUEST_CREATOR_CLARIFICATION to trigger soft blocker).
    const derived = deriveDraftFieldsFromClosure(fixture.closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    for (const field of derived.fields) {
      const res = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RecordFieldDecision",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `m06-rbac-ed-dec-${field.fieldKey}`,
        reviewId,
        fieldKey: field.fieldKey,
        decision: "ACCEPT",
        replacementOrNull: null,
        reasonCode: "SOURCE_CONFIRMED",
        noteOrNull: null,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedFieldVersion: 0,
      });
      expect(res.kind).toBe("ACCEPTED");
      if (res.kind === "ACCEPTED") {
        revVer = res.versions.reviewVersionOrNull!;
        decVer = res.versions.decisionSetVersionOrNull!;
      }
    }

    const evalSoft = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "EvaluateReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-rbac-eval-soft",
      reviewId,
      expectedReviewVersion: revVer,
      expectedDecisionSetVersion: decVer,
      expectedBlockerSetVersion: blkVer,
      expectedOverrideSetVersion: ovrVer,
    });
    expect(evalSoft.kind).toBe("ACCEPTED");
    if (evalSoft.kind === "ACCEPTED") {
      revVer = evalSoft.versions.reviewVersionOrNull!;
      blkVer = evalSoft.versions.blockerSetVersionOrNull!;
    }
    const blockers = await fixture.runtimeBundle.editorialStore.listReviewBlockers(null, reviewId);
    const softBlocker = blockers.find(
      (b) => b.blockerCode === "ADVISORY_ACQUISITION_WARNING" && b.state === "OPEN",
    )!;
    expect(softBlocker).toBeDefined();

    // (a) TECHNICAL_REVIEWER without soft-override delegation -> DELEGATION_REQUIRED.
    const undelegatedOverride = await editorialService.executeCommand(
      fixture.principals.technicalReviewer.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "OverrideSoftBlocker",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-rbac-tech-undel-ovr",
        reviewId,
        blockerRecordId: softBlocker.blockerRecordId,
        blockerOccurrenceId: softBlocker.occurrenceId,
        expectedOpenBlockerRecordFingerprint: softBlocker.recordFingerprint,
        blockerCode: "ADVISORY_ACQUISITION_WARNING",
        reasonCode: "CREATOR_INPUT_REQUIRED",
        note: "Should require delegation",
        visiblePublicationNote: "Should require delegation",
        delegationIdOrNull: null,
        expectedReviewVersion: revVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
      },
    );
    expect(undelegatedOverride).toMatchObject({ kind: "REJECTED", code: "DELEGATION_REQUIRED" });

    // (b) Admin self-grant delegation is FORBIDDEN!
    const selfGrant = await fixture.adminService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "GrantDelegation",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-rbac-self-grant-denied",
        targetPrincipalId: fixture.principals.admin.principal.principalId,
        delegationKind: "TECHNICAL_APPROVAL_DELEGATION",
        resourceIdentityId: fixture.ids.resourceIdentityId,
        reviewId,
        blockerCodeOrNull: null,
        expiresAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
        reason: "Self-grant must fail",
        expectedAuthSetVersion: await getAuthSetVersion(),
        expectedTargetRoleAssignmentsVersion:
          fixture.principals.admin.principal.roleAssignmentsVersion,
      },
    );
    expect(selfGrant.kind).toBe("REJECTED");

    // (c) Grant SOFT_BLOCKER_OVERRIDE_DELEGATION to technicalReviewer, use it, and prove one-use consumption.
    const softDelGrant = await fixture.adminService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "GrantDelegation",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-rbac-grant-soft-del",
        targetPrincipalId: fixture.principals.technicalReviewer.principal.principalId,
        delegationKind: "SOFT_BLOCKER_OVERRIDE_DELEGATION",
        resourceIdentityId: fixture.ids.resourceIdentityId,
        reviewId,
        blockerCodeOrNull: "ADVISORY_ACQUISITION_WARNING",
        expiresAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
        reason: "Delegate soft blocker override to technical reviewer",
        expectedAuthSetVersion: await getAuthSetVersion(),
        expectedTargetRoleAssignmentsVersion:
          fixture.principals.technicalReviewer.principal.roleAssignmentsVersion,
      },
    );
    expect(softDelGrant.kind).toBe("ACCEPTED");
    if (softDelGrant.kind !== "ACCEPTED") return;
    const softDelId = softDelGrant.createdRecordIdOrNull!;

    const delegatedOverride = await editorialService.executeCommand(
      fixture.principals.technicalReviewer.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "OverrideSoftBlocker",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-rbac-tech-del-ovr-1",
        reviewId,
        blockerRecordId: softBlocker.blockerRecordId,
        blockerOccurrenceId: softBlocker.occurrenceId,
        expectedOpenBlockerRecordFingerprint: softBlocker.recordFingerprint,
        blockerCode: "ADVISORY_ACQUISITION_WARNING",
        reasonCode: "CREATOR_INPUT_REQUIRED",
        note: "Delegated soft blocker override by technical reviewer.",
        visiblePublicationNote: "Optional category omitted under delegated technical review.",
        delegationIdOrNull: softDelId,
        expectedReviewVersion: revVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
      },
    );
    expect(delegatedOverride.kind).toBe("ACCEPTED");
    if (delegatedOverride.kind === "ACCEPTED") {
      revVer = delegatedOverride.versions.reviewVersionOrNull!;
      ovrVer = delegatedOverride.versions.overrideSetVersionOrNull!;
    }

    // Verify delegation was marked CONSUMED in auth_transitions (one-use!).
    const softDelTransitions = await fixture.runtimeBundle.authStore.listAuthTransitionsForTargets(
      null,
      "DELEGATION",
      [softDelId],
    );
    expect(softDelTransitions.some((t) => t.transitionKind === "CONSUMED")).toBe(true);

    // Evaluate to READY_FOR_APPROVAL.
    const evalReady = await editorialService.executeCommand(
      fixture.principals.editor.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "EvaluateReview",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-rbac-eval-ready",
        reviewId,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
      },
    );
    expect(evalReady.kind).toBe("ACCEPTED");
    if (evalReady.kind === "ACCEPTED") {
      revVer = evalReady.versions.reviewVersionOrNull!;
      blkVer = evalReady.versions.blockerSetVersionOrNull!;
    }

    // (d) Because technicalReviewer performed the soft override on THIS review, SoD blocks them from approving it!
    // Invite a second TECHNICAL_REVIEWER (tech2) to test conditional TECHNICAL_APPROVAL_DELEGATION cleanly!
    const inviteTech2 = await fixture.adminService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "InvitePrincipal",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-rbac-invite-tech2",
        targetIssuer: fixture.issuer,
        targetSubject: "sub-m06-tech-reviewer-2",
        expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(),
        reason: "Provision second technical reviewer for delegated approval test",
        expectedAuthSetVersion: await getAuthSetVersion(),
      },
    );
    expect(inviteTech2.kind).toBe("ACCEPTED");
    const tech2FirstSignIn = await fixture.signInPrincipal("sub-m06-tech-reviewer-2", {
      mfa: true,
    });
    const assignTech2 = await fixture.adminService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "AssignRole",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-rbac-assign-tech2",
        targetPrincipalId: tech2FirstSignIn.principal.principalId,
        role: "TECHNICAL_REVIEWER",
        scopeKind: "RESOURCE",
        resourceIdentityIdOrNull: fixture.ids.resourceIdentityId,
        reason: "Assign RESOURCE TECHNICAL_REVIEWER to tech2",
        expectedAuthSetVersion: await getAuthSetVersion(),
        expectedTargetRoleAssignmentsVersion: tech2FirstSignIn.principal.roleAssignmentsVersion,
      },
    );
    expect(assignTech2.kind).toBe("ACCEPTED");

    // Verify immediate session revocation on role change: tech2FirstSignIn's old session MUST fail with SESSION_REVOKED!
    const revokedSessionAttempt = await publicationService.executeCommand(
      tech2FirstSignIn.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "ApproveInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-rbac-revoked-sess-attempt",
        reviewId,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
        expectedPointerVersion: 1,
        delegationIdOrNull: null,
      },
    );
    expect(revokedSessionAttempt).toMatchObject({ kind: "REJECTED", code: "SESSION_REVOKED" });

    // Re-authenticate tech2 after role change.
    const tech2Active = await fixture.signInPrincipal("sub-m06-tech-reviewer-2", { mfa: true });

    // Undelegated tech2 approval -> DELEGATION_REQUIRED.
    const tech2UndelApprove = await publicationService.executeCommand(tech2Active.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "ApproveInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-rbac-tech2-undel-approve",
      reviewId,
      expectedReviewVersion: revVer,
      expectedDecisionSetVersion: decVer,
      expectedBlockerSetVersion: blkVer,
      expectedOverrideSetVersion: ovrVer,
      expectedPointerVersion: 1,
      delegationIdOrNull: null,
    });
    expect(tech2UndelApprove).toMatchObject({ kind: "REJECTED", code: "DELEGATION_REQUIRED" });

    // Grant TECHNICAL_APPROVAL_DELEGATION to tech2 -> approves review & consumes delegation one-use!
    const approveDelGrant = await fixture.adminService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "GrantDelegation",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-rbac-grant-app-del-tech2",
        targetPrincipalId: tech2Active.principal.principalId,
        delegationKind: "TECHNICAL_APPROVAL_DELEGATION",
        resourceIdentityId: fixture.ids.resourceIdentityId,
        reviewId,
        blockerCodeOrNull: null,
        expiresAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
        reason: "Delegate conditional technical approval to tech2",
        expectedAuthSetVersion: await getAuthSetVersion(),
        expectedTargetRoleAssignmentsVersion: tech2Active.principal.roleAssignmentsVersion,
      },
    );
    expect(approveDelGrant.kind).toBe("ACCEPTED");
    if (approveDelGrant.kind !== "ACCEPTED") return;
    const approveDelId = approveDelGrant.createdRecordIdOrNull!;

    const tech2Approved = await publicationService.executeCommand(tech2Active.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "ApproveInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-rbac-tech2-del-approve-1",
      reviewId,
      expectedReviewVersion: revVer,
      expectedDecisionSetVersion: decVer,
      expectedBlockerSetVersion: blkVer,
      expectedOverrideSetVersion: ovrVer,
      expectedPointerVersion: 1,
      delegationIdOrNull: approveDelId,
    });
    expect(tech2Approved.kind).toBe("ACCEPTED");
    const appDelTransitions = await fixture.runtimeBundle.authStore.listAuthTransitionsForTargets(
      null,
      "DELEGATION",
      [approveDelId],
    );
    expect(appDelTransitions.some((t) => t.transitionKind === "CONSUMED")).toBe(true);

    // 5. LAST_ADMIN_REMOVAL_FORBIDDEN: revoke admin2's global ADMIN role (succeeds), then revoking admin's fails!
    const admin2Roles = await fixture.runtimeBundle.authStore.listRoleAssignmentsForPrincipal(
      null,
      fixture.principals.admin2.principal.principalId,
    );
    const admin2GlobalAssignment = admin2Roles.find(
      (r) => r.role === "ADMIN" && r.scopeKind === "GLOBAL",
    )!;
    const revokeAdmin2 = await fixture.adminService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RevokeRole",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-rbac-revoke-admin2",
        targetPrincipalId: fixture.principals.admin2.principal.principalId,
        assignmentId: admin2GlobalAssignment.assignmentId,
        reason: "Remove second admin leaving one global admin",
        expectedAuthSetVersion: await getAuthSetVersion(),
        expectedTargetRoleAssignmentsVersion:
          fixture.principals.admin2.principal.roleAssignmentsVersion,
      },
    );
    expect(revokeAdmin2.kind).toBe("ACCEPTED");

    // Now admin is the LAST active global ADMIN -> attempting to revoke admin's global ADMIN assignment fails!
    const adminRoles = await fixture.runtimeBundle.authStore.listRoleAssignmentsForPrincipal(
      null,
      fixture.principals.admin.principal.principalId,
    );
    const adminGlobalAssignment = adminRoles.find(
      (r) => r.role === "ADMIN" && r.scopeKind === "GLOBAL",
    )!;
    const revokeLastAdmin = await fixture.adminService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RevokeRole",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-rbac-revoke-last-admin-forbidden",
        targetPrincipalId: fixture.principals.admin.principal.principalId,
        assignmentId: adminGlobalAssignment.assignmentId,
        reason: "Attempting to remove last global admin",
        expectedAuthSetVersion: await getAuthSetVersion(),
        expectedTargetRoleAssignmentsVersion:
          fixture.principals.admin.principal.roleAssignmentsVersion,
      },
    );
    expect(revokeLastAdmin).toMatchObject({
      kind: "REJECTED",
      code: "LAST_ADMIN_REMOVAL_FORBIDDEN",
    });
  }, 120_000);
});
