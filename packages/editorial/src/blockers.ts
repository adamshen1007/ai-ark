import {
  BlockerOverrideV1Schema,
  compareUnsignedUtf8,
  compareVisiblePublicationNotes,
  computeBlockerOverrideFingerprint,
  computeReviewBlockerFingerprint,
  detectAlwaysWithheldSensitiveClasses,
  fingerprintM06,
  isM06SoftBlockerCode,
  M06_BLOCKER_POLICY_VERSION,
  M06_LIMITS,
  M06GitSha40Schema,
  M06OverrideNoteSchema,
  M06ReasonCodeSchema,
  M06VisiblePublicationNoteTextSchema,
  ReviewBlockerV1Schema,
  type BlockerOverrideV1,
  type ClaimV1,
  type DraftFieldV1,
  type EvidenceItemV1,
  type FieldReviewDecisionV1,
  type IdentityReconciliationResultV1,
  type M05HistoricalDraftClosureV1,
  type M06BlockerCode,
  type M06EvidenceAvailabilityResultV1,
  type M06HardBlockerCode,
  type M06MaterialFieldKey,
  type M06ReasonCode,
  type M06SoftBlockerCode,
  type ReviewBlockerV1,
  type VisiblePublicationNoteV1,
} from "@ai-ark/contracts";
import { generateOpaqueId } from "@ai-ark/security";

import { computeRenderedFieldAtoms } from "./decisions.js";
import {
  deriveDraftFieldsFromClosure,
  M05_FIXED_PLACEHOLDER_LITERALS,
  type DeriveDraftFieldsResultV1,
} from "./fields.js";

const SEVERE_SAFETY_WARNING_CODES: ReadonlySet<string> = new Set([
  "INSTALL_COMMAND_UNSAFE",
  "SECRET_LIKE_COMMAND_WITHHELD",
  "SECRET_LIKE_VALUE_WITHHELD",
  "PERSONAL_CONTACT_WITHHELD",
]);

const ADVISORY_ACQUISITION_WARNING_CODES: ReadonlySet<string> = new Set([
  "SOURCE_DISPOSITION_EXCLUDED",
  "SOURCE_CORPUS_INCOMPLETE",
  "ARCHIVED_SOURCE",
]);

const UNRESOLVED_LICENSE_STATES: ReadonlySet<string> = new Set([
  "CONFLICTING",
  "MISSING",
  "AMBIGUOUS",
  "REVIEW_REQUIRED",
]);

export interface M06AdvisoryAcquisitionWarningInputV1 {
  readonly subjectKey: string;
  readonly warningCode: string;
  readonly affectsRetainedOrMaterial: boolean;
}

export interface M06SevereSafetyFindingInputV1 {
  readonly subjectKey: string;
  readonly findingCode: string;
}

export interface EvaluatedBlockerConditionV1 {
  readonly blockerCode: M06BlockerCode;
  readonly subjectKey: string;
  readonly policyVersion: typeof M06_BLOCKER_POLICY_VERSION;
  readonly conditionFingerprint: string;
  readonly isSoft: boolean;
}

export interface EvaluateEditorialBlockersInputV1 {
  readonly reviewId: string;
  readonly closure: M05HistoricalDraftClosureV1;
  readonly derivedFieldsResult?: DeriveDraftFieldsResultV1;
  readonly effectiveDecisionsByField: ReadonlyMap<M06MaterialFieldKey, FieldReviewDecisionV1>;
  readonly identityReconciliation: IdentityReconciliationResultV1;
  readonly evidenceAvailability: M06EvidenceAvailabilityResultV1;
  readonly advisoryAcquisitionWarnings?: readonly M06AdvisoryAcquisitionWarningInputV1[];
  readonly severeSourceSafetyFindings?: readonly M06SevereSafetyFindingInputV1[];
  readonly upstreamIntegrityValid?: boolean;
}

export interface EvaluateEditorialBlockersResultV1 {
  readonly conditions: readonly EvaluatedBlockerConditionV1[];
  readonly hardConditions: readonly EvaluatedBlockerConditionV1[];
  readonly softConditions: readonly EvaluatedBlockerConditionV1[];
  readonly allMaterialFieldsDecided: boolean;
  readonly isEligibleForReadyOrApproval: boolean;
}

export function blockerSemanticKey(input: {
  readonly reviewId: string;
  readonly blockerCode: M06BlockerCode;
  readonly subjectKey: string;
  readonly policyVersion: typeof M06_BLOCKER_POLICY_VERSION;
}): string {
  return `${input.reviewId}\u0000${input.blockerCode}\u0000${input.subjectKey}\u0000${input.policyVersion}`;
}

function compareEvaluatedConditions(
  left: EvaluatedBlockerConditionV1,
  right: EvaluatedBlockerConditionV1,
): number {
  const byCode = compareUnsignedUtf8(left.blockerCode, right.blockerCode);
  return byCode !== 0 ? byCode : compareUnsignedUtf8(left.subjectKey, right.subjectKey);
}

function isQualifyingClaim(claim: ClaimV1 | undefined): claim is ClaimV1 {
  return (
    claim !== undefined &&
    (claim.status === "SUPPORTED" || claim.status === "SUPPORTED_WITH_QUALIFIER")
  );
}

function getLicenseResolutionState(claim: ClaimV1 | undefined): string | null {
  if (claim?.fieldKey !== "license") return null;
  if (claim.value === null || typeof claim.value !== "object" || Array.isArray(claim.value)) {
    return null;
  }
  const state = (claim.value as Record<string, unknown>).state;
  return typeof state === "string" ? state : null;
}

function blockerCodeForRequiredFieldHide(field: DraftFieldV1): M06HardBlockerCode {
  if (field.sourceFieldKey === "source_revision") return "MISSING_SOURCE_REVISION";
  if (field.sourceFieldKey === "installation") return "INSTALLATION_WITHOUT_EVIDENCE";
  if (field.sourceFieldKey === "license") return "UNRESOLVED_LICENSE_CONFLICT";
  if (field.sourceFieldKey === "canonical_skill_name") return "NO_VALID_SKILL";
  return "UNSUPPORTED_MATERIAL_CLAIM";
}

/**
 * Deterministic blocker evaluator across all 14 hard and 3 soft blocker codes (§8).
 * Directly reusable by `@ai-ark/publication` inside the 13-step approval transaction (§9.1).
 */
