import { z } from "zod";

import { compareUnsignedUtf8 } from "../m03-normalization.js";
import {
  M05_SECTION_KEYS,
  M05DisplayClassSchema,
  M05QualifierCodeSchema,
  M05SectionKeySchema,
} from "../m05.js";
import { M06EditJoinLiteralSchema, M06SoftBlockerCodeSchema } from "./editorial.js";
import {
  boundedSafeScalarString,
  fingerprintM06,
  M06_LIMITS,
  M06ClaimEvidenceLinkIdSchema,
  M06ClaimIdSchema,
  M06DecisionIdSchema,
  M06DraftAtomIdSchema,
  M06DraftRevisionIdSchema,
  M06EvidenceItemIdSchema,
  M06GitSha40Schema,
  M06NonNegativeIntSchema,
  M06OutboxEventIdSchema,
  M06OverrideIdSchema,
  M06PositiveIntSchema,
  M06PredecessorIdSchema,
  M06PrincipalIdSchema,
  M06PublicationSnapshotIdSchema,
  M06PublicationStatusTransitionIdSchema,
  M06ReviewIdSchema,
  M06Sha256Schema,
  M06TimestampSchema,
  M06VisiblePublicationNoteTextSchema,
  omitKeys,
  uniqueStringArraySchema,
} from "./primitives.js";
import {
  getM06FieldOrderIndex,
  lookupM06FieldRegistryEntry,
  M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
  M06ApprovedFieldKeySchema,
} from "./registry.js";

const strictObject = z.strictObject;

export const M06_PUBLICATION_POLICY_VERSION = "m06-publication-policy-v1" as const;

export const M06_PUBLICATION_STATUSES = [
  "INTERNAL_APPROVED",
  "INTERNAL_HIDDEN",
  "SUPERSEDED",
  "REVOKED",
] as const;
export const M06PublicationStatusSchema = z.enum(M06_PUBLICATION_STATUSES);
export type M06PublicationStatus = z.infer<typeof M06PublicationStatusSchema>;

export const M06_REPLACEMENT_KINDS = [
  "INITIAL",
  "SUPERSEDES_APPROVED",
  "CORRECTS_HIDDEN",
  "CORRECTS_REVOKED",
] as const;
export const M06ReplacementKindSchema = z.enum(M06_REPLACEMENT_KINDS);
export type M06ReplacementKind = z.infer<typeof M06ReplacementKindSchema>;

export const M06_PUBLICATION_TRANSITION_REASON_CODES = [
  "INITIAL_APPROVAL",
  "NEW_APPROVED_REVISION",
  "EDITORIAL_HIDE",
  "EVIDENCE_REVOKED",
  "SAFETY_REVOKED",
  "IDENTITY_REVOKED",
] as const;
export const M06PublicationTransitionReasonCodeSchema = z.enum(
  M06_PUBLICATION_TRANSITION_REASON_CODES,
);
export type M06PublicationTransitionReasonCode = z.infer<
  typeof M06PublicationTransitionReasonCodeSchema
>;

export const M06_OUTBOX_EVENT_TYPES = [
  "PUBLICATION_SNAPSHOT_APPROVED_V1",
  "PUBLICATION_SNAPSHOT_SUPERSEDED_AND_APPROVED_V1",
  "PUBLICATION_SNAPSHOT_HIDDEN_V1",
  "PUBLICATION_SNAPSHOT_REVOKED_V1",
] as const;
export const M06OutboxEventTypeSchema = z.enum(M06_OUTBOX_EVENT_TYPES);
export type M06OutboxEventType = z.infer<typeof M06OutboxEventTypeSchema>;

export const M06_INTERPRETATION_CLASSES = [
  "SOURCE_FACT",
  "REPOSITORY_METADATA",
  "STATIC_INDICATION",
  "AI_OR_RULE_INFERENCE",
  "MIXED_SUPPORT",
  "PROVENANCE_METADATA",
] as const;
export const M06InterpretationClassSchema = z.enum(M06_INTERPRETATION_CLASSES);
export type M06InterpretationClass = z.infer<typeof M06InterpretationClassSchema>;

