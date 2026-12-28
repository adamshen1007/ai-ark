import { z } from "zod";

import { ExpectedPredecessorStateV1Schema, M03FieldKeySchema } from "../m03.js";
import { DraftItemV1Schema, M05SectionKeySchema } from "../m05.js";
import {
  boundedSafeScalarString,
  fingerprintM06,
  M06_LIMITS,
  M06BlockerOccurrenceIdSchema,
  M06BlockerRecordIdSchema,
  M06ClaimIdSchema,
  M06DecisionIdSchema,
  M06DelegationIdSchema,
  M06DraftAtomIdSchema,
  M06DraftRevisionIdSchema,
  M06EvidenceItemIdSchema,
  M06GitSha40Schema,
  M06InternalNoteSchema,
  M06NonNegativeIntSchema,
  M06NoteIdSchema,
  M06OverrideIdSchema,
  M06OverrideNoteSchema,
  M06PositiveIntSchema,
  M06PredecessorIdSchema,
  M06PrincipalIdSchema,
  M06ReviewIdSchema,
  M06Sha256Schema,
  M06TimestampSchema,
  M06VisiblePublicationNoteTextSchema,
  omitKeys,
  uniqueStringArraySchema,
} from "./primitives.js";
import {
  lookupM06MaterialFieldBySectionAndSource,
  M06_FIELD_PATH_ITEMS_TEXT,
  M06_FIELD_REGISTRY_VERSION,
  M06FieldDecideCapabilitySchema,
  M06HidePolicySchema,
  M06MaterialFieldClassSchema,
  M06MaterialFieldKeySchema,
} from "./registry.js";

const strictObject = z.strictObject;

export const M06_REVIEW_STATES = [
  "OPEN",
  "READY_FOR_APPROVAL",
  "APPROVED",
  "REJECTED",
  "SUPERSEDED",
] as const;
export const M06ReviewStateSchema = z.enum(M06_REVIEW_STATES);
export type M06ReviewState = z.infer<typeof M06ReviewStateSchema>;

export const EditorialReviewV1Schema = strictObject({
  reviewId: M06ReviewIdSchema,
  draftRevisionId: M06DraftRevisionIdSchema,
  draftRecordFingerprint: M06Sha256Schema,
  reviewSourceFingerprint: M06Sha256Schema,
  resourceIdentityId: M06PredecessorIdSchema,
  resourceVersionIdentityId: M06PredecessorIdSchema,
  sourceSnapshotId: M06PredecessorIdSchema,
  sourceRevision: M06GitSha40Schema,
  state: M06ReviewStateSchema,
  recordVersion: M06PositiveIntSchema,
  decisionSetVersion: M06PositiveIntSchema,
  blockerSetVersion: M06PositiveIntSchema,
  openedBy: M06PrincipalIdSchema,
  openedAt: M06TimestampSchema,
  readyAtOrNull: M06TimestampSchema.nullable(),
  closedAtOrNull: M06TimestampSchema.nullable(),
}).superRefine((value, context) => {
  if (value.state === "OPEN" && (value.readyAtOrNull !== null || value.closedAtOrNull !== null)) {
    context.addIssue({ code: "custom", message: "OPEN review cannot have readyAt or closedAt" });
  }
  if (
    value.state === "READY_FOR_APPROVAL" &&
    (value.readyAtOrNull === null || value.closedAtOrNull !== null)
  ) {
    context.addIssue({
      code: "custom",
      message: "READY_FOR_APPROVAL review requires readyAtOrNull and null closedAtOrNull",
    });
  }
  if (
    value.state === "APPROVED" &&
    (value.readyAtOrNull === null || value.closedAtOrNull === null)
  ) {
    context.addIssue({
      code: "custom",
      message: "APPROVED review requires both readyAtOrNull and closedAtOrNull",
    });
  }
  if (
    (value.state === "REJECTED" || value.state === "SUPERSEDED") &&
    value.closedAtOrNull === null
  ) {
    context.addIssue({
      code: "custom",
      message: "REJECTED or SUPERSEDED review requires closedAtOrNull",
    });
  }
});
export type EditorialReviewV1 = z.infer<typeof EditorialReviewV1Schema>;

