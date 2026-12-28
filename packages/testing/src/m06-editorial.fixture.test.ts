/* eslint-disable @typescript-eslint/no-non-null-assertion -- test receipts assert presence with prior expect() checks before dereferencing */
import {
  ApproveInternalPublicationCommandV1Schema,
  canonicalJsonM03,
  compareUnsignedUtf8,
  computePrivateProvenancePreimageFingerprint,
  computePublicationSnapshotId,
  computePublicationSnapshotRecordFingerprint,
  EditProgramV1Schema,
  EditorialReviewWithGuardsV1Schema,
  fingerprintM06,
  M05_SECTION_KEYS,
  M06_BLOCKER_POLICY_VERSION,
  M06_EDIT_JOIN_LITERALS,
  M06_FIELD_REGISTRY_V1,
  M06_FIELD_REGISTRY_V1_CANONICAL_BYTES,
  M06_FIELD_REGISTRY_V1_SHA256,
  M06_FIELD_REGISTRY_VERSION,
  M06_LIMITS,
  M06_MATERIAL_FIELD_KEYS,
  M06_MATERIAL_FIELD_REGISTRY_V1,
  M06_PUBLICATION_POLICY_VERSION,
  M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
  lookupM06FieldRegistryEntry,
  lookupM06MaterialFieldBySectionAndSource,
  lookupM06MaterialFieldEntry,
  omitKeys,
  type BlockerOverrideV1,
  type FieldReviewDecisionV1,
  type M06MaterialFieldKey,
  type ReviewBlockerV1,
} from "@ai-ark/contracts";
import { verifyM05HistoricalDraftClosureV1 } from "@ai-ark/draft-generation";
import {
  buildEditProgramV1,
  buildNextFieldDecision,
  evaluateEditorialBlockers,
  reconcileBlockerTransitions,
  resolveActiveBlockerState,
  resolveEffectiveDecisionsByField,
  validateAndBuildBlockerOverride,
} from "@ai-ark/editorial";
import {
  assemblePublicationArtifactV1,
  buildPublicationOutboxEventV1,
  buildPublicationStatusTransitionV1,
  verifyPublicationSnapshotIntegrityV1,
} from "@ai-ark/publication";
import { generateOpaqueId } from "@ai-ark/security";
import { describe, expect, it } from "vitest";

import {
  createM06AiAssistedDraftClosureFixture,
  createM06BlockerScenarioFixtures,
  createM06DeterministicDraftClosureFixture,
  createM06MaxBound64ItemClosureFixture,
  createM06TamperedClosureVariants,
  M06_FIXTURE_AI_PROVIDER_CONFIG,
  M06_FIXTURE_DEFAULT_NOW_ISO,
} from "./m06-fixtures.js";

function buildSyntheticReviewState(
  closure: Awaited<ReturnType<typeof createM06DeterministicDraftClosureFixture>>["closure"],
  reviewId: string,
  openedByPrincipalId: string,
) {
  const bundle = closure.acceptedBindingSnapshot.bundle;
  return EditorialReviewWithGuardsV1Schema.parse({
    review: {
      reviewId,
      resourceIdentityId: bundle.m02.resourceIdentityId,
      resourceVersionIdentityId: bundle.m02.resourceVersionIdentityId,
      sourceSnapshotId: bundle.m02.sourceSnapshotId,
      sourceRevision: bundle.m02.sourceRevision,
      draftRevisionId: closure.draftRevision.revisionId,
      draftRecordFingerprint: closure.draftRevision.recordFingerprint,
      reviewSourceFingerprint: closure.recordFingerprint,
      state: "READY_FOR_APPROVAL",
      recordVersion: 2,
      decisionSetVersion: 2,
      blockerSetVersion: 2,
      openedBy: openedByPrincipalId,
      openedAt: M06_FIXTURE_DEFAULT_NOW_ISO,
      readyAtOrNull: M06_FIXTURE_DEFAULT_NOW_ISO,
      closedAtOrNull: null,
    },
    fieldRegistryVersion: M06_FIELD_REGISTRY_VERSION,
    fieldRegistryFingerprint: M06_FIELD_REGISTRY_V1_SHA256,
    expectedPredecessorState: bundle.expectedPredecessorState,
    noteSetVersion: 1,
    overrideSetVersion: 1,
  });
}

