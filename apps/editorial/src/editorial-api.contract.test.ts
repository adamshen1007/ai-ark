import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

import { InMemoryM06AuditStoreV1 } from "@ai-ark/audit";
import {
  canonicalJsonM03,
  computeM05HistoricalDraftClosureRecordFingerprint,
  deriveM03ExtractionIdV2,
  fingerprintM05,
  fingerprintM03M02InputProjectionV1,
  M03_FIELD_KEYS,
  M03_POLICY_VERSIONS,
  M04_MATERIAL_REQUIREMENTS_V1,
  M05_SECTION_KEYS,
  M05HistoricalDraftClosureV1Schema,
  M06_GLOBAL_AUTH_SCOPE_ID,
  M06_LIMITS,
  sha256HexM06,
  textKey,
  type AuthTransitionV1,
  type BlockerOverrideV1,
  type ClaimEvidenceLinkV1,
  type ClaimV1,
  type CurrentPublicationPointerV1,
  type DelegationGrantV1,
  type DraftSectionV1,
  type EditorialReviewWithGuardsV1,
  type EvidenceItemV1,
  type FieldReviewDecisionV1,
  type GlobalAuthGuardV1,
  type HistoricalDraftClosureReadPortV1,
  type IdentityApprovalClosurePortV1,
  type InvitationGrantV1,
  type M03FieldKey,
  type M05HistoricalDraftClosureV1,
  type M06AuthStorePortV1,
  type M06AuthTransitionTargetKind,
  type M06EditorialStorePortV1,
  type M06IdempotencyRecordV1,
  type M06IdempotencyTupleV1,
  type M06PublicationStorePortV1,
  type M06ResourceCommandGuardV1,
  type M06SerializableTxContextV1,
  type M06SessionRevokeReason,
  type M06TransactionPortV1,
  type PreAuthTransactionV1,
  type PrincipalRecordV1,
  type PrivatePublicationProvenanceV1,
  type PublicationOutboxEventV1,
  type PublicationSnapshotV1,
  type PublicationStatusTransitionV1,
  type ReviewBlockerV1,
  type ReviewerNoteV1,
  type RoleAssignmentV1,
  type SessionRecordV1,
  type SourceEvidenceReadPortV1,
} from "@ai-ark/contracts";
import {
  generateOpaqueId,
  hasForbiddenCorsHeaders,
  M06_CONTENT_SECURITY_POLICY,
  M06_CSRF_HEADER_NAME,
} from "@ai-ark/security";
import { createSignedTestAssertion } from "@ai-ark/security/test-authenticator";
import {
  EDITORIAL_CSS,
  M06_UNAPPROVED_DRAFT_BANNER_TEXT,
  PROGRESSIVE_CLIENT_SCRIPT,
} from "@ai-ark/ui";
import { afterEach, describe, expect, it } from "vitest";

import {
  assertProductionAuthConfigured,
  createProductionEditorialServer,
  validateProductionStartupConfig,
} from "../server.js";
import {
  startEditorialTestServer,
  type EditorialTestServerPortsV1,
  type RunningEditorialTestServerV1,
} from "../test-server.js";
import { M06_EXACT_HTTP_ROUTES } from "./handler.js";
import { classifyEvidenceSummaryItemForSourcePane } from "./review-query.js";

const hex40 = (ch: string) => ch.repeat(40);
const hex64 = (ch: string) => ch.repeat(64);
const sha256Hex = (value: string | Uint8Array): string =>
  createHash("sha256").update(value).digest("hex");

function must<T>(value: T | null | undefined, label = "value"): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

const TEST_ISSUER = "http://127.0.0.1:0/test-issuer";
const TEST_SIGNING_SECRET = "contract-test-hmac-secret-256bit";
const BOOTSTRAP_NONCE = "a".repeat(64);
const SOURCE_REV = hex40("a");
const T0 = "2026-11-10T10:00:00.000Z";
const T_FUTURE = "2026-11-10T18:00:00.000Z";
const TAX_VERSION = M03_POLICY_VERSIONS.taxonomyRegistryVersion;
const TAX_FP = M03_POLICY_VERSIONS.taxonomyRegistryFingerprint;

