import { createHash } from "node:crypto";

import {
  M03_EXTRACTOR_REGISTRY_FINGERPRINTS,
  M03_FIELD_KEYS,
  M03_POLICY_VERSIONS,
  M05_SECTION_KEYS,
  StructuredExtractionBundleV2Schema,
  canonicalJsonM03,
  computeM05HistoricalDraftClosureRecordFingerprint,
  deriveM03ExtractionIdV2,
  fingerprintM03M02InputProjectionV1,
  fingerprintM05,
  textKey,
  type AcceptedBindingSnapshotV1,
  type GenerateDraftRequestV1,
  type M03M02InputProjectionV1,
  type M05HistoricalDraftClosureV1,
  type M05PolicyArtifactsV1,
  type StructuredExtractionBundleV2,
} from "@ai-ark/contracts";
import {
  m03LogicalProjection,
  projectEvidenceBinding,
  recomputeM03OutputFingerprint,
} from "@ai-ark/evidence";
import { describe, expect, it } from "vitest";

import {
  DraftGenerationServiceV1,
  InMemoryHistoricalDraftClosureReadPortV1,
  StaticDraftPolicyRegistryV1,
  buildM05HistoricalDraftClosureV1,
  verifyM05HistoricalDraftClosureV1,
  type DraftCompositionProviderPortV1,
} from "./index.js";

const hash = (value: unknown): string =>
  createHash("sha256").update(canonicalJsonM03(value)).digest("hex");

function withoutSourceIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSourceIds);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Readonly<Record<string, unknown>>)
      .filter(([key]) => key !== "sourceReferenceIds")
      .map(([key, nested]) => [key, withoutSourceIds(nested)]),
  );
}