export const EditorialReviewWithGuardsV1Schema = strictObject({
  review: EditorialReviewV1Schema,
  noteSetVersion: M06PositiveIntSchema,
  overrideSetVersion: M06PositiveIntSchema,
  fieldRegistryVersion: z.literal(M06_FIELD_REGISTRY_VERSION),
  fieldRegistryFingerprint: M06Sha256Schema,
  expectedPredecessorState: ExpectedPredecessorStateV1Schema,
});
export type EditorialReviewWithGuardsV1 = z.infer<typeof EditorialReviewWithGuardsV1Schema>;

export const M06ResourceCommandGuardV1Schema = strictObject({
  resourceIdentityId: M06PredecessorIdSchema,
  guardVersion: M06PositiveIntSchema,
});
export type M06ResourceCommandGuardV1 = z.infer<typeof M06ResourceCommandGuardV1Schema>;

export const DraftFieldAddressV1Schema = strictObject({
  sectionKey: M05SectionKeySchema,
  sourceFieldKey: M03FieldKeySchema,
  fieldPath: z.literal(M06_FIELD_PATH_ITEMS_TEXT),
}).superRefine((value, context) => {
  if (
    lookupM06MaterialFieldBySectionAndSource(value.sectionKey, value.sourceFieldKey) === undefined
  ) {
    context.addIssue({
      code: "custom",
      message: "unlisted sectionKey/sourceFieldKey combination",
    });
  }
});
export type DraftFieldAddressV1 = z.infer<typeof DraftFieldAddressV1Schema>;

export const DraftFieldAtomV1Schema = DraftItemV1Schema.extend({
  hidePolicy: M06HidePolicySchema,
});
export type DraftFieldAtomV1 = z.infer<typeof DraftFieldAtomV1Schema>;

export const DraftFieldV1Schema = strictObject({
  fieldKey: M06MaterialFieldKeySchema,
  sectionKey: M05SectionKeySchema,
  sourceFieldKey: M03FieldKeySchema,
  fieldPath: z.literal(M06_FIELD_PATH_ITEMS_TEXT),
  fieldClass: M06MaterialFieldClassSchema,
  requiredCapability: M06FieldDecideCapabilitySchema,
  hidePolicy: M06HidePolicySchema,
  atoms: z.array(DraftFieldAtomV1Schema).min(1).max(M06_LIMITS.maxDraftItems),
}).superRefine((value, context) => {
  const entry = lookupM06MaterialFieldBySectionAndSource(value.sectionKey, value.sourceFieldKey);
  if (
    entry?.fieldKey !== value.fieldKey ||
    entry.fieldClass !== value.fieldClass ||
    entry.requiredCapability !== value.requiredCapability
  ) {
    context.addIssue({ code: "custom", message: "draft field does not match M06 field registry" });
  }
  const atomIds = value.atoms.map((atom) => atom.atomId);
  if (new Set(atomIds).size !== atomIds.length) {
    context.addIssue({ code: "custom", message: "duplicate atomId inside DraftFieldV1" });
  }
  const hasRequiredAtom = value.atoms.some((atom) => atom.hidePolicy === "REQUIRED_NO_HIDE");
  if ((value.hidePolicy === "REQUIRED_NO_HIDE") !== hasRequiredAtom) {
    context.addIssue({
      code: "custom",
      message: "DraftFieldV1 hidePolicy must be REQUIRED_NO_HIDE iff any atom is REQUIRED_NO_HIDE",
    });
  }
});
export type DraftFieldV1 = z.infer<typeof DraftFieldV1Schema>;

export const M06_FIELD_DECISIONS = [
  "ACCEPT",
  "EDIT",
  "REJECT",
  "MARK_UNSUPPORTED",
  "REQUEST_EVIDENCE",
  "REQUEST_CREATOR_CLARIFICATION",
  "HIDE",
] as const;
export const M06FieldDecisionSchema = z.enum(M06_FIELD_DECISIONS);
export type M06FieldDecision = z.infer<typeof M06FieldDecisionSchema>;

export const M06_EDIT_JOIN_LITERALS = [" ", ", ", "; ", " — ", ". "] as const;
export const M06EditJoinLiteralSchema = z.enum(M06_EDIT_JOIN_LITERALS);
export type M06EditJoinLiteral = z.infer<typeof M06EditJoinLiteralSchema>;

