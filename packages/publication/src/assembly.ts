import {
  ApprovedContentV1Schema,
  canonicalJsonM03,
  compareUnsignedUtf8,
  compareVisiblePublicationNotes,
  computeOutboxEventId,
  computeOutboxEventRecordFingerprint,
  computePrivateProvenancePreimageFingerprint,
  computePrivateProvenanceRecordFingerprint,
  computePublicationSnapshotId,
  computePublicationSnapshotRecordFingerprint,
  computePublicationStatusTransitionId,
  computePublicationStatusTransitionRecordFingerprint,
  detectAlwaysWithheldSensitiveClasses,
  fingerprintM06,
  getM06FieldOrderIndex,
  M05_SECTION_KEYS,
  M06_LIMITS,
  M06_PUBLICATION_POLICY_VERSION,
  M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
  omitKeys,
  PrivatePublicationProvenanceV1Schema,
  PublicationOutboxEventV1Schema,
  PublicationSnapshotV1Schema,
  PublicationStatusTransitionV1Schema,
  PublicProvenanceSummaryV1Schema,
  type ApprovedContentItemV1,
  type ApprovedContentSectionV1,
  type ApprovedContentV1,
  type ClaimV1,
  type DraftFieldV1,
  type EditorialReviewWithGuardsV1,
  type EvidenceItemV1,
  type FieldReviewDecisionV1,
  type M05HistoricalDraftClosureV1,
  type M06BlockerCode,
  type M06MaterialFieldKey,
  type M06OutboxEventType,
  type M06PublicationStatus,
  type M06PublicationTransitionReasonCode,
  type M06ReplacementKind,
  type PrivateProvenanceFieldBindingV1,
  type PrivatePublicationProvenanceV1,
  type PublicationOutboxEventV1,
  type PublicationOutboxPayloadV1,
  type PublicationSnapshotV1,
  type PublicationStatusTransitionV1,
  type PublicProvenanceFieldBindingV1,
  type PublicProvenanceSummaryV1,
  type VisiblePublicationNoteV1,
} from "@ai-ark/contracts";
import {
  computeRenderedFieldAtoms,
  deriveDraftFieldsFromClosure,
  M05_FIXED_PLACEHOLDER_LITERALS,
  resolveEffectiveDecisionsByField,
  type DeriveDraftFieldsResultV1,
  type ResolvedActiveBlockerStateV1,
} from "@ai-ark/editorial";

type DerivedFieldsSuccessV1 = Extract<DeriveDraftFieldsResultV1, { readonly ok: true }>;

