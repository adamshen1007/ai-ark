import { createHash } from "node:crypto";

import { InMemoryM06AuditStoreV1, verifyAuditChainV1 } from "@ai-ark/audit";
import {
  canonicalJsonM03,
  computeDelegationGrantFingerprint,
  computeM05HistoricalDraftClosureRecordFingerprint,
  computeReviewBlockerFingerprint,
  computeRoleAssignmentFingerprint,
  deriveM03ExtractionIdV2,
  fingerprintM05,
  fingerprintM03M02InputProjectionV1,
  M03_FIELD_KEYS,
  M03_POLICY_VERSIONS,
  M04_MATERIAL_REQUIREMENTS_V1,
  M05_SECTION_KEYS,
  M05HistoricalDraftClosureV1Schema,
  M06_BLOCKER_POLICY_VERSION,
  M06_EDIT_JOIN_LITERALS,
  M06_HARD_BLOCKER_CODES,
  M06_LIMITS,
  M06_SOFT_BLOCKER_CODES,
  M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
  PrincipalRecordV1Schema,
  textKey,
  type AuthTransitionV1,
  type BlockerOverrideV1,
  type ClaimEvidenceLinkV1,
  type ClaimV1,
  type CurrentPublicationPointerV1,
  type DelegationGrantV1,
  type DraftFieldV1,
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
  type M06AuditStorePortV1,
  type M06AuthStorePortV1,
  type M06AuthTransitionTargetKind,
  type M06EditorialStorePortV1,
  type M06EvidenceAvailabilityResultV1,
  type M06IdempotencyRecordV1,
  type M06IdempotencyTupleV1,
  type M06MaterialFieldKey,
  type M06ResourceCommandGuardV1,
  type M06SerializableTxContextV1,
  type M06SessionRevokeReason,
  type M06SoftBlockerCode,
  type M06TransactionPortV1,
  type PreAuthTransactionV1,
  type PrincipalRecordV1,
  type ReviewBlockerV1,
  type ReviewerNoteV1,
  type RoleAssignmentV1,
  type SessionRecordV1,
  type SourceEvidenceReadPortV1,
} from "@ai-ark/contracts";
import { createSessionRecord, generateOpaqueId } from "@ai-ark/security";
import { describe, expect, it } from "vitest";