export function evaluateEditorialBlockers(
  input: EvaluateEditorialBlockersInputV1,
): EvaluateEditorialBlockersResultV1 {
  const reasonsByConditionKey = new Map<
    string,
    {
      readonly blockerCode: M06BlockerCode;
      readonly subjectKey: string;
      readonly details: string[];
    }
  >();

  const recordCondition = (
    blockerCode: M06BlockerCode,
    subjectKey: string,
    detail: string,
  ): void => {
    const mapKey = `${blockerCode}\u0000${subjectKey}`;
    const existing = reasonsByConditionKey.get(mapKey);
    if (existing === undefined) {
      reasonsByConditionKey.set(mapKey, { blockerCode, subjectKey, details: [detail] });
    } else if (!existing.details.includes(detail)) {
      existing.details.push(detail);
    }
  };

  const closure = input.closure;
  const snapshot = closure.acceptedBindingSnapshot;
  const bundle = snapshot.bundle;
  const resourceIdentityId = bundle.m02.resourceIdentityId;
  const resourceVersionIdentityId = bundle.m02.resourceVersionIdentityId;

  // 1. Upstream integrity check.
  if (input.upstreamIntegrityValid === false) {
    recordCondition("UPSTREAM_INTEGRITY_FAILED", "review:upstream-integrity", "closure_invalid");
  }

  // 2. Derive and validate M05 fields against M06_FIELD_REGISTRY_V1.
  const derived = input.derivedFieldsResult ?? deriveDraftFieldsFromClosure(closure);
  if (!derived.ok) {
    if (derived.code === "SCHEMA_INVALID") {
      recordCondition("SCHEMA_INVALID", "review:schema", derived.reason);
    } else {
      recordCondition("UPSTREAM_INTEGRITY_FAILED", "review:upstream-integrity", derived.reason);
    }
  }

  // 3. M02 identity reconciliation result + copied M02 lineage invariants.
  if (input.identityReconciliation.kind === "BLOCKED") {
    for (const code of input.identityReconciliation.blockerCodes) {
      const subject =
        code === "IDENTITY_VERSION_STALE"
          ? `resource-version:${resourceVersionIdentityId}`
          : code === "MISSING_SOURCE_REVISION"
            ? "IDENTITY/source_revision/items[*].text"
            : code === "UPSTREAM_INTEGRITY_FAILED"
              ? "review:upstream-integrity"
              : `resource:${resourceIdentityId}`;
      recordCondition(code, subject, "identity_reconciliation_blocked");
    }
  } else if (input.identityReconciliation.kind === "AUTHORITY_INVALID") {
    recordCondition(
      "UPSTREAM_INTEGRITY_FAILED",
      "review:upstream-integrity",
      "identity_authority_invalid",
    );
  } else if (input.identityReconciliation.kind === "UNAVAILABLE") {
    recordCondition(
      "IDENTITY_VERSION_STALE",
      `resource-version:${resourceVersionIdentityId}`,
      "identity_reconciliation_unavailable",
    );
  }

  // Copied M02 lineage checks (defense-in-depth).
  const m02Proj = bundle.m02InputProjection;
  if (m02Proj.resourceIdentity.status === "REJECTED" || m02Proj.candidate.status === "REJECTED") {
    recordCondition("NO_VALID_SKILL", "review:skill", "m02_skill_rejected_or_invalid");
  }
  if (
    m02Proj.resourceIdentity.status === "AMBIGUOUS" ||
    m02Proj.candidate.identityOutcome === "AMBIGUOUS_IDENTITY" ||
    m02Proj.candidate.status === "IDENTITY_REVIEW_REQUIRED"
  ) {
    recordCondition(
      "AMBIGUOUS_RESOURCE_IDENTITY",
      `resource:${resourceIdentityId}`,
      "m02_identity_ambiguous",
    );
  }
  if (
    m02Proj.candidate.identityOutcome === "POSSIBLE_DUPLICATE" ||
    m02Proj.identityDecision.outcome === "POSSIBLE_DUPLICATE"
  ) {
    recordCondition(
      "DUPLICATE_UNRESOLVED",
      `resource:${resourceIdentityId}`,
      "m02_possible_duplicate_unresolved",
    );
  }
  if (
    m02Proj.handoff.state === "SUPERSEDED" ||
    m02Proj.resourceVersionIdentity.status === "SUPERSEDED" ||
    m02Proj.candidate.status === "SUPERSEDED"
  ) {
    recordCondition(
      "IDENTITY_VERSION_STALE",
      `resource-version:${resourceVersionIdentityId}`,
      "m02_lineage_superseded",
    );
  }
  if (
    !M06GitSha40Schema.safeParse(closure.draftRevision.provenanceIndex.lineage.sourceRevision)
      .success
  ) {
    recordCondition(
      "MISSING_SOURCE_REVISION",
      "IDENTITY/source_revision/items[*].text",
      "invalid_source_revision_sha",
    );
  }

  // 4. M04 completeness / blocking requirement preservation retained by M05 (§8).
  const completeness = snapshot.completeness;
  if (
    completeness.m05Progression !== "ELIGIBLE" ||
    completeness.blockingRequirementKeys.length > 0 ||
    completeness.unresolvedConflictIds.length > 0
  ) {
    for (const reqKey of completeness.blockingRequirementKeys) {
      if (reqKey === "installation") {
        recordCondition(
          "INSTALLATION_WITHOUT_EVIDENCE",
          "INSTALLATION/installation/items[*].text",
          "m04_blocking_installation_requirement",
        );
      } else if (reqKey === "license") {
        recordCondition(
          "UNRESOLVED_LICENSE_CONFLICT",
          "IDENTITY/license/items[*].text",
          "m04_blocking_license_requirement",
        );
      } else if (reqKey === "identity") {
        recordCondition(
          "NO_VALID_SKILL",
          "IDENTITY/canonical_skill_name/items[*].text",
          "m04_blocking_identity_requirement",
        );
      } else {
        recordCondition(
          "UNSUPPORTED_MATERIAL_CLAIM",
          `m04:requirement:${reqKey}`,
          `m04_blocking_requirement:${reqKey}`,
        );
      }
    }
    for (const conflictId of completeness.unresolvedConflictIds) {
      const conflict = bundle.conflicts.find((entry) => entry.id === conflictId);
      if (
        conflict?.fieldKey === "license" ||
        conflict?.reasonCode === "LICENSE_METADATA_TEXT_DISAGREE"
      ) {
        recordCondition(
          "UNRESOLVED_LICENSE_CONFLICT",
          "IDENTITY/license/items[*].text",
          `unresolved_license_conflict:${conflictId}`,
        );
      } else {
        recordCondition(
          "UNSUPPORTED_MATERIAL_CLAIM",
          `m04:conflict:${conflictId}`,
          `unresolved_m04_conflict:${conflictId}`,
        );
      }
    }
    if (
      completeness.blockingRequirementKeys.length === 0 &&
      completeness.unresolvedConflictIds.length === 0
    ) {
      recordCondition(
        "UNSUPPORTED_MATERIAL_CLAIM",
        "m04:completeness",
        "m04_progression_not_eligible",
      );
    }
  }

  // License conflicts in M03 bundle / license claim.
  const claimById = new Map<string, ClaimV1>(snapshot.claims.map((claim) => [claim.id, claim]));
  const evidenceById = new Map<string, EvidenceItemV1>(
    snapshot.evidenceItems.map((item) => [item.id, item]),
  );
  const qualifyingEvidenceByClaimId = new Map<string, Set<string>>();
  for (const link of snapshot.links) {
    if (
      (link.relationship === "SUPPORTS" || link.relationship === "QUALIFIES") &&
      evidenceById.has(link.evidenceItemId)
    ) {
      let set = qualifyingEvidenceByClaimId.get(link.claimId);
      if (set === undefined) {
        set = new Set<string>();
        qualifyingEvidenceByClaimId.set(link.claimId, set);
      }
      set.add(link.evidenceItemId);
    }
  }

  for (const conflict of bundle.conflicts) {
    if (
      conflict.fieldKey === "license" ||
      conflict.reasonCode === "LICENSE_METADATA_TEXT_DISAGREE"
    ) {
      recordCondition(
        "UNRESOLVED_LICENSE_CONFLICT",
        "IDENTITY/license/items[*].text",
        `bundle_license_conflict:${conflict.id}`,
      );
    }
  }
  const licenseClaim = snapshot.claims.find((claim) => claim.fieldKey === "license");
  const licenseState = getLicenseResolutionState(licenseClaim);
  if (
    licenseClaim !== undefined &&
    (licenseClaim.conflictIds.length > 0 ||
      licenseClaim.status === "AMBIGUOUS" ||
      licenseClaim.status === "REVIEW_REQUIRED" ||
      (licenseState !== null && UNRESOLVED_LICENSE_STATES.has(licenseState)))
  ) {
    recordCondition(
      "UNRESOLVED_LICENSE_CONFLICT",
      "IDENTITY/license/items[*].text",
      `license_claim_unresolved:${licenseState ?? licenseClaim.status}`,
    );
  }

  // Severe safety findings supplied explicitly or present in withheld sections.
  for (const finding of input.severeSourceSafetyFindings ?? []) {
    recordCondition(
      "SEVERE_SOURCE_SAFETY_FINDING",
      finding.subjectKey,
      `severe_safety:${finding.findingCode}`,
    );
  }
  for (const section of closure.draftRevision.sections) {
    if (section.state === "WITHHELD") {
      recordCondition(
        "SEVERE_SOURCE_SAFETY_FINDING",
        `section:${section.key}`,
        `section_withheld:${section.key}`,
      );
    }
  }

  // 5. Evaluate effective field decisions and collect retained/material claim & evidence sets.
  const retainedClaimIds = new Set<string>();
  const retainedEvidenceIds = new Set<string>();
  const requiredFieldEvidenceIds = new Set<string>();
  const optionalExcludedEvidenceIds = new Set<string>();
  const optionalClarificationFields: DraftFieldV1[] = [];
  const optionalExcludedAdvisoryFields: DraftFieldV1[] = [];

  let allMaterialFieldsDecided = derived.ok;

  if (derived.ok) {
    if (derived.fields.length === 0) {
      recordCondition("NO_VALID_SKILL", "review:skill", "no_material_fields");
      allMaterialFieldsDecided = false;
    }

    if (!derived.fieldByKey.has("IDENTITY/canonical_skill_name/items[*].text")) {
      recordCondition(
        "NO_VALID_SKILL",
        "IDENTITY/canonical_skill_name/items[*].text",
        "missing_canonical_skill_name",
      );
    }
    if (!derived.fieldByKey.has("IDENTITY/source_revision/items[*].text")) {
      recordCondition(
        "MISSING_SOURCE_REVISION",
        "IDENTITY/source_revision/items[*].text",
        "missing_source_revision_field",
      );
    }

    // First pass: evaluate each field decision and gather retained vs optional-excluded associations.
    for (const field of derived.fields) {
      const effectiveDecision = input.effectiveDecisionsByField.get(field.fieldKey);

      if (field.hidePolicy === "REQUIRED_NO_HIDE") {
        for (const atom of field.atoms) {
          for (const evId of atom.evidenceItemIds) {
            requiredFieldEvidenceIds.add(evId);
          }
        }
      }

      if (effectiveDecision === undefined) {
        allMaterialFieldsDecided = false;
        recordCondition("INCOMPLETE_FIELD_DECISIONS", field.fieldKey, "field_decision_missing");
        // Undecided field's evidence is still potentially required if field is REQUIRED_NO_HIDE.
        continue;
      }

      const rendered = computeRenderedFieldAtoms(field, effectiveDecision);
      if (rendered.status === "INVALID") {
        allMaterialFieldsDecided = false;
        recordCondition("SCHEMA_INVALID", field.fieldKey, rendered.reason);
        continue;
      }

      if (rendered.status === "PUBLISHABLE") {
        // Validate every rendered atom has qualifying claim, qualifying evidence, safe text,
        // and no fixed M05 placeholders or severe safety findings.
        for (const item of rendered.renderedAtoms) {
          const atom = item.atom;
          const trimmedLower = atom.text.trim().toLowerCase();
          if (trimmedLower.length === 0 || M05_FIXED_PLACEHOLDER_LITERALS.has(trimmedLower)) {
            recordCondition(
              "UNSUPPORTED_MATERIAL_CLAIM",
              field.fieldKey,
              `placeholder_text_not_publishable:${atom.atomId}`,
            );
          }
          if (detectAlwaysWithheldSensitiveClasses(atom.text).length > 0) {
            recordCondition(
              "SEVERE_SOURCE_SAFETY_FINDING",
              field.fieldKey,
              `sensitive_text_in_atom:${atom.atomId}`,
            );
          }

          const claimId = atom.claimIds[0];
          const claim = claimId === undefined ? undefined : claimById.get(claimId);
          const qualifyingEvidence =
            claimId === undefined ? undefined : qualifyingEvidenceByClaimId.get(claimId);

          if (
            !isQualifyingClaim(claim) ||
            qualifyingEvidence === undefined ||
            qualifyingEvidence.size === 0
          ) {
            if (field.sourceFieldKey === "installation") {
              recordCondition(
                "INSTALLATION_WITHOUT_EVIDENCE",
                field.fieldKey,
                `installation_missing_evidence:${atom.atomId}`,
              );
            } else if (field.sourceFieldKey === "source_revision") {
              recordCondition(
                "MISSING_SOURCE_REVISION",
                field.fieldKey,
                `source_revision_missing_evidence:${atom.atomId}`,
              );
            } else {
              recordCondition(
                "UNSUPPORTED_MATERIAL_CLAIM",
                field.fieldKey,
                `atom_missing_qualifying_claim_or_evidence:${atom.atomId}`,
              );
            }
          } else {
            retainedClaimIds.add(claim.id);
            for (const evId of atom.evidenceItemIds) {
              if (qualifyingEvidence.has(evId)) {
                retainedEvidenceIds.add(evId);
              }
            }
            const hasSevereWarning = claim.warningCodes.some((code) =>
              SEVERE_SAFETY_WARNING_CODES.has(code),
            );
            if (hasSevereWarning) {
              recordCondition(
                "SEVERE_SOURCE_SAFETY_FINDING",
                field.fieldKey,
                `severe_safety_warning_on_retained_claim:${claim.id}`,
              );
            }
          }

          // Check that the atom carries at least one qualifying evidence item ID.
          const hasValidEvidenceLink = atom.evidenceItemIds.some(
            (evId) => qualifyingEvidence?.has(evId) === true,
          );
          if (!hasValidEvidenceLink) {
            if (field.sourceFieldKey === "installation") {
              recordCondition(
                "INSTALLATION_WITHOUT_EVIDENCE",
                field.fieldKey,
                `installation_atom_without_evidence:${atom.atomId}`,
              );
            } else {
              recordCondition(
                "UNSUPPORTED_MATERIAL_CLAIM",
                field.fieldKey,
                `atom_without_qualifying_evidence:${atom.atomId}`,
              );
            }
          }
        }
        continue;
      }

      if (rendered.status === "HIDDEN") {
        if (field.hidePolicy === "REQUIRED_NO_HIDE") {
          recordCondition(
            blockerCodeForRequiredFieldHide(field),
            field.fieldKey,
            "required_field_hidden",
          );
        } else {
          // Optional field excluded cleanly from approved content.
          for (const atom of field.atoms) {
            for (const evId of atom.evidenceItemIds) {
              optionalExcludedEvidenceIds.add(evId);
            }
          }
          optionalExcludedAdvisoryFields.push(field);
        }
        continue;
      }

      if (rendered.status !== "EXCLUDED_NONPUBLISHABLE") {
        continue;
      }

      // EXCLUDED_NONPUBLISHABLE: REJECT, MARK_UNSUPPORTED, REQUEST_EVIDENCE, REQUEST_CREATOR_CLARIFICATION
      switch (rendered.decision) {
        case "REJECT": {
          if (field.sourceFieldKey === "canonical_skill_name") {
            recordCondition("NO_VALID_SKILL", field.fieldKey, "canonical_skill_name_rejected");
          } else if (field.sourceFieldKey === "source_revision") {
            recordCondition("MISSING_SOURCE_REVISION", field.fieldKey, "source_revision_rejected");
          } else if (field.sourceFieldKey === "installation") {
            recordCondition(
              "INSTALLATION_WITHOUT_EVIDENCE",
              field.fieldKey,
              "installation_rejected",
            );
          } else {
            recordCondition("INCOMPLETE_FIELD_DECISIONS", field.fieldKey, "field_rejected");
          }
          break;
        }
        case "MARK_UNSUPPORTED": {
          if (field.sourceFieldKey === "installation") {
            recordCondition(
              "INSTALLATION_WITHOUT_EVIDENCE",
              field.fieldKey,
              "installation_marked_unsupported",
            );
          } else if (field.sourceFieldKey === "source_revision") {
            recordCondition(
              "MISSING_SOURCE_REVISION",
              field.fieldKey,
              "source_revision_marked_unsupported",
            );
          } else if (
            field.sourceFieldKey === "license" &&
            effectiveDecision.reasonCode === "LICENSE_UNRESOLVED"
          ) {
            recordCondition(
              "UNRESOLVED_LICENSE_CONFLICT",
              field.fieldKey,
              "license_marked_unsupported",
            );
          } else {
            recordCondition(
              "UNSUPPORTED_MATERIAL_CLAIM",
              field.fieldKey,
              "field_marked_unsupported",
            );
          }
          break;
        }
        case "REQUEST_EVIDENCE": {
          if (field.sourceFieldKey === "installation") {
            recordCondition(
              "INSTALLATION_WITHOUT_EVIDENCE",
              field.fieldKey,
              "installation_evidence_requested",
            );
          } else if (field.sourceFieldKey === "source_revision") {
            recordCondition(
              "MISSING_SOURCE_REVISION",
              field.fieldKey,
              "source_revision_evidence_requested",
            );
          } else {
            recordCondition(
              "UNSUPPORTED_MATERIAL_CLAIM",
              field.fieldKey,
              "field_evidence_requested",
            );
          }
          break;
        }
        case "REQUEST_CREATOR_CLARIFICATION": {
          if (field.hidePolicy === "REQUIRED_NO_HIDE") {
            recordCondition(
              "CREATOR_CLARIFICATION_REQUIRED",
              field.fieldKey,
              "required_field_creator_clarification",
            );
          } else {
            for (const atom of field.atoms) {
              for (const evId of atom.evidenceItemIds) {
                optionalExcludedEvidenceIds.add(evId);
              }
            }
            optionalClarificationFields.push(field);
          }
          break;
        }
      }
    }

    // Second pass: decide hard vs soft for optional REQUEST_CREATOR_CLARIFICATION fields.
    // Soft NONMATERIAL_CREATOR_CLARIFICATION is permitted ONLY when the field is optional,
    // excluded from approvedContent, AND none of its claims/evidence are needed to validate
    // any retained Claim/evidence association (§8).
    for (const field of optionalClarificationFields) {
      const sharesRetainedAssociation = field.atoms.some(
        (atom) =>
          atom.claimIds.some((claimId) => retainedClaimIds.has(claimId)) ||
          atom.evidenceItemIds.some((evId) => retainedEvidenceIds.has(evId)),
      );
      if (sharesRetainedAssociation) {
        recordCondition(
          "CREATOR_CLARIFICATION_REQUIRED",
          field.fieldKey,
          "optional_field_shares_retained_claim_or_evidence",
        );
      } else {
        recordCondition(
          "NONMATERIAL_CREATOR_CLARIFICATION",
          field.fieldKey,
          "optional_excluded_creator_clarification",
        );
      }
    }

    // Second pass: advisory acquisition warnings on optional excluded fields.
    for (const field of optionalExcludedAdvisoryFields) {
      const sharesRetainedAssociation = field.atoms.some(
        (atom) =>
          atom.claimIds.some((claimId) => retainedClaimIds.has(claimId)) ||
          atom.evidenceItemIds.some((evId) => retainedEvidenceIds.has(evId)),
      );
      if (sharesRetainedAssociation) continue;
      for (const atom of field.atoms) {
        const claimId = atom.claimIds[0];
        const claim = claimId === undefined ? undefined : claimById.get(claimId);
        if (claim === undefined) continue;
        for (const warningCode of claim.warningCodes) {
          if (ADVISORY_ACQUISITION_WARNING_CODES.has(warningCode)) {
            recordCondition(
              "ADVISORY_ACQUISITION_WARNING",
              field.fieldKey,
              `advisory_warning:${warningCode}`,
            );
          }
        }
      }
    }
  }

  // 6. Source byte availability checks (§8).
  // Hard SOURCE_BYTES_UNAVAILABLE whenever ANY retained/approved assertion or REQUIRED_NO_HIDE
  // field depends on unavailable bytes; soft NONMATERIAL_SOURCE_BYTES_UNAVAILABLE ONLY when
  // unavailable bytes belong strictly to optional excluded content unnecessary to any retained link.
  const materialOrRetainedEvidenceIds = new Set<string>([
    ...retainedEvidenceIds,
    ...requiredFieldEvidenceIds,
  ]);
  const unavailableDocSet = new Set<string>(input.evidenceAvailability.unavailableDocumentIds);

  for (const evidenceItemId of input.evidenceAvailability.unavailableEvidenceItemIds) {
    if (materialOrRetainedEvidenceIds.has(evidenceItemId)) {
      recordCondition(
        "SOURCE_BYTES_UNAVAILABLE",
        `evidence:${evidenceItemId}`,
        "retained_or_required_evidence_bytes_unavailable",
      );
    } else if (optionalExcludedEvidenceIds.has(evidenceItemId)) {
      recordCondition(
        "NONMATERIAL_SOURCE_BYTES_UNAVAILABLE",
        `evidence:${evidenceItemId}`,
        "optional_excluded_evidence_bytes_unavailable",
      );
    }
  }

  if (unavailableDocSet.size > 0) {
    for (const evidence of snapshot.evidenceItems) {
      if (
        evidence.sourceDocumentIdOrNull !== null &&
        unavailableDocSet.has(evidence.sourceDocumentIdOrNull)
      ) {
        if (materialOrRetainedEvidenceIds.has(evidence.id)) {
          recordCondition(
            "SOURCE_BYTES_UNAVAILABLE",
            `evidence:${evidence.id}`,
            `retained_document_unavailable:${evidence.sourceDocumentIdOrNull}`,
          );
        } else if (optionalExcludedEvidenceIds.has(evidence.id)) {
          recordCondition(
            "NONMATERIAL_SOURCE_BYTES_UNAVAILABLE",
            `evidence:${evidence.id}`,
            `optional_excluded_document_unavailable:${evidence.sourceDocumentIdOrNull}`,
          );
        }
      }
    }
  }

  // 7. Explicit advisory acquisition warnings (§8).
  for (const warning of input.advisoryAcquisitionWarnings ?? []) {
    if (warning.affectsRetainedOrMaterial) {
      recordCondition(
        "SEVERE_SOURCE_SAFETY_FINDING",
        warning.subjectKey,
        `material_acquisition_warning:${warning.warningCode}`,
      );
    } else {
      recordCondition(
        "ADVISORY_ACQUISITION_WARNING",
        warning.subjectKey,
        `advisory_acquisition_warning:${warning.warningCode}`,
      );
    }
  }

  const conditions: EvaluatedBlockerConditionV1[] = [];
  for (const entry of reasonsByConditionKey.values()) {
    const sortedDetails = [...entry.details].sort(compareUnsignedUtf8);
    const conditionFingerprint = fingerprintM06({
      blockerCode: entry.blockerCode,
      subjectKey: entry.subjectKey,
      policyVersion: M06_BLOCKER_POLICY_VERSION,
      details: sortedDetails,
    });
    conditions.push({
      blockerCode: entry.blockerCode,
      subjectKey: entry.subjectKey,
      policyVersion: M06_BLOCKER_POLICY_VERSION,
      conditionFingerprint,
      isSoft: isM06SoftBlockerCode(entry.blockerCode),
    });
  }

  conditions.sort(compareEvaluatedConditions);
  const hardConditions = conditions.filter((condition) => !condition.isSoft);
  const softConditions = conditions.filter((condition) => condition.isSoft);

  return {
    conditions,
    hardConditions,
    softConditions,
    allMaterialFieldsDecided,
    isEligibleForReadyOrApproval: allMaterialFieldsDecided && hardConditions.length === 0,
  };
}