function dedupePreservingOrder(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

function isQualifyingClaim(claim: ClaimV1 | undefined): claim is ClaimV1 {
  return (
    claim !== undefined &&
    (claim.status === "SUPPORTED" || claim.status === "SUPPORTED_WITH_QUALIFIER")
  );
}

function hasEffectiveOptionalClarificationOverride(
  field: DraftFieldV1,
  activeBlockerState: ResolvedActiveBlockerStateV1,
): boolean {
  if (field.hidePolicy !== "OPTIONAL_HIDE") {
    return false;
  }
  const matchingBlocker = activeBlockerState.openSoftBlockers.find(
    (blocker) =>
      blocker.blockerCode === "NONMATERIAL_CREATOR_CLARIFICATION" &&
      blocker.subjectKey === field.fieldKey,
  );
  if (matchingBlocker === undefined) {
    return false;
  }
  return activeBlockerState.effectiveOverrideByOccurrenceId.has(matchingBlocker.occurrenceId);
}

export interface AssemblePublicationArtifactInputV1 {
  readonly reviewState: EditorialReviewWithGuardsV1;
  readonly closure: M05HistoricalDraftClosureV1;
  readonly derivedFields?: DerivedFieldsSuccessV1;
  readonly effectiveDecisionsByField?: ReadonlyMap<M06MaterialFieldKey, FieldReviewDecisionV1>;
  readonly rawDecisions?: readonly FieldReviewDecisionV1[];
  readonly activeBlockerState: ResolvedActiveBlockerStateV1;
  readonly predecessorPublicationSnapshotIdOrNull: string | null;
  readonly replacementKind: M06ReplacementKind;
  readonly approvedByPrincipalId: string;
  readonly approvedAt: string;
}

export interface AssembledPublicationArtifactV1 {
  readonly approvedContent: ApprovedContentV1;
  readonly publicProvenanceSummary: PublicProvenanceSummaryV1;
  readonly privateProvenance: PrivatePublicationProvenanceV1;
  readonly snapshot: PublicationSnapshotV1;
  readonly contentFingerprint: string;
  readonly provenanceFingerprint: string;
  readonly privateProvenanceFingerprint: string;
}

export type AssemblePublicationArtifactResultV1 =
  | {
      readonly ok: true;
      readonly artifact: AssembledPublicationArtifactV1;
    }
  | {
      readonly ok: false;
      readonly code: "CAPACITY_EXCEEDED" | "BLOCKERS_OPEN" | "PERSISTENCE_INTEGRITY_FAILED";
      readonly blockerCodes: readonly M06BlockerCode[];
      readonly reason: string;
    };

/**
 * Deterministically assembles `ApprovedContentV1`, `PublicProvenanceSummaryV1`,
 * `PrivatePublicationProvenanceV1`, and `PublicationSnapshotV1` from effective field decisions
 * and verified immutable M05 closure per M06_SPEC.md §9.2.
 */
export function assemblePublicationArtifactV1(
  input: AssemblePublicationArtifactInputV1,
): AssemblePublicationArtifactResultV1 {
  const { reviewState, closure, activeBlockerState } = input;

  // 1. Ensure derived M05 fields and synthetic provenance item are verified.
  let derived: DerivedFieldsSuccessV1;
  if (input.derivedFields !== undefined) {
    derived = input.derivedFields;
  } else {
    const derivedResult = deriveDraftFieldsFromClosure(closure);
    if (!derivedResult.ok) {
      if (derivedResult.code === "CAPACITY_EXCEEDED") {
        return {
          ok: false,
          code: "CAPACITY_EXCEEDED",
          blockerCodes: [],
          reason: derivedResult.reason,
        };
      }
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        blockerCodes: ["UPSTREAM_INTEGRITY_FAILED"],
        reason: derivedResult.reason,
      };
    }
    derived = derivedResult;
  }

  // 2. Resolve effective decisions by field if caller supplied raw decision history.
  let effectiveDecisionsByField: ReadonlyMap<M06MaterialFieldKey, FieldReviewDecisionV1>;
  if (input.effectiveDecisionsByField !== undefined) {
    effectiveDecisionsByField = input.effectiveDecisionsByField;
  } else {
    const resolved = resolveEffectiveDecisionsByField(
      input.rawDecisions ?? [],
      reviewState.review.reviewId,
    );
    if (!resolved.ok) {
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        blockerCodes: [],
        reason: resolved.reason,
      };
    }
    effectiveDecisionsByField = resolved.resolved.effectiveByField;
  }

  // 3. Index verified M04 Claims, EvidenceItems, and ClaimEvidenceLinks for step 7 validation.
  const bindingSnapshot = closure.acceptedBindingSnapshot;
  const claimById = new Map<string, ClaimV1>(
    bindingSnapshot.claims.map((claim) => [claim.id, claim]),
  );
  const evidenceById = new Map<string, EvidenceItemV1>(
    bindingSnapshot.evidenceItems.map((item) => [item.id, item]),
  );
  const linkById = new Map(bindingSnapshot.links.map((link) => [link.id, link]));

  // Group derived material fields by section in frozen M06_FIELD_REGISTRY_V1 order.
  const fieldsBySection = new Map<string, DraftFieldV1[]>();
  const sortedFields = [...derived.fields].sort(
    (left, right) => getM06FieldOrderIndex(left.fieldKey) - getM06FieldOrderIndex(right.fieldKey),
  );
  for (const field of sortedFields) {
    const bucket = fieldsBySection.get(field.sectionKey);
    if (bucket === undefined) {
      fieldsBySection.set(field.sectionKey, [field]);
    } else {
      bucket.push(field);
    }
  }

  const sections: ApprovedContentSectionV1[] = [];
  const publicFieldBindings: PublicProvenanceFieldBindingV1[] = [];
  const privateFieldBindings: PrivateProvenanceFieldBindingV1[] = [];
  const seenItemPairs = new Set<string>();
  const allPrivateEvidenceItemIds = new Set<string>();
  const allPrivateEvidenceLinkIds = new Set<string>();
  let totalItems = 0;

  for (const sectionKey of M05_SECTION_KEYS) {
    if (sectionKey === "SOURCE_AND_EVIDENCE") {
      // Copy synthetic SOURCE_AND_EVIDENCE/SYSTEM_PROVENANCE/items[*].text byte-exactly from M05 draft.
      const synth = derived.syntheticProvenance.item;
      const synthPairKey = `${M06_SYNTHETIC_PROVENANCE_FIELD_KEY}::${synth.atomId}`;
      if (seenItemPairs.has(synthPairKey)) {
        return {
          ok: false,
          code: "PERSISTENCE_INTEGRITY_FAILED",
          blockerCodes: [],
          reason: `duplicate synthetic provenance item (${synthPairKey})`,
        };
      }
      seenItemPairs.add(synthPairKey);
      totalItems += 1;

      const approvedSynthItem: ApprovedContentItemV1 = {
        fieldKey: M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
        atomId: synth.atomId,
        text: synth.text,
        displayClass: "PROVENANCE_METADATA",
        qualifierCodes: [],
        separatorAfterOrNull: null,
      };
      sections.push({
        key: sectionKey,
        state: "PRESENT",
        items: [approvedSynthItem],
      });
      publicFieldBindings.push({
        fieldKey: M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
        atomId: synth.atomId,
        decisionIdOrNull: null,
        claimIds: [],
        evidenceItemIds: [],
        interpretationClass: "PROVENANCE_METADATA",
      });
      privateFieldBindings.push({
        fieldKey: M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
        atomId: synth.atomId,
        decisionIdOrNull: null,
        decisionRecordFingerprintOrNull: null,
        claimIds: [],
        evidenceLinkIds: [],
        evidenceItemIds: [],
      });
      continue;
    }

    const sectionFields = fieldsBySection.get(sectionKey) ?? [];
    const sectionItems: ApprovedContentItemV1[] = [];

    for (const field of sectionFields) {
      const effectiveDecision = effectiveDecisionsByField.get(field.fieldKey);
      const rendered = computeRenderedFieldAtoms(field, effectiveDecision);

      if (rendered.status === "UNDECIDED") {
        return {
          ok: false,
          code: "BLOCKERS_OPEN",
          blockerCodes: ["INCOMPLETE_FIELD_DECISIONS"],
          reason: `missing effective decision for material field ${field.fieldKey}`,
        };
      }

      if (rendered.status === "INVALID") {
        return {
          ok: false,
          code: "BLOCKERS_OPEN",
          blockerCodes: ["SCHEMA_INVALID"],
          reason: rendered.reason,
        };
      }

      if (rendered.status === "HIDDEN") {
        if (field.hidePolicy === "REQUIRED_NO_HIDE") {
          return {
            ok: false,
            code: "BLOCKERS_OPEN",
            blockerCodes: ["UNSUPPORTED_MATERIAL_CLAIM"],
            reason: `REQUIRED_NO_HIDE field ${field.fieldKey} cannot be hidden`,
          };
        }
        continue;
      }

      if (rendered.status === "EXCLUDED_NONPUBLISHABLE") {
        if (
          rendered.decision === "REQUEST_CREATOR_CLARIFICATION" &&
          hasEffectiveOptionalClarificationOverride(field, activeBlockerState)
        ) {
          // Optional field excluded under an explicitly overridden soft blocker (§8).
          continue;
        }
        return {
          ok: false,
          code: "BLOCKERS_OPEN",
          blockerCodes: [
            rendered.decision === "REQUEST_CREATOR_CLARIFICATION"
              ? "CREATOR_CLARIFICATION_REQUIRED"
              : "UNSUPPORTED_MATERIAL_CLAIM",
          ],
          reason: `field ${field.fieldKey} has nonpublishable decision ${rendered.decision}`,
        };
      }

      // rendered.status === "PUBLISHABLE" (ACCEPT or EDIT).
      for (const renderedAtom of rendered.renderedAtoms) {
        const atom = renderedAtom.atom;
        const pairKey = `${renderedAtom.fieldKey}::${atom.atomId}`;
        if (seenItemPairs.has(pairKey)) {
          return {
            ok: false,
            code: "PERSISTENCE_INTEGRITY_FAILED",
            blockerCodes: [],
            reason: `duplicate approved item (${pairKey})`,
          };
        }
        seenItemPairs.add(pairKey);

        // Validate every material output component against Claim/EvidenceItem lineage & visibility (§9.1 step 7).
        if (atom.displayClass === "PROVENANCE_METADATA") {
          return {
            ok: false,
            code: "PERSISTENCE_INTEGRITY_FAILED",
            blockerCodes: ["SCHEMA_INVALID"],
            reason: `material atom ${atom.atomId} cannot have PROVENANCE_METADATA displayClass`,
          };
        }

        const trimmedLower = atom.text.trim().toLowerCase();
        if (trimmedLower.length === 0 || M05_FIXED_PLACEHOLDER_LITERALS.has(trimmedLower)) {
          return {
            ok: false,
            code: "BLOCKERS_OPEN",
            blockerCodes: ["UNSUPPORTED_MATERIAL_CLAIM"],
            reason: `placeholder text in atom ${atom.atomId} cannot enter approved content`,
          };
        }

        if (detectAlwaysWithheldSensitiveClasses(atom.text).length > 0) {
          return {
            ok: false,
            code: "BLOCKERS_OPEN",
            blockerCodes: ["SEVERE_SOURCE_SAFETY_FINDING"],
            reason: `always-withheld sensitive content detected in atom ${atom.atomId}`,
          };
        }

        if (atom.claimIds.length !== 1) {
          return {
            ok: false,
            code: "BLOCKERS_OPEN",
            blockerCodes: ["UNSUPPORTED_MATERIAL_CLAIM"],
            reason: `material atom ${atom.atomId} must bind to exactly one Claim`,
          };
        }

        const claimId = atom.claimIds[0];
        const claim = claimId === undefined ? undefined : claimById.get(claimId);
        if (!isQualifyingClaim(claim)) {
          return {
            ok: false,
            code: "BLOCKERS_OPEN",
            blockerCodes: [
              field.sourceFieldKey === "installation"
                ? "INSTALLATION_WITHOUT_EVIDENCE"
                : "UNSUPPORTED_MATERIAL_CLAIM",
            ],
            reason: `atom ${atom.atomId} references non-qualifying or unknown Claim`,
          };
        }

        const uniqueEvidenceLinkIds = dedupePreservingOrder(atom.evidenceLinkIds);
        const uniqueEvidenceItemIds = dedupePreservingOrder(atom.evidenceItemIds);
        if (uniqueEvidenceLinkIds.length === 0 || uniqueEvidenceItemIds.length === 0) {
          return {
            ok: false,
            code: "BLOCKERS_OPEN",
            blockerCodes: [
              field.sourceFieldKey === "installation"
                ? "INSTALLATION_WITHOUT_EVIDENCE"
                : "UNSUPPORTED_MATERIAL_CLAIM",
            ],
            reason: `atom ${atom.atomId} has no verified evidence linkage`,
          };
        }

        let hasQualifyingLink = false;
        for (const linkId of uniqueEvidenceLinkIds) {
          const link = linkById.get(linkId);
          if (link?.claimId !== claim.id || !evidenceById.has(link.evidenceItemId)) {
            return {
              ok: false,
              code: "PERSISTENCE_INTEGRITY_FAILED",
              blockerCodes: ["UPSTREAM_INTEGRITY_FAILED"],
              reason: `atom ${atom.atomId} references invalid evidence link ${linkId}`,
            };
          }
          if (link.relationship === "SUPPORTS" || link.relationship === "QUALIFIES") {
            hasQualifyingLink = true;
          }
          allPrivateEvidenceLinkIds.add(linkId);
        }

        for (const evidenceItemId of uniqueEvidenceItemIds) {
          if (!evidenceById.has(evidenceItemId)) {
            return {
              ok: false,
              code: "PERSISTENCE_INTEGRITY_FAILED",
              blockerCodes: ["UPSTREAM_INTEGRITY_FAILED"],
              reason: `atom ${atom.atomId} references unknown evidence item ${evidenceItemId}`,
            };
          }
          allPrivateEvidenceItemIds.add(evidenceItemId);
        }

        if (!hasQualifyingLink) {
          return {
            ok: false,
            code: "BLOCKERS_OPEN",
            blockerCodes: [
              field.sourceFieldKey === "installation"
                ? "INSTALLATION_WITHOUT_EVIDENCE"
                : "UNSUPPORTED_MATERIAL_CLAIM",
            ],
            reason: `atom ${atom.atomId} lacks a SUPPORTS or QUALIFIES evidence link`,
          };
        }

        sectionItems.push({
          fieldKey: renderedAtom.fieldKey,
          atomId: atom.atomId,
          text: atom.text,
          displayClass: atom.displayClass,
          qualifierCodes: [...atom.qualifierCodes],
          separatorAfterOrNull: renderedAtom.separatorAfterOrNull,
        });

        publicFieldBindings.push({
          fieldKey: renderedAtom.fieldKey,
          atomId: atom.atomId,
          decisionIdOrNull: renderedAtom.decisionId,
          claimIds: [claim.id],
          evidenceItemIds: uniqueEvidenceItemIds,
          interpretationClass: atom.displayClass,
        });

        privateFieldBindings.push({
          fieldKey: renderedAtom.fieldKey,
          atomId: atom.atomId,
          decisionIdOrNull: renderedAtom.decisionId,
          decisionRecordFingerprintOrNull: renderedAtom.decisionRecordFingerprint,
          claimIds: [claim.id],
          evidenceLinkIds: uniqueEvidenceLinkIds,
          evidenceItemIds: uniqueEvidenceItemIds,
        });

        totalItems += 1;
      }
    }

    if (sectionItems.length > 12) {
      return {
        ok: false,
        code: "CAPACITY_EXCEEDED",
        blockerCodes: [],
        reason: `section ${sectionKey} item count ${String(sectionItems.length)} exceeds section bound 12`,
      };
    }

    sections.push({
      key: sectionKey,
      state: sectionItems.length > 0 ? "PRESENT" : "NOT_PROVIDED",
      items: sectionItems,
    });
  }

  // Enforce capacity bounds before schema assembly (§7, §9.2).
  if (totalItems > M06_LIMITS.maxDraftItems) {
    return {
      ok: false,
      code: "CAPACITY_EXCEEDED",
      blockerCodes: [],
      reason: `total approved item count ${String(totalItems)} exceeds limit ${String(M06_LIMITS.maxDraftItems)}`,
    };
  }
  if (allPrivateEvidenceItemIds.size > M06_LIMITS.maxEvidenceItems) {
    return {
      ok: false,
      code: "CAPACITY_EXCEEDED",
      blockerCodes: [],
      reason: `private provenance evidence item count ${String(allPrivateEvidenceItemIds.size)} exceeds limit ${String(M06_LIMITS.maxEvidenceItems)}`,
    };
  }
  if (allPrivateEvidenceLinkIds.size > M06_LIMITS.maxEvidenceLinks) {
    return {
      ok: false,
      code: "CAPACITY_EXCEEDED",
      blockerCodes: [],
      reason: `private provenance evidence link count ${String(allPrivateEvidenceLinkIds.size)} exceeds limit ${String(M06_LIMITS.maxEvidenceLinks)}`,
    };
  }

  // Deduplicate and sort visible publication notes in unsigned UTF-8 order (§9.2).
  const noteByKey = new Map<string, VisiblePublicationNoteV1>();
  for (const override of activeBlockerState.effectiveOverrides) {
    const key = `${override.blockerCode}\u0000${override.visiblePublicationNote}`;
    if (!noteByKey.has(key)) {
      noteByKey.set(key, {
        blockerCode: override.blockerCode,
        note: override.visiblePublicationNote,
      });
    }
  }
  const visiblePublicationNotes = [...noteByKey.values()].sort(compareVisiblePublicationNotes);
  const overrideIds = [
    ...new Set(activeBlockerState.effectiveOverrides.map((o) => o.overrideId)),
  ].sort(compareUnsignedUtf8);

  if (
    visiblePublicationNotes.length > M06_LIMITS.maxVisiblePublicationNotes ||
    overrideIds.length > M06_LIMITS.maxVisiblePublicationNotes
  ) {
    return {
      ok: false,
      code: "CAPACITY_EXCEEDED",
      blockerCodes: [],
      reason: `visible publication notes limit ${String(M06_LIMITS.maxVisiblePublicationNotes)} exceeded`,
    };
  }

  // 4. Construct and validate ApprovedContentV1, PublicProvenanceSummaryV1,
  //    PrivatePublicationProvenanceV1, and PublicationSnapshotV1 with exact §9.2 preimages.
  const parsedApprovedContent = ApprovedContentV1Schema.safeParse({
    schemaVersion: "M06_APPROVED_CONTENT_V1",
    sections,
    visiblePublicationNotes,
  });
  if (!parsedApprovedContent.success) {
    return {
      ok: false,
      code: "PERSISTENCE_INTEGRITY_FAILED",
      blockerCodes: ["SCHEMA_INVALID"],
      reason: parsedApprovedContent.error.issues.map((issue) => issue.message).join("; "),
    };
  }
  const approvedContent = parsedApprovedContent.data;

  const parsedPublicProvenance = PublicProvenanceSummaryV1Schema.safeParse({
    schemaVersion: "M06_PUBLIC_PROVENANCE_V1",
    sourceRevision: reviewState.review.sourceRevision,
    fieldBindings: publicFieldBindings,
  });
  if (!parsedPublicProvenance.success) {
    return {
      ok: false,
      code: "PERSISTENCE_INTEGRITY_FAILED",
      blockerCodes: ["SCHEMA_INVALID"],
      reason: parsedPublicProvenance.error.issues.map((issue) => issue.message).join("; "),
    };
  }
  const publicProvenanceSummary = parsedPublicProvenance.data;

  const contentFingerprint = fingerprintM06(approvedContent);
  const provenanceFingerprint = fingerprintM06(publicProvenanceSummary);

  const privateProvenancePreimage = {
    schemaVersion: "M06_PRIVATE_PUBLICATION_PROVENANCE_V1" as const,
    reviewSourceFingerprint: reviewState.review.reviewSourceFingerprint,
    fieldBindings: privateFieldBindings,
    overrideIds,
  };
  const privateProvenanceFingerprint =
    computePrivateProvenancePreimageFingerprint(privateProvenancePreimage);

  const snapshotIdentityPreimage = {
    schemaVersion: "M06_PUBLICATION_SNAPSHOT_V1" as const,
    resourceIdentityId: reviewState.review.resourceIdentityId,
    resourceVersionIdentityId: reviewState.review.resourceVersionIdentityId,
    sourceSnapshotId: reviewState.review.sourceSnapshotId,
    sourceRevision: reviewState.review.sourceRevision,
    draftRevisionId: reviewState.review.draftRevisionId,
    editorialReviewId: reviewState.review.reviewId,
    predecessorPublicationSnapshotIdOrNull: input.predecessorPublicationSnapshotIdOrNull,
    replacementKind: input.replacementKind,
    approvedContent,
    publicProvenanceSummary,
    contentFingerprint,
    provenanceFingerprint,
    privateProvenanceFingerprint,
    publicationPolicyVersion: M06_PUBLICATION_POLICY_VERSION,
    fieldRegistryFingerprint: reviewState.fieldRegistryFingerprint,
    approvedByPrincipalId: input.approvedByPrincipalId,
    approvedAt: input.approvedAt,
  };

  const publicationSnapshotId = computePublicationSnapshotId(snapshotIdentityPreimage);

  const privateProvenanceWithId = {
    ...privateProvenancePreimage,
    publicationSnapshotId,
  };
  const parsedPrivateProvenance = PrivatePublicationProvenanceV1Schema.safeParse({
    ...privateProvenanceWithId,
    recordFingerprint: computePrivateProvenanceRecordFingerprint(privateProvenanceWithId),
  });
  if (!parsedPrivateProvenance.success) {
    return {
      ok: false,
      code: "PERSISTENCE_INTEGRITY_FAILED",
      blockerCodes: ["SCHEMA_INVALID"],
      reason: parsedPrivateProvenance.error.issues.map((issue) => issue.message).join("; "),
    };
  }
  const privateProvenance = parsedPrivateProvenance.data;

  const snapshotWithId = {
    ...snapshotIdentityPreimage,
    publicationSnapshotId,
  };
  const parsedSnapshot = PublicationSnapshotV1Schema.safeParse({
    ...snapshotWithId,
    recordFingerprint: computePublicationSnapshotRecordFingerprint(snapshotWithId),
  });
  if (!parsedSnapshot.success) {
    return {
      ok: false,
      code: "PERSISTENCE_INTEGRITY_FAILED",
      blockerCodes: ["SCHEMA_INVALID"],
      reason: parsedSnapshot.error.issues.map((issue) => issue.message).join("; "),
    };
  }
  const snapshot = parsedSnapshot.data;

  return {
    ok: true,
    artifact: {
      approvedContent,
      publicProvenanceSummary,
      privateProvenance,
      snapshot,
      contentFingerprint,
      provenanceFingerprint,
      privateProvenanceFingerprint,
    },
  };
}