function buildValidM05Closure(options?: {
  readonly resourceIdentityId?: string;
  readonly resourceVersionIdentityId?: string;
  readonly sourceSnapshotId?: string;
  readonly regenerationToken?: string;
}): {
  readonly closure: M05HistoricalDraftClosureV1;
  readonly evidenceItems: readonly EvidenceItemV1[];
} {
  const resourceIdentityId = options?.resourceIdentityId ?? "res_1";
  const resourceVersionIdentityId = options?.resourceVersionIdentityId ?? "rvi_1";
  const sourceSnapshotId = options?.sourceSnapshotId ?? "snap_1";
  const regenerationToken = options?.regenerationToken ?? "regen-1";
  const xtrId = `xtr_${hex64("1")}`;

  const makeDocRef = (tag: string, lineStart: number) => ({
    kind: "DOCUMENT" as const,
    id: `src_${sha256Hex(`ref:${tag}:${sourceSnapshotId}`)}`,
    sourceSnapshotId,
    sourceEntryId: `ent_${tag}`,
    sourceDocumentId: `doc_${tag}`,
    ownership: "CANDIDATE_OWNED" as const,
    locator: {
      type: "LINE_RANGE" as const,
      path: "SKILL.md",
      startLine: lineStart,
      endLine: lineStart + 1,
    },
    contentHash: sha256Hex(`content:${tag}`),
    excerptHashOrNull: sha256Hex(`excerpt:${tag}`),
    excerptOrNull: `Evidence excerpt for ${tag}`,
  });

  const makeSnapRef = (tag: string) => ({
    kind: "SNAPSHOT_METADATA" as const,
    id: `src_${sha256Hex(`ref:${tag}:${sourceSnapshotId}`)}`,
    sourceSnapshotId,
    metadataFingerprintKind: "SOURCE_SNAPSHOT" as const,
    metadataFingerprint: hex64("1"),
    locator: { type: "SNAPSHOT_FIELD" as const, metadataKey: "immutableRevision" as const },
    contentHash: hex64("2"),
    excerptHashOrNull: null,
    excerptOrNull: null,
  });

  const refName = makeDocRef("name", 1);
  const refCreator = makeDocRef("creator", 5);
  const refVersion = makeDocRef("version", 10);
  const refRev = makeSnapRef("source_revision");
  const refLicense = makeDocRef("license", 15);
  const refOutcome = makeDocRef("outcome", 25);
  const refCapabilities = makeDocRef("capabilities", 30);
  const refInstall = makeDocRef("installation", 45);
  const refDeps = makeDocRef("dependencies", 55);
  const refPerms = makeDocRef("permissions", 65);
  const refCompat = makeDocRef("compatibility", 70);
  const refLimits = makeDocRef("limitations", 75);
  const refMaint = makeDocRef("maintenance", 80);

  const allSourceRefs = [
    refName,
    refCreator,
    refVersion,
    refRev,
    refLicense,
    refOutcome,
    refCapabilities,
    refInstall,
    refDeps,
    refPerms,
    refCompat,
    refLimits,
    refMaint,
  ].sort((left, right) => Buffer.compare(Buffer.from(left.id), Buffer.from(right.id)));

  const expectedPredecessorState = {
    mutableRecordVersions: {
      acquisitionJob: "1",
      controllingM02Job: "1",
      handoffMarker: "1",
      candidate: "1",
      resourceIdentity: "1",
      resourceVersionIdentity: "1",
      resourceSourceLink: "1",
      sourceRepositoryIdentity: "1",
      identityDecision: "1",
      candidateReviewState: "1",
      candidateRoot: "1",
    },
    fingerprintExpectations: {
      sourceSnapshot: hex64("1"),
      acquisitionResult: hex64("2"),
      resourceVersionObservation: hex64("3"),
      ownershipTopology: hex64("4"),
      reviewStateSet: hex64("5"),
      providerMetadata: hex64("6"),
    },
  };

  const m02Input = {
    handoff: {
      id: "hnd_1",
      resourceCandidateId: "rcn_1",
      resourceIdentityId,
      resourceVersionIdentityId,
      controllingM02JobId: "job_1",
      sourceSnapshotId,
      identityDecisionId: "idd_1",
      originType: "SYSTEM_IDENTITY_OPERATION" as const,
      logicalKey: "logical-1",
      state: "ACTIVE" as const,
      recordVersion: "1",
    },
    acquisitionJob: {
      id: "job_1",
      status: "COMPLETED" as const,
      currentStage: "INVENTORYING_SOURCE" as const,
      sourceSnapshotId,
      cancellationRequested: false,
      recordVersion: "1",
    },
    m02Job: {
      id: "job_1",
      jobLineageId: "lin_1",
      sourceSnapshotId,
      operationScope: "FULL_PIPELINE" as const,
      currentStage: "RESOLVING_IDENTITY" as const,
      reviewState: "NOT_REQUIRED" as const,
      supersessionState: "CONTROLLING" as const,
      supersededByJobIdOrNull: null,
      supersessionSequence: "1",
      controllingClassificationDecisionIdOrNull: "cls_1",
      jobScopeKey: hex64("1"),
      inputFingerprint: hex64("2"),
      classificationPolicyVersion: "cls-v1",
      identityPolicyVersion: "id-v1",
      analysisPolicyVersion: "an-v1",
      parserProfileVersion: "par-v1",
      promptBundleVersion: "prm-v1",
      analysisProviderAdapterIdOrNull: null,
      analysisModelIdOrNull: null,
      analysisMethodologyVersionOrNull: null,
      recordVersion: "1",
      replacement: {
        kind: "ORIGINAL" as const,
        reasonCodeOrNull: null,
        inputPayloadOrNull: null,
        inputFingerprintOrNull: null,
        sourceJobIdOrNull: null,
        sourceOperationScopeOrNull: null,
        requestedOperationScopeOrNull: null,
        predecessorJobIds: [] as [],
        originalSourceSnapshotIdOrNull: null,
        replacementSourceSnapshotIdOrNull: null,
      },
    },
    candidate: {
      id: "rcn_1",
      sourceSnapshotId,
      candidateRootId: "crt_1",
      candidateRootFingerprint: hex64("a"),
      candidateContentFingerprint: hex64("b"),
      reconciledClassificationRunId: "cls_1",
      classificationPolicyVersion: "cls-v1",
      identityPolicyVersion: "id-v1",
      identityOutcome: "NEW_RESOURCE" as const,
      status: "IDENTITY_RESOLVED" as const,
      resourceIdentityId,
      resourceVersionIdentityId,
      recordVersion: "1",
    },
    resourceIdentity: {
      id: resourceIdentityId,
      resourceType: "SKILL" as const,
      status: "ACTIVE" as const,
      reliableIdentityTokenOrNull: "example-skill",
      reliableTokenEvidenceIdOrNull: "tok_1",
      guardAnchorCandidateId: "rcn_1",
      recordVersion: "1",
    },
    resourceVersionIdentity: {
      id: resourceVersionIdentityId,
      resourceIdentityId,
      contentFingerprint: hex64("b"),
      firstObservedSourceSnapshotId: sourceSnapshotId,
      firstObservedCandidateRootId: "crt_1",
      firstObservedSourceRevision: SOURCE_REV,
      observationLabel: "snapshot:abcdef012345",
      status: "IDENTITY_RESOLVED" as const,
      recordVersion: "1",
    },
    observation: {
      id: "rvo_1",
      resourceVersionIdentityId,
      sourceSnapshotId,
      candidateRootId: "crt_1",
      resourceSourceLinkId: "rsl_1",
      sourceRepositoryId: "srp_1",
      provider: "github" as const,
      providerRepositoryId: "gh-123",
      normalizedRootPath: ".",
      immutableRevision: SOURCE_REV,
      observedAt: "2026-11-10T00:00:00.000Z",
    },
    sourceLink: {
      id: "rsl_1",
      sourceRepositoryId: "srp_1",
      normalizedRootPath: ".",
      targetResourceVersionId: resourceVersionIdentityId,
      relationship: "PRIMARY" as const,
      decisionId: "idd_1",
      state: "ACTIVE" as const,
      recordVersion: "1",
    },
    sourceRepository: {
      id: "srp_1",
      provider: "github" as const,
      providerRepositoryId: "gh-123",
      firstObservedSourceSnapshotId: sourceSnapshotId,
      recordVersion: "1",
    },
    identityDecision: {
      id: "idd_1",
      resourceCandidateId: "rcn_1",
      outcome: "NEW_RESOURCE" as const,
      matchedTierOrNull: "P1" as const,
      confidenceOrNull: 0.99,
      identityPolicyVersion: "id-v1",
      decisionSource: "DETERMINISTIC" as const,
      state: "ACTIVE" as const,
      recordVersion: "1",
    },
    candidateReviewState: {
      id: "mrs_1",
      groupIdOrNull: "grp_1",
      resourceCandidateId: "rcn_1",
      reviewState: "NOT_REQUIRED" as const,
      supersededByReviewIdOrNull: null,
      recordVersion: "1",
    },
    candidateRoot: {
      id: "crt_1",
      groupId: "grp_1",
      classificationRunId: "cls_1",
      sourceSnapshotId,
      normalizedRootPath: ".",
      candidateRootFingerprint: hex64("a"),
      candidateContentFingerprint: hex64("b"),
      state: "ACTIVE" as const,
      recordVersion: "1",
    },
  };

  const fieldValues: Record<M03FieldKey, unknown> = {
    canonical_skill_name: {
      normalizedName: textKey("Example Skill"),
      displayName: "Example Skill",
      sourceReferenceIds: [refName.id],
    },
    creator_candidates: [
      {
        kind: "CREATOR",
        displayName: "Ada Lovelace",
        normalizedHandleOrNull: null,
        basis: "SKILL_METADATA",
        verificationState: "UNVERIFIED",
        sourceReferenceIds: [refCreator.id],
      },
    ],
    organization_candidates: [],
    version: {
      state: "RESOLVED",
      selectedOrNull: {
        versionLabel: "1.0.0",
        normalizedVersionOrNull: "1.0.0",
        versionSource: "SEMVER_RELEASE",
        releaseChannel: "STABLE",
        sourceReferenceIds: [refVersion.id],
      },
      preferredCandidateIdOrNull: null,
    },
    source_revision: {
      provider: "GITHUB",
      providerRepositoryId: "gh-123",
      sourceSnapshotId,
      immutableRevision: SOURCE_REV,
      resourceVersionObservationId: "rvo_1",
      resourceSourceLinkId: "rsl_1",
      sourceReferenceIds: [refRev.id],
    },
    license: {
      state: "CONFIRMED",
      selectedOrNull: {
        sourceReferenceIds: [refLicense.id],
        spdxExpressionOrNull: "MIT",
        customTextHashOrNull: null,
      },
      preferredCandidateIdOrNull: null,
    },
    categories: [],
    outcome_candidate: {
      text: "Automates deterministic skill validation",
      normalizedKey: textKey("Automates deterministic skill validation"),
      proposalKind: "OUTCOME",
      targetFieldKey: "outcome_candidate",
      sourceReferenceIds: [refOutcome.id],
      taxonomyBinding: {
        mappingState: "TAXONOMY_CANDIDATE",
        taxonomyIdOrNull: null,
        taxonomyRegistryVersion: TAX_VERSION,
        taxonomyRegistryFingerprint: TAX_FP,
      },
    },
    capabilities: [
      {
        text: "Parses repository manifests",
        normalizedKey: textKey("Parses repository manifests"),
        proposalKind: "CAPABILITY",
        targetFieldKey: "capabilities",
        sourceReferenceIds: [refCapabilities.id],
        taxonomyBinding: {
          mappingState: "TAXONOMY_CANDIDATE",
          taxonomyIdOrNull: null,
          taxonomyRegistryVersion: TAX_VERSION,
          taxonomyRegistryFingerprint: TAX_FP,
        },
      },
    ],
    tasks: [],
    use_cases: [],
    target_user_candidates: { targetUsers: [], bestFor: [], notIdealFor: [] },
    installation: {
      state: "EXPLICIT_COMPLETE",
      paths: [
        {
          ordinal: 0,
          pathKind: "EXPLICIT_COMMANDS",
          labelOrNull: "CLI",
          startConditionOrNull: null,
          inferredMechanismOrNull: null,
          prerequisites: ["Node 22"],
          commands: [
            {
              ordinal: 0,
              commandTextOrNull: "pnpm add example-skill",
              commandTextState: "PRESENT",
              languageTagOrNull: "sh",
              sourceContentHash: sha256Hex("pnpm add example-skill"),
              sourceReferenceIds: [refInstall.id],
              safetyIndicators: [],
            },
          ],
          completionCueOrNull: "Run example-skill --version",
          sourceReferenceIds: [refInstall.id],
        },
      ],
    },
    configuration: [],
    dependencies: [
      {
        kind: "PACKAGE",
        ecosystemOrNull: "NPM",
        name: "zod",
        normalizedName: "zod",
        declaredConstraintOrNull: "3.24.0",
        scope: "REQUIRED",
        directness: "DIRECT_DECLARATION",
        sourceReferenceIds: [refDeps.id],
      },
    ],
    external_services: [],
    permissions: [
      {
        kind: "FILESYSTEM_READ",
        evidenceLevel: "EXPLICIT",
        scopeOrNull: "workspace",
        absenceClaim: false,
        sourceReferenceIds: [refPerms.id],
      },
    ],
    compatibility: [
      {
        subjectKind: "RUNTIME",
        subject: "Node.js",
        normalizedSubject: textKey("Node.js"),
        constraintOrNull: "22.x",
        evidenceClass: "SOURCE_DECLARATION",
        support: "SUPPORTED",
        sourceReferenceIds: [refCompat.id],
      },
    ],
    limitations: [
      {
        text: "Does not execute remote scripts",
        normalizedKey: textKey("Does not execute remote scripts"),
        kind: "EXPLICIT_LIMITATION",
        sourceAIProposalIdOrNull: null,
        sourceReferenceIds: [refLimits.id],
      },
    ],
    maintenance_signals: {
      archived: false,
      providerUpdatedAtOrNull: "2026-11-01T00:00:00.000Z",
      matchingReleaseOrTagDateOrNull: "2026-11-01T00:00:00.000Z",
      changelogPresent: true,
      currentChangelogEntryOrNull: "1.0.0",
      explicitDeprecation: false,
      predecessorMetadataComplete: true,
      sourceReferenceIds: [refMaint.id],
    },
  };

  const refByField: Partial<Record<M03FieldKey, string>> = {
    canonical_skill_name: refName.id,
    creator_candidates: refCreator.id,
    version: refVersion.id,
    source_revision: refRev.id,
    license: refLicense.id,
    outcome_candidate: refOutcome.id,
    capabilities: refCapabilities.id,
    installation: refInstall.id,
    dependencies: refDeps.id,
    permissions: refPerms.id,
    compatibility: refCompat.id,
    limitations: refLimits.id,
    maintenance_signals: refMaint.id,
  };

  const m02Summary = {
    handoffMarkerId: "hnd_1",
    controllingM02JobId: "job_1",
    identityDecisionId: "idd_1",
    m02ReviewStateId: "mrs_1",
    resourceCandidateId: "rcn_1",
    resourceIdentityId,
    resourceVersionIdentityId,
    resourceVersionObservationId: "rvo_1",
    resourceSourceLinkId: "rsl_1",
    sourceRepositoryId: "srp_1",
    candidateRootId: "crt_1",
    sourceSnapshotId,
    sourceRevision: SOURCE_REV,
    candidateContentFingerprint: hex64("b"),
    firstObservedSourceSnapshotId: sourceSnapshotId,
    firstObservedSourceRevision: SOURCE_REV,
  };
  const m02InputFingerprint = fingerprintM03M02InputProjectionV1(m02Input);
  const extractionId = deriveM03ExtractionIdV2({
    m02: m02Summary,
    inputFingerprint: hex64("d"),
    analysisResultFingerprint: hex64("e"),
  });

  const deterministicCandidates: M05HistoricalDraftClosureV1["acceptedBindingSnapshot"]["bundle"]["deterministicCandidates"][number][] =
    [];
  const candIdByField = new Map<M03FieldKey, string>();

  const addCandidate = (
    fieldKey: M03FieldKey,
    value: unknown,
    normalizedKey: string,
    sourceReferenceIds: readonly string[],
    claimClass: "SOURCE_FACT" | "REPOSITORY_METADATA" = "SOURCE_FACT",
    sourceType:
      "SKILL_METADATA" | "REPOSITORY_METADATA" | "SOURCE_REVISION_FALLBACK" = "SKILL_METADATA",
  ) => {
    const id = `cand_${sha256Hex(`${extractionId}:${fieldKey}:${normalizedKey}`)}`;
    deterministicCandidates.push({
      id,
      fieldKey,
      value,
      normalizedKey,
      extractorRefId: xtrId,
      supportNature: "EXACT",
      claimClass,
      sourceType,
      sourceReferenceIds: [...sourceReferenceIds],
      confidence: 1,
      warningCodes: [],
      candidateFingerprint: sha256Hex(canonicalJsonM03({ fieldKey, value })),
    });
    if (!candIdByField.has(fieldKey)) candIdByField.set(fieldKey, id);
  };

  addCandidate(
    "canonical_skill_name",
    fieldValues.canonical_skill_name,
    `name:${textKey("Example Skill")}`,
    [refName.id],
  );
  addCandidate(
    "creator_candidates",
    (fieldValues.creator_candidates as unknown[])[0],
    `attribution:CREATOR:${textKey("Ada Lovelace")}`,
    [refCreator.id],
  );
  addCandidate(
    "version",
    (fieldValues.version as { selectedOrNull: unknown }).selectedOrNull,
    "version:1.0.0",
    [refVersion.id],
  );
  addCandidate(
    "source_revision",
    fieldValues.source_revision,
    `revision:${SOURCE_REV}`,
    [refRev.id],
    "REPOSITORY_METADATA",
    "SOURCE_REVISION_FALLBACK",
  );
  addCandidate(
    "license",
    (fieldValues.license as { selectedOrNull: unknown }).selectedOrNull,
    "license:MIT",
    [refLicense.id],
  );
  addCandidate(
    "outcome_candidate",
    fieldValues.outcome_candidate,
    `semantic:OUTCOME:${textKey("Automates deterministic skill validation")}`,
    [refOutcome.id],
  );
  addCandidate(
    "capabilities",
    (fieldValues.capabilities as unknown[])[0],
    `semantic:CAPABILITY:${textKey("Parses repository manifests")}`,
    [refCapabilities.id],
  );
  addCandidate(
    "installation",
    (fieldValues.installation as { paths: unknown[] }).paths[0],
    `struct:${fingerprintM05({
      ordinal: 0,
      pathKind: "EXPLICIT_COMMANDS",
      labelOrNull: "CLI",
      startConditionOrNull: null,
      inferredMechanismOrNull: null,
      prerequisites: ["Node 22"],
      commands: [
        {
          ordinal: 0,
          commandTextOrNull: "pnpm add example-skill",
          commandTextState: "PRESENT",
          languageTagOrNull: "sh",
          sourceContentHash: sha256Hex("pnpm add example-skill"),
          safetyIndicators: [],
        },
      ],
      completionCueOrNull: "Run example-skill --version",
    })}`,
    [refInstall.id],
  );
  addCandidate(
    "dependencies",
    (fieldValues.dependencies as unknown[])[0],
    `struct:${fingerprintM05({
      kind: "PACKAGE",
      ecosystemOrNull: "NPM",
      normalizedName: "zod",
      declaredConstraintOrNull: "3.24.0",
      scope: "REQUIRED",
      directness: "DIRECT_DECLARATION",
    })}`,
    [refDeps.id],
  );
  addCandidate(
    "permissions",
    (fieldValues.permissions as unknown[])[0],
    `struct:${fingerprintM05({
      kind: "FILESYSTEM_READ",
      evidenceLevel: "EXPLICIT",
      scopeOrNull: "workspace",
      absenceClaim: false,
    })}`,
    [refPerms.id],
  );
  addCandidate(
    "compatibility",
    (fieldValues.compatibility as unknown[])[0],
    `struct:${fingerprintM05({
      subjectKind: "RUNTIME",
      normalizedSubject: textKey("Node.js"),
      constraintOrNull: "22.x",
      evidenceClass: "SOURCE_DECLARATION",
      support: "SUPPORTED",
    })}`,
    [refCompat.id],
  );
  addCandidate(
    "limitations",
    (fieldValues.limitations as unknown[])[0],
    `limitation:EXPLICIT_LIMITATION:${textKey("Does not execute remote scripts")}`,
    [refLimits.id],
  );
  addCandidate(
    "maintenance_signals",
    { kind: "ARCHIVED", value: false, sourceReferenceIds: [refMaint.id] },
    `struct:${fingerprintM05({ kind: "ARCHIVED", value: false })}`,
    [refMaint.id],
    "REPOSITORY_METADATA",
    "REPOSITORY_METADATA",
  );
  deterministicCandidates.sort((a, b) => Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));

  const populatedFields = new Set<M03FieldKey>([
    "canonical_skill_name",
    "creator_candidates",
    "version",
    "source_revision",
    "license",
    "outcome_candidate",
    "capabilities",
    "installation",
    "dependencies",
    "permissions",
    "compatibility",
    "limitations",
    "maintenance_signals",
  ]);

  const m03Fields = M03_FIELD_KEYS.map((fieldKey) => {
    if (populatedFields.has(fieldKey)) {
      const refId = must(refByField[fieldKey]);
      const candId = must(candIdByField.get(fieldKey));
      const isRepoMeta = fieldKey === "source_revision" || fieldKey === "maintenance_signals";
      return {
        fieldKey,
        value: fieldValues[fieldKey],
        status: "EXPLICIT" as const,
        claimClass: isRepoMeta ? ("REPOSITORY_METADATA" as const) : ("SOURCE_FACT" as const),
        confidence: 1,
        deterministicCandidateIds: [candId],
        aiProposalIds: [],
        evidenceIds: [refId],
        conflictIds: [],
        warningCodes: [],
        extractorRefs: [xtrId],
      };
    }
    return {
      fieldKey,
      value: fieldValues[fieldKey],
      status: "MISSING" as const,
      claimClass: "NO_CLAIM" as const,
      confidence: null,
      deterministicCandidateIds: [],
      aiProposalIds: [],
      evidenceIds: [],
      conflictIds: [],
      warningCodes: [],
      extractorRefs: [xtrId],
    };
  });

  const bundleCore = {
    schemaVersion: "M03_EXTRACTION_V2" as const,
    extractionId,
    requestFingerprint: hex64("1"),
    inputFingerprint: hex64("d"),
    m02: m02Summary,
    expectedPredecessorState,
    policyVersions: { ...M03_POLICY_VERSIONS },
    analysisConfiguration: {
      mode: "DISABLED" as const,
      operation: "NORMALIZE_STRUCTURED_EXTRACTION" as const,
      providerAdapterNameOrNull: null,
      providerAdapterVersionOrNull: null,
      providerNameOrNull: null,
      modelNameOrNull: null,
      deterministicSettings: {},
      subOperationPlan: [] as [],
    },
    analysisConfigurationFingerprint: hex64("c"),
    analysisResultFingerprint: hex64("e"),
    sourceInventoryFingerprint: hex64("f"),
    sourceReferences: allSourceRefs,
    extractorRefs: [
      {
        id: xtrId,
        kind: "DETERMINISTIC_PARSER" as const,
        name: "deterministic-parser",
        semanticVersion: "1.0.0",
        ownedFieldKeys: [...M03_FIELD_KEYS],
        configurationFingerprint: hex64("3"),
        codeBundleFingerprint: hex64("4"),
      },
    ],
    deterministicCandidates,
    conflicts: [],
    analysisAttempts: [],
    aiProposals: [],
    fields: m03Fields,
    aggregateStatus: "COMPLETED" as const,
    m04Bindability: "BINDABLE" as const,
    laterProgressionBlockers: [],
    warningCodes: [],
    m02InputProjection: m02Input,
    m02InputProjectionFingerprint: m02InputFingerprint,
  };
  const outputFingerprint = sha256Hex(canonicalJsonM03(bundleCore));
  const bundle = { ...bundleCore, outputFingerprint, createdAt: T0 };

  const evidenceItems: EvidenceItemV1[] = [];
  const evidenceByRefId = new Map<string, EvidenceItemV1>();
  for (const ref of allSourceRefs) {
    const isSnap = ref.kind === "SNAPSHOT_METADATA";
    const rawItem = {
      schemaVersion: "M04_EVIDENCE_ITEM_V1" as const,
      extractionId,
      m03SourceReferenceId: ref.id,
      sourceSnapshotId,
      sourceRevision: SOURCE_REV,
      evidenceType: isSnap ? ("REPOSITORY_METADATA" as const) : ("SOURCE_TEXT" as const),
      locatorOrNull: ref.locator,
      sourceEntryIdOrNull: isSnap ? null : ref.sourceEntryId,
      sourceDocumentIdOrNull: isSnap ? null : ref.sourceDocumentId,
      contentFingerprint: isSnap ? ref.metadataFingerprint : ref.contentHash,
      excerptState: isSnap ? ("NOT_APPLICABLE" as const) : ("RETAINED_INTERNAL" as const),
      excerptOrNull: isSnap ? null : ref.excerptOrNull,
      visibility: "INTERNAL_EVIDENCE" as const,
      displayAuthorization: "NOT_GRANTED" as const,
    };
    const id = `evi_${fingerprintM05(rawItem)}`;
    const withId = { ...rawItem, id };
    const item = { ...withId, recordFingerprint: fingerprintM05(withId) } as EvidenceItemV1;
    evidenceItems.push(item);
    evidenceByRefId.set(ref.id, item);
  }
  evidenceItems.sort((a, b) => Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));

  const claims: ClaimV1[] = [];
  const claimByField = new Map<M03FieldKey, ClaimV1>();
  const links: ClaimEvidenceLinkV1[] = [];
  for (const fieldKey of M03_FIELD_KEYS) {
    if (!populatedFields.has(fieldKey)) continue;
    const candId = must(candIdByField.get(fieldKey));
    const refId = must(refByField[fieldKey]);
    const isRepoMeta = fieldKey === "source_revision" || fieldKey === "maintenance_signals";
    const claimCore = {
      schemaVersion: "M04_CLAIM_V1" as const,
      extractionId,
      resourceIdentityId,
      resourceVersionIdentityId,
      fieldKey,
      value: fieldValues[fieldKey],
      claimClass: isRepoMeta ? ("REPOSITORY_METADATA" as const) : ("SOURCE_FACT" as const),
      status: "SUPPORTED" as const,
      confidenceOrNull: 1,
      deterministicCandidateIds: [candId],
      aiProposalIds: [],
      conflictIds: [],
      warningCodes: [],
    };
    const claimId = `clm_${fingerprintM05(claimCore)}`;
    const claimWithId = { ...claimCore, id: claimId };
    const claim: ClaimV1 = { ...claimWithId, recordFingerprint: fingerprintM05(claimWithId) };
    claims.push(claim);
    claimByField.set(fieldKey, claim);

    const ev = must(evidenceByRefId.get(refId));
    const linkCore = {
      schemaVersion: "M04_CLAIM_EVIDENCE_LINK_V1" as const,
      claimId,
      evidenceItemId: ev.id,
      m03SourceReferenceId: refId,
      relationship: "SUPPORTS" as const,
      ordinal: 0,
    };
    const linkId = `cel_${fingerprintM05(linkCore)}`;
    const linkWithId = { ...linkCore, id: linkId };
    links.push({ ...linkWithId, recordFingerprint: fingerprintM05(linkWithId) });
  }

  const requirements = M04_MATERIAL_REQUIREMENTS_V1.map(([key, fields]) => {
    const matchedClaims = fields.flatMap((fk) => {
      const c = claimByField.get(fk);
      return c === undefined ? [] : [c];
    });
    const matchedEvIds = matchedClaims.flatMap((c) =>
      links.filter((l) => l.claimId === c.id).map((l) => l.evidenceItemId),
    );
    return {
      key,
      status: "COVERED" as const,
      claimIds: matchedClaims.map((c) => c.id),
      evidenceItemIds: matchedEvIds,
    };
  });
  const completenessCore = {
    schemaVersion: "M04_EVIDENCE_COMPLETENESS_V1" as const,
    registryVersion: "m04-material-fields-v1" as const,
    totalRequirements: 11 as const,
    coveredRequirements: 11,
    coverageBasisPoints: 10000,
    requirements,
    unresolvedConflictIds: [],
    blockingRequirementKeys: [],
    m05Progression: "ELIGIBLE" as const,
  };
  const completenessId = `cmp_${fingerprintM05(completenessCore)}`;
  const completenessWithId = { ...completenessCore, id: completenessId };
  const completeness = {
    ...completenessWithId,
    recordFingerprint: fingerprintM05(completenessWithId),
  };

  const bindingPreimage = {
    schemaVersion: "M04_BINDING_ID_V1" as const,
    extractionId,
    logicalPayloadSha256: hex64("9"),
    evidencePolicyVersion: "m04-evidence-policy-v1" as const,
    materialFieldRegistryVersion: "m04-material-fields-v1" as const,
    evidenceItemIds: evidenceItems.map((e) => e.id),
    claimIds: claims.map((c) => c.id),
    linkIds: links.map((l) => l.id),
    completenessId,
  };
  const bindingFingerprint = fingerprintM05(bindingPreimage);
  const bindingId = `bnd_${bindingFingerprint}`;
  const acceptedResultCore = { kind: "ACCEPTED" as const, bindingId, extractionId, completenessId };
  const acceptedResultRecord = {
    schemaVersion: "M04_RESULT_V1" as const,
    resultId: `m4r_${fingerprintM05(acceptedResultCore)}`,
    ...acceptedResultCore,
  };
  const semanticRequest = {
    schemaVersion: "M04_EVIDENCE_BINDING_REQUEST_V1" as const,
    extractionId,
    expectedM03OutputFingerprint: outputFingerprint,
    expectedResourceIdentityId: resourceIdentityId,
    expectedResourceVersionIdentityId: resourceVersionIdentityId,
    expectedSourceSnapshotId: sourceSnapshotId,
    expectedSourceRevision: SOURCE_REV,
    expectedPredecessorState,
    evidencePolicyVersion: "m04-evidence-policy-v1" as const,
    materialFieldRegistryVersion: "m04-material-fields-v1" as const,
  };
  const acceptedBindingSnapshot = {
    schemaVersion: "M05_ACCEPTED_BINDING_SNAPSHOT_V1" as const,
    bindingPreimage,
    acceptedResultRecord,
    bundle,
    semanticRequest,
    evidenceItems,
    claims,
    links,
    completeness,
  };

  const policyArtifacts = {
    schemaVersion: "M05_POLICY_ARTIFACTS_V1" as const,
    policyVersion: "m05-draft-policy-v1" as const,
    methodologyVersion: "m05-draft-methodology-v1" as const,
    promptBundleVersion: "m05-draft-prompt-v1" as const,
    promptUtf8Hex: Buffer.from("trusted-prompt", "utf8").toString("hex"),
    atomTemplateUtf8Hex: Buffer.from("trusted-template", "utf8").toString("hex"),
    providerConfigOrNull: null,
  };
  const canonicalRequest = {
    schemaVersion: "M05_GENERATE_DRAFT_REQUEST_V1" as const,
    idempotencyKey: `m05-idem-${regenerationToken}`,
    bindingId,
    extractionId,
    expectedBindingFingerprint: bindingFingerprint,
    mode: "DETERMINISTIC" as const,
    regenerationToken,
    policyVersion: "m05-draft-policy-v1" as const,
    methodologyVersion: "m05-draft-methodology-v1" as const,
    promptBundleVersion: "m05-draft-prompt-v1" as const,
    providerConfigIdOrNull: null,
  };

  const linksByClaim = new Map<string, ClaimEvidenceLinkV1[]>();
  for (const link of links) {
    const arr = linksByClaim.get(link.claimId) ?? [];
    arr.push(link);
    linksByClaim.set(link.claimId, arr);
  }
  const makeItem = (
    fieldKey: M03FieldKey,
    pointer: string,
    templateId: DraftSectionV1["items"][number]["templateId"],
    text: string,
  ): DraftSectionV1["items"][number] => {
    const claim = must(claimByField.get(fieldKey));
    const claimLinks = linksByClaim.get(claim.id) ?? [];
    return {
      atomId: `dat_${fingerprintM05({
        claimId: claim.id,
        pointer,
        templateId,
        policyVersion: "m05-draft-policy-v1",
      })}`,
      templateId,
      text,
      claimIds: [claim.id],
      evidenceLinkIds: claimLinks.map((l) => l.id),
      evidenceItemIds: claimLinks.map((l) => l.evidenceItemId),
      originalClaimClasses: [claim.claimClass],
      originalStatuses: [claim.status],
      displayClass:
        claim.claimClass === "REPOSITORY_METADATA" ? "REPOSITORY_METADATA" : "SOURCE_FACT",
      qualifierCodes: [...claim.warningCodes],
    };
  };

  const provenanceItem: DraftSectionV1["items"][number] = {
    atomId: `dat_${fingerprintM05({
      bindingId,
      extractionId,
      templateId: "PROVENANCE",
      policyVersion: "m05-draft-policy-v1",
    })}`,
    templateId: "PROVENANCE",
    text: `Source revision ${SOURCE_REV}; binding ${bindingId}; evidence index contains ${String(evidenceItems.length)} items and ${String(links.length)} links.`,
    claimIds: [],
    evidenceLinkIds: links.map((l) => l.id),
    evidenceItemIds: evidenceItems.map((e) => e.id),
    originalClaimClasses: [],
    originalStatuses: [],
    displayClass: "PROVENANCE_METADATA",
    qualifierCodes: [],
  };

  const sections: DraftSectionV1[] = M05_SECTION_KEYS.map((key) => {
    switch (key) {
      case "IDENTITY":
        return {
          key,
          state: "PRESENT",
          items: [
            makeItem("canonical_skill_name", "", "SOURCE_DECLARATION", "Example Skill"),
            makeItem(
              "creator_candidates",
              "/0",
              "SOURCE_DECLARATION",
              "Ada Lovelace (SKILL_METADATA; UNVERIFIED)",
            ),
            makeItem(
              "version",
              "",
              "SOURCE_DECLARATION",
              "1.0.0 (RESOLVED; SEMVER_RELEASE; STABLE)",
            ),
            makeItem("license", "", "SOURCE_DECLARATION", "MIT"),
            makeItem("source_revision", "", "METADATA_VALUE", SOURCE_REV),
          ],
          omittedItemCount: 0,
        };
      case "OUTCOME_STATEMENT":
        return {
          key,
          state: "PRESENT",
          items: [
            makeItem(
              "outcome_candidate",
              "",
              "SOURCE_DECLARATION",
              "Automates deterministic skill validation (OUTCOME; TAXONOMY_CANDIDATE; taxonomy not provided)",
            ),
          ],
          omittedItemCount: 0,
        };
      case "BEST_FOR":
      case "SUGGESTED_TASKS":
      case "USE_CASES":
        return { key, state: "NOT_PROVIDED", items: [], omittedItemCount: 0 };
      case "NOT_IDEAL_FOR":
        return {
          key,
          state: "PRESENT",
          items: [
            makeItem(
              "limitations",
              "/0",
              "LIMITATION",
              "Does not execute remote scripts (EXPLICIT_LIMITATION)",
            ),
          ],
          omittedItemCount: 0,
        };
      case "CAPABILITIES":
        return {
          key,
          state: "PRESENT",
          items: [
            makeItem(
              "capabilities",
              "/0",
              "SOURCE_DECLARATION",
              "Parses repository manifests (CAPABILITY; TAXONOMY_CANDIDATE; taxonomy not provided)",
            ),
          ],
          omittedItemCount: 0,
        };
      case "INSTALLATION":
        return {
          key,
          state: "PRESENT",
          items: [
            makeItem(
              "installation",
              "/paths/0",
              "INSTALLATION_PATH",
              "Path 1; EXPLICIT_COMMANDS; CLI; Prerequisites: Node 22; Command: pnpm add example-skill; Language: sh; Completion: Run example-skill --version",
            ),
          ],
          omittedItemCount: 0,
        };
      case "COMPATIBILITY":
        return {
          key,
          state: "PRESENT",
          items: [
            makeItem(
              "compatibility",
              "/0",
              "SOURCE_DECLARATION",
              "RUNTIME: Node.js (SUPPORTED; 22.x; SOURCE_DECLARATION)",
            ),
          ],
          omittedItemCount: 0,
        };
      case "DEPENDENCIES":
        return {
          key,
          state: "PRESENT",
          items: [
            makeItem(
              "dependencies",
              "/0",
              "SOURCE_DECLARATION",
              "PACKAGE/NPM: zod 3.24.0 (REQUIRED, DIRECT_DECLARATION)",
            ),
          ],
          omittedItemCount: 0,
        };
      case "PERMISSIONS":
        return {
          key,
          state: "PRESENT",
          items: [
            makeItem(
              "permissions",
              "/0",
              "SOURCE_DECLARATION",
              "FILESYSTEM_READ (EXPLICIT; workspace)",
            ),
          ],
          omittedItemCount: 0,
        };
      case "LIMITATIONS":
        return {
          key,
          state: "PRESENT",
          items: [
            makeItem(
              "limitations",
              "/0",
              "LIMITATION",
              "Does not execute remote scripts (EXPLICIT_LIMITATION)",
            ),
          ],
          omittedItemCount: 0,
        };
      case "MAINTENANCE":
        return {
          key,
          state: "PRESENT",
          items: [
            makeItem(
              "maintenance_signals",
              "",
              "METADATA_VALUE",
              "Archived: false; provider updated: 2026-11-01T00:00:00.000Z; matching release or tag: 2026-11-01T00:00:00.000Z; changelog present: true; current changelog entry: 1.0.0; explicitly deprecated: false; predecessor metadata complete: true",
            ),
          ],
          omittedItemCount: 0,
        };
      case "SOURCE_AND_EVIDENCE":
        return { key, state: "PRESENT", items: [provenanceItem], omittedItemCount: 0 };
    }
  });

  const promptArtifactSha256 = sha256Hex(Buffer.from(policyArtifacts.promptUtf8Hex, "hex"));
  const atomTemplateArtifactSha256 = sha256Hex(
    Buffer.from(policyArtifacts.atomTemplateUtf8Hex, "hex"),
  );
  const sourceFingerprint = fingerprintM05(acceptedBindingSnapshot);
  const policyFingerprint = fingerprintM05({
    policyVersion: policyArtifacts.policyVersion,
    methodologyVersion: policyArtifacts.methodologyVersion,
    promptBundleVersion: policyArtifacts.promptBundleVersion,
    promptArtifactSha256,
    atomTemplateArtifactSha256,
    providerConfigFingerprintOrNull: null,
  });
  const inputFingerprint = fingerprintM05({
    schemaVersion: "M05_INPUT_V1",
    sourceFingerprint,
    policyFingerprint,
  });
  const generationFingerprint = fingerprintM05({
    schemaVersion: "M05_GENERATION_V1",
    inputFingerprint,
    mode: canonicalRequest.mode,
    regenerationToken: canonicalRequest.regenerationToken,
  });

  const provenanceIndex = {
    schemaVersion: "M05_PROVENANCE_INDEX_V1" as const,
    lineage: {
      bindingId,
      extractionId,
      resourceIdentityId,
      resourceVersionIdentityId,
      sourceSnapshotId,
      sourceRevision: SOURCE_REV,
      m03OutputFingerprint: outputFingerprint,
      completenessId,
      completenessRecordFingerprint: completeness.recordFingerprint,
    },
    policy: {
      policyVersion: policyArtifacts.policyVersion,
      methodologyVersion: policyArtifacts.methodologyVersion,
      promptBundleVersion: policyArtifacts.promptBundleVersion,
      promptArtifactSha256,
      atomTemplateArtifactSha256,
      providerConfigFingerprintOrNull: null,
      providerOrNull: null,
      modelOrNull: null,
    },
    claimBindings: claims.map((c) => {
      const claimLinks = linksByClaim.get(c.id) ?? [];
      return {
        claimId: c.id,
        fieldKey: c.fieldKey,
        originalClass: c.claimClass,
        originalStatus: c.status,
        qualifierCodes: [...c.warningCodes],
        evidenceLinkIds: claimLinks.map((l) => l.id),
        evidenceItemIds: claimLinks.map((l) => l.evidenceItemId),
      };
    }),
    omissions: [],
  };

  const label = "AI-generated draft — human review required" as const;
  const state = "UNAPPROVED" as const;
  const outputFingerprintM05 = fingerprintM05({
    schemaVersion: "M05_OUTPUT_V1",
    label,
    state,
    sections,
    provenanceIndex,
  });
  const revisionId = `drv_${fingerprintM05({
    schemaVersion: "M05_REVISION_ID_V1",
    generationFingerprint,
    outputFingerprint: outputFingerprintM05,
  })}`;
  const draftWithoutRecordFp = {
    schemaVersion: "M05_DRAFT_REVISION_V1" as const,
    revisionId,
    inputFingerprint,
    generationFingerprint,
    outputFingerprint: outputFingerprintM05,
    bindingId,
    extractionId,
    sourceFingerprint,
    policyFingerprint,
    mode: "DETERMINISTIC" as const,
    regenerationToken,
    label,
    state,
    sections,
    provenanceIndex,
    generatedAt: T0,
    metrics: {
      providerOrNull: null,
      modelOrNull: null,
      attemptCount: 0 as const,
      durationMs: 12,
      inputTokensOrNull: null,
      outputTokensOrNull: null,
    },
  };
  const draftRevision = {
    ...draftWithoutRecordFp,
    recordFingerprint: fingerprintM05(draftWithoutRecordFp),
  };

  const canonicalInput = {
    schemaVersion: "M05_PERSISTED_INPUT_V1" as const,
    source: acceptedBindingSnapshot,
    policy: policyArtifacts,
  };
  const canonicalInputBytes = Buffer.from(canonicalJsonM03(canonicalInput), "utf8");
  const canonicalInputSha256 = sha256Hex(canonicalInputBytes);
  const canonicalRequestFingerprint = fingerprintM05(canonicalRequest);
  const chunkCount = Math.ceil(canonicalInputBytes.byteLength / 65_536);
  const chunkSha256s: string[] = [];
  for (let ordinal = 0; ordinal < chunkCount; ordinal += 1) {
    const start = ordinal * 65_536;
    const end = Math.min(canonicalInputBytes.byteLength, start + 65_536);
    chunkSha256s.push(sha256Hex(canonicalInputBytes.subarray(start, end)));
  }

  const inputManifest = {
    schemaVersion: "M05_INPUT_MANIFEST_V1" as const,
    inputFingerprint,
    sourceFingerprint,
    policyFingerprint,
    payloadSha256: canonicalInputSha256,
    byteLength: canonicalInputBytes.byteLength,
    chunkCount,
    chunkHashes: chunkSha256s,
  };

  const closureWithoutFp = {
    schemaVersion: "M05_HISTORICAL_DRAFT_CLOSURE_V1" as const,
    canonicalRequest,
    draftRevision,
    acceptedBindingSnapshot,
    policyArtifacts,
    inputManifest,
    canonicalInput,
    canonicalInputSha256,
    canonicalRequestFingerprint,
    inputFingerprint,
    sourceFingerprint,
    policyFingerprint,
    generationFingerprint,
    outputFingerprint: outputFingerprintM05,
  };
  const closure = M05HistoricalDraftClosureV1Schema.parse({
    ...closureWithoutFp,
    recordFingerprint: computeM05HistoricalDraftClosureRecordFingerprint(closureWithoutFp),
  });
  return { closure, evidenceItems };
}