export interface ResolvedActiveBlockerStateV1 {
  readonly chainsBySemanticKey: ReadonlyMap<string, readonly ReviewBlockerV1[]>;
  readonly tailBySemanticKey: ReadonlyMap<string, ReviewBlockerV1>;
  readonly openBlockers: readonly ReviewBlockerV1[];
  readonly openHardBlockers: readonly ReviewBlockerV1[];
  readonly openSoftBlockers: readonly ReviewBlockerV1[];
  readonly effectiveOverrideByOccurrenceId: ReadonlyMap<string, BlockerOverrideV1>;
  readonly effectiveOverrides: readonly BlockerOverrideV1[];
  readonly unoverriddenSoftBlockers: readonly ReviewBlockerV1[];
  readonly visiblePublicationNotes: readonly VisiblePublicationNoteV1[];
  readonly hasUnresolvedBlockingConditions: boolean;
}

export type ResolveActiveBlockerStateResultV1 =
  | { readonly ok: true; readonly state: ResolvedActiveBlockerStateV1 }
  | { readonly ok: false; readonly code: "PERSISTENCE_INTEGRITY_FAILED"; readonly reason: string };

/**
 * Resolves the active blocker state by walking EVERY semantic key's complete contiguous
 * occurrence/transition chain from `occurrenceOrdinal = 1, transitionOrdinal = 1` (§6.5).
 * Never trusts `MAX(ordinal)` alone. Matches `BlockerOverrideV1` records strictly against the
 * exact current `OPEN` occurrence and `openBlockerRecordFingerprint` of a soft code; resolved
 * or reopened occurrences automatically invalidate any prior override.
 */