export interface BuildPublicationStatusTransitionInputV1 {
  readonly publicationSnapshotId: string;
  readonly priorTransitionIdOrNull: string | null;
  readonly fromStatusOrNull: M06PublicationStatus | null;
  readonly toStatus: M06PublicationStatus;
  readonly reasonCode: M06PublicationTransitionReasonCode;
  readonly actorPrincipalId: string;
  readonly occurredAt: string;
}

/**
 * Builds and validates an immutable content-addressed `PublicationStatusTransitionV1` (`pst_...`, §9.3).
 */
export function buildPublicationStatusTransitionV1(
  input: BuildPublicationStatusTransitionInputV1,
): PublicationStatusTransitionV1 {
  const preimage = {
    schemaVersion: "M06_PUBLICATION_STATUS_TRANSITION_V1" as const,
    publicationSnapshotId: input.publicationSnapshotId,
    priorTransitionIdOrNull: input.priorTransitionIdOrNull,
    fromStatusOrNull: input.fromStatusOrNull,
    toStatus: input.toStatus,
    reasonCode: input.reasonCode,
    actorPrincipalId: input.actorPrincipalId,
    occurredAt: input.occurredAt,
  };
  const transitionId = computePublicationStatusTransitionId(preimage);
  const withId = {
    ...preimage,
    transitionId,
  };
  return PublicationStatusTransitionV1Schema.parse({
    ...withId,
    recordFingerprint: computePublicationStatusTransitionRecordFingerprint(withId),
  });
}

