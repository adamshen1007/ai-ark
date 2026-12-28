import { createHash } from "node:crypto";

import { InMemoryM06AuditStoreV1, verifyAuditChainV1 } from "@ai-ark/audit";
import {
  canonicalJsonM03,
  computeDelegationGrantFingerprint,
  computeM05HistoricalDraftClosureRecordFingerprint,
  computePrivateProvenancePreimageFingerprint,
  computePublicationSnapshotId,
  computePublicationSnapshotRecordFingerprint,
  computeRoleAssignmentFingerprint,
  deriveM03ExtractionIdV2,
  fingerprintM05,
  fingerprintM03M02InputProjectionV1,
  fingerprintM06,
  M03_FIELD_KEYS,
  M03_POLICY_VERSIONS,
  M04_MATERIAL_REQUIREMENTS_V1,
  M05_SECTION_KEYS,
  M05HistoricalDraftClosureV1Schema,
  M06_LIMITS,
  M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
  omitKeys,
  PrincipalRecordV1Schema,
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
  type IdentityReconciliationResultV1,
  type InvitationGrantV1,
  type M03FieldKey,
  type M05HistoricalDraftClosureV1,
  type M06AuthStorePortV1,
  type M06AuthTransitionTargetKind,
  type M06EditorialStorePortV1,
  type M06EvidenceAvailabilityResultV1,
  type M06IdempotencyRecordV1,
  type M06IdempotencyTupleV1,
  type M06OutboxProjectionStorePortV1,
  type M06PublicationStorePortV1,
  type M06ResourceCommandGuardV1,
  type M06SerializableTxContextV1,
  type M06SessionRevokeReason,
  type M06SoftBlockerCode,
  type M06TransactionPortV1,
  type OutboxDeliveryStateV1,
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
  buildEditProgramV1,
  deriveDraftFieldsFromClosure,
  M06EditorialServiceV1,
  resolveActiveBlockerState,
  resolveEffectiveDecisionsByField,
} from "@ai-ark/editorial";
import { createSessionRecord, generateOpaqueId } from "@ai-ark/security";
import { describe, expect, it } from "vitest";

import {
  assemblePublicationArtifactV1,
  buildPublicationOutboxEventV1,
  buildPublicationStatusTransitionV1,
  IdempotentOutboxProjectionSinkV1,
  M06OutboxProjectionConsumerV1,
  M06PublicationServiceV1,
  verifyPublicationSnapshotIntegrityV1,
} from "./index.js";

const hex32 = (ch: string) => ch.repeat(32);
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

const T0 = "2026-11-10T10:00:00.000Z";
const T1 = "2026-11-10T10:05:00.000Z";
const T2 = "2026-11-10T10:10:00.000Z";
const T_STALE_MFA = "2026-11-10T10:25:00.000Z";
const T8H = "2026-11-10T18:00:00.000Z";
const T24H = "2026-11-11T09:00:00.000Z";

const TAX_VERSION = M03_POLICY_VERSIONS.taxonomyRegistryVersion;
const TAX_FP = M03_POLICY_VERSIONS.taxonomyRegistryFingerprint;
const SOURCE_REV = hex40("a");

interface ClosureFixtureOptions {
  readonly resourceIdentityId?: string;
  readonly resourceVersionIdentityId?: string;
  readonly sourceSnapshotId?: string;
  readonly regenerationToken?: string;
  readonly includeOptionalExtraAtoms?: boolean;
}

/**
 * Builds a genuine schema-valid `M05HistoricalDraftClosureV1` covering all 14 M05 sections
 * with all 9 M05 fingerprints verified.
 */