export const ApprovedContentItemV1Schema = strictObject({
  fieldKey: M06ApprovedFieldKeySchema,
  atomId: M06DraftAtomIdSchema,
  text: boundedSafeScalarString(1, 400),
  displayClass: M05DisplayClassSchema,
  qualifierCodes: z
    .array(M05QualifierCodeSchema)
    .max(40)
    .refine((values) => new Set(values).size === values.length, {
      message: "duplicate qualifierCodes forbidden",
    }),
  separatorAfterOrNull: M06EditJoinLiteralSchema.nullable(),
});
export type ApprovedContentItemV1 = z.infer<typeof ApprovedContentItemV1Schema>;

export const ApprovedContentSectionV1Schema = strictObject({
  key: M05SectionKeySchema,
  state: z.enum(["PRESENT", "NOT_PROVIDED"]),
  items: z.array(ApprovedContentItemV1Schema).max(12),
});
export type ApprovedContentSectionV1 = z.infer<typeof ApprovedContentSectionV1Schema>;

export const VisiblePublicationNoteV1Schema = strictObject({
  blockerCode: M06SoftBlockerCodeSchema,
  note: M06VisiblePublicationNoteTextSchema,
});
export type VisiblePublicationNoteV1 = z.infer<typeof VisiblePublicationNoteV1Schema>;

export function compareVisiblePublicationNotes(
  left: VisiblePublicationNoteV1,
  right: VisiblePublicationNoteV1,
): number {
  const byCode = compareUnsignedUtf8(left.blockerCode, right.blockerCode);
  return byCode !== 0 ? byCode : compareUnsignedUtf8(left.note, right.note);
}

export const ApprovedContentV1Schema = strictObject({
  schemaVersion: z.literal("M06_APPROVED_CONTENT_V1"),
  sections: z.array(ApprovedContentSectionV1Schema).length(14),
  visiblePublicationNotes: z
    .array(VisiblePublicationNoteV1Schema)
    .max(M06_LIMITS.maxVisiblePublicationNotes),
}).superRefine((value, context) => {
  if (value.sections.some((section, index) => section.key !== M05_SECTION_KEYS[index])) {
    context.addIssue({ code: "custom", message: "approved sections must follow registry order" });
  }
  const seenPairs = new Set<string>();
  let totalItems = 0;
  let syntheticCount = 0;

  for (const section of value.sections) {
    if ((section.state === "PRESENT") !== section.items.length > 0) {
      context.addIssue({
        code: "custom",
        message: `section ${section.key} state must match item presence`,
      });
    }
    totalItems += section.items.length;
    let previousOrder = -1;
    for (let itemIndex = 0; itemIndex < section.items.length; itemIndex += 1) {
      const item = section.items[itemIndex];
      if (item === undefined) continue;
      const entry = lookupM06FieldRegistryEntry(item.fieldKey);
      if (entry?.sectionKey !== section.key) {
        context.addIssue({
          code: "custom",
          message: `approved item fieldKey ${item.fieldKey} does not belong to section ${section.key}`,
        });
      }
      const orderIndex = getM06FieldOrderIndex(item.fieldKey);
      if (orderIndex < previousOrder) {
        context.addIssue({
          code: "custom",
          message: `approved items in section ${section.key} violate field registry order`,
        });
      }
      previousOrder = orderIndex;
      const pairKey = `${item.fieldKey}::${item.atomId}`;
      if (seenPairs.has(pairKey)) {
        context.addIssue({
          code: "custom",
          message: `duplicate approved item (${item.fieldKey}, ${item.atomId})`,
        });
      }
      seenPairs.add(pairKey);

      const nextItem = section.items[itemIndex + 1];
      const hasSameFieldNext = nextItem?.fieldKey === item.fieldKey;
      if (item.fieldKey === M06_SYNTHETIC_PROVENANCE_FIELD_KEY) {
        syntheticCount += 1;
        if (
          item.displayClass !== "PROVENANCE_METADATA" ||
          item.qualifierCodes.length !== 0 ||
          item.separatorAfterOrNull !== null
        ) {
          context.addIssue({
            code: "custom",
            message: "synthetic provenance item invariants violated",
          });
        }
      } else {
        if (item.displayClass === "PROVENANCE_METADATA") {
          context.addIssue({
            code: "custom",
            message: "material item cannot use PROVENANCE_METADATA displayClass",
          });
        }
        if (hasSameFieldNext && item.separatorAfterOrNull === null) {
          context.addIssue({
            code: "custom",
            message: "adjacent items within same fieldKey require non-null separatorAfterOrNull",
          });
        }
        if (!hasSameFieldNext && item.separatorAfterOrNull !== null) {
          context.addIssue({
            code: "custom",
            message: "final item of a fieldKey group must have null separatorAfterOrNull",
          });
        }
      }
    }
  }

  if (totalItems > M06_LIMITS.maxDraftItems) {
    context.addIssue({ code: "custom", message: "approved item limit 64 exceeded" });
  }
  if (syntheticCount !== 1) {
    context.addIssue({
      code: "custom",
      message:
        "approved content requires exactly one synthetic SOURCE_AND_EVIDENCE provenance item",
    });
  }

  for (let index = 1; index < value.visiblePublicationNotes.length; index += 1) {
    const previous = value.visiblePublicationNotes[index - 1];
    const current = value.visiblePublicationNotes[index];
    if (
      previous !== undefined &&
      current !== undefined &&
      compareVisiblePublicationNotes(previous, current) >= 0
    ) {
      context.addIssue({
        code: "custom",
        message:
          "visiblePublicationNotes must be strictly sorted in unsigned UTF-8 order and unique",
      });
      break;
    }
  }
});
export type ApprovedContentV1 = z.infer<typeof ApprovedContentV1Schema>;