class InMemoryContractHarness {
  public globalGuard: GlobalAuthGuardV1 = {
    id: "global-auth",
    authSetVersion: 1,
    bootstrapCompleted: false,
  };
  public readonly principals = new Map<string, PrincipalRecordV1>();
  public readonly invitations = new Map<string, InvitationGrantV1>();
  public readonly roleAssignments = new Map<string, RoleAssignmentV1>();
  public readonly delegations = new Map<string, DelegationGrantV1>();
  public readonly authTransitions: AuthTransitionV1[] = [];
  public readonly sessions = new Map<string, SessionRecordV1>();
  public readonly preAuthTransactions = new Map<string, PreAuthTransactionV1>();
  public readonly reviewSources = new Map<string, M05HistoricalDraftClosureV1>();
  public readonly resourceGuards = new Map<string, M06ResourceCommandGuardV1>();
  public readonly pointers = new Map<string, CurrentPublicationPointerV1>();
  public readonly reviews = new Map<string, EditorialReviewWithGuardsV1>();
  public readonly decisions: FieldReviewDecisionV1[] = [];
  public readonly notes: ReviewerNoteV1[] = [];
  public readonly blockers: ReviewBlockerV1[] = [];
  public readonly overrides: BlockerOverrideV1[] = [];
  public readonly idempotency = new Map<string, M06IdempotencyRecordV1>();
  public readonly snapshots = new Map<string, PublicationSnapshotV1>();
  public readonly privateProvenances = new Map<string, PrivatePublicationProvenanceV1>();
  public readonly statusTransitions: PublicationStatusTransitionV1[] = [];
  public readonly outboxEvents: PublicationOutboxEventV1[] = [];
  public readonly closures = new Map<string, M05HistoricalDraftClosureV1>();
  public readonly auditStore = new InMemoryM06AuditStoreV1();
  public readonly evidenceAuditReads: string[] = [];
  public nowIso = T0;

  public constructor() {
    void this.auditStore.initializeHead(
      { txId: "seed", attempt: 1, dbNowIso: T0 },
      "GLOBAL_AUTH",
      M06_GLOBAL_AUTH_SCOPE_ID,
    );
  }

  public readonly txPort: M06TransactionPortV1 = {
    withSerializableTransaction: async <T>(
      work: (tx: M06SerializableTxContextV1) => Promise<T>,
    ): Promise<T> => {
      const tx: M06SerializableTxContextV1 = {
        txId: generateOpaqueId("tx_"),
        attempt: 1,
        dbNowIso: this.nowIso,
      };
      return work(tx);
    },
  };