function buildValidM05Closure(options: ClosureFixtureOptions = {}): {
  readonly closure: M05HistoricalDraftClosureV1;
  readonly evidenceByKey: Readonly<Record<string, EvidenceItemV1>>;
} {
  const resourceIdentityId = options.resourceIdentityId ?? "res_1";
  const resourceVersionIdentityId = options.resourceVersionIdentityId ?? "rvi_1";
  const sourceSnapshotId = options.sourceSnapshotId ?? "snap_1";
  const regenerationToken = options.regenerationToken ?? "regen-1";
  const includeOptionalExtra = options.includeOptionalExtraAtoms ?? true;
  const xtrId = `xtr_${hex64("1")}`;

  const makeDocRef = (tag: string, lineStart: number) => {
    const id = `src_${sha256Hex(`ref:${tag}:${sourceSnapshotId}`)}`;
    return {
      kind: "DOCUMENT" as const,
      id,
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
    };
  };

  const makeSnapRef = (tag: string) => {
    const id = `src_${sha256Hex(`ref:${tag}:${sourceSnapshotId}`)}`;
    return {
      kind: "SNAPSHOT_METADATA" as const,
      id,
      sourceSnapshotId,
      metadataFingerprintKind: "SOURCE_SNAPSHOT" as const,
      metadataFingerprint: hex64("1"),
      locator: { type: "SNAPSHOT_FIELD" as const, metadataKey: "immutableRevision" as const },
      contentHash: hex64("2"),
      excerptHashOrNull: null,
      excerptOrNull: null,
    };
  };

  const refName = makeDocRef("name", 1);
  const refCreator = makeDocRef("creator", 5);
  const refVersion = makeDocRef("version", 10);
  const refRev = makeSnapRef("source_revision");
  const refLicense = makeDocRef("license", 15);
  const refCategories = makeDocRef("categories", 20);
  const refOutcome = makeDocRef("outcome", 25);
  const refCapabilities = makeDocRef("capabilities", 30);
  const refTasks = makeDocRef("tasks", 35);
  const refUseCases = makeDocRef("use_cases", 40);
  const refInstall = makeDocRef("installation", 45);
  const refConfig = makeDocRef("configuration", 50);
  const refDeps = makeDocRef("dependencies", 55);
  const refExtSvc = makeDocRef("external_services", 60);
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
    refCategories,
    refOutcome,
    refCapabilities,
    refTasks,
    refUseCases,
    refInstall,
    refConfig,
    refDeps,
    refExtSvc,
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
    categories: includeOptionalExtra
      ? [
          {
            label: "Developer Tools",
            normalizedLabel: textKey("Developer Tools"),
            sourceReferenceIds: [refCategories.id],
            mappingState: "TAXONOMY_CANDIDATE",
            taxonomyIdOrNull: null,
            taxonomyRegistryVersion: TAX_VERSION,
            taxonomyRegistryFingerprint: TAX_FP,
          },
        ]
      : [],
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
      ...(includeOptionalExtra
        ? [
            {
              text: "Checks schema compliance",
              normalizedKey: textKey("Checks schema compliance"),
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
            {
              text: "Generates audit reports",
              normalizedKey: textKey("Generates audit reports"),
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
          ]
        : []),
    ],
    tasks: includeOptionalExtra
      ? [
          {
            text: "Validate skill metadata",
            normalizedKey: textKey("Validate skill metadata"),
            proposalKind: "TASK",
            targetFieldKey: "tasks",
            sourceReferenceIds: [refTasks.id],
            taxonomyBinding: {
              mappingState: "TAXONOMY_CANDIDATE",
              taxonomyIdOrNull: null,
              taxonomyRegistryVersion: TAX_VERSION,
              taxonomyRegistryFingerprint: TAX_FP,
            },
          },
        ]
      : [],
    use_cases: includeOptionalExtra
      ? [
          {
            text: "Internal engineering catalog review",
            normalizedKey: textKey("Internal engineering catalog review"),
            proposalKind: "USE_CASE",
            targetFieldKey: "use_cases",
            sourceReferenceIds: [refUseCases.id],
            taxonomyBinding: {
              mappingState: "TAXONOMY_CANDIDATE",
              taxonomyIdOrNull: null,
              taxonomyRegistryVersion: TAX_VERSION,
              taxonomyRegistryFingerprint: TAX_FP,
            },
          },
        ]
      : [],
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
    configuration: includeOptionalExtra
      ? [
          {
            name: "SKILL_MODE",
            normalizedName: textKey("SKILL_MODE"),
            requiredness: "OPTIONAL",
            valueKind: "STRING",
            secretSensitivity: "NON_SECRET",
            defaultPresent: true,
            defaultValueOrNull: "strict",
            sourceReferenceIds: [refConfig.id],
          },
        ]
      : [],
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
    external_services: includeOptionalExtra
      ? [
          {
            serviceName: "GitHub API",
            normalizedServiceName: textKey("GitHub API"),
            requiredness: "OPTIONAL",
            basis: "EXPLICIT_DECLARATION",
            sourceReferenceIds: [refExtSvc.id],
          },
        ]
      : [],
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
    categories: refCategories.id,
    outcome_candidate: refOutcome.id,
    capabilities: refCapabilities.id,
    tasks: refTasks.id,
    use_cases: refUseCases.id,
    installation: refInstall.id,
    configuration: refConfig.id,
    dependencies: refDeps.id,
    external_services: refExtSvc.id,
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
    if (!candIdByField.has(fieldKey)) {
      candIdByField.set(fieldKey, id);
    }
    return id;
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
  if (includeOptionalExtra) {
    addCandidate(
      "categories",
      (fieldValues.categories as unknown[])[0],
      `taxonomy:${textKey("Developer Tools")}`,
      [refCategories.id],
    );
    addCandidate(
      "tasks",
      (fieldValues.tasks as unknown[])[0],
      `semantic:TASK:${textKey("Validate skill metadata")}`,
      [refTasks.id],
    );
    addCandidate(
      "use_cases",
      (fieldValues.use_cases as unknown[])[0],
      `semantic:USE_CASE:${textKey("Internal engineering catalog review")}`,
      [refUseCases.id],
    );
    addCandidate(
      "configuration",
      (fieldValues.configuration as unknown[])[0],
      `configuration:${textKey("SKILL_MODE")}`,
      [refConfig.id],
    );
    addCandidate(
      "external_services",
      (fieldValues.external_services as unknown[])[0],
      `service:${textKey("GitHub API")}`,
      [refExtSvc.id],
    );
  }

  deterministicCandidates.sort((left, right) =>
    Buffer.compare(Buffer.from(left.id), Buffer.from(right.id)),
  );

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
    ...(includeOptionalExtra
      ? (["categories", "tasks", "use_cases", "configuration", "external_services"] as const)
      : []),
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

  const bundleWithoutOutputAndCreated = {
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
  const outputFingerprint = sha256Hex(canonicalJsonM03(bundleWithoutOutputAndCreated));
  const bundle = { ...bundleWithoutOutputAndCreated, outputFingerprint, createdAt: T0 };

  const evidenceItems: EvidenceItemV1[] = [];
  const evidenceByRefId = new Map<string, EvidenceItemV1>();
  const evidenceByKey: Record<string, EvidenceItemV1> = {};
  const tagByRefId = new Map<string, string>([
    [refName.id, "name"],
    [refCreator.id, "creator"],
    [refVersion.id, "version"],
    [refRev.id, "source_revision"],
    [refLicense.id, "license"],
    [refCategories.id, "categories"],
    [refOutcome.id, "outcome"],
    [refCapabilities.id, "capabilities"],
    [refTasks.id, "tasks"],
    [refUseCases.id, "use_cases"],
    [refInstall.id, "installation"],
    [refConfig.id, "configuration"],
    [refDeps.id, "dependencies"],
    [refExtSvc.id, "external_services"],
    [refPerms.id, "permissions"],
    [refCompat.id, "compatibility"],
    [refLimits.id, "limitations"],
    [refMaint.id, "maintenance"],
  ]);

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
    const tag = tagByRefId.get(ref.id);
    if (tag !== undefined) evidenceByKey[tag] = item;
  }
  evidenceItems.sort((left, right) => Buffer.compare(Buffer.from(left.id), Buffer.from(right.id)));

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
    const matchedClaims = fields.flatMap((fieldKey) => {
      const claim = claimByField.get(fieldKey);
      return claim === undefined ? [] : [claim];
    });
    const matchedEvIds = matchedClaims.flatMap((claim) =>
      links.filter((link) => link.claimId === claim.id).map((link) => link.evidenceItemId),
    );
    return {
      key,
      status: "COVERED" as const,
      claimIds: matchedClaims.map((claim) => claim.id),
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
    evidenceItemIds: evidenceItems.map((item) => item.id),
    claimIds: claims.map((claim) => claim.id),
    linkIds: links.map((link) => link.id),
    completenessId,
  };
  const bindingFingerprint = fingerprintM05(bindingPreimage);
  const bindingId = `bnd_${bindingFingerprint}`;
  const acceptedResultCore = {
    kind: "ACCEPTED" as const,
    bindingId,
    extractionId,
    completenessId,
  };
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
    const existing = linksByClaim.get(link.claimId);
    if (existing === undefined) linksByClaim.set(link.claimId, [link]);
    else existing.push(link);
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

  const identityItems: DraftSectionV1["items"][number][] = [
    makeItem("canonical_skill_name", "", "SOURCE_DECLARATION", "Example Skill"),
    makeItem(
      "creator_candidates",
      "/0",
      "SOURCE_DECLARATION",
      "Ada Lovelace (SKILL_METADATA; UNVERIFIED)",
    ),
    makeItem("version", "", "SOURCE_DECLARATION", "1.0.0 (RESOLVED; SEMVER_RELEASE; STABLE)"),
    makeItem("license", "", "SOURCE_DECLARATION", "MIT"),
    makeItem("source_revision", "", "METADATA_VALUE", SOURCE_REV),
    ...(includeOptionalExtra
      ? [
          makeItem(
            "categories",
            "/0",
            "SOURCE_DECLARATION",
            "Developer Tools (TAXONOMY_CANDIDATE; taxonomy not provided)",
          ),
        ]
      : []),
  ];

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
        return { key, state: "PRESENT", items: identityItems, omittedItemCount: 0 };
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
        return includeOptionalExtra
          ? {
              key,
              state: "PRESENT",
              items: [
                makeItem(
                  "tasks",
                  "/0",
                  "SOURCE_DECLARATION",
                  "Validate skill metadata (TASK; TAXONOMY_CANDIDATE; taxonomy not provided)",
                ),
                makeItem(
                  "use_cases",
                  "/0",
                  "SOURCE_DECLARATION",
                  "Internal engineering catalog review (USE_CASE; TAXONOMY_CANDIDATE; taxonomy not provided)",
                ),
              ],
              omittedItemCount: 0,
            }
          : { key, state: "NOT_PROVIDED", items: [], omittedItemCount: 0 };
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
            ...(includeOptionalExtra
              ? [
                  makeItem(
                    "capabilities",
                    "/1",
                    "SOURCE_DECLARATION",
                    "Checks schema compliance (CAPABILITY; TAXONOMY_CANDIDATE; taxonomy not provided)",
                  ),
                  makeItem(
                    "capabilities",
                    "/2",
                    "SOURCE_DECLARATION",
                    "Generates audit reports (CAPABILITY; TAXONOMY_CANDIDATE; taxonomy not provided)",
                  ),
                ]
              : []),
          ],
          omittedItemCount: 0,
        };
      case "SUGGESTED_TASKS":
        return includeOptionalExtra
          ? {
              key,
              state: "PRESENT",
              items: [
                makeItem(
                  "tasks",
                  "/0",
                  "SOURCE_DECLARATION",
                  "Validate skill metadata (TASK; TAXONOMY_CANDIDATE; taxonomy not provided)",
                ),
              ],
              omittedItemCount: 0,
            }
          : { key, state: "NOT_PROVIDED", items: [], omittedItemCount: 0 };
      case "USE_CASES":
        return includeOptionalExtra
          ? {
              key,
              state: "PRESENT",
              items: [
                makeItem(
                  "use_cases",
                  "/0",
                  "SOURCE_DECLARATION",
                  "Internal engineering catalog review (USE_CASE; TAXONOMY_CANDIDATE; taxonomy not provided)",
                ),
              ],
              omittedItemCount: 0,
            }
          : { key, state: "NOT_PROVIDED", items: [], omittedItemCount: 0 };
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
            ...(includeOptionalExtra
              ? [
                  makeItem(
                    "configuration",
                    "/0",
                    "SOURCE_DECLARATION",
                    "SKILL_MODE (OPTIONAL, STRING, NON_SECRET; default strict)",
                  ),
                ]
              : []),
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
            ...(includeOptionalExtra
              ? [
                  makeItem(
                    "external_services",
                    "/0",
                    "SOURCE_DECLARATION",
                    "GitHub API (OPTIONAL, EXPLICIT_DECLARATION)",
                  ),
                ]
              : []),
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
        return {
          key,
          state: "PRESENT",
          items: [provenanceItem],
          omittedItemCount: 0,
        };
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

  const claimBindings = claims.map((claim) => {
    const claimLinks = linksByClaim.get(claim.id) ?? [];
    return {
      claimId: claim.id,
      fieldKey: claim.fieldKey,
      originalClass: claim.claimClass,
      originalStatus: claim.status,
      qualifierCodes: [...claim.warningCodes],
      evidenceLinkIds: claimLinks.map((l) => l.id),
      evidenceItemIds: claimLinks.map((l) => l.evidenceItemId),
    };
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
    claimBindings,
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

  const draftBase = {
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
    ...draftBase,
    recordFingerprint: fingerprintM05(draftBase),
  };

  const canonicalInput = {
    schemaVersion: "M05_PERSISTED_INPUT_V1" as const,
    source: acceptedBindingSnapshot,
    policy: policyArtifacts,
  };
  const canonicalInputBytes = Buffer.from(canonicalJsonM03(canonicalInput), "utf8");
  const canonicalInputSha256 = sha256Hex(canonicalInputBytes);
  const chunkCount = Math.ceil(canonicalInputBytes.byteLength / 65_536);
  const chunkHashes: string[] = [];
  for (let ordinal = 0; ordinal < chunkCount; ordinal += 1) {
    const start = ordinal * 65_536;
    const end = Math.min(canonicalInputBytes.byteLength, start + 65_536);
    chunkHashes.push(sha256Hex(canonicalInputBytes.subarray(start, end)));
  }

  const inputManifest = {
    schemaVersion: "M05_INPUT_MANIFEST_V1" as const,
    byteLength: canonicalInputBytes.byteLength,
    chunkCount,
    payloadSha256: canonicalInputSha256,
    chunkHashes,
    sourceFingerprint,
    policyFingerprint,
    inputFingerprint,
  };

  const closureBase = {
    schemaVersion: "M05_HISTORICAL_DRAFT_CLOSURE_V1" as const,
    canonicalRequest,
    draftRevision,
    acceptedBindingSnapshot,
    policyArtifacts,
    inputManifest,
    canonicalInput,
    canonicalInputSha256,
    canonicalRequestFingerprint: fingerprintM05(canonicalRequest),
    inputFingerprint,
    sourceFingerprint,
    policyFingerprint,
    generationFingerprint,
    outputFingerprint: outputFingerprintM05,
  };
  const closure = M05HistoricalDraftClosureV1Schema.parse({
    ...closureBase,
    recordFingerprint: computeM05HistoricalDraftClosureRecordFingerprint(closureBase),
  });

  return { closure, evidenceByKey };
}

// ============================================================================
// Transactional In-Memory Test Harness (with true rollback & lock-order trace)
// ============================================================================

class TransactionalInMemoryHarness {
  public globalAuthGuard: GlobalAuthGuardV1 = {
    id: "global-auth",
    authSetVersion: 1,
    bootstrapCompleted: true,
  };
  public principals = new Map<string, PrincipalRecordV1>();
  public sessions = new Map<string, SessionRecordV1>();
  public invitations = new Map<string, InvitationGrantV1>();
  public roleAssignments = new Map<string, RoleAssignmentV1>();
  public delegations = new Map<string, DelegationGrantV1>();
  public authTransitions: AuthTransitionV1[] = [];
  public preAuthTransactions = new Map<string, PreAuthTransactionV1>();

  public resourceGuards = new Map<string, M06ResourceCommandGuardV1>();
  public pointers = new Map<string, CurrentPublicationPointerV1>();
  public reviewSources = new Map<string, M05HistoricalDraftClosureV1>();
  public reviews = new Map<string, EditorialReviewWithGuardsV1>();
  public decisions: FieldReviewDecisionV1[] = [];
  public notes: ReviewerNoteV1[] = [];
  public blockers: ReviewBlockerV1[] = [];
  public overrides: BlockerOverrideV1[] = [];
  public idempotencyRecords = new Map<string, M06IdempotencyRecordV1>();

  public snapshots = new Map<string, PublicationSnapshotV1>();
  public privateProvenances = new Map<string, PrivatePublicationProvenanceV1>();
  public transitionsBySnapshot = new Map<string, PublicationStatusTransitionV1[]>();
  public outboxEvents: PublicationOutboxEventV1[] = [];
  public outboxDeliveries = new Map<string, OutboxDeliveryStateV1>();

  public readonly auditStore = new InMemoryM06AuditStoreV1({ seedGlobalAuthHead: true });
  public readonly closuresByRevisionId = new Map<string, M05HistoricalDraftClosureV1>();

  public dbNowIso = T1;
  public dbNowPerAttempt: readonly string[] | null = null;
  public failSerializationCount = 0;
  public failAuditOnNextAppend = false;
  public identityReconciliationResult: IdentityReconciliationResultV1 = {
    kind: "RECONCILED",
    predecessorEpoch: 1,
    verifiedResourceIdentityVersion: "1",
    verifiedResourceVersionIdentityVersion: "1",
  };
  public evidenceAvailabilityResult: M06EvidenceAvailabilityResultV1 = {
    unavailableEvidenceItemIds: [],
    unavailableDocumentIds: [],
  };
  public lockTrace: string[] = [];
  public txAttemptsObserved = 0;

  #snapshotState() {
    return {
      globalAuthGuard: structuredClone(this.globalAuthGuard),
      principals: structuredClone(this.principals),
      sessions: structuredClone(this.sessions),
      invitations: structuredClone(this.invitations),
      roleAssignments: structuredClone(this.roleAssignments),
      delegations: structuredClone(this.delegations),
      authTransitions: structuredClone(this.authTransitions),
      resourceGuards: structuredClone(this.resourceGuards),
      pointers: structuredClone(this.pointers),
      reviewSources: new Map(this.reviewSources),
      reviews: structuredClone(this.reviews),
      decisions: structuredClone(this.decisions),
      notes: structuredClone(this.notes),
      blockers: structuredClone(this.blockers),
      overrides: structuredClone(this.overrides),
      idempotencyRecords: structuredClone(this.idempotencyRecords),
      snapshots: structuredClone(this.snapshots),
      privateProvenances: structuredClone(this.privateProvenances),
      transitionsBySnapshot: structuredClone(this.transitionsBySnapshot),
      outboxEvents: structuredClone(this.outboxEvents),
      auditSnapshot: this.auditStore.createSnapshot(),
    };
  }

  #restoreState(saved: {
    globalAuthGuard: GlobalAuthGuardV1;
    principals: Map<string, PrincipalRecordV1>;
    sessions: Map<string, SessionRecordV1>;
    invitations: Map<string, InvitationGrantV1>;
    roleAssignments: Map<string, RoleAssignmentV1>;
    delegations: Map<string, DelegationGrantV1>;
    authTransitions: AuthTransitionV1[];
    resourceGuards: Map<string, M06ResourceCommandGuardV1>;
    pointers: Map<string, CurrentPublicationPointerV1>;
    reviewSources: Map<string, M05HistoricalDraftClosureV1>;
    reviews: Map<string, EditorialReviewWithGuardsV1>;
    decisions: FieldReviewDecisionV1[];
    notes: ReviewerNoteV1[];
    blockers: ReviewBlockerV1[];
    overrides: BlockerOverrideV1[];
    idempotencyRecords: Map<string, M06IdempotencyRecordV1>;
    snapshots: Map<string, PublicationSnapshotV1>;
    privateProvenances: Map<string, PrivatePublicationProvenanceV1>;
    transitionsBySnapshot: Map<string, PublicationStatusTransitionV1[]>;
    outboxEvents: PublicationOutboxEventV1[];
    auditSnapshot: ReturnType<InMemoryM06AuditStoreV1["createSnapshot"]>;
  }) {
    this.globalAuthGuard = saved.globalAuthGuard;
    this.principals = saved.principals;
    this.sessions = saved.sessions;
    this.invitations = saved.invitations;
    this.roleAssignments = saved.roleAssignments;
    this.delegations = saved.delegations;
    this.authTransitions = saved.authTransitions;
    this.resourceGuards = saved.resourceGuards;
    this.pointers = saved.pointers;
    this.reviewSources = saved.reviewSources;
    this.reviews = saved.reviews;
    this.decisions = saved.decisions;
    this.notes = saved.notes;
    this.blockers = saved.blockers;
    this.overrides = saved.overrides;
    this.idempotencyRecords = saved.idempotencyRecords;
    this.snapshots = saved.snapshots;
    this.privateProvenances = saved.privateProvenances;
    this.transitionsBySnapshot = saved.transitionsBySnapshot;
    this.outboxEvents = saved.outboxEvents;
    this.auditStore.restoreSnapshot(saved.auditSnapshot);
  }

  public readonly txPort: M06TransactionPortV1 = {
    withSerializableTransaction: async (work, options) => {
      const maxAttempts = options?.maxAttempts ?? M06_LIMITS.maxSerializationAttempts;
      this.txAttemptsObserved = 0;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        this.txAttemptsObserved = attempt;
        const saved = this.#snapshotState();
        this.lockTrace = [];
        const attemptNow = this.dbNowPerAttempt?.[attempt - 1] ?? this.dbNowIso;
        const tx: M06SerializableTxContextV1 = {
          txId: `tx_${String(attempt)}`,
          attempt,
          dbNowIso: attemptNow,
        };
        try {
          const result = await work(tx);
          if (this.failSerializationCount > 0) {
            this.failSerializationCount -= 1;
            const err = Object.assign(new Error("serialization failure"), { code: "40001" });
            throw err;
          }
          return result;
        } catch (error) {
          this.#restoreState(saved);
          const code =
            error !== null && typeof error === "object" ? (error as { code?: unknown }).code : null;
          if ((code === "40001" || code === "40P01") && attempt < maxAttempts) {
            continue;
          }
          if (code === "40001" || code === "40P01") {
            throw Object.assign(new Error("exhausted"), { code: "SERIALIZATION_RETRY_EXHAUSTED" });
          }
          throw error;
        }
      }
      throw Object.assign(new Error("exhausted"), { code: "SERIALIZATION_RETRY_EXHAUSTED" });
    },
  };

  public readonly auditStorePort = {
    initializeHead: async (
      tx: M06SerializableTxContextV1,
      scopeKind: Parameters<InMemoryM06AuditStoreV1["initializeHead"]>[1],
      scopeId: string,
    ) => this.auditStore.initializeHead(tx, scopeKind, scopeId),
    lockHeadsInOrder: async (
      tx: M06SerializableTxContextV1,
      scopes: Parameters<InMemoryM06AuditStoreV1["lockHeadsInOrder"]>[1],
    ) => {
      this.lockTrace.push(
        `audit_chain_heads:${scopes.map((s) => `${s.scopeKind}/${s.scopeId}`).join(",")}`,
      );
      return this.auditStore.lockHeadsInOrder(tx, scopes);
    },
    appendEvents: async (
      tx: M06SerializableTxContextV1,
      events: Parameters<InMemoryM06AuditStoreV1["appendEvents"]>[1],
      updatedHeads: Parameters<InMemoryM06AuditStoreV1["appendEvents"]>[2],
    ) => {
      if (this.failAuditOnNextAppend) {
        this.failAuditOnNextAppend = false;
        throw Object.assign(new Error("audit unavailable"), { code: "AUDIT_UNAVAILABLE" });
      }
      return this.auditStore.appendEvents(tx, events, updatedHeads);
    },
    readHead: async (
      txOrNull: M06SerializableTxContextV1 | null,
      scopeKind: Parameters<InMemoryM06AuditStoreV1["readHead"]>[1],
      scopeId: string,
    ) => this.auditStore.readHead(txOrNull, scopeKind, scopeId),
    readChain: async (
      scopeKind: Parameters<InMemoryM06AuditStoreV1["readChain"]>[0],
      scopeId: string,
    ) => this.auditStore.readChain(scopeKind, scopeId),
  };

  public readonly authStore: M06AuthStorePortV1 = {
    lockGlobalAuthGuard: async () => {
      this.lockTrace.push("global_auth_guard");
      return await Promise.resolve(structuredClone(this.globalAuthGuard));
    },
    updateGlobalAuthGuard: async (_tx, expected, next) => {
      if (this.globalAuthGuard.authSetVersion !== expected) {
        throw new Error("AUTH_GUARD_OCC_CONFLICT");
      }
      this.globalAuthGuard = structuredClone(next);
      return await Promise.resolve(structuredClone(this.globalAuthGuard));
    },
    lockPrincipalsAndSessionsInOrder: async (_tx, principalIds, sessionIds) => {
      this.lockTrace.push(`principals_sessions:${principalIds.join(",")}|${sessionIds.join(",")}`);
      const principals = principalIds
        .map((id) => this.principals.get(id))
        .filter((p): p is PrincipalRecordV1 => p !== undefined)
        .map((p) => structuredClone(p));
      const sessions = sessionIds
        .map((id) => this.sessions.get(id))
        .filter((s): s is SessionRecordV1 => s !== undefined)
        .map((s) => structuredClone(s));
      return await Promise.resolve({ principals, sessions });
    },
    findPrincipalByIssuerSubject: async (_tx, issuer, subject) => {
      for (const p of this.principals.values()) {
        if (p.issuer === issuer && p.subject === subject) return await Promise.resolve(p);
      }
      await Promise.resolve();
      return undefined;
    },
    findPrincipalById: async (_tx, principalId) =>
      await Promise.resolve(this.principals.get(principalId)),
    insertPrincipal: async (_tx, principal) => {
      this.principals.set(principal.principalId, structuredClone(principal));
      await Promise.resolve();
    },
    updatePrincipal: async (_tx, _expected, next) => {
      this.principals.set(next.principalId, structuredClone(next));
      await Promise.resolve();
    },
    countAllAuthRecordsForBootstrap: async () =>
      await Promise.resolve({
        principals: this.principals.size,
        invitations: this.invitations.size,
        roleAssignments: this.roleAssignments.size,
      }),
    insertInvitation: async (_tx, invitation) => {
      this.invitations.set(invitation.invitationId, structuredClone(invitation));
      await Promise.resolve();
    },
    findInvitationById: async (_tx, invitationId) =>
      await Promise.resolve(this.invitations.get(invitationId)),
    listInvitationsForIssuerSubject: async (_tx, issuer, subject) =>
      await Promise.resolve(
        [...this.invitations.values()].filter(
          (inv) => inv.issuer === issuer && inv.subject === subject,
        ),
      ),
    insertRoleAssignment: async (_tx, assignment) => {
      this.roleAssignments.set(assignment.assignmentId, structuredClone(assignment));
      await Promise.resolve();
    },
    listRoleAssignmentsForPrincipal: async (_tx, principalId) =>
      await Promise.resolve(
        [...this.roleAssignments.values()].filter((r) => r.principalId === principalId),
      ),
    listAllGlobalAdminAssignments: async () =>
      await Promise.resolve(
        [...this.roleAssignments.values()].filter(
          (r) => r.role === "ADMIN" && r.scopeKind === "GLOBAL",
        ),
      ),
    insertDelegation: async (_tx, delegation) => {
      this.delegations.set(delegation.delegationId, structuredClone(delegation));
      await Promise.resolve();
    },
    findDelegationById: async (_tx, delegationId) =>
      await Promise.resolve(this.delegations.get(delegationId)),
    listDelegationsForPrincipalReview: async (_tx, principalId, reviewId) =>
      await Promise.resolve(
        [...this.delegations.values()].filter(
          (d) => d.principalId === principalId && d.reviewId === reviewId,
        ),
      ),
    insertAuthTransition: async (_tx, transition) => {
      this.authTransitions.push(structuredClone(transition));
      await Promise.resolve();
    },
    listAuthTransitionsForTargets: async (
      _tx,
      targetKind: M06AuthTransitionTargetKind,
      targetIds,
    ) => {
      const set = new Set(targetIds);
      return await Promise.resolve(
        this.authTransitions.filter((t) => t.targetKind === targetKind && set.has(t.targetId)),
      );
    },
    insertSession: async (_tx, session) => {
      this.sessions.set(session.sessionId, structuredClone(session));
      await Promise.resolve();
    },
    findSessionByTokenSha256: async (_tx, hash) =>
      await Promise.resolve([...this.sessions.values()].find((s) => s.sessionTokenSha256 === hash)),
    findSessionById: async (_tx, sessionId) => await Promise.resolve(this.sessions.get(sessionId)),
    updateSession: async (_tx, _expected, next) => {
      this.sessions.set(next.sessionId, structuredClone(next));
      await Promise.resolve();
    },
    revokeAllSessionsForPrincipal: async (
      _tx,
      principalId,
      revokedAt,
      reason: M06SessionRevokeReason,
    ) => {
      let count = 0;
      for (const [id, session] of this.sessions.entries()) {
        if (session.principalId === principalId && session.revokedAtOrNull === null) {
          this.sessions.set(id, {
            ...session,
            sessionVersion: session.sessionVersion + 1,
            revokedAtOrNull: revokedAt,
            revokedReasonOrNull: reason,
          });
          count += 1;
        }
      }
      return await Promise.resolve(count);
    },
    savePreAuthTransaction: async (record) => {
      this.preAuthTransactions.set(record.transactionId, structuredClone(record));
      await Promise.resolve();
    },
    consumePreAuthTransaction: async (transactionId, consumedAt) => {
      const existing = this.preAuthTransactions.get(transactionId);
      if (existing?.consumedAtOrNull !== null) {
        await Promise.resolve();
        return undefined;
      }
      const next = { ...existing, consumedAtOrNull: consumedAt };
      this.preAuthTransactions.set(transactionId, next);
      return await Promise.resolve(next);
    },
    deletePreAuthTransaction: async (transactionId) => {
      this.preAuthTransactions.delete(transactionId);
      await Promise.resolve();
    },
  };

  #idemKey(tuple: M06IdempotencyTupleV1): string {
    return `${tuple.principalId}|${tuple.commandKind}|${tuple.objectScopeKind}|${tuple.objectScopeId}|${tuple.encodedKey}`;
  }

  public readonly editorialStore: M06EditorialStorePortV1 = {
    ensureResourceCommandGuardAndPointer: async (_tx, resourceIdentityId) => {
      const existingGuard = this.resourceGuards.get(resourceIdentityId);
      const existingPointer = this.pointers.get(resourceIdentityId);
      if (existingGuard !== undefined && existingPointer !== undefined) {
        return await Promise.resolve({
          guard: structuredClone(existingGuard),
          pointer: structuredClone(existingPointer),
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
      return await Promise.resolve({
        guard: structuredClone(guard),
        pointer: structuredClone(pointer),
        created: true,
      });
    },
    lockResourceGuardAndPointer: async (_tx, resourceIdentityId) => {
      this.lockTrace.push(`resource_guard_pointer:${resourceIdentityId}`);
      const guard = this.resourceGuards.get(resourceIdentityId);
      const pointer = this.pointers.get(resourceIdentityId);
      if (guard === undefined || pointer === undefined) {
        await Promise.resolve();
        return undefined;
      }
      return await Promise.resolve({
        guard: structuredClone(guard),
        pointer: structuredClone(pointer),
      });
    },
    incrementResourceCommandGuard: async (_tx, resourceIdentityId, expectedGuardVersion) => {
      const guard = this.resourceGuards.get(resourceIdentityId);
      if (guard?.guardVersion !== expectedGuardVersion) {
        throw new Error("RESOURCE_GUARD_OCC_CONFLICT");
      }
      const next: M06ResourceCommandGuardV1 = {
        resourceIdentityId,
        guardVersion: guard.guardVersion + 1,
      };
      this.resourceGuards.set(resourceIdentityId, next);
      return await Promise.resolve(structuredClone(next));
    },
    saveReviewSourceClosure: async (_tx, reviewSourceFingerprint, closure) => {
      this.reviewSources.set(reviewSourceFingerprint, structuredClone(closure));
      await Promise.resolve();
    },
    readReviewSourceClosure: async (_tx, reviewSourceFingerprint) =>
      await Promise.resolve(structuredClone(this.reviewSources.get(reviewSourceFingerprint))),
    insertEditorialReview: async (_tx, reviewState) => {
      this.reviews.set(reviewState.review.reviewId, structuredClone(reviewState));
      await Promise.resolve();
    },
    lockEditorialReviewsInOrder: async (_tx, reviewIds) => {
      this.lockTrace.push(`editorial_reviews:${reviewIds.join(",")}`);
      return await Promise.resolve(
        reviewIds
          .map((id) => this.reviews.get(id))
          .filter((r): r is EditorialReviewWithGuardsV1 => r !== undefined)
          .map((r) => structuredClone(r)),
      );
    },
    findEditorialReviewById: async (_tx, reviewId) =>
      await Promise.resolve(structuredClone(this.reviews.get(reviewId))),
    findNonTerminalReviewByDraftRevisionId: async (_tx, draftRevisionId) =>
      await Promise.resolve(
        structuredClone(
          [...this.reviews.values()].find(
            (r) =>
              r.review.draftRevisionId === draftRevisionId &&
              (r.review.state === "OPEN" || r.review.state === "READY_FOR_APPROVAL"),
          ),
        ),
      ),
    listNonTerminalReviewsByResourceVersion: async (_tx, resourceVersionIdentityId) =>
      await Promise.resolve(
        [...this.reviews.values()]
          .filter(
            (r) =>
              r.review.resourceVersionIdentityId === resourceVersionIdentityId &&
              (r.review.state === "OPEN" || r.review.state === "READY_FOR_APPROVAL"),
          )
          .map((r) => structuredClone(r)),
      ),
    updateEditorialReview: async (_tx, expectedRecordVersion, next) => {
      const existing = this.reviews.get(next.review.reviewId);
      if (existing?.review.recordVersion !== expectedRecordVersion) {
        throw new Error("REVIEW_OCC_CONFLICT");
      }
      this.reviews.set(next.review.reviewId, structuredClone(next));
      await Promise.resolve();
    },
    insertFieldDecision: async (_tx, decision) => {
      this.decisions.push(structuredClone(decision));
      await Promise.resolve();
    },
    listFieldDecisions: async (_tx, reviewId) =>
      await Promise.resolve(
        this.decisions.filter((d) => d.reviewId === reviewId).map((d) => structuredClone(d)),
      ),
    insertReviewerNote: async (_tx, note) => {
      this.notes.push(structuredClone(note));
      await Promise.resolve();
    },
    listReviewerNotes: async (_tx, reviewId) =>
      await Promise.resolve(
        this.notes.filter((n) => n.reviewId === reviewId).map((n) => structuredClone(n)),
      ),
    insertReviewBlocker: async (_tx, blocker) => {
      this.blockers.push(structuredClone(blocker));
      await Promise.resolve();
    },
    listReviewBlockers: async (_tx, reviewId) =>
      await Promise.resolve(
        this.blockers.filter((b) => b.reviewId === reviewId).map((b) => structuredClone(b)),
      ),
    insertBlockerOverride: async (_tx, override) => {
      this.overrides.push(structuredClone(override));
      await Promise.resolve();
    },
    listBlockerOverrides: async (_tx, reviewId) =>
      await Promise.resolve(
        this.overrides.filter((o) => o.reviewId === reviewId).map((o) => structuredClone(o)),
      ),
    insertCommandIdempotencyRecord: async (_tx, record) => {
      const key = this.#idemKey(record);
      if (this.idempotencyRecords.has(key)) return await Promise.resolve("CONFLICT");
      this.idempotencyRecords.set(key, structuredClone(record));
      return await Promise.resolve("INSERTED");
    },
    findCommandIdempotencyRecord: async (_tx, tuple) =>
      await Promise.resolve(structuredClone(this.idempotencyRecords.get(this.#idemKey(tuple)))),
  };

  public readonly publicationStore: M06PublicationStorePortV1 = {
    insertPublicationSnapshot: async (_tx, snapshot) => {
      if (this.snapshots.has(snapshot.publicationSnapshotId)) {
        throw new Error("DUPLICATE_SNAPSHOT");
      }
      this.snapshots.set(snapshot.publicationSnapshotId, structuredClone(snapshot));
      await Promise.resolve();
    },
    insertPrivatePublicationProvenance: async (_tx, provenance) => {
      this.privateProvenances.set(provenance.publicationSnapshotId, structuredClone(provenance));
      await Promise.resolve();
    },
    insertPublicationStatusTransition: async (_tx, transition) => {
      const list = this.transitionsBySnapshot.get(transition.publicationSnapshotId) ?? [];
      list.push(structuredClone(transition));
      this.transitionsBySnapshot.set(transition.publicationSnapshotId, list);
      await Promise.resolve();
    },
    updateCurrentPublicationPointer: async (_tx, expectedPointerVersion, next) => {
      const existing = this.pointers.get(next.resourceIdentityId);
      if (existing?.pointerVersion !== expectedPointerVersion) {
        throw new Error("POINTER_OCC_CONFLICT");
      }
      this.pointers.set(next.resourceIdentityId, structuredClone(next));
      await Promise.resolve();
    },
    insertOutboxEvent: async (_tx, event) => {
      this.outboxEvents.push(structuredClone(event));
      await Promise.resolve();
    },
    findPublicationSnapshotById: async (_tx, publicationSnapshotId) =>
      await Promise.resolve(structuredClone(this.snapshots.get(publicationSnapshotId))),
    findPrivatePublicationProvenance: async (_tx, publicationSnapshotId) =>
      await Promise.resolve(structuredClone(this.privateProvenances.get(publicationSnapshotId))),
    listPublicationStatusTransitions: async (_tx, publicationSnapshotId) =>
      await Promise.resolve(
        (this.transitionsBySnapshot.get(publicationSnapshotId) ?? []).map((t) =>
          structuredClone(t),
        ),
      ),
    findCurrentPublicationPointer: async (_tx, resourceIdentityId) =>
      await Promise.resolve(structuredClone(this.pointers.get(resourceIdentityId))),
    listOutboxEventsForResource: async (_tx, resourceIdentityId) =>
      await Promise.resolve(
        this.outboxEvents
          .filter((event) => event.resourceIdentityId === resourceIdentityId)
          .map((event) => structuredClone(event)),
      ),
  };

  public readonly outboxProjectionStore: M06OutboxProjectionStorePortV1 = {
    readOutboxEvent: async (eventId) =>
      await Promise.resolve(
        structuredClone(this.outboxEvents.find((event) => event.eventId === eventId)),
      ),
    listPendingOutboxEvents: async (limit) => {
      const pending = this.outboxEvents.filter((event) => {
        const state = this.outboxDeliveries.get(event.eventId);
        return state === undefined || state.status === "PENDING";
      });
      return await Promise.resolve(pending.slice(0, limit).map((e) => structuredClone(e)));
    },
    leaseOutboxDelivery: async (eventId, leaseOwner, leaseExpiresAt, nowIso) => {
      const existing = this.outboxDeliveries.get(eventId);
      if (existing !== undefined) {
        if (existing.status === "DELIVERED" || existing.status === "DEAD_LETTERED") {
          await Promise.resolve();
          return undefined;
        }
        if (
          existing.status === "LEASED" &&
          existing.leaseExpiresAtOrNull !== null &&
          Date.parse(existing.leaseExpiresAtOrNull) > Date.parse(nowIso)
        ) {
          await Promise.resolve();
          return undefined;
        }
        const nextAttempt = existing.attemptCount + 1;
        if (nextAttempt > M06_LIMITS.maxOutboxAttempts) {
          await Promise.resolve();
          return undefined;
        }
        const leased: OutboxDeliveryStateV1 = {
          ...existing,
          status: "LEASED",
          attemptCount: nextAttempt,
          leaseOwnerOrNull: leaseOwner,
          leaseExpiresAtOrNull: leaseExpiresAt,
          deliveryVersion: existing.deliveryVersion + 1,
        };
        this.outboxDeliveries.set(eventId, leased);
        return await Promise.resolve(structuredClone(leased));
      }
      const leased: OutboxDeliveryStateV1 = {
        eventId,
        status: "LEASED",
        attemptCount: 1,
        leaseOwnerOrNull: leaseOwner,
        leaseExpiresAtOrNull: leaseExpiresAt,
        deliveredAtOrNull: null,
        lastErrorCodeOrNull: null,
        deliveryVersion: 1,
      };
      this.outboxDeliveries.set(eventId, leased);
      return await Promise.resolve(structuredClone(leased));
    },
    markOutboxDelivered: async (eventId, expectedDeliveryVersion, deliveredAt) => {
      const existing = this.outboxDeliveries.get(eventId);
      if (existing?.deliveryVersion !== expectedDeliveryVersion) {
        throw new Error("DELIVERY_OCC_CONFLICT");
      }
      const next: OutboxDeliveryStateV1 = {
        ...existing,
        status: "DELIVERED",
        leaseOwnerOrNull: null,
        leaseExpiresAtOrNull: null,
        deliveredAtOrNull: deliveredAt,
        lastErrorCodeOrNull: null,
        deliveryVersion: existing.deliveryVersion + 1,
      };
      this.outboxDeliveries.set(eventId, next);
      return await Promise.resolve(structuredClone(next));
    },
    markOutboxAttemptFailed: async (eventId, expectedDeliveryVersion, errorCode, nextStatus) => {
      const existing = this.outboxDeliveries.get(eventId);
      if (existing?.deliveryVersion !== expectedDeliveryVersion) {
        throw new Error("DELIVERY_OCC_CONFLICT");
      }
      const next: OutboxDeliveryStateV1 = {
        ...existing,
        status: nextStatus,
        leaseOwnerOrNull: null,
        leaseExpiresAtOrNull: null,
        lastErrorCodeOrNull: errorCode,
        deliveryVersion: existing.deliveryVersion + 1,
      };
      this.outboxDeliveries.set(eventId, next);
      return await Promise.resolve(structuredClone(next));
    },
    readOutboxDeliveryState: async (eventId) =>
      await Promise.resolve(structuredClone(this.outboxDeliveries.get(eventId))),
  };

  public readonly historicalDraftClosurePort: HistoricalDraftClosureReadPortV1 = {
    readVerifiedClosure: async (revisionId) => {
      const closure = this.closuresByRevisionId.get(revisionId);
      if (closure === undefined) return await Promise.resolve({ kind: "NOT_FOUND" });
      return await Promise.resolve({ kind: "FOUND", closure: structuredClone(closure) });
    },
  };

  public readonly identityApprovalClosurePort: IdentityApprovalClosurePortV1 = {
    reconcileWithSharedFence: async () => {
      this.lockTrace.push("m03_m04_lock_predecessor_shared");
      return await Promise.resolve(structuredClone(this.identityReconciliationResult));
    },
    preflightReadOnly: async () =>
      await Promise.resolve(structuredClone(this.identityReconciliationResult)),
  };

  public readonly sourceEvidenceReadPort: SourceEvidenceReadPortV1 = {
    listRetainedEntries: async () => await Promise.resolve({ kind: "UNAVAILABLE" }),
    readRetainedDocument: async () => await Promise.resolve({ kind: "UNAVAILABLE" }),
    readEvidenceLocator: async () => await Promise.resolve({ kind: "UNAVAILABLE" }),
    checkEvidenceBytesAvailability: async () =>
      await Promise.resolve(structuredClone(this.evidenceAvailabilityResult)),
  };

  public async seedPrincipal(input: {
    readonly principalId: string;
    readonly role: RoleAssignmentV1["role"];
    readonly scopeKind: RoleAssignmentV1["scopeKind"];
    readonly resourceIdentityIdOrNull: string | null;
    readonly mfa?: boolean;
    readonly mfaVerifiedAt?: string;
  }) {
    const principal = PrincipalRecordV1Schema.parse({
      schemaVersion: "M06_PRINCIPAL_V1",
      principalId: input.principalId,
      issuer: "https://idp.example.test",
      subject: `sub-${input.principalId}`,
      firstInvitationId: `inv_${hex32("1")}`,
      status: "ACTIVE",
      roleAssignmentsVersion: 1,
      createdAt: T0,
      updatedAt: T0,
    });
    this.principals.set(principal.principalId, principal);

    const assignmentBase = {
      schemaVersion: "M06_ROLE_ASSIGNMENT_V1" as const,
      assignmentId: generateOpaqueId("ras_"),
      principalId: principal.principalId,
      role: input.role,
      scopeKind: input.scopeKind,
      resourceIdentityIdOrNull: input.resourceIdentityIdOrNull,
      reason: "Test role assignment",
      grantedByPrincipalIdOrSystem: "SYSTEM" as const,
      grantedAt: T0,
    };
    const assignment: RoleAssignmentV1 = {
      ...assignmentBase,
      recordFingerprint: computeRoleAssignmentFingerprint(assignmentBase),
    };
    this.roleAssignments.set(assignment.assignmentId, assignment);

    await this.auditStore.initializeHead(
      { txId: "seed", attempt: 1, dbNowIso: T0 },
      "PRINCIPAL",
      principal.principalId,
    );

    const useMfa = input.mfa ?? true;
    const createdSession = createSessionRecord({
      principal,
      authTime: new Date(T0),
      upstreamExpiresAt: new Date(T8H),
      assurance: useMfa
        ? {
            level: "MFA",
            acrOrNull: "urn:mace:incommon:iap:silver",
            amr: ["pwd", "hwk"],
            mfaVerifiedAtOrNull: input.mfaVerifiedAt ?? T1,
          }
        : {
            level: "STANDARD",
            acrOrNull: null,
            amr: ["pwd"],
            mfaVerifiedAtOrNull: null,
          },
      now: new Date(T1),
    });
    this.sessions.set(createdSession.session.sessionId, createdSession.session);

    return {
      principal,
      assignment,
      session: createdSession.session,
      actorContext: {
        actorPrincipalId: principal.principalId,
        actorSessionId: createdSession.session.sessionId,
      },
    };
  }

  public seedDelegation(input: {
    readonly targetPrincipalId: string;
    readonly grantedByPrincipalId: string;
    readonly delegationKind: DelegationGrantV1["delegationKind"];
    readonly resourceIdentityId: string;
    readonly reviewId: string;
    readonly blockerCodeOrNull: M06SoftBlockerCode | null;
    readonly grantedAt?: string;
    readonly expiresAt?: string;
  }): DelegationGrantV1 {
    const base = {
      schemaVersion: "M06_DELEGATION_GRANT_V1" as const,
      delegationId: generateOpaqueId("del_"),
      principalId: input.targetPrincipalId,
      delegationKind: input.delegationKind,
      resourceIdentityId: input.resourceIdentityId,
      reviewId: input.reviewId,
      blockerCodeOrNull: input.blockerCodeOrNull,
      reason: "Scoped test delegation",
      grantedByPrincipalId: input.grantedByPrincipalId,
      grantedAt: input.grantedAt ?? T0,
      expiresAt: input.expiresAt ?? T24H,
    };
    const grant: DelegationGrantV1 = {
      ...base,
      recordFingerprint: computeDelegationGrantFingerprint(base),
    };
    this.delegations.set(grant.delegationId, grant);
    return grant;
  }

  public createEditorialService(): M06EditorialServiceV1 {
    return new M06EditorialServiceV1({
      txPort: this.txPort,
      editorialStore: this.editorialStore,
      authStore: this.authStore,
      auditStore: this.auditStorePort,
      historicalDraftClosurePort: this.historicalDraftClosurePort,
      identityApprovalClosurePort: this.identityApprovalClosurePort,
      sourceEvidenceReadPort: this.sourceEvidenceReadPort,
    });
  }

  public createPublicationService(options?: {
    readonly nowProvider?: () => Date;
  }): M06PublicationServiceV1 {
    return new M06PublicationServiceV1({
      txPort: this.txPort,
      publicationStore: this.publicationStore,
      editorialStore: this.editorialStore,
      authStore: this.authStore,
      auditStore: this.auditStorePort,
      identityApprovalClosurePort: this.identityApprovalClosurePort,
      sourceEvidenceReadPort: this.sourceEvidenceReadPort,
      ...(options?.nowProvider !== undefined ? { nowProvider: options.nowProvider } : {}),
    });
  }
}

/**
 * Helper: opens a review for `closure`, records decisions for every material field using
 * `editorActor`, optionally customizes specific fields (`EDIT` / `HIDE` / `REQUEST_CREATOR_CLARIFICATION`),
 * evaluates, and optionally overrides soft blockers.
 */
async function openDecideAndEvaluateReview(input: {
  readonly harness: TransactionalInMemoryHarness;
  readonly editorialService: M06EditorialServiceV1;
  readonly closure: M05HistoricalDraftClosureV1;
  readonly deciderActor: { readonly actorPrincipalId: string; readonly actorSessionId: string };
  readonly overrideActor?: { readonly actorPrincipalId: string; readonly actorSessionId: string };
  readonly hideCategories?: boolean;
  readonly editCapabilitiesReorder?: boolean;
  readonly requestClarificationOnCategories?: boolean;
  readonly overrideSoftBlockers?: boolean;
  readonly expectedResourceGuardVersionOrNull?: number | null;
}) {
  const { harness, editorialService, closure, deciderActor } = input;
  harness.closuresByRevisionId.set(closure.draftRevision.revisionId, closure);

  const openRes = await editorialService.executeCommand(deciderActor, {
    schemaVersion: "M06_COMMAND_V1",
    commandKind: "OpenReview",
    requestId: generateOpaqueId("req_"),
    idempotencyKey: `open-${closure.draftRevision.revisionId}`,
    draftRevisionId: closure.draftRevision.revisionId,
    expectedDraftRecordFingerprint: closure.draftRevision.recordFingerprint,
    expectedInputFingerprint: closure.inputFingerprint,
    expectedResourceIdentityId: closure.draftRevision.provenanceIndex.lineage.resourceIdentityId,
    expectedResourceVersionIdentityId:
      closure.draftRevision.provenanceIndex.lineage.resourceVersionIdentityId,
    expectedSourceSnapshotId: closure.draftRevision.provenanceIndex.lineage.sourceSnapshotId,
    expectedSourceRevision: closure.draftRevision.provenanceIndex.lineage.sourceRevision,
    expectedResourceGuardVersionOrNull: input.expectedResourceGuardVersionOrNull ?? null,
  });
  expect(openRes.kind).toBe("ACCEPTED");
  const reviewId = (openRes as Extract<typeof openRes, { kind: "ACCEPTED" }>).objectId;

  const derived = deriveDraftFieldsFromClosure(closure);
  expect(derived.ok).toBe(true);
  if (!derived.ok) throw new Error("unexpected");

  for (const field of derived.fields) {
    const review = must(harness.reviews.get(reviewId));
    let decision: "ACCEPT" | "EDIT" | "HIDE" | "REQUEST_CREATOR_CLARIFICATION" = "ACCEPT";
    let replacementOrNull = null;
    let reasonCode:
      "SOURCE_CONFIRMED" | "COPY_CLARIFIED" | "OUT_OF_SCOPE_REMOVED" | "CREATOR_INPUT_REQUIRED" =
      "SOURCE_CONFIRMED";

    if (input.hideCategories === true && field.fieldKey === "IDENTITY/categories/items[*].text") {
      decision = "HIDE";
      reasonCode = "OUT_OF_SCOPE_REMOVED";
    } else if (
      input.requestClarificationOnCategories === true &&
      field.fieldKey === "IDENTITY/categories/items[*].text"
    ) {
      decision = "REQUEST_CREATOR_CLARIFICATION";
      reasonCode = "CREATOR_INPUT_REQUIRED";
    } else if (
      input.editCapabilitiesReorder === true &&
      field.fieldKey === "CAPABILITIES/capabilities/items[*].text" &&
      field.atoms.length >= 3
    ) {
      // Reorder: put optional atom 2 before required atom 0, and omit optional atom 1!
      decision = "EDIT";
      reasonCode = "COPY_CLARIFIED";
      replacementOrNull = buildEditProgramV1({
        fieldKey: field.fieldKey,
        selectedAtomIds: [must(field.atoms[2]).atomId, must(field.atoms[0]).atomId],
        joinLiteralOrNull: " — ",
      });
    }

    const decRes = await editorialService.executeCommand(deciderActor, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "RecordFieldDecision",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: `dec-${reviewId}-${field.fieldKey}`,
      reviewId,
      fieldKey: field.fieldKey,
      decision,
      replacementOrNull,
      reasonCode,
      noteOrNull: "Internal editorial note that must NEVER leak into publication",
      expectedReviewVersion: review.review.recordVersion,
      expectedDecisionSetVersion: review.review.decisionSetVersion,
      expectedFieldVersion: 0,
    });
    expect(decRes.kind).toBe("ACCEPTED");
  }

  // First EvaluateReview
  let review = must(harness.reviews.get(reviewId));
  let evalRes = await editorialService.executeCommand(deciderActor, {
    schemaVersion: "M06_COMMAND_V1",
    commandKind: "EvaluateReview",
    requestId: generateOpaqueId("req_"),
    idempotencyKey: `eval-1-${reviewId}`,
    reviewId,
    expectedReviewVersion: review.review.recordVersion,
    expectedDecisionSetVersion: review.review.decisionSetVersion,
    expectedBlockerSetVersion: review.review.blockerSetVersion,
    expectedOverrideSetVersion: review.overrideSetVersion,
  });
  expect(evalRes.kind).toBe("ACCEPTED");

  // Override soft blockers if requested, then re-evaluate to READY_FOR_APPROVAL.
  if (input.overrideSoftBlockers === true && input.overrideActor !== undefined) {
    const active = resolveActiveBlockerState(
      reviewId,
      harness.blockers.filter((b) => b.reviewId === reviewId),
      harness.overrides.filter((o) => o.reviewId === reviewId),
    );
    expect(active.ok).toBe(true);
    if (active.ok) {
      for (const soft of active.state.openSoftBlockers) {
        review = must(harness.reviews.get(reviewId));
        const ovrRes = await editorialService.executeCommand(input.overrideActor, {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "OverrideSoftBlocker",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `ovr-${reviewId}-${soft.occurrenceId}`,
          reviewId,
          blockerRecordId: soft.blockerRecordId,
          blockerOccurrenceId: soft.occurrenceId,
          expectedOpenBlockerRecordFingerprint: soft.recordFingerprint,
          blockerCode: soft.blockerCode as M06SoftBlockerCode,
          reasonCode: "CREATOR_INPUT_REQUIRED",
          note: "Internal override rationale excluded from approved content",
          visiblePublicationNote: "Optional category clarification pending creator follow-up.",
          delegationIdOrNull: null,
          expectedReviewVersion: review.review.recordVersion,
          expectedBlockerSetVersion: review.review.blockerSetVersion,
          expectedOverrideSetVersion: review.overrideSetVersion,
        });
        expect(ovrRes.kind).toBe("ACCEPTED");
      }
    }

    review = must(harness.reviews.get(reviewId));
    evalRes = await editorialService.executeCommand(deciderActor, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "EvaluateReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: `eval-2-${reviewId}`,
      reviewId,
      expectedReviewVersion: review.review.recordVersion,
      expectedDecisionSetVersion: review.review.decisionSetVersion,
      expectedBlockerSetVersion: review.review.blockerSetVersion,
      expectedOverrideSetVersion: review.overrideSetVersion,
    });
    expect(evalRes.kind).toBe("ACCEPTED");
  }

  return { reviewId, reviewState: must(harness.reviews.get(reviewId)) };
}

// ============================================================================
// 1. Assembly, Fingerprints, Content-Addressed IDs, and Bounds (§9.2–§9.4)
// ============================================================================

describe("M06 publication assembly & canonical preimages (§9.2–§9.4)", () => {
  it("assembles all 14 sections in registry order with ACCEPT/EDIT/HIDE, exact M05 atoms, synthetic provenance, visible override notes, and verified fingerprints/IDs", async () => {
    const harness = new TransactionalInMemoryHarness();
    const editor = await harness.seedPrincipal({
      principalId: `pri_${hex32("1")}`,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });
    const admin = await harness.seedPrincipal({
      principalId: `pri_${hex32("2")}`,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
    });
    const editorialService = harness.createEditorialService();
    const { closure } = buildValidM05Closure({ includeOptionalExtraAtoms: true });

    const { reviewId, reviewState } = await openDecideAndEvaluateReview({
      harness,
      editorialService,
      closure,
      deciderActor: editor.actorContext,
      overrideActor: admin.actorContext,
      editCapabilitiesReorder: true,
      requestClarificationOnCategories: true,
      overrideSoftBlockers: true,
    });

    const decisions = harness.decisions.filter((d) => d.reviewId === reviewId);
    const resolvedDecisions = resolveEffectiveDecisionsByField(decisions, reviewId);
    expect(resolvedDecisions.ok).toBe(true);
    const activeBlockers = resolveActiveBlockerState(
      reviewId,
      harness.blockers.filter((b) => b.reviewId === reviewId),
      harness.overrides.filter((o) => o.reviewId === reviewId),
    );
    expect(activeBlockers.ok).toBe(true);
    if (!resolvedDecisions.ok || !activeBlockers.ok) throw new Error("unexpected");

    const assembled = assemblePublicationArtifactV1({
      reviewState,
      closure,
      effectiveDecisionsByField: resolvedDecisions.resolved.effectiveByField,
      activeBlockerState: activeBlockers.state,
      predecessorPublicationSnapshotIdOrNull: null,
      replacementKind: "INITIAL",
      approvedByPrincipalId: admin.principal.principalId,
      approvedAt: T2,
    });
    expect(assembled.ok).toBe(true);
    if (!assembled.ok) throw new Error("unexpected");

    const {
      approvedContent,
      publicProvenanceSummary,
      privateProvenance,
      snapshot,
      contentFingerprint,
      provenanceFingerprint,
      privateProvenanceFingerprint,
    } = assembled.artifact;

    // All 14 sections in exact registry order.
    expect(approvedContent.sections.map((s) => s.key)).toEqual([...M05_SECTION_KEYS]);

    // EDIT on CAPABILITIES: reordered [atom2, atom0], separator " — " then null, atom1 omitted.
    const capSection = must(approvedContent.sections.find((s) => s.key === "CAPABILITIES"));
    expect(capSection.items).toHaveLength(2);
    expect(capSection.items[0]?.text).toContain("Generates audit reports");
    expect(capSection.items[0]?.separatorAfterOrNull).toBe(" — ");
    expect(capSection.items[1]?.text).toContain("Parses repository manifests");
    expect(capSection.items[1]?.separatorAfterOrNull).toBeNull();

    // Excluded optional categories field absent from approvedContent; visible override note present.
    const identitySection = must(approvedContent.sections.find((s) => s.key === "IDENTITY"));
    expect(
      identitySection.items.some((i) => i.fieldKey === "IDENTITY/categories/items[*].text"),
    ).toBe(false);
    expect(approvedContent.visiblePublicationNotes).toEqual([
      {
        blockerCode: "NONMATERIAL_CREATOR_CLARIFICATION",
        note: "Optional category clarification pending creator follow-up.",
      },
    ]);
    expect(privateProvenance.overrideIds).toHaveLength(1);

    // Synthetic provenance item copied byte-exactly from M05 draft.
    const synthSection = must(
      approvedContent.sections.find((s) => s.key === "SOURCE_AND_EVIDENCE"),
    );
    const m05Synth = must(
      closure.draftRevision.sections.find((s) => s.key === "SOURCE_AND_EVIDENCE")?.items[0],
    );
    expect(synthSection.items).toHaveLength(1);
    expect(synthSection.items[0]).toEqual({
      fieldKey: M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
      atomId: m05Synth.atomId,
      text: m05Synth.text,
      displayClass: "PROVENANCE_METADATA",
      qualifierCodes: [],
      separatorAfterOrNull: null,
    });

    // Public/private provenance 1:1 with approved items; no draft label, internal notes, or confidence.
    const allApprovedItems = approvedContent.sections.flatMap((s) => s.items);
    expect(publicProvenanceSummary.fieldBindings).toHaveLength(allApprovedItems.length);
    expect(privateProvenance.fieldBindings).toHaveLength(allApprovedItems.length);
    const serializedPublic = JSON.stringify({ approvedContent, publicProvenanceSummary });
    expect(serializedPublic).not.toContain("AI-generated draft — human review required");
    expect(serializedPublic).not.toContain("Internal editorial note");
    expect(serializedPublic).not.toContain("Internal override rationale");
    expect(serializedPublic).not.toContain("confidence");

    // Exact canonical fingerprint & content-addressed ID preimage verification (§9.2).
    expect(contentFingerprint).toBe(fingerprintM06(approvedContent));
    expect(provenanceFingerprint).toBe(fingerprintM06(publicProvenanceSummary));
    expect(privateProvenanceFingerprint).toBe(
      computePrivateProvenancePreimageFingerprint(
        omitKeys(privateProvenance, ["publicationSnapshotId", "recordFingerprint"]),
      ),
    );
    expect(snapshot.publicationSnapshotId).toBe(
      computePublicationSnapshotId(
        omitKeys(snapshot, ["publicationSnapshotId", "recordFingerprint"]),
      ),
    );
    expect(snapshot.publicationSnapshotId.startsWith("pub_")).toBe(true);
    expect(privateProvenance.publicationSnapshotId).toBe(snapshot.publicationSnapshotId);
    expect(snapshot.recordFingerprint).toBe(
      computePublicationSnapshotRecordFingerprint(omitKeys(snapshot, ["recordFingerprint"])),
    );
    expect(verifyPublicationSnapshotIntegrityV1(snapshot, privateProvenance)).toEqual({ ok: true });

    // Integrity verifier detects tampered private provenance or snapshot.
    const tamperedPrivate = { ...privateProvenance, overrideIds: [] };
    expect(verifyPublicationSnapshotIntegrityV1(snapshot, tamperedPrivate).ok).toBe(false);

    // Status transition & outbox event content-addressed IDs (§9.3–§9.4).
    const transition = buildPublicationStatusTransitionV1({
      publicationSnapshotId: snapshot.publicationSnapshotId,
      priorTransitionIdOrNull: null,
      fromStatusOrNull: null,
      toStatus: "INTERNAL_APPROVED",
      reasonCode: "INITIAL_APPROVAL",
      actorPrincipalId: admin.principal.principalId,
      occurredAt: T2,
    });
    expect(transition.transitionId.startsWith("pst_")).toBe(true);

    const outboxEvent = buildPublicationOutboxEventV1({
      eventType: "PUBLICATION_SNAPSHOT_APPROVED_V1",
      resourceIdentityId: "res_1",
      publicationSnapshotIds: [snapshot.publicationSnapshotId],
      transitionIds: [transition.transitionId],
      payload: {
        approvedSnapshotIdOrNull: snapshot.publicationSnapshotId,
        latestHistoricalSnapshotId: snapshot.publicationSnapshotId,
        latestHistoricalStatus: "INTERNAL_APPROVED",
        pointerVersion: 2,
      },
      createdAt: T2,
    });
    expect(outboxEvent.eventId.startsWith("evt_")).toBe(true);
    expect(outboxEvent.payloadFingerprint).toBe(fingerprintM06(outboxEvent.payload));
  }, 30_000);

  it("enforces CAPACITY_EXCEEDED when total approved items exceed 64", async () => {
    const harness = new TransactionalInMemoryHarness();
    const editor = await harness.seedPrincipal({
      principalId: `pri_${hex32("1")}`,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });
    const editorialService = harness.createEditorialService();
    const { closure } = buildValidM05Closure({ includeOptionalExtraAtoms: true });
    const { reviewId, reviewState } = await openDecideAndEvaluateReview({
      harness,
      editorialService,
      closure,
      deciderActor: editor.actorContext,
    });

    const derived = deriveDraftFieldsFromClosure(closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) throw new Error("unexpected");

    // Synthesize a derived field list exceeding 64 total atoms (e.g., 64 material atoms + 1 synthetic = 65).
    const baseCapField = must(derived.fieldByKey.get("CAPABILITIES/capabilities/items[*].text"));
    const baseAtom = must(baseCapField.atoms[0]);
    const inflatedAtoms = Array.from({ length: 64 }, (_, idx) => ({
      ...baseAtom,
      atomId: `dat_${sha256Hex(`inflated-${String(idx)}`)}`,
    }));
    const inflatedFields = derived.fields.map((field) =>
      field.fieldKey === baseCapField.fieldKey ? { ...field, atoms: inflatedAtoms } : field,
    );
    const resolvedDecisions = resolveEffectiveDecisionsByField(
      harness.decisions.filter((d) => d.reviewId === reviewId),
      reviewId,
    );
    const activeBlockers = resolveActiveBlockerState(reviewId, [], []);
    if (!resolvedDecisions.ok || !activeBlockers.ok) throw new Error("unexpected");

    const result = assemblePublicationArtifactV1({
      reviewState,
      closure,
      derivedFields: { ...derived, fields: inflatedFields },
      effectiveDecisionsByField: resolvedDecisions.resolved.effectiveByField,
      activeBlockerState: activeBlockers.state,
      predecessorPublicationSnapshotIdOrNull: null,
      replacementKind: "INITIAL",
      approvedByPrincipalId: `pri_${hex32("2")}`,
      approvedAt: T2,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("CAPACITY_EXCEEDED");
    }
  }, 30_000);
});

// ============================================================================
// 2. Full Publication Lifecycle: INITIAL -> SUPERSEDES_APPROVED -> HIDE ->
//    CORRECTS_HIDDEN -> REVOKE -> CORRECTS_REVOKED
// ============================================================================

describe("M06PublicationServiceV1 lifecycle (INITIAL, SUPERSEDES_APPROVED, CORRECTS_HIDDEN, CORRECTS_REVOKED)", () => {
  it("executes full INITIAL -> SUPERSEDES_APPROVED -> HIDE -> CORRECTS_HIDDEN -> REVOKE -> CORRECTS_REVOKED chain with exact pointer, transitions, outbox, and audit", async () => {
    const harness = new TransactionalInMemoryHarness();
    const editor = await harness.seedPrincipal({
      principalId: `pri_${hex32("1")}`,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });
    const approver = await harness.seedPrincipal({
      principalId: `pri_${hex32("2")}`,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
    });
    const editorialService = harness.createEditorialService();
    const pubService = harness.createPublicationService();

    // --- 1. INITIAL approval ---
    const { closure: c1 } = buildValidM05Closure({ regenerationToken: "r1" });
    const { reviewId: rev1, reviewState: rs1 } = await openDecideAndEvaluateReview({
      harness,
      editorialService,
      closure: c1,
      deciderActor: editor.actorContext,
      hideCategories: true,
    });

    // Also open a sibling nonterminal review on the same resourceVersionIdentityId to prove
    // approval transitions sibling nonterminal reviews -> SUPERSEDED (§6.1).
    const { closure: c1Sibling } = buildValidM05Closure({ regenerationToken: "r1-sibling" });
    harness.closuresByRevisionId.set(c1Sibling.draftRevision.revisionId, c1Sibling);
    const openSibling = await editorialService.executeCommand(editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "open-sibling-r1",
      draftRevisionId: c1Sibling.draftRevision.revisionId,
      expectedDraftRecordFingerprint: c1Sibling.draftRevision.recordFingerprint,
      expectedInputFingerprint: c1Sibling.inputFingerprint,
      expectedResourceIdentityId: "res_1",
      expectedResourceVersionIdentityId: "rvi_1",
      expectedSourceSnapshotId: "snap_1",
      expectedSourceRevision: SOURCE_REV,
      expectedResourceGuardVersionOrNull: must(harness.resourceGuards.get("res_1")).guardVersion,
    });
    expect(openSibling.kind).toBe("ACCEPTED");
    const siblingReviewId = (openSibling as Extract<typeof openSibling, { kind: "ACCEPTED" }>)
      .objectId;

    const approve1 = await pubService.executeCommand(approver.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "ApproveInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "approve-1",
      reviewId: rev1,
      expectedReviewVersion: rs1.review.recordVersion,
      expectedDecisionSetVersion: rs1.review.decisionSetVersion,
      expectedBlockerSetVersion: rs1.review.blockerSetVersion,
      expectedOverrideSetVersion: rs1.overrideSetVersion,
      expectedPointerVersion: 1,
      delegationIdOrNull: null,
    });
    expect(approve1.kind).toBe("ACCEPTED");
    if (approve1.kind !== "ACCEPTED") throw new Error("unexpected");
    const snap1Id = must(approve1.createdRecordIdOrNull);

    // Assert exact §13 lock order!
    expect(harness.lockTrace[0]).toBe("global_auth_guard");
    expect(harness.lockTrace[1]).toContain("principals_sessions:");
    expect(harness.lockTrace[2]).toBe("m03_m04_lock_predecessor_shared");
    expect(harness.lockTrace[3]).toBe("resource_guard_pointer:res_1");
    expect(harness.lockTrace[4]).toContain("editorial_reviews:");
    expect(harness.lockTrace[5]).toContain("audit_chain_heads:");

    const snap1 = must(harness.snapshots.get(snap1Id));
    expect(snap1.replacementKind).toBe("INITIAL");
    expect(snap1.predecessorPublicationSnapshotIdOrNull).toBeNull();
    expect(harness.reviews.get(rev1)?.review.state).toBe("APPROVED");
    expect(harness.reviews.get(siblingReviewId)?.review.state).toBe("SUPERSEDED");

    const ptr1 = must(harness.pointers.get("res_1"));
    expect(ptr1.approvedSnapshotIdOrNull).toBe(snap1Id);
    expect(ptr1.latestHistoricalSnapshotIdOrNull).toBe(snap1Id);
    expect(ptr1.latestHistoricalStatusOrNull).toBe("INTERNAL_APPROVED");
    expect(ptr1.pointerVersion).toBe(2);
    expect(harness.outboxEvents).toHaveLength(1);
    expect(harness.outboxEvents[0]?.eventType).toBe("PUBLICATION_SNAPSHOT_APPROVED_V1");
    expect(harness.outboxEvents[0]?.publicationSnapshotIds).toEqual([snap1Id]);
    expect(harness.outboxEvents[0]?.transitionIds).toHaveLength(1);

    // --- 2. SUPERSEDES_APPROVED ---
    const { closure: c2 } = buildValidM05Closure({
      regenerationToken: "r2",
      resourceVersionIdentityId: "rvi_2",
      sourceSnapshotId: "snap_2",
    });
    const { reviewId: rev2, reviewState: rs2 } = await openDecideAndEvaluateReview({
      harness,
      editorialService,
      closure: c2,
      deciderActor: editor.actorContext,
      expectedResourceGuardVersionOrNull: must(harness.resourceGuards.get("res_1")).guardVersion,
    });
    const approve2 = await pubService.executeCommand(approver.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "ApproveInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "approve-2",
      reviewId: rev2,
      expectedReviewVersion: rs2.review.recordVersion,
      expectedDecisionSetVersion: rs2.review.decisionSetVersion,
      expectedBlockerSetVersion: rs2.review.blockerSetVersion,
      expectedOverrideSetVersion: rs2.overrideSetVersion,
      expectedPointerVersion: 2,
      delegationIdOrNull: null,
    });
    expect(approve2.kind).toBe("ACCEPTED");
    if (approve2.kind !== "ACCEPTED") throw new Error("unexpected");
    const snap2Id = must(approve2.createdRecordIdOrNull);
    const snap2 = must(harness.snapshots.get(snap2Id));
    expect(snap2.replacementKind).toBe("SUPERSEDES_APPROVED");
    expect(snap2.predecessorPublicationSnapshotIdOrNull).toBe(snap1Id);

    // Old snapshot S1 has SUPERSEDED transition appended.
    const snap1Transitions = must(harness.transitionsBySnapshot.get(snap1Id));
    expect(snap1Transitions).toHaveLength(2);
    expect(snap1Transitions[1]?.toStatus).toBe("SUPERSEDED");
    expect(snap1Transitions[1]?.reasonCode).toBe("NEW_APPROVED_REVISION");

    const ptr2 = must(harness.pointers.get("res_1"));
    expect(ptr2.approvedSnapshotIdOrNull).toBe(snap2Id);
    expect(ptr2.latestHistoricalSnapshotIdOrNull).toBe(snap2Id);
    expect(ptr2.latestHistoricalStatusOrNull).toBe("INTERNAL_APPROVED");
    expect(ptr2.pointerVersion).toBe(3);

    const outbox2 = must(harness.outboxEvents[1]);
    expect(outbox2.eventType).toBe("PUBLICATION_SNAPSHOT_SUPERSEDED_AND_APPROVED_V1");
    expect(outbox2.publicationSnapshotIds).toEqual([snap1Id, snap2Id]);
    expect(outbox2.transitionIds).toHaveLength(2);

    // --- 3. HideInternalPublication (clears approvedSnapshotIdOrNull, preserves latestHistorical) ---
    const hideRes = await pubService.executeCommand(approver.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "HideInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "hide-2",
      publicationSnapshotId: snap2Id,
      reasonCode: "EDITORIAL_HIDE",
      expectedPointerVersion: ptr2.pointerVersion,
      expectedLatestTransitionId: must(ptr2.latestTransitionIdOrNull),
    });
    expect(hideRes.kind).toBe("ACCEPTED");

    const ptr3 = must(harness.pointers.get("res_1"));
    expect(ptr3.approvedSnapshotIdOrNull).toBeNull();
    expect(ptr3.latestHistoricalSnapshotIdOrNull).toBe(snap2Id);
    expect(ptr3.latestHistoricalStatusOrNull).toBe("INTERNAL_HIDDEN");
    expect(ptr3.pointerVersion).toBe(4);
    expect(harness.outboxEvents[2]?.eventType).toBe("PUBLICATION_SNAPSHOT_HIDDEN_V1");

    // Re-hiding an already hidden snapshot returns PUBLICATION_NOT_CURRENT.
    const hideAgain = await pubService.executeCommand(approver.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "HideInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "hide-2-again",
      publicationSnapshotId: snap2Id,
      reasonCode: "EDITORIAL_HIDE",
      expectedPointerVersion: ptr3.pointerVersion,
      expectedLatestTransitionId: must(ptr3.latestTransitionIdOrNull),
    });
    expect(hideAgain.kind).toBe("REJECTED");
    if (hideAgain.kind === "REJECTED") {
      expect(hideAgain.code).toBe("PUBLICATION_NOT_CURRENT");
    }

    // --- 4. CORRECTS_HIDDEN (does NOT mutate terminal INTERNAL_HIDDEN S2) ---
    const { closure: c3 } = buildValidM05Closure({
      regenerationToken: "r3",
      resourceVersionIdentityId: "rvi_3",
      sourceSnapshotId: "snap_3",
    });
    const { reviewId: rev3, reviewState: rs3 } = await openDecideAndEvaluateReview({
      harness,
      editorialService,
      closure: c3,
      deciderActor: editor.actorContext,
      expectedResourceGuardVersionOrNull: must(harness.resourceGuards.get("res_1")).guardVersion,
    });
    const approve3 = await pubService.executeCommand(approver.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "ApproveInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "approve-3",
      reviewId: rev3,
      expectedReviewVersion: rs3.review.recordVersion,
      expectedDecisionSetVersion: rs3.review.decisionSetVersion,
      expectedBlockerSetVersion: rs3.review.blockerSetVersion,
      expectedOverrideSetVersion: rs3.overrideSetVersion,
      expectedPointerVersion: ptr3.pointerVersion,
      delegationIdOrNull: null,
    });
    expect(approve3.kind).toBe("ACCEPTED");
    if (approve3.kind !== "ACCEPTED") throw new Error("unexpected");
    const snap3Id = must(approve3.createdRecordIdOrNull);
    const snap3 = must(harness.snapshots.get(snap3Id));
    expect(snap3.replacementKind).toBe("CORRECTS_HIDDEN");
    expect(snap3.predecessorPublicationSnapshotIdOrNull).toBe(snap2Id);
    // S2 transitions remain strictly [INTERNAL_APPROVED, INTERNAL_HIDDEN] (terminal never mutated!).
    expect(harness.transitionsBySnapshot.get(snap2Id)?.map((t) => t.toStatus)).toEqual([
      "INTERNAL_APPROVED",
      "INTERNAL_HIDDEN",
    ]);
    // Outbox includes both snapshot IDs [S2, S3] and ONLY the new approval transition (§9.4).
    const outbox4 = must(harness.outboxEvents[3]);
    expect(outbox4.eventType).toBe("PUBLICATION_SNAPSHOT_APPROVED_V1");
    expect(outbox4.publicationSnapshotIds).toEqual([snap2Id, snap3Id]);
    expect(outbox4.transitionIds).toHaveLength(1);

    // --- 5. RevokeInternalPublication ---
    const ptr4 = must(harness.pointers.get("res_1"));
    const revokeRes = await pubService.executeCommand(approver.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "RevokeInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "revoke-3",
      publicationSnapshotId: snap3Id,
      reasonCode: "SAFETY_REVOKED",
      expectedPointerVersion: ptr4.pointerVersion,
      expectedLatestTransitionId: must(ptr4.latestTransitionIdOrNull),
    });
    expect(revokeRes.kind).toBe("ACCEPTED");
    const ptr5 = must(harness.pointers.get("res_1"));
    expect(ptr5.approvedSnapshotIdOrNull).toBeNull();
    expect(ptr5.latestHistoricalSnapshotIdOrNull).toBe(snap3Id);
    expect(ptr5.latestHistoricalStatusOrNull).toBe("REVOKED");
    expect(ptr5.pointerVersion).toBe(6);
    expect(harness.outboxEvents[4]?.eventType).toBe("PUBLICATION_SNAPSHOT_REVOKED_V1");

    // --- 6. CORRECTS_REVOKED (does NOT mutate terminal REVOKED S3) ---
    const { closure: c4 } = buildValidM05Closure({
      regenerationToken: "r4",
      resourceVersionIdentityId: "rvi_4",
      sourceSnapshotId: "snap_4",
    });
    const { reviewId: rev4, reviewState: rs4 } = await openDecideAndEvaluateReview({
      harness,
      editorialService,
      closure: c4,
      deciderActor: editor.actorContext,
      expectedResourceGuardVersionOrNull: must(harness.resourceGuards.get("res_1")).guardVersion,
    });
    const approve4 = await pubService.executeCommand(approver.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "ApproveInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "approve-4",
      reviewId: rev4,
      expectedReviewVersion: rs4.review.recordVersion,
      expectedDecisionSetVersion: rs4.review.decisionSetVersion,
      expectedBlockerSetVersion: rs4.review.blockerSetVersion,
      expectedOverrideSetVersion: rs4.overrideSetVersion,
      expectedPointerVersion: ptr5.pointerVersion,
      delegationIdOrNull: null,
    });
    expect(approve4.kind).toBe("ACCEPTED");
    if (approve4.kind !== "ACCEPTED") throw new Error("unexpected");
    const snap4Id = must(approve4.createdRecordIdOrNull);
    const snap4 = must(harness.snapshots.get(snap4Id));
    expect(snap4.replacementKind).toBe("CORRECTS_REVOKED");
    expect(snap4.predecessorPublicationSnapshotIdOrNull).toBe(snap3Id);
    expect(harness.transitionsBySnapshot.get(snap3Id)?.map((t) => t.toStatus)).toEqual([
      "INTERNAL_APPROVED",
      "REVOKED",
    ]);

    // Verify complete hash-chained RESOURCE audit trail integrity!
    const resourceAuditChain = await harness.auditStore.readChain("RESOURCE", "res_1");
    const resourceHead = must(await harness.auditStore.readHead(null, "RESOURCE", "res_1"));
    const auditVerification = verifyAuditChainV1(
      "RESOURCE",
      "res_1",
      resourceHead,
      resourceAuditChain,
    );
    expect(auditVerification.valid).toBe(true);
    const eventTypes = resourceAuditChain.map((e) => e.eventType);
    expect(eventTypes).toContain("PUBLICATION_APPROVED");
    expect(eventTypes).toContain("PUBLICATION_SUPERSEDED");
    expect(eventTypes).toContain("PUBLICATION_HIDDEN");
    expect(eventTypes).toContain("PUBLICATION_REVOKED");
  }, 30_000);
});