export interface BuildPublicationOutboxEventInputV1 {
  readonly eventType: M06OutboxEventType;
  readonly resourceIdentityId: string;
  readonly publicationSnapshotIds: readonly string[];
  readonly transitionIds: readonly string[];
  readonly payload: PublicationOutboxPayloadV1;
  readonly createdAt: string;
}

/**
 * Builds and validates an immutable content-addressed `PublicationOutboxEventV1` (`evt_...`, §9.4).
 */
export function buildPublicationOutboxEventV1(
  input: BuildPublicationOutboxEventInputV1,
): PublicationOutboxEventV1 {
  const payloadFingerprint = fingerprintM06(input.payload);
  const preimage = {
    schemaVersion: "M06_PUBLICATION_OUTBOX_EVENT_V1" as const,
    eventType: input.eventType,
    resourceIdentityId: input.resourceIdentityId,
    aggregateVersion: input.payload.pointerVersion,
    publicationSnapshotIds: [...input.publicationSnapshotIds],
    transitionIds: [...input.transitionIds],
    payload: input.payload,
    payloadFingerprint,
    createdAt: input.createdAt,
  };
  const eventId = computeOutboxEventId(preimage);
  const withId = {
    ...preimage,
    eventId,
  };
  return PublicationOutboxEventV1Schema.parse({
    ...withId,
    recordFingerprint: computeOutboxEventRecordFingerprint(withId),
  });
}