export const PublicProvenanceFieldBindingV1Schema = strictObject({
  fieldKey: M06ApprovedFieldKeySchema,
  atomId: M06DraftAtomIdSchema,
  decisionIdOrNull: M06DecisionIdSchema.nullable(),
  claimIds: uniqueStringArraySchema(M06ClaimIdSchema, 1),
  evidenceItemIds: uniqueStringArraySchema(M06EvidenceItemIdSchema, M06_LIMITS.maxEvidenceItems),
  interpretationClass: M06InterpretationClassSchema,
}).superRefine((value, context) => {
  const isSynthetic = value.fieldKey === M06_SYNTHETIC_PROVENANCE_FIELD_KEY;
  if (isSynthetic) {
    if (
      value.decisionIdOrNull !== null ||
      value.claimIds.length !== 0 ||
      value.evidenceItemIds.length !== 0 ||
      value.interpretationClass !== "PROVENANCE_METADATA"
    ) {
      context.addIssue({
        code: "custom",
        message:
          "synthetic public provenance binding must use null decision, empty arrays, and PROVENANCE_METADATA",
      });
    }
  } else if (
    value.decisionIdOrNull === null ||
    value.claimIds.length !== 1 ||
    value.evidenceItemIds.length < 1 ||
    value.interpretationClass === "PROVENANCE_METADATA"
  ) {
    context.addIssue({
      code: "custom",
      message:
        "material public provenance binding requires decision, 1 claim, >=1 evidence item, and non-provenance class",
    });
  }
});
export type PublicProvenanceFieldBindingV1 = z.infer<typeof PublicProvenanceFieldBindingV1Schema>;

export const PublicProvenanceSummaryV1Schema = strictObject({
  schemaVersion: z.literal("M06_PUBLIC_PROVENANCE_V1"),
  sourceRevision: M06GitSha40Schema,
  fieldBindings: z.array(PublicProvenanceFieldBindingV1Schema).min(1).max(M06_LIMITS.maxDraftItems),
}).superRefine((value, context) => {
  const seen = new Set<string>();
  for (const binding of value.fieldBindings) {
    const key = `${binding.fieldKey}::${binding.atomId}`;
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        message: `duplicate public provenance binding (${binding.fieldKey}, ${binding.atomId})`,
      });
    }
    seen.add(key);
  }
});
export type PublicProvenanceSummaryV1 = z.infer<typeof PublicProvenanceSummaryV1Schema>;

