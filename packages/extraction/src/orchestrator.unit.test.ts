import type { ExtractionFieldResultV1 } from "@ai-ark/contracts";
import { describe, expect, it } from "vitest";

import type { ExtractionConflictV1 } from "./deterministic.js";
import { mergeAnalysisFields } from "./orchestrator.js";

describe("M03 analysis conflict merging", () => {
  it("preserves prior deterministic and AI conflict records when multiple ambiguity signals target the same field", () => {
    const existingConflict: ExtractionConflictV1 = {
      id: `conf_${"1".repeat(64)}`,
      fieldKey: "capabilities",
      reasonCode: "SAME_TIER_DISTINCT_VALUES",
      candidateIds: [`cand_${"a".repeat(64)}`],
      aiProposalIds: [],
      preferredCandidateIdOrNull: null,
      preferenceIsNonCanonicalGuidance: false,
      sourceReferenceIds: [`src_${"2".repeat(64)}`],
    };
    const deterministicFields: readonly ExtractionFieldResultV1[] = [
      {
        fieldKey: "capabilities",
        value: [],
        status: "CONFLICTING",
        claimClass: "SOURCE_FACT",
        confidence: null,
        deterministicCandidateIds: [...existingConflict.candidateIds],
        aiProposalIds: [],
        evidenceIds: [...existingConflict.sourceReferenceIds],
        conflictIds: [existingConflict.id],
        warningCodes: ["MULTIPLE_EXPLICIT_VALUES"],
        extractorRefs: ["xtr_det"],
      },
    ];
    const proposals = [
      {
        kind: "AMBIGUITY_SIGNAL",
        targetFieldKey: "capabilities",
        reason: "DETERMINISTIC_AI_DISAGREEMENT",
        candidateIds: [`cand_${"b".repeat(64)}`],
        interpretedAIProposalIds: [`aip_${"3".repeat(64)}`],
        sourceReferenceIds: [`src_${"4".repeat(64)}`],
      },
      {
        kind: "AMBIGUITY_SIGNAL",
        targetFieldKey: "capabilities",
        reason: "MULTIPLE_INTERPRETATIONS",
        candidateIds: [],
        interpretedAIProposalIds: [`aip_${"5".repeat(64)}`],
        sourceReferenceIds: [`src_${"6".repeat(64)}`],
      },
    ];

    const merged = mergeAnalysisFields(
      deterministicFields,
      [existingConflict],
      proposals,
      "xtr_ai",
      false,
    );

    expect(merged.conflicts).toHaveLength(3);
    const capabilityField = merged.fields.find(({ fieldKey }) => fieldKey === "capabilities");
    expect(capabilityField?.status).toBe("CONFLICTING");
    expect(capabilityField?.claimClass).toBe("MIXED_SUPPORT");
    expect(capabilityField?.conflictIds).toEqual(merged.conflicts.map(({ id }) => id).sort());
    expect(capabilityField?.deterministicCandidateIds).toEqual(
      [`cand_${"a".repeat(64)}`, `cand_${"b".repeat(64)}`].sort(),
    );
    expect(capabilityField?.aiProposalIds).toEqual(
      [`aip_${"3".repeat(64)}`, `aip_${"5".repeat(64)}`].sort(),
    );
    expect(capabilityField?.evidenceIds).toEqual(
      [`src_${"2".repeat(64)}`, `src_${"4".repeat(64)}`, `src_${"6".repeat(64)}`].sort(),
    );
  });
});