  public readonly authStore: M06AuthStorePortV1 = {
    lockGlobalAuthGuard: () => Promise.resolve({ ...this.globalGuard }),
    updateGlobalAuthGuard: (_tx, expected, next) => {
      if (this.globalGuard.authSetVersion !== expected) throw new Error("OCC");
      this.globalGuard = { ...next };
      return Promise.resolve({ ...this.globalGuard });
    },
    lockPrincipalsAndSessionsInOrder: (_tx, principalIds, sessionIds) =>
      Promise.resolve({
        principals: principalIds
          .map((id) => this.principals.get(id))
          .filter((p): p is PrincipalRecordV1 => p !== undefined),
        sessions: sessionIds
          .map((id) => this.sessions.get(id))
          .filter((s): s is SessionRecordV1 => s !== undefined),
      }),
    findPrincipalByIssuerSubject: (_tx, issuer, subject) =>
      Promise.resolve(
        [...this.principals.values()].find((p) => p.issuer === issuer && p.subject === subject),
      ),
    findPrincipalById: (_tx, id) => Promise.resolve(this.principals.get(id)),
    insertPrincipal: (_tx, principal) => {
      this.principals.set(principal.principalId, principal);
      return Promise.resolve();
    },
    updatePrincipal: (_tx, expected, next) => {
      const cur = this.principals.get(next.principalId);
      if (cur?.roleAssignmentsVersion !== expected) throw new Error("OCC");
      this.principals.set(next.principalId, next);
      return Promise.resolve();
    },
    countAllAuthRecordsForBootstrap: () =>
      Promise.resolve({
        principals: this.principals.size,
        invitations: this.invitations.size,
        roleAssignments: this.roleAssignments.size,
      }),
    insertInvitation: (_tx, inv) => {
      this.invitations.set(inv.invitationId, inv);
      return Promise.resolve();
    },
    findInvitationById: (_tx, id) => Promise.resolve(this.invitations.get(id)),
    listInvitationsForIssuerSubject: (_tx, issuer, subject) =>
      Promise.resolve(
        [...this.invitations.values()].filter((i) => i.issuer === issuer && i.subject === subject),
      ),
    insertRoleAssignment: (_tx, assignment) => {
      this.roleAssignments.set(assignment.assignmentId, assignment);
      return Promise.resolve();
    },
    listRoleAssignmentsForPrincipal: (_tx, principalId) =>
      Promise.resolve(
        [...this.roleAssignments.values()].filter((r) => r.principalId === principalId),
      ),
    listAllGlobalAdminAssignments: () =>
      Promise.resolve(
        [...this.roleAssignments.values()].filter(
          (r) => r.role === "ADMIN" && r.scopeKind === "GLOBAL",
        ),
      ),
    insertDelegation: (_tx, delegation) => {
      this.delegations.set(delegation.delegationId, delegation);
      return Promise.resolve();
    },
    findDelegationById: (_tx, id) => Promise.resolve(this.delegations.get(id)),
    listDelegationsForPrincipalReview: (_tx, principalId, reviewId) =>
      Promise.resolve(
        [...this.delegations.values()].filter(
          (d) => d.principalId === principalId && d.reviewId === reviewId,
        ),
      ),
    insertAuthTransition: (_tx, transition) => {
      this.authTransitions.push(transition);
      return Promise.resolve();
    },
    listAuthTransitionsForTargets: (_tx, targetKind: M06AuthTransitionTargetKind, targetIds) => {
      const set = new Set(targetIds);
      return Promise.resolve(
        this.authTransitions.filter((t) => t.targetKind === targetKind && set.has(t.targetId)),
      );
    },
    insertSession: (_tx, session) => {
      this.sessions.set(session.sessionId, session);
      return Promise.resolve();
    },
    findSessionByTokenSha256: (_tx, sha) =>
      Promise.resolve([...this.sessions.values()].find((s) => s.sessionTokenSha256 === sha)),
    findSessionById: (_tx, id) => Promise.resolve(this.sessions.get(id)),
    updateSession: (_tx, expected, next) => {
      const cur = this.sessions.get(next.sessionId);
      if (cur?.sessionVersion !== expected) throw new Error("OCC");
      this.sessions.set(next.sessionId, next);
      return Promise.resolve();
    },
    revokeAllSessionsForPrincipal: (
      _tx,
      principalId,
      revokedAt,
      reason: M06SessionRevokeReason,
    ) => {
      let count = 0;
      for (const [id, s] of this.sessions.entries()) {
        if (s.principalId === principalId && s.revokedAtOrNull === null) {
          this.sessions.set(id, {
            ...s,
            sessionVersion: s.sessionVersion + 1,
            revokedAtOrNull: revokedAt,
            revokedReasonOrNull: reason,
          });
          count += 1;
        }
      }
      return Promise.resolve(count);
    },
    savePreAuthTransaction: (tx) => {
      this.preAuthTransactions.set(tx.transactionId, tx);
      return Promise.resolve();
    },
    consumePreAuthTransaction: (id, consumedAt) => {
      const existing = this.preAuthTransactions.get(id);
      if (existing?.consumedAtOrNull !== null) {
        return Promise.resolve(undefined);
      }
      const consumed = { ...existing, consumedAtOrNull: consumedAt };
      this.preAuthTransactions.set(id, consumed);
      return Promise.resolve(consumed);
    },
    deletePreAuthTransaction: (id) => {
      this.preAuthTransactions.delete(id);
      return Promise.resolve();
    },
  };

  private idemKey(tuple: M06IdempotencyTupleV1): string {
    return `${tuple.principalId}|${tuple.commandKind}|${tuple.objectScopeKind}|${tuple.objectScopeId}|${tuple.encodedKey}`;
  }

  public readonly editorialStore: M06EditorialStorePortV1 = {
    ensureResourceCommandGuardAndPointer: (_tx, resourceIdentityId) => {
      const existingGuard = this.resourceGuards.get(resourceIdentityId);
      const existingPointer = this.pointers.get(resourceIdentityId);
      if (existingGuard !== undefined && existingPointer !== undefined) {
        return Promise.resolve({
          guard: existingGuard,
          pointer: existingPointer,
          created: false,
        });
      }
      const guard: M06ResourceCommandGuardV1 = { resourceIdentityId, guardVersion: 1 };
      const pointer: CurrentPublicationPointerV1 = {
        resourceIdentityId,
        approvedSnapshotIdOrNull: null,
        latestHistoricalSnapshotIdOrNull: null,
        latestHistoricalStatusOrNull: null,
        latestTransitionIdOrNull: null,
        pointerVersion: 1,
      };
      this.resourceGuards.set(resourceIdentityId, guard);
      this.pointers.set(resourceIdentityId, pointer);
      return Promise.resolve({ guard, pointer, created: true });
    },
    lockResourceGuardAndPointer: (_tx, resourceIdentityId) => {
      const guard = this.resourceGuards.get(resourceIdentityId);
      const pointer = this.pointers.get(resourceIdentityId);
      return Promise.resolve(
        guard !== undefined && pointer !== undefined ? { guard, pointer } : undefined,
      );
    },
    incrementResourceCommandGuard: (_tx, resourceIdentityId, expected) => {
      const cur = this.resourceGuards.get(resourceIdentityId);
      if (cur?.guardVersion !== expected) throw new Error("OCC");
      const next = { resourceIdentityId, guardVersion: expected + 1 };
      this.resourceGuards.set(resourceIdentityId, next);
      return Promise.resolve(next);
    },
    saveReviewSourceClosure: (_tx, fp, closure) => {
      this.reviewSources.set(fp, closure);
      return Promise.resolve();
    },
    readReviewSourceClosure: (_tx, fp) => Promise.resolve(this.reviewSources.get(fp)),
    insertEditorialReview: (_tx, state) => {
      this.reviews.set(state.review.reviewId, state);
      return Promise.resolve();
    },
    lockEditorialReviewsInOrder: (_tx, ids) =>
      Promise.resolve(
        ids
          .map((id) => this.reviews.get(id))
          .filter((r): r is EditorialReviewWithGuardsV1 => r !== undefined),
      ),
    findEditorialReviewById: (_tx, id) => Promise.resolve(this.reviews.get(id)),
    findNonTerminalReviewByDraftRevisionId: (_tx, draftRevisionId) =>
      Promise.resolve(
        [...this.reviews.values()].find(
          (r) =>
            r.review.draftRevisionId === draftRevisionId &&
            (r.review.state === "OPEN" || r.review.state === "READY_FOR_APPROVAL"),
        ),
      ),
    listNonTerminalReviewsByResourceVersion: (_tx, resourceVersionIdentityId) =>
      Promise.resolve(
        [...this.reviews.values()].filter(
          (r) =>
            r.review.resourceVersionIdentityId === resourceVersionIdentityId &&
            (r.review.state === "OPEN" || r.review.state === "READY_FOR_APPROVAL"),
        ),
      ),
    updateEditorialReview: (_tx, expected, next) => {
      const cur = this.reviews.get(next.review.reviewId);
      if (cur?.review.recordVersion !== expected) throw new Error("OCC");
      this.reviews.set(next.review.reviewId, next);
      return Promise.resolve();
    },
    insertFieldDecision: (_tx, decision) => {
      this.decisions.push(decision);
      return Promise.resolve();
    },
    listFieldDecisions: (_tx, reviewId) =>
      Promise.resolve(this.decisions.filter((d) => d.reviewId === reviewId)),
    insertReviewerNote: (_tx, note) => {
      this.notes.push(note);
      return Promise.resolve();
    },
    listReviewerNotes: (_tx, reviewId) =>
      Promise.resolve(this.notes.filter((n) => n.reviewId === reviewId)),
    insertReviewBlocker: (_tx, blocker) => {
      this.blockers.push(blocker);
      return Promise.resolve();
    },
    listReviewBlockers: (_tx, reviewId) =>
      Promise.resolve(this.blockers.filter((b) => b.reviewId === reviewId)),
    insertBlockerOverride: (_tx, override) => {
      this.overrides.push(override);
      return Promise.resolve();
    },
    listBlockerOverrides: (_tx, reviewId) =>
      Promise.resolve(this.overrides.filter((o) => o.reviewId === reviewId)),
    insertCommandIdempotencyRecord: (_tx, record) => {
      const key = this.idemKey(record);
      if (this.idempotency.has(key)) return Promise.resolve("CONFLICT");
      this.idempotency.set(key, record);
      return Promise.resolve("INSERTED");
    },
    findCommandIdempotencyRecord: (_tx, tuple) =>
      Promise.resolve(this.idempotency.get(this.idemKey(tuple))),
  };

  public readonly publicationStore: M06PublicationStorePortV1 = {
    insertPublicationSnapshot: (_tx, snapshot) => {
      this.snapshots.set(snapshot.publicationSnapshotId, snapshot);
      return Promise.resolve();
    },
    insertPrivatePublicationProvenance: (_tx, provenance) => {
      this.privateProvenances.set(provenance.publicationSnapshotId, provenance);
      return Promise.resolve();
    },
    insertPublicationStatusTransition: (_tx, transition) => {
      this.statusTransitions.push(transition);
      return Promise.resolve();
    },
    updateCurrentPublicationPointer: (_tx, expected, next) => {
      const cur = this.pointers.get(next.resourceIdentityId);
      if (cur?.pointerVersion !== expected) throw new Error("OCC");
      this.pointers.set(next.resourceIdentityId, next);
      return Promise.resolve();
    },
    insertOutboxEvent: (_tx, event) => {
      this.outboxEvents.push(event);
      return Promise.resolve();
    },
    findPublicationSnapshotById: (_tx, id) => Promise.resolve(this.snapshots.get(id)),
    findPrivatePublicationProvenance: (_tx, id) => Promise.resolve(this.privateProvenances.get(id)),
    listPublicationStatusTransitions: (_tx, id) =>
      Promise.resolve(this.statusTransitions.filter((t) => t.publicationSnapshotId === id)),
    findCurrentPublicationPointer: (_tx, resourceId) =>
      Promise.resolve(this.pointers.get(resourceId)),
    listOutboxEventsForResource: (_tx, resourceId) =>
      Promise.resolve(this.outboxEvents.filter((e) => e.resourceIdentityId === resourceId)),
  };

  public readonly historicalDraftClosurePort: HistoricalDraftClosureReadPortV1 = {
    readVerifiedClosure: (revisionId, expectedRecordFingerprint, expectedInputFingerprint) => {
      const closure = this.closures.get(revisionId);
      if (closure === undefined) return Promise.resolve({ kind: "NOT_FOUND" });
      if (
        closure.draftRevision.recordFingerprint !== expectedRecordFingerprint ||
        closure.inputFingerprint !== expectedInputFingerprint
      ) {
        return Promise.resolve({ kind: "EXPECTED_REVISION_MISMATCH" });
      }
      return Promise.resolve({ kind: "FOUND", closure });
    },
  };

  public readonly identityClosurePort: IdentityApprovalClosurePortV1 = {
    reconcileWithSharedFence: () =>
      Promise.resolve({
        kind: "RECONCILED",
        predecessorEpoch: 1,
        verifiedResourceIdentityVersion: "1",
        verifiedResourceVersionIdentityVersion: "1",
      }),
    preflightReadOnly: () =>
      Promise.resolve({
        kind: "RECONCILED",
        predecessorEpoch: 1,
        verifiedResourceIdentityVersion: "1",
        verifiedResourceVersionIdentityVersion: "1",
      }),
  };

  public readonly sourceEvidenceReadPort: SourceEvidenceReadPortV1 = {
    listRetainedEntries: (ctx) =>
      Promise.resolve({
        kind: "OK",
        sourceSnapshotId: ctx.sourceSnapshotId,
        sourceRevision: ctx.sourceRevision,
        entries: [
          {
            sourceEntryId: "ent_name",
            sourceDocumentIdOrNull: "doc_name",
            normalizedPathOrRedacted: "SKILL.md",
            disposition: "RETAINED_TEXT",
            byteLength: 42,
            contentFingerprintOrNull: sha256Hex("content:name"),
            readable: true,
            redacted: false,
            warnings: [],
          },
        ],
      }),
    readRetainedDocument: (ctx, documentId, cursorOrNull) => {
      if (!ctx.capabilities.has("SOURCE_TEXT_READ")) {
        return Promise.resolve({ kind: "UNAUTHORIZED" });
      }
      if (cursorOrNull === "bad-cursor") {
        return Promise.resolve({ kind: "CURSOR_INVALID" });
      }
      if (documentId !== "doc_name") {
        return Promise.resolve({ kind: "NOT_FOUND" });
      }
      return Promise.resolve({
        kind: "OK",
        sourceSnapshotId: ctx.sourceSnapshotId,
        sourceRevision: ctx.sourceRevision,
        documentId,
        contentFingerprint: sha256Hex("content:name"),
        startByte: cursorOrNull === "page-2" ? 20 : 0,
        endByte: 42,
        totalBytes: 42,
        lineCount: 2,
        text: "# Example Skill\n<script>alert(1)</script>",
        nextCursorOrNull: cursorOrNull === "page-2" ? null : "page-2",
      });
    },
    readEvidenceLocator: (ctx, evidenceItemId, cursorOrNull) => {
      if (cursorOrNull === "bad-cursor") {
        return Promise.resolve({ kind: "CURSOR_INVALID" });
      }
      if (
        !ctx.capabilities.has("EVIDENCE_SUMMARY_READ") &&
        !ctx.capabilities.has("SOURCE_TEXT_READ")
      ) {
        return Promise.resolve({ kind: "UNAUTHORIZED" });
      }
      this.evidenceAuditReads.push(`${ctx.principal.principalId}:${evidenceItemId}`);
      if (!ctx.capabilities.has("SOURCE_TEXT_READ")) {
        return Promise.resolve({
          kind: "SUMMARY_ONLY",
          evidenceItemId,
          evidenceType: "SOURCE_TEXT",
          contentFingerprint: sha256Hex("content:name"),
          locatorTypeOrRedacted: "LINE_RANGE",
          visibilityState: "ORDINARY",
          redacted: false,
        });
      }
      return Promise.resolve({
        kind: "ORDINARY_TEXT",
        evidenceItemId,
        evidenceType: "SOURCE_TEXT",
        contentFingerprint: sha256Hex("content:name"),
        locatorTypeOrRedacted: "LINE_RANGE",
        startByte: 0,
        endByte: 24,
        lineCount: 1,
        text: "Evidence excerpt text",
        nextCursorOrNull: null,
      });
    },
    checkEvidenceBytesAvailability: () =>
      Promise.resolve({ unavailableEvidenceItemIds: [], unavailableDocumentIds: [] }),
  };

  public get ports(): EditorialTestServerPortsV1 {
    return {
      txPort: this.txPort,
      authStore: this.authStore,
      auditStore: this.auditStore,
      editorialStore: this.editorialStore,
      publicationStore: this.publicationStore,
      identityClosurePort: this.identityClosurePort,
      sourceEvidenceReadPort: this.sourceEvidenceReadPort,
    };
  }
}

function extractCookiePair(setCookies: readonly string[], cookieName: string): string {
  for (const header of setCookies) {
    const firstPart = header.split(";")[0]?.trim() ?? "";
    if (firstPart.startsWith(`${cookieName}=`)) {
      return firstPart;
    }
  }
  throw new Error(`Cookie ${cookieName} not found in Set-Cookie headers`);
}