export const PrivateProvenanceFieldBindingV1Schema = strictObject({
  fieldKey: M06ApprovedFieldKeySchema,
  atomId: M06DraftAtomIdSchema,
  decisionIdOrNull: M06DecisionIdSchema.nullable(),
  decisionRecordFingerprintOrNull: M06Sha256Schema.nullable(),
  claimIds: uniqueStringArraySchema(M06ClaimIdSchema, 1),
  evidenceLinkIds: uniqueStringArraySchema(
    M06ClaimEvidenceLinkIdSchema,
    M06_LIMITS.maxEvidenceLinks,
  ),
  evidenceItemIds: uniqueStringArraySchema(M06EvidenceItemIdSchema, M06_LIMITS.maxEvidenceItems),
}).superRefine((value, context) => {
  const isSynthetic = value.fieldKey === M06_SYNTHETIC_PROVENANCE_FIELD_KEY;
  if (isSynthetic) {
    if (
      value.decisionIdOrNull !== null ||
      value.decisionRecordFingerprintOrNull !== null ||
      value.claimIds.length !== 0 ||
      value.evidenceLinkIds.length !== 0 ||
      value.evidenceItemIds.length !== 0
    ) {
      context.addIssue({
        code: "custom",
        message:
          "synthetic private provenance binding requires null decision/fingerprint and empty arrays",
      });
    }
  } else if (
    value.decisionIdOrNull === null ||
    value.decisionRecordFingerprintOrNull === null ||
    value.claimIds.length !== 1 ||
    value.evidenceLinkIds.length < 1 ||
    value.evidenceItemIds.length < 1
  ) {
    context.addIssue({
      code: "custom",
      message:
        "material private provenance binding requires decision, fingerprint, claim, links, and evidence items",
    });
  }
});
export type PrivateProvenanceFieldBindingV1 = z.infer<typeof PrivateProvenanceFieldBindingV1Schema>;

export function computePrivateProvenancePreimageFingerprint(
  provenance: Omit<PrivatePublicationProvenanceV1, "publicationSnapshotId" | "recordFingerprint">,
): string {
  return fingerprintM06(provenance);
}

export function computePrivateProvenanceRecordFingerprint(
  provenance: Omit<PrivatePublicationProvenanceV1, "recordFingerprint">,
): string {
  return fingerprintM06(provenance);
}

export const PrivatePublicationProvenanceV1Schema = strictObject({
  schemaVersion: z.literal("M06_PRIVATE_PUBLICATION_PROVENANCE_V1"),
  publicationSnapshotId: M06PublicationSnapshotIdSchema,
  reviewSourceFingerprint: M06Sha256Schema,
  fieldBindings: z
    .array(PrivateProvenanceFieldBindingV1Schema)
    .min(1)
    .max(M06_LIMITS.maxDraftItems),
  overrideIds: uniqueStringArraySchema(M06OverrideIdSchema, M06_LIMITS.maxVisiblePublicationNotes),
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  const seen = new Set<string>();
  const allEvidenceIds = new Set<string>();
  const allLinkIds = new Set<string>();
  for (const binding of value.fieldBindings) {
    const key = `${binding.fieldKey}::${binding.atomId}`;
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        message: `duplicate private provenance binding (${binding.fieldKey}, ${binding.atomId})`,
      });
    }
    seen.add(key);
    for (const id of binding.evidenceItemIds) allEvidenceIds.add(id);
    for (const id of binding.evidenceLinkIds) allLinkIds.add(id);
  }
  if (allEvidenceIds.size > M06_LIMITS.maxEvidenceItems) {
    context.addIssue({
      code: "custom",
      message: "private provenance evidence item bound exceeded",
    });
  }
  if (allLinkIds.size > M06_LIMITS.maxEvidenceLinks) {
    context.addIssue({
      code: "custom",
      message: "private provenance evidence link bound exceeded",
    });
  }
  const expected = computePrivateProvenanceRecordFingerprint(
    omitKeys(value, ["recordFingerprint"]),
  );
  if (value.recordFingerprint !== expected) {
    context.addIssue({
      code: "custom",
      message: "PrivatePublicationProvenanceV1 recordFingerprint mismatch",
    });
  }
});
export type PrivatePublicationProvenanceV1 = z.infer<typeof PrivatePublicationProvenanceV1Schema>;