export function resolveActiveBlockerState(
  reviewId: string,
  blockers: readonly ReviewBlockerV1[],
  overrides: readonly BlockerOverrideV1[],
): ResolveActiveBlockerStateResultV1 {
  const bySemanticKey = new Map<string, ReviewBlockerV1[]>();
  const seenRecordIds = new Set<string>();

  for (const rawBlocker of blockers) {
    const parsed = ReviewBlockerV1Schema.safeParse(rawBlocker);
    if (!parsed.success) {
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        reason: parsed.error.issues.map((issue) => issue.message).join("; "),
      };
    }
    const record = parsed.data;
    if (record.reviewId !== reviewId) {
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        reason: `blocker ${record.blockerRecordId} belongs to review ${record.reviewId}, expected ${reviewId}`,
      };
    }
    if (seenRecordIds.has(record.blockerRecordId)) {
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        reason: `duplicate blockerRecordId ${record.blockerRecordId}`,
      };
    }
    seenRecordIds.add(record.blockerRecordId);

    const semKey = blockerSemanticKey(record);
    const list = bySemanticKey.get(semKey);
    if (list === undefined) {
      bySemanticKey.set(semKey, [record]);
    } else {
      list.push(record);
    }
  }

  const chainsBySemanticKey = new Map<string, readonly ReviewBlockerV1[]>();
  const tailBySemanticKey = new Map<string, ReviewBlockerV1>();
  const seenOccurrenceIdsGlobal = new Map<string, string>();

  for (const [semKey, records] of bySemanticKey.entries()) {
    const bySlot = new Map<string, ReviewBlockerV1>();
    for (const record of records) {
      const slot = `${String(record.occurrenceOrdinal)}:${String(record.transitionOrdinal)}`;
      if (bySlot.has(slot)) {
        return {
          ok: false,
          code: "PERSISTENCE_INTEGRITY_FAILED",
          reason: `duplicate blocker transition slot ${slot} for ${record.blockerCode}/${record.subjectKey}`,
        };
      }
      bySlot.set(slot, record);
    }

    // Walk contiguous chain from (1, 1) -> (1, 2) -> (2, 1) -> (2, 2) -> ...
    const orderedChain: ReviewBlockerV1[] = [];
    const seenOccurrencesInChain = new Set<string>();
    let occurrenceOrdinal = 1;
    let transitionOrdinal: 1 | 2 = 1;
    let priorRecord: ReviewBlockerV1 | null = null;
    let priorOccurrenceId: string | null = null;

    while (orderedChain.length < records.length) {
      const slot = `${String(occurrenceOrdinal)}:${String(transitionOrdinal)}`;
      const current = bySlot.get(slot);
      if (current === undefined) {
        return {
          ok: false,
          code: "PERSISTENCE_INTEGRITY_FAILED",
          reason: `non-contiguous blocker chain: missing slot ${slot} for semantic key ${semKey}`,
        };
      }

      const globalOwner = seenOccurrenceIdsGlobal.get(current.occurrenceId);
      if (globalOwner !== undefined && globalOwner !== semKey) {
        return {
          ok: false,
          code: "PERSISTENCE_INTEGRITY_FAILED",
          reason: `occurrenceId ${current.occurrenceId} reused across distinct semantic keys`,
        };
      }
      seenOccurrenceIdsGlobal.set(current.occurrenceId, semKey);

      if (transitionOrdinal === 1) {
        if (current.state !== "OPEN") {
          return {
            ok: false,
            code: "PERSISTENCE_INTEGRITY_FAILED",
            reason: `slot ${slot} must have state OPEN`,
          };
        }
        if (seenOccurrencesInChain.has(current.occurrenceId)) {
          return {
            ok: false,
            code: "PERSISTENCE_INTEGRITY_FAILED",
            reason: `reopened blocker reused prior occurrenceId ${current.occurrenceId}`,
          };
        }
        if (occurrenceOrdinal === 1) {
          if (
            current.priorBlockerRecordIdOrNull !== null ||
            current.supersedesOccurrenceIdOrNull !== null
          ) {
            return {
              ok: false,
              code: "PERSISTENCE_INTEGRITY_FAILED",
              reason: `initial OPEN blocker ${current.blockerRecordId} must have null prior/supersedes`,
            };
          }
        } else {
          if (
            priorRecord?.state !== "RESOLVED" ||
            current.priorBlockerRecordIdOrNull !== priorRecord.blockerRecordId ||
            current.supersedesOccurrenceIdOrNull !== priorOccurrenceId
          ) {
            return {
              ok: false,
              code: "PERSISTENCE_INTEGRITY_FAILED",
              reason: `reopened OPEN blocker ${current.blockerRecordId} has broken prior/supersedes link`,
            };
          }
        }
        seenOccurrencesInChain.add(current.occurrenceId);
        priorOccurrenceId = current.occurrenceId;
        priorRecord = current;
        orderedChain.push(current);
        transitionOrdinal = 2;
      } else {
        if (
          current.state !== "RESOLVED" ||
          priorRecord?.state !== "OPEN" ||
          current.occurrenceId !== priorOccurrenceId ||
          current.priorBlockerRecordIdOrNull !== priorRecord.blockerRecordId ||
          current.supersedesOccurrenceIdOrNull !== null
        ) {
          return {
            ok: false,
            code: "PERSISTENCE_INTEGRITY_FAILED",
            reason: `RESOLVED blocker ${current.blockerRecordId} has broken link to OPEN occurrence`,
          };
        }
        priorRecord = current;
        orderedChain.push(current);
        occurrenceOrdinal += 1;
        transitionOrdinal = 1;
      }
    }

    const tail = orderedChain[orderedChain.length - 1];
    if (tail === undefined) {
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        reason: `empty blocker chain for semantic key ${semKey}`,
      };
    }

    chainsBySemanticKey.set(semKey, orderedChain);
    tailBySemanticKey.set(semKey, tail);
  }

  const openBlockers: ReviewBlockerV1[] = [];
  const openHardBlockers: ReviewBlockerV1[] = [];
  const openSoftBlockers: ReviewBlockerV1[] = [];
  const openSoftByOccurrenceId = new Map<string, ReviewBlockerV1>();

  for (const tail of tailBySemanticKey.values()) {
    if (tail.state === "OPEN") {
      openBlockers.push(tail);
      if (isM06SoftBlockerCode(tail.blockerCode)) {
        openSoftBlockers.push(tail);
        openSoftByOccurrenceId.set(tail.occurrenceId, tail);
      } else {
        openHardBlockers.push(tail);
      }
    }
  }

  const sortBlockers = (list: ReviewBlockerV1[]) =>
    list.sort((left, right) => {
      const byCode = compareUnsignedUtf8(left.blockerCode, right.blockerCode);
      return byCode !== 0 ? byCode : compareUnsignedUtf8(left.subjectKey, right.subjectKey);
    });
  sortBlockers(openBlockers);
  sortBlockers(openHardBlockers);
  sortBlockers(openSoftBlockers);

  // Validate overrides and match ONLY against exact current OPEN soft occurrences.
  const seenOverrideIds = new Set<string>();
  const effectiveOverrideByOccurrenceId = new Map<string, BlockerOverrideV1>();

  for (const rawOverride of overrides) {
    const parsed = BlockerOverrideV1Schema.safeParse(rawOverride);
    if (!parsed.success) {
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        reason: parsed.error.issues.map((issue) => issue.message).join("; "),
      };
    }
    const override = parsed.data;
    if (override.reviewId !== reviewId) {
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        reason: `override ${override.overrideId} belongs to review ${override.reviewId}, expected ${reviewId}`,
      };
    }
    if (seenOverrideIds.has(override.overrideId)) {
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        reason: `duplicate overrideId ${override.overrideId}`,
      };
    }
    seenOverrideIds.add(override.overrideId);

    // An override is effective ONLY if its target occurrence is currently OPEN, matches exact
    // openBlockerRecordId, openBlockerRecordFingerprint, and soft blockerCode (§6.5).
    const openTail = openSoftByOccurrenceId.get(override.blockerOccurrenceId);
    if (
      openTail?.blockerRecordId === override.openBlockerRecordId &&
      openTail.recordFingerprint === override.openBlockerRecordFingerprint &&
      openTail.blockerCode === override.blockerCode
    ) {
      const existing = effectiveOverrideByOccurrenceId.get(override.blockerOccurrenceId);
      if (
        existing === undefined ||
        compareUnsignedUtf8(existing.overrideId, override.overrideId) > 0
      ) {
        effectiveOverrideByOccurrenceId.set(override.blockerOccurrenceId, override);
      }
    }
  }

  const effectiveOverrides = [...effectiveOverrideByOccurrenceId.values()].sort((left, right) =>
    compareUnsignedUtf8(left.overrideId, right.overrideId),
  );
  const unoverriddenSoftBlockers = openSoftBlockers.filter(
    (blocker) => !effectiveOverrideByOccurrenceId.has(blocker.occurrenceId),
  );

  // Collect UTF-8 byte-sorted unique visible publication notes from all effective soft overrides.
  const noteByKey = new Map<string, VisiblePublicationNoteV1>();
  for (const override of effectiveOverrides) {
    const key = `${override.blockerCode}\u0000${override.visiblePublicationNote}`;
    if (!noteByKey.has(key)) {
      noteByKey.set(key, {
        blockerCode: override.blockerCode,
        note: override.visiblePublicationNote,
      });
    }
  }
  const visiblePublicationNotes = [...noteByKey.values()].sort(compareVisiblePublicationNotes);

  return {
    ok: true,
    state: {
      chainsBySemanticKey,
      tailBySemanticKey,
      openBlockers,
      openHardBlockers,
      openSoftBlockers,
      effectiveOverrideByOccurrenceId,
      effectiveOverrides,
      unoverriddenSoftBlockers,
      visiblePublicationNotes,
      hasUnresolvedBlockingConditions:
        openHardBlockers.length > 0 || unoverriddenSoftBlockers.length > 0,
    },
  };
}