function createEligibleSnapshotFixture(): AcceptedBindingSnapshotV1 {
  const sha = "a".repeat(64);
  const contentSha = "c".repeat(64);
  const sourceRevision = "b".repeat(40);
  const providerMetadata = {
    repositoryMetadata: {
      name: "demo",
      owner: "ExampleOrg",
      description: null,
      archived: false,
      visibility: "PUBLIC",
    },
    releaseSignals: { tags: [], latestRelease: null },
    licenseSignals: { spdxId: null, source: null },
    forkSignals: { isFork: false, parentCanonicalUrl: null },
  } as const;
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
      sourceSnapshot: hash({
        id: "snapshot-m04",
        identityKey: "m04-key",
        provider: "github",
        providerRepositoryId: "repo-1",
        immutableRevision: sourceRevision,
        acquisitionPolicyVersion: "acquisition-v1",
        acquiredAt: "2026-01-01T00:00:00.000Z",
      }),
      acquisitionResult: hash({
        jobId: "job-1",
        sourceSnapshotId: "snapshot-m04",
        result: providerMetadata,
        createdAt: "2026-01-01T00:00:01.000Z",
      }),
      resourceVersionObservation: hash({
        id: "observation-1",
        resourceVersionIdentityId: "version-prior",
        sourceSnapshotId: "snapshot-m04",
        candidateRootId: "root-1",
        resourceSourceLinkId: "source-link-1",
        sourceRepositoryId: "source-main",
        provider: "github",
        providerRepositoryId: "repo-1",
        normalizedRootPath: ".",
        immutableRevision: sourceRevision,
        observedAt: "2026-01-01T00:00:02.000Z",
      }),
      ownershipTopology: hash({
        ownershipRows: [
          {
            id: "ownership-1",
            candidateRootId: "root-1",
            sourceSnapshotId: "snapshot-m04",
            sourceEntryId: "entry-m04",
            ownership: "OWNED",
          },
        ],
        rootOrderRows: [
          {
            id: "root-order-1",
            groupId: "group-1",
            classificationRunId: "run-1",
            candidateRootId: "root-1",
            sourceSnapshotId: "snapshot-m04",
            rootOrdinal: 0,
          },
        ],
      }),
      reviewStateSet: hash([
        {
          id: "review-1",
          groupIdOrNull: "group-1",
          resourceCandidateIdOrNull: "candidate-1",
          reviewState: "RESOLVED",
          recordVersion: "1",
          supersededByReviewIdOrNull: null,
        },
      ]),
      providerMetadata: hash(providerMetadata),
    },
  } as const;
  const m02InputProjection: M03M02InputProjectionV1 = {
    handoff: {
      id: "handoff-1",
      resourceCandidateId: "candidate-1",
      resourceIdentityId: "resource-existing",
      resourceVersionIdentityId: "version-prior",
      controllingM02JobId: "job-1",
      sourceSnapshotId: "snapshot-m04",
      identityDecisionId: "decision-seed",
      originType: "HUMAN_COMMAND",
      logicalKey: "handoff-key",
      state: "ACTIVE",
      recordVersion: "1",
    },
    acquisitionJob: {
      id: "job-1",
      status: "COMPLETED",
      currentStage: "INVENTORYING_SOURCE",
      sourceSnapshotId: "snapshot-m04",
      cancellationRequested: false,
      recordVersion: "1",
    },
    m02Job: {
      id: "job-1",
      jobLineageId: "lineage-normal",
      sourceSnapshotId: "snapshot-m04",
      operationScope: "FULL_PIPELINE",
      currentStage: "RESOLVING_IDENTITY",
      reviewState: "RESOLVED",
      supersessionState: "CONTROLLING",
      supersededByJobIdOrNull: null,
      supersessionSequence: "1",
      controllingClassificationDecisionIdOrNull: "run-1",
      jobScopeKey: sha,
      inputFingerprint: sha,
      classificationPolicyVersion: "classification-v1",
      identityPolicyVersion: "identity-v1",
      analysisPolicyVersion: "analysis-v1",
      parserProfileVersion: "parser-v1",
      promptBundleVersion: "prompt-v1",
      analysisProviderAdapterIdOrNull: null,
      analysisModelIdOrNull: null,
      analysisMethodologyVersionOrNull: null,
      recordVersion: "1",
      replacement: {
        kind: "ORIGINAL",
        reasonCodeOrNull: null,
        inputPayloadOrNull: null,
        inputFingerprintOrNull: null,
        sourceJobIdOrNull: null,
        sourceOperationScopeOrNull: null,
        requestedOperationScopeOrNull: null,
        predecessorJobIds: [],
        originalSourceSnapshotIdOrNull: null,
        replacementSourceSnapshotIdOrNull: null,
      },
    },
    candidate: {
      id: "candidate-1",
      sourceSnapshotId: "snapshot-m04",
      candidateRootId: "root-1",
      candidateRootFingerprint: sha,
      candidateContentFingerprint: contentSha,
      reconciledClassificationRunId: "run-1",
      classificationPolicyVersion: "classification-v1",
      identityPolicyVersion: "identity-v1",
      identityOutcome: "NEW_RESOURCE",
      status: "IDENTITY_RESOLVED",
      resourceIdentityId: "resource-existing",
      resourceVersionIdentityId: "version-prior",
      recordVersion: "1",
    },
    resourceIdentity: {
      id: "resource-existing",
      resourceType: "SKILL",
      status: "ACTIVE",
      reliableIdentityTokenOrNull: null,
      reliableTokenEvidenceIdOrNull: null,
      guardAnchorCandidateId: "candidate-1",
      recordVersion: "1",
    },
    resourceVersionIdentity: {
      id: "version-prior",
      resourceIdentityId: "resource-existing",
      contentFingerprint: contentSha,
      firstObservedSourceSnapshotId: "snapshot-m04",
      firstObservedCandidateRootId: "root-1",
      firstObservedSourceRevision: sourceRevision,
      observationLabel: "snapshot:000000000001",
      status: "IDENTITY_RESOLVED",
      recordVersion: "1",
    },
    observation: {
      id: "observation-1",
      resourceVersionIdentityId: "version-prior",
      sourceSnapshotId: "snapshot-m04",
      candidateRootId: "root-1",
      resourceSourceLinkId: "source-link-1",
      sourceRepositoryId: "source-main",
      provider: "github",
      providerRepositoryId: "repo-1",
      normalizedRootPath: ".",
      immutableRevision: sourceRevision,
      observedAt: "2026-01-01T00:00:02.000Z",
    },
    sourceLink: {
      id: "source-link-1",
      sourceRepositoryId: "source-main",
      normalizedRootPath: ".",
      targetResourceVersionId: "version-prior",
      relationship: "PRIMARY",
      decisionId: "decision-seed",
      state: "ACTIVE",
      recordVersion: "1",
    },
    sourceRepository: {
      id: "source-main",
      provider: "github",
      providerRepositoryId: "repo-1",
      firstObservedSourceSnapshotId: "snapshot-1",
      recordVersion: "1",
    },
    identityDecision: {
      id: "decision-seed",
      resourceCandidateId: "candidate-1",
      outcome: "NEW_RESOURCE",
      matchedTierOrNull: null,
      confidenceOrNull: 1,
      identityPolicyVersion: "identity-v1",
      decisionSource: "HUMAN_COMMAND",
      state: "ACTIVE",
      recordVersion: "1",
    },
    candidateReviewState: {
      id: "review-1",
      groupIdOrNull: "group-1",
      resourceCandidateId: "candidate-1",
      reviewState: "RESOLVED",
      supersededByReviewIdOrNull: null,
      recordVersion: "1",
    },
    candidateRoot: {
      id: "root-1",
      groupId: "group-1",
      classificationRunId: "run-1",
      sourceSnapshotId: "snapshot-m04",
      normalizedRootPath: ".",
      candidateRootFingerprint: sha,
      candidateContentFingerprint: contentSha,
      state: "ACTIVE",
      recordVersion: "1",
    },
  };
  const m02 = {
    handoffMarkerId: "handoff-1",
    controllingM02JobId: "job-1",
    identityDecisionId: "decision-seed",
    m02ReviewStateId: "review-1",
    resourceCandidateId: "candidate-1",
    resourceIdentityId: "resource-existing",
    resourceVersionIdentityId: "version-prior",
    resourceVersionObservationId: "observation-1",
    resourceSourceLinkId: "source-link-1",
    sourceRepositoryId: "source-main",
    candidateRootId: "root-1",
    sourceSnapshotId: "snapshot-m04",
    sourceRevision,
    candidateContentFingerprint: contentSha,
    firstObservedSourceSnapshotId: "snapshot-m04",
    firstObservedSourceRevision: sourceRevision,
  } as const;
  const sourceRefBase = {
    kind: "INVENTORY_ABSENCE" as const,
    sourceSnapshotId: m02.sourceSnapshotId,
    candidateRootId: m02.candidateRootId,
    ownershipTopologyFingerprint:
      expectedPredecessorState.fingerprintExpectations.ownershipTopology,
    acquisitionResultFingerprint:
      expectedPredecessorState.fingerprintExpectations.acquisitionResult,
    predicate: "CHANGELOG_SELECTOR_SET_EMPTY" as const,
    evaluatedSelectorPaths: ["CHANGELOG.md"],
    contentHash: hash({ kind: "ABSENCE", path: "CHANGELOG.md" }),
    excerptHashOrNull: null,
    excerptOrNull: null,
  };
  const sourceRef = { ...sourceRefBase, id: `src_${hash(sourceRefBase)}` };
  const sourceReferenceIds = [sourceRef.id];
  const extractorBase = {
    kind: "DETERMINISTIC_PARSER" as const,
    name: "deterministic-parser",
    semanticVersion: "1.0.0",
    ownedFieldKeys: [...M03_FIELD_KEYS],
    configurationFingerprint: sha,
    codeBundleFingerprint: sha,
  };
  const extractorRef = { ...extractorBase, id: `xtr_${hash(extractorBase)}` };
  const fieldFor = (fieldKey: (typeof M03_FIELD_KEYS)[number]) => {
    const semantic = (proposalKind: string, text: string) => ({
      text,
      normalizedKey: textKey(text),
      proposalKind,
      targetFieldKey: fieldKey,
      taxonomyBinding: {
        mappingState: "TAXONOMY_CANDIDATE",
        taxonomyIdOrNull: null,
        taxonomyRegistryVersion: M03_POLICY_VERSIONS.taxonomyRegistryVersion,
        taxonomyRegistryFingerprint: M03_POLICY_VERSIONS.taxonomyRegistryFingerprint,
      },
      sourceReferenceIds,
    });
    const list = (candidateValue: Readonly<Record<string, unknown>>, normalizedKey: string) => ({
      candidateValue,
      value: [candidateValue],
      normalizedKey,
    });
    switch (fieldKey) {
      case "canonical_skill_name": {
        const candidateValue = { displayName: "Ark", normalizedName: "ark", sourceReferenceIds };
        return { candidateValue, value: candidateValue, normalizedKey: "name:ark" };
      }
      case "creator_candidates":
      case "organization_candidates": {
        const kind = fieldKey === "creator_candidates" ? "CREATOR" : "ORGANIZATION";
        return list(
          {
            kind,
            displayName: "Ark",
            normalizedHandleOrNull: null,
            basis: "SOURCE_DECLARATION",
            verificationState: "UNVERIFIED",
            sourceReferenceIds,
          },
          `attribution:${kind}:ark`,
        );
      }
      case "version": {
        const candidateValue = {
          versionLabel: "1.0.0",
          normalizedVersionOrNull: "1.0.0",
          versionSource: "SEMVER_RELEASE",
          releaseChannel: "STABLE",
          sourceReferenceIds,
        };
        return {
          candidateValue,
          value: {
            state: "RESOLVED",
            selectedOrNull: candidateValue,
            preferredCandidateIdOrNull: null,
          },
          normalizedKey: "version:1.0.0",
        };
      }
      case "source_revision": {
        const candidateValue = {
          provider: "GITHUB",
          providerRepositoryId: "repo-1",
          sourceSnapshotId: m02.sourceSnapshotId,
          immutableRevision: m02.sourceRevision,
          resourceVersionObservationId: m02.resourceVersionObservationId,
          resourceSourceLinkId: m02.resourceSourceLinkId,
          sourceReferenceIds,
        };
        return {
          candidateValue,
          value: candidateValue,
          normalizedKey: `revision:${m02.sourceRevision}`,
        };
      }
      case "license": {
        const candidateValue = {
          spdxExpressionOrNull: "MIT",
          customTextHashOrNull: null,
          sourceReferenceIds,
        };
        return {
          candidateValue,
          value: {
            state: "CONFIRMED",
            selectedOrNull: candidateValue,
            preferredCandidateIdOrNull: null,
          },
          normalizedKey: "license:MIT",
        };
      }
      case "categories": {
        const candidateValue = {
          label: "Tools",
          normalizedLabel: "tools",
          mappingState: "TAXONOMY_CANDIDATE",
          taxonomyIdOrNull: null,
          taxonomyRegistryVersion: M03_POLICY_VERSIONS.taxonomyRegistryVersion,
          taxonomyRegistryFingerprint: M03_POLICY_VERSIONS.taxonomyRegistryFingerprint,
          sourceReferenceIds,
        };
        return list(candidateValue, "taxonomy:tools");
      }
      case "outcome_candidate":
      case "capabilities":
      case "tasks":
      case "use_cases":
      case "target_user_candidates": {
        const proposalKind = {
          outcome_candidate: "OUTCOME",
          capabilities: "CAPABILITY",
          tasks: "TASK",
          use_cases: "USE_CASE",
          target_user_candidates: "TARGET_USER",
        }[fieldKey];
        const candidateValue = semantic(proposalKind, "Automates work");
        const normalizedKey = `semantic:${proposalKind}:${candidateValue.normalizedKey}`;
        if (fieldKey === "outcome_candidate")
          return { candidateValue, value: candidateValue, normalizedKey };
        if (fieldKey === "target_user_candidates")
          return {
            candidateValue,
            value: { targetUsers: [candidateValue], bestFor: [], notIdealFor: [] },
            normalizedKey,
          };
        return list(candidateValue, normalizedKey);
      }
      case "installation": {
        const candidateValue = {
          ordinal: 0,
          pathKind: "EXPLICIT_COMMANDS",
          labelOrNull: null,
          startConditionOrNull: null,
          inferredMechanismOrNull: null,
          prerequisites: [],
          commands: [
            {
              ordinal: 0,
              languageTagOrNull: null,
              commandTextState: "PRESENT",
              commandTextOrNull: "ark",
              sourceContentHash: sha,
              sourceReferenceIds,
              safetyIndicators: [],
            },
          ],
          completionCueOrNull: null,
          sourceReferenceIds,
        };
        return {
          candidateValue,
          value: { state: "EXPLICIT_COMPLETE", paths: [candidateValue] },
          normalizedKey: `struct:${hash(withoutSourceIds(candidateValue))}`,
        };
      }
      case "configuration":
        return list(
          {
            name: "mode",
            normalizedName: "mode",
            requiredness: "OPTIONAL",
            valueKind: "STRING",
            secretSensitivity: "NON_SECRET",
            defaultPresent: false,
            defaultValueOrNull: null,
            sourceReferenceIds,
          },
          "configuration:mode",
        );
      case "dependencies": {
        const candidateValue = {
          kind: "PACKAGE",
          ecosystemOrNull: "NPM",
          name: "pkg",
          normalizedName: "pkg",
          declaredConstraintOrNull: null,
          scope: "REQUIRED",
          directness: "DIRECT_DECLARATION",
          sourceReferenceIds,
        };
        const { name: _name, sourceReferenceIds: _ids, ...identity } = candidateValue;
        void _name;
        void _ids;
        return list(candidateValue, `struct:${hash(identity)}`);
      }
      case "external_services":
        return list(
          {
            serviceName: "API",
            normalizedServiceName: "api",
            basis: "EXPLICIT_DECLARATION",
            requiredness: "OPTIONAL",
            sourceReferenceIds,
          },
          "service:api",
        );
      case "permissions": {
        const candidateValue = {
          kind: "NETWORK_ACCESS",
          evidenceLevel: "EXPLICIT",
          scopeOrNull: null,
          absenceClaim: false,
          sourceReferenceIds,
        };
        return list(candidateValue, `struct:${hash(withoutSourceIds(candidateValue))}`);
      }
      case "compatibility": {
        const candidateValue = {
          subjectKind: "PLATFORM",
          subject: "Web",
          normalizedSubject: "web",
          constraintOrNull: null,
          evidenceClass: "SOURCE_DECLARATION",
          support: "SUPPORTED",
          sourceReferenceIds,
        };
        const { subject: _subject, sourceReferenceIds: _ids, ...identity } = candidateValue;
        void _subject;
        void _ids;
        return list(candidateValue, `struct:${hash(identity)}`);
      }
      case "limitations": {
        const candidateValue = {
          text: "No offline mode",
          normalizedKey: "no offline mode",
          kind: "EXPLICIT_LIMITATION",
          sourceAIProposalIdOrNull: null,
          sourceReferenceIds,
        };
        return list(candidateValue, "limitation:EXPLICIT_LIMITATION:no offline mode");
      }
      case "maintenance_signals": {
        const candidateValue = { kind: "ARCHIVED", value: false, sourceReferenceIds };
        return {
          candidateValue,
          value: {
            archived: false,
            providerUpdatedAtOrNull: null,
            matchingReleaseOrTagDateOrNull: null,
            changelogPresent: false,
            currentChangelogEntryOrNull: null,
            explicitDeprecation: null,
            predecessorMetadataComplete: true,
            sourceReferenceIds,
          },
          normalizedKey: `struct:${hash(withoutSourceIds(candidateValue))}`,
        };
      }
    }
  };
  const fieldEntries = M03_FIELD_KEYS.map((fieldKey) => {
    if (fieldKey === "target_user_candidates") {
      return {
        deterministicCandidate: null,
        field: {
          fieldKey,
          value: { targetUsers: [], bestFor: [], notIdealFor: [] },
          status: "MISSING" as const,
          claimClass: "NO_CLAIM" as const,
          confidence: null,
          deterministicCandidateIds: [],
          aiProposalIds: [],
          evidenceIds: [],
          conflictIds: [],
          warningCodes: [],
          extractorRefs: [extractorRef.id],
        },
      };
    }
    const { candidateValue, value, normalizedKey } = fieldFor(fieldKey);
    const payload = {
      fieldKey,
      value: candidateValue,
      normalizedKey,
      extractorRefId: extractorRef.id,
      supportNature: "EXACT" as const,
      claimClass: "SOURCE_FACT" as const,
      sourceType: "INVENTORY_ABSENCE" as const,
      sourceReferenceIds,
      confidence: 1,
      warningCodes: [],
    };
    const candidateFingerprint = hash(payload);
    const deterministicCandidate = {
      ...payload,
      id: `cand_${candidateFingerprint}`,
      candidateFingerprint,
    };
    const field = {
      fieldKey,
      value,
      status: "EXPLICIT" as const,
      claimClass: "SOURCE_FACT" as const,
      confidence: 1,
      deterministicCandidateIds: [deterministicCandidate.id],
      aiProposalIds: [],
      evidenceIds: sourceReferenceIds,
      conflictIds: [],
      warningCodes: [],
      extractorRefs: [extractorRef.id],
    };
    return { deterministicCandidate, field };
  });
  const analysisConfiguration = {
    mode: "DISABLED" as const,
    operation: "NORMALIZE_STRUCTURED_EXTRACTION" as const,
    providerAdapterNameOrNull: null,
    providerAdapterVersionOrNull: null,
    providerNameOrNull: null,
    modelNameOrNull: null,
    deterministicSettings: {},
    subOperationPlan: [] as [],
  };
  const m02InputProjectionFingerprint = fingerprintM03M02InputProjectionV1(m02InputProjection);
  const inputFingerprint = hash({
    m02InputProjectionFingerprint,
    expectedPredecessorState,
    analysisConfiguration,
  });
  const analysisResultFingerprint = hash({ attempts: [], proposals: [] });
  const extractionId = deriveM03ExtractionIdV2({
    m02,
    inputFingerprint,
    analysisResultFingerprint,
  });
  const withoutOutputFingerprint = {
    schemaVersion: "M03_EXTRACTION_V2" as const,
    extractionId,
    requestFingerprint: hash({ extractionId }),
    inputFingerprint,
    m02,
    m02InputProjection,
    m02InputProjectionFingerprint,
    expectedPredecessorState,
    policyVersions: {
      ...M03_POLICY_VERSIONS,
      extractorRegistryFingerprint: M03_EXTRACTOR_REGISTRY_FINGERPRINTS.DISABLED,
    },
    analysisConfiguration,
    analysisConfigurationFingerprint: hash(analysisConfiguration),
    analysisResultFingerprint,
    sourceInventoryFingerprint: hash(sourceReferenceIds),
    sourceReferences: [sourceRef],
    extractorRefs: [extractorRef],
    deterministicCandidates: fieldEntries
      .map(({ deterministicCandidate }) => deterministicCandidate)
      .filter((candidate) => candidate !== null),
    conflicts: [],
    analysisAttempts: [],
    aiProposals: [],
    fields: fieldEntries.map(({ field }) => field),
    aggregateStatus: "COMPLETED" as const,
    m04Bindability: "BINDABLE" as const,
    laterProgressionBlockers: [],
    warningCodes: [],
    createdAt: "2026-01-01T00:00:03.000Z",
  };
  const bundle: StructuredExtractionBundleV2 = StructuredExtractionBundleV2Schema.parse({
    ...withoutOutputFingerprint,
    outputFingerprint: recomputeM03OutputFingerprint({
      ...withoutOutputFingerprint,
      outputFingerprint: "0".repeat(64),
    }),
  });
  const projected = projectEvidenceBinding(bundle);
  const semanticRequest = {
    schemaVersion: "M04_EVIDENCE_BINDING_REQUEST_V1" as const,
    extractionId: bundle.extractionId,
    expectedM03OutputFingerprint: bundle.outputFingerprint,
    expectedResourceIdentityId: bundle.m02.resourceIdentityId,
    expectedResourceVersionIdentityId: bundle.m02.resourceVersionIdentityId,
    expectedSourceSnapshotId: bundle.m02.sourceSnapshotId,
    expectedSourceRevision: bundle.m02.sourceRevision,
    expectedPredecessorState: bundle.expectedPredecessorState,
    evidencePolicyVersion: "m04-evidence-policy-v1" as const,
    materialFieldRegistryVersion: "m04-material-fields-v1" as const,
  };
  const bindingPreimage = {
    schemaVersion: "M04_BINDING_ID_V1" as const,
    extractionId: bundle.extractionId,
    logicalPayloadSha256: hash(m03LogicalProjection(bundle)),
    evidencePolicyVersion: semanticRequest.evidencePolicyVersion,
    materialFieldRegistryVersion: semanticRequest.materialFieldRegistryVersion,
    evidenceItemIds: projected.evidenceItems
      .map(({ id }) => id)
      .sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right))),
    claimIds: projected.claims.map(({ id }) => id),
    linkIds: projected.links.map(({ id }) => id),
    completenessId: projected.completeness.id,
  };
  const bindingId = `bnd_${hash(bindingPreimage)}` as const;
  const acceptedCore = {
    kind: "ACCEPTED" as const,
    bindingId,
    extractionId: bundle.extractionId,
    completenessId: projected.completeness.id,
  };
  return {
    schemaVersion: "M05_ACCEPTED_BINDING_SNAPSHOT_V1",
    bindingPreimage,
    acceptedResultRecord: {
      schemaVersion: "M04_RESULT_V1",
      resultId: `m4r_${hash(acceptedCore)}`,
      ...acceptedCore,
    },
    bundle,
    semanticRequest,
    evidenceItems: [...projected.evidenceItems].sort((left, right) =>
      Buffer.compare(Buffer.from(left.id), Buffer.from(right.id)),
    ),
    claims: [...projected.claims],
    links: [...projected.links],
    completeness: projected.completeness,
  };
}