export function computePublicationSnapshotId(
  snapshot: Omit<PublicationSnapshotV1, "publicationSnapshotId" | "recordFingerprint">,
): string {
  return `pub_${fingerprintM06(snapshot)}`;
}

export function computePublicationSnapshotRecordFingerprint(
  snapshot: Omit<PublicationSnapshotV1, "recordFingerprint">,
): string {
  return fingerprintM06(snapshot);
}

export const PublicationSnapshotV1Schema = strictObject({
  schemaVersion: z.literal("M06_PUBLICATION_SNAPSHOT_V1"),
  publicationSnapshotId: M06PublicationSnapshotIdSchema,
  resourceIdentityId: M06PredecessorIdSchema,
  resourceVersionIdentityId: M06PredecessorIdSchema,
  sourceSnapshotId: M06PredecessorIdSchema,
  sourceRevision: M06GitSha40Schema,
  draftRevisionId: M06DraftRevisionIdSchema,
  editorialReviewId: M06ReviewIdSchema,
  predecessorPublicationSnapshotIdOrNull: M06PublicationSnapshotIdSchema.nullable(),
  replacementKind: M06ReplacementKindSchema,
  approvedContent: ApprovedContentV1Schema,
  publicProvenanceSummary: PublicProvenanceSummaryV1Schema,
  contentFingerprint: M06Sha256Schema,
  provenanceFingerprint: M06Sha256Schema,
  privateProvenanceFingerprint: M06Sha256Schema,
  publicationPolicyVersion: z.literal(M06_PUBLICATION_POLICY_VERSION),
  fieldRegistryFingerprint: M06Sha256Schema,
  approvedByPrincipalId: M06PrincipalIdSchema,
  approvedAt: M06TimestampSchema,
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  if (
    (value.replacementKind === "INITIAL") !==
    (value.predecessorPublicationSnapshotIdOrNull === null)
  ) {
    context.addIssue({
      code: "custom",
      message: "replacementKind INITIAL requires null predecessorPublicationSnapshotIdOrNull",
    });
  }
  if (value.publicProvenanceSummary.sourceRevision !== value.sourceRevision) {
    context.addIssue({
      code: "custom",
      message: "publicProvenanceSummary sourceRevision must match snapshot sourceRevision",
    });
  }
  const approvedItems = value.approvedContent.sections.flatMap((section) => section.items);
  if (approvedItems.length !== value.publicProvenanceSummary.fieldBindings.length) {
    context.addIssue({
      code: "custom",
      message: "publicProvenanceSummary fieldBindings must be 1:1 with approvedContent items",
    });
  } else {
    for (let index = 0; index < approvedItems.length; index += 1) {
      const item = approvedItems[index];
      const binding = value.publicProvenanceSummary.fieldBindings[index];
      if (
        item === undefined ||
        binding?.fieldKey !== item.fieldKey ||
        binding.atomId !== item.atomId
      ) {
        context.addIssue({
          code: "custom",
          message: "publicProvenanceSummary fieldBindings order must match approvedContent items",
        });
        break;
      }
    }
  }
  if (value.contentFingerprint !== fingerprintM06(value.approvedContent)) {
    context.addIssue({ code: "custom", message: "snapshot contentFingerprint mismatch" });
  }
  if (value.provenanceFingerprint !== fingerprintM06(value.publicProvenanceSummary)) {
    context.addIssue({ code: "custom", message: "snapshot provenanceFingerprint mismatch" });
  }
  const expectedId = computePublicationSnapshotId(
    omitKeys(value, ["publicationSnapshotId", "recordFingerprint"]),
  );
  if (value.publicationSnapshotId !== expectedId) {
    context.addIssue({ code: "custom", message: "publicationSnapshotId preimage mismatch" });
  }
  const expectedRecordFingerprint = computePublicationSnapshotRecordFingerprint(
    omitKeys(value, ["recordFingerprint"]),
  );
  if (value.recordFingerprint !== expectedRecordFingerprint) {
    context.addIssue({
      code: "custom",
      message: "PublicationSnapshotV1 recordFingerprint mismatch",
    });
  }
});
export type PublicationSnapshotV1 = z.infer<typeof PublicationSnapshotV1Schema>;