export interface ReconcileBlockerTransitionsInputV1 {
  readonly reviewId: string;
  readonly existingBlockers: readonly ReviewBlockerV1[];
  readonly evaluatedConditions: readonly EvaluatedBlockerConditionV1[];
  readonly createdAt: string;
  readonly generateRecordId?: () => string;
  readonly generateOccurrenceId?: () => string;
}

export type ReconcileBlockerTransitionsResultV1 =
  | {
      readonly ok: true;
      readonly newRecords: readonly ReviewBlockerV1[];
      readonly openedRecords: readonly ReviewBlockerV1[];
      readonly resolvedRecords: readonly ReviewBlockerV1[];
      readonly allBlockersAfter: readonly ReviewBlockerV1[];
    }
  | {
      readonly ok: false;
      readonly code: "PERSISTENCE_INTEGRITY_FAILED" | "CAPACITY_EXCEEDED";
      readonly reason: string;
    };

/**
 * Reconciles evaluated active blocker conditions against the existing contiguous occurrence chains:
 * - New condition with no prior chain → appends OPEN (1/1);
 * - Condition whose prior chain ended in RESOLVED → appends reopened OPEN ((k+1)/1) with new occurrenceId
 *   and `supersedesOccurrenceIdOrNull = prior.occurrenceId`;
 * - Prior OPEN chain whose condition is now false → appends RESOLVED (k/2).
 * Enforces `M06_LIMITS.maxBlockersPerReview` (256) before returning records to write.
 */
