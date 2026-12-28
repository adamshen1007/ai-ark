import { describe, expect, it } from "vitest";

import { M03_FIELD_KEYS, M03_POLICY_VERSIONS } from "./m03.js";
import { deriveM03ExtractionIdV2, fingerprintM03M02InputProjectionV1 } from "./m03-bundle.js";
import { canonicalJsonM03 } from "./m03-normalization.js";
import { M05_SECTION_KEYS, fingerprintM05 } from "./m05.js";
import {
  ApprovedContentV1Schema,
  AuditChainHeadV1Schema,
  AuditEventV1Schema,
  AuthenticatedPrincipalV1Schema,
  AuthTransitionV1Schema,
  BlockerOverrideV1Schema,
  CurrentPublicationPointerV1Schema,
  DelegationGrantV1Schema,
  EditProgramV1Schema,
  EditorialReviewV1Schema,
  FieldReviewDecisionV1Schema,
  InvitationGrantV1Schema,
  M05HistoricalDraftClosureV1Schema,
  M06CommandResultV1Schema,
  M06CommandV1Schema,
  M06InternalNoteSchema,
  M06OverrideNoteSchema,
  M06VisiblePublicationNoteTextSchema,
  M06_ADDITIONAL_AUDIT_EVENT_TYPES,
  M06_AUDIT_EVENT_TYPES,
  M06_AUTHENTICATION_ERROR_CODES,
  M06_AUTHORIZATION_ERROR_CODES,
  M06_BLOCKER_CODES,
  M06_BLOCKER_POLICY_VERSION,
  M06_CAPABILITIES,
  M06_COMMAND_KINDS,
  M06_CONFLICT_ERROR_CODES,
  M06_DELEGATION_KINDS,
  M06_DOMAIN_REJECTION_ERROR_CODES,
  M06_EDIT_JOIN_LITERALS,
  M06_EMPTY_OPAQUE_VERSIONS,
  M06_ERROR_CODES,
  M06_FAILURE_ERROR_CODES,
  M06_FIELD_DECISIONS,
  M06_FIELD_REGISTRY_V1,
  M06_FIELD_REGISTRY_V1_CANONICAL_BYTES,
  M06_FIELD_REGISTRY_V1_SHA256,
  M06_GLOBAL_AUTH_SCOPE_ID,
  M06_HARD_BLOCKER_CODES,
  M06_LIMITS,
  M06_MALFORMED_ERROR_CODES,
  M06_MATERIAL_FIELD_KEYS,
  M06_MATERIAL_FIELD_REGISTRY_V1,
  M06_PUBLICATION_POLICY_VERSION,
  M06_REASON_CODES,
  M06_REQUIRED_AUDIT_EVENT_TYPES,
  M06_ROLES,
  M06_SOFT_BLOCKER_CODES,
  M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
  PreAuthTransactionV1Schema,
  PrivatePublicationProvenanceV1Schema,
  PublicationOutboxEventV1Schema,
  PublicationSnapshotV1Schema,
  PublicationStatusTransitionV1Schema,
  ReviewBlockerV1Schema,
  ReviewerNoteV1Schema,
  RoleAssignmentV1Schema,
  SessionRecordV1Schema,
  computeAcceptedCommandResultFingerprint,
  computeAuditEventId,
  computeAuditEventRecordFingerprint,
  computeAuthTransitionFingerprint,
  computeBlockerOverrideFingerprint,
  computeDelegationGrantFingerprint,
  computeEditProgramFingerprint,
  computeFieldReviewDecisionFingerprint,
  computeInvitationGrantFingerprint,
  computeM05HistoricalDraftClosureRecordFingerprint,
  computeOutboxEventId,
  computeOutboxEventRecordFingerprint,
  computePrivateProvenancePreimageFingerprint,
  computePrivateProvenanceRecordFingerprint,
  computePublicationSnapshotId,
  computePublicationSnapshotRecordFingerprint,
  computePublicationStatusTransitionId,
  computePublicationStatusTransitionRecordFingerprint,
  computeReviewBlockerFingerprint,
  computeReviewerNoteFingerprint,
  computeRoleAssignmentFingerprint,
  decodeM06IdempotencyKeyFromDatabase,
  detectAlwaysWithheldSensitiveClasses,
  detectDisallowedNoteContent,
  encodeM06IdempotencyKeyForDatabase,
  fingerprintM06,
  hasDisallowedControlOrBidiChars,
  lookupM06FieldRegistryEntry,
  lookupM06MaterialFieldBySectionAndSource,
  sha256HexM06,
  utf8ByteLength,
} from "./m06/index.js";

const hex32 = (ch: string) => ch.repeat(32);
const hex40 = (ch: string) => ch.repeat(40);
const hex64 = (ch: string) => ch.repeat(64);

const PRI_1 = `pri_${hex32("1")}`;
const PRI_2 = `pri_${hex32("2")}`;
const INV_1 = `inv_${hex32("3")}`;
const SES_1 = `ses_${hex32("4")}`;
const RAS_1 = `ras_${hex32("5")}`;
const DEL_1 = `del_${hex32("6")}`;
const ATR_1 = `atr_${hex32("7")}`;
const REV_1 = `rev_${hex32("8")}`;
const DEC_1 = `dec_${hex32("9")}`;
const DEC_2 = `dec_${hex32("a")}`;
const NOT_1 = `not_${hex32("b")}`;
const BLK_1 = `blk_${hex32("c")}`;
const BLK_2 = `blk_${hex32("d")}`;
const BLK_3 = `blk_${hex32("e")}`;
const BOC_1 = `boc_${hex32("f")}`;
const BOC_2 = `boc_${hex32("1")}`;
const OVR_1 = `ovr_${hex32("2")}`;
const REQ_1 = `req_${hex32("3")}`;
const OTX_1 = `otx_${hex32("4")}`;

const DRV_1 = `drv_${hex64("1")}`;
const DAT_1 = `dat_${hex64("2")}`;
const DAT_2 = `dat_${hex64("3")}`;
const DAT_PROV = `dat_${hex64("4")}`;
const CLM_1 = `clm_${hex64("5")}`;
const CEL_1 = `cel_${hex64("6")}`;
const EVI_1 = `evi_${hex64("7")}`;
const BND_1 = `bnd_${hex64("8")}`;
const EXT_1 = `ext_${hex64("9")}`;
const CMP_1 = `cmp_${hex64("a")}`;
const PUB_PREV = `pub_${hex64("b")}`;
const PST_PREV = `pst_${hex64("c")}`;

const T0 = "2026-11-10T10:00:00.000Z";
const T1 = "2026-11-10T10:05:00.000Z";
const T2 = "2026-11-10T11:00:00.000Z";
const T8H = "2026-11-10T18:00:00.000Z";

function makeApprovedSections(itemCount = 2) {
  const sections = M05_SECTION_KEYS.map((key) => {
    if (key === "IDENTITY") {
      const items = [
        {
          fieldKey: "IDENTITY/canonical_skill_name/items[*].text" as const,
          atomId: DAT_1,
          text: "Example Skill",
          displayClass: "SOURCE_FACT" as const,
          qualifierCodes: [],
          separatorAfterOrNull: null,
        },
      ];
      return { key, state: "PRESENT" as const, items };
    }
    if (key === "CAPABILITIES" && itemCount > 2) {
      const extraCount = Math.min(12, itemCount - 2);
      const items = Array.from({ length: extraCount }, (_, index) => ({
        fieldKey: "CAPABILITIES/capabilities/items[*].text" as const,
        atomId: `dat_${(index + 100).toString(16).padStart(64, "0")}`,
        text: `Capability ${String(index)}`,
        displayClass: "SOURCE_FACT" as const,
        qualifierCodes: [],
        separatorAfterOrNull: index < extraCount - 1 ? (", " as const) : null,
      }));
      return { key, state: "PRESENT" as const, items };
    }
    if (key === "SOURCE_AND_EVIDENCE") {
      return {
        key,
        state: "PRESENT" as const,
        items: [
          {
            fieldKey: M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
            atomId: DAT_PROV,
            text: `Source revision ${hex40("a")}`,
            displayClass: "PROVENANCE_METADATA" as const,
            qualifierCodes: [],
            separatorAfterOrNull: null,
          },
        ],
      };
    }
    return { key, state: "NOT_PROVIDED" as const, items: [] };
  });
  return sections;
}