export function computePublicationStatusTransitionId(
  transition: Omit<PublicationStatusTransitionV1, "transitionId" | "recordFingerprint">,
): string {
  return `pst_${fingerprintM06(transition)}`;
}

export function computePublicationStatusTransitionRecordFingerprint(
  transition: Omit<PublicationStatusTransitionV1, "recordFingerprint">,
): string {
  return fingerprintM06(transition);
}

export const PublicationStatusTransitionV1Schema = strictObject({
  schemaVersion: z.literal("M06_PUBLICATION_STATUS_TRANSITION_V1"),
  transitionId: M06PublicationStatusTransitionIdSchema,
  publicationSnapshotId: M06PublicationSnapshotIdSchema,
  priorTransitionIdOrNull: M06PublicationStatusTransitionIdSchema.nullable(),
  fromStatusOrNull: M06PublicationStatusSchema.nullable(),
  toStatus: M06PublicationStatusSchema,
  reasonCode: M06PublicationTransitionReasonCodeSchema,
  actorPrincipalId: M06PrincipalIdSchema,
  occurredAt: M06TimestampSchema,
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  const validInitial =
    value.fromStatusOrNull === null &&
    value.toStatus === "INTERNAL_APPROVED" &&
    value.priorTransitionIdOrNull === null &&
    value.reasonCode === "INITIAL_APPROVAL";
  const validSupersede =
    value.fromStatusOrNull === "INTERNAL_APPROVED" &&
    value.toStatus === "SUPERSEDED" &&
    value.priorTransitionIdOrNull !== null &&
    value.reasonCode === "NEW_APPROVED_REVISION";
  const validHide =
    value.fromStatusOrNull === "INTERNAL_APPROVED" &&
    value.toStatus === "INTERNAL_HIDDEN" &&
    value.priorTransitionIdOrNull !== null &&
    value.reasonCode === "EDITORIAL_HIDE";
  const validRevoke =
    value.fromStatusOrNull === "INTERNAL_APPROVED" &&
    value.toStatus === "REVOKED" &&
    value.priorTransitionIdOrNull !== null &&
    (value.reasonCode === "EVIDENCE_REVOKED" ||
      value.reasonCode === "SAFETY_REVOKED" ||
      value.reasonCode === "IDENTITY_REVOKED");

  if (!validInitial && !validSupersede && !validHide && !validRevoke) {
    context.addIssue({
      code: "custom",
      message: "invalid publication status transition or reasonCode",
    });
  }
  const expectedId = computePublicationStatusTransitionId(
    omitKeys(value, ["transitionId", "recordFingerprint"]),
  );
  if (value.transitionId !== expectedId) {
    context.addIssue({ code: "custom", message: "transitionId preimage mismatch" });
  }
  const expectedRecordFingerprint = computePublicationStatusTransitionRecordFingerprint(
    omitKeys(value, ["recordFingerprint"]),
  );
  if (value.recordFingerprint !== expectedRecordFingerprint) {
    context.addIssue({
      code: "custom",
      message: "PublicationStatusTransitionV1 recordFingerprint mismatch",
    });
  }
});
export type PublicationStatusTransitionV1 = z.infer<typeof PublicationStatusTransitionV1Schema>;