export function reconcileBlockerTransitions(
  input: ReconcileBlockerTransitionsInputV1,
): ReconcileBlockerTransitionsResultV1 {
  const activeStateResult = resolveActiveBlockerState(input.reviewId, input.existingBlockers, []);
  if (!activeStateResult.ok) {
    return activeStateResult;
  }

  const nextRecordId = input.generateRecordId ?? (() => generateOpaqueId("blk_"));
  const nextOccurrenceId = input.generateOccurrenceId ?? (() => generateOpaqueId("boc_"));
  const { tailBySemanticKey } = activeStateResult.state;

  const activeConditionByKey = new Map<string, EvaluatedBlockerConditionV1>();
  for (const condition of input.evaluatedConditions) {
    const key = blockerSemanticKey({
      reviewId: input.reviewId,
      blockerCode: condition.blockerCode,
      subjectKey: condition.subjectKey,
      policyVersion: condition.policyVersion,
    });
    activeConditionByKey.set(key, condition);
  }

  const openedRecords: ReviewBlockerV1[] = [];
  const resolvedRecords: ReviewBlockerV1[] = [];

  // 1. Resolve currently OPEN blockers whose condition is now false.
  const sortedExistingKeys = [...tailBySemanticKey.keys()].sort(compareUnsignedUtf8);
  for (const semKey of sortedExistingKeys) {
    const tail = tailBySemanticKey.get(semKey);
    if (tail?.state !== "OPEN") continue;
    if (activeConditionByKey.has(semKey)) continue;

    const base = {
      blockerRecordId: nextRecordId(),
      occurrenceId: tail.occurrenceId,
      reviewId: input.reviewId,
      blockerCode: tail.blockerCode,
      subjectKey: tail.subjectKey,
      policyVersion: tail.policyVersion,
      occurrenceOrdinal: tail.occurrenceOrdinal,
      transitionOrdinal: 2 as const,
      priorBlockerRecordIdOrNull: tail.blockerRecordId,
      supersedesOccurrenceIdOrNull: null,
      state: "RESOLVED" as const,
      conditionFingerprint: tail.conditionFingerprint,
      createdAt: input.createdAt,
    };
    const record = ReviewBlockerV1Schema.parse({
      ...base,
      recordFingerprint: computeReviewBlockerFingerprint(base),
    });
    resolvedRecords.push(record);
  }

  // 2. Open new or reopened blockers for evaluated active conditions.
  for (const condition of input.evaluatedConditions) {
    const semKey = blockerSemanticKey({
      reviewId: input.reviewId,
      blockerCode: condition.blockerCode,
      subjectKey: condition.subjectKey,
      policyVersion: condition.policyVersion,
    });
    const tail = tailBySemanticKey.get(semKey);

    if (tail === undefined) {
      // First OPEN: occurrence 1 / transition 1.
      const base = {
        blockerRecordId: nextRecordId(),
        occurrenceId: nextOccurrenceId(),
        reviewId: input.reviewId,
        blockerCode: condition.blockerCode,
        subjectKey: condition.subjectKey,
        policyVersion: condition.policyVersion,
        occurrenceOrdinal: 1,
        transitionOrdinal: 1 as const,
        priorBlockerRecordIdOrNull: null,
        supersedesOccurrenceIdOrNull: null,
        state: "OPEN" as const,
        conditionFingerprint: condition.conditionFingerprint,
        createdAt: input.createdAt,
      };
      const record = ReviewBlockerV1Schema.parse({
        ...base,
        recordFingerprint: computeReviewBlockerFingerprint(base),
      });
      openedRecords.push(record);
    } else if (tail.state === "RESOLVED") {
      // Reopen: new occurrenceId, occurrenceOrdinal = prev + 1, transitionOrdinal = 1.
      const base = {
        blockerRecordId: nextRecordId(),
        occurrenceId: nextOccurrenceId(),
        reviewId: input.reviewId,
        blockerCode: condition.blockerCode,
        subjectKey: condition.subjectKey,
        policyVersion: condition.policyVersion,
        occurrenceOrdinal: tail.occurrenceOrdinal + 1,
        transitionOrdinal: 1 as const,
        priorBlockerRecordIdOrNull: tail.blockerRecordId,
        supersedesOccurrenceIdOrNull: tail.occurrenceId,
        state: "OPEN" as const,
        conditionFingerprint: condition.conditionFingerprint,
        createdAt: input.createdAt,
      };
      const record = ReviewBlockerV1Schema.parse({
        ...base,
        recordFingerprint: computeReviewBlockerFingerprint(base),
      });
      openedRecords.push(record);
    }
    // If tail.state === "OPEN", leave the existing OPEN occurrence untouched.
  }

  const newRecords = [...resolvedRecords, ...openedRecords];
  if (input.existingBlockers.length + newRecords.length > M06_LIMITS.maxBlockersPerReview) {
    return {
      ok: false,
      code: "CAPACITY_EXCEEDED",
      reason: `blocker count ${String(input.existingBlockers.length + newRecords.length)} exceeds limit ${String(M06_LIMITS.maxBlockersPerReview)}`,
    };
  }

  return {
    ok: true,
    newRecords,
    openedRecords,
    resolvedRecords,
    allBlockersAfter: [...input.existingBlockers, ...newRecords],
  };
}