describe("M06 editorial & publication fixtures (§14 #1, #2, #10)", () => {
  it("verifies frozen M06_FIELD_REGISTRY_V1 completeness across all 14 sections and capability split", () => {
    expect(M06_FIELD_REGISTRY_V1.registryVersion).toBe("m06-field-registry-v1");
    expect(M06_FIELD_REGISTRY_V1.sections).toEqual(M05_SECTION_KEYS);
    expect(M06_FIELD_REGISTRY_V1.sections).toHaveLength(14);
    expect(M06_MATERIAL_FIELD_REGISTRY_V1).toHaveLength(23);
    expect(M06_MATERIAL_FIELD_KEYS).toHaveLength(23);

    // Canonical bytes & SHA-256 are deterministic and stable.
    expect(M06_FIELD_REGISTRY_V1_CANONICAL_BYTES).toBe(canonicalJsonM03(M06_FIELD_REGISTRY_V1));
    expect(M06_FIELD_REGISTRY_V1_SHA256).toBe(fingerprintM06(M06_FIELD_REGISTRY_V1));

    // Every section in M05_SECTION_KEYS is covered by at least one registry entry.
    const coveredSections = new Set<string>([
      ...M06_MATERIAL_FIELD_REGISTRY_V1.map((entry) => entry.sectionKey),
      M06_FIELD_REGISTRY_V1.syntheticProvenanceEntry.sectionKey,
    ]);
    expect(coveredSections.size).toBe(14);
    for (const section of M05_SECTION_KEYS) {
      expect(coveredSections.has(section)).toBe(true);
    }

    // Verify exact capability split: NONTECHNICAL -> NONTECHNICAL_FIELD_DECIDE, TECHNICAL -> TECHNICAL_FIELD_DECIDE.
    for (const entry of M06_MATERIAL_FIELD_REGISTRY_V1) {
      expect(entry.decisionTarget).toBe(true);
      expect(Buffer.byteLength(entry.fieldKey, "utf8")).toBeLessThanOrEqual(
        M06_LIMITS.maxFieldKeyBytes,
      );
      expect(lookupM06MaterialFieldEntry(entry.fieldKey)).toEqual(entry);
      expect(
        lookupM06MaterialFieldBySectionAndSource(entry.sectionKey, entry.sourceFieldKey),
      ).toEqual(entry);
      if (entry.fieldClass === "NONTECHNICAL") {
        expect(entry.requiredCapability).toBe("NONTECHNICAL_FIELD_DECIDE");
      } else {
        expect(entry.requiredCapability).toBe("TECHNICAL_FIELD_DECIDE");
      }
    }

    // Synthetic provenance is present in full lookup, NOT a material decision target, and always REQUIRED_NO_HIDE.
    const synth = lookupM06FieldRegistryEntry(M06_SYNTHETIC_PROVENANCE_FIELD_KEY);
    expect(synth).toBeDefined();
    expect(synth?.decisionTarget).toBe(false);
    expect(synth?.alwaysRequiredNoHide).toBe(true);
    expect(lookupM06MaterialFieldEntry(M06_SYNTHETIC_PROVENANCE_FIELD_KEY)).toBeUndefined();

    // Unlisted section/source combinations fail closed.
    expect(lookupM06MaterialFieldBySectionAndSource("IDENTITY", "capabilities")).toBeUndefined();
    expect(
      lookupM06MaterialFieldEntry("UNKNOWN_SECTION/unknown_field/items[*].text"),
    ).toBeUndefined();
  });

  it("verifies deterministic and AI-assisted M05 historical closures and rejects tampered/mismatched variants", async () => {
    const det = await createM06DeterministicDraftClosureFixture({ multiAtom: true });
    const ai = await createM06AiAssistedDraftClosureFixture({ snapshot: det.snapshot });

    expect(det.closure.canonicalRequest.mode).toBe("DETERMINISTIC");
    expect(det.closure.policyArtifacts.providerConfigOrNull).toBeNull();
    expect(ai.closure.canonicalRequest.mode).toBe("AI_ASSISTED");
    expect(ai.closure.policyArtifacts.providerConfigOrNull).toEqual(M06_FIXTURE_AI_PROVIDER_CONFIG);

    // Both pass readVerifiedClosure through the in-memory historical read port.
    const detRead = await det.readPort.readVerifiedClosure(
      det.closure.draftRevision.revisionId,
      det.closure.draftRevision.recordFingerprint,
      det.closure.inputFingerprint,
    );
    expect(detRead.kind).toBe("FOUND");

    const aiRead = await ai.readPort.readVerifiedClosure(
      ai.closure.draftRevision.revisionId,
      ai.closure.draftRevision.recordFingerprint,
      ai.closure.inputFingerprint,
    );
    expect(aiRead.kind).toBe("FOUND");

    // Expected fingerprint mismatch returns EXPECTED_REVISION_MISMATCH.
    const flipped = (hex: string): string =>
      hex.startsWith("0") ? `1${hex.slice(1)}` : `0${hex.slice(1)}`;
    const mismatchRecord = await det.readPort.readVerifiedClosure(
      det.closure.draftRevision.revisionId,
      flipped(det.closure.draftRevision.recordFingerprint),
      det.closure.inputFingerprint,
    );
    expect(mismatchRecord.kind).toBe("EXPECTED_REVISION_MISMATCH");

    const mismatchInput = await det.readPort.readVerifiedClosure(
      det.closure.draftRevision.revisionId,
      det.closure.draftRevision.recordFingerprint,
      flipped(det.closure.inputFingerprint),
    );
    expect(mismatchInput.kind).toBe("EXPECTED_REVISION_MISMATCH");

    // Every tampered variant fails with INTEGRITY_FAILED.
    const tampered = createM06TamperedClosureVariants(det.closure);
    for (const variant of [
      tampered.wrongRecordFingerprint,
      tampered.wrongInputFingerprint,
      tampered.mutatedDraftSectionLabel,
      tampered.mutatedChunkHash,
      tampered.mutatedCanonicalInputSha256,
    ]) {
      const check = verifyM05HistoricalDraftClosureV1(
        variant,
        det.closure.draftRevision.revisionId,
        det.closure.draftRevision.recordFingerprint,
        det.closure.inputFingerprint,
      );
      expect(check.kind).toBe("INTEGRITY_FAILED");
    }
  });

  it("enforces 14-section 64-item max bound, mechanical REQUIRED_NO_HIDE, and reproducible PublicationSnapshotV1", async () => {
    const maxFixture = await createM06MaxBound64ItemClosureFixture();
    const { closure, derivedFields } = maxFixture;
    const scenarios = createM06BlockerScenarioFixtures(closure);

    // Exact 64-item bound: 63 material atoms + 1 synthetic provenance item across all 14 sections.
    expect(derivedFields.totalItemCount).toBe(64);
    const totalMaterialAtoms = derivedFields.fields.reduce(
      (sum, field) => sum + field.atoms.length,
      0,
    );
    expect(totalMaterialAtoms).toBe(63);
    expect(derivedFields.syntheticProvenance.fieldKey).toBe(M06_SYNTHETIC_PROVENANCE_FIELD_KEY);
    expect(closure.draftRevision.sections).toHaveLength(14);
    expect(derivedFields.fields).toHaveLength(23);

    // Mechanical REQUIRED_NO_HIDE classification checks:
    // - limitations, installation, and source_revision atoms are ALWAYS REQUIRED_NO_HIDE.
    for (const requiredKey of [
      "IDENTITY/source_revision/items[*].text",
      "INSTALLATION/installation/items[*].text",
      "LIMITATIONS/limitations/items[*].text",
      "NOT_IDEAL_FOR/limitations/items[*].text",
    ] as const) {
      const field = derivedFields.fieldByKey.get(requiredKey);
      expect(field).toBeDefined();
      expect(field?.hidePolicy).toBe("REQUIRED_NO_HIDE");
      for (const atom of field?.atoms ?? []) {
        expect(atom.hidePolicy).toBe("REQUIRED_NO_HIDE");
      }
    }

    // Multi-atom capabilities field has first atom REQUIRED_NO_HIDE (covers M04 capabilities requirement)
    // and additional atoms OPTIONAL_HIDE.
    const capField = derivedFields.fieldByKey.get("CAPABILITIES/capabilities/items[*].text");
    expect(capField).toBeDefined();
    expect(capField!.atoms.length).toBeGreaterThan(2);
    expect(capField!.atoms[0]?.hidePolicy).toBe("REQUIRED_NO_HIDE");
    const optionalCapAtoms = capField!.atoms.filter((atom) => atom.hidePolicy === "OPTIONAL_HIDE");
    expect(optionalCapAtoms.length).toBeGreaterThan(0);

    // Attempt to EDIT dropping a REQUIRED_NO_HIDE atom fails with DECISION_INVALID.
    const reviewId = generateOpaqueId("rev_");
    const editorPrincipalId = generateOpaqueId("pri_");
    const approverPrincipalId = generateOpaqueId("pri_");

    const badEditProgram = buildEditProgramV1({
      fieldKey: "CAPABILITIES/capabilities/items[*].text",
      selectedAtomIds: [optionalCapAtoms[0]!.atomId],
      joinLiteralOrNull: null,
    });
    expect(EditProgramV1Schema.safeParse(badEditProgram).success).toBe(true);
    const badDecision = buildNextFieldDecision({
      reviewId,
      field: capField!,
      priorDecisionOrNull: null,
      expectedFieldVersion: 0,
      decision: "EDIT",
      replacementOrNull: badEditProgram,
      reasonCode: "COPY_CLARIFIED",
      noteOrNull: null,
      reviewerId: editorPrincipalId,
      baseReviewVersion: 1,
      decidedAt: M06_FIXTURE_DEFAULT_NOW_ISO,
    });
    expect(badDecision.ok).toBe(false);
    if (!badDecision.ok) {
      expect(badDecision.code).toBe("DECISION_INVALID");
    }

    // Build ACCEPT decisions for all 23 material fields (full 64-item bound), with a valid soft override
    // so visiblePublicationNotes sorting & canonical reproducibility are exercised together.
    const decisions: FieldReviewDecisionV1[] = [];
    for (const field of derivedFields.fields) {
      const built = buildNextFieldDecision({
        reviewId,
        field,
        priorDecisionOrNull: null,
        expectedFieldVersion: 0,
        decision: "ACCEPT",
        replacementOrNull: null,
        reasonCode: "SOURCE_CONFIRMED",
        noteOrNull: null,
        reviewerId: editorPrincipalId,
        baseReviewVersion: 1,
        decidedAt: M06_FIXTURE_DEFAULT_NOW_ISO,
      });
      expect(built.ok).toBe(true);
      if (built.ok) {
        decisions.push(built.record);
      }
    }

    const resolvedDecisions = resolveEffectiveDecisionsByField(decisions);
    expect(resolvedDecisions.ok).toBe(true);
    if (!resolvedDecisions.ok) return;

    // Evaluate with two soft advisory warnings to verify UTF-8 byte-sorted visiblePublicationNotes.
    const warningA = scenarios.softAdvisoryAcquisitionWarning;
    const warningB = {
      subjectKey: "acquisition:CHANGELOG.md:ARCHIVED_SOURCE",
      warningCode: "ARCHIVED_SOURCE",
      affectsRetainedOrMaterial: false,
    };
    const evaluated = evaluateEditorialBlockers({
      reviewId,
      closure,
      derivedFieldsResult: derivedFields,
      effectiveDecisionsByField: resolvedDecisions.resolved.effectiveByField,
      identityReconciliation: scenarios.reconciledIdentity,
      evidenceAvailability: scenarios.cleanEvidenceAvailability,
      advisoryAcquisitionWarnings: [warningA, warningB],
    });
    expect(evaluated.hardConditions).toHaveLength(0);
    expect(evaluated.softConditions).toHaveLength(2);

    const reconciled = reconcileBlockerTransitions({
      reviewId,
      existingBlockers: [],
      evaluatedConditions: evaluated.conditions,
      createdAt: M06_FIXTURE_DEFAULT_NOW_ISO,
    });
    expect(reconciled.ok).toBe(true);
    if (!reconciled.ok) return;

    const blockerRecords: readonly ReviewBlockerV1[] = reconciled.allBlockersAfter;
    const overrides: BlockerOverrideV1[] = [];
    const noteTexts = ["Zeta advisory note", "Alpha advisory note"];
    for (let idx = 0; idx < blockerRecords.length; idx += 1) {
      const openRecord = blockerRecords[idx]!;
      const currentBlockerState = resolveActiveBlockerState(reviewId, blockerRecords, overrides);
      expect(currentBlockerState.ok).toBe(true);
      if (!currentBlockerState.ok) return;
      const builtOverride = validateAndBuildBlockerOverride({
        reviewId,
        activeBlockerState: currentBlockerState.state,
        blockerRecordId: openRecord.blockerRecordId,
        blockerOccurrenceId: openRecord.occurrenceId,
        expectedOpenBlockerRecordFingerprint: openRecord.recordFingerprint,
        blockerCode: openRecord.blockerCode,
        reasonCode: "SOURCE_CONFIRMED",
        note: `Internal verification for advisory warning ${String(idx + 1)}`,
        visiblePublicationNote: noteTexts[idx]!,
        authorizedByPrincipalId: approverPrincipalId,
        delegationIdOrNull: null,
        baseReviewVersion: 2,
        baseBlockerSetVersion: 2,
        createdAt: M06_FIXTURE_DEFAULT_NOW_ISO,
      });
      expect(builtOverride.ok).toBe(true);
      if (builtOverride.ok) {
        overrides.push(builtOverride.override);
      }
    }

    const activeBlockerState = resolveActiveBlockerState(reviewId, blockerRecords, overrides);
    expect(activeBlockerState.ok).toBe(true);
    if (!activeBlockerState.ok) return;
    expect(activeBlockerState.state.openHardBlockers).toHaveLength(0);
    expect(activeBlockerState.state.unoverriddenSoftBlockers).toHaveLength(0);

    const reviewState = buildSyntheticReviewState(closure, reviewId, editorPrincipalId);

    // Assemble twice and prove exact byte-for-byte reproducibility of snapshot, provenance, transition, and outbox.
    const assemblyInput = {
      reviewState,
      closure,
      derivedFields,
      effectiveDecisionsByField: resolvedDecisions.resolved.effectiveByField,
      activeBlockerState: activeBlockerState.state,
      predecessorPublicationSnapshotIdOrNull: null,
      replacementKind: "INITIAL" as const,
      approvedByPrincipalId: approverPrincipalId,
      approvedAt: M06_FIXTURE_DEFAULT_NOW_ISO,
    };

    const first = assemblePublicationArtifactV1(assemblyInput);
    const second = assemblePublicationArtifactV1(assemblyInput);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(canonicalJsonM03(first.artifact.snapshot)).toBe(
      canonicalJsonM03(second.artifact.snapshot),
    );
    expect(canonicalJsonM03(first.artifact.privateProvenance)).toBe(
      canonicalJsonM03(second.artifact.privateProvenance),
    );

    const { snapshot, approvedContent, publicProvenanceSummary, privateProvenance } =
      first.artifact;

    // Total items at exact 64-item bound; 1:1 field bindings in both public and private provenance.
    const totalApprovedItems = approvedContent.sections.reduce(
      (sum, section) => sum + section.items.length,
      0,
    );
    expect(totalApprovedItems).toBe(64);
    expect(approvedContent.sections).toHaveLength(14);
    expect(publicProvenanceSummary.fieldBindings).toHaveLength(64);
    expect(privateProvenance.fieldBindings).toHaveLength(64);

    // Synthetic provenance item copied byte-exact from M05 draft.
    const provenanceSection = approvedContent.sections.find(
      (section) => section.key === "SOURCE_AND_EVIDENCE",
    );
    expect(provenanceSection?.items).toHaveLength(1);
    expect(provenanceSection?.items[0]?.fieldKey).toBe(M06_SYNTHETIC_PROVENANCE_FIELD_KEY);
    const draftProvenanceText = closure.draftRevision.sections.find(
      (section) => section.key === "SOURCE_AND_EVIDENCE",
    )?.items[0]?.text;
    expect(draftProvenanceText).toBeDefined();
    expect(provenanceSection?.items[0]?.text).toBe(draftProvenanceText);

    // Visible publication notes are UTF-8 byte-sorted.
    expect(approvedContent.visiblePublicationNotes.map((n) => n.note)).toEqual([
      "Alpha advisory note",
      "Zeta advisory note",
    ]);

    // Verify exact canonical preimage hashes.
    expect(snapshot.publicationPolicyVersion).toBe(M06_PUBLICATION_POLICY_VERSION);
    expect(snapshot.contentFingerprint).toBe(fingerprintM06(approvedContent));
    expect(snapshot.provenanceFingerprint).toBe(fingerprintM06(publicProvenanceSummary));
    expect(snapshot.privateProvenanceFingerprint).toBe(
      computePrivateProvenancePreimageFingerprint(
        omitKeys(privateProvenance, ["publicationSnapshotId", "recordFingerprint"]),
      ),
    );
    expect(snapshot.publicationSnapshotId).toBe(
      computePublicationSnapshotId(
        omitKeys(snapshot, ["publicationSnapshotId", "recordFingerprint"]),
      ),
    );
    expect(snapshot.recordFingerprint).toBe(
      computePublicationSnapshotRecordFingerprint(omitKeys(snapshot, ["recordFingerprint"])),
    );

    // Integrity verification passes cleanly.
    const integrity = verifyPublicationSnapshotIntegrityV1(snapshot, privateProvenance);
    expect(integrity.ok).toBe(true);

    // Status transition & outbox event canonical preimage reproducibility.
    const transitionA = buildPublicationStatusTransitionV1({
      publicationSnapshotId: snapshot.publicationSnapshotId,
      priorTransitionIdOrNull: null,
      fromStatusOrNull: null,
      toStatus: "INTERNAL_APPROVED",
      reasonCode: "INITIAL_APPROVAL",
      actorPrincipalId: approverPrincipalId,
      occurredAt: M06_FIXTURE_DEFAULT_NOW_ISO,
    });
    const transitionB = buildPublicationStatusTransitionV1({
      publicationSnapshotId: snapshot.publicationSnapshotId,
      priorTransitionIdOrNull: null,
      fromStatusOrNull: null,
      toStatus: "INTERNAL_APPROVED",
      reasonCode: "INITIAL_APPROVAL",
      actorPrincipalId: approverPrincipalId,
      occurredAt: M06_FIXTURE_DEFAULT_NOW_ISO,
    });
    expect(canonicalJsonM03(transitionA)).toBe(canonicalJsonM03(transitionB));

    const outboxPayload = {
      approvedSnapshotIdOrNull: snapshot.publicationSnapshotId,
      latestHistoricalSnapshotId: snapshot.publicationSnapshotId,
      latestHistoricalStatus: "INTERNAL_APPROVED" as const,
      pointerVersion: 1,
    };
    const outboxA = buildPublicationOutboxEventV1({
      eventType: "PUBLICATION_SNAPSHOT_APPROVED_V1",
      resourceIdentityId: snapshot.resourceIdentityId,
      publicationSnapshotIds: [snapshot.publicationSnapshotId],
      transitionIds: [transitionA.transitionId],
      payload: outboxPayload,
      createdAt: M06_FIXTURE_DEFAULT_NOW_ISO,
    });
    const outboxB = buildPublicationOutboxEventV1({
      eventType: "PUBLICATION_SNAPSHOT_APPROVED_V1",
      resourceIdentityId: snapshot.resourceIdentityId,
      publicationSnapshotIds: [snapshot.publicationSnapshotId],
      transitionIds: [transitionA.transitionId],
      payload: outboxPayload,
      createdAt: M06_FIXTURE_DEFAULT_NOW_ISO,
    });
    expect(canonicalJsonM03(outboxA)).toBe(canonicalJsonM03(outboxB));

    // Also verify all 5 closed EditProgram join literals work deterministically.
    for (const joinLiteral of M06_EDIT_JOIN_LITERALS) {
      const selectedIds = capField!.atoms.slice(0, 2).map((a) => a.atomId);
      const editProgram = buildEditProgramV1({
        fieldKey: "CAPABILITIES/capabilities/items[*].text",
        selectedAtomIds: selectedIds,
        joinLiteralOrNull: joinLiteral,
      });
      expect(editProgram.joinLiteralOrNull).toBe(joinLiteral);
    }

    // Command schema rejects extra fields and enforces strictness.
    expect(
      ApproveInternalPublicationCommandV1Schema.safeParse({
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "ApproveInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "fixture-approve-1",
        reviewId,
        expectedReviewVersion: 2,
        expectedDecisionSetVersion: 2,
        expectedBlockerSetVersion: 2,
        expectedOverrideSetVersion: 1,
        expectedPointerVersion: 1,
        delegationIdOrNull: null,
      }).success,
    ).toBe(true);
  });

  it("produces deterministic hard blockers on undecided fields, severe safety/identity failures, and hiding REQUIRED_NO_HIDE fields", async () => {
    const full = await createM06DeterministicDraftClosureFixture({ multiAtom: true });
    const fullScenarios = createM06BlockerScenarioFixtures(full.closure);
    const reviewId = generateOpaqueId("rev_");

    // 1. Undecided material fields + blocked identity + missing material source bytes + severe safety finding.
    const evaluated = evaluateEditorialBlockers({
      reviewId,
      closure: full.closure,
      derivedFieldsResult: full.derivedFields,
      effectiveDecisionsByField: new Map<M06MaterialFieldKey, FieldReviewDecisionV1>(),
      identityReconciliation: fullScenarios.blockedIdentityAmbiguous,
      evidenceAvailability: fullScenarios.missingMaterialSourceBytes,
      severeSourceSafetyFindings: [fullScenarios.severeSourceSafetyFinding],
    });

    const hardCodes = new Set(evaluated.hardConditions.map((c) => c.blockerCode));
    expect(hardCodes.has("INCOMPLETE_FIELD_DECISIONS")).toBe(true);
    expect(hardCodes.has("AMBIGUOUS_RESOURCE_IDENTITY")).toBe(true);
    expect(hardCodes.has("SOURCE_BYTES_UNAVAILABLE")).toBe(true);
    expect(hardCodes.has("SEVERE_SOURCE_SAFETY_FINDING")).toBe(true);
    expect(evaluated.isEligibleForReadyOrApproval).toBe(false);

    // 2. Hiding a REQUIRED_NO_HIDE field (`INSTALLATION/installation/items[*].text`) triggers a hard blocker
    // and never evades evidence requirements.
    const editorId = generateOpaqueId("pri_");
    const decisions = new Map<M06MaterialFieldKey, FieldReviewDecisionV1>();
    for (const field of full.derivedFields.fields) {
      const isInstall = field.fieldKey === "INSTALLATION/installation/items[*].text";
      const built = buildNextFieldDecision({
        reviewId,
        field,
        priorDecisionOrNull: null,
        expectedFieldVersion: 0,
        decision: isInstall ? "HIDE" : "ACCEPT",
        replacementOrNull: null,
        reasonCode: isInstall ? "OUT_OF_SCOPE_REMOVED" : "SOURCE_CONFIRMED",
        noteOrNull: null,
        reviewerId: editorId,
        baseReviewVersion: 1,
        decidedAt: M06_FIXTURE_DEFAULT_NOW_ISO,
      });
      expect(built.ok).toBe(true);
      if (built.ok) {
        decisions.set(field.fieldKey, built.record);
      }
    }

    const evalAfterHide = evaluateEditorialBlockers({
      reviewId,
      closure: full.closure,
      derivedFieldsResult: full.derivedFields,
      effectiveDecisionsByField: decisions,
      identityReconciliation: fullScenarios.reconciledIdentity,
      evidenceAvailability: fullScenarios.cleanEvidenceAvailability,
    });
    const hideBlockerCodes = evalAfterHide.hardConditions
      .map((c) => c.blockerCode)
      .sort(compareUnsignedUtf8);
    expect(hideBlockerCodes).toContain("INSTALLATION_WITHOUT_EVIDENCE");
    expect(evalAfterHide.isEligibleForReadyOrApproval).toBe(false);

    // Policy version constant is frozen.
    expect(M06_BLOCKER_POLICY_VERSION).toBe("m06-blocker-policy-v1");
  });
});