async function generateFixtureClosure(mode: "DETERMINISTIC" | "AI_ASSISTED"): Promise<{
  readonly closure: M05HistoricalDraftClosureV1;
  readonly reader: InMemoryHistoricalDraftClosureReadPortV1;
}> {
  const snapshot = createEligibleSnapshotFixture();
  const reader = new InMemoryHistoricalDraftClosureReadPortV1();
  const providerConfig: NonNullable<M05PolicyArtifactsV1["providerConfigOrNull"]> = {
    providerConfigId: "provider-v1",
    provider: "historical-provider",
    model: "historical-model-v1",
    configurationRevision: "rev-1",
    selectionProfile: "M05_SELECTION_ONLY_V1",
  };
  const policies = new StaticDraftPolicyRegistryV1(mode === "AI_ASSISTED" ? [providerConfig] : []);
  const provider: DraftCompositionProviderPortV1 | undefined =
    mode === "AI_ASSISTED"
      ? {
          compose: (input) => {
            const bySection = new Map<string, string[]>();
            for (const entry of input.catalog) {
              const existing = bySection.get(entry.sectionKey);
              if (existing === undefined) bySection.set(entry.sectionKey, [entry.atomId]);
              else existing.push(entry.atomId);
            }
            const selections = M05_SECTION_KEYS.map((sectionKey) => ({
              sectionKey,
              atomIds: bySection.get(sectionKey) ?? [],
            }));
            return Promise.resolve({
              outputBytes: Buffer.from(
                JSON.stringify({ schemaVersion: "M05_COMPOSITION_V1", selections }),
                "utf8",
              ),
              inputTokensOrNull: 120,
              outputTokensOrNull: 48,
            });
          },
        }
      : undefined;
  const service = new DraftGenerationServiceV1(
    { readAcceptedBinding: () => Promise.resolve({ kind: "FOUND", snapshot }) },
    reader.asDraftPersistenceWrapper(),
    policies,
    provider,
    () => new Date("2026-01-01T00:01:00.000Z"),
    () => 1_767_225_660_000,
  );
  const request: GenerateDraftRequestV1 = {
    schemaVersion: "M05_GENERATE_DRAFT_REQUEST_V1",
    idempotencyKey: `m06-closure-${mode}`,
    bindingId: snapshot.acceptedResultRecord.bindingId,
    extractionId: snapshot.bundle.extractionId,
    expectedBindingFingerprint: snapshot.acceptedResultRecord.bindingId.slice(4),
    mode,
    regenerationToken: `gen-${mode}`,
    policyVersion: "m05-draft-policy-v1",
    methodologyVersion: "m05-draft-methodology-v1",
    promptBundleVersion: "m05-draft-prompt-v1",
    providerConfigIdOrNull: mode === "AI_ASSISTED" ? providerConfig.providerConfigId : null,
  };
  const result = await service.generate(Buffer.from(JSON.stringify(request), "utf8"));
  if (result.kind !== "ACCEPTED") {
    throw new Error(`Expected ACCEPTED draft generation result, got ${result.kind}`);
  }
  const read = await reader.readVerifiedClosure(
    result.revisionId,
    result.recordFingerprint,
    result.inputFingerprint,
  );
  if (read.kind !== "FOUND") {
    throw new Error(`Expected FOUND closure, got ${read.kind}`);
  }
  return { closure: read.closure, reader };
}