// ============================================================================
// 3. SoD, MFA, Delegation Consumption, Blocker/Reconciliation Rollback,
//    Serialization Retries, OCC, Idempotency & Forged Fields
// ============================================================================

describe("M06PublicationServiceV1 security, delegation, rollback, retries, and idempotency", () => {
  it("enforces two-person SoD (rejecting decider or override actor) and MFA freshness (<=15m)", async () => {
    const harness = new TransactionalInMemoryHarness();
    const editor = await harness.seedPrincipal({
      principalId: `pri_${hex32("1")}`,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });
    const adminOverrider = await harness.seedPrincipal({
      principalId: `pri_${hex32("2")}`,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
    });
    const staleMfaAdmin = await harness.seedPrincipal({
      principalId: `pri_${hex32("3")}`,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
      mfa: true,
      mfaVerifiedAt: T0,
    });
    const noMfaAdmin = await harness.seedPrincipal({
      principalId: `pri_${hex32("4")}`,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
      mfa: false,
    });

    const editorialService = harness.createEditorialService();
    const pubService = harness.createPublicationService();
    const { closure } = buildValidM05Closure();
    const { reviewId, reviewState } = await openDecideAndEvaluateReview({
      harness,
      editorialService,
      closure,
      deciderActor: editor.actorContext,
      overrideActor: adminOverrider.actorContext,
      requestClarificationOnCategories: true,
      overrideSoftBlockers: true,
    });

    const baseApproveCmd = {
      schemaVersion: "M06_COMMAND_V1" as const,
      commandKind: "ApproveInternalPublication" as const,
      reviewId,
      expectedReviewVersion: reviewState.review.recordVersion,
      expectedDecisionSetVersion: reviewState.review.decisionSetVersion,
      expectedBlockerSetVersion: reviewState.review.blockerSetVersion,
      expectedOverrideSetVersion: reviewState.overrideSetVersion,
      expectedPointerVersion: 1,
      delegationIdOrNull: null,
    };

    // Decider (editor) cannot self-approve -> SEPARATION_OF_DUTIES_REQUIRED.
    const selfDeciderRes = await pubService.executeCommand(editor.actorContext, {
      ...baseApproveCmd,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "sod-decider",
    });
    expect(selfDeciderRes).toMatchObject({
      kind: "REJECTED",
      code: "SEPARATION_OF_DUTIES_REQUIRED",
    });

    // Override actor cannot approve -> SEPARATION_OF_DUTIES_REQUIRED.
    const selfOverrideRes = await pubService.executeCommand(adminOverrider.actorContext, {
      ...baseApproveCmd,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "sod-overrider",
    });
    expect(selfOverrideRes).toMatchObject({
      kind: "REJECTED",
      code: "SEPARATION_OF_DUTIES_REQUIRED",
    });

    // Missing MFA -> MFA_ASSURANCE_REQUIRED.
    const noMfaRes = await pubService.executeCommand(noMfaAdmin.actorContext, {
      ...baseApproveCmd,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "no-mfa",
    });
    expect(noMfaRes).toMatchObject({ kind: "REJECTED", code: "MFA_ASSURANCE_REQUIRED" });

    // Stale MFA (>15 minutes old) -> MFA_ASSURANCE_REQUIRED.
    harness.dbNowIso = T_STALE_MFA;
    const staleMfaRes = await pubService.executeCommand(staleMfaAdmin.actorContext, {
      ...baseApproveCmd,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "stale-mfa",
    });
    expect(staleMfaRes).toMatchObject({ kind: "REJECTED", code: "MFA_ASSURANCE_REQUIRED" });
    expect(harness.snapshots.size).toBe(0);
  }, 30_000);

  it("enforces conditional TECHNICAL_APPROVAL_DELEGATION, consumes it atomically, writes PRINCIPAL+RESOURCE audit, and handles replay vs reuse", async () => {
    const harness = new TransactionalInMemoryHarness();
    const editor = await harness.seedPrincipal({
      principalId: `pri_${hex32("1")}`,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });
    const globalAdmin = await harness.seedPrincipal({
      principalId: `pri_${hex32("2")}`,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
    });
    const techReviewer = await harness.seedPrincipal({
      principalId: `pri_${hex32("3")}`,
      role: "TECHNICAL_REVIEWER",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });

    const editorialService = harness.createEditorialService();
    const pubService = harness.createPublicationService();
    const { closure } = buildValidM05Closure();
    const { reviewId, reviewState } = await openDecideAndEvaluateReview({
      harness,
      editorialService,
      closure,
      deciderActor: editor.actorContext,
      overrideActor: globalAdmin.actorContext,
      requestClarificationOnCategories: true,
      overrideSoftBlockers: true,
    });

    const approvePayload = {
      schemaVersion: "M06_COMMAND_V1" as const,
      commandKind: "ApproveInternalPublication" as const,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "tech-approve-1",
      reviewId,
      expectedReviewVersion: reviewState.review.recordVersion,
      expectedDecisionSetVersion: reviewState.review.decisionSetVersion,
      expectedBlockerSetVersion: reviewState.review.blockerSetVersion,
      expectedOverrideSetVersion: reviewState.overrideSetVersion,
      expectedPointerVersion: 1,
      delegationIdOrNull: null as string | null,
    };

    // Without delegation -> DELEGATION_REQUIRED.
    const noDelRes = await pubService.executeCommand(techReviewer.actorContext, approvePayload);
    expect(noDelRes).toMatchObject({ kind: "REJECTED", code: "DELEGATION_REQUIRED" });

    // Seed valid one-use TECHNICAL_APPROVAL_DELEGATION from a different global ADMIN.
    const delegation = harness.seedDelegation({
      targetPrincipalId: techReviewer.principal.principalId,
      grantedByPrincipalId: globalAdmin.principal.principalId,
      delegationKind: "TECHNICAL_APPROVAL_DELEGATION",
      resourceIdentityId: "res_1",
      reviewId,
      blockerCodeOrNull: null,
    });

    const delegatedCmd = {
      ...approvePayload,
      requestId: generateOpaqueId("req_"),
      delegationIdOrNull: delegation.delegationId,
    };

    const approved = await pubService.executeCommand(techReviewer.actorContext, delegatedCmd);
    expect(approved.kind).toBe("ACCEPTED");
    if (approved.kind !== "ACCEPTED") throw new Error("unexpected");
    expect(approved.replayed).toBe(false);
    expect(approved.versions.authSetVersionOrNull).toBe(2);

    // Verify delegation consumed atomically and PRINCIPAL + RESOURCE audit chains valid.
    expect(
      harness.authTransitions.some(
        (t) =>
          t.targetKind === "DELEGATION" &&
          t.targetId === delegation.delegationId &&
          t.transitionKind === "CONSUMED" &&
          t.relatedSnapshotIdOrNull === approved.createdRecordIdOrNull,
      ),
    ).toBe(true);

    const principalChain = await harness.auditStore.readChain(
      "PRINCIPAL",
      techReviewer.principal.principalId,
    );
    expect(principalChain.some((e) => e.eventType === "DELEGATION_CONSUMED")).toBe(true);
    const principalHead = must(
      await harness.auditStore.readHead(null, "PRINCIPAL", techReviewer.principal.principalId),
    );
    const principalVerify = verifyAuditChainV1(
      "PRINCIPAL",
      techReviewer.principal.principalId,
      principalHead,
      principalChain,
    );
    expect(principalVerify.valid).toBe(true);

    // Exact 5-tuple idempotency replay of the committed command succeeds with replayed: true!
    const replayed = await pubService.executeCommand(techReviewer.actorContext, delegatedCmd);
    expect(replayed.kind).toBe("ACCEPTED");
    if (replayed.kind === "ACCEPTED") {
      expect(replayed.replayed).toBe(true);
      expect(replayed.createdRecordIdOrNull).toBe(approved.createdRecordIdOrNull);
    }

    // Reusing the SAME idempotency key with DIFFERENT command bytes -> IDEMPOTENCY_KEY_REUSED!
    const reusedKey = await pubService.executeCommand(techReviewer.actorContext, {
      ...delegatedCmd,
      requestId: generateOpaqueId("req_"),
    });
    expect(reusedKey).toMatchObject({ kind: "CONFLICT", code: "IDEMPOTENCY_KEY_REUSED" });

    // Attempting a NEW command with the already-consumed delegation fails -> DELEGATION_REQUIRED!
    const newCmdWithConsumedDel = await pubService.executeCommand(techReviewer.actorContext, {
      ...delegatedCmd,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "tech-approve-brand-new-key",
    });
    expect(newCmdWithConsumedDel).toMatchObject({ kind: "REJECTED", code: "DELEGATION_REQUIRED" });
  }, 30_000);

  it("rolls back completely on identity reconciliation failure, newly emerged blockers, audit failure, and reuses captured approvedAt across serialization retries", async () => {
    const harness = new TransactionalInMemoryHarness();
    const editor = await harness.seedPrincipal({
      principalId: `pri_${hex32("1")}`,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });
    const approver = await harness.seedPrincipal({
      principalId: `pri_${hex32("2")}`,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
    });
    const editorialService = harness.createEditorialService();
    const pubService = harness.createPublicationService();
    const { closure, evidenceByKey } = buildValidM05Closure();
    const { reviewId, reviewState } = await openDecideAndEvaluateReview({
      harness,
      editorialService,
      closure,
      deciderActor: editor.actorContext,
    });

    const makeApproveCmd = (key: string) => ({
      schemaVersion: "M06_COMMAND_V1" as const,
      commandKind: "ApproveInternalPublication" as const,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: key,
      reviewId,
      expectedReviewVersion: reviewState.review.recordVersion,
      expectedDecisionSetVersion: reviewState.review.decisionSetVersion,
      expectedBlockerSetVersion: reviewState.review.blockerSetVersion,
      expectedOverrideSetVersion: reviewState.overrideSetVersion,
      expectedPointerVersion: 1,
      delegationIdOrNull: null,
    });

    // 1. Stale M02 identity reconciliation -> IDENTITY_RECONCILIATION_FAILED & full rollback.
    harness.identityReconciliationResult = {
      kind: "BLOCKED",
      blockerCodes: ["IDENTITY_VERSION_STALE"],
    };
    const staleIdRes = await pubService.executeCommand(
      approver.actorContext,
      makeApproveCmd("fail-id"),
    );
    expect(staleIdRes).toMatchObject({
      kind: "REJECTED",
      code: "IDENTITY_RECONCILIATION_FAILED",
      blockerCodes: ["IDENTITY_VERSION_STALE"],
    });
    expect(harness.snapshots.size).toBe(0);
    expect(harness.outboxEvents).toHaveLength(0);
    expect(harness.pointers.get("res_1")?.pointerVersion).toBe(1);

    // Restore reconciliation.
    harness.identityReconciliationResult = {
      kind: "RECONCILED",
      predecessorEpoch: 1,
      verifiedResourceIdentityVersion: "1",
      verifiedResourceVersionIdentityVersion: "1",
    };

    // 2. Material evidence bytes become unavailable -> BLOCKERS_OPEN (SOURCE_BYTES_UNAVAILABLE) & rollback.
    harness.evidenceAvailabilityResult = {
      unavailableEvidenceItemIds: [must(evidenceByKey.installation).id],
      unavailableDocumentIds: [],
    };
    const missingBytesRes = await pubService.executeCommand(
      approver.actorContext,
      makeApproveCmd("fail-bytes"),
    );
    expect(missingBytesRes).toMatchObject({
      kind: "REJECTED",
      code: "BLOCKERS_OPEN",
      blockerCodes: ["SOURCE_BYTES_UNAVAILABLE"],
    });
    expect(harness.snapshots.size).toBe(0);
    harness.evidenceAvailabilityResult = {
      unavailableEvidenceItemIds: [],
      unavailableDocumentIds: [],
    };

    // 3. Audit append failure -> AUDIT_UNAVAILABLE & full rollback!
    harness.failAuditOnNextAppend = true;
    const auditFailRes = await pubService.executeCommand(
      approver.actorContext,
      makeApproveCmd("fail-audit"),
    );
    expect(auditFailRes).toMatchObject({ kind: "FAILED", code: "AUDIT_UNAVAILABLE" });
    expect(harness.snapshots.size).toBe(0);
    expect(harness.outboxEvents).toHaveLength(0);
    expect(harness.reviews.get(reviewId)?.review.state).toBe("READY_FOR_APPROVAL");

    // 4. Forged extra field rejected as MALFORMED SCHEMA_INVALID.
    const forgedRes = await pubService.executeCommand(approver.actorContext, {
      ...makeApproveCmd("forged"),
      actorPrincipalId: approver.principal.principalId,
    });
    expect(forgedRes).toMatchObject({ kind: "MALFORMED", code: "SCHEMA_INVALID" });

    // 5. Serialization retries (2 failures, succeeds on attempt 3) reuse attempt 1's captured approvedAt!
    harness.failSerializationCount = 2;
    harness.dbNowPerAttempt = [
      "2026-11-10T10:05:01.000Z",
      "2026-11-10T10:05:02.000Z",
      "2026-11-10T10:05:03.000Z",
    ];
    const retriedRes = await pubService.executeCommand(
      approver.actorContext,
      makeApproveCmd("retry-approve"),
    );
    expect(retriedRes.kind).toBe("ACCEPTED");
    expect(harness.txAttemptsObserved).toBe(3);
    if (retriedRes.kind === "ACCEPTED") {
      const snap = must(harness.snapshots.get(must(retriedRes.createdRecordIdOrNull)));
      // Captured ONCE from attempt 1 and reused across retries!
      expect(snap.approvedAt).toBe("2026-11-10T10:05:01.000Z");
    }
  }, 30_000);
});