export interface ValidateAndBuildBlockerOverrideInputV1 {
  readonly reviewId: string;
  readonly activeBlockerState: ResolvedActiveBlockerStateV1;
  readonly blockerRecordId: string;
  readonly blockerOccurrenceId: string;
  readonly expectedOpenBlockerRecordFingerprint: string;
  readonly blockerCode: M06BlockerCode;
  readonly reasonCode: M06ReasonCode;
  readonly note: string;
  readonly visiblePublicationNote: string;
  readonly authorizedByPrincipalId: string;
  readonly delegationIdOrNull: string | null;
  readonly baseReviewVersion: number;
  readonly baseBlockerSetVersion: number;
  readonly createdAt: string;
  readonly overrideId?: string;
}

export type ValidateAndBuildBlockerOverrideResultV1 =
  | {
      readonly ok: true;
      readonly override: BlockerOverrideV1;
      readonly targetBlocker: ReviewBlockerV1;
    }
  | {
      readonly ok: false;
      readonly code: "BLOCKER_NOT_OVERRIDABLE" | "SCHEMA_INVALID" | "CAPACITY_EXCEEDED";
      readonly reason: string;
    };

/**
 * Validates and constructs an immutable `BlockerOverrideV1` per M06_SPEC §6.5 & §8.
 * - Rejects any hard blocker code with `BLOCKER_NOT_OVERRIDABLE`;
 * - Rejects any non-current, resolved, reopened/stale, or fingerprint-mismatched occurrence
 *   with `BLOCKER_NOT_OVERRIDABLE`;
 * - Validates closed `reasonCode`, 1–500-scalar internal `note`, and 1–300-scalar
 *   `visiblePublicationNote`.
 */