function resignClosure(closure: M05HistoricalDraftClosureV1): M05HistoricalDraftClosureV1 {
  const { recordFingerprint: _ignored, ...base } = closure;
  void _ignored;
  return {
    ...base,
    recordFingerprint: computeM05HistoricalDraftClosureRecordFingerprint(base),
  };
}

describe("M06 §5.1 M05 historical draft closure verification", () => {
  it("verifies a genuine deterministic M05 closure and returns an isolated copy", async () => {
    const { closure, reader } = await generateFixtureClosure("DETERMINISTIC");
    const result = await reader.readVerifiedClosure(
      closure.draftRevision.revisionId,
      closure.draftRevision.recordFingerprint,
      closure.draftRevision.inputFingerprint,
    );
    expect(result.kind).toBe("FOUND");
    if (result.kind !== "FOUND") return;
    expect(result.closure).toEqual(closure);
    expect(result.closure).not.toBe(closure);
  });

  it("verifies a genuine AI_ASSISTED historical closure without requiring a live provider registry", async () => {
    const { closure } = await generateFixtureClosure("AI_ASSISTED");
    const verified = verifyM05HistoricalDraftClosureV1(
      closure,
      closure.draftRevision.revisionId,
      closure.draftRevision.recordFingerprint,
      closure.draftRevision.inputFingerprint,
    );
    expect(verified.kind).toBe("FOUND");
    if (verified.kind !== "FOUND") return;
    expect(verified.closure.canonicalRequest.mode).toBe("AI_ASSISTED");
    expect(verified.closure.policyArtifacts.providerConfigOrNull?.provider).toBe(
      "historical-provider",
    );
  });

  it("returns NOT_FOUND for unknown or malformed revision IDs and supports AUTHORITY_INVALID / UNAVAILABLE faults", async () => {
    const { closure, reader } = await generateFixtureClosure("DETERMINISTIC");
    await expect(
      reader.readVerifiedClosure(
        `drv_${"0".repeat(64)}`,
        closure.draftRevision.recordFingerprint,
        closure.draftRevision.inputFingerprint,
      ),
    ).resolves.toEqual({ kind: "NOT_FOUND" });
    await expect(
      reader.readVerifiedClosure(
        "not-a-valid-revision-id",
        closure.draftRevision.recordFingerprint,
        closure.draftRevision.inputFingerprint,
      ),
    ).resolves.toEqual({ kind: "NOT_FOUND" });

    reader.setFaultForTest("AUTHORITY_INVALID");
    await expect(
      reader.readVerifiedClosure(
        closure.draftRevision.revisionId,
        closure.draftRevision.recordFingerprint,
        closure.draftRevision.inputFingerprint,
      ),
    ).resolves.toEqual({ kind: "AUTHORITY_INVALID" });

    reader.setFaultForTest("UNAVAILABLE");
    await expect(
      reader.readVerifiedClosure(
        closure.draftRevision.revisionId,
        closure.draftRevision.recordFingerprint,
        closure.draftRevision.inputFingerprint,
      ),
    ).resolves.toEqual({ kind: "UNAVAILABLE" });
  });

  it("returns EXPECTED_REVISION_MISMATCH when expected revisionId, recordFingerprint, or inputFingerprint differs", async () => {
    const { closure } = await generateFixtureClosure("DETERMINISTIC");
    const wrongHash = "f".repeat(64);
    expect(
      verifyM05HistoricalDraftClosureV1(
        closure,
        `drv_${wrongHash}`,
        closure.draftRevision.recordFingerprint,
        closure.draftRevision.inputFingerprint,
      ),
    ).toEqual({ kind: "EXPECTED_REVISION_MISMATCH" });
    expect(
      verifyM05HistoricalDraftClosureV1(
        closure,
        closure.draftRevision.revisionId,
        wrongHash,
        closure.draftRevision.inputFingerprint,
      ),
    ).toEqual({ kind: "EXPECTED_REVISION_MISMATCH" });
    expect(
      verifyM05HistoricalDraftClosureV1(
        closure,
        closure.draftRevision.revisionId,
        closure.draftRevision.recordFingerprint,
        wrongHash,
      ),
    ).toEqual({ kind: "EXPECTED_REVISION_MISMATCH" });
  });

  it("returns INTEGRITY_FAILED for malformed input or tampering with any of the 9 fingerprints", async () => {
    const { closure } = await generateFixtureClosure("DETERMINISTIC");
    const wrongHash = "0".repeat(64);

    expect(
      verifyM05HistoricalDraftClosureV1(
        null,
        closure.draftRevision.revisionId,
        closure.draftRevision.recordFingerprint,
        closure.draftRevision.inputFingerprint,
      ),
    ).toEqual({ kind: "INTEGRITY_FAILED" });

    const topLevelFingerprintKeys = [
      "canonicalRequestFingerprint",
      "canonicalInputSha256",
      "sourceFingerprint",
      "policyFingerprint",
      "inputFingerprint",
      "generationFingerprint",
      "outputFingerprint",
      "recordFingerprint",
    ] as const;

    for (const key of topLevelFingerprintKeys) {
      const tampered = { ...structuredClone(closure), [key]: wrongHash };
      expect(
        verifyM05HistoricalDraftClosureV1(
          tampered,
          closure.draftRevision.revisionId,
          closure.draftRevision.recordFingerprint,
          closure.draftRevision.inputFingerprint,
        ),
        `tampered ${key}`,
      ).toEqual({ kind: "INTEGRITY_FAILED" });
    }

    const tamperedDraftRecordFp = structuredClone(closure);
    tamperedDraftRecordFp.draftRevision.recordFingerprint = wrongHash;
    expect(
      verifyM05HistoricalDraftClosureV1(
        resignClosure(tamperedDraftRecordFp),
        closure.draftRevision.revisionId,
        wrongHash,
        closure.draftRevision.inputFingerprint,
      ),
    ).toEqual({ kind: "INTEGRITY_FAILED" });
  });

  it("returns INTEGRITY_FAILED when inputManifest chunk hashes or canonicalInput bytes are tampered", async () => {
    const { closure, reader } = await generateFixtureClosure("DETERMINISTIC");

    const tamperedChunk = structuredClone(closure);
    tamperedChunk.inputManifest.chunkHashes = ["1".repeat(64)];
    const resignedChunk = resignClosure(tamperedChunk);
    reader.setRawClosureForTest(closure.draftRevision.revisionId, resignedChunk);
    await expect(
      reader.readVerifiedClosure(
        closure.draftRevision.revisionId,
        closure.draftRevision.recordFingerprint,
        closure.draftRevision.inputFingerprint,
      ),
    ).resolves.toEqual({ kind: "INTEGRITY_FAILED" });

    const tamperedCanonicalInput = structuredClone(closure);
    tamperedCanonicalInput.canonicalInput.source.bundle.createdAt = "2026-01-01T00:00:09.000Z";
    expect(
      verifyM05HistoricalDraftClosureV1(
        resignClosure(tamperedCanonicalInput),
        closure.draftRevision.revisionId,
        closure.draftRevision.recordFingerprint,
        closure.draftRevision.inputFingerprint,
      ),
    ).toEqual({ kind: "INTEGRITY_FAILED" });
  });

  it("returns INTEGRITY_FAILED when M04/M03 lineage, policy prompt artifact, or draft section bytes are tampered even if all 9 fingerprints are recomputed", async () => {
    const { closure } = await generateFixtureClosure("DETERMINISTIC");

    // 1. Tamper M03 bundle outputFingerprint / field value and rebuild closure fingerprints.
    const tamperedM03Source = structuredClone(closure.acceptedBindingSnapshot);
    tamperedM03Source.bundle.outputFingerprint = "e".repeat(64);
    const tamperedM03Closure = buildM05HistoricalDraftClosureV1({
      canonicalRequest: closure.canonicalRequest,
      draftRevision: closure.draftRevision,
      acceptedBindingSnapshot: tamperedM03Source,
      policyArtifacts: closure.policyArtifacts,
    });
    expect(
      verifyM05HistoricalDraftClosureV1(
        tamperedM03Closure,
        tamperedM03Closure.draftRevision.revisionId,
        tamperedM03Closure.draftRevision.recordFingerprint,
        tamperedM03Closure.draftRevision.inputFingerprint,
      ),
    ).toEqual({ kind: "INTEGRITY_FAILED" });

    // 2. Tamper M04 semanticRequest expectedPredecessorState and rebuild closure fingerprints.
    const tamperedM04Source = structuredClone(closure.acceptedBindingSnapshot);
    tamperedM04Source.semanticRequest.expectedPredecessorState.mutableRecordVersions.resourceIdentity =
      "99";
    const tamperedM04Closure = buildM05HistoricalDraftClosureV1({
      canonicalRequest: closure.canonicalRequest,
      draftRevision: closure.draftRevision,
      acceptedBindingSnapshot: tamperedM04Source,
      policyArtifacts: closure.policyArtifacts,
    });
    expect(
      verifyM05HistoricalDraftClosureV1(
        tamperedM04Closure,
        tamperedM04Closure.draftRevision.revisionId,
        tamperedM04Closure.draftRevision.recordFingerprint,
        tamperedM04Closure.draftRevision.inputFingerprint,
      ),
    ).toEqual({ kind: "INTEGRITY_FAILED" });

    // 3. Tamper trusted prompt bytes and recompute all 9 fingerprints + draftRevision fingerprints.
    const forgedPolicy = structuredClone(closure.policyArtifacts);
    forgedPolicy.promptUtf8Hex = Buffer.from("Untrusted forged system prompt", "utf8").toString(
      "hex",
    );
    const forgedPolicyFp = fingerprintM05({
      policyVersion: forgedPolicy.policyVersion,
      methodologyVersion: forgedPolicy.methodologyVersion,
      promptBundleVersion: forgedPolicy.promptBundleVersion,
      promptArtifactSha256: createHash("sha256")
        .update(Buffer.from(forgedPolicy.promptUtf8Hex, "hex"))
        .digest("hex"),
      atomTemplateArtifactSha256: createHash("sha256")
        .update(Buffer.from(forgedPolicy.atomTemplateUtf8Hex, "hex"))
        .digest("hex"),
      providerConfigFingerprintOrNull: null,
    });
    const forgedInputFp = fingerprintM05({
      schemaVersion: "M05_INPUT_V1",
      sourceFingerprint: closure.sourceFingerprint,
      policyFingerprint: forgedPolicyFp,
    });
    const forgedGenFp = fingerprintM05({
      schemaVersion: "M05_GENERATION_V1",
      inputFingerprint: forgedInputFp,
      mode: closure.canonicalRequest.mode,
      regenerationToken: closure.canonicalRequest.regenerationToken,
    });
    const forgedDraft = structuredClone(closure.draftRevision);
    forgedDraft.policyFingerprint = forgedPolicyFp;
    forgedDraft.inputFingerprint = forgedInputFp;
    forgedDraft.generationFingerprint = forgedGenFp;
    forgedDraft.provenanceIndex.policy.promptArtifactSha256 = createHash("sha256")
      .update(Buffer.from(forgedPolicy.promptUtf8Hex, "hex"))
      .digest("hex");
    forgedDraft.outputFingerprint = fingerprintM05({
      schemaVersion: "M05_OUTPUT_V1",
      label: forgedDraft.label,
      state: forgedDraft.state,
      sections: forgedDraft.sections,
      provenanceIndex: forgedDraft.provenanceIndex,
    });
    forgedDraft.revisionId = `drv_${fingerprintM05({
      schemaVersion: "M05_REVISION_ID_V1",
      generationFingerprint: forgedGenFp,
      outputFingerprint: forgedDraft.outputFingerprint,
    })}`;
    const { recordFingerprint: _rf, ...forgedDraftBase } = forgedDraft;
    void _rf;
    forgedDraft.recordFingerprint = fingerprintM05(forgedDraftBase);
    const forgedPolicyClosure = buildM05HistoricalDraftClosureV1({
      canonicalRequest: closure.canonicalRequest,
      draftRevision: forgedDraft,
      acceptedBindingSnapshot: closure.acceptedBindingSnapshot,
      policyArtifacts: forgedPolicy,
    });
    expect(
      verifyM05HistoricalDraftClosureV1(
        forgedPolicyClosure,
        forgedPolicyClosure.draftRevision.revisionId,
        forgedPolicyClosure.draftRevision.recordFingerprint,
        forgedPolicyClosure.draftRevision.inputFingerprint,
      ),
    ).toEqual({ kind: "INTEGRITY_FAILED" });

    // 4. Integrity failure takes precedence over EXPECTED_REVISION_MISMATCH.
    expect(
      verifyM05HistoricalDraftClosureV1(
        forgedPolicyClosure,
        `drv_${"0".repeat(64)}`,
        "0".repeat(64),
        "0".repeat(64),
      ),
    ).toEqual({ kind: "INTEGRITY_FAILED" });
  });
});