// ============================================================================
// 4. Authorized Snapshot Query & M06-AC-13 Approved-Only Isolation
// ============================================================================

describe("M06PublicationServiceV1.queryInternalPublicationSnapshot (M06-AC-13)", () => {
  it("enforces role/scope authz, VIEWER provenance exclusion, and hides unapproved/superseded/hidden/revoked snapshots behind NOT_FOUND", async () => {
    const harness = new TransactionalInMemoryHarness();
    const editor = await harness.seedPrincipal({
      principalId: `pri_${hex32("1")}`,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });
    const admin = await harness.seedPrincipal({
      principalId: `pri_${hex32("2")}`,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
    });
    const viewer = await harness.seedPrincipal({
      principalId: `pri_${hex32("3")}`,
      role: "VIEWER",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });
    const researcher = await harness.seedPrincipal({
      principalId: `pri_${hex32("4")}`,
      role: "VALIDATION_RESEARCHER",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });
    const otherResourceEditor = await harness.seedPrincipal({
      principalId: `pri_${hex32("5")}`,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_OTHER",
    });

    const editorialService = harness.createEditorialService();
    const pubService = harness.createPublicationService();

    // Approve S1, then supersede with S2, then hide S2.
    const { closure: c1 } = buildValidM05Closure({ regenerationToken: "q1" });
    const { reviewId: rev1, reviewState: rs1 } = await openDecideAndEvaluateReview({
      harness,
      editorialService,
      closure: c1,
      deciderActor: editor.actorContext,
    });
    const app1 = await pubService.executeCommand(admin.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "ApproveInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "q-app-1",
      reviewId: rev1,
      expectedReviewVersion: rs1.review.recordVersion,
      expectedDecisionSetVersion: rs1.review.decisionSetVersion,
      expectedBlockerSetVersion: rs1.review.blockerSetVersion,
      expectedOverrideSetVersion: rs1.overrideSetVersion,
      expectedPointerVersion: 1,
      delegationIdOrNull: null,
    });
    if (app1.kind !== "ACCEPTED") throw new Error("unexpected");
    const snap1Id = must(app1.createdRecordIdOrNull);

    // Currently INTERNAL_APPROVED:
    // - VALIDATION_RESEARCHER receives approvedContent AND publicProvenanceSummary.
    const researcherQuery = await pubService.queryInternalPublicationSnapshot(
      researcher.actorContext,
      snap1Id,
      { now: new Date(T1) },
    );
    expect(researcherQuery.kind).toBe("FOUND");
    if (researcherQuery.kind === "FOUND") {
      expect(researcherQuery.publicProvenanceSummaryOrNull).not.toBeNull();
      expect(researcherQuery.snapshotOrNull?.publicationSnapshotId).toBe(snap1Id);
    }

    // - VIEWER receives approvedContent ONLY (no EVIDENCE_SUMMARY_READ -> null provenance!).
    const viewerQuery = await pubService.queryInternalPublicationSnapshot(
      viewer.actorContext,
      snap1Id,
      { now: new Date(T1) },
    );
    expect(viewerQuery.kind).toBe("FOUND");
    if (viewerQuery.kind === "FOUND") {
      expect(viewerQuery.approvedContent.sections).toHaveLength(14);
      expect(viewerQuery.publicProvenanceSummaryOrNull).toBeNull();
      expect(viewerQuery.snapshotOrNull).toBeNull();
    }

    // - Editor assigned to DIFFERENT resource receives NOT_FOUND (no existence oracle).
    const otherQuery = await pubService.queryInternalPublicationSnapshot(
      otherResourceEditor.actorContext,
      snap1Id,
      { now: new Date(T1) },
    );
    expect(otherQuery).toEqual({ kind: "NOT_FOUND" });

    // Supersede S1 with S2.
    const { closure: c2 } = buildValidM05Closure({
      regenerationToken: "q2",
      resourceVersionIdentityId: "rvi_2",
      sourceSnapshotId: "snap_2",
    });
    const { reviewId: rev2, reviewState: rs2 } = await openDecideAndEvaluateReview({
      harness,
      editorialService,
      closure: c2,
      deciderActor: editor.actorContext,
      expectedResourceGuardVersionOrNull: must(harness.resourceGuards.get("res_1")).guardVersion,
    });
    const app2 = await pubService.executeCommand(admin.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "ApproveInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "q-app-2",
      reviewId: rev2,
      expectedReviewVersion: rs2.review.recordVersion,
      expectedDecisionSetVersion: rs2.review.decisionSetVersion,
      expectedBlockerSetVersion: rs2.review.blockerSetVersion,
      expectedOverrideSetVersion: rs2.overrideSetVersion,
      expectedPointerVersion: 2,
      delegationIdOrNull: null,
    });
    if (app2.kind !== "ACCEPTED") throw new Error("unexpected");
    const snap2Id = must(app2.createdRecordIdOrNull);

    // M06-AC-13: Superseded S1 NEVER returned from approved query (returns NOT_FOUND).
    expect(
      await pubService.queryInternalPublicationSnapshot(admin.actorContext, snap1Id, {
        now: new Date(T1),
      }),
    ).toEqual({ kind: "NOT_FOUND" });
    expect(
      await pubService.queryInternalPublicationSnapshot(viewer.actorContext, snap1Id, {
        now: new Date(T1),
        approvedOnly: false,
      }),
    ).toEqual({ kind: "NOT_FOUND" });
    expect(
      await pubService.queryInternalPublicationSnapshot(researcher.actorContext, snap1Id, {
        now: new Date(T1),
        approvedOnly: false,
      }),
    ).toEqual({ kind: "NOT_FOUND" });

    // Hide S2 -> hidden S2 NEVER returned from approved query (returns NOT_FOUND).
    const ptr = must(harness.pointers.get("res_1"));
    await pubService.executeCommand(admin.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "HideInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "q-hide-2",
      publicationSnapshotId: snap2Id,
      reasonCode: "EDITORIAL_HIDE",
      expectedPointerVersion: ptr.pointerVersion,
      expectedLatestTransitionId: must(ptr.latestTransitionIdOrNull),
    });
    expect(
      await pubService.queryInternalPublicationSnapshot(admin.actorContext, snap2Id, {
        now: new Date(T1),
      }),
    ).toEqual({ kind: "NOT_FOUND" });
    expect(
      await pubService.queryInternalPublicationSnapshot(viewer.actorContext, snap2Id, {
        now: new Date(T1),
      }),
    ).toEqual({ kind: "NOT_FOUND" });
  }, 30_000);
});