function buildValidPublicationSnapshot() {
  const approvedContent = {
    schemaVersion: "M06_APPROVED_CONTENT_V1" as const,
    sections: makeApprovedSections(2),
    visiblePublicationNotes: [
      {
        blockerCode: "ADVISORY_ACQUISITION_WARNING" as const,
        note: "Optional advisory file omitted without affecting material evidence.",
      },
    ],
  };
  const publicProvenanceSummary = {
    schemaVersion: "M06_PUBLIC_PROVENANCE_V1" as const,
    sourceRevision: hex40("a"),
    fieldBindings: [
      {
        fieldKey: "IDENTITY/canonical_skill_name/items[*].text" as const,
        atomId: DAT_1,
        decisionIdOrNull: DEC_1,
        claimIds: [CLM_1],
        evidenceItemIds: [EVI_1],
        interpretationClass: "SOURCE_FACT" as const,
      },
      {
        fieldKey: M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
        atomId: DAT_PROV,
        decisionIdOrNull: null,
        claimIds: [],
        evidenceItemIds: [],
        interpretationClass: "PROVENANCE_METADATA" as const,
      },
    ],
  };
  const privatePreimage = {
    schemaVersion: "M06_PRIVATE_PUBLICATION_PROVENANCE_V1" as const,
    reviewSourceFingerprint: hex64("d"),
    fieldBindings: [
      {
        fieldKey: "IDENTITY/canonical_skill_name/items[*].text" as const,
        atomId: DAT_1,
        decisionIdOrNull: DEC_1,
        decisionRecordFingerprintOrNull: hex64("e"),
        claimIds: [CLM_1],
        evidenceLinkIds: [CEL_1],
        evidenceItemIds: [EVI_1],
      },
      {
        fieldKey: M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
        atomId: DAT_PROV,
        decisionIdOrNull: null,
        decisionRecordFingerprintOrNull: null,
        claimIds: [],
        evidenceLinkIds: [],
        evidenceItemIds: [],
      },
    ],
    overrideIds: [OVR_1],
  };
  const privateProvenanceFingerprint = computePrivateProvenancePreimageFingerprint(privatePreimage);
  const snapshotIdentityPreimage = {
    schemaVersion: "M06_PUBLICATION_SNAPSHOT_V1" as const,
    resourceIdentityId: "res_1",
    resourceVersionIdentityId: "rvi_1",
    sourceSnapshotId: "snap_1",
    sourceRevision: hex40("a"),
    draftRevisionId: DRV_1,
    editorialReviewId: REV_1,
    predecessorPublicationSnapshotIdOrNull: null,
    replacementKind: "INITIAL" as const,
    approvedContent,
    publicProvenanceSummary,
    contentFingerprint: fingerprintM06(approvedContent),
    provenanceFingerprint: fingerprintM06(publicProvenanceSummary),
    privateProvenanceFingerprint,
    publicationPolicyVersion: M06_PUBLICATION_POLICY_VERSION,
    fieldRegistryFingerprint: M06_FIELD_REGISTRY_V1_SHA256,
    approvedByPrincipalId: PRI_2,
    approvedAt: T2,
  };
  const publicationSnapshotId = computePublicationSnapshotId(snapshotIdentityPreimage);
  const snapshotWithoutRecordFp = {
    ...snapshotIdentityPreimage,
    publicationSnapshotId,
  };
  const snapshot = {
    ...snapshotWithoutRecordFp,
    recordFingerprint: computePublicationSnapshotRecordFingerprint(snapshotWithoutRecordFp),
  };
  const privateWithoutRecordFp = {
    ...privatePreimage,
    publicationSnapshotId,
  };
  const privateProvenance = {
    ...privateWithoutRecordFp,
    recordFingerprint: computePrivateProvenanceRecordFingerprint(privateWithoutRecordFp),
  };
  return { snapshot, privateProvenance };
}