export function computeEditProgramFingerprint(
  program: Omit<EditProgramV1, "programFingerprint">,
): string {
  return fingerprintM06(program);
}

export const EditProgramV1Schema = strictObject({
  schemaVersion: z.literal("M06_EDIT_PROGRAM_V1"),
  fieldKey: M06MaterialFieldKeySchema,
  selectedAtomIds: z.array(M06DraftAtomIdSchema).min(1).max(M06_LIMITS.maxDraftItems),
  joinLiteralOrNull: M06EditJoinLiteralSchema.nullable(),
  programFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  if (new Set(value.selectedAtomIds).size !== value.selectedAtomIds.length) {
    context.addIssue({ code: "custom", message: "selectedAtomIds must be duplicate-free" });
  }
  if ((value.selectedAtomIds.length === 1) !== (value.joinLiteralOrNull === null)) {
    context.addIssue({
      code: "custom",
      message: "joinLiteralOrNull must be null iff selectedAtomIds has length 1",
    });
  }
  const expected = computeEditProgramFingerprint(omitKeys(value, ["programFingerprint"]));
  if (value.programFingerprint !== expected) {
    context.addIssue({ code: "custom", message: "EditProgramV1 programFingerprint mismatch" });
  }
});
export type EditProgramV1 = z.infer<typeof EditProgramV1Schema>;

export const M06_REASON_CODES = [
  "SOURCE_CONFIRMED",
  "COPY_CLARIFIED",
  "DUPLICATE_REMOVED",
  "OUT_OF_SCOPE_REMOVED",
  "EVIDENCE_INSUFFICIENT",
  "SOURCE_CONFLICT",
  "IDENTITY_UNRESOLVED",
  "LICENSE_UNRESOLVED",
  "SAFETY_WITHHELD",
  "CREATOR_INPUT_REQUIRED",
  "TECHNICAL_CORRECTION",
  "REVIEW_REJECTED",
] as const;
export const M06ReasonCodeSchema = z.enum(M06_REASON_CODES);
export type M06ReasonCode = z.infer<typeof M06ReasonCodeSchema>;

export function computeFieldReviewDecisionFingerprint(
  decision: Omit<FieldReviewDecisionV1, "recordFingerprint">,
): string {
  return fingerprintM06(decision);
}

export const FieldReviewDecisionV1Schema = strictObject({
  decisionId: M06DecisionIdSchema,
  reviewId: M06ReviewIdSchema,
  fieldKey: M06MaterialFieldKeySchema,
  ordinal: M06PositiveIntSchema,
  supersedesDecisionIdOrNull: M06DecisionIdSchema.nullable(),
  decision: M06FieldDecisionSchema,
  replacementOrNull: EditProgramV1Schema.nullable(),
  reasonCode: M06ReasonCodeSchema,
  noteOrNull: M06InternalNoteSchema.nullable(),
  evidenceItemIds: uniqueStringArraySchema(M06EvidenceItemIdSchema, M06_LIMITS.maxEvidenceItems),
  claimIds: uniqueStringArraySchema(M06ClaimIdSchema, 20),
  reviewerId: M06PrincipalIdSchema,
  baseReviewVersion: M06PositiveIntSchema,
  baseFieldVersion: M06NonNegativeIntSchema,
  decidedAt: M06TimestampSchema,
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  if ((value.ordinal === 1) !== (value.supersedesDecisionIdOrNull === null)) {
    context.addIssue({
      code: "custom",
      message: "supersedesDecisionIdOrNull must be null iff ordinal is 1",
    });
  }
  if (value.baseFieldVersion !== value.ordinal - 1) {
    context.addIssue({ code: "custom", message: "baseFieldVersion must equal ordinal - 1" });
  }
  if ((value.decision === "EDIT") !== (value.replacementOrNull !== null)) {
    context.addIssue({
      code: "custom",
      message: "replacementOrNull must be present iff decision is EDIT",
    });
  }
  if (value.replacementOrNull !== null && value.replacementOrNull.fieldKey !== value.fieldKey) {
    context.addIssue({
      code: "custom",
      message: "EditProgramV1 fieldKey must match decision fieldKey",
    });
  }
  const expected = computeFieldReviewDecisionFingerprint(omitKeys(value, ["recordFingerprint"]));
  if (value.recordFingerprint !== expected) {
    context.addIssue({
      code: "custom",
      message: "FieldReviewDecisionV1 recordFingerprint mismatch",
    });
  }
});
export type FieldReviewDecisionV1 = z.infer<typeof FieldReviewDecisionV1Schema>;