export type VerifyPublicationSnapshotIntegrityResultV1 =
  { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * Independently verifies canonical integrity, fingerprints, IDs, and 1:1 binding closure of a
 * `PublicationSnapshotV1` (and optional `PrivatePublicationProvenanceV1`).
 */
export function verifyPublicationSnapshotIntegrityV1(
  snapshot: PublicationSnapshotV1,
  privateProvenanceOrNull: PrivatePublicationProvenanceV1 | null = null,
): VerifyPublicationSnapshotIntegrityResultV1 {
  const parsedSnapshot = PublicationSnapshotV1Schema.safeParse(snapshot);
  if (!parsedSnapshot.success) {
    return {
      ok: false,
      reason: parsedSnapshot.error.issues.map((issue) => issue.message).join("; "),
    };
  }
  const verifiedSnapshot = parsedSnapshot.data;

  if (privateProvenanceOrNull === null) {
    return { ok: true };
  }

  const parsedPrivate = PrivatePublicationProvenanceV1Schema.safeParse(privateProvenanceOrNull);
  if (!parsedPrivate.success) {
    return {
      ok: false,
      reason: parsedPrivate.error.issues.map((issue) => issue.message).join("; "),
    };
  }
  const verifiedPrivate = parsedPrivate.data;

  if (verifiedPrivate.publicationSnapshotId !== verifiedSnapshot.publicationSnapshotId) {
    return {
      ok: false,
      reason: "private provenance publicationSnapshotId does not match snapshot",
    };
  }

  const recomputedPrivatePreimageHash = computePrivateProvenancePreimageFingerprint(
    omitKeys(verifiedPrivate, ["publicationSnapshotId", "recordFingerprint"]),
  );
  if (recomputedPrivatePreimageHash !== verifiedSnapshot.privateProvenanceFingerprint) {
    return {
      ok: false,
      reason: "snapshot privateProvenanceFingerprint does not match private provenance preimage",
    };
  }

  const approvedItems = verifiedSnapshot.approvedContent.sections.flatMap(
    (section) => section.items,
  );
  if (approvedItems.length !== verifiedPrivate.fieldBindings.length) {
    return {
      ok: false,
      reason: "private provenance fieldBindings count does not match approvedContent items",
    };
  }

  for (let index = 0; index < approvedItems.length; index += 1) {
    const item = approvedItems[index];
    const priv = verifiedPrivate.fieldBindings[index];
    const pub = verifiedSnapshot.publicProvenanceSummary.fieldBindings[index];
    if (
      item === undefined ||
      priv?.fieldKey !== item.fieldKey ||
      priv.atomId !== item.atomId ||
      pub?.fieldKey !== item.fieldKey ||
      pub.atomId !== item.atomId ||
      priv.decisionIdOrNull !== pub.decisionIdOrNull ||
      canonicalJsonM03(priv.claimIds) !== canonicalJsonM03(pub.claimIds) ||
      canonicalJsonM03(priv.evidenceItemIds) !== canonicalJsonM03(pub.evidenceItemIds)
    ) {
      return {
        ok: false,
        reason: `provenance binding mismatch at index ${String(index)}`,
      };
    }
  }

  return { ok: true };
}