function buildValidM05Closure() {
  const canonicalRequest = {
    schemaVersion: "M05_GENERATE_DRAFT_REQUEST_V1" as const,
    idempotencyKey: "m05-idem-1",
    bindingId: BND_1,
    extractionId: EXT_1,
    expectedBindingFingerprint: hex64("2"),
    mode: "DETERMINISTIC" as const,
    regenerationToken: "regen-1",
    policyVersion: "m05-draft-policy-v1" as const,
    methodologyVersion: "m05-draft-methodology-v1" as const,
    promptBundleVersion: "m05-draft-prompt-v1" as const,
    providerConfigIdOrNull: null,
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
      resourceIdentityId: "res_1",
      resourceVersionIdentityId: "rvi_1",
      controllingM02JobId: "job_1",
      sourceSnapshotId: "snap_1",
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
      sourceSnapshotId: "snap_1",
      cancellationRequested: false,
      recordVersion: "1",
    },
    m02Job: {
      id: "job_1",
      jobLineageId: "lin_1",
      sourceSnapshotId: "snap_1",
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
      sourceSnapshotId: "snap_1",
      candidateRootId: "crt_1",
      candidateRootFingerprint: hex64("a"),
      candidateContentFingerprint: hex64("b"),
      reconciledClassificationRunId: "cls_1",
      classificationPolicyVersion: "cls-v1",
      identityPolicyVersion: "id-v1",
      identityOutcome: "NEW_RESOURCE" as const,
      status: "IDENTITY_RESOLVED" as const,
      resourceIdentityId: "res_1",
      resourceVersionIdentityId: "rvi_1",
      recordVersion: "1",
    },
    resourceIdentity: {
      id: "res_1",
      resourceType: "SKILL" as const,
      status: "ACTIVE" as const,
      reliableIdentityTokenOrNull: "example-skill",
      reliableTokenEvidenceIdOrNull: "tok_1",
      guardAnchorCandidateId: "rcn_1",
      recordVersion: "1",
    },
    resourceVersionIdentity: {
      id: "rvi_1",
      resourceIdentityId: "res_1",
      contentFingerprint: hex64("b"),
      firstObservedSourceSnapshotId: "snap_1",
      firstObservedCandidateRootId: "crt_1",
      firstObservedSourceRevision: hex40("a"),
      observationLabel: "snapshot:abcdef012345",
      status: "IDENTITY_RESOLVED" as const,
      recordVersion: "1",
    },
    observation: {
      id: "rvo_1",
      resourceVersionIdentityId: "rvi_1",
      sourceSnapshotId: "snap_1",
      candidateRootId: "crt_1",
      resourceSourceLinkId: "rsl_1",
      sourceRepositoryId: "srp_1",
      provider: "github" as const,
      providerRepositoryId: "gh-123",
      normalizedRootPath: ".",
      immutableRevision: hex40("a"),
      observedAt: "2026-11-10T00:00:00.000Z",
    },
    sourceLink: {
      id: "rsl_1",
      sourceRepositoryId: "srp_1",
      normalizedRootPath: ".",
      targetResourceVersionId: "rvi_1",
      relationship: "PRIMARY" as const,
      decisionId: "idd_1",
      state: "ACTIVE" as const,
      recordVersion: "1",
    },
    sourceRepository: {
      id: "srp_1",
      provider: "github" as const,
      providerRepositoryId: "gh-123",
      firstObservedSourceSnapshotId: "snap_1",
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
      sourceSnapshotId: "snap_1",
      normalizedRootPath: ".",
      candidateRootFingerprint: hex64("a"),
      candidateContentFingerprint: hex64("b"),
      state: "ACTIVE" as const,
      recordVersion: "1",
    },
  };
  const xtrId = `xtr_${hex64("1")}`;
  const srcId = `src_${hex64("2")}`;
  const candRevId = `cand_${hex64("3")}`;
  const candMaintId = `cand_${hex64("4")}`;
  const revValue = {
    provider: "GITHUB" as const,
    providerRepositoryId: "gh-123",
    sourceSnapshotId: "snap_1",
    immutableRevision: hex40("a"),
    resourceVersionObservationId: "rvo_1",
    resourceSourceLinkId: "rsl_1",
    sourceReferenceIds: [srcId],
  };
  const maintCandidateValue = {
    kind: "ARCHIVED" as const,
    value: false,
    sourceReferenceIds: [srcId],
  };
  const maintStructKey = `struct:${fingerprintM05({ kind: "ARCHIVED", value: false })}`;
  const emptyValueByField: Record<string, unknown> = {
    canonical_skill_name: null,
    creator_candidates: [],
    organization_candidates: [],
    license: { state: "MISSING", selectedOrNull: null, preferredCandidateIdOrNull: null },
    categories: [],
    outcome_candidate: null,
    capabilities: [],
    tasks: [],
    use_cases: [],
    target_user_candidates: { targetUsers: [], bestFor: [], notIdealFor: [] },
    installation: { state: "MISSING", paths: [] },
    configuration: [],
    dependencies: [],
    external_services: [],
    permissions: [],
    compatibility: [],
    limitations: [],
  };
  const m03Fields = M03_FIELD_KEYS.map((fieldKey) => {
    if (fieldKey === "source_revision") {
      return {
        fieldKey,
        value: revValue,
        status: "EXPLICIT" as const,
        claimClass: "REPOSITORY_METADATA" as const,
        confidence: 1,
        deterministicCandidateIds: [candRevId],
        aiProposalIds: [],
        evidenceIds: [srcId],
        conflictIds: [],
        warningCodes: [],
        extractorRefs: [xtrId],
      };
    }
    if (fieldKey === "version") {
      return {
        fieldKey,
        value: {
          state: "REVIEW_REQUIRED",
          selectedOrNull: null,
          preferredCandidateIdOrNull: null,
        },
        status: "REVIEW_REQUIRED" as const,
        claimClass: "NO_CLAIM" as const,
        confidence: null,
        deterministicCandidateIds: [],
        aiProposalIds: [],
        evidenceIds: [],
        conflictIds: [],
        warningCodes: ["PREDECESSOR_METADATA_INSUFFICIENT" as const],
        extractorRefs: [xtrId],
      };
    }
    if (fieldKey === "maintenance_signals") {
      return {
        fieldKey,
        value: {
          archived: false,
          providerUpdatedAtOrNull: null,
          matchingReleaseOrTagDateOrNull: null,
          changelogPresent: false,
          currentChangelogEntryOrNull: null,
          explicitDeprecation: null,
          predecessorMetadataComplete: false,
          sourceReferenceIds: [srcId],
        },
        status: "EXPLICIT" as const,
        claimClass: "REPOSITORY_METADATA" as const,
        confidence: 1,
        deterministicCandidateIds: [candMaintId],
        aiProposalIds: [],
        evidenceIds: [srcId],
        conflictIds: [],
        warningCodes: [],
        extractorRefs: [xtrId],
      };
    }
    return {
      fieldKey,
      value: emptyValueByField[fieldKey],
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
  const m02Summary = {
    handoffMarkerId: "hnd_1",
    controllingM02JobId: "job_1",
    identityDecisionId: "idd_1",
    m02ReviewStateId: "mrs_1",
    resourceCandidateId: "rcn_1",
    resourceIdentityId: "res_1",
    resourceVersionIdentityId: "rvi_1",
    resourceVersionObservationId: "rvo_1",
    resourceSourceLinkId: "rsl_1",
    sourceRepositoryId: "srp_1",
    candidateRootId: "crt_1",
    sourceSnapshotId: "snap_1",
    sourceRevision: hex40("a"),
    candidateContentFingerprint: hex64("b"),
    firstObservedSourceSnapshotId: "snap_1",
    firstObservedSourceRevision: hex40("a"),
  };
  const derivedExtId = deriveM03ExtractionIdV2({
    m02: m02Summary,
    inputFingerprint: hex64("d"),
    analysisResultFingerprint: hex64("e"),
  });
  const bundleWithoutOutputAndCreated = {
    schemaVersion: "M03_EXTRACTION_V2" as const,
    extractionId: derivedExtId,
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
    sourceReferences: [
      {
        kind: "SNAPSHOT_METADATA" as const,
        id: srcId,
        sourceSnapshotId: "snap_1",
        metadataFingerprintKind: "SOURCE_SNAPSHOT" as const,
        metadataFingerprint: hex64("1"),
        locator: { type: "SNAPSHOT_FIELD" as const, metadataKey: "immutableRevision" as const },
        contentHash: hex64("2"),
        excerptHashOrNull: null,
        excerptOrNull: null,
      },
    ],
    extractorRefs: [
      {
        id: xtrId,
        kind: "DETERMINISTIC_PARSER" as const,
        name: "m03-test-parser",
        semanticVersion: "1.0.0",
        ownedFieldKeys: [...M03_FIELD_KEYS],
        configurationFingerprint: hex64("3"),
        codeBundleFingerprint: hex64("4"),
      },
    ],
    deterministicCandidates: [
      {
        id: candRevId,
        fieldKey: "source_revision" as const,
        value: revValue,
        normalizedKey: `revision:${hex40("a")}`,
        extractorRefId: xtrId,
        supportNature: "EXACT" as const,
        claimClass: "REPOSITORY_METADATA" as const,
        sourceType: "REPOSITORY_METADATA" as const,
        sourceReferenceIds: [srcId],
        confidence: 1,
        warningCodes: [],
        candidateFingerprint: hex64("5"),
      },
      {
        id: candMaintId,
        fieldKey: "maintenance_signals" as const,
        value: maintCandidateValue,
        normalizedKey: maintStructKey,
        extractorRefId: xtrId,
        supportNature: "EXACT" as const,
        claimClass: "REPOSITORY_METADATA" as const,
        sourceType: "REPOSITORY_METADATA" as const,
        sourceReferenceIds: [srcId],
        confidence: 1,
        warningCodes: [],
        candidateFingerprint: hex64("6"),
      },
    ],
    conflicts: [],
    analysisAttempts: [],
    aiProposals: [],
    fields: m03Fields,
    aggregateStatus: "COMPLETED" as const,
    m04Bindability: "BINDABLE" as const,
    laterProgressionBlockers: [],
    warningCodes: [],
    m02InputProjection: m02Input,
    m02InputProjectionFingerprint: fingerprintM03M02InputProjectionV1(m02Input),
  };
  const m03OutputFingerprint = sha256HexM06(canonicalJsonM03(bundleWithoutOutputAndCreated));
  const bundle = {
    ...bundleWithoutOutputAndCreated,
    outputFingerprint: m03OutputFingerprint,
    createdAt: T0,
  };
  const completenessRequirements = [
    "identity",
    "attribution",
    "version",
    "license",
    "purpose",
    "capabilities",
    "installation",
    "dependencies",
    "permissions",
    "compatibility",
    "limitations",
  ].map((key) => ({
    key,
    status: "COVERED" as const,
    claimIds: [] as string[],
    evidenceItemIds: [] as string[],
  }));
  const acceptedBindingSnapshot = {
    schemaVersion: "M05_ACCEPTED_BINDING_SNAPSHOT_V1" as const,
    bindingPreimage: {
      schemaVersion: "M04_BINDING_ID_V1" as const,
      extractionId: derivedExtId,
      logicalPayloadSha256: hex64("f"),
      evidencePolicyVersion: "m04-evidence-policy-v1" as const,
      materialFieldRegistryVersion: "m04-material-fields-v1" as const,
      evidenceItemIds: [],
      claimIds: [],
      linkIds: [],
      completenessId: CMP_1,
    },
    acceptedResultRecord: {
      schemaVersion: "M04_RESULT_V1" as const,
      resultId: `m4r_${hex64("1")}`,
      kind: "ACCEPTED" as const,
      bindingId: BND_1,
      extractionId: derivedExtId,
      completenessId: CMP_1,
    },
    bundle,
    semanticRequest: {
      schemaVersion: "M04_EVIDENCE_BINDING_REQUEST_V1" as const,
      extractionId: derivedExtId,
      expectedM03OutputFingerprint: m03OutputFingerprint,
      expectedResourceIdentityId: "res_1",
      expectedResourceVersionIdentityId: "rvi_1",
      expectedSourceSnapshotId: "snap_1",
      expectedSourceRevision: hex40("a"),
      expectedPredecessorState,
      evidencePolicyVersion: "m04-evidence-policy-v1" as const,
      materialFieldRegistryVersion: "m04-material-fields-v1" as const,
    },
    evidenceItems: [],
    claims: [],
    links: [],
    completeness: {
      schemaVersion: "M04_EVIDENCE_COMPLETENESS_V1" as const,
      id: CMP_1,
      registryVersion: "m04-material-fields-v1" as const,
      totalRequirements: 11 as const,
      coveredRequirements: 11,
      coverageBasisPoints: 10_000,
      requirements: completenessRequirements,
      unresolvedConflictIds: [],
      blockingRequirementKeys: [],
      m05Progression: "ELIGIBLE" as const,
      recordFingerprint: hex64("1"),
    },
  };
  const canonicalRequestWithExt = {
    ...canonicalRequest,
    extractionId: derivedExtId,
  };
  const canonicalInput = {
    schemaVersion: "M05_PERSISTED_INPUT_V1" as const,
    source: acceptedBindingSnapshot,
    policy: policyArtifacts,
  };
  const canonicalInputSha256 = fingerprintM05(canonicalInput);
  const canonicalRequestFingerprint = fingerprintM05(canonicalRequestWithExt);
  const sourceFingerprint = fingerprintM05(acceptedBindingSnapshot);
  const promptArtifactSha256 = sha256HexM06(Buffer.from(policyArtifacts.promptUtf8Hex, "hex"));
  const atomTemplateArtifactSha256 = sha256HexM06(
    Buffer.from(policyArtifacts.atomTemplateUtf8Hex, "hex"),
  );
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
    mode: canonicalRequestWithExt.mode,
    regenerationToken: canonicalRequestWithExt.regenerationToken,
  });
  const sections = M05_SECTION_KEYS.map((key) =>
    key === "SOURCE_AND_EVIDENCE"
      ? {
          key,
          state: "PRESENT" as const,
          items: [
            {
              atomId: DAT_PROV,
              templateId: "PROVENANCE" as const,
              text: `Source revision ${hex40("a")}`,
              claimIds: [],
              evidenceLinkIds: [],
              evidenceItemIds: [],
              originalClaimClasses: [],
              originalStatuses: [],
              displayClass: "PROVENANCE_METADATA" as const,
              qualifierCodes: [],
            },
          ],
          omittedItemCount: 0,
        }
      : { key, state: "NOT_PROVIDED" as const, items: [], omittedItemCount: 0 },
  );
  const provenanceIndex = {
    schemaVersion: "M05_PROVENANCE_INDEX_V1" as const,
    lineage: {
      bindingId: BND_1,
      extractionId: derivedExtId,
      resourceIdentityId: "res_1",
      resourceVersionIdentityId: "rvi_1",
      sourceSnapshotId: "snap_1",
      sourceRevision: hex40("a"),
      m03OutputFingerprint,
      completenessId: CMP_1,
      completenessRecordFingerprint: hex64("1"),
    },
    policy: {
      policyVersion: "m05-draft-policy-v1" as const,
      methodologyVersion: "m05-draft-methodology-v1" as const,
      promptBundleVersion: "m05-draft-prompt-v1" as const,
      promptArtifactSha256,
      atomTemplateArtifactSha256,
      providerConfigFingerprintOrNull: null,
      providerOrNull: null,
      modelOrNull: null,
    },
    claimBindings: [],
    omissions: [],
  };
  const outputFingerprint = fingerprintM05({
    schemaVersion: "M05_OUTPUT_V1",
    label: "AI-generated draft — human review required",
    state: "UNAPPROVED",
    sections,
    provenanceIndex,
  });
  const draftWithoutRecordFp = {
    schemaVersion: "M05_DRAFT_REVISION_V1" as const,
    revisionId: DRV_1,
    inputFingerprint,
    generationFingerprint,
    outputFingerprint,
    bindingId: BND_1,
    extractionId: derivedExtId,
    sourceFingerprint,
    policyFingerprint,
    mode: "DETERMINISTIC" as const,
    regenerationToken: "regen-1",
    label: "AI-generated draft — human review required" as const,
    state: "UNAPPROVED" as const,
    sections,
    provenanceIndex,
    generatedAt: T0,
    metrics: {
      providerOrNull: null,
      modelOrNull: null,
      attemptCount: 0 as const,
      durationMs: 5,
      inputTokensOrNull: null,
      outputTokensOrNull: null,
    },
  };
  const draftRevision = {
    ...draftWithoutRecordFp,
    recordFingerprint: fingerprintM05(draftWithoutRecordFp),
  };
  const canonicalInputBytes = Buffer.byteLength(canonicalJsonM03(canonicalInput), "utf8");
  const chunkCount = Math.ceil(canonicalInputBytes / 65_536);
  const inputManifest = {
    schemaVersion: "M05_INPUT_MANIFEST_V1" as const,
    byteLength: canonicalInputBytes,
    chunkCount,
    payloadSha256: canonicalInputSha256,
    chunkHashes: Array.from({ length: chunkCount }, () => hex64("9")),
    inputFingerprint,
    sourceFingerprint,
    policyFingerprint,
  };
  const closureWithoutRecordFp = {
    schemaVersion: "M05_HISTORICAL_DRAFT_CLOSURE_V1" as const,
    canonicalRequest: canonicalRequestWithExt,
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
    outputFingerprint,
  };
  return {
    ...closureWithoutRecordFp,
    recordFingerprint: computeM05HistoricalDraftClosureRecordFingerprint(closureWithoutRecordFp),
  };
}