export const CurrentPublicationPointerV1Schema = strictObject({
  resourceIdentityId: M06PredecessorIdSchema,
  approvedSnapshotIdOrNull: M06PublicationSnapshotIdSchema.nullable(),
  latestHistoricalSnapshotIdOrNull: M06PublicationSnapshotIdSchema.nullable(),
  latestHistoricalStatusOrNull: M06PublicationStatusSchema.nullable(),
  latestTransitionIdOrNull: M06PublicationStatusTransitionIdSchema.nullable(),
  pointerVersion: M06PositiveIntSchema,
}).superRefine((value, context) => {
  const allNull =
    value.approvedSnapshotIdOrNull === null &&
    value.latestHistoricalSnapshotIdOrNull === null &&
    value.latestHistoricalStatusOrNull === null &&
    value.latestTransitionIdOrNull === null;
  const approvedActive =
    value.approvedSnapshotIdOrNull !== null &&
    value.latestHistoricalSnapshotIdOrNull === value.approvedSnapshotIdOrNull &&
    value.latestHistoricalStatusOrNull === "INTERNAL_APPROVED" &&
    value.latestTransitionIdOrNull !== null;
  const hiddenOrRevoked =
    value.approvedSnapshotIdOrNull === null &&
    value.latestHistoricalSnapshotIdOrNull !== null &&
    (value.latestHistoricalStatusOrNull === "INTERNAL_HIDDEN" ||
      value.latestHistoricalStatusOrNull === "REVOKED") &&
    value.latestTransitionIdOrNull !== null;

  if (!allNull && !approvedActive && !hiddenOrRevoked) {
    context.addIssue({ code: "custom", message: "inconsistent CurrentPublicationPointerV1 state" });
  }
});
export type CurrentPublicationPointerV1 = z.infer<typeof CurrentPublicationPointerV1Schema>;

export const PublicationOutboxPayloadV1Schema = strictObject({
  approvedSnapshotIdOrNull: M06PublicationSnapshotIdSchema.nullable(),
  latestHistoricalSnapshotId: M06PublicationSnapshotIdSchema,
  latestHistoricalStatus: M06PublicationStatusSchema,
  pointerVersion: M06PositiveIntSchema,
});
export type PublicationOutboxPayloadV1 = z.infer<typeof PublicationOutboxPayloadV1Schema>;

export function computeOutboxEventId(
  event: Omit<PublicationOutboxEventV1, "eventId" | "recordFingerprint">,
): string {
  return `evt_${fingerprintM06(event)}`;
}

export function computeOutboxEventRecordFingerprint(
  event: Omit<PublicationOutboxEventV1, "recordFingerprint">,
): string {
  return fingerprintM06(event);
}