export function computeReviewerNoteFingerprint(
  note: Omit<ReviewerNoteV1, "recordFingerprint">,
): string {
  return fingerprintM06(note);
}

export const ReviewerNoteV1Schema = strictObject({
  schemaVersion: z.literal("M06_REVIEWER_NOTE_V1"),
  noteId: M06NoteIdSchema,
  reviewId: M06ReviewIdSchema,
  scopeFieldKeyOrNull: M06MaterialFieldKeySchema.nullable(),
  scopeBlockerIdOrNull: M06BlockerRecordIdSchema.nullable(),
  body: M06InternalNoteSchema,
  authorPrincipalId: M06PrincipalIdSchema,
  baseReviewVersion: M06PositiveIntSchema,
  createdAt: M06TimestampSchema,
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  if (value.scopeFieldKeyOrNull !== null && value.scopeBlockerIdOrNull !== null) {
    context.addIssue({
      code: "custom",
      message: "reviewer note may scope to at most one of field or blocker",
    });
  }
  const expected = computeReviewerNoteFingerprint(omitKeys(value, ["recordFingerprint"]));
  if (value.recordFingerprint !== expected) {
    context.addIssue({ code: "custom", message: "ReviewerNoteV1 recordFingerprint mismatch" });
  }
});
export type ReviewerNoteV1 = z.infer<typeof ReviewerNoteV1Schema>;

export const M06_HARD_BLOCKER_CODES = [
  "NO_VALID_SKILL",
  "AMBIGUOUS_RESOURCE_IDENTITY",
  "MISSING_SOURCE_REVISION",
  "UNSUPPORTED_MATERIAL_CLAIM",
  "INSTALLATION_WITHOUT_EVIDENCE",
  "UNRESOLVED_LICENSE_CONFLICT",
  "DUPLICATE_UNRESOLVED",
  "SEVERE_SOURCE_SAFETY_FINDING",
  "SCHEMA_INVALID",
  "CREATOR_CLARIFICATION_REQUIRED",
  "SOURCE_BYTES_UNAVAILABLE",
  "UPSTREAM_INTEGRITY_FAILED",
  "INCOMPLETE_FIELD_DECISIONS",
  "IDENTITY_VERSION_STALE",
] as const;
export const M06HardBlockerCodeSchema = z.enum(M06_HARD_BLOCKER_CODES);
export type M06HardBlockerCode = z.infer<typeof M06HardBlockerCodeSchema>;

export const M06_SOFT_BLOCKER_CODES = [
  "NONMATERIAL_CREATOR_CLARIFICATION",
  "NONMATERIAL_SOURCE_BYTES_UNAVAILABLE",
  "ADVISORY_ACQUISITION_WARNING",
] as const;
export const M06SoftBlockerCodeSchema = z.enum(M06_SOFT_BLOCKER_CODES);
export type M06SoftBlockerCode = z.infer<typeof M06SoftBlockerCodeSchema>;

export const M06_BLOCKER_CODES = [...M06_HARD_BLOCKER_CODES, ...M06_SOFT_BLOCKER_CODES] as const;
export const M06BlockerCodeSchema = z.enum(M06_BLOCKER_CODES);
export type M06BlockerCode = z.infer<typeof M06BlockerCodeSchema>;

export function isM06SoftBlockerCode(code: M06BlockerCode): code is M06SoftBlockerCode {
  return (M06_SOFT_BLOCKER_CODES as readonly string[]).includes(code);
}

export const M06_BLOCKER_STATES = ["OPEN", "RESOLVED"] as const;
export const M06BlockerStateSchema = z.enum(M06_BLOCKER_STATES);
export type M06BlockerState = z.infer<typeof M06BlockerStateSchema>;

export const M06_BLOCKER_POLICY_VERSION = "m06-blocker-policy-v1" as const;

export function computeReviewBlockerFingerprint(
  blocker: Omit<ReviewBlockerV1, "recordFingerprint">,
): string {
  return fingerprintM06(blocker);
}