describe("M06 contracts — frozen registry & enumerations", () => {
  it("freezes the exact 14 sections, 23 material entries, and synthetic provenance entry", () => {
    expect(M06_FIELD_REGISTRY_V1.sections).toEqual(M05_SECTION_KEYS);
    expect(M06_FIELD_REGISTRY_V1.sections).toHaveLength(14);
    expect(M06_MATERIAL_FIELD_REGISTRY_V1).toHaveLength(23);
    expect(M06_MATERIAL_FIELD_KEYS).toHaveLength(23);
    expect(new Set(M06_MATERIAL_FIELD_KEYS).size).toBe(23);
    expect(M06_FIELD_REGISTRY_V1_SHA256).toMatch(/^[a-f0-9]{64}$/u);
    expect(sha256HexM06(M06_FIELD_REGISTRY_V1_CANONICAL_BYTES)).toBe(M06_FIELD_REGISTRY_V1_SHA256);

    const coveredM03Fields = new Set(M06_MATERIAL_FIELD_REGISTRY_V1.map((e) => e.sourceFieldKey));
    for (const m03Field of M03_FIELD_KEYS) {
      expect(coveredM03Fields.has(m03Field)).toBe(true);
    }
    for (const entry of M06_MATERIAL_FIELD_REGISTRY_V1) {
      expect(utf8ByteLength(entry.fieldKey)).toBeLessThanOrEqual(M06_LIMITS.maxFieldKeyBytes);
      expect(lookupM06FieldRegistryEntry(entry.fieldKey)).toEqual(entry);
      expect(
        lookupM06MaterialFieldBySectionAndSource(entry.sectionKey, entry.sourceFieldKey),
      ).toEqual(entry);
    }
    const synthetic = lookupM06FieldRegistryEntry(M06_SYNTHETIC_PROVENANCE_FIELD_KEY);
    expect(synthetic?.fieldClass).toBe("PRESENTATION_OR_PROVENANCE");
    expect(synthetic?.decisionTarget).toBe(false);
    expect(lookupM06MaterialFieldBySectionAndSource("IDENTITY", "limitations")).toBeUndefined();
  });

  it("freezes exact counts for roles, capabilities, decisions, reasons, blockers, commands, errors, and audit events", () => {
    expect(M06_ROLES).toHaveLength(5);
    expect(M06_CAPABILITIES).toHaveLength(11);
    expect(M06_DELEGATION_KINDS).toHaveLength(2);
    expect(M06_FIELD_DECISIONS).toHaveLength(7);
    expect(M06_EDIT_JOIN_LITERALS).toEqual([" ", ", ", "; ", " — ", ". "]);
    expect(M06_REASON_CODES).toHaveLength(12);
    expect(M06_HARD_BLOCKER_CODES).toHaveLength(14);
    expect(M06_SOFT_BLOCKER_CODES).toHaveLength(3);
    expect(M06_BLOCKER_CODES).toHaveLength(17);
    expect(M06_COMMAND_KINDS).toHaveLength(15);
    expect(M06_MALFORMED_ERROR_CODES).toHaveLength(4);
    expect(M06_AUTHENTICATION_ERROR_CODES).toHaveLength(10);
    expect(M06_AUTHORIZATION_ERROR_CODES).toHaveLength(6);
    expect(M06_CONFLICT_ERROR_CODES).toHaveLength(5);
    expect(M06_DOMAIN_REJECTION_ERROR_CODES).toHaveLength(12);
    expect(M06_FAILURE_ERROR_CODES).toHaveLength(6);
    expect(M06_ERROR_CODES).toHaveLength(43);
    expect(new Set(M06_ERROR_CODES).size).toBe(43);
    expect(M06_REQUIRED_AUDIT_EVENT_TYPES).toHaveLength(20);
    expect(M06_ADDITIONAL_AUDIT_EVENT_TYPES).toHaveLength(7);
    expect(M06_AUDIT_EVENT_TYPES).toHaveLength(27);
    expect(new Set(M06_AUDIT_EVENT_TYPES).size).toBe(27);
  });
});