function assertM06SecurityHeadersPresent(
  response: Response,
  expectedCacheControl = "no-store",
): void {
  expect(response.headers.get("content-security-policy")).toBe(M06_CONTENT_SECURITY_POLICY);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("cache-control")).toBe(expectedCacheControl);
  expect(hasForbiddenCorsHeaders(response.headers)).toBe(false);
}

describe("apps/editorial HTTP API & SSR contract suite", () => {
  const runningServers: RunningEditorialTestServerV1[] = [];

  afterEach(async () => {
    while (runningServers.length > 0) {
      const server = runningServers.pop();
      if (server !== undefined) {
        await server.close();
      }
    }
  });

  async function bootServer(harness: InMemoryContractHarness, withBootstrap = true) {
    const server = await startEditorialTestServer({
      allowTestAuthenticator: true,
      testSigningSecret: TEST_SIGNING_SECRET,
      defaultTestIssuer: TEST_ISSUER,
      bootstrapConfigOrNull: withBootstrap
        ? {
            issuer: TEST_ISSUER,
            subject: "admin-bootstrap-sub",
            nonceSha256: sha256HexM06(BOOTSTRAP_NONCE),
          }
        : null,
      historicalDraftClosurePort: harness.historicalDraftClosurePort,
      portsOverride: harness.ports,
      nowProvider: () => new Date(harness.nowIso),
    });
    runningServers.push(server);
    return server;
  }

  async function bootstrapFirstAdmin(server: RunningEditorialTestServerV1) {
    // 1. GET /auth/oidc/start
    const startRes = await fetch(`${server.baseUrl}/auth/oidc/start?returnTarget=%2F`, {
      redirect: "manual",
    });
    expect(startRes.status).toBe(303);
    assertM06SecurityHeadersPresent(startRes);
    const location = must(startRes.headers.get("location"));
    const authUrl = new URL(location);
    const state = must(authUrl.searchParams.get("state"));
    const preAuthCookie = extractCookiePair(startRes.headers.getSetCookie(), "m06-test-preauth");

    // 2. GET /auth/oidc/callback -> returns BOOTSTRAP_REQUIRED + fresh bootstrap preauth cookie
    const assertion = createSignedTestAssertion(
      {
        issuer: TEST_ISSUER,
        subject: "admin-bootstrap-sub",
        authTime: T0,
        expiresAt: "2026-11-10T10:04:00.000Z",
        upstreamExpiresAt: T_FUTURE,
        assurance: {
          level: "MFA",
          acrOrNull: "urn:mfa:hwk",
          amr: ["mfa", "hwk"],
          mfaVerifiedAtOrNull: T0,
        },
      },
      TEST_SIGNING_SECRET,
    );
    const cbRes = await fetch(
      `${server.baseUrl}/auth/oidc/callback?code=${encodeURIComponent(assertion)}&state=${encodeURIComponent(state)}`,
      {
        headers: {
          cookie: preAuthCookie,
          accept: "application/json",
        },
      },
    );
    expect(cbRes.status).toBe(200);
    assertM06SecurityHeadersPresent(cbRes);
    const cbBody = (await cbRes.json()) as {
      kind: string;
      bootstrapCsrfToken: string;
    };
    expect(cbBody.kind).toBe("BOOTSTRAP_REQUIRED");
    const bootstrapPreAuthCookie = extractCookiePair(
      cbRes.headers.getSetCookie(),
      "m06-test-preauth",
    );

    // 3. Reject JSON on POST /auth/bootstrap (must be application/x-www-form-urlencoded!)
    const badJsonBootstrap = await fetch(`${server.baseUrl}/auth/bootstrap`, {
      method: "POST",
      headers: {
        origin: server.allowedOrigin,
        "content-type": "application/json",
        cookie: bootstrapPreAuthCookie,
      },
      body: JSON.stringify({
        bootstrapNonce: BOOTSTRAP_NONCE,
        csrfToken: cbBody.bootstrapCsrfToken,
      }),
    });
    expect(badJsonBootstrap.status).toBe(400);
    expect(((await badJsonBootstrap.json()) as { code: string }).code).toBe("SCHEMA_INVALID");

    // 4. Valid form-encoded POST /auth/bootstrap
    const form = new URLSearchParams({
      bootstrapNonce: BOOTSTRAP_NONCE,
      csrfToken: cbBody.bootstrapCsrfToken,
    });
    const bootstrapRes = await fetch(`${server.baseUrl}/auth/bootstrap`, {
      method: "POST",
      headers: {
        origin: server.allowedOrigin,
        "content-type": "application/x-www-form-urlencoded",
        cookie: bootstrapPreAuthCookie,
        accept: "application/json",
      },
      body: form.toString(),
    });
    expect(bootstrapRes.status).toBe(200);
    assertM06SecurityHeadersPresent(bootstrapRes);
    const bootstrapBody = (await bootstrapRes.json()) as {
      kind: string;
      principalId: string;
      sessionId: string;
      csrfToken: string;
      authSetVersion: number;
    };
    expect(bootstrapBody.kind).toBe("BOOTSTRAPPED");
    const sessionCookie = extractCookiePair(
      bootstrapRes.headers.getSetCookie(),
      "m06-test-session",
    );
    return {
      principalId: bootstrapBody.principalId,
      sessionId: bootstrapBody.sessionId,
      csrfToken: bootstrapBody.csrfToken,
      sessionCookie,
      authSetVersion: bootstrapBody.authSetVersion,
    };
  }

  async function signInTestUser(server: RunningEditorialTestServerV1, subject: string) {
    const assertion = createSignedTestAssertion(
      {
        issuer: TEST_ISSUER,
        subject,
        authTime: T0,
        expiresAt: "2026-11-10T10:04:00.000Z",
        upstreamExpiresAt: T_FUTURE,
        assurance: {
          level: "MFA",
          acrOrNull: "urn:mfa:hwk",
          amr: ["mfa", "hwk"],
          mfaVerifiedAtOrNull: T0,
        },
      },
      TEST_SIGNING_SECRET,
    );
    const res = await fetch(`${server.baseUrl}/auth/test/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assertion }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      principalId: string;
      sessionId: string;
      csrfToken: string;
    };
    return {
      ...body,
      sessionCookie: extractCookiePair(res.headers.getSetCookie(), "m06-test-session"),
    };
  }

  async function postCommand(
    server: RunningEditorialTestServerV1,
    path: string,
    session: { readonly sessionCookie: string; readonly csrfToken: string },
    payload: Record<string, unknown>,
  ) {
    const res = await fetch(`${server.baseUrl}${path}`, {
      method: "POST",
      headers: {
        origin: server.allowedOrigin,
        "content-type": "application/json",
        [M06_CSRF_HEADER_NAME]: session.csrfToken,
        cookie: session.sessionCookie,
      },
      body: JSON.stringify(payload),
    });
    assertM06SecurityHeadersPresent(res);
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, res };
  }

  it("exports the exact closed route inventory, serves static assets, and 404s all unmatched/M07/public routes", async () => {
    expect(M06_EXACT_HTTP_ROUTES).toHaveLength(24);

    const harness = new InMemoryContractHarness();
    const server = await bootServer(harness);

    const cssRes = await fetch(`${server.baseUrl}/assets/editorial.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(cssRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(hasForbiddenCorsHeaders(cssRes.headers)).toBe(false);
    expect(await cssRes.text()).toBe(EDITORIAL_CSS);

    const jsRes = await fetch(`${server.baseUrl}/assets/progressive-client.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
    expect(jsRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await jsRes.text()).toBe(PROGRESSIVE_CLIENT_SCRIPT);

    const healthRes = await fetch(`${server.baseUrl}/internal/health`);
    expect(healthRes.status).toBe(200);
    assertM06SecurityHeadersPresent(healthRes);
    expect(await healthRes.json()).toEqual({ status: "ok" });

    // Prohibited M07 / public / unmatched routes must all 404 with security headers.
    for (const forbiddenPath of [
      "/",
      "/skills",
      "/skills/example-skill",
      "/directory",
      "/search?q=test",
      "/api/skills",
      "/public/snapshots",
      "/internal/editorial-reviews",
    ]) {
      const res = await fetch(`${server.baseUrl}${forbiddenPath}`);
      expect(res.status).toBe(404);
      assertM06SecurityHeadersPresent(res);
      expect(await res.json()).toEqual({ kind: "NOT_FOUND" });
    }
  });

  it("executes all 24 exact routes end-to-end (bootstrap, admin, editorial, publication, queries, SSR HTML, and logout)", async () => {
    const harness = new InMemoryContractHarness();
    const { closure: closure1, evidenceItems } = buildValidM05Closure({
      resourceIdentityId: "res_1",
      resourceVersionIdentityId: "rvi_1",
      sourceSnapshotId: "snap_1",
      regenerationToken: "regen-1",
    });
    const { closure: closure2 } = buildValidM05Closure({
      resourceIdentityId: "res_1",
      resourceVersionIdentityId: "rvi_1",
      sourceSnapshotId: "snap_1",
      regenerationToken: "regen-2",
    });
    const { closure: closure3 } = buildValidM05Closure({
      resourceIdentityId: "res_1",
      resourceVersionIdentityId: "rvi_1",
      sourceSnapshotId: "snap_1",
      regenerationToken: "regen-3",
    });
    harness.closures.set(closure1.draftRevision.revisionId, closure1);
    harness.closures.set(closure2.draftRevision.revisionId, closure2);
    harness.closures.set(closure3.draftRevision.revisionId, closure3);

    const server = await bootServer(harness, true);

    // 1. Pre-session OIDC start + callback + form-encoded bootstrap
    const admin1 = await bootstrapFirstAdmin(server);
    let authSetVersion = admin1.authSetVersion;

    // 2. Admin routes: invite + revoke one invitation, then invite admin2 & viewer
    const inviteToRevoke = await postCommand(server, "/internal/admin/invitations", admin1, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "InvitePrincipal",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "inv-revoke-1",
      targetIssuer: TEST_ISSUER,
      targetSubject: "revoked-user-sub",
      expiresAt: T_FUTURE,
      reason: "Temporary invite for revocation test",
      expectedAuthSetVersion: authSetVersion,
    });
    expect(inviteToRevoke.status).toBe(200);
    expect(inviteToRevoke.body.kind).toBe("ACCEPTED");
    const revokedInvId = String(inviteToRevoke.body.createdRecordIdOrNull);
    authSetVersion += 1;

    const revokeInv = await postCommand(
      server,
      `/internal/admin/invitations/${encodeURIComponent(revokedInvId)}/revoke`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RevokeInvitation",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "inv-revoke-exec-1",
        invitationId: revokedInvId,
        reason: "No longer needed",
        expectedAuthSetVersion: authSetVersion,
      },
    );
    expect(revokeInv.status).toBe(200);
    expect(revokeInv.body.kind).toBe("ACCEPTED");
    authSetVersion += 1;

    // Invite admin2 and viewer
    for (const sub of ["admin2-sub", "viewer-sub"]) {
      const invRes = await postCommand(server, "/internal/admin/invitations", admin1, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "InvitePrincipal",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `inv-${sub}`,
        targetIssuer: TEST_ISSUER,
        targetSubject: sub,
        expiresAt: T_FUTURE,
        reason: `Invite ${sub}`,
        expectedAuthSetVersion: authSetVersion,
      });
      expect(invRes.status).toBe(200);
      authSetVersion += 1;
    }

    // Sign in admin2 & viewer via test session (consumes invitations, increments authSetVersion)
    let admin2 = await signInTestUser(server, "admin2-sub");
    authSetVersion += 1;
    let viewer = await signInTestUser(server, "viewer-sub");
    authSetVersion += 1;

    // AssignRole (global ADMIN + resource TECHNICAL_REVIEWER to admin2, temporary role + RevokeRole, VIEWER on res_1 to viewer)
    const assignAdmin2 = await postCommand(
      server,
      `/internal/admin/principals/${encodeURIComponent(admin2.principalId)}/roles`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "AssignRole",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "assign-admin2",
        targetPrincipalId: admin2.principalId,
        role: "ADMIN",
        scopeKind: "GLOBAL",
        resourceIdentityIdOrNull: null,
        reason: "Second global admin for SoD",
        expectedAuthSetVersion: authSetVersion,
        expectedTargetRoleAssignmentsVersion: 1,
      },
    );
    expect(assignAdmin2.status).toBe(200);
    authSetVersion += 1;

    const assignAdmin2Tech = await postCommand(
      server,
      `/internal/admin/principals/${encodeURIComponent(admin2.principalId)}/roles`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "AssignRole",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "assign-admin2-tech",
        targetPrincipalId: admin2.principalId,
        role: "TECHNICAL_REVIEWER",
        scopeKind: "RESOURCE",
        resourceIdentityIdOrNull: "res_1",
        reason: "Technical Reviewer role on res_1 for delegation grant test",
        expectedAuthSetVersion: authSetVersion,
        expectedTargetRoleAssignmentsVersion: 2,
      },
    );
    expect(assignAdmin2Tech.status).toBe(200);
    authSetVersion += 1;

    const assignTempRole = await postCommand(
      server,
      `/internal/admin/principals/${encodeURIComponent(viewer.principalId)}/roles`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "AssignRole",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "assign-viewer-temp",
        targetPrincipalId: viewer.principalId,
        role: "TECHNICAL_REVIEWER",
        scopeKind: "RESOURCE",
        resourceIdentityIdOrNull: "res_1",
        reason: "Temp role to test RevokeRole",
        expectedAuthSetVersion: authSetVersion,
        expectedTargetRoleAssignmentsVersion: 1,
      },
    );
    expect(assignTempRole.status).toBe(200);
    const tempAssignmentId = String(assignTempRole.body.createdRecordIdOrNull);
    authSetVersion += 1;

    const revokeTempRole = await postCommand(
      server,
      `/internal/admin/principals/${encodeURIComponent(viewer.principalId)}/roles/${encodeURIComponent(tempAssignmentId)}/revoke`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RevokeRole",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "revoke-viewer-temp",
        targetPrincipalId: viewer.principalId,
        assignmentId: tempAssignmentId,
        reason: "Revoking temp role",
        expectedAuthSetVersion: authSetVersion,
        expectedTargetRoleAssignmentsVersion: 2,
      },
    );
    expect(revokeTempRole.status).toBe(200);
    authSetVersion += 1;

    const assignViewer = await postCommand(
      server,
      `/internal/admin/principals/${encodeURIComponent(viewer.principalId)}/roles`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "AssignRole",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "assign-viewer-res1",
        targetPrincipalId: viewer.principalId,
        role: "VIEWER",
        scopeKind: "RESOURCE",
        resourceIdentityIdOrNull: "res_1",
        reason: "Viewer access on res_1",
        expectedAuthSetVersion: authSetVersion,
        expectedTargetRoleAssignmentsVersion: 3,
      },
    );
    expect(assignViewer.status).toBe(200);
    authSetVersion += 1;

    // Reauthenticate admin2 & viewer after role elevation (session rotation/revocation!)
    admin2 = await signInTestUser(server, "admin2-sub");
    viewer = await signInTestUser(server, "viewer-sub");

    // 3. OpenReview
    const openRes = await postCommand(server, "/internal/editorial-reviews", admin1, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "open-rev-1",
      draftRevisionId: closure1.draftRevision.revisionId,
      expectedDraftRecordFingerprint: closure1.draftRevision.recordFingerprint,
      expectedInputFingerprint: closure1.inputFingerprint,
      expectedResourceIdentityId: "res_1",
      expectedResourceVersionIdentityId: "rvi_1",
      expectedSourceSnapshotId: "snap_1",
      expectedSourceRevision: SOURCE_REV,
      expectedResourceGuardVersionOrNull: null,
    });
    expect(openRes.status).toBe(200);
    expect(openRes.body.kind).toBe("ACCEPTED");
    const reviewId = String(openRes.body.objectId);

    // GrantDelegation + RevokeDelegation
    const grantDel = await postCommand(server, "/internal/admin/delegations", admin1, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "GrantDelegation",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "grant-del-1",
      targetPrincipalId: admin2.principalId,
      delegationKind: "TECHNICAL_APPROVAL_DELEGATION",
      resourceIdentityId: "res_1",
      reviewId,
      blockerCodeOrNull: null,
      expiresAt: T_FUTURE,
      reason: "Delegation route contract check",
      expectedAuthSetVersion: authSetVersion,
      expectedTargetRoleAssignmentsVersion: 3,
    });
    expect(grantDel.status).toBe(200);
    const delegationId = String(grantDel.body.createdRecordIdOrNull);
    authSetVersion += 1;

    const revokeDel = await postCommand(
      server,
      `/internal/admin/delegations/${encodeURIComponent(delegationId)}/revoke`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RevokeDelegation",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "revoke-del-1",
        delegationId,
        reason: "Revoking delegation",
        expectedAuthSetVersion: authSetVersion,
      },
    );
    expect(revokeDel.status).toBe(200);

    // 4. GET /internal/editorial-reviews/:reviewId (JSON & SSR HTML 3-pane)
    const reviewJsonRes = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(reviewId)}`,
      { headers: { cookie: admin1.sessionCookie, accept: "application/json" } },
    );
    expect(reviewJsonRes.status).toBe(200);
    assertM06SecurityHeadersPresent(reviewJsonRes);
    const reviewJson = (await reviewJsonRes.json()) as {
      fields: readonly { fieldKey: string }[];
      review: { recordVersion: number; decisionSetVersion: number; blockerSetVersion: number };
      noteSetVersionOrNull: number;
      overrideSetVersionOrNull: number;
      pointerVersion: number;
    };
    expect(reviewJson.fields.length).toBeGreaterThan(0);

    const reviewHtmlRes = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(reviewId)}?doc=doc_name`,
      { headers: { cookie: admin1.sessionCookie, accept: "text/html" } },
    );
    expect(reviewHtmlRes.status).toBe(200);
    assertM06SecurityHeadersPresent(reviewHtmlRes);
    const html = await reviewHtmlRes.text();
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain('href="/assets/editorial.css"');
    expect(html).toContain('src="/assets/progressive-client.js"');
    expect(html).toContain(`<meta name="m06-csrf-token" content="${admin1.csrfToken}"`);
    expect(html).toContain('id="source-pane"');
    expect(html).toContain('id="preview-pane"');
    expect(html).toContain('id="inspector-pane"');
    expect(html).toContain(M06_UNAPPROVED_DRAFT_BANNER_TEXT);
    // XSS payload in source text must be escaped as text!
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");

    // VIEWER cannot read unapproved review (404, no existence oracle)
    const viewerUnapprovedRes = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(reviewId)}`,
      { headers: { cookie: viewer.sessionCookie, accept: "application/json" } },
    );
    expect(viewerUnapprovedRes.status).toBe(404);

    // 5. Source entries, source documents (with cursor), and evidence locator (audited!)
    const entriesRes = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(reviewId)}/source-entries`,
      { headers: { cookie: admin1.sessionCookie, accept: "application/json" } },
    );
    expect(entriesRes.status).toBe(200);
    assertM06SecurityHeadersPresent(entriesRes);
    expect(((await entriesRes.json()) as { kind: string }).kind).toBe("OK");

    const docRes = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(reviewId)}/source-documents/doc_name?cursor=page-2`,
      { headers: { cookie: admin1.sessionCookie, accept: "application/json" } },
    );
    expect(docRes.status).toBe(200);
    assertM06SecurityHeadersPresent(docRes);
    const docBody = (await docRes.json()) as { kind: string; startByte: number };
    expect(docBody.kind).toBe("OK");
    expect(docBody.startByte).toBe(20);

    const firstEvidenceId = must(evidenceItems[0]).id;
    const evRes = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(reviewId)}/evidence/${encodeURIComponent(firstEvidenceId)}`,
      { headers: { cookie: admin1.sessionCookie, accept: "application/json" } },
    );
    expect(evRes.status).toBe(200);
    assertM06SecurityHeadersPresent(evRes);
    expect(((await evRes.json()) as { kind: string }).kind).toBe("ORDINARY_TEXT");
    expect(harness.evidenceAuditReads).toContain(`${admin1.principalId}:${firstEvidenceId}`);

    // 6. AddReviewerNote
    let revVer = reviewJson.review.recordVersion;
    let decVer = reviewJson.review.decisionSetVersion;
    let blkVer = reviewJson.review.blockerSetVersion;
    const noteVer = reviewJson.noteSetVersionOrNull;
    const ovrVer = reviewJson.overrideSetVersionOrNull;

    const noteRes = await postCommand(
      server,
      `/internal/editorial-reviews/${encodeURIComponent(reviewId)}/notes`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "AddReviewerNote",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "note-1",
        reviewId,
        scopeFieldKeyOrNull: null,
        scopeBlockerIdOrNull: null,
        body: "Reviewed source files and claims.",
        expectedReviewVersion: revVer,
        expectedNoteSetVersion: noteVer,
      },
    );
    expect(noteRes.status).toBe(200);
    revVer += 1;

    // 7. RecordFieldDecision for every material field (with URL-encoded :fieldKey!)
    for (let i = 0; i < reviewJson.fields.length; i += 1) {
      const fk = must(reviewJson.fields[i]).fieldKey;
      const decRes = await postCommand(
        server,
        `/internal/editorial-reviews/${encodeURIComponent(reviewId)}/fields/${encodeURIComponent(fk)}/decisions`,
        admin1,
        {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "RecordFieldDecision",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `dec-${String(i)}`,
          reviewId,
          fieldKey: fk,
          decision: "ACCEPT",
          replacementOrNull: null,
          reasonCode: "SOURCE_CONFIRMED",
          noteOrNull: null,
          expectedReviewVersion: revVer,
          expectedDecisionSetVersion: decVer,
          expectedFieldVersion: 0,
        },
      );
      expect(decRes.status).toBe(200);
      revVer += 1;
      decVer += 1;
    }

    // 8. OverrideSoftBlocker route contract check (returns clean domain rejection when blocker doesn't exist)
    const missingBlockerId = generateOpaqueId("blk_");
    const overrideRes = await postCommand(
      server,
      `/internal/editorial-reviews/${encodeURIComponent(reviewId)}/blockers/${encodeURIComponent(missingBlockerId)}/override`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "OverrideSoftBlocker",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "override-check-1",
        reviewId,
        blockerRecordId: missingBlockerId,
        blockerOccurrenceId: generateOpaqueId("boc_"),
        expectedOpenBlockerRecordFingerprint: hex64("1"),
        blockerCode: "ADVISORY_ACQUISITION_WARNING",
        reasonCode: "OUT_OF_SCOPE_REMOVED",
        note: "Advisory warning reviewed.",
        visiblePublicationNote: "Advisory note disclosed.",
        delegationIdOrNull: null,
        expectedReviewVersion: revVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
      },
    );
    expect(overrideRes.status).toBe(422);
    expect(overrideRes.body.kind).toBe("REJECTED");

    // 9. EvaluateReview -> READY_FOR_APPROVAL
    const evalRes = await postCommand(
      server,
      `/internal/editorial-reviews/${encodeURIComponent(reviewId)}/evaluate`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "EvaluateReview",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "eval-1",
        reviewId,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
      },
    );
    expect(evalRes.status).toBe(200);
    const evalVersions = evalRes.body.versions as {
      reviewVersionOrNull: number;
      decisionSetVersionOrNull: number;
      blockerSetVersionOrNull: number;
      overrideSetVersionOrNull: number;
    };
    revVer = evalVersions.reviewVersionOrNull;
    decVer = evalVersions.decisionSetVersionOrNull;
    blkVer = evalVersions.blockerSetVersionOrNull;

    // 10. ApproveInternalPublication by second distinct Admin (admin2, satisfying 2-person SoD)
    const approveRes = await postCommand(
      server,
      `/internal/editorial-reviews/${encodeURIComponent(reviewId)}/approve`,
      admin2,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "ApproveInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "approve-1",
        reviewId,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: evalVersions.overrideSetVersionOrNull,
        expectedPointerVersion: 1,
        delegationIdOrNull: null,
      },
    );
    expect(approveRes.status).toBe(200);
    const snapshotId1 = String(approveRes.body.createdRecordIdOrNull);
    const pointerVerAfterApprove1 = (approveRes.body.versions as { pointerVersionOrNull: number })
      .pointerVersionOrNull;

    // 11. GET /internal/publication-snapshots/:snapshotId
    // Admin sees publicProvenanceSummaryOrNull populated
    const snapAdminRes = await fetch(
      `${server.baseUrl}/internal/publication-snapshots/${encodeURIComponent(snapshotId1)}`,
      { headers: { cookie: admin1.sessionCookie, accept: "application/json" } },
    );
    expect(snapAdminRes.status).toBe(200);
    assertM06SecurityHeadersPresent(snapAdminRes);
    const snapAdminBody = (await snapAdminRes.json()) as {
      publicProvenanceSummaryOrNull: unknown;
    };
    expect(snapAdminBody.publicProvenanceSummaryOrNull).not.toBeNull();

    // VIEWER sees approved content with publicProvenanceSummaryOrNull === null
    const snapViewerRes = await fetch(
      `${server.baseUrl}/internal/publication-snapshots/${encodeURIComponent(snapshotId1)}`,
      { headers: { cookie: viewer.sessionCookie, accept: "application/json" } },
    );
    expect(snapViewerRes.status).toBe(200);
    const snapViewerBody = (await snapViewerRes.json()) as {
      publicProvenanceSummaryOrNull: unknown;
    };
    expect(snapViewerBody.publicProvenanceSummaryOrNull).toBeNull();

    // 12. HideInternalPublication -> snapshot immediately becomes 404 (M06-AC-13!)
    const latestTransition1 = must(
      harness.statusTransitions.find((t) => t.publicationSnapshotId === snapshotId1),
    ).transitionId;
    const hideRes = await postCommand(
      server,
      `/internal/publication-snapshots/${encodeURIComponent(snapshotId1)}/hide`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "HideInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "hide-1",
        publicationSnapshotId: snapshotId1,
        reasonCode: "EDITORIAL_HIDE",
        expectedPointerVersion: pointerVerAfterApprove1,
        expectedLatestTransitionId: latestTransition1,
      },
    );
    expect(hideRes.status).toBe(200);
    const pointerVerAfterHide = (
      hideRes.body.versions as { pointerVersionOrNull: number; resourceGuardVersionOrNull: number }
    ).pointerVersionOrNull;
    const guardVerAfterHide = (hideRes.body.versions as { resourceGuardVersionOrNull: number })
      .resourceGuardVersionOrNull;

    const hiddenQueryRes = await fetch(
      `${server.baseUrl}/internal/publication-snapshots/${encodeURIComponent(snapshotId1)}`,
      { headers: { cookie: admin1.sessionCookie, accept: "application/json" } },
    );
    expect(hiddenQueryRes.status).toBe(404);

    // 13. Open second review -> RejectReview
    const openRes2 = await postCommand(server, "/internal/editorial-reviews", admin1, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "open-rev-2",
      draftRevisionId: closure2.draftRevision.revisionId,
      expectedDraftRecordFingerprint: closure2.draftRevision.recordFingerprint,
      expectedInputFingerprint: closure2.inputFingerprint,
      expectedResourceIdentityId: "res_1",
      expectedResourceVersionIdentityId: "rvi_1",
      expectedSourceSnapshotId: "snap_1",
      expectedSourceRevision: SOURCE_REV,
      expectedResourceGuardVersionOrNull: guardVerAfterHide,
    });
    expect(openRes2.status).toBe(200);
    const reviewId2 = String(openRes2.body.objectId);
    const guardVerAfterOpen2 = (openRes2.body.versions as { resourceGuardVersionOrNull: number })
      .resourceGuardVersionOrNull;
    const rejectRes = await postCommand(
      server,
      `/internal/editorial-reviews/${encodeURIComponent(reviewId2)}/reject`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RejectReview",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "reject-rev-2",
        reviewId: reviewId2,
        reasonCode: "REVIEW_REJECTED",
        noteOrNull: "Superseded draft rejected.",
        expectedReviewVersion: 1,
      },
    );
    expect(rejectRes.status).toBe(200);

    // 14. Open third review -> approve -> RevokeInternalPublication -> 404 (M06-AC-13)
    const openRes3 = await postCommand(server, "/internal/editorial-reviews", admin1, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "open-rev-3",
      draftRevisionId: closure3.draftRevision.revisionId,
      expectedDraftRecordFingerprint: closure3.draftRevision.recordFingerprint,
      expectedInputFingerprint: closure3.inputFingerprint,
      expectedResourceIdentityId: "res_1",
      expectedResourceVersionIdentityId: "rvi_1",
      expectedSourceSnapshotId: "snap_1",
      expectedSourceRevision: SOURCE_REV,
      expectedResourceGuardVersionOrNull: guardVerAfterOpen2,
    });
    expect(openRes3.status).toBe(200);
    const reviewId3 = String(openRes3.body.objectId);
    let r3Ver = 1;
    let r3Dec = 1;
    for (let i = 0; i < reviewJson.fields.length; i += 1) {
      const fk = must(reviewJson.fields[i]).fieldKey;
      const dRes = await postCommand(
        server,
        `/internal/editorial-reviews/${encodeURIComponent(reviewId3)}/fields/${encodeURIComponent(fk)}/decisions`,
        admin1,
        {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "RecordFieldDecision",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `r3-dec-${String(i)}`,
          reviewId: reviewId3,
          fieldKey: fk,
          decision: "ACCEPT",
          replacementOrNull: null,
          reasonCode: "SOURCE_CONFIRMED",
          noteOrNull: null,
          expectedReviewVersion: r3Ver,
          expectedDecisionSetVersion: r3Dec,
          expectedFieldVersion: 0,
        },
      );
      expect(dRes.status).toBe(200);
      r3Ver += 1;
      r3Dec += 1;
    }
    const eval3 = await postCommand(
      server,
      `/internal/editorial-reviews/${encodeURIComponent(reviewId3)}/evaluate`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "EvaluateReview",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "eval-3",
        reviewId: reviewId3,
        expectedReviewVersion: r3Ver,
        expectedDecisionSetVersion: r3Dec,
        expectedBlockerSetVersion: 1,
        expectedOverrideSetVersion: 1,
      },
    );
    expect(eval3.status).toBe(200);
    const eval3Versions = eval3.body.versions as {
      reviewVersionOrNull: number;
      decisionSetVersionOrNull: number;
      blockerSetVersionOrNull: number;
      overrideSetVersionOrNull: number;
    };
    const approve3 = await postCommand(
      server,
      `/internal/editorial-reviews/${encodeURIComponent(reviewId3)}/approve`,
      admin2,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "ApproveInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "approve-3",
        reviewId: reviewId3,
        expectedReviewVersion: eval3Versions.reviewVersionOrNull,
        expectedDecisionSetVersion: eval3Versions.decisionSetVersionOrNull,
        expectedBlockerSetVersion: eval3Versions.blockerSetVersionOrNull,
        expectedOverrideSetVersion: eval3Versions.overrideSetVersionOrNull,
        expectedPointerVersion: pointerVerAfterHide,
        delegationIdOrNull: null,
      },
    );
    expect(approve3.status).toBe(200);
    const snapshotId2 = String(approve3.body.createdRecordIdOrNull);
    const pointerVerAfterApprove2 = (approve3.body.versions as { pointerVersionOrNull: number })
      .pointerVersionOrNull;
    const transition2 = must(
      harness.statusTransitions.find((t) => t.publicationSnapshotId === snapshotId2),
    ).transitionId;

    const revokeRes = await postCommand(
      server,
      `/internal/publication-snapshots/${encodeURIComponent(snapshotId2)}/revoke`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RevokeInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "revoke-2",
        publicationSnapshotId: snapshotId2,
        reasonCode: "SAFETY_REVOKED",
        expectedPointerVersion: pointerVerAfterApprove2,
        expectedLatestTransitionId: transition2,
      },
    );
    expect(revokeRes.status).toBe(200);

    const revokedQueryRes = await fetch(
      `${server.baseUrl}/internal/publication-snapshots/${encodeURIComponent(snapshotId2)}`,
      { headers: { cookie: admin1.sessionCookie, accept: "application/json" } },
    );
    expect(revokedQueryRes.status).toBe(404);

    // 15. POST /auth/logout -> revokes session & clears cookie; subsequent requests get 401
    const logoutRes = await postCommand(server, "/auth/logout", admin1, {});
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body).toEqual({ kind: "LOGGED_OUT" });

    const afterLogoutRes = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(reviewId)}`,
      { headers: { cookie: admin1.sessionCookie, accept: "application/json" } },
    );
    expect(afterLogoutRes.status).toBe(401);
    expect(((await afterLogoutRes.json()) as { code: string }).code).toBe("SESSION_REVOKED");
  }, 20_000);

  it("enforces Origin, CSRF, Content-Type, 65536B vs 16384B body ceilings, unknown-field, and forged-actor rejection", async () => {
    const harness = new InMemoryContractHarness();
    const server = await bootServer(harness, true);
    const admin1 = await bootstrapFirstAdmin(server);

    // Missing/wrong Origin -> 403 CSRF_INVALID
    const badOriginRes = await fetch(`${server.baseUrl}/internal/editorial-reviews`, {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        "content-type": "application/json",
        [M06_CSRF_HEADER_NAME]: admin1.csrfToken,
        cookie: admin1.sessionCookie,
      },
      body: JSON.stringify({}),
    });
    expect(badOriginRes.status).toBe(403);
    expect(((await badOriginRes.json()) as { code: string }).code).toBe("CSRF_INVALID");

    // Wrong CSRF token -> 403 CSRF_INVALID
    const badCsrfRes = await fetch(`${server.baseUrl}/internal/editorial-reviews`, {
      method: "POST",
      headers: {
        origin: server.allowedOrigin,
        "content-type": "application/json",
        [M06_CSRF_HEADER_NAME]: "wrong-csrf-token",
        cookie: admin1.sessionCookie,
      },
      body: JSON.stringify({}),
    });
    expect(badCsrfRes.status).toBe(403);
    expect(((await badCsrfRes.json()) as { code: string }).code).toBe("CSRF_INVALID");

    // Wrong Content-Type -> 400 SCHEMA_INVALID
    const badCtRes = await fetch(`${server.baseUrl}/internal/editorial-reviews`, {
      method: "POST",
      headers: {
        origin: server.allowedOrigin,
        "content-type": "application/x-www-form-urlencoded",
        [M06_CSRF_HEADER_NAME]: admin1.csrfToken,
        cookie: admin1.sessionCookie,
      },
      body: "a=b",
    });
    expect(badCtRes.status).toBe(400);
    expect(((await badCtRes.json()) as { code: string }).code).toBe("SCHEMA_INVALID");

    // Invalid JSON -> 400 JSON_INVALID
    const badJsonRes = await fetch(`${server.baseUrl}/internal/editorial-reviews`, {
      method: "POST",
      headers: {
        origin: server.allowedOrigin,
        "content-type": "application/json",
        [M06_CSRF_HEADER_NAME]: admin1.csrfToken,
        cookie: admin1.sessionCookie,
      },
      body: "{not-json",
    });
    expect(badJsonRes.status).toBe(400);
    expect(((await badJsonRes.json()) as { code: string }).code).toBe("JSON_INVALID");

    // Forged actor identity / role claim -> 400 SCHEMA_INVALID
    const forgedActorRes = await postCommand(server, "/internal/editorial-reviews", admin1, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      actorPrincipalId: "pri_forged",
      actorRole: "ADMIN",
    });
    expect(forgedActorRes.status).toBe(400);
    expect(forgedActorRes.body.code).toBe("SCHEMA_INVALID");

    // Unknown field -> 400 SCHEMA_INVALID
    const unknownFieldRes = await postCommand(server, "/internal/admin/invitations", admin1, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "InvitePrincipal",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "unknown-field-test",
      targetIssuer: TEST_ISSUER,
      targetSubject: "some-sub",
      expiresAt: T_FUTURE,
      reason: "test",
      expectedAuthSetVersion: admin1.authSetVersion,
      extraInjectedField: true,
    });
    expect(unknownFieldRes.status).toBe(400);
    expect(unknownFieldRes.body.code).toBe("SCHEMA_INVALID");

    // General body ceiling: 65,537 bytes -> 413 REQUEST_TOO_LARGE
    const oversizedGeneral = "x".repeat(M06_LIMITS.maxRawRequestBytes + 1);
    const overGeneralRes = await fetch(`${server.baseUrl}/internal/editorial-reviews`, {
      method: "POST",
      headers: {
        origin: server.allowedOrigin,
        "content-type": "application/json",
        [M06_CSRF_HEADER_NAME]: admin1.csrfToken,
        cookie: admin1.sessionCookie,
      },
      body: oversizedGeneral,
    });
    expect(overGeneralRes.status).toBe(413);
    expect(((await overGeneralRes.json()) as { code: string }).code).toBe("REQUEST_TOO_LARGE");

    // Approval body ceiling: 16,385 bytes -> 413 REQUEST_TOO_LARGE (strictly tighter than 65,536!)
    const oversizedApprove = "y".repeat(M06_LIMITS.maxApprovalRequestBytes + 1);
    const fakeReviewId = generateOpaqueId("rev_");
    const overApproveRes = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${fakeReviewId}/approve`,
      {
        method: "POST",
        headers: {
          origin: server.allowedOrigin,
          "content-type": "application/json",
          [M06_CSRF_HEADER_NAME]: admin1.csrfToken,
          cookie: admin1.sessionCookie,
        },
        body: oversizedApprove,
      },
    );
    expect(overApproveRes.status).toBe(413);
    expect(((await overApproveRes.json()) as { code: string }).code).toBe("REQUEST_TOO_LARGE");
  });

  it("enforces fail-closed production server.ts startup invariants", async () => {
    expect(() => assertProductionAuthConfigured(undefined)).toThrow("AUTH_PROVIDER_UNCONFIGURED");
    expect(() => assertProductionAuthConfigured("   ")).toThrow("AUTH_PROVIDER_UNCONFIGURED");

    // Empty issuer list fails AUTH_PROVIDER_UNCONFIGURED
    expect(() =>
      validateProductionStartupConfig({
        oidcIssuers: [],
        allowedOrigin: "https://editorial.internal.example",
        oidcRedirectUri: "https://editorial.internal.example/auth/oidc/callback",
        processSecret: "prod-process-secret",
        bootstrapEnv: {
          bootstrapIssuer: undefined,
          bootstrapSubject: undefined,
          bootstrapNonce: undefined,
        },
        hasActiveGlobalAdmin: true,
        bootstrapCompleted: true,
      }),
    ).toThrow("AUTH_PROVIDER_UNCONFIGURED");

    // 0 active global Admins with missing/partial bootstrap env fails BOOTSTRAP_CONFIGURATION_INVALID
    expect(() =>
      validateProductionStartupConfig({
        oidcIssuers: [
          {
            issuer: "https://idp.internal.example",
            clientId: "editorial-client",
            redirectUri: "https://editorial.internal.example/auth/oidc/callback",
          },
        ],
        allowedOrigin: "https://editorial.internal.example",
        oidcRedirectUri: "https://editorial.internal.example/auth/oidc/callback",
        processSecret: "prod-process-secret",
        bootstrapEnv: {
          bootstrapIssuer: "https://idp.internal.example",
          bootstrapSubject: undefined,
          bootstrapNonce: undefined,
        },
        hasActiveGlobalAdmin: false,
        bootstrapCompleted: false,
      }),
    ).toThrow("BOOTSTRAP_CONFIGURATION_INVALID");

    // Valid production startup with 0 global Admins and complete 256-bit bootstrap config succeeds
    const harness = new InMemoryContractHarness();
    const { server } = await createProductionEditorialServer({
      oidcIssuers: [
        {
          issuer: "https://idp.internal.example",
          clientId: "editorial-client",
          redirectUri: "https://editorial.internal.example/auth/oidc/callback",
        },
      ],
      allowedOrigin: "https://editorial.internal.example",
      oidcRedirectUri: "https://editorial.internal.example/auth/oidc/callback",
      processSecret: "prod-process-secret",
      cursorHmacSecret: "prod-cursor-secret",
      bootstrapEnv: {
        bootstrapIssuer: "https://idp.internal.example",
        bootstrapSubject: "first-admin",
        bootstrapNonce: BOOTSTRAP_NONCE,
      },
      historicalDraftClosurePort: harness.historicalDraftClosurePort,
      portsOverride: harness.ports,
    });
    expect(server).toBeDefined();

    // Production server fails with BOOTSTRAP_CONFIGURATION_INVALID if DB has 0 global Admins and no bootstrap env
    await expect(
      createProductionEditorialServer({
        oidcIssuers: [
          {
            issuer: "https://idp.internal.example",
            clientId: "editorial-client",
            redirectUri: "https://editorial.internal.example/auth/oidc/callback",
          },
        ],
        allowedOrigin: "https://editorial.internal.example",
        oidcRedirectUri: "https://editorial.internal.example/auth/oidc/callback",
        processSecret: "prod-process-secret",
        cursorHmacSecret: "prod-cursor-secret",
        bootstrapEnv: {
          bootstrapIssuer: undefined,
          bootstrapSubject: undefined,
          bootstrapNonce: undefined,
        },
        historicalDraftClosurePort: harness.historicalDraftClosurePort,
        portsOverride: harness.ports,
      }),
    ).rejects.toThrow("BOOTSTRAP_CONFIGURATION_INVALID");
  });

  it("enforces VIEWER & VALIDATION_RESEARCHER approved-only HTML/JSON isolation across OPEN, INTERNAL_APPROVED, INTERNAL_HIDDEN, SUPERSEDED, and REVOKED states + denial audit", async () => {
    const harness = new InMemoryContractHarness();
    const { closure: closure1 } = buildValidM05Closure({
      resourceIdentityId: "res_1",
      resourceVersionIdentityId: "rvi_1",
      sourceSnapshotId: "snap_1",
      regenerationToken: "iso-regen-1",
    });
    const { closure: closure2 } = buildValidM05Closure({
      resourceIdentityId: "res_1",
      resourceVersionIdentityId: "rvi_1",
      sourceSnapshotId: "snap_1",
      regenerationToken: "iso-regen-2",
    });
    const { closure: closure3 } = buildValidM05Closure({
      resourceIdentityId: "res_1",
      resourceVersionIdentityId: "rvi_1",
      sourceSnapshotId: "snap_1",
      regenerationToken: "iso-regen-3",
    });
    harness.closures.set(closure1.draftRevision.revisionId, closure1);
    harness.closures.set(closure2.draftRevision.revisionId, closure2);
    harness.closures.set(closure3.draftRevision.revisionId, closure3);

    const server = await bootServer(harness, true);
    const admin1 = await bootstrapFirstAdmin(server);
    let authSetVersion = admin1.authSetVersion;

    // Invite admin2 (approver), viewer, and researcher
    for (const sub of ["iso-admin2", "iso-viewer", "iso-researcher"]) {
      const inv = await postCommand(server, "/internal/admin/invitations", admin1, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "InvitePrincipal",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `iso-inv-${sub}`,
        targetIssuer: TEST_ISSUER,
        targetSubject: sub,
        expiresAt: T_FUTURE,
        reason: `Invite ${sub}`,
        expectedAuthSetVersion: authSetVersion,
      });
      expect(inv.status).toBe(200);
      authSetVersion += 1;
    }

    let admin2 = await signInTestUser(server, "iso-admin2");
    authSetVersion += 1;
    let viewer = await signInTestUser(server, "iso-viewer");
    authSetVersion += 1;
    let researcher = await signInTestUser(server, "iso-researcher");
    authSetVersion += 1;

    const assignRole = async (
      targetPrincipalId: string,
      role: "ADMIN" | "VIEWER" | "VALIDATION_RESEARCHER",
      scopeKind: "GLOBAL" | "RESOURCE",
      resourceIdentityIdOrNull: string | null,
      key: string,
    ) => {
      const res = await postCommand(
        server,
        `/internal/admin/principals/${encodeURIComponent(targetPrincipalId)}/roles`,
        admin1,
        {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "AssignRole",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: key,
          targetPrincipalId,
          role,
          scopeKind,
          resourceIdentityIdOrNull,
          reason: `Assign ${role}`,
          expectedAuthSetVersion: authSetVersion,
          expectedTargetRoleAssignmentsVersion: 1,
        },
      );
      expect(res.status).toBe(200);
      authSetVersion += 1;
    };

    await assignRole(admin2.principalId, "ADMIN", "GLOBAL", null, "iso-role-admin2");
    await assignRole(viewer.principalId, "VIEWER", "RESOURCE", "res_1", "iso-role-viewer");
    await assignRole(
      researcher.principalId,
      "VALIDATION_RESEARCHER",
      "RESOURCE",
      "res_1",
      "iso-role-researcher",
    );
    admin2 = await signInTestUser(server, "iso-admin2");
    viewer = await signInTestUser(server, "iso-viewer");
    researcher = await signInTestUser(server, "iso-researcher");

    const openAndApproveReview = async (
      closure: M05HistoricalDraftClosureV1,
      tag: string,
      expectedGuardVer: number | null,
      expectedPointerVer: number,
    ) => {
      const opened = await postCommand(server, "/internal/editorial-reviews", admin1, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "OpenReview",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `iso-open-${tag}`,
        draftRevisionId: closure.draftRevision.revisionId,
        expectedDraftRecordFingerprint: closure.draftRevision.recordFingerprint,
        expectedInputFingerprint: closure.inputFingerprint,
        expectedResourceIdentityId: "res_1",
        expectedResourceVersionIdentityId: "rvi_1",
        expectedSourceSnapshotId: "snap_1",
        expectedSourceRevision: SOURCE_REV,
        expectedResourceGuardVersionOrNull: expectedGuardVer,
      });
      expect(opened.status).toBe(200);
      const revId = String(opened.body.objectId);
      const versions = opened.body.versions as {
        reviewVersionOrNull: number;
        decisionSetVersionOrNull: number;
        blockerSetVersionOrNull: number;
        noteSetVersionOrNull: number;
        overrideSetVersionOrNull: number;
      };
      let revVer = versions.reviewVersionOrNull;
      let decVer = versions.decisionSetVersionOrNull;
      let blkVer = versions.blockerSetVersionOrNull;
      const noteVer = versions.noteSetVersionOrNull;
      const ovrVer = versions.overrideSetVersionOrNull;

      // Add an internal ReviewerNote that MUST NEVER leak to VIEWER or VALIDATION_RESEARCHER!
      const noteRes = await postCommand(
        server,
        `/internal/editorial-reviews/${encodeURIComponent(revId)}/notes`,
        admin1,
        {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "AddReviewerNote",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `iso-note-${tag}`,
          reviewId: revId,
          scopeFieldKeyOrNull: null,
          scopeBlockerIdOrNull: null,
          body: `INTERNAL_ONLY_NOTE_MARKER_${tag}`,
          expectedReviewVersion: revVer,
          expectedNoteSetVersion: noteVer,
        },
      );
      expect(noteRes.status).toBe(200);
      revVer += 1;

      // Query fields as admin1 and accept all
      const adminGet = await fetch(
        `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(revId)}`,
        { headers: { cookie: admin1.sessionCookie, accept: "application/json" } },
      );
      expect(adminGet.status).toBe(200);
      const adminBody = (await adminGet.json()) as {
        fields: readonly { fieldKey: string }[];
      };
      for (const f of adminBody.fields) {
        const dRes = await postCommand(
          server,
          `/internal/editorial-reviews/${encodeURIComponent(revId)}/fields/${encodeURIComponent(f.fieldKey)}/decisions`,
          admin1,
          {
            schemaVersion: "M06_COMMAND_V1",
            commandKind: "RecordFieldDecision",
            requestId: generateOpaqueId("req_"),
            idempotencyKey: `iso-dec-${tag}-${f.fieldKey}`,
            reviewId: revId,
            fieldKey: f.fieldKey,
            decision: "ACCEPT",
            replacementOrNull: null,
            reasonCode: "SOURCE_CONFIRMED",
            noteOrNull: null,
            expectedReviewVersion: revVer,
            expectedDecisionSetVersion: decVer,
            expectedFieldVersion: 0,
          },
        );
        expect(dRes.status).toBe(200);
        revVer += 1;
        decVer += 1;
      }

      const evalRes = await postCommand(
        server,
        `/internal/editorial-reviews/${encodeURIComponent(revId)}/evaluate`,
        admin1,
        {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "EvaluateReview",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `iso-eval-${tag}`,
          reviewId: revId,
          expectedReviewVersion: revVer,
          expectedDecisionSetVersion: decVer,
          expectedBlockerSetVersion: blkVer,
          expectedOverrideSetVersion: ovrVer,
        },
      );
      expect(evalRes.status).toBe(200);
      const ev = evalRes.body.versions as {
        reviewVersionOrNull: number;
        decisionSetVersionOrNull: number;
        blockerSetVersionOrNull: number;
        overrideSetVersionOrNull: number;
      };
      revVer = ev.reviewVersionOrNull;
      decVer = ev.decisionSetVersionOrNull;
      blkVer = ev.blockerSetVersionOrNull;

      // Before approval (READY_FOR_APPROVAL): both VIEWER and VALIDATION_RESEARCHER MUST get 404 on HTML & JSON
      for (const actor of [viewer, researcher]) {
        const htmlDenied = await fetch(
          `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(revId)}`,
          { headers: { cookie: actor.sessionCookie, accept: "text/html" } },
        );
        expect(htmlDenied.status).toBe(404);
        const jsonDenied = await fetch(
          `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(revId)}`,
          { headers: { cookie: actor.sessionCookie, accept: "application/json" } },
        );
        expect(jsonDenied.status).toBe(404);
      }

      const appRes = await postCommand(
        server,
        `/internal/editorial-reviews/${encodeURIComponent(revId)}/approve`,
        admin2,
        {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "ApproveInternalPublication",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `iso-approve-${tag}`,
          reviewId: revId,
          expectedReviewVersion: revVer,
          expectedDecisionSetVersion: decVer,
          expectedBlockerSetVersion: blkVer,
          expectedOverrideSetVersion: ev.overrideSetVersionOrNull,
          expectedPointerVersion: expectedPointerVer,
          delegationIdOrNull: null,
        },
      );
      expect(appRes.status).toBe(200);
      const appVersions = appRes.body.versions as {
        pointerVersionOrNull: number;
        resourceGuardVersionOrNull: number;
      };
      return {
        reviewId: revId,
        snapshotId: String(appRes.body.createdRecordIdOrNull),
        pointerVersion: appVersions.pointerVersionOrNull,
        guardVersion: appVersions.resourceGuardVersionOrNull,
      };
    };

    // 1. INTERNAL_APPROVED (review_1): VIEWER & VALIDATION_RESEARCHER both get APPROVED HTML & JSON,
    // NEVER mode="DRAFT", NEVER unapproved draft banner, NEVER internal reviewer notes!
    const r1 = await openAndApproveReview(closure1, "r1", null, 1);

    const viewerHtmlApproved = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r1.reviewId)}`,
      { headers: { cookie: viewer.sessionCookie, accept: "text/html" } },
    );
    expect(viewerHtmlApproved.status).toBe(200);
    const viewerHtmlText = await viewerHtmlApproved.text();
    expect(viewerHtmlText).toContain('data-view-mode="APPROVED"');
    expect(viewerHtmlText).toContain("Internal Approved Preview");
    expect(viewerHtmlText).not.toContain(M06_UNAPPROVED_DRAFT_BANNER_TEXT);
    expect(viewerHtmlText).not.toContain("INTERNAL_ONLY_NOTE_MARKER_r1");
    expect(viewerHtmlText).not.toContain("Provenance SHA-256");

    const viewerJsonApproved = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r1.reviewId)}`,
      { headers: { cookie: viewer.sessionCookie, accept: "application/json" } },
    );
    expect(viewerJsonApproved.status).toBe(200);
    const viewerJsonBody = (await viewerJsonApproved.json()) as {
      accessTier: string;
      notes: unknown[];
      fields: unknown[];
      approvedSnapshotOrNull: { publicProvenanceSummaryOrNull: unknown } | null;
    };
    expect(viewerJsonBody.accessTier).toBe("VIEWER_APPROVED");
    expect(viewerJsonBody.notes).toEqual([]);
    expect(viewerJsonBody.fields).toEqual([]);
    expect(viewerJsonBody.approvedSnapshotOrNull?.publicProvenanceSummaryOrNull).toBeNull();

    const researcherHtmlApproved = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r1.reviewId)}`,
      { headers: { cookie: researcher.sessionCookie, accept: "text/html" } },
    );
    expect(researcherHtmlApproved.status).toBe(200);
    const researcherHtmlText = await researcherHtmlApproved.text();
    expect(researcherHtmlText).toContain('data-view-mode="APPROVED"');
    expect(researcherHtmlText).not.toContain(M06_UNAPPROVED_DRAFT_BANNER_TEXT);
    expect(researcherHtmlText).not.toContain("INTERNAL_ONLY_NOTE_MARKER_r1");

    const researcherJsonApproved = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r1.reviewId)}`,
      { headers: { cookie: researcher.sessionCookie, accept: "application/json" } },
    );
    expect(researcherJsonApproved.status).toBe(200);
    const researcherJsonBody = (await researcherJsonApproved.json()) as {
      accessTier: string;
      notes: unknown[];
      approvedSnapshotOrNull: { publicProvenanceSummaryOrNull: unknown } | null;
    };
    expect(researcherJsonBody.accessTier).toBe("RESEARCHER_APPROVED");
    expect(researcherJsonBody.notes).toEqual([]);
    expect(researcherJsonBody.approvedSnapshotOrNull?.publicProvenanceSummaryOrNull).not.toBeNull();

    // 2. SUPERSEDED: approve review_2 -> review_1 is now SUPERSEDED!
    // Querying review_1 MUST return 404 (HTML, JSON, source-entries) for BOTH VIEWER and VALIDATION_RESEARCHER
    // (must NEVER misbind review_1 to review_2's approved snapshot!).
    const r2 = await openAndApproveReview(closure2, "r2", r1.guardVersion, r1.pointerVersion);

    for (const actor of [viewer, researcher]) {
      expect(
        (
          await fetch(
            `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r1.reviewId)}`,
            { headers: { cookie: actor.sessionCookie, accept: "text/html" } },
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(
            `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r1.reviewId)}`,
            { headers: { cookie: actor.sessionCookie, accept: "application/json" } },
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(
            `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r1.reviewId)}/source-entries`,
            { headers: { cookie: actor.sessionCookie, accept: "application/json" } },
          )
        ).status,
      ).toBe(404);
      // Meanwhile review_2 IS currently approved -> 200 APPROVED!
      const r2Html = await fetch(
        `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r2.reviewId)}`,
        { headers: { cookie: actor.sessionCookie, accept: "text/html" } },
      );
      expect(r2Html.status).toBe(200);
      expect(await r2Html.text()).toContain('data-view-mode="APPROVED"');
    }

    // 3. INTERNAL_HIDDEN: hide review_2's snapshot -> review_2 MUST return 404 (HTML, JSON, source-entries)
    // for BOTH VIEWER and VALIDATION_RESEARCHER (never falling through to mode="DRAFT"!).
    const r2Transition = must(
      harness.statusTransitions.find((t) => t.publicationSnapshotId === r2.snapshotId),
    ).transitionId;
    const hideR2 = await postCommand(
      server,
      `/internal/publication-snapshots/${encodeURIComponent(r2.snapshotId)}/hide`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "HideInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "iso-hide-r2",
        publicationSnapshotId: r2.snapshotId,
        reasonCode: "EDITORIAL_HIDE",
        expectedPointerVersion: r2.pointerVersion,
        expectedLatestTransitionId: r2Transition,
      },
    );
    expect(hideR2.status).toBe(200);
    const hideVersions = hideR2.body.versions as {
      pointerVersionOrNull: number;
      resourceGuardVersionOrNull: number;
    };

    for (const actor of [viewer, researcher]) {
      expect(
        (
          await fetch(
            `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r2.reviewId)}`,
            { headers: { cookie: actor.sessionCookie, accept: "text/html" } },
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(
            `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r2.reviewId)}`,
            { headers: { cookie: actor.sessionCookie, accept: "application/json" } },
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(
            `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r2.reviewId)}/source-entries`,
            { headers: { cookie: actor.sessionCookie, accept: "application/json" } },
          )
        ).status,
      ).toBe(404);
    }

    // 4. REVOKED: approve review_3 then revoke -> review_3 MUST return 404 (HTML, JSON, source-entries)
    // for BOTH VIEWER and VALIDATION_RESEARCHER.
    const r3 = await openAndApproveReview(
      closure3,
      "r3",
      hideVersions.resourceGuardVersionOrNull,
      hideVersions.pointerVersionOrNull,
    );
    const r3Transition = must(
      harness.statusTransitions.find((t) => t.publicationSnapshotId === r3.snapshotId),
    ).transitionId;
    const revokeR3 = await postCommand(
      server,
      `/internal/publication-snapshots/${encodeURIComponent(r3.snapshotId)}/revoke`,
      admin1,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RevokeInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "iso-revoke-r3",
        publicationSnapshotId: r3.snapshotId,
        reasonCode: "SAFETY_REVOKED",
        expectedPointerVersion: r3.pointerVersion,
        expectedLatestTransitionId: r3Transition,
      },
    );
    expect(revokeR3.status).toBe(200);

    for (const actor of [viewer, researcher]) {
      expect(
        (
          await fetch(
            `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r3.reviewId)}`,
            { headers: { cookie: actor.sessionCookie, accept: "text/html" } },
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(
            `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r3.reviewId)}`,
            { headers: { cookie: actor.sessionCookie, accept: "application/json" } },
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(
            `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r3.reviewId)}/source-entries`,
            { headers: { cookie: actor.sessionCookie, accept: "application/json" } },
          )
        ).status,
      ).toBe(404);
    }

    // 5. Verify durable AUTHENTICATION_DENIED & AUTHORIZATION_DENIED audit events were persisted!
    const unauthRes = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(r3.reviewId)}`,
      { headers: { accept: "application/json" } },
    );
    expect(unauthRes.status).toBe(401);

    const globalAudit = await harness.auditStore.readChain("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
    expect(
      globalAudit.some(
        (ev) =>
          ev.eventType === "AUTHENTICATION_DENIED" &&
          ev.safeMetadata.errorCode === "AUTH_REQUIRED" &&
          ev.safeMetadata.routeKey === "GET /internal/REVIEW",
      ),
    ).toBe(true);

    const resourceAudit = await harness.auditStore.readChain("RESOURCE", "res_1");
    expect(
      resourceAudit.some(
        (ev) =>
          ev.eventType === "AUTHORIZATION_DENIED" &&
          ev.safeMetadata.errorCode === "STATE_NOT_AUTHORIZED" &&
          ev.safeMetadata.commandOrQueryKind === "GetEditorialReview",
      ),
    ).toBe(true);
  }, 30_000);

  it("enforces production /internal/health removal, loopback-only POST /auth/bootstrap, session sliding via touchSession, and SourcePane evidence sensitivity classification", async () => {
    const harness = new InMemoryContractHarness();
    const { closure } = buildValidM05Closure({
      resourceIdentityId: "res_1",
      resourceVersionIdentityId: "rvi_1",
      sourceSnapshotId: "snap_1",
      regenerationToken: "hardening-regen-1",
    });
    harness.closures.set(closure.draftRevision.revisionId, closure);

    // 1. Production server (createProductionEditorialServer) MUST NOT expose unauthenticated /internal/health!
    const prod = await createProductionEditorialServer({
      oidcIssuers: [
        {
          issuer: "https://idp.internal.example",
          clientId: "editorial-client",
          redirectUri: "https://editorial.internal.example/auth/oidc/callback",
        },
      ],
      allowedOrigin: "https://editorial.internal.example",
      oidcRedirectUri: "https://editorial.internal.example/auth/oidc/callback",
      processSecret: "prod-process-secret",
      cursorHmacSecret: "prod-cursor-secret",
      bootstrapEnv: {
        bootstrapIssuer: "https://idp.internal.example",
        bootstrapSubject: "first-admin",
        bootstrapNonce: BOOTSTRAP_NONCE,
      },
      historicalDraftClosurePort: harness.historicalDraftClosurePort,
      portsOverride: harness.ports,
    });

    const invokeDirect = async (input: {
      readonly method: string;
      readonly url: string;
      readonly remoteAddress?: string;
      readonly headers?: Record<string, string>;
      readonly body?: string;
    }) => {
      const stream = Readable.from(
        input.body !== undefined ? [Buffer.from(input.body, "utf8")] : [],
      );
      const fakeReq = Object.assign(stream, {
        method: input.method,
        url: input.url,
        headers: input.headers ?? {},
        socket: { remoteAddress: input.remoteAddress },
      }) as unknown as IncomingMessage;

      let statusCode = 200;
      const responseHeaders = new Map<string, string | string[]>();
      const chunks: Buffer[] = [];
      const fakeResState = {
        statusCode: 200,
        headersSent: false,
        setHeader: (name: string, value: string | string[]) => {
          responseHeaders.set(name.toLowerCase(), value);
        },
        getHeader: (name: string) => responseHeaders.get(name.toLowerCase()),
        removeHeader: (name: string) => {
          responseHeaders.delete(name.toLowerCase());
        },
        end: (chunk?: string | Buffer) => {
          statusCode = fakeResState.statusCode;
          fakeResState.headersSent = true;
          if (chunk !== undefined) {
            chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
          }
        },
      };
      const fakeRes = fakeResState as unknown as ServerResponse;

      await prod.handler.handleRequest(fakeReq, fakeRes);
      return {
        status: statusCode,
        bodyText: Buffer.concat(chunks).toString("utf8"),
      };
    };

    const prodHealth = await invokeDirect({
      method: "GET",
      url: "/internal/health",
      remoteAddress: "127.0.0.1",
    });
    expect(prodHealth.status).toBe(404);

    // 2. Non-loopback POST /auth/bootstrap MUST be rejected with 403 AUTH_INVALID + AUTHENTICATION_DENIED audit!
    const remoteBootstrap = await invokeDirect({
      method: "POST",
      url: "/auth/bootstrap",
      remoteAddress: "203.0.113.10",
      headers: {
        origin: "https://editorial.internal.example",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "bootstrapNonce=test&csrfToken=test",
    });
    expect(remoteBootstrap.status).toBe(403);
    expect(JSON.parse(remoteBootstrap.bodyText)).toMatchObject({
      kind: "REJECTED",
      code: "AUTH_INVALID",
    });
    const globalAuditAfterRemoteBootstrap = await harness.auditStore.readChain(
      "GLOBAL_AUTH",
      M06_GLOBAL_AUTH_SCOPE_ID,
    );
    expect(
      globalAuditAfterRemoteBootstrap.some(
        (ev) =>
          ev.eventType === "AUTHENTICATION_DENIED" &&
          ev.safeMetadata.routeKey === "POST /auth/bootstrap",
      ),
    ).toBe(true);

    // 3. touchSession slides lastSeenAt on authenticated requests across +20m + +20m (>30m idle window!)
    // while still expiring past the 8h absolute session cap.
    const server = await bootServer(harness, true);
    const admin1 = await bootstrapFirstAdmin(server);
    const initialSession = must(harness.sessions.get(admin1.sessionId));
    expect(initialSession.lastSeenAt).toBe(T0);

    // Advance virtual clock by +20 minutes (within 30m idle window) and make an authenticated request.
    harness.nowIso = "2026-11-10T10:20:00.000Z";
    const reqAt20m = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(generateOpaqueId("rev_"))}`,
      { headers: { cookie: admin1.sessionCookie, accept: "application/json" } },
    );
    expect(reqAt20m.status).toBe(404); // authenticated cleanly; review simply does not exist
    const touchedAt20m = must(harness.sessions.get(admin1.sessionId));
    expect(touchedAt20m.lastSeenAt).toBe("2026-11-10T10:20:00.000Z");
    expect(touchedAt20m.sessionVersion).toBe(initialSession.sessionVersion + 1);

    // Advance another +20 minutes (now +40m past T0 — would have expired at 30m without touchSession!)
    harness.nowIso = "2026-11-10T10:40:00.000Z";
    const reqAt40m = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(generateOpaqueId("rev_"))}`,
      { headers: { cookie: admin1.sessionCookie, accept: "application/json" } },
    );
    expect(reqAt40m.status).toBe(404); // STILL authenticated because idle window slid!
    expect(must(harness.sessions.get(admin1.sessionId)).lastSeenAt).toBe(
      "2026-11-10T10:40:00.000Z",
    );

    // Advance past 8h absolute cap -> 401 AUTH_EXPIRED even with active touches
    harness.nowIso = "2026-11-10T18:05:00.000Z";
    const reqPastAbsoluteCap = await fetch(
      `${server.baseUrl}/internal/editorial-reviews/${encodeURIComponent(generateOpaqueId("rev_"))}`,
      { headers: { cookie: admin1.sessionCookie, accept: "application/json" } },
    );
    expect(reqPastAbsoluteCap.status).toBe(401);
    expect(((await reqPastAbsoluteCap.json()) as { code: string }).code).toBe("AUTH_EXPIRED");

    // 4. SourcePane evidence summary classification: never leaks SENSITIVE_LOCATOR or hardcodes ORDINARY
    const baseItem = must(closure.acceptedBindingSnapshot.evidenceItems[0]);
    const sensitiveLocatorItem: EvidenceItemV1 = {
      ...baseItem,
      locatorOrNull: {
        type: "SENSITIVE_LOCATOR",
        originalType: "LINE_RANGE",
        locatorFingerprint: hex64("c"),
        startLine: 1,
        endLine: 2,
      },
    };
    const classifiedSensitive = classifyEvidenceSummaryItemForSourcePane(
      sensitiveLocatorItem,
      undefined,
    );
    expect(classifiedSensitive.locatorTypeOrRedacted).toBe("REDACTED");
    expect(classifiedSensitive.locatorTypeOrRedacted).not.toBe("SENSITIVE_LOCATOR");
    expect(classifiedSensitive.visibilityState).toBe("RESTRICTED_TECHNICAL");
    expect(classifiedSensitive.redacted).toBe(true);

    const withheldEnvItem: EvidenceItemV1 = {
      ...baseItem,
      locatorOrNull: {
        type: "LINE_RANGE",
        path: ".env.production",
        startLine: 1,
        endLine: 2,
      },
    };
    const classifiedWithheld = classifyEvidenceSummaryItemForSourcePane(withheldEnvItem, undefined);
    expect(classifiedWithheld.locatorTypeOrRedacted).toBe("REDACTED");
    expect(classifiedWithheld.visibilityState).toBe("WITHHELD");
    expect(classifiedWithheld.redacted).toBe(true);

    const withheldExcerptItem: EvidenceItemV1 = {
      ...baseItem,
      excerptOrNull: "Authorization: Bearer sk-live-secret-token-value-123456",
    };
    const classifiedSecretExcerpt = classifyEvidenceSummaryItemForSourcePane(
      withheldExcerptItem,
      undefined,
    );
    expect(classifiedSecretExcerpt.locatorTypeOrRedacted).toBe("REDACTED");
    expect(classifiedSecretExcerpt.visibilityState).toBe("WITHHELD");
    expect(classifiedSecretExcerpt.redacted).toBe(true);
  }, 30_000);
});