export function validateAndBuildBlockerOverride(
  input: ValidateAndBuildBlockerOverrideInputV1,
): ValidateAndBuildBlockerOverrideResultV1 {
  if (!isM06SoftBlockerCode(input.blockerCode)) {
    return {
      ok: false,
      code: "BLOCKER_NOT_OVERRIDABLE",
      reason: `hard blocker ${input.blockerCode} cannot be overridden`,
    };
  }

  const targetBlocker = input.activeBlockerState.openSoftBlockers.find(
    (blocker) => blocker.occurrenceId === input.blockerOccurrenceId,
  );
  if (targetBlocker === undefined) {
    return {
      ok: false,
      code: "BLOCKER_NOT_OVERRIDABLE",
      reason: `occurrence ${input.blockerOccurrenceId} is not an active OPEN soft blocker`,
    };
  }

  if (
    targetBlocker.blockerCode !== input.blockerCode ||
    targetBlocker.blockerRecordId !== input.blockerRecordId ||
    targetBlocker.recordFingerprint !== input.expectedOpenBlockerRecordFingerprint
  ) {
    return {
      ok: false,
      code: "BLOCKER_NOT_OVERRIDABLE",
      reason: "override target does not match exact current OPEN blocker record and fingerprint",
    };
  }

  const parsedReason = M06ReasonCodeSchema.safeParse(input.reasonCode);
  const parsedNote = M06OverrideNoteSchema.safeParse(input.note);
  const parsedVisible = M06VisiblePublicationNoteTextSchema.safeParse(input.visiblePublicationNote);
  if (!parsedReason.success || !parsedNote.success || !parsedVisible.success) {
    return {
      ok: false,
      code: "SCHEMA_INVALID",
      reason: "override reasonCode, note, or visiblePublicationNote failed validation",
    };
  }

  if (
    input.activeBlockerState.visiblePublicationNotes.length >= M06_LIMITS.maxVisiblePublicationNotes
  ) {
    return {
      ok: false,
      code: "CAPACITY_EXCEEDED",
      reason: `visible publication notes limit ${String(M06_LIMITS.maxVisiblePublicationNotes)} exceeded`,
    };
  }

  const softCode: M06SoftBlockerCode = input.blockerCode;
  const base = {
    overrideId: input.overrideId ?? generateOpaqueId("ovr_"),
    reviewId: input.reviewId,
    blockerOccurrenceId: targetBlocker.occurrenceId,
    openBlockerRecordId: targetBlocker.blockerRecordId,
    openBlockerRecordFingerprint: targetBlocker.recordFingerprint,
    blockerCode: softCode,
    reasonCode: parsedReason.data,
    note: parsedNote.data,
    visiblePublicationNote: parsedVisible.data,
    authorizedByPrincipalId: input.authorizedByPrincipalId,
    delegationIdOrNull: input.delegationIdOrNull,
    baseReviewVersion: input.baseReviewVersion,
    baseBlockerSetVersion: input.baseBlockerSetVersion,
    createdAt: input.createdAt,
  };

  const parsed = BlockerOverrideV1Schema.safeParse({
    ...base,
    recordFingerprint: computeBlockerOverrideFingerprint(base),
  });
  if (!parsed.success) {
    return {
      ok: false,
      code: "SCHEMA_INVALID",
      reason: parsed.error.issues.map((issue) => issue.message).join("; "),
    };
  }

  return { ok: true, override: parsed.data, targetBlocker };
}