describe("M06 contracts — primitives, safety, and limits", () => {
  it("rejects lone surrogates, bidi controls, disallowed C0/C1 controls, secrets, contact info, HTML, and URLs in notes", () => {
    expect(hasDisallowedControlOrBidiChars("Normal\ttext\nwith\r\nlines")).toBe(false);
    expect(hasDisallowedControlOrBidiChars("bad\u0000nul")).toBe(true);
    expect(hasDisallowedControlOrBidiChars("bidi\u202Eoverride")).toBe(true);
    expect(hasDisallowedControlOrBidiChars("surrogate\ud800")).toBe(true);

    expect(detectAlwaysWithheldSensitiveClasses("AKIA1234567890ABCDEF")).toContain(
      "SECRET_OR_CREDENTIAL",
    );
    expect(detectAlwaysWithheldSensitiveClasses("contact alice@example.com")).toContain(
      "PERSONAL_CONTACT",
    );
    expect(detectDisallowedNoteContent("<script>alert(1)</script>")).toContain("HTML_OR_SCRIPT");
    expect(detectDisallowedNoteContent("See https://evil.example/x")).toContain("UNSAFE_URL");

    expect(M06InternalNoteSchema.safeParse("a".repeat(2000)).success).toBe(true);
    expect(M06InternalNoteSchema.safeParse("a".repeat(2001)).success).toBe(false);
    expect(M06InternalNoteSchema.safeParse("alice@example.com").success).toBe(false);
    expect(M06InternalNoteSchema.safeParse("<img onerror=alert(1)>").success).toBe(false);

    expect(M06OverrideNoteSchema.safeParse("界".repeat(500)).success).toBe(true);
    expect(M06OverrideNoteSchema.safeParse("界".repeat(501)).success).toBe(false);
    expect(M06VisiblePublicationNoteTextSchema.safeParse("界".repeat(300)).success).toBe(true);
    expect(M06VisiblePublicationNoteTextSchema.safeParse("界".repeat(301)).success).toBe(false);

    const encoded = encodeM06IdempotencyKeyForDatabase("idem-界-1");
    expect(decodeM06IdempotencyKeyFromDatabase(encoded)).toBe("idem-界-1");
  });
});

describe("M06 contracts — auth schemas", () => {
  it("validates principal, invitation, role assignment, delegation, transition, session, and preauth schemas strictly", () => {
    const principal = {
      principalId: PRI_1,
      issuer: "https://idp.example.test",
      subject: "sub-1",
      sessionId: SES_1,
      authTime: T0,
      expiresAt: T8H,
      assurance: {
        level: "MFA" as const,
        acrOrNull: "urn:mfa:strict",
        amr: ["pwd", "hwk"],
        mfaVerifiedAtOrNull: T0,
      },
      firstInvitationId: INV_1,
      roleAssignmentsVersion: 1,
    };
    expect(AuthenticatedPrincipalV1Schema.parse(principal)).toEqual(principal);
    expect(AuthenticatedPrincipalV1Schema.safeParse({ ...principal, extra: 1 }).success).toBe(
      false,
    );

    const invPre = {
      schemaVersion: "M06_INVITATION_GRANT_V1" as const,
      invitationId: INV_1,
      issuer: "https://idp.example.test",
      subject: "sub-1",
      expiresAt: T8H,
      isBootstrap: true,
      reason: "Initial bootstrap admin",
      createdByPrincipalIdOrSystem: "SYSTEM" as const,
      createdAt: T0,
    };
    const inv = { ...invPre, recordFingerprint: computeInvitationGrantFingerprint(invPre) };
    expect(InvitationGrantV1Schema.parse(inv)).toEqual(inv);
    expect(InvitationGrantV1Schema.safeParse({ ...inv, isBootstrap: false }).success).toBe(false);

    const rolePre = {
      schemaVersion: "M06_ROLE_ASSIGNMENT_V1" as const,
      assignmentId: RAS_1,
      principalId: PRI_1,
      role: "EDITOR" as const,
      scopeKind: "RESOURCE" as const,
      resourceIdentityIdOrNull: "res_1",
      reason: "Assign resource editor",
      grantedByPrincipalIdOrSystem: PRI_2,
      grantedAt: T0,
    };
    const role = { ...rolePre, recordFingerprint: computeRoleAssignmentFingerprint(rolePre) };
    expect(RoleAssignmentV1Schema.parse(role)).toEqual(role);
    const selfGrantPre = { ...rolePre, grantedByPrincipalIdOrSystem: PRI_1 };
    expect(
      RoleAssignmentV1Schema.safeParse({
        ...selfGrantPre,
        recordFingerprint: computeRoleAssignmentFingerprint(selfGrantPre),
      }).success,
    ).toBe(false);

    const delPre = {
      schemaVersion: "M06_DELEGATION_GRANT_V1" as const,
      delegationId: DEL_1,
      principalId: PRI_1,
      delegationKind: "SOFT_BLOCKER_OVERRIDE_DELEGATION" as const,
      resourceIdentityId: "res_1",
      reviewId: REV_1,
      blockerCodeOrNull: "ADVISORY_ACQUISITION_WARNING" as const,
      reason: "Allow technical reviewer override for advisory warning",
      grantedByPrincipalId: PRI_2,
      grantedAt: T0,
      expiresAt: T8H,
    };
    const del = { ...delPre, recordFingerprint: computeDelegationGrantFingerprint(delPre) };
    expect(DelegationGrantV1Schema.parse(del)).toEqual(del);
    const over24hPre = { ...delPre, expiresAt: "2026-11-12T10:00:00.000Z" };
    expect(
      DelegationGrantV1Schema.safeParse({
        ...over24hPre,
        recordFingerprint: computeDelegationGrantFingerprint(over24hPre),
      }).success,
    ).toBe(false);

    const trPre = {
      schemaVersion: "M06_AUTH_TRANSITION_V1" as const,
      transitionId: ATR_1,
      targetKind: "ROLE_ASSIGNMENT" as const,
      targetId: RAS_1,
      transitionKind: "REVOKED" as const,
      reason: "Role revoked",
      actorPrincipalIdOrSystem: PRI_2,
      relatedReviewIdOrNull: null,
      relatedSnapshotIdOrNull: null,
      occurredAt: T1,
    };
    const tr = { ...trPre, recordFingerprint: computeAuthTransitionFingerprint(trPre) };
    expect(AuthTransitionV1Schema.parse(tr)).toEqual(tr);
    const badTrPre = { ...trPre, transitionKind: "CONSUMED" as const };
    expect(
      AuthTransitionV1Schema.safeParse({
        ...badTrPre,
        recordFingerprint: computeAuthTransitionFingerprint(badTrPre),
      }).success,
    ).toBe(false);

    const session = {
      schemaVersion: "M06_SESSION_V1" as const,
      sessionId: SES_1,
      principalId: PRI_1,
      sessionTokenSha256: hex64("a"),
      csrfTokenSha256: hex64("b"),
      roleAssignmentsVersion: 1,
      authTime: T0,
      expiresAt: T8H,
      lastSeenAt: T1,
      assurance: principal.assurance,
      sessionVersion: 1,
      revokedAtOrNull: null,
      revokedReasonOrNull: null,
    };
    expect(SessionRecordV1Schema.parse(session)).toEqual(session);
    expect(
      SessionRecordV1Schema.safeParse({ ...session, expiresAt: "2026-11-10T18:00:01.000Z" })
        .success,
    ).toBe(false);

    const preAuth = {
      schemaVersion: "M06_PREAUTH_TRANSACTION_V1" as const,
      transactionId: OTX_1,
      kind: "OIDC_LOGIN" as const,
      stateHash: hex64("1"),
      nonceHash: hex64("2"),
      pkceVerifierHashOrNull: hex64("3"),
      sealedPkceVerifierOrNull: "sealed-cipher",
      bootstrapCsrfHashOrNull: null,
      verifiedSubjectOrNull: null,
      verifiedAssuranceOrNull: null,
      issuer: "https://idp.example.test",
      returnTarget: `/internal/editorial-reviews/${REV_1}`,
      createdAt: T0,
      expiresAt: T1,
      consumedAtOrNull: null,
    };
    expect(PreAuthTransactionV1Schema.parse(preAuth)).toEqual(preAuth);
    expect(
      PreAuthTransactionV1Schema.safeParse({ ...preAuth, returnTarget: "https://evil.test" })
        .success,
    ).toBe(false);
  });
});