import {
  areNontechnicalFieldsComplete,
  buildEditProgramV1,
  buildNextFieldDecision,
  classifyAtomHidePolicy,
  computeRenderedFieldAtoms,
  DEFAULT_ACCEPT_JOIN_LITERAL,
  deriveDraftFieldsFromClosure,
  evaluateEditorialBlockers,
  hasPriorMaterialDecisionOrOverride,
  isFreeTextEditAttempt,
  M06EditorialServiceV1,
  reconcileBlockerTransitions,
  resolveActiveBlockerState,
  resolveEffectiveDecisionsByField,
  validateAndBuildBlockerOverride,
  validateEditProgramForField,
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
const T8H = "2026-11-10T18:00:00.000Z";

const TAX_VERSION = M03_POLICY_VERSIONS.taxonomyRegistryVersion;
const TAX_FP = M03_POLICY_VERSIONS.taxonomyRegistryFingerprint;
const SOURCE_REV = hex40("a");

interface ClosureFixtureOptions {
  readonly resourceIdentityId?: string;
  readonly resourceVersionIdentityId?: string;
  readonly sourceSnapshotId?: string;
  readonly regenerationToken?: string;
  readonly licenseConflicting?: boolean;
  readonly candidateOutcome?: "NEW_RESOURCE" | "AMBIGUOUS_IDENTITY" | "POSSIBLE_DUPLICATE";
  readonly m02HandoffState?: "ACTIVE" | "SUPERSEDED";
  readonly resourceStatus?: "ACTIVE" | "AMBIGUOUS" | "REJECTED";
  readonly includeCapabilityWarning?: "INSTALL_COMMAND_UNSAFE" | "SOURCE_DISPOSITION_EXCLUDED";
  readonly includeOptionalExtraAtoms?: boolean;
  readonly omitInstallationEvidence?: boolean;
}

/**
 * Builds a genuine, fully schema-valid `M05HistoricalDraftClosureV1` covering all 11 M04
 * material requirements plus optional fields (`categories`, `tasks`, `use_cases`, `configuration`,
 * `external_services`, `maintenance_signals`, second capability atom) with exact M05 atoms
 * and all 9 M05 fingerprints verified.
 */
function buildRichValidM05Closure(options: ClosureFixtureOptions = {}): {
  readonly closure: M05HistoricalDraftClosureV1;
  readonly evidenceByKey: Readonly<Record<string, EvidenceItemV1>>;
} {
  const resourceIdentityId = options.resourceIdentityId ?? "res_1";
  const resourceVersionIdentityId = options.resourceVersionIdentityId ?? "rvi_1";
  const sourceSnapshotId = options.sourceSnapshotId ?? "snap_1";
  const regenerationToken = options.regenerationToken ?? "regen-1";
  const includeOptionalExtra = options.includeOptionalExtraAtoms ?? true;

  const xtrId = `xtr_${hex64("1")}`;

  // Distinct source references so we can map individual EvidenceItems per field!
  const makeDocRef = (tag: string, lineStart: number) => {
    const id = `src_${sha256Hex(`ref:${tag}`)}`;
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
    const id = `src_${sha256Hex(`ref:${tag}`)}`;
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

  const makeEvidenceItem = (ref: (typeof allSourceRefs)[number]): EvidenceItemV1 => {
    const isSnap = ref.kind === "SNAPSHOT_METADATA";
    const base = {
      schemaVersion: "M04_EVIDENCE_ITEM_V1" as const,
      extractionId: "",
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
    return base as unknown as EvidenceItemV1;
  };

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

  const candidateOutcome = options.candidateOutcome ?? "NEW_RESOURCE";
  const m02HandoffState = options.m02HandoffState ?? "ACTIVE";
  const resourceStatus = options.resourceStatus ?? "ACTIVE";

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
      state: m02HandoffState,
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
      identityOutcome: candidateOutcome,
      status: "IDENTITY_RESOLVED" as const,
      resourceIdentityId,
      resourceVersionIdentityId,
      recordVersion: "1",
    },
    resourceIdentity: {
      id: resourceIdentityId,
      resourceType: "SKILL" as const,
      status: resourceStatus,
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
      outcome: candidateOutcome,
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

  // Field values for all 20 M03 fields (11 material requirements + optional extras).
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
    license: options.licenseConflicting
      ? {
          state: "MISSING",
          selectedOrNull: null,
          preferredCandidateIdOrNull: null,
        }
      : {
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

  // Build valid deterministic candidates & M03 fields.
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
  if (!options.licenseConflicting) {
    addCandidate(
      "license",
      (fieldValues.license as { selectedOrNull: unknown }).selectedOrNull,
      "license:MIT",
      [refLicense.id],
    );
  }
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
    ...(options.licenseConflicting ? [] : (["license"] as const)),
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
        warningCodes:
          fieldKey === "capabilities" && options.includeCapabilityWarning !== undefined
            ? [options.includeCapabilityWarning]
            : [],
        extractorRefs: [xtrId],
      };
    }
    if (fieldKey === "license" && options.licenseConflicting) {
      return {
        fieldKey,
        value: fieldValues.license,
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
    warningCodes:
      options.includeCapabilityWarning !== undefined ? [options.includeCapabilityWarning] : [],
    m02InputProjection: m02Input,
    m02InputProjectionFingerprint: m02InputFingerprint,
  };
  const outputFingerprint = sha256Hex(canonicalJsonM03(bundleWithoutOutputAndCreated));
  const bundle = { ...bundleWithoutOutputAndCreated, outputFingerprint, createdAt: T0 };

  // Build EvidenceItems, Claims, Links, Completeness.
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
    const rawItem = { ...makeEvidenceItem(ref), extractionId };
    const id = `evi_${fingerprintM05(rawItem)}`;
    const withId = { ...rawItem, id };
    const item: EvidenceItemV1 = { ...withId, recordFingerprint: fingerprintM05(withId) };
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
      warningCodes:
        fieldKey === "capabilities" && options.includeCapabilityWarning !== undefined
          ? [options.includeCapabilityWarning]
          : [],
    };
    const claimId = `clm_${fingerprintM05(claimCore)}`;
    const claimWithId = { ...claimCore, id: claimId };
    const claim: ClaimV1 = { ...claimWithId, recordFingerprint: fingerprintM05(claimWithId) };
    claims.push(claim);
    claimByField.set(fieldKey, claim);

    if (!(options.omitInstallationEvidence === true && fieldKey === "installation")) {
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
  }

  const requirements = M04_MATERIAL_REQUIREMENTS_V1.map(([key, fields]) => {
    const matchedClaims = fields.flatMap((fieldKey) => {
      const claim = claimByField.get(fieldKey);
      return claim === undefined ? [] : [claim];
    });
    const matchedEvIds = matchedClaims.flatMap((claim) =>
      links.filter((link) => link.claimId === claim.id).map((link) => link.evidenceItemId),
    );
    const covered = matchedClaims.length > 0 && matchedEvIds.length > 0;
    return {
      key,
      status: covered ? ("COVERED" as const) : ("MISSING" as const),
      claimIds: matchedClaims.map((claim) => claim.id),
      evidenceItemIds: matchedEvIds,
    };
  });
  const coveredCount = requirements.filter((req) => req.status === "COVERED").length;
  const blockingKeys = requirements.filter((req) => req.status !== "COVERED").map((req) => req.key);
  const completenessCore = {
    schemaVersion: "M04_EVIDENCE_COMPLETENESS_V1" as const,
    registryVersion: "m04-material-fields-v1" as const,
    totalRequirements: 11 as const,
    coveredRequirements: coveredCount,
    coverageBasisPoints: Math.floor((coveredCount * 10000) / 11),
    requirements,
    unresolvedConflictIds: [],
    blockingRequirementKeys: blockingKeys,
    m05Progression:
      coveredCount === 11 && blockingKeys.length === 0
        ? ("ELIGIBLE" as const)
        : ("BLOCKED" as const),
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

  // Build exact M05 section items matching M05 atom rendering rules.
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
    ...(options.licenseConflicting ? [] : [makeItem("license", "", "SOURCE_DECLARATION", "MIT")]),
    // Note: in M05 render(), mandatory items come before optional items in each section!
    // source_revision (not in M05 materialRequirementByField) and categories are optional in M05 render()!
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
    inputFingerprint,
    sourceFingerprint,
    policyFingerprint,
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

// ---------------------------------------------------------------------------
// In-memory harness for M06EditorialServiceV1 unit tests (with full rollback!)
// ---------------------------------------------------------------------------

interface HarnessState {
  globalAuthGuard: GlobalAuthGuardV1;
  principals: Map<string, PrincipalRecordV1>;
  sessions: Map<string, SessionRecordV1>;
  roleAssignments: RoleAssignmentV1[];
  delegations: DelegationGrantV1[];
  authTransitions: AuthTransitionV1[];
  resourceGuards: Map<string, M06ResourceCommandGuardV1>;
  pointers: Map<string, CurrentPublicationPointerV1>;
  reviewSources: Map<string, M05HistoricalDraftClosureV1>;
  reviews: Map<string, EditorialReviewWithGuardsV1>;
  decisions: Map<string, FieldReviewDecisionV1[]>;
  notes: Map<string, ReviewerNoteV1[]>;
  blockers: Map<string, ReviewBlockerV1[]>;
  overrides: Map<string, BlockerOverrideV1[]>;
  idempotency: Map<string, M06IdempotencyRecordV1>;
}

function idempotencyMapKey(tuple: M06IdempotencyTupleV1): string {
  return [
    tuple.principalId,
    tuple.commandKind,
    tuple.objectScopeKind,
    tuple.objectScopeId,
    tuple.encodedKey,
  ].join("\u0000");
}

function createEditorialHarness(options?: {
  readonly dbNowIso?: string;
  readonly closures?: readonly M05HistoricalDraftClosureV1[];
  readonly identityResult?: IdentityReconciliationResultV1;
  readonly evidenceAvailability?: M06EvidenceAvailabilityResultV1;
  readonly failAudit?: boolean;
}) {
  let dbNowIso = options?.dbNowIso ?? T1;
  let identityResult: IdentityReconciliationResultV1 = options?.identityResult ?? {
    kind: "RECONCILED",
    predecessorEpoch: 1,
    verifiedResourceIdentityVersion: "1",
    verifiedResourceVersionIdentityVersion: "1",
  };
  let evidenceAvailability: M06EvidenceAvailabilityResultV1 = options?.evidenceAvailability ?? {
    unavailableEvidenceItemIds: [],
    unavailableDocumentIds: [],
  };
  let failAudit = options?.failAudit ?? false;
  const closuresByRevisionId = new Map<string, M05HistoricalDraftClosureV1>(
    (options?.closures ?? []).map((closure) => [closure.draftRevision.revisionId, closure]),
  );

  let state: HarnessState = {
    globalAuthGuard: { id: "global-auth", authSetVersion: 1, bootstrapCompleted: true },
    principals: new Map(),
    sessions: new Map(),
    roleAssignments: [],
    delegations: [],
    authTransitions: [],
    resourceGuards: new Map(),
    pointers: new Map(),
    reviewSources: new Map(),
    reviews: new Map(),
    decisions: new Map(),
    notes: new Map(),
    blockers: new Map(),
    overrides: new Map(),
    idempotency: new Map(),
  };

  const auditStore = new InMemoryM06AuditStoreV1({ seedGlobalAuthHead: true });

  const txPort: M06TransactionPortV1 = {
    async withSerializableTransaction<T>(work: (tx: M06SerializableTxContextV1) => Promise<T>) {
      const snapshotState = structuredClone(state);
      const snapshotAudit = auditStore.createSnapshot();
      const tx: M06SerializableTxContextV1 = {
        txId: generateOpaqueId("req_"),
        attempt: 1,
        dbNowIso,
      };
      try {
        return await work(tx);
      } catch (error) {
        state = snapshotState;
        auditStore.restoreSnapshot(snapshotAudit);
        throw error;
      }
    },
  };

  const authStore: M06AuthStorePortV1 = {
    lockGlobalAuthGuard: () => Promise.resolve(structuredClone(state.globalAuthGuard)),
    updateGlobalAuthGuard: (_tx, expected, next) => {
      if (state.globalAuthGuard.authSetVersion !== expected) {
        return Promise.reject(new Error("AUTH_GUARD_CONFLICT"));
      }
      state.globalAuthGuard = structuredClone(next);
      return Promise.resolve(structuredClone(next));
    },
    lockPrincipalsAndSessionsInOrder: (_tx, principalIds, sessionIds) =>
      Promise.resolve({
        principals: principalIds.flatMap((id) => {
          const found = state.principals.get(id);
          return found === undefined ? [] : [structuredClone(found)];
        }),
        sessions: sessionIds.flatMap((id) => {
          const found = state.sessions.get(id);
          return found === undefined ? [] : [structuredClone(found)];
        }),
      }),
    findPrincipalByIssuerSubject: (_tx, issuer, subject) =>
      Promise.resolve(
        [...state.principals.values()].find((p) => p.issuer === issuer && p.subject === subject),
      ),
    findPrincipalById: (_tx, id) => Promise.resolve(state.principals.get(id)),
    insertPrincipal: (_tx, principal) => {
      state.principals.set(principal.principalId, structuredClone(principal));
      return Promise.resolve();
    },
    updatePrincipal: (_tx, expected, next) => {
      const existing = state.principals.get(next.principalId);
      if (existing?.roleAssignmentsVersion !== expected) {
        return Promise.reject(new Error("PRINCIPAL_CONFLICT"));
      }
      state.principals.set(next.principalId, structuredClone(next));
      return Promise.resolve();
    },
    countAllAuthRecordsForBootstrap: () =>
      Promise.resolve({
        principals: state.principals.size,
        invitations: 0,
        roleAssignments: state.roleAssignments.length,
      }),
    insertInvitation: (_tx, _inv: InvitationGrantV1) => {
      void _tx;
      void _inv;
      return Promise.resolve();
    },
    findInvitationById: () => Promise.resolve(undefined),
    listInvitationsForIssuerSubject: () => Promise.resolve([]),
    insertRoleAssignment: (_tx, assignment) => {
      state.roleAssignments.push(structuredClone(assignment));
      return Promise.resolve();
    },
    listRoleAssignmentsForPrincipal: (_tx, principalId) =>
      Promise.resolve(
        state.roleAssignments
          .filter((a) => a.principalId === principalId)
          .map((a) => structuredClone(a)),
      ),
    listAllGlobalAdminAssignments: () =>
      Promise.resolve(
        state.roleAssignments
          .filter((a) => a.role === "ADMIN" && a.scopeKind === "GLOBAL")
          .map((a) => structuredClone(a)),
      ),
    insertDelegation: (_tx, delegation) => {
      state.delegations.push(structuredClone(delegation));
      return Promise.resolve();
    },
    findDelegationById: (_tx, id) =>
      Promise.resolve(state.delegations.find((d) => d.delegationId === id)),
    listDelegationsForPrincipalReview: (_tx, principalId, reviewId) =>
      Promise.resolve(
        state.delegations
          .filter((d) => d.principalId === principalId && d.reviewId === reviewId)
          .map((d) => structuredClone(d)),
      ),
    insertAuthTransition: (_tx, transition) => {
      state.authTransitions.push(structuredClone(transition));
      return Promise.resolve();
    },
    listAuthTransitionsForTargets: (
      _tx,
      targetKind: M06AuthTransitionTargetKind,
      targetIds: readonly string[],
    ) => {
      const targetSet = new Set(targetIds);
      return Promise.resolve(
        state.authTransitions
          .filter((t) => t.targetKind === targetKind && targetSet.has(t.targetId))
          .map((t) => structuredClone(t)),
      );
    },
    insertSession: (_tx, session) => {
      state.sessions.set(session.sessionId, structuredClone(session));
      return Promise.resolve();
    },
    findSessionByTokenSha256: (_tx, sha) =>
      Promise.resolve([...state.sessions.values()].find((s) => s.sessionTokenSha256 === sha)),
    findSessionById: (_tx, id) => Promise.resolve(state.sessions.get(id)),
    updateSession: (_tx, expected, next) => {
      const existing = state.sessions.get(next.sessionId);
      if (existing?.sessionVersion !== expected) {
        return Promise.reject(new Error("SESSION_CONFLICT"));
      }
      state.sessions.set(next.sessionId, structuredClone(next));
      return Promise.resolve();
    },
    revokeAllSessionsForPrincipal: (
      _tx,
      principalId,
      revokedAt,
      reason: M06SessionRevokeReason,
    ) => {
      let count = 0;
      for (const [id, session] of state.sessions.entries()) {
        if (session.principalId === principalId && session.revokedAtOrNull === null) {
          state.sessions.set(id, {
            ...session,
            revokedAtOrNull: revokedAt,
            revokedReasonOrNull: reason,
            sessionVersion: session.sessionVersion + 1,
          });
          count += 1;
        }
      }
      return Promise.resolve(count);
    },
    savePreAuthTransaction: (_rec: PreAuthTransactionV1) => {
      void _rec;
      return Promise.resolve();
    },
    consumePreAuthTransaction: () => Promise.resolve(undefined),
    deletePreAuthTransaction: () => Promise.resolve(),
  };

  const editorialStore: M06EditorialStorePortV1 = {
    ensureResourceCommandGuardAndPointer: (_tx, resourceIdentityId) => {
      const existingGuard = state.resourceGuards.get(resourceIdentityId);
      const existingPointer = state.pointers.get(resourceIdentityId);
      if (existingGuard !== undefined && existingPointer !== undefined) {
        return Promise.resolve({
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
      state.resourceGuards.set(resourceIdentityId, guard);
      state.pointers.set(resourceIdentityId, pointer);
      return Promise.resolve({
        guard: structuredClone(guard),
        pointer: structuredClone(pointer),
        created: true,
      });
    },
    lockResourceGuardAndPointer: (_tx, resourceIdentityId) => {
      const guard = state.resourceGuards.get(resourceIdentityId);
      const pointer = state.pointers.get(resourceIdentityId);
      if (guard === undefined || pointer === undefined) return Promise.resolve(undefined);
      return Promise.resolve({
        guard: structuredClone(guard),
        pointer: structuredClone(pointer),
      });
    },
    incrementResourceCommandGuard: (_tx, resourceIdentityId, expectedGuardVersion) => {
      const guard = state.resourceGuards.get(resourceIdentityId);
      if (guard?.guardVersion !== expectedGuardVersion) {
        return Promise.reject(new Error("RESOURCE_GUARD_CONFLICT"));
      }
      const next = { resourceIdentityId, guardVersion: guard.guardVersion + 1 };
      state.resourceGuards.set(resourceIdentityId, next);
      return Promise.resolve(structuredClone(next));
    },
    saveReviewSourceClosure: (_tx, fp, closure) => {
      state.reviewSources.set(fp, structuredClone(closure));
      return Promise.resolve();
    },
    readReviewSourceClosure: (_tx, fp) => {
      const found = state.reviewSources.get(fp);
      return Promise.resolve(found === undefined ? undefined : structuredClone(found));
    },
    insertEditorialReview: (_tx, reviewState) => {
      state.reviews.set(reviewState.review.reviewId, structuredClone(reviewState));
      return Promise.resolve();
    },
    lockEditorialReviewsInOrder: (_tx, reviewIds) =>
      Promise.resolve(
        reviewIds.flatMap((id) => {
          const found = state.reviews.get(id);
          return found === undefined ? [] : [structuredClone(found)];
        }),
      ),
    findEditorialReviewById: (_tx, id) => {
      const found = state.reviews.get(id);
      return Promise.resolve(found === undefined ? undefined : structuredClone(found));
    },
    findNonTerminalReviewByDraftRevisionId: (_tx, draftRevisionId) =>
      Promise.resolve(
        [...state.reviews.values()].find(
          (r) =>
            r.review.draftRevisionId === draftRevisionId &&
            (r.review.state === "OPEN" || r.review.state === "READY_FOR_APPROVAL"),
        ),
      ),
    listNonTerminalReviewsByResourceVersion: (_tx, resourceVersionIdentityId) =>
      Promise.resolve(
        [...state.reviews.values()]
          .filter(
            (r) =>
              r.review.resourceVersionIdentityId === resourceVersionIdentityId &&
              (r.review.state === "OPEN" || r.review.state === "READY_FOR_APPROVAL"),
          )
          .map((r) => structuredClone(r)),
      ),
    updateEditorialReview: (_tx, expectedRecordVersion, next) => {
      const existing = state.reviews.get(next.review.reviewId);
      if (existing?.review.recordVersion !== expectedRecordVersion) {
        return Promise.reject(new Error("REVIEW_CONFLICT"));
      }
      state.reviews.set(next.review.reviewId, structuredClone(next));
      return Promise.resolve();
    },
    insertFieldDecision: (_tx, decision) => {
      const list = state.decisions.get(decision.reviewId) ?? [];
      list.push(structuredClone(decision));
      state.decisions.set(decision.reviewId, list);
      return Promise.resolve();
    },
    listFieldDecisions: (_tx, reviewId) =>
      Promise.resolve((state.decisions.get(reviewId) ?? []).map((d) => structuredClone(d))),
    insertReviewerNote: (_tx, note) => {
      const list = state.notes.get(note.reviewId) ?? [];
      list.push(structuredClone(note));
      state.notes.set(note.reviewId, list);
      return Promise.resolve();
    },
    listReviewerNotes: (_tx, reviewId) =>
      Promise.resolve((state.notes.get(reviewId) ?? []).map((n) => structuredClone(n))),
    insertReviewBlocker: (_tx, blocker) => {
      const list = state.blockers.get(blocker.reviewId) ?? [];
      list.push(structuredClone(blocker));
      state.blockers.set(blocker.reviewId, list);
      return Promise.resolve();
    },
    listReviewBlockers: (_tx, reviewId) =>
      Promise.resolve((state.blockers.get(reviewId) ?? []).map((b) => structuredClone(b))),
    insertBlockerOverride: (_tx, override) => {
      const list = state.overrides.get(override.reviewId) ?? [];
      list.push(structuredClone(override));
      state.overrides.set(override.reviewId, list);
      return Promise.resolve();
    },
    listBlockerOverrides: (_tx, reviewId) =>
      Promise.resolve((state.overrides.get(reviewId) ?? []).map((o) => structuredClone(o))),
    insertCommandIdempotencyRecord: (_tx, record) => {
      const key = idempotencyMapKey(record);
      if (state.idempotency.has(key)) return Promise.resolve("CONFLICT");
      state.idempotency.set(key, structuredClone(record));
      return Promise.resolve("INSERTED");
    },
    findCommandIdempotencyRecord: (_tx, tuple) => {
      const found = state.idempotency.get(idempotencyMapKey(tuple));
      return Promise.resolve(found === undefined ? undefined : structuredClone(found));
    },
  };

  const wrappedAuditStore: M06AuditStorePortV1 = {
    initializeHead: async (tx, scopeKind, scopeId) => {
      if (failAudit) throw new Error("AUDIT_DOWN");
      return auditStore.initializeHead(tx, scopeKind, scopeId);
    },
    lockHeadsInOrder: async (tx, scopes) => {
      if (failAudit) throw new Error("AUDIT_DOWN");
      return auditStore.lockHeadsInOrder(tx, scopes);
    },
    appendEvents: async (tx, events, heads) => {
      if (failAudit) throw new Error("AUDIT_DOWN");
      return auditStore.appendEvents(tx, events, heads);
    },
    readHead: async (tx, scopeKind, scopeId) => auditStore.readHead(tx, scopeKind, scopeId),
    readChain: async (scopeKind, scopeId) => auditStore.readChain(scopeKind, scopeId),
  };

  const historicalDraftClosurePort: HistoricalDraftClosureReadPortV1 = {
    readVerifiedClosure: (revisionId, expectedRecordFp, expectedInputFp) => {
      const found = closuresByRevisionId.get(revisionId);
      if (found === undefined) return Promise.resolve({ kind: "NOT_FOUND" });
      if (
        found.draftRevision.recordFingerprint !== expectedRecordFp ||
        found.inputFingerprint !== expectedInputFp
      ) {
        return Promise.resolve({ kind: "EXPECTED_REVISION_MISMATCH" });
      }
      return Promise.resolve({ kind: "FOUND", closure: structuredClone(found) });
    },
  };

  const identityApprovalClosurePort: IdentityApprovalClosurePortV1 = {
    reconcileWithSharedFence: () => Promise.resolve(identityResult),
    preflightReadOnly: () => Promise.resolve(identityResult),
  };

  const sourceEvidenceReadPort: SourceEvidenceReadPortV1 = {
    listRetainedEntries: () => Promise.resolve({ kind: "UNAVAILABLE" }),
    readRetainedDocument: () => Promise.resolve({ kind: "UNAVAILABLE" }),
    readEvidenceLocator: () => Promise.resolve({ kind: "UNAVAILABLE" }),
    checkEvidenceBytesAvailability: () => Promise.resolve(evidenceAvailability),
  };

  const service = new M06EditorialServiceV1({
    txPort,
    editorialStore,
    authStore,
    auditStore: wrappedAuditStore,
    historicalDraftClosurePort,
    identityApprovalClosurePort,
    sourceEvidenceReadPort,
  });

  const seedPrincipalWithSession = async (input: {
    readonly principalId: string;
    readonly role: RoleAssignmentV1["role"];
    readonly scopeKind: "GLOBAL" | "RESOURCE";
    readonly resourceIdentityIdOrNull: string | null;
    readonly mfaFresh?: boolean;
    readonly mfaVerifiedAtOrNull?: string | null;
  }) => {
    const principal = PrincipalRecordV1Schema.parse({
      schemaVersion: "M06_PRINCIPAL_V1",
      principalId: input.principalId,
      issuer: "https://idp.example.test",
      subject: `sub-${input.principalId}`,
      firstInvitationId: generateOpaqueId("inv_"),
      status: "ACTIVE",
      roleAssignmentsVersion: 1,
      createdAt: T0,
      updatedAt: T0,
    });
    state.principals.set(principal.principalId, principal);

    const mfaFresh = input.mfaFresh ?? true;
    const assurance = mfaFresh
      ? {
          level: "MFA" as const,
          acrOrNull: "urn:mfa:hwk",
          amr: ["pwd", "hwk"],
          mfaVerifiedAtOrNull: input.mfaVerifiedAtOrNull ?? T1,
        }
      : {
          level: "STANDARD" as const,
          acrOrNull: "urn:std",
          amr: ["pwd"],
          mfaVerifiedAtOrNull: null,
        };
    const createdSession = createSessionRecord({
      principal,
      authTime: new Date(T0),
      upstreamExpiresAt: new Date(T8H),
      assurance,
      now: new Date(T1),
    });
    state.sessions.set(createdSession.session.sessionId, createdSession.session);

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
    state.roleAssignments.push({
      ...assignmentBase,
      recordFingerprint: computeRoleAssignmentFingerprint(assignmentBase),
    });

    await auditStore.initializeHead(
      { txId: generateOpaqueId("req_"), attempt: 1, dbNowIso: T0 },
      "PRINCIPAL",
      principal.principalId,
    );

    return {
      principal,
      session: createdSession.session,
      actorContext: {
        actorPrincipalId: principal.principalId,
        actorSessionId: createdSession.session.sessionId,
      },
    };
  };

  const grantSoftBlockerDelegation = (input: {
    readonly targetPrincipalId: string;
    readonly grantedByPrincipalId: string;
    readonly resourceIdentityId: string;
    readonly reviewId: string;
    readonly blockerCode: M06SoftBlockerCode;
    readonly expiresAt?: string;
  }): DelegationGrantV1 => {
    const base = {
      schemaVersion: "M06_DELEGATION_GRANT_V1" as const,
      delegationId: generateOpaqueId("del_"),
      principalId: input.targetPrincipalId,
      delegationKind: "SOFT_BLOCKER_OVERRIDE_DELEGATION" as const,
      resourceIdentityId: input.resourceIdentityId,
      reviewId: input.reviewId,
      blockerCodeOrNull: input.blockerCode,
      reason: "Scoped soft override delegation",
      grantedByPrincipalId: input.grantedByPrincipalId,
      grantedAt: T0,
      expiresAt: input.expiresAt ?? T8H,
    };
    const grant: DelegationGrantV1 = {
      ...base,
      recordFingerprint: computeDelegationGrantFingerprint(base),
    };
    state.delegations.push(grant);
    return grant;
  };

  return {
    service,
    getState: () => state,
    getAuditStore: () => auditStore,
    setDbNowIso: (iso: string) => {
      dbNowIso = iso;
    },
    setIdentityResult: (next: IdentityReconciliationResultV1) => {
      identityResult = next;
    },
    setEvidenceAvailability: (next: M06EvidenceAvailabilityResultV1) => {
      evidenceAvailability = next;
    },
    setFailAudit: (flag: boolean) => {
      failAudit = flag;
    },
    registerClosure: (closure: M05HistoricalDraftClosureV1) => {
      closuresByRevisionId.set(closure.draftRevision.revisionId, closure);
    },
    seedPrincipalWithSession,
    grantSoftBlockerDelegation,
  };
}

// ============================================================================
// 1. fields.ts — Derivation & Mechanical REQUIRED_NO_HIDE / OPTIONAL_HIDE
// ============================================================================

describe("fields.ts — DraftFieldV1 derivation & mechanical hide classification", () => {
  it("derives ordered DraftFieldV1 records and mechanically classifies REQUIRED_NO_HIDE vs OPTIONAL_HIDE", () => {
    const { closure } = buildRichValidM05Closure({ includeOptionalExtraAtoms: true });
    const derived = deriveDraftFieldsFromClosure(closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    // Synthetic provenance item is separated & REQUIRED_NO_HIDE.
    expect(derived.syntheticProvenance.fieldKey).toBe(M06_SYNTHETIC_PROVENANCE_FIELD_KEY);
    expect(derived.syntheticProvenance.hidePolicy).toBe("REQUIRED_NO_HIDE");

    // Always REQUIRED_NO_HIDE: limitations (both sections), installation, source_revision.
    expect(derived.fieldByKey.get("IDENTITY/source_revision/items[*].text")?.hidePolicy).toBe(
      "REQUIRED_NO_HIDE",
    );
    expect(derived.fieldByKey.get("INSTALLATION/installation/items[*].text")?.hidePolicy).toBe(
      "REQUIRED_NO_HIDE",
    );
    expect(derived.fieldByKey.get("LIMITATIONS/limitations/items[*].text")?.hidePolicy).toBe(
      "REQUIRED_NO_HIDE",
    );
    expect(derived.fieldByKey.get("NOT_IDEAL_FOR/limitations/items[*].text")?.hidePolicy).toBe(
      "REQUIRED_NO_HIDE",
    );

    // First retained atom covering each of the 11 M04 material requirements is REQUIRED_NO_HIDE;
    // subsequent atoms on CAPABILITIES are OPTIONAL_HIDE!
    const capField = derived.fieldByKey.get("CAPABILITIES/capabilities/items[*].text");
    expect(capField).toBeDefined();
    expect(capField?.atoms).toHaveLength(3);
    expect(capField?.atoms[0]?.hidePolicy).toBe("REQUIRED_NO_HIDE");
    expect(capField?.atoms[1]?.hidePolicy).toBe("OPTIONAL_HIDE");
    expect(capField?.atoms[2]?.hidePolicy).toBe("OPTIONAL_HIDE");
    expect(capField?.hidePolicy).toBe("REQUIRED_NO_HIDE");

    // Non-material fields without qualifiers are OPTIONAL_HIDE.
    expect(derived.fieldByKey.get("IDENTITY/categories/items[*].text")?.hidePolicy).toBe(
      "OPTIONAL_HIDE",
    );
    expect(derived.fieldByKey.get("SUGGESTED_TASKS/tasks/items[*].text")?.hidePolicy).toBe(
      "OPTIONAL_HIDE",
    );
    expect(derived.fieldByKey.get("USE_CASES/use_cases/items[*].text")?.hidePolicy).toBe(
      "OPTIONAL_HIDE",
    );
    expect(derived.fieldByKey.get("INSTALLATION/configuration/items[*].text")?.hidePolicy).toBe(
      "OPTIONAL_HIDE",
    );
    expect(derived.fieldByKey.get("DEPENDENCIES/external_services/items[*].text")?.hidePolicy).toBe(
      "OPTIONAL_HIDE",
    );
    expect(
      derived.fieldByKey.get("MAINTENANCE/maintenance_signals/items[*].text")?.hidePolicy,
    ).toBe("OPTIONAL_HIDE");

    // Any atom with qualifierCodes.length > 0 is mechanically REQUIRED_NO_HIDE.
    const covered = new Set<string>(["capabilities"]);
    expect(
      classifyAtomHidePolicy({
        sourceFieldKey: "capabilities",
        qualifierCodes: ["AI_INFERENCE"],
        coveredRetainedMaterialRequirements: covered,
      }),
    ).toBe("REQUIRED_NO_HIDE");
    expect(
      classifyAtomHidePolicy({
        sourceFieldKey: "capabilities",
        qualifierCodes: [],
        coveredRetainedMaterialRequirements: covered,
      }),
    ).toBe("OPTIONAL_HIDE");
  }, 30_000);

  it("rejects unlisted (sectionKey, sourceFieldKey) with SCHEMA_INVALID and tampered atom text with DRAFT_INTEGRITY_FAILED", () => {
    const { closure } = buildRichValidM05Closure();

    // Tamper atom text in a section (and recompute closure fingerprints to bypass Zod closure hash check).
    const tampered = structuredClone(closure);
    const capSection = must(tampered.draftRevision.sections.find((s) => s.key === "CAPABILITIES"));
    capSection.items[0] = { ...must(capSection.items[0]), text: "Tampered capability prose" };
    // Even before recomputing fingerprints, deriveDraftFieldsFromClosure rejects schema mismatch.
    const badSchemaResult = deriveDraftFieldsFromClosure(tampered);
    expect(badSchemaResult.ok).toBe(false);
    if (!badSchemaResult.ok) {
      expect(badSchemaResult.code).toBe("SCHEMA_INVALID");
    }

    // Recompute closure fingerprints after tampering text so schema passes but M05 recomputation catches it.
    const recomputeClosureFingerprints = (
      c: M05HistoricalDraftClosureV1,
    ): M05HistoricalDraftClosureV1 => {
      const outputFp = fingerprintM05({
        schemaVersion: "M05_OUTPUT_V1",
        label: c.draftRevision.label,
        state: c.draftRevision.state,
        sections: c.draftRevision.sections,
        provenanceIndex: c.draftRevision.provenanceIndex,
      });
      const draftBase = {
        ...c.draftRevision,
        outputFingerprint: outputFp,
      };
      delete (draftBase as { recordFingerprint?: unknown }).recordFingerprint;
      const draftRevision = {
        ...draftBase,
        recordFingerprint: fingerprintM05(draftBase),
      };
      const base = {
        ...c,
        draftRevision,
        outputFingerprint: outputFp,
      };
      delete (base as { recordFingerprint?: unknown }).recordFingerprint;
      return {
        ...base,
        recordFingerprint: computeM05HistoricalDraftClosureRecordFingerprint(base),
      };
    };

    const tamperedValidSchema = recomputeClosureFingerprints(tampered);
    const integrityResult = deriveDraftFieldsFromClosure(tamperedValidSchema);
    expect(integrityResult.ok).toBe(false);
    if (!integrityResult.ok) {
      expect(integrityResult.code).toBe("DRAFT_INTEGRITY_FAILED");
    }

    // Unlisted (sectionKey, sourceFieldKey): put a `capabilities` item inside `MAINTENANCE`.
    const unlisted = structuredClone(closure);
    const capItem = must(
      must(unlisted.draftRevision.sections.find((s) => s.key === "CAPABILITIES")).items[0],
    );
    const maintSection = must(unlisted.draftRevision.sections.find((s) => s.key === "MAINTENANCE"));
    maintSection.items = [...maintSection.items, capItem];
    const unlistedValidSchema = recomputeClosureFingerprints(unlisted);
    const unlistedResult = deriveDraftFieldsFromClosure(unlistedValidSchema);
    expect(unlistedResult.ok).toBe(false);
    if (!unlistedResult.ok) {
      expect(unlistedResult.code).toBe("SCHEMA_INVALID");
    }
  }, 30_000);
});

// ============================================================================
// 2. decisions.ts — Linear Chains, All 7 Decisions, EditProgramV1 Invariants
// ============================================================================

describe("decisions.ts — supersession chains, EditProgramV1, rendering & SoD", () => {
  it("enforces linear supersession chains, OCC field conflicts, and fork detection", () => {
    const { closure } = buildRichValidM05Closure();
    const derived = deriveDraftFieldsFromClosure(closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    const capField = must(derived.fieldByKey.get("CAPABILITIES/capabilities/items[*].text"));
    const reviewId = `rev_${hex32("1")}`;
    const reviewer = `pri_${hex32("2")}`;

    // Ordinal 1: ACCEPT
    const d1 = buildNextFieldDecision({
      reviewId,
      field: capField,
      priorDecisionOrNull: null,
      expectedFieldVersion: 0,
      decision: "ACCEPT",
      replacementOrNull: null,
      reasonCode: "SOURCE_CONFIRMED",
      noteOrNull: "Verified against source.",
      reviewerId: reviewer,
      baseReviewVersion: 1,
      decidedAt: T1,
    });
    expect(d1.ok).toBe(true);
    if (!d1.ok) return;
    expect(d1.record.ordinal).toBe(1);
    expect(d1.record.supersedesDecisionIdOrNull).toBeNull();

    // OCC conflict with stale expectedFieldVersion = 0
    const stale = buildNextFieldDecision({
      reviewId,
      field: capField,
      priorDecisionOrNull: d1.record,
      expectedFieldVersion: 0,
      decision: "REJECT",
      replacementOrNull: null,
      reasonCode: "REVIEW_REJECTED",
      noteOrNull: null,
      reviewerId: reviewer,
      baseReviewVersion: 2,
      decidedAt: T2,
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) {
      expect(stale.code).toBe("FIELD_CONFLICT");
      expect(stale.currentFieldVersion).toBe(1);
    }

    // Ordinal 2: EDIT omitting optional atom 2 and reordering [atom2, atom0] with "; "
    const editProgram = buildEditProgramV1({
      fieldKey: capField.fieldKey,
      selectedAtomIds: [must(capField.atoms[2]).atomId, must(capField.atoms[0]).atomId],
      joinLiteralOrNull: "; ",
    });
    const d2 = buildNextFieldDecision({
      reviewId,
      field: capField,
      priorDecisionOrNull: d1.record,
      expectedFieldVersion: 1,
      decision: "EDIT",
      replacementOrNull: editProgram,
      reasonCode: "COPY_CLARIFIED",
      noteOrNull: null,
      reviewerId: reviewer,
      baseReviewVersion: 2,
      decidedAt: T2,
    });
    expect(d2.ok).toBe(true);
    if (!d2.ok) return;
    expect(d2.record.ordinal).toBe(2);
    expect(d2.record.supersedesDecisionIdOrNull).toBe(d1.record.decisionId);

    const resolved = resolveEffectiveDecisionsByField([d1.record, d2.record], reviewId);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.resolved.effectiveByField.get(capField.fieldKey)?.decisionId).toBe(
      d2.record.decisionId,
    );

    // Fork detection: two ordinal-2 decisions superseding d1.
    const d2Fork = buildNextFieldDecision({
      reviewId,
      field: capField,
      priorDecisionOrNull: d1.record,
      expectedFieldVersion: 1,
      decision: "MARK_UNSUPPORTED",
      replacementOrNull: null,
      reasonCode: "EVIDENCE_INSUFFICIENT",
      noteOrNull: null,
      reviewerId: reviewer,
      baseReviewVersion: 2,
      decidedAt: T2,
    });
    expect(d2Fork.ok).toBe(true);
    if (!d2Fork.ok) return;
    const forkCheck = resolveEffectiveDecisionsByField(
      [d1.record, d2.record, d2Fork.record],
      reviewId,
    );
    expect(forkCheck.ok).toBe(false);
    if (!forkCheck.ok) {
      expect(forkCheck.code).toBe("FIELD_CONFLICT");
    }

    // Rendered atoms for ACCEPT vs EDIT
    const renderedAccept = computeRenderedFieldAtoms(capField, d1.record);
    expect(renderedAccept.status).toBe("PUBLISHABLE");
    if (renderedAccept.status === "PUBLISHABLE") {
      expect(renderedAccept.renderedAtoms).toHaveLength(3);
      expect(renderedAccept.renderedAtoms[0]?.separatorAfterOrNull).toBe(
        DEFAULT_ACCEPT_JOIN_LITERAL,
      );
      expect(renderedAccept.renderedAtoms[2]?.separatorAfterOrNull).toBeNull();
    }

    const renderedEdit = computeRenderedFieldAtoms(capField, d2.record);
    expect(renderedEdit.status).toBe("PUBLISHABLE");
    if (renderedEdit.status === "PUBLISHABLE") {
      expect(renderedEdit.renderedAtoms.map((r) => r.atom.atomId)).toEqual([
        must(capField.atoms[2]).atomId,
        must(capField.atoms[0]).atomId,
      ]);
      expect(renderedEdit.renderedAtoms[0]?.separatorAfterOrNull).toBe("; ");
      expect(renderedEdit.renderedAtoms[1]?.separatorAfterOrNull).toBeNull();
    }
  }, 30_000);

  it("enforces all EditProgramV1 invariants (5 join literals, required atoms, foreign atoms, free-text rejection)", () => {
    const { closure } = buildRichValidM05Closure();
    const derived = deriveDraftFieldsFromClosure(closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    const capField = must(derived.fieldByKey.get("CAPABILITIES/capabilities/items[*].text"));
    const nameField = must(derived.fieldByKey.get("IDENTITY/canonical_skill_name/items[*].text"));
    const requiredAtomId = must(capField.atoms[0]).atomId;
    const optAtom1 = must(capField.atoms[1]).atomId;
    const foreignAtomId = must(nameField.atoms[0]).atomId;

    // Single atom requires null joinLiteralOrNull.
    const singleValid = buildEditProgramV1({
      fieldKey: capField.fieldKey,
      selectedAtomIds: [requiredAtomId],
      joinLiteralOrNull: null,
    });
    expect(validateEditProgramForField(capField, singleValid).ok).toBe(true);

    // All 5 closed join literals accepted for >= 2 atoms.
    for (const joinLiteral of M06_EDIT_JOIN_LITERALS) {
      const program = buildEditProgramV1({
        fieldKey: capField.fieldKey,
        selectedAtomIds: [requiredAtomId, optAtom1],
        joinLiteralOrNull: joinLiteral,
      });
      expect(validateEditProgramForField(capField, program).ok).toBe(true);
    }

    // Missing REQUIRED_NO_HIDE atom -> DECISION_INVALID.
    const missingRequired = buildEditProgramV1({
      fieldKey: capField.fieldKey,
      selectedAtomIds: [optAtom1],
      joinLiteralOrNull: null,
    });
    const missingRes = validateEditProgramForField(capField, missingRequired);
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) expect(missingRes.code).toBe("DECISION_INVALID");

    // Foreign atom from another field -> DECISION_INVALID.
    const foreignProg = buildEditProgramV1({
      fieldKey: capField.fieldKey,
      selectedAtomIds: [requiredAtomId, foreignAtomId],
      joinLiteralOrNull: ", ",
    });
    const foreignRes = validateEditProgramForField(capField, foreignProg);
    expect(foreignRes.ok).toBe(false);
    if (!foreignRes.ok) expect(foreignRes.code).toBe("DECISION_INVALID");

    // Free-text wording / URL / new-fact attempts -> EDIT_REQUIRES_NEW_CLAIM.
    expect(isFreeTextEditAttempt("Rewritten capability sentence")).toBe(true);
    for (const attempt of [
      "New wording",
      { text: "Edited text" },
      { url: "https://example.com/new" },
      {
        schemaVersion: "M06_EDIT_PROGRAM_V1",
        fieldKey: capField.fieldKey,
        selectedAtomIds: ["Not an atom ID prose"],
        joinLiteralOrNull: null,
        programFingerprint: hex64("1"),
      },
      {
        schemaVersion: "M06_EDIT_PROGRAM_V1",
        fieldKey: capField.fieldKey,
        selectedAtomIds: [requiredAtomId, optAtom1],
        joinLiteralOrNull: " | custom | ",
        programFingerprint: hex64("1"),
      },
    ]) {
      const res = validateEditProgramForField(capField, attempt);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("EDIT_REQUIRES_NEW_CLAIM");
    }
  }, 30_000);

  it("checks Separation of Duties and nontechnical completion helpers", () => {
    const { closure } = buildRichValidM05Closure();
    const derived = deriveDraftFieldsFromClosure(closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    const reviewId = `rev_${hex32("1")}`;
    const editorId = `pri_${hex32("a")}`;
    const approverId = `pri_${hex32("b")}`;
    const decisions: FieldReviewDecisionV1[] = [];
    const effectiveMap = new Map<M06MaterialFieldKey, FieldReviewDecisionV1>();

    for (const field of derived.fields) {
      if (field.fieldClass !== "NONTECHNICAL") continue;
      const res = buildNextFieldDecision({
        reviewId,
        field,
        priorDecisionOrNull: null,
        expectedFieldVersion: 0,
        decision: "ACCEPT",
        replacementOrNull: null,
        reasonCode: "SOURCE_CONFIRMED",
        noteOrNull: null,
        reviewerId: editorId,
        baseReviewVersion: 1,
        decidedAt: T1,
      });
      if (res.ok) {
        decisions.push(res.record);
        effectiveMap.set(field.fieldKey, res.record);
      }
    }

    expect(hasPriorMaterialDecisionOrOverride(editorId, decisions, [])).toBe(true);
    expect(hasPriorMaterialDecisionOrOverride(approverId, decisions, [])).toBe(false);
    expect(
      areNontechnicalFieldsComplete(derived.fields, effectiveMap, (id) => id === editorId),
    ).toBe(true);
    expect(
      areNontechnicalFieldsComplete(derived.fields, effectiveMap, (id) => id === approverId),
    ).toBe(false);
  }, 30_000);
});

// ============================================================================
// 3. blockers.ts — All 14 Hard + 3 Soft Codes, Contiguous Chains & Overrides
// ============================================================================

describe("blockers.ts — all 14 hard + 3 soft codes, contiguous occurrence chains & overrides", () => {
  const reconciledIdentity: IdentityReconciliationResultV1 = {
    kind: "RECONCILED",
    predecessorEpoch: 1,
    verifiedResourceIdentityVersion: "1",
    verifiedResourceVersionIdentityVersion: "1",
  };
  const allBytesAvailable: M06EvidenceAvailabilityResultV1 = {
    unavailableEvidenceItemIds: [],
    unavailableDocumentIds: [],
  };

  function acceptAllFields(
    reviewId: string,
    fields: readonly DraftFieldV1[],
    overrides: Partial<Record<M06MaterialFieldKey, FieldReviewDecisionV1["decision"]>> = {},
  ): Map<M06MaterialFieldKey, FieldReviewDecisionV1> {
    const map = new Map<M06MaterialFieldKey, FieldReviewDecisionV1>();
    for (const field of fields) {
      const decisionKind = overrides[field.fieldKey] ?? "ACCEPT";
      const res = buildNextFieldDecision({
        reviewId,
        field,
        priorDecisionOrNull: null,
        expectedFieldVersion: 0,
        decision: decisionKind,
        replacementOrNull: null,
        reasonCode: "SOURCE_CONFIRMED",
        noteOrNull: null,
        reviewerId: `pri_${hex32("1")}`,
        baseReviewVersion: 1,
        decidedAt: T1,
      });
      if (res.ok) map.set(field.fieldKey, res.record);
    }
    return map;
  }

  it("evaluates clean fully-accepted review with zero blockers and triggers every single one of the 14 hard + 3 soft blocker codes", () => {
    const reviewId = `rev_${hex32("1")}`;
    const { closure, evidenceByKey } = buildRichValidM05Closure();
    const derived = deriveDraftFieldsFromClosure(closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    // Clean baseline: 0 blockers.
    const clean = evaluateEditorialBlockers({
      reviewId,
      closure,
      derivedFieldsResult: derived,
      effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields),
      identityReconciliation: reconciledIdentity,
      evidenceAvailability: allBytesAvailable,
    });
    expect(clean.conditions).toHaveLength(0);
    expect(clean.isEligibleForReadyOrApproval).toBe(true);

    const observedCodes = new Set<string>();
    const collect = (res: ReturnType<typeof evaluateEditorialBlockers>) => {
      for (const c of res.conditions) observedCodes.add(c.blockerCode);
    };

    // 1. INCOMPLETE_FIELD_DECISIONS (no decisions)
    collect(
      evaluateEditorialBlockers({
        reviewId,
        closure,
        derivedFieldsResult: derived,
        effectiveDecisionsByField: new Map(),
        identityReconciliation: reconciledIdentity,
        evidenceAvailability: allBytesAvailable,
      }),
    );

    // 2. NO_VALID_SKILL (reject canonical_skill_name)
    collect(
      evaluateEditorialBlockers({
        reviewId,
        closure,
        derivedFieldsResult: derived,
        effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields, {
          "IDENTITY/canonical_skill_name/items[*].text": "HIDE",
        }),
        identityReconciliation: reconciledIdentity,
        evidenceAvailability: allBytesAvailable,
      }),
    );

    // 3. MISSING_SOURCE_REVISION (hide source_revision)
    collect(
      evaluateEditorialBlockers({
        reviewId,
        closure,
        derivedFieldsResult: derived,
        effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields, {
          "IDENTITY/source_revision/items[*].text": "HIDE",
        }),
        identityReconciliation: reconciledIdentity,
        evidenceAvailability: allBytesAvailable,
      }),
    );

    // 4. UNSUPPORTED_MATERIAL_CLAIM (MARK_UNSUPPORTED / REQUEST_EVIDENCE on capabilities)
    collect(
      evaluateEditorialBlockers({
        reviewId,
        closure,
        derivedFieldsResult: derived,
        effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields, {
          "CAPABILITIES/capabilities/items[*].text": "MARK_UNSUPPORTED",
        }),
        identityReconciliation: reconciledIdentity,
        evidenceAvailability: allBytesAvailable,
      }),
    );

    // 5. INSTALLATION_WITHOUT_EVIDENCE (hide installation or omit installation evidence)
    const noInstallEv = buildRichValidM05Closure({ omitInstallationEvidence: true }).closure;
    collect(
      evaluateEditorialBlockers({
        reviewId,
        closure: noInstallEv,
        effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields, {
          "INSTALLATION/installation/items[*].text": "HIDE",
        }),
        identityReconciliation: reconciledIdentity,
        evidenceAvailability: allBytesAvailable,
      }),
    );

    // 6. UNRESOLVED_LICENSE_CONFLICT
    const licenseConflict = buildRichValidM05Closure({ licenseConflicting: true }).closure;
    collect(
      evaluateEditorialBlockers({
        reviewId,
        closure: licenseConflict,
        effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields),
        identityReconciliation: reconciledIdentity,
        evidenceAvailability: allBytesAvailable,
      }),
    );

    // 7, 8, 9: AMBIGUOUS_RESOURCE_IDENTITY, DUPLICATE_UNRESOLVED, IDENTITY_VERSION_STALE
    collect(
      evaluateEditorialBlockers({
        reviewId,
        closure,
        derivedFieldsResult: derived,
        effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields),
        identityReconciliation: {
          kind: "BLOCKED",
          blockerCodes: [
            "AMBIGUOUS_RESOURCE_IDENTITY",
            "DUPLICATE_UNRESOLVED",
            "IDENTITY_VERSION_STALE",
          ],
        },
        evidenceAvailability: allBytesAvailable,
      }),
    );

    // 10. SEVERE_SOURCE_SAFETY_FINDING
    collect(
      evaluateEditorialBlockers({
        reviewId,
        closure,
        derivedFieldsResult: derived,
        effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields),
        identityReconciliation: reconciledIdentity,
        evidenceAvailability: allBytesAvailable,
        severeSourceSafetyFindings: [
          { subjectKey: "file:install.sh", findingCode: "CURL_PIPE_SH" },
        ],
      }),
    );

    // 11. SCHEMA_INVALID + 12. UPSTREAM_INTEGRITY_FAILED
    collect(
      evaluateEditorialBlockers({
        reviewId,
        closure,
        derivedFieldsResult: { ok: false, code: "SCHEMA_INVALID", reason: "unlisted path" },
        effectiveDecisionsByField: new Map(),
        identityReconciliation: reconciledIdentity,
        evidenceAvailability: allBytesAvailable,
        upstreamIntegrityValid: false,
      }),
    );

    // 13. CREATOR_CLARIFICATION_REQUIRED (on REQUIRED_NO_HIDE field)
    collect(
      evaluateEditorialBlockers({
        reviewId,
        closure,
        derivedFieldsResult: derived,
        effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields, {
          "OUTCOME_STATEMENT/outcome_candidate/items[*].text": "REQUEST_CREATOR_CLARIFICATION",
        }),
        identityReconciliation: reconciledIdentity,
        evidenceAvailability: allBytesAvailable,
      }),
    );

    // 14. SOURCE_BYTES_UNAVAILABLE (unavailable bytes for retained material evidence — MUST be hard!)
    const hardBytes = evaluateEditorialBlockers({
      reviewId,
      closure,
      derivedFieldsResult: derived,
      effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields),
      identityReconciliation: reconciledIdentity,
      evidenceAvailability: {
        unavailableEvidenceItemIds: [must(evidenceByKey.capabilities).id],
        unavailableDocumentIds: [],
      },
    });
    expect(hardBytes.hardConditions.some((c) => c.blockerCode === "SOURCE_BYTES_UNAVAILABLE")).toBe(
      true,
    );
    expect(
      hardBytes.softConditions.some(
        (c) => c.blockerCode === "NONMATERIAL_SOURCE_BYTES_UNAVAILABLE",
      ),
    ).toBe(false);
    collect(hardBytes);

    // Soft 1: NONMATERIAL_CREATOR_CLARIFICATION (on OPTIONAL_HIDE field whose evidence is NOT retained)
    const softClarif = evaluateEditorialBlockers({
      reviewId,
      closure,
      derivedFieldsResult: derived,
      effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields, {
        "IDENTITY/categories/items[*].text": "REQUEST_CREATOR_CLARIFICATION",
      }),
      identityReconciliation: reconciledIdentity,
      evidenceAvailability: allBytesAvailable,
    });
    expect(
      softClarif.softConditions.some((c) => c.blockerCode === "NONMATERIAL_CREATOR_CLARIFICATION"),
    ).toBe(true);
    expect(softClarif.hardConditions).toHaveLength(0);
    collect(softClarif);

    // Soft 2: NONMATERIAL_SOURCE_BYTES_UNAVAILABLE (ONLY when optional field is hidden & unused!)
    const softBytes = evaluateEditorialBlockers({
      reviewId,
      closure,
      derivedFieldsResult: derived,
      effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields, {
        "IDENTITY/categories/items[*].text": "HIDE",
      }),
      identityReconciliation: reconciledIdentity,
      evidenceAvailability: {
        unavailableEvidenceItemIds: [must(evidenceByKey.categories).id],
        unavailableDocumentIds: [],
      },
    });
    expect(
      softBytes.softConditions.some(
        (c) => c.blockerCode === "NONMATERIAL_SOURCE_BYTES_UNAVAILABLE",
      ),
    ).toBe(true);
    expect(softBytes.hardConditions).toHaveLength(0);
    collect(softBytes);

    // Soft 3: ADVISORY_ACQUISITION_WARNING (nonmaterial excluded advisory warning only)
    const softAdvisory = evaluateEditorialBlockers({
      reviewId,
      closure,
      derivedFieldsResult: derived,
      effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields),
      identityReconciliation: reconciledIdentity,
      evidenceAvailability: allBytesAvailable,
      advisoryAcquisitionWarnings: [
        {
          subjectKey: "optional:docs/extra.txt",
          warningCode: "SOURCE_DISPOSITION_EXCLUDED",
          affectsRetainedOrMaterial: false,
        },
      ],
    });
    expect(
      softAdvisory.softConditions.some((c) => c.blockerCode === "ADVISORY_ACQUISITION_WARNING"),
    ).toBe(true);
    expect(softAdvisory.hardConditions).toHaveLength(0);
    collect(softAdvisory);

    // Verify ALL 14 hard + ALL 3 soft codes were observed!
    for (const hardCode of M06_HARD_BLOCKER_CODES) {
      expect(observedCodes.has(hardCode)).toBe(true);
    }
    for (const softCode of M06_SOFT_BLOCKER_CODES) {
      expect(observedCodes.has(softCode)).toBe(true);
    }

    // Verify optional REQUEST_CREATOR_CLARIFICATION upgrades to HARD if another retained field
    // shares its claim/evidence (BEST_FOR/tasks shares claim with SUGGESTED_TASKS/tasks!).
    const sharedClarif = evaluateEditorialBlockers({
      reviewId,
      closure,
      derivedFieldsResult: derived,
      effectiveDecisionsByField: acceptAllFields(reviewId, derived.fields, {
        "SUGGESTED_TASKS/tasks/items[*].text": "REQUEST_CREATOR_CLARIFICATION",
        // BEST_FOR/tasks is still ACCEPTED -> shares claim/evidence with SUGGESTED_TASKS/tasks!
      }),
      identityReconciliation: reconciledIdentity,
      evidenceAvailability: allBytesAvailable,
    });
    expect(
      sharedClarif.hardConditions.some((c) => c.blockerCode === "CREATOR_CLARIFICATION_REQUIRED"),
    ).toBe(true);
    expect(
      sharedClarif.softConditions.some(
        (c) => c.blockerCode === "NONMATERIAL_CREATOR_CLARIFICATION",
      ),
    ).toBe(false);
  }, 30_000);

  it("enforces contiguous OPEN -> RESOLVED -> reopened OPEN chains, rejects broken chains, and invalidates stale prior-occurrence overrides", () => {
    const reviewId = `rev_${hex32("1")}`;
    const softCondition = {
      blockerCode: "ADVISORY_ACQUISITION_WARNING" as const,
      subjectKey: "optional:docs/extra.txt",
      policyVersion: M06_BLOCKER_POLICY_VERSION,
      conditionFingerprint: hex64("a"),
      isSoft: true,
    };

    // Step 1: First OPEN (1/1)
    const r1 = reconcileBlockerTransitions({
      reviewId,
      existingBlockers: [],
      evaluatedConditions: [softCondition],
      createdAt: T0,
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.openedRecords).toHaveLength(1);
    const open1 = must(r1.openedRecords[0]);
    expect(open1.occurrenceOrdinal).toBe(1);
    expect(open1.transitionOrdinal).toBe(1);
    expect(open1.priorBlockerRecordIdOrNull).toBeNull();
    expect(open1.supersedesOccurrenceIdOrNull).toBeNull();

    // Override occurrence 1
    const state1 = resolveActiveBlockerState(reviewId, r1.allBlockersAfter, []);
    expect(state1.ok).toBe(true);
    if (!state1.ok) return;
    const ovr1Res = validateAndBuildBlockerOverride({
      reviewId,
      activeBlockerState: state1.state,
      blockerRecordId: open1.blockerRecordId,
      blockerOccurrenceId: open1.occurrenceId,
      expectedOpenBlockerRecordFingerprint: open1.recordFingerprint,
      blockerCode: "ADVISORY_ACQUISITION_WARNING",
      reasonCode: "OUT_OF_SCOPE_REMOVED",
      note: "Excluded nonmaterial docs warning.",
      visiblePublicationNote: "Advisory acquisition warning on excluded docs acknowledged.",
      authorizedByPrincipalId: `pri_${hex32("9")}`,
      delegationIdOrNull: null,
      baseReviewVersion: 1,
      baseBlockerSetVersion: 1,
      createdAt: T1,
    });
    expect(ovr1Res.ok).toBe(true);
    if (!ovr1Res.ok) return;

    const state1WithOvr = resolveActiveBlockerState(reviewId, r1.allBlockersAfter, [
      ovr1Res.override,
    ]);
    expect(state1WithOvr.ok).toBe(true);
    if (!state1WithOvr.ok) return;
    expect(state1WithOvr.state.hasUnresolvedBlockingConditions).toBe(false);
    expect(state1WithOvr.state.visiblePublicationNotes).toHaveLength(1);

    // Step 2: Condition becomes false -> RESOLVED (1/2)
    const r2 = reconcileBlockerTransitions({
      reviewId,
      existingBlockers: r1.allBlockersAfter,
      evaluatedConditions: [],
      createdAt: T1,
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.resolvedRecords).toHaveLength(1);
    const res1 = must(r2.resolvedRecords[0]);
    expect(res1.occurrenceId).toBe(open1.occurrenceId);
    expect(res1.occurrenceOrdinal).toBe(1);
    expect(res1.transitionOrdinal).toBe(2);
    expect(res1.priorBlockerRecordIdOrNull).toBe(open1.blockerRecordId);

    // Override targeting resolved occurrence is now ineffective.
    const state2 = resolveActiveBlockerState(reviewId, r2.allBlockersAfter, [ovr1Res.override]);
    expect(state2.ok).toBe(true);
    if (!state2.ok) return;
    expect(state2.state.effectiveOverrides).toHaveLength(0);
    expect(state2.state.visiblePublicationNotes).toHaveLength(0);

    // Step 3: Condition becomes true again -> reopened OPEN (2/1) with NEW occurrenceId!
    const r3 = reconcileBlockerTransitions({
      reviewId,
      existingBlockers: r2.allBlockersAfter,
      evaluatedConditions: [softCondition],
      createdAt: T2,
    });
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.openedRecords).toHaveLength(1);
    const open2 = must(r3.openedRecords[0]);
    expect(open2.occurrenceOrdinal).toBe(2);
    expect(open2.transitionOrdinal).toBe(1);
    expect(open2.occurrenceId).not.toBe(open1.occurrenceId);
    expect(open2.priorBlockerRecordIdOrNull).toBe(res1.blockerRecordId);
    expect(open2.supersedesOccurrenceIdOrNull).toBe(open1.occurrenceId);

    // Prior override from occurrence 1 CANNOT carry forward to reopened occurrence 2!
    const state3 = resolveActiveBlockerState(reviewId, r3.allBlockersAfter, [ovr1Res.override]);
    expect(state3.ok).toBe(true);
    if (!state3.ok) return;
    expect(state3.state.effectiveOverrides).toHaveLength(0);
    expect(state3.state.unoverriddenSoftBlockers).toHaveLength(1);
    expect(state3.state.hasUnresolvedBlockingConditions).toBe(true);

    // Attempting to submit an override targeting stale occurrence 1 is rejected with BLOCKER_NOT_OVERRIDABLE.
    const staleOvr = validateAndBuildBlockerOverride({
      reviewId,
      activeBlockerState: state3.state,
      blockerRecordId: open1.blockerRecordId,
      blockerOccurrenceId: open1.occurrenceId,
      expectedOpenBlockerRecordFingerprint: open1.recordFingerprint,
      blockerCode: "ADVISORY_ACQUISITION_WARNING",
      reasonCode: "OUT_OF_SCOPE_REMOVED",
      note: "Stale occurrence override attempt.",
      visiblePublicationNote: "Should be rejected.",
      authorizedByPrincipalId: `pri_${hex32("9")}`,
      delegationIdOrNull: null,
      baseReviewVersion: 2,
      baseBlockerSetVersion: 2,
      createdAt: T2,
    });
    expect(staleOvr.ok).toBe(false);
    if (!staleOvr.ok) expect(staleOvr.code).toBe("BLOCKER_NOT_OVERRIDABLE");

    // Non-contiguous chain (missing 1/2 record between 1/1 and 2/1) is rejected as PERSISTENCE_INTEGRITY_FAILED!
    const gapped = resolveActiveBlockerState(reviewId, [open1, open2], []);
    expect(gapped.ok).toBe(false);
    if (!gapped.ok) expect(gapped.code).toBe("PERSISTENCE_INTEGRITY_FAILED");

    // Hard blocker override is always rejected with BLOCKER_NOT_OVERRIDABLE.
    const hardOpenBase = {
      blockerRecordId: generateOpaqueId("blk_"),
      occurrenceId: generateOpaqueId("boc_"),
      reviewId,
      blockerCode: "UNSUPPORTED_MATERIAL_CLAIM" as const,
      subjectKey: "CAPABILITIES/capabilities/items[*].text",
      policyVersion: M06_BLOCKER_POLICY_VERSION,
      occurrenceOrdinal: 1,
      transitionOrdinal: 1 as const,
      priorBlockerRecordIdOrNull: null,
      supersedesOccurrenceIdOrNull: null,
      state: "OPEN" as const,
      conditionFingerprint: hex64("b"),
      createdAt: T0,
    };
    const hardOpen: ReviewBlockerV1 = {
      ...hardOpenBase,
      recordFingerprint: computeReviewBlockerFingerprint(hardOpenBase),
    };
    const hardState = resolveActiveBlockerState(reviewId, [hardOpen], []);
    expect(hardState.ok).toBe(true);
    if (!hardState.ok) return;
    const hardOverrideAttempt = validateAndBuildBlockerOverride({
      reviewId,
      activeBlockerState: hardState.state,
      blockerRecordId: hardOpen.blockerRecordId,
      blockerOccurrenceId: hardOpen.occurrenceId,
      expectedOpenBlockerRecordFingerprint: hardOpen.recordFingerprint,
      blockerCode: "UNSUPPORTED_MATERIAL_CLAIM",
      reasonCode: "EVIDENCE_INSUFFICIENT",
      note: "Trying to override hard blocker.",
      visiblePublicationNote: "Forbidden.",
      authorizedByPrincipalId: `pri_${hex32("9")}`,
      delegationIdOrNull: null,
      baseReviewVersion: 1,
      baseBlockerSetVersion: 1,
      createdAt: T1,
    });
    expect(hardOverrideAttempt.ok).toBe(false);
    if (!hardOverrideAttempt.ok) expect(hardOverrideAttempt.code).toBe("BLOCKER_NOT_OVERRIDABLE");
  }, 30_000);
});