export const PublicationOutboxEventV1Schema = strictObject({
  schemaVersion: z.literal("M06_PUBLICATION_OUTBOX_EVENT_V1"),
  eventId: M06OutboxEventIdSchema,
  eventType: M06OutboxEventTypeSchema,
  resourceIdentityId: M06PredecessorIdSchema,
  aggregateVersion: M06PositiveIntSchema,
  publicationSnapshotIds: uniqueStringArraySchema(M06PublicationSnapshotIdSchema, 2).min(1),
  transitionIds: uniqueStringArraySchema(M06PublicationStatusTransitionIdSchema, 2).min(1),
  payload: PublicationOutboxPayloadV1Schema,
  payloadFingerprint: M06Sha256Schema,
  createdAt: M06TimestampSchema,
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  if (value.payload.pointerVersion !== value.aggregateVersion) {
    context.addIssue({
      code: "custom",
      message: "outbox payload pointerVersion must match aggregateVersion",
    });
  }
  if (value.payloadFingerprint !== fingerprintM06(value.payload)) {
    context.addIssue({ code: "custom", message: "outbox payloadFingerprint mismatch" });
  }
  if (value.eventType === "PUBLICATION_SNAPSHOT_APPROVED_V1") {
    if (
      value.payload.latestHistoricalStatus !== "INTERNAL_APPROVED" ||
      value.payload.approvedSnapshotIdOrNull !== value.payload.latestHistoricalSnapshotId ||
      value.transitionIds.length !== 1
    ) {
      context.addIssue({
        code: "custom",
        message: "invalid PUBLICATION_SNAPSHOT_APPROVED_V1 shape",
      });
    }
  } else if (value.eventType === "PUBLICATION_SNAPSHOT_SUPERSEDED_AND_APPROVED_V1") {
    if (
      value.payload.latestHistoricalStatus !== "INTERNAL_APPROVED" ||
      value.payload.approvedSnapshotIdOrNull !== value.payload.latestHistoricalSnapshotId ||
      value.publicationSnapshotIds.length !== 2 ||
      value.transitionIds.length !== 2
    ) {
      context.addIssue({
        code: "custom",
        message: "invalid PUBLICATION_SNAPSHOT_SUPERSEDED_AND_APPROVED_V1 shape",
      });
    }
  } else if (value.eventType === "PUBLICATION_SNAPSHOT_HIDDEN_V1") {
    if (
      value.payload.latestHistoricalStatus !== "INTERNAL_HIDDEN" ||
      value.payload.approvedSnapshotIdOrNull !== null ||
      value.publicationSnapshotIds.length !== 1 ||
      value.transitionIds.length !== 1
    ) {
      context.addIssue({ code: "custom", message: "invalid PUBLICATION_SNAPSHOT_HIDDEN_V1 shape" });
    }
  } else {
    if (
      value.payload.latestHistoricalStatus !== "REVOKED" ||
      value.payload.approvedSnapshotIdOrNull !== null ||
      value.publicationSnapshotIds.length !== 1 ||
      value.transitionIds.length !== 1
    ) {
      context.addIssue({
        code: "custom",
        message: "invalid PUBLICATION_SNAPSHOT_REVOKED_V1 shape",
      });
    }
  }
  const expectedId = computeOutboxEventId(omitKeys(value, ["eventId", "recordFingerprint"]));
  if (value.eventId !== expectedId) {
    context.addIssue({ code: "custom", message: "outbox eventId preimage mismatch" });
  }
  const expectedRecordFingerprint = computeOutboxEventRecordFingerprint(
    omitKeys(value, ["recordFingerprint"]),
  );
  if (value.recordFingerprint !== expectedRecordFingerprint) {
    context.addIssue({
      code: "custom",
      message: "PublicationOutboxEventV1 recordFingerprint mismatch",
    });
  }
});
export type PublicationOutboxEventV1 = z.infer<typeof PublicationOutboxEventV1Schema>;

export const M06_OUTBOX_DELIVERY_STATUSES = [
  "PENDING",
  "LEASED",
  "DELIVERED",
  "DEAD_LETTERED",
] as const;
export const M06OutboxDeliveryStatusSchema = z.enum(M06_OUTBOX_DELIVERY_STATUSES);
export type M06OutboxDeliveryStatus = z.infer<typeof M06OutboxDeliveryStatusSchema>;

export const OutboxDeliveryStateV1Schema = strictObject({
  eventId: M06OutboxEventIdSchema,
  status: M06OutboxDeliveryStatusSchema,
  attemptCount: M06NonNegativeIntSchema.max(M06_LIMITS.maxOutboxAttempts),
  leaseOwnerOrNull: boundedSafeScalarString(1, 200).nullable(),
  leaseExpiresAtOrNull: M06TimestampSchema.nullable(),
  deliveredAtOrNull: M06TimestampSchema.nullable(),
  lastErrorCodeOrNull: boundedSafeScalarString(1, 100).nullable(),
  deliveryVersion: M06PositiveIntSchema,
});
export type OutboxDeliveryStateV1 = z.infer<typeof OutboxDeliveryStateV1Schema>;