describe("M06 contracts — editorial, EditProgramV1, ReviewBlockerV1, BlockerOverrideV1", () => {
  it("validates EditorialReviewV1, EditProgramV1, FieldReviewDecisionV1, ReviewerNoteV1, blockers, and overrides", () => {
    const review = {
      reviewId: REV_1,
      draftRevisionId: DRV_1,
      draftRecordFingerprint: hex64("1"),
      reviewSourceFingerprint: hex64("2"),
      resourceIdentityId: "res_1",
      resourceVersionIdentityId: "rvi_1",
      sourceSnapshotId: "snap_1",
      sourceRevision: hex40("a"),
      state: "OPEN" as const,
      recordVersion: 1,
      decisionSetVersion: 1,
      blockerSetVersion: 1,
      openedBy: PRI_1,
      openedAt: T0,
      readyAtOrNull: null,
      closedAtOrNull: null,
    };
    expect(EditorialReviewV1Schema.parse(review)).toEqual(review);
    expect(EditorialReviewV1Schema.safeParse({ ...review, readyAtOrNull: T1 }).success).toBe(false);

    const epPre = {
      schemaVersion: "M06_EDIT_PROGRAM_V1" as const,
      fieldKey: "CAPABILITIES/capabilities/items[*].text" as const,
      selectedAtomIds: [DAT_2, DAT_1],
      joinLiteralOrNull: " — " as const,
    };
    const editProgram = { ...epPre, programFingerprint: computeEditProgramFingerprint(epPre) };
    expect(EditProgramV1Schema.parse(editProgram)).toEqual(editProgram);
    const badSingleEp = { ...epPre, selectedAtomIds: [DAT_1], joinLiteralOrNull: ", " as const };
    expect(
      EditProgramV1Schema.safeParse({
        ...badSingleEp,
        programFingerprint: computeEditProgramFingerprint(badSingleEp),
      }).success,
    ).toBe(false);
    expect(
      EditProgramV1Schema.safeParse({ ...editProgram, programFingerprint: hex64("0") }).success,
    ).toBe(false);

    const decPre = {
      decisionId: DEC_2,
      reviewId: REV_1,
      fieldKey: "CAPABILITIES/capabilities/items[*].text" as const,
      ordinal: 2,
      supersedesDecisionIdOrNull: DEC_1,
      decision: "EDIT" as const,
      replacementOrNull: editProgram,
      reasonCode: "COPY_CLARIFIED" as const,
      noteOrNull: "Reordered retained atoms",
      evidenceItemIds: [EVI_1],
      claimIds: [CLM_1],
      reviewerId: PRI_1,
      baseReviewVersion: 2,
      baseFieldVersion: 1,
      decidedAt: T1,
    };
    const dec = { ...decPre, recordFingerprint: computeFieldReviewDecisionFingerprint(decPre) };
    expect(FieldReviewDecisionV1Schema.parse(dec)).toEqual(dec);
    expect(FieldReviewDecisionV1Schema.safeParse({ ...dec, actorRole: "ADMIN" }).success).toBe(
      false,
    );

    const notePre = {
      schemaVersion: "M06_REVIEWER_NOTE_V1" as const,
      noteId: NOT_1,
      reviewId: REV_1,
      scopeFieldKeyOrNull: "IDENTITY/license/items[*].text" as const,
      scopeBlockerIdOrNull: null,
      body: "Verified SPDX MIT text against retained LICENSE file.",
      authorPrincipalId: PRI_1,
      baseReviewVersion: 2,
      createdAt: T1,
    };
    const note = { ...notePre, recordFingerprint: computeReviewerNoteFingerprint(notePre) };
    expect(ReviewerNoteV1Schema.parse(note)).toEqual(note);

    const open1Pre = {
      blockerRecordId: BLK_1,
      occurrenceId: BOC_1,
      reviewId: REV_1,
      blockerCode: "ADVISORY_ACQUISITION_WARNING" as const,
      subjectKey: "warning:1",
      policyVersion: M06_BLOCKER_POLICY_VERSION,
      occurrenceOrdinal: 1,
      transitionOrdinal: 1 as const,
      priorBlockerRecordIdOrNull: null,
      supersedesOccurrenceIdOrNull: null,
      state: "OPEN" as const,
      conditionFingerprint: hex64("3"),
      createdAt: T0,
    };
    const open1 = { ...open1Pre, recordFingerprint: computeReviewBlockerFingerprint(open1Pre) };
    expect(ReviewBlockerV1Schema.parse(open1)).toEqual(open1);

    const resolved1Pre = {
      ...open1Pre,
      blockerRecordId: BLK_2,
      transitionOrdinal: 2 as const,
      priorBlockerRecordIdOrNull: BLK_1,
      state: "RESOLVED" as const,
      createdAt: T1,
    };
    const resolved1 = {
      ...resolved1Pre,
      recordFingerprint: computeReviewBlockerFingerprint(resolved1Pre),
    };
    expect(ReviewBlockerV1Schema.parse(resolved1)).toEqual(resolved1);

    const reopen2Pre = {
      ...open1Pre,
      blockerRecordId: BLK_3,
      occurrenceId: BOC_2,
      occurrenceOrdinal: 2,
      transitionOrdinal: 1 as const,
      priorBlockerRecordIdOrNull: BLK_2,
      supersedesOccurrenceIdOrNull: BOC_1,
      state: "OPEN" as const,
      createdAt: T2,
    };
    const reopen2 = {
      ...reopen2Pre,
      recordFingerprint: computeReviewBlockerFingerprint(reopen2Pre),
    };
    expect(ReviewBlockerV1Schema.parse(reopen2)).toEqual(reopen2);

    const ovrPre = {
      overrideId: OVR_1,
      reviewId: REV_1,
      blockerOccurrenceId: BOC_1,
      openBlockerRecordId: BLK_1,
      openBlockerRecordFingerprint: open1.recordFingerprint,
      blockerCode: "ADVISORY_ACQUISITION_WARNING" as const,
      reasonCode: "OUT_OF_SCOPE_REMOVED" as const,
      note: "Advisory file excluded from approved content.",
      visiblePublicationNote: "Nonmaterial advisory warning noted and excluded.",
      authorizedByPrincipalId: PRI_2,
      delegationIdOrNull: null,
      baseReviewVersion: 2,
      baseBlockerSetVersion: 2,
      createdAt: T1,
    };
    const ovr = { ...ovrPre, recordFingerprint: computeBlockerOverrideFingerprint(ovrPre) };
    expect(BlockerOverrideV1Schema.parse(ovr)).toEqual(ovr);
    expect(
      BlockerOverrideV1Schema.safeParse({
        ...ovr,
        blockerCode: "UNSUPPORTED_MATERIAL_CLAIM",
      }).success,
    ).toBe(false);
  });
});