// ============================================================================
// 4. M06EditorialServiceV1 — All 6 Commands, RBAC, Delegations, Capacity, Idempotency
// ============================================================================

describe("M06EditorialServiceV1 — 6 editorial commands, RBAC, delegation, capacity, OCC & 5-tuple idempotency", () => {
  it("runs OpenReview -> RecordFieldDecision -> AddReviewerNote -> EvaluateReview (READY_FOR_APPROVAL) -> reopen back to OPEN -> OverrideSoftBlocker -> RejectReview", async () => {
    const { closure, evidenceByKey } = buildRichValidM05Closure();
    const derived = deriveDraftFieldsFromClosure(closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    const harness = createEditorialHarness({ closures: [closure] });
    const admin = await harness.seedPrincipalWithSession({
      principalId: `pri_${hex32("1")}`,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
      mfaFresh: true,
    });
    const editor = await harness.seedPrincipalWithSession({
      principalId: `pri_${hex32("2")}`,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
      mfaFresh: true,
    });
    const techReviewer = await harness.seedPrincipalWithSession({
      principalId: `pri_${hex32("3")}`,
      role: "TECHNICAL_REVIEWER",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
      mfaFresh: true,
    });
    const viewer = await harness.seedPrincipalWithSession({
      principalId: `pri_${hex32("4")}`,
      role: "VIEWER",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });

    const openCmd = {
      schemaVersion: "M06_COMMAND_V1" as const,
      commandKind: "OpenReview" as const,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "open-review-1",
      draftRevisionId: closure.draftRevision.revisionId,
      expectedDraftRecordFingerprint: closure.draftRevision.recordFingerprint,
      expectedInputFingerprint: closure.inputFingerprint,
      expectedResourceIdentityId: "res_1",
      expectedResourceVersionIdentityId: "rvi_1",
      expectedSourceSnapshotId: "snap_1",
      expectedSourceRevision: SOURCE_REV,
      expectedResourceGuardVersionOrNull: null,
    };

    // VIEWER cannot open review.
    const viewerOpen = await harness.service.executeCommand(viewer.actorContext, openCmd);
    expect(viewerOpen.kind).toBe("REJECTED");
    if (viewerOpen.kind === "REJECTED") expect(viewerOpen.code).toBe("ROLE_NOT_AUTHORIZED");

    // EDITOR opens review.
    const opened = await harness.service.executeCommand(editor.actorContext, openCmd);
    expect(opened.kind).toBe("ACCEPTED");
    if (opened.kind !== "ACCEPTED") return;
    expect(opened.replayed).toBe(false);
    const reviewId = opened.objectId;

    // 5-tuple idempotency replay of OpenReview returns exact result with replayed: true.
    const replayedOpen = await harness.service.executeCommand(editor.actorContext, openCmd);
    expect(replayedOpen.kind).toBe("ACCEPTED");
    if (replayedOpen.kind === "ACCEPTED") {
      expect(replayedOpen.replayed).toBe(true);
      expect(replayedOpen.objectId).toBe(reviewId);
    }

    // Second distinct OpenReview on the same draftRevisionId is rejected with REVIEW_CONFLICT (<=1 nonterminal).
    const dupOpen = await harness.service.executeCommand(editor.actorContext, {
      ...openCmd,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "open-review-duplicate",
    });
    expect(dupOpen.kind).toBe("CONFLICT");
    if (dupOpen.kind === "CONFLICT") expect(dupOpen.code).toBe("REVIEW_CONFLICT");

    // TECHNICAL_REVIEWER denied on NONTECHNICAL field, allowed on TECHNICAL field!
    const techOnNontech = await harness.service.executeCommand(techReviewer.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "RecordFieldDecision",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "tech-nontech-1",
      reviewId,
      fieldKey: "IDENTITY/canonical_skill_name/items[*].text",
      decision: "ACCEPT",
      replacementOrNull: null,
      reasonCode: "SOURCE_CONFIRMED",
      noteOrNull: null,
      expectedReviewVersion: 1,
      expectedDecisionSetVersion: 1,
      expectedFieldVersion: 0,
    });
    expect(techOnNontech.kind).toBe("REJECTED");
    if (techOnNontech.kind === "REJECTED") expect(techOnNontech.code).toBe("ROLE_NOT_AUTHORIZED");

    // Free-text EDIT attempt rejected with EDIT_REQUIRES_NEW_CLAIM.
    const freeTextRes = await harness.service.executeCommand(editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "RecordFieldDecision",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "free-text-edit",
      reviewId,
      fieldKey: "CAPABILITIES/capabilities/items[*].text",
      decision: "EDIT",
      replacementOrNull: { text: "Rewritten prose with https://evil.example" },
      reasonCode: "COPY_CLARIFIED",
      noteOrNull: null,
      expectedReviewVersion: 1,
      expectedDecisionSetVersion: 1,
      expectedFieldVersion: 0,
    });
    expect(freeTextRes.kind).toBe("REJECTED");
    if (freeTextRes.kind === "REJECTED") expect(freeTextRes.code).toBe("EDIT_REQUIRES_NEW_CLAIM");

    // Record decisions on ALL material fields (nontechnical by EDITOR, technical by TECHNICAL_REVIEWER).
    // Hide optional `IDENTITY/categories/items[*].text` so we can later test soft override!
    let reviewVersion = 1;
    let decisionSetVersion = 1;
    for (const field of derived.fields) {
      const actorCtx =
        field.fieldClass === "NONTECHNICAL" ? editor.actorContext : techReviewer.actorContext;
      const decisionKind =
        field.fieldKey === "IDENTITY/categories/items[*].text" ? "HIDE" : "ACCEPT";
      const res = await harness.service.executeCommand(actorCtx, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RecordFieldDecision",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `decide-${field.fieldKey}`,
        reviewId,
        fieldKey: field.fieldKey,
        decision: decisionKind,
        replacementOrNull: null,
        reasonCode: decisionKind === "HIDE" ? "OUT_OF_SCOPE_REMOVED" : "SOURCE_CONFIRMED",
        noteOrNull: null,
        expectedReviewVersion: reviewVersion,
        expectedDecisionSetVersion: decisionSetVersion,
        expectedFieldVersion: 0,
      });
      expect(res.kind).toBe("ACCEPTED");
      if (res.kind !== "ACCEPTED") return;
      reviewVersion = must(res.versions.reviewVersionOrNull);
      decisionSetVersion = must(res.versions.decisionSetVersionOrNull);
    }

    // Add a reviewer note.
    const noteRes = await harness.service.executeCommand(editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "AddReviewerNote",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "note-1",
      reviewId,
      scopeFieldKeyOrNull: "IDENTITY/canonical_skill_name/items[*].text",
      scopeBlockerIdOrNull: null,
      body: "Verified skill name against repository manifest.",
      expectedReviewVersion: reviewVersion,
      expectedNoteSetVersion: 1,
    });
    expect(noteRes.kind).toBe("ACCEPTED");
    if (noteRes.kind !== "ACCEPTED") return;
    reviewVersion = must(noteRes.versions.reviewVersionOrNull);

    // EvaluateReview -> resolves initial INCOMPLETE_FIELD_DECISIONS blockers and transitions to READY_FOR_APPROVAL!
    const eval1 = await harness.service.executeCommand(editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "EvaluateReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "eval-1",
      reviewId,
      expectedReviewVersion: reviewVersion,
      expectedDecisionSetVersion: decisionSetVersion,
      expectedBlockerSetVersion: 1,
      expectedOverrideSetVersion: 1,
    });
    expect(eval1.kind).toBe("ACCEPTED");
    if (eval1.kind !== "ACCEPTED") return;
    reviewVersion = must(eval1.versions.reviewVersionOrNull);
    let blockerSetVersion = must(eval1.versions.blockerSetVersionOrNull);
    expect(harness.getState().reviews.get(reviewId)?.review.state).toBe("READY_FOR_APPROVAL");

    // Simulate nonmaterial excluded bytes becoming unavailable -> EvaluateReview opens soft blocker
    // and reverts review from READY_FOR_APPROVAL back to OPEN!
    harness.setEvidenceAvailability({
      unavailableEvidenceItemIds: [must(evidenceByKey.categories).id],
      unavailableDocumentIds: [],
    });
    const eval2 = await harness.service.executeCommand(editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "EvaluateReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "eval-2",
      reviewId,
      expectedReviewVersion: reviewVersion,
      expectedDecisionSetVersion: decisionSetVersion,
      expectedBlockerSetVersion: blockerSetVersion,
      expectedOverrideSetVersion: 1,
    });
    expect(eval2.kind).toBe("ACCEPTED");
    if (eval2.kind !== "ACCEPTED") return;
    reviewVersion = must(eval2.versions.reviewVersionOrNull);
    blockerSetVersion = must(eval2.versions.blockerSetVersionOrNull);
    expect(harness.getState().reviews.get(reviewId)?.review.state).toBe("OPEN");

    const openSoft = must(
      (harness.getState().blockers.get(reviewId) ?? []).find(
        (b) => b.blockerCode === "NONMATERIAL_SOURCE_BYTES_UNAVAILABLE" && b.state === "OPEN",
      ),
    );

    // TECHNICAL_REVIEWER without delegation is rejected with DELEGATION_REQUIRED.
    const overrideCmdBase = {
      schemaVersion: "M06_COMMAND_V1" as const,
      commandKind: "OverrideSoftBlocker" as const,
      reviewId,
      blockerRecordId: openSoft.blockerRecordId,
      blockerOccurrenceId: openSoft.occurrenceId,
      expectedOpenBlockerRecordFingerprint: openSoft.recordFingerprint,
      blockerCode: "NONMATERIAL_SOURCE_BYTES_UNAVAILABLE" as const,
      reasonCode: "OUT_OF_SCOPE_REMOVED" as const,
      note: "Categories field was hidden and bytes are unnecessary for retained assertions.",
      visiblePublicationNote: "Optional excluded categories bytes unavailable; field omitted.",
      expectedReviewVersion: reviewVersion,
      expectedBlockerSetVersion: blockerSetVersion,
      expectedOverrideSetVersion: 1,
    };
    const noDelRes = await harness.service.executeCommand(techReviewer.actorContext, {
      ...overrideCmdBase,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "ovr-no-del",
      delegationIdOrNull: null,
    });
    expect(noDelRes.kind).toBe("REJECTED");
    if (noDelRes.kind === "REJECTED") expect(noDelRes.code).toBe("DELEGATION_REQUIRED");

    // Grant one-use SOFT_BLOCKER_OVERRIDE_DELEGATION from global ADMIN to TECHNICAL_REVIEWER.
    const delegation = harness.grantSoftBlockerDelegation({
      targetPrincipalId: techReviewer.principal.principalId,
      grantedByPrincipalId: admin.principal.principalId,
      resourceIdentityId: "res_1",
      reviewId,
      blockerCode: "NONMATERIAL_SOURCE_BYTES_UNAVAILABLE",
    });

    const delegatedOvrCmd = {
      ...overrideCmdBase,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "ovr-with-del-1",
      delegationIdOrNull: delegation.delegationId,
    };
    const ovrAccepted = await harness.service.executeCommand(
      techReviewer.actorContext,
      delegatedOvrCmd,
    );
    expect(ovrAccepted.kind).toBe("ACCEPTED");
    if (ovrAccepted.kind !== "ACCEPTED") return;
    reviewVersion = must(ovrAccepted.versions.reviewVersionOrNull);
    const overrideSetVersion = must(ovrAccepted.versions.overrideSetVersionOrNull);

    // Verify delegation was consumed atomically and PRINCIPAL + RESOURCE audit chains are valid!
    const principalChain = await harness
      .getAuditStore()
      .readChain("PRINCIPAL", techReviewer.principal.principalId);
    const principalHead = must(
      await harness.getAuditStore().readHead(null, "PRINCIPAL", techReviewer.principal.principalId),
    );
    expect(principalChain.some((e) => e.eventType === "DELEGATION_CONSUMED")).toBe(true);
    const resourceChain = await harness.getAuditStore().readChain("RESOURCE", "res_1");
    const resourceHead = must(await harness.getAuditStore().readHead(null, "RESOURCE", "res_1"));
    expect(resourceChain.some((e) => e.eventType === "BLOCKER_SOFT_OVERRIDE_RECORDED")).toBe(true);
    expect(
      verifyAuditChainV1(
        "PRINCIPAL",
        techReviewer.principal.principalId,
        principalHead,
        principalChain,
      ).valid,
    ).toBe(true);
    expect(verifyAuditChainV1("RESOURCE", "res_1", resourceHead, resourceChain).valid).toBe(true);

    // Exact replay of delegated override succeeds (crash-after-commit recovery),
    // while a NEW command trying to reuse the consumed one-use delegation is denied!
    const replayDelegatedOvr = await harness.service.executeCommand(
      techReviewer.actorContext,
      delegatedOvrCmd,
    );
    expect(replayDelegatedOvr.kind).toBe("ACCEPTED");
    if (replayDelegatedOvr.kind === "ACCEPTED") expect(replayDelegatedOvr.replayed).toBe(true);

    const reuseConsumedDel = await harness.service.executeCommand(techReviewer.actorContext, {
      ...overrideCmdBase,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "ovr-reuse-consumed-del",
      delegationIdOrNull: delegation.delegationId,
      expectedReviewVersion: reviewVersion,
      expectedOverrideSetVersion: overrideSetVersion,
    });
    expect(reuseConsumedDel.kind).toBe("REJECTED");
    if (reuseConsumedDel.kind === "REJECTED") {
      expect(reuseConsumedDel.code).toBe("DELEGATION_REQUIRED");
    }

    // Re-evaluate with valid override -> transitions back to READY_FOR_APPROVAL!
    const eval3 = await harness.service.executeCommand(editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "EvaluateReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "eval-3",
      reviewId,
      expectedReviewVersion: reviewVersion,
      expectedDecisionSetVersion: decisionSetVersion,
      expectedBlockerSetVersion: blockerSetVersion,
      expectedOverrideSetVersion: overrideSetVersion,
    });
    expect(eval3.kind).toBe("ACCEPTED");
    if (eval3.kind !== "ACCEPTED") return;
    reviewVersion = must(eval3.versions.reviewVersionOrNull);
    expect(harness.getState().reviews.get(reviewId)?.review.state).toBe("READY_FOR_APPROVAL");

    // RejectReview transitions to terminal REJECTED; subsequent mutation returns STATE_NOT_AUTHORIZED.
    const rejectCmd = {
      schemaVersion: "M06_COMMAND_V1" as const,
      commandKind: "RejectReview" as const,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "reject-1",
      reviewId,
      reasonCode: "REVIEW_REJECTED" as const,
      noteOrNull: "Closing review after test walkthrough.",
      expectedReviewVersion: reviewVersion,
    };
    const rejected = await harness.service.executeCommand(editor.actorContext, rejectCmd);
    expect(rejected.kind).toBe("ACCEPTED");
    expect(harness.getState().reviews.get(reviewId)?.review.state).toBe("REJECTED");

    // Replay of RejectReview after terminal transition still returns replayed: true!
    const replayedReject = await harness.service.executeCommand(editor.actorContext, rejectCmd);
    expect(replayedReject.kind).toBe("ACCEPTED");
    if (replayedReject.kind === "ACCEPTED") expect(replayedReject.replayed).toBe(true);

    // New mutation on terminal REJECTED review is rejected with STATE_NOT_AUTHORIZED.
    const afterReject = await harness.service.executeCommand(editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "AddReviewerNote",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "note-after-reject",
      reviewId,
      scopeFieldKeyOrNull: null,
      scopeBlockerIdOrNull: null,
      body: "Too late note.",
      expectedReviewVersion: reviewVersion + 1,
      expectedNoteSetVersion: 2,
    });
    expect(afterReject.kind).toBe("REJECTED");
    if (afterReject.kind === "REJECTED") expect(afterReject.code).toBe("STATE_NOT_AUTHORIZED");
  }, 30_000);

  it("enforces MFA freshness on OverrideSoftBlocker, hard blocker rejection, and ≤1 READY_FOR_APPROVAL per resourceVersionIdentityId", async () => {
    const closure1 = buildRichValidM05Closure({ regenerationToken: "r-1" }).closure;
    const closure2 = buildRichValidM05Closure({ regenerationToken: "r-2" }).closure;
    const derived1 = deriveDraftFieldsFromClosure(closure1);
    const derived2 = deriveDraftFieldsFromClosure(closure2);
    expect(derived1.ok && derived2.ok).toBe(true);
    if (!derived1.ok || !derived2.ok) return;

    const harness = createEditorialHarness({ closures: [closure1, closure2] });
    const adminNoMfa = await harness.seedPrincipalWithSession({
      principalId: `pri_${hex32("1")}`,
      role: "ADMIN",
      scopeKind: "GLOBAL",
      resourceIdentityIdOrNull: null,
      mfaFresh: false,
    });

    const open1 = await harness.service.executeCommand(adminNoMfa.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "open-1",
      draftRevisionId: closure1.draftRevision.revisionId,
      expectedDraftRecordFingerprint: closure1.draftRevision.recordFingerprint,
      expectedInputFingerprint: closure1.inputFingerprint,
      expectedResourceIdentityId: "res_1",
      expectedResourceVersionIdentityId: "rvi_1",
      expectedSourceSnapshotId: "snap_1",
      expectedSourceRevision: SOURCE_REV,
      expectedResourceGuardVersionOrNull: null,
    });
    expect(open1.kind).toBe("ACCEPTED");
    if (open1.kind !== "ACCEPTED") return;
    const rev1 = open1.objectId;

    // Hard blocker override rejected with BLOCKER_NOT_OVERRIDABLE.
    const hardAttempt = await harness.service.executeCommand(adminNoMfa.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OverrideSoftBlocker",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "hard-ovr",
      reviewId: rev1,
      blockerRecordId: generateOpaqueId("blk_"),
      blockerOccurrenceId: generateOpaqueId("boc_"),
      expectedOpenBlockerRecordFingerprint: hex64("1"),
      blockerCode: "UNSUPPORTED_MATERIAL_CLAIM",
      reasonCode: "EVIDENCE_INSUFFICIENT",
      note: "Attempt hard override",
      visiblePublicationNote: "Attempt hard override",
      delegationIdOrNull: null,
      expectedReviewVersion: 1,
      expectedBlockerSetVersion: 1,
      expectedOverrideSetVersion: 1,
    });
    expect(hardAttempt.kind).toBe("REJECTED");
    if (hardAttempt.kind === "REJECTED") expect(hardAttempt.code).toBe("BLOCKER_NOT_OVERRIDABLE");

    // Soft blocker override without fresh MFA rejected with MFA_ASSURANCE_REQUIRED.
    const noMfaSoft = await harness.service.executeCommand(adminNoMfa.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OverrideSoftBlocker",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "soft-ovr-nomfa",
      reviewId: rev1,
      blockerRecordId: generateOpaqueId("blk_"),
      blockerOccurrenceId: generateOpaqueId("boc_"),
      expectedOpenBlockerRecordFingerprint: hex64("1"),
      blockerCode: "ADVISORY_ACQUISITION_WARNING",
      reasonCode: "OUT_OF_SCOPE_REMOVED",
      note: "No MFA",
      visiblePublicationNote: "No MFA",
      delegationIdOrNull: null,
      expectedReviewVersion: 1,
      expectedBlockerSetVersion: 1,
      expectedOverrideSetVersion: 1,
    });
    expect(noMfaSoft.kind).toBe("REJECTED");
    if (noMfaSoft.kind === "REJECTED") expect(noMfaSoft.code).toBe("MFA_ASSURANCE_REQUIRED");

    // Open second review for same resourceVersionIdentityId (different draftRevisionId) and accept all fields on both.
    const open2 = await harness.service.executeCommand(adminNoMfa.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "open-2",
      draftRevisionId: closure2.draftRevision.revisionId,
      expectedDraftRecordFingerprint: closure2.draftRevision.recordFingerprint,
      expectedInputFingerprint: closure2.inputFingerprint,
      expectedResourceIdentityId: "res_1",
      expectedResourceVersionIdentityId: "rvi_1",
      expectedSourceSnapshotId: "snap_1",
      expectedSourceRevision: SOURCE_REV,
      expectedResourceGuardVersionOrNull: null,
    });
    expect(open2.kind).toBe("ACCEPTED");
    if (open2.kind !== "ACCEPTED") return;
    const rev2 = open2.objectId;

    const acceptAll = async (revId: string, fields: readonly DraftFieldV1[]) => {
      let rv = 1;
      let dv = 1;
      for (const f of fields) {
        const res = await harness.service.executeCommand(adminNoMfa.actorContext, {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "RecordFieldDecision",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `${revId}:${f.fieldKey}`,
          reviewId: revId,
          fieldKey: f.fieldKey,
          decision: "ACCEPT",
          replacementOrNull: null,
          reasonCode: "SOURCE_CONFIRMED",
          noteOrNull: null,
          expectedReviewVersion: rv,
          expectedDecisionSetVersion: dv,
          expectedFieldVersion: 0,
        });
        expect(res.kind).toBe("ACCEPTED");
        if (res.kind !== "ACCEPTED") throw new Error("unexpected");
        rv = must(res.versions.reviewVersionOrNull);
        dv = must(res.versions.decisionSetVersionOrNull);
      }
      return { rv, dv };
    };

    const v1 = await acceptAll(rev1, derived1.fields);
    const v2 = await acceptAll(rev2, derived2.fields);

    const ready1 = await harness.service.executeCommand(adminNoMfa.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "EvaluateReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "eval-ready-1",
      reviewId: rev1,
      expectedReviewVersion: v1.rv,
      expectedDecisionSetVersion: v1.dv,
      expectedBlockerSetVersion: 1,
      expectedOverrideSetVersion: 1,
    });
    expect(ready1.kind).toBe("ACCEPTED");

    // Second review on same resourceVersionIdentityId cannot also become READY_FOR_APPROVAL!
    const ready2 = await harness.service.executeCommand(adminNoMfa.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "EvaluateReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "eval-ready-2",
      reviewId: rev2,
      expectedReviewVersion: v2.rv,
      expectedDecisionSetVersion: v2.dv,
      expectedBlockerSetVersion: 1,
      expectedOverrideSetVersion: 1,
    });
    expect(ready2.kind).toBe("CONFLICT");
    if (ready2.kind === "CONFLICT") expect(ready2.code).toBe("REVIEW_CONFLICT");
  }, 30_000);

  it("enforces capacity bounds (1024 decisions, 256 notes), 5-tuple idempotency re-auth before replay, key reuse conflict, and audit rollback", async () => {
    const { closure } = buildRichValidM05Closure();
    const derived = deriveDraftFieldsFromClosure(closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    const harness = createEditorialHarness({ closures: [closure] });
    const editor = await harness.seedPrincipalWithSession({
      principalId: `pri_${hex32("2")}`,
      role: "EDITOR",
      scopeKind: "RESOURCE",
      resourceIdentityIdOrNull: "res_1",
    });

    const openCmd = {
      schemaVersion: "M06_COMMAND_V1" as const,
      commandKind: "OpenReview" as const,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "cap-open",
      draftRevisionId: closure.draftRevision.revisionId,
      expectedDraftRecordFingerprint: closure.draftRevision.recordFingerprint,
      expectedInputFingerprint: closure.inputFingerprint,
      expectedResourceIdentityId: "res_1",
      expectedResourceVersionIdentityId: "rvi_1",
      expectedSourceSnapshotId: "snap_1",
      expectedSourceRevision: SOURCE_REV,
      expectedResourceGuardVersionOrNull: null,
    };
    const opened = await harness.service.executeCommand(editor.actorContext, openCmd);
    expect(opened.kind).toBe("ACCEPTED");
    if (opened.kind !== "ACCEPTED") return;
    const reviewId = opened.objectId;

    // Different canonical request bytes under same 5-tuple -> IDEMPOTENCY_KEY_REUSED.
    const reusedKey = await harness.service.executeCommand(editor.actorContext, {
      ...openCmd,
      requestId: generateOpaqueId("req_"),
    });
    expect(reusedKey.kind).toBe("CONFLICT");
    if (reusedKey.kind === "CONFLICT") expect(reusedKey.code).toBe("IDEMPOTENCY_KEY_REUSED");

    // Audit failure rolls back mutation and returns AUDIT_UNAVAILABLE.
    harness.setFailAudit(true);
    const failedAuditNote = await harness.service.executeCommand(editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "AddReviewerNote",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "audit-fail-note",
      reviewId,
      scopeFieldKeyOrNull: null,
      scopeBlockerIdOrNull: null,
      body: "Note that must roll back when audit fails.",
      expectedReviewVersion: 1,
      expectedNoteSetVersion: 1,
    });
    expect(failedAuditNote.kind).toBe("FAILED");
    if (failedAuditNote.kind === "FAILED") expect(failedAuditNote.code).toBe("AUDIT_UNAVAILABLE");
    expect(harness.getState().notes.get(reviewId) ?? []).toHaveLength(0);
    expect(harness.getState().reviews.get(reviewId)?.review.recordVersion).toBe(1);
    harness.setFailAudit(false);

    // Capacity bound: seed 256 notes -> 257th returns CAPACITY_EXCEEDED before write.
    const noteList: ReviewerNoteV1[] = [];
    for (let i = 0; i < M06_LIMITS.maxNotesPerReview; i += 1) {
      noteList.push({
        schemaVersion: "M06_REVIEWER_NOTE_V1",
        noteId: generateOpaqueId("not_"),
        reviewId,
        scopeFieldKeyOrNull: null,
        scopeBlockerIdOrNull: null,
        body: `Note ${String(i)}`,
        authorPrincipalId: editor.principal.principalId,
        baseReviewVersion: 1,
        createdAt: T1,
        recordFingerprint: hex64("1"),
      });
    }
    harness.getState().notes.set(reviewId, noteList);
    const overNotes = await harness.service.executeCommand(editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "AddReviewerNote",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "note-over-256",
      reviewId,
      scopeFieldKeyOrNull: null,
      scopeBlockerIdOrNull: null,
      body: "One over limit.",
      expectedReviewVersion: 1,
      expectedNoteSetVersion: 1,
    });
    expect(overNotes.kind).toBe("FAILED");
    if (overNotes.kind === "FAILED") expect(overNotes.code).toBe("CAPACITY_EXCEEDED");

    // Capacity bound: seed 1024 decisions -> 1025th returns CAPACITY_EXCEEDED before write.
    const capField = must(derived.fieldByKey.get("CAPABILITIES/capabilities/items[*].text"));
    const decisionList: FieldReviewDecisionV1[] = [];
    let prior: FieldReviewDecisionV1 | null = null;
    for (let i = 0; i < M06_LIMITS.maxDecisionsPerReview; i += 1) {
      const built = buildNextFieldDecision({
        reviewId,
        field: capField,
        priorDecisionOrNull: prior,
        expectedFieldVersion: i,
        decision: "ACCEPT",
        replacementOrNull: null,
        reasonCode: "SOURCE_CONFIRMED",
        noteOrNull: null,
        reviewerId: editor.principal.principalId,
        baseReviewVersion: 1,
        decidedAt: T1,
      });
      if (built.ok) {
        decisionList.push(built.record);
        prior = built.record;
      }
    }
    harness.getState().decisions.set(reviewId, decisionList);
    const overDecisions = await harness.service.executeCommand(editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "RecordFieldDecision",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "decision-over-1024",
      reviewId,
      fieldKey: capField.fieldKey,
      decision: "ACCEPT",
      replacementOrNull: null,
      reasonCode: "SOURCE_CONFIRMED",
      noteOrNull: null,
      expectedReviewVersion: 1,
      expectedDecisionSetVersion: 1,
      expectedFieldVersion: M06_LIMITS.maxDecisionsPerReview,
    });
    expect(overDecisions.kind).toBe("FAILED");
    if (overDecisions.kind === "FAILED") expect(overDecisions.code).toBe("CAPACITY_EXCEEDED");

    // Revoking the editor's session MUST deny replay of an already-accepted command BEFORE returning stored result (§7)!
    const storedSession = must(harness.getState().sessions.get(editor.session.sessionId));
    harness.getState().sessions.set(editor.session.sessionId, {
      ...storedSession,
      revokedAtOrNull: T2,
      revokedReasonOrNull: "LOGOUT",
      sessionVersion: storedSession.sessionVersion + 1,
    });
    const replayAfterRevoke = await harness.service.executeCommand(editor.actorContext, openCmd);
    expect(replayAfterRevoke.kind).toBe("REJECTED");
    if (replayAfterRevoke.kind === "REJECTED")
      expect(replayAfterRevoke.code).toBe("SESSION_REVOKED");
  }, 30_000);
});