export const ReviewBlockerV1Schema = strictObject({
  blockerRecordId: M06BlockerRecordIdSchema,
  occurrenceId: M06BlockerOccurrenceIdSchema,
  reviewId: M06ReviewIdSchema,
  blockerCode: M06BlockerCodeSchema,
  subjectKey: boundedSafeScalarString(1, 500),
  policyVersion: z.literal(M06_BLOCKER_POLICY_VERSION),
  occurrenceOrdinal: M06PositiveIntSchema,
  transitionOrdinal: z.union([z.literal(1), z.literal(2)]),
  priorBlockerRecordIdOrNull: M06BlockerRecordIdSchema.nullable(),
  supersedesOccurrenceIdOrNull: M06BlockerOccurrenceIdSchema.nullable(),
  state: M06BlockerStateSchema,
  conditionFingerprint: M06Sha256Schema,
  createdAt: M06TimestampSchema,
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  const isFirstOpen = value.occurrenceOrdinal === 1 && value.transitionOrdinal === 1;
  const isResolved = value.transitionOrdinal === 2;
  const isReopenedOpen = value.occurrenceOrdinal > 1 && value.transitionOrdinal === 1;
  if (isFirstOpen) {
    if (
      value.state !== "OPEN" ||
      value.priorBlockerRecordIdOrNull !== null ||
      value.supersedesOccurrenceIdOrNull !== null
    ) {
      context.addIssue({
        code: "custom",
        message: "first OPEN blocker requires state=OPEN and null prior/supersedes",
      });
    }
  } else if (isResolved) {
    if (
      value.state !== "RESOLVED" ||
      value.priorBlockerRecordIdOrNull === null ||
      value.supersedesOccurrenceIdOrNull !== null
    ) {
      context.addIssue({
        code: "custom",
        message: "RESOLVED blocker requires transitionOrdinal=2, non-null prior, null supersedes",
      });
    }
  } else if (isReopenedOpen) {
    if (
      value.state !== "OPEN" ||
      value.priorBlockerRecordIdOrNull === null ||
      value.supersedesOccurrenceIdOrNull === null ||
      value.supersedesOccurrenceIdOrNull === value.occurrenceId
    ) {
      context.addIssue({
        code: "custom",
        message:
          "reopened OPEN blocker requires non-null prior and distinct supersedesOccurrenceId",
      });
    }
  }
  const expected = computeReviewBlockerFingerprint(omitKeys(value, ["recordFingerprint"]));
  if (value.recordFingerprint !== expected) {
    context.addIssue({ code: "custom", message: "ReviewBlockerV1 recordFingerprint mismatch" });
  }
});
export type ReviewBlockerV1 = z.infer<typeof ReviewBlockerV1Schema>;

export function computeBlockerOverrideFingerprint(
  override: Omit<BlockerOverrideV1, "recordFingerprint">,
): string {
  return fingerprintM06(override);
}

export const BlockerOverrideV1Schema = strictObject({
  overrideId: M06OverrideIdSchema,
  reviewId: M06ReviewIdSchema,
  blockerOccurrenceId: M06BlockerOccurrenceIdSchema,
  openBlockerRecordId: M06BlockerRecordIdSchema,
  openBlockerRecordFingerprint: M06Sha256Schema,
  blockerCode: M06SoftBlockerCodeSchema,
  reasonCode: M06ReasonCodeSchema,
  note: M06OverrideNoteSchema,
  visiblePublicationNote: M06VisiblePublicationNoteTextSchema,
  authorizedByPrincipalId: M06PrincipalIdSchema,
  delegationIdOrNull: M06DelegationIdSchema.nullable(),
  baseReviewVersion: M06PositiveIntSchema,
  baseBlockerSetVersion: M06PositiveIntSchema,
  createdAt: M06TimestampSchema,
  recordFingerprint: M06Sha256Schema,
}).superRefine((value, context) => {
  const expected = computeBlockerOverrideFingerprint(omitKeys(value, ["recordFingerprint"]));
  if (value.recordFingerprint !== expected) {
    context.addIssue({ code: "custom", message: "BlockerOverrideV1 recordFingerprint mismatch" });
  }
});
export type BlockerOverrideV1 = z.infer<typeof BlockerOverrideV1Schema>;