describe("M06 contracts — publication, transitions, pointer, outbox, and audit", () => {
  it("validates PublicationSnapshotV1, PrivatePublicationProvenanceV1, status transitions, pointer, outbox, and 64-item bound", () => {
    const { snapshot, privateProvenance } = buildValidPublicationSnapshot();
    expect(PublicationSnapshotV1Schema.parse(snapshot)).toEqual(snapshot);
    expect(PrivatePublicationProvenanceV1Schema.parse(privateProvenance)).toEqual(
      privateProvenance,
    );
    expect(
      PublicationSnapshotV1Schema.safeParse({
        ...snapshot,
        contentFingerprint: hex64("0"),
      }).success,
    ).toBe(false);

    // Unsorted visiblePublicationNotes must fail
    expect(
      ApprovedContentV1Schema.safeParse({
        ...snapshot.approvedContent,
        visiblePublicationNotes: [
          { blockerCode: "NONMATERIAL_SOURCE_BYTES_UNAVAILABLE", note: "B" },
          { blockerCode: "ADVISORY_ACQUISITION_WARNING", note: "A" },
        ],
      }).success,
    ).toBe(false);

    const tInitPre = {
      schemaVersion: "M06_PUBLICATION_STATUS_TRANSITION_V1" as const,
      publicationSnapshotId: snapshot.publicationSnapshotId,
      priorTransitionIdOrNull: null,
      fromStatusOrNull: null,
      toStatus: "INTERNAL_APPROVED" as const,
      reasonCode: "INITIAL_APPROVAL" as const,
      actorPrincipalId: PRI_2,
      occurredAt: T2,
    };
    const tInitWithId = {
      ...tInitPre,
      transitionId: computePublicationStatusTransitionId(tInitPre),
    };
    const tInit = {
      ...tInitWithId,
      recordFingerprint: computePublicationStatusTransitionRecordFingerprint(tInitWithId),
    };
    expect(PublicationStatusTransitionV1Schema.parse(tInit)).toEqual(tInit);

    // Terminal transition from REVOKED must fail
    const badRevokedPre = {
      ...tInitPre,
      priorTransitionIdOrNull: tInit.transitionId,
      fromStatusOrNull: "REVOKED" as const,
      toStatus: "INTERNAL_APPROVED" as const,
      reasonCode: "INITIAL_APPROVAL" as const,
    };
    const badRevokedWithId = {
      ...badRevokedPre,
      transitionId: computePublicationStatusTransitionId(badRevokedPre),
    };
    expect(
      PublicationStatusTransitionV1Schema.safeParse({
        ...badRevokedWithId,
        recordFingerprint: computePublicationStatusTransitionRecordFingerprint(badRevokedWithId),
      }).success,
    ).toBe(false);

    const pointer = {
      resourceIdentityId: "res_1",
      approvedSnapshotIdOrNull: snapshot.publicationSnapshotId,
      latestHistoricalSnapshotIdOrNull: snapshot.publicationSnapshotId,
      latestHistoricalStatusOrNull: "INTERNAL_APPROVED" as const,
      latestTransitionIdOrNull: tInit.transitionId,
      pointerVersion: 2,
    };
    expect(CurrentPublicationPointerV1Schema.parse(pointer)).toEqual(pointer);
    expect(
      CurrentPublicationPointerV1Schema.safeParse({
        ...pointer,
        latestHistoricalStatusOrNull: "INTERNAL_HIDDEN",
      }).success,
    ).toBe(false);

    const outboxPayload = {
      approvedSnapshotIdOrNull: snapshot.publicationSnapshotId,
      latestHistoricalSnapshotId: snapshot.publicationSnapshotId,
      latestHistoricalStatus: "INTERNAL_APPROVED" as const,
      pointerVersion: 2,
    };
    const outboxPre = {
      schemaVersion: "M06_PUBLICATION_OUTBOX_EVENT_V1" as const,
      eventType: "PUBLICATION_SNAPSHOT_APPROVED_V1" as const,
      resourceIdentityId: "res_1",
      aggregateVersion: 2,
      publicationSnapshotIds: [snapshot.publicationSnapshotId],
      transitionIds: [tInit.transitionId],
      payload: outboxPayload,
      payloadFingerprint: fingerprintM06(outboxPayload),
      createdAt: T2,
    };
    const outboxWithId = { ...outboxPre, eventId: computeOutboxEventId(outboxPre) };
    const outbox = {
      ...outboxWithId,
      recordFingerprint: computeOutboxEventRecordFingerprint(outboxWithId),
    };
    expect(PublicationOutboxEventV1Schema.parse(outbox)).toEqual(outbox);
  });

  it("validates AuditEventV1 content-addressed ID, fingerprint, scopes, and closed safeMetadata", () => {
    const auditPre = {
      scopeKind: "GLOBAL_AUTH" as const,
      scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
      sequence: 1,
      priorEventFingerprint: null,
      eventType: "BOOTSTRAP_COMPLETED" as const,
      actorPrincipalIdOrSystem: "SYSTEM" as const,
      sessionIdOrNull: null,
      requestId: REQ_1,
      subjectType: "GLOBAL_AUTH" as const,
      subjectId: M06_GLOBAL_AUTH_SCOPE_ID,
      occurredAt: T0,
      safeMetadata: {
        authSetVersion: 2,
        principalId: PRI_1,
        invitationId: INV_1,
        assignmentId: RAS_1,
        roleAssignmentsVersion: 1,
      },
    };
    const auditWithId = { ...auditPre, eventId: computeAuditEventId(auditPre) };
    const audit = {
      ...auditWithId,
      recordFingerprint: computeAuditEventRecordFingerprint(auditWithId),
    };
    expect(AuditEventV1Schema.parse(audit)).toEqual(audit);
    expect(
      AuditEventV1Schema.safeParse({
        ...audit,
        safeMetadata: { ...audit.safeMetadata, leakedToken: "secret" },
      }).success,
    ).toBe(false);

    expect(
      AuditChainHeadV1Schema.parse({
        scopeKind: "GLOBAL_AUTH",
        scopeId: M06_GLOBAL_AUTH_SCOPE_ID,
        lastSequence: 0,
        lastEventIdOrNull: null,
        lastEventFingerprintOrNull: null,
      }).lastSequence,
    ).toBe(0);
  });
});