// ============================================================================
// 5. Idempotent Outbox Projection Consumer & Dead-Letter Handling (§9.4, §10)
// ============================================================================

describe("M06OutboxProjectionConsumerV1 idempotency and dead-letter bounds", () => {
  it("deduplicates at-least-once delivery by eventId, dead-letters at max 128 attempts, and never mutates canonical publication or audit", async () => {
    const harness = new TransactionalInMemoryHarness();
    const editor = await harness.seedPrincipal({
      principalId: `pri_${hex32("1")}`,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });
    const admin = await harness.seedPrincipal({
      principalId: `pri_${hex32("2")}`,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
    });
    const editorialService = harness.createEditorialService();
    const pubService = harness.createPublicationService();

    const { closure } = buildValidM05Closure({ regenerationToken: "outbox-1" });
    const { reviewId, reviewState } = await openDecideAndEvaluateReview({
      harness,
      editorialService,
      closure,
      deciderActor: editor.actorContext,
    });
    const approved = await pubService.executeCommand(admin.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "ApproveInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "outbox-app-1",
      reviewId,
      expectedReviewVersion: reviewState.review.recordVersion,
      expectedDecisionSetVersion: reviewState.review.decisionSetVersion,
      expectedBlockerSetVersion: reviewState.review.blockerSetVersion,
      expectedOverrideSetVersion: reviewState.overrideSetVersion,
      expectedPointerVersion: 1,
      delegationIdOrNull: null,
    });
    expect(approved.kind).toBe("ACCEPTED");
    const event1 = must(harness.outboxEvents[0]);

    // 1. Happy delivery + duplicate replay deduplication.
    const sink = new IdempotentOutboxProjectionSinkV1();
    const consumer = new M06OutboxProjectionConsumerV1({
      projectionStore: harness.outboxProjectionStore,
      handler: sink,
      leaseOwner: "projection-worker-1",
      nowProvider: () => new Date(T2),
    });

    const batch1 = await consumer.pollAndProcessBatch();
    expect(batch1.deliveredCount).toBe(1);
    expect(sink.getAppliedEvents()).toHaveLength(1);
    expect(sink.getProjectedPointer("res_1")?.approvedSnapshotIdOrNull).toBe(
      event1.payload.approvedSnapshotIdOrNull,
    );

    // Re-processing the same eventId deduplicates cleanly without re-applying.
    const duplicateRes = await consumer.processEventById(event1.eventId);
    expect(duplicateRes.outcome).toBe("DEDUPLICATED");
    expect(sink.getAppliedEvents()).toHaveLength(1);

    // 2. Failing delivery reaches DEAD_LETTERED at exactly attempt 128 without touching canonical truth or audit!
    const ptrBefore = structuredClone(harness.pointers.get("res_1"));
    const auditBefore = await harness.auditStore.readChain("RESOURCE", "res_1");
    const snapshotsBefore = structuredClone(harness.snapshots);

    const hideRes = await pubService.executeCommand(admin.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "HideInternalPublication",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "outbox-hide-1",
      publicationSnapshotId: must(ptrBefore?.approvedSnapshotIdOrNull),
      reasonCode: "EDITORIAL_HIDE",
      expectedPointerVersion: must(ptrBefore?.pointerVersion),
      expectedLatestTransitionId: must(ptrBefore?.latestTransitionIdOrNull),
    });
    expect(hideRes.kind).toBe("ACCEPTED");
    const event2 = must(harness.outboxEvents[1]);

    const pointerAfterHide = structuredClone(harness.pointers.get("res_1"));
    const auditAfterHide = await harness.auditStore.readChain("RESOURCE", "res_1");
    expect(auditAfterHide.length).toBe(auditBefore.length + 1);

    const failingConsumer = new M06OutboxProjectionConsumerV1({
      projectionStore: harness.outboxProjectionStore,
      handler: {
        applyOutboxEvent: async () => {
          await Promise.resolve();
          throw Object.assign(new Error("downstream index unreachable"), {
            code: "PROJECTION_DOWNSTREAM_DOWN",
          });
        },
      },
      leaseOwner: "projection-worker-fail",
      nowProvider: () => new Date(T2),
    });

    for (let attempt = 1; attempt < M06_LIMITS.maxOutboxAttempts; attempt += 1) {
      const res = await failingConsumer.processEventById(event2.eventId);
      expect(res.outcome).toBe("RETRY_SCHEDULED");
      expect(res.deliveryStateOrNull?.attemptCount).toBe(attempt);
      expect(res.deliveryStateOrNull?.status).toBe("PENDING");
    }

    const finalAttempt = await failingConsumer.processEventById(event2.eventId);
    expect(finalAttempt.outcome).toBe("DEAD_LETTERED");
    expect(finalAttempt.deliveryStateOrNull?.attemptCount).toBe(M06_LIMITS.maxOutboxAttempts);
    expect(finalAttempt.deliveryStateOrNull?.status).toBe("DEAD_LETTERED");
    expect(finalAttempt.errorCodeOrNull).toBe("PROJECTION_DOWNSTREAM_DOWN");

    // Canonical publication truth and canonical audit are 100% untouched by projection failures!
    expect(harness.pointers.get("res_1")).toEqual(pointerAfterHide);
    expect(harness.snapshots).toEqual(snapshotsBefore);
    expect(await harness.auditStore.readChain("RESOURCE", "res_1")).toEqual(auditAfterHide);
  }, 30_000);
});