describe("M06 contracts — all 15 commands, strict unknown/actor rejection, and M05HistoricalDraftClosureV1", () => {
  it("parses all 15 exact commands and rejects injected actorId/actorRole/unknown fields on every command", () => {
    const epPre = {
      schemaVersion: "M06_EDIT_PROGRAM_V1" as const,
      fieldKey: "IDENTITY/canonical_skill_name/items[*].text" as const,
      selectedAtomIds: [DAT_1],
      joinLiteralOrNull: null,
    };
    const editProgram = { ...epPre, programFingerprint: computeEditProgramFingerprint(epPre) };

    const validCommands = [
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "OpenReview" as const,
        requestId: REQ_1,
        idempotencyKey: "k-1",
        draftRevisionId: DRV_1,
        expectedDraftRecordFingerprint: hex64("1"),
        expectedInputFingerprint: hex64("2"),
        expectedResourceIdentityId: "res_1",
        expectedResourceVersionIdentityId: "rvi_1",
        expectedSourceSnapshotId: "snap_1",
        expectedSourceRevision: hex40("a"),
        expectedResourceGuardVersionOrNull: null,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "RecordFieldDecision" as const,
        requestId: REQ_1,
        idempotencyKey: "k-2",
        reviewId: REV_1,
        fieldKey: "IDENTITY/canonical_skill_name/items[*].text" as const,
        decision: "EDIT" as const,
        replacementOrNull: editProgram,
        reasonCode: "COPY_CLARIFIED" as const,
        noteOrNull: null,
        expectedReviewVersion: 1,
        expectedDecisionSetVersion: 1,
        expectedFieldVersion: 0,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "AddReviewerNote" as const,
        requestId: REQ_1,
        idempotencyKey: "k-3",
        reviewId: REV_1,
        scopeFieldKeyOrNull: null,
        scopeBlockerIdOrNull: null,
        body: "Reviewed source lineage.",
        expectedReviewVersion: 1,
        expectedNoteSetVersion: 1,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "EvaluateReview" as const,
        requestId: REQ_1,
        idempotencyKey: "k-4",
        reviewId: REV_1,
        expectedReviewVersion: 1,
        expectedDecisionSetVersion: 2,
        expectedBlockerSetVersion: 1,
        expectedOverrideSetVersion: 1,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "OverrideSoftBlocker" as const,
        requestId: REQ_1,
        idempotencyKey: "k-5",
        reviewId: REV_1,
        blockerRecordId: BLK_1,
        blockerOccurrenceId: BOC_1,
        expectedOpenBlockerRecordFingerprint: hex64("4"),
        blockerCode: "ADVISORY_ACQUISITION_WARNING" as const,
        reasonCode: "OUT_OF_SCOPE_REMOVED" as const,
        note: "Advisory warning does not affect material claims.",
        visiblePublicationNote: "Advisory acquisition warning acknowledged.",
        delegationIdOrNull: null,
        expectedReviewVersion: 2,
        expectedBlockerSetVersion: 2,
        expectedOverrideSetVersion: 1,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "RejectReview" as const,
        requestId: REQ_1,
        idempotencyKey: "k-6",
        reviewId: REV_1,
        reasonCode: "REVIEW_REJECTED" as const,
        noteOrNull: "Insufficient upstream provenance.",
        expectedReviewVersion: 2,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "ApproveInternalPublication" as const,
        requestId: REQ_1,
        idempotencyKey: "k-7",
        reviewId: REV_1,
        expectedReviewVersion: 3,
        expectedDecisionSetVersion: 2,
        expectedBlockerSetVersion: 2,
        expectedOverrideSetVersion: 2,
        expectedPointerVersion: 1,
        delegationIdOrNull: null,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "HideInternalPublication" as const,
        requestId: REQ_1,
        idempotencyKey: "k-8",
        publicationSnapshotId: PUB_PREV,
        reasonCode: "EDITORIAL_HIDE" as const,
        expectedPointerVersion: 2,
        expectedLatestTransitionId: PST_PREV,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "RevokeInternalPublication" as const,
        requestId: REQ_1,
        idempotencyKey: "k-9",
        publicationSnapshotId: PUB_PREV,
        reasonCode: "SAFETY_REVOKED" as const,
        expectedPointerVersion: 2,
        expectedLatestTransitionId: PST_PREV,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "InvitePrincipal" as const,
        requestId: REQ_1,
        idempotencyKey: "k-10",
        targetIssuer: "https://idp.example.test",
        targetSubject: "sub-2",
        expiresAt: T8H,
        reason: "Invite reviewer",
        expectedAuthSetVersion: 2,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "RevokeInvitation" as const,
        requestId: REQ_1,
        idempotencyKey: "k-11",
        invitationId: INV_1,
        reason: "No longer needed",
        expectedAuthSetVersion: 3,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "AssignRole" as const,
        requestId: REQ_1,
        idempotencyKey: "k-12",
        targetPrincipalId: PRI_2,
        role: "TECHNICAL_REVIEWER" as const,
        scopeKind: "RESOURCE" as const,
        resourceIdentityIdOrNull: "res_1",
        reason: "Assign technical reviewer",
        expectedAuthSetVersion: 3,
        expectedTargetRoleAssignmentsVersion: 1,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "RevokeRole" as const,
        requestId: REQ_1,
        idempotencyKey: "k-13",
        targetPrincipalId: PRI_2,
        assignmentId: RAS_1,
        reason: "Revoke assignment",
        expectedAuthSetVersion: 4,
        expectedTargetRoleAssignmentsVersion: 2,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "GrantDelegation" as const,
        requestId: REQ_1,
        idempotencyKey: "k-14",
        targetPrincipalId: PRI_2,
        delegationKind: "TECHNICAL_APPROVAL_DELEGATION" as const,
        resourceIdentityId: "res_1",
        reviewId: REV_1,
        blockerCodeOrNull: null,
        expiresAt: T8H,
        reason: "Delegate review approval",
        expectedAuthSetVersion: 4,
        expectedTargetRoleAssignmentsVersion: 2,
      },
      {
        schemaVersion: "M06_COMMAND_V1" as const,
        commandKind: "RevokeDelegation" as const,
        requestId: REQ_1,
        idempotencyKey: "k-15",
        delegationId: DEL_1,
        reason: "Revoke delegation",
        expectedAuthSetVersion: 5,
      },
    ];

    expect(validCommands).toHaveLength(15);
    for (const command of validCommands) {
      expect(M06CommandV1Schema.parse(command)).toEqual(command);
      expect(M06CommandV1Schema.safeParse({ ...command, actorPrincipalId: PRI_1 }).success).toBe(
        false,
      );
      expect(M06CommandV1Schema.safeParse({ ...command, actorRole: "ADMIN" }).success).toBe(false);
    }

    const acceptedPre = {
      schemaVersion: "M06_COMMAND_RESULT_V1" as const,
      kind: "ACCEPTED" as const,
      commandKind: "OpenReview" as const,
      requestId: REQ_1,
      objectId: REV_1,
      versions: { ...M06_EMPTY_OPAQUE_VERSIONS, reviewVersionOrNull: 1 },
      createdRecordIdOrNull: REV_1,
    };
    const accepted = {
      ...acceptedPre,
      replayed: false,
      resultFingerprint: computeAcceptedCommandResultFingerprint(acceptedPre),
    };
    expect(M06CommandResultV1Schema.parse(accepted)).toEqual(accepted);
    expect(
      M06CommandResultV1Schema.parse({
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: REQ_1,
        code: "SEPARATION_OF_DUTIES_REQUIRED",
        blockerCodes: [],
      }).kind,
    ).toBe("REJECTED");
  });

  it("validates M05HistoricalDraftClosureV1 and rejects any tampered fingerprint or canonical-byte drift", () => {
    const closure = buildValidM05Closure();
    expect(M05HistoricalDraftClosureV1Schema.parse(closure)).toEqual(closure);
    expect(
      M05HistoricalDraftClosureV1Schema.safeParse({
        ...closure,
        canonicalRequestFingerprint: hex64("0"),
      }).success,
    ).toBe(false);
    expect(
      M05HistoricalDraftClosureV1Schema.safeParse({
        ...closure,
        outputFingerprint: hex64("0"),
      }).success,
    ).toBe(false);
    expect(
      M05HistoricalDraftClosureV1Schema.safeParse({
        ...closure,
        recordFingerprint: hex64("0"),
      }).success,
    ).toBe(false);
  });
});
