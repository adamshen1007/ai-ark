import {
  computeEditProgramFingerprint,
  computeFieldReviewDecisionFingerprint,
  EditProgramV1Schema,
  FieldReviewDecisionV1Schema,
  M06_EDIT_JOIN_LITERALS,
  M06_LIMITS,
  M06DraftAtomIdSchema,
  M06InternalNoteSchema,
  type BlockerOverrideV1,
  type DraftFieldAtomV1,
  type DraftFieldV1,
  type EditProgramV1,
  type FieldReviewDecisionV1,
  type M06EditJoinLiteral,
  type M06FieldDecision,
  type M06MaterialFieldKey,
  type M06ReasonCode,
} from "@ai-ark/contracts";
import { generateOpaqueId } from "@ai-ark/security";

export const DEFAULT_ACCEPT_JOIN_LITERAL: M06EditJoinLiteral = "; ";

const FREE_TEXT_EDIT_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "text",
  "newtext",
  "replacementtext",
  "editedtext",
  "customtext",
  "wording",
  "newwording",
  "url",
  "urls",
  "newurl",
  "fact",
  "facts",
  "newfact",
  "value",
  "content",
  "prose",
  "rewrite",
  "grammar",
  "summary",
  "html",
  "markdown",
]);

const EDIT_PROGRAM_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "schemaVersion",
  "fieldKey",
  "selectedAtomIds",
  "joinLiteralOrNull",
  "programFingerprint",
]);

/**
 * Detects attempts to submit free-text wording, grammar changes, new URLs, or new facts
 * in an `EDIT` replacement payload instead of a closed `EditProgramV1` atom selection (§6.3).
 */
export function isFreeTextEditAttempt(rawReplacement: unknown): boolean {
  if (rawReplacement === null || rawReplacement === undefined) {
    return false;
  }
  if (typeof rawReplacement === "string") {
    return true;
  }
  if (typeof rawReplacement !== "object" || Array.isArray(rawReplacement)) {
    return true;
  }

  const record = rawReplacement as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const normalized = key.toLowerCase();
    if (FREE_TEXT_EDIT_FORBIDDEN_KEYS.has(normalized)) {
      return true;
    }
    if (!EDIT_PROGRAM_ALLOWED_KEYS.has(key)) {
      const value = record[key];
      if (typeof value === "string" || Array.isArray(value)) {
        return true;
      }
    }
  }

  if (Array.isArray(record.selectedAtomIds)) {
    for (const entry of record.selectedAtomIds) {
      if (typeof entry !== "string" || !M06DraftAtomIdSchema.safeParse(entry).success) {
        return true;
      }
    }
  }

  if (
    record.joinLiteralOrNull !== undefined &&
    record.joinLiteralOrNull !== null &&
    (typeof record.joinLiteralOrNull !== "string" ||
      !(M06_EDIT_JOIN_LITERALS as readonly string[]).includes(record.joinLiteralOrNull))
  ) {
    return true;
  }

  return false;
}

export function buildEditProgramV1(input: {
  readonly fieldKey: M06MaterialFieldKey;
  readonly selectedAtomIds: readonly string[];
  readonly joinLiteralOrNull: M06EditJoinLiteral | null;
}): EditProgramV1 {
  const base = {
    schemaVersion: "M06_EDIT_PROGRAM_V1" as const,
    fieldKey: input.fieldKey,
    selectedAtomIds: [...input.selectedAtomIds],
    joinLiteralOrNull: input.joinLiteralOrNull,
  };
  return EditProgramV1Schema.parse({
    ...base,
    programFingerprint: computeEditProgramFingerprint(base),
  });
}

export type ValidateEditProgramResultV1 =
  | {
      readonly ok: true;
      readonly program: EditProgramV1;
      readonly selectedAtoms: readonly DraftFieldAtomV1[];
    }
  | {
      readonly ok: false;
      readonly code: "DECISION_INVALID" | "EDIT_REQUIRES_NEW_CLAIM";
      readonly reason: string;
    };

/**
 * Validates an `EDIT` replacement against a `DraftFieldV1` per M06_SPEC §6.3:
 * - Rejects free-text/wording/URL/new-fact attempts with `EDIT_REQUIRES_NEW_CLAIM`;
 * - Requires valid `EditProgramV1` with matching `fieldKey` and fingerprint;
 * - Requires nonempty unique subset of atoms bound to this field (no foreign atoms);
 * - Requires every `REQUIRED_NO_HIDE` atom of this field to be retained;
 * - Requires `joinLiteralOrNull` null iff 1 atom, else one of the 5 closed literals.
 */
export function validateEditProgramForField(
  field: DraftFieldV1,
  rawReplacement: unknown,
): ValidateEditProgramResultV1 {
  if (rawReplacement === null || rawReplacement === undefined) {
    return {
      ok: false,
      code: "DECISION_INVALID",
      reason: "EDIT decision requires a non-null EditProgramV1 replacement",
    };
  }

  if (isFreeTextEditAttempt(rawReplacement)) {
    return {
      ok: false,
      code: "EDIT_REQUIRES_NEW_CLAIM",
      reason:
        "free-text wording, grammar edits, new URLs, or new facts require a new upstream Claim/draft",
    };
  }

  const parsed = EditProgramV1Schema.safeParse(rawReplacement);
  if (!parsed.success) {
    return {
      ok: false,
      code: "DECISION_INVALID",
      reason: parsed.error.issues.map((issue) => issue.message).join("; "),
    };
  }

  const program = parsed.data;
  if (program.fieldKey !== field.fieldKey) {
    return {
      ok: false,
      code: "DECISION_INVALID",
      reason: `EditProgramV1 fieldKey ${program.fieldKey} does not match target field ${field.fieldKey}`,
    };
  }

  const atomById = new Map<string, DraftFieldAtomV1>(
    field.atoms.map((atom) => [atom.atomId, atom]),
  );
  const selectedAtoms: DraftFieldAtomV1[] = [];
  const selectedSet = new Set<string>();

  for (const atomId of program.selectedAtomIds) {
    const atom = atomById.get(atomId);
    if (atom === undefined) {
      return {
        ok: false,
        code: "DECISION_INVALID",
        reason: `atom ${atomId} does not belong to field ${field.fieldKey}`,
      };
    }
    selectedAtoms.push(atom);
    selectedSet.add(atomId);
  }

  // Every REQUIRED_NO_HIDE atom must be retained.
  for (const atom of field.atoms) {
    if (atom.hidePolicy === "REQUIRED_NO_HIDE" && !selectedSet.has(atom.atomId)) {
      return {
        ok: false,
        code: "DECISION_INVALID",
        reason: `REQUIRED_NO_HIDE atom ${atom.atomId} cannot be omitted by EDIT`,
      };
    }
  }

  return { ok: true, program, selectedAtoms };
}

export interface ResolvedEffectiveDecisionsV1 {
  readonly effectiveByField: ReadonlyMap<M06MaterialFieldKey, FieldReviewDecisionV1>;
  readonly chainsByField: ReadonlyMap<M06MaterialFieldKey, readonly FieldReviewDecisionV1[]>;
  readonly fieldVersionByKey: ReadonlyMap<M06MaterialFieldKey, number>;
}

export type ResolveEffectiveDecisionsResultV1 =
  | { readonly ok: true; readonly resolved: ResolvedEffectiveDecisionsV1 }
  | {
      readonly ok: false;
      readonly code: "FIELD_CONFLICT" | "PERSISTENCE_INTEGRITY_FAILED";
      readonly reason: string;
    };

/**
 * Walks and validates the complete contiguous linear supersession chain per `(reviewId, fieldKey)`
 * from `ordinal = 1` through the tail. Rejects forks, gaps, broken `supersedesDecisionIdOrNull`
 * links, mismatched review IDs, or tampered record fingerprints.
 */
export function resolveEffectiveDecisionsByField(
  decisions: readonly FieldReviewDecisionV1[],
  expectedReviewId?: string,
): ResolveEffectiveDecisionsResultV1 {
  const byField = new Map<M06MaterialFieldKey, FieldReviewDecisionV1[]>();
  const seenDecisionIds = new Set<string>();

  for (const rawDecision of decisions) {
    const parsed = FieldReviewDecisionV1Schema.safeParse(rawDecision);
    if (!parsed.success) {
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        reason: parsed.error.issues.map((issue) => issue.message).join("; "),
      };
    }
    const decision = parsed.data;
    if (expectedReviewId !== undefined && decision.reviewId !== expectedReviewId) {
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        reason: `decision ${decision.decisionId} belongs to review ${decision.reviewId}, expected ${expectedReviewId}`,
      };
    }
    if (seenDecisionIds.has(decision.decisionId)) {
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        reason: `duplicate decisionId ${decision.decisionId}`,
      };
    }
    seenDecisionIds.add(decision.decisionId);

    const list = byField.get(decision.fieldKey);
    if (list === undefined) {
      byField.set(decision.fieldKey, [decision]);
    } else {
      list.push(decision);
    }
  }

  const effectiveByField = new Map<M06MaterialFieldKey, FieldReviewDecisionV1>();
  const chainsByField = new Map<M06MaterialFieldKey, readonly FieldReviewDecisionV1[]>();
  const fieldVersionByKey = new Map<M06MaterialFieldKey, number>();

  for (const [fieldKey, fieldDecisions] of byField.entries()) {
    const byOrdinal = new Map<number, FieldReviewDecisionV1>();
    const seenSupersedes = new Set<string>();

    for (const decision of fieldDecisions) {
      if (byOrdinal.has(decision.ordinal)) {
        return {
          ok: false,
          code: "FIELD_CONFLICT",
          reason: `fork detected at field ${fieldKey} ordinal ${String(decision.ordinal)}`,
        };
      }
      if (decision.supersedesDecisionIdOrNull !== null) {
        if (seenSupersedes.has(decision.supersedesDecisionIdOrNull)) {
          return {
            ok: false,
            code: "FIELD_CONFLICT",
            reason: `fork detected superseding decision ${decision.supersedesDecisionIdOrNull} at field ${fieldKey}`,
          };
        }
        seenSupersedes.add(decision.supersedesDecisionIdOrNull);
      }
      byOrdinal.set(decision.ordinal, decision);
    }

    const chain: FieldReviewDecisionV1[] = [];
    for (let ordinal = 1; ordinal <= fieldDecisions.length; ordinal += 1) {
      const current = byOrdinal.get(ordinal);
      if (current === undefined) {
        return {
          ok: false,
          code: "PERSISTENCE_INTEGRITY_FAILED",
          reason: `non-contiguous decision chain for field ${fieldKey}: missing ordinal ${String(ordinal)}`,
        };
      }
      if (ordinal === 1) {
        if (current.supersedesDecisionIdOrNull !== null || current.baseFieldVersion !== 0) {
          return {
            ok: false,
            code: "PERSISTENCE_INTEGRITY_FAILED",
            reason: `first decision for field ${fieldKey} must have null supersedes and baseFieldVersion 0`,
          };
        }
      } else {
        const previous = chain[ordinal - 2];
        if (
          previous?.decisionId !== current.supersedesDecisionIdOrNull ||
          current.baseFieldVersion !== previous.ordinal
        ) {
          return {
            ok: false,
            code: "PERSISTENCE_INTEGRITY_FAILED",
            reason: `broken supersession chain at field ${fieldKey} ordinal ${String(ordinal)}`,
          };
        }
      }
      chain.push(current);
    }

    const tail = chain[chain.length - 1];
    if (tail === undefined) {
      return {
        ok: false,
        code: "PERSISTENCE_INTEGRITY_FAILED",
        reason: `empty decision chain for field ${fieldKey}`,
      };
    }

    effectiveByField.set(fieldKey, tail);
    chainsByField.set(fieldKey, chain);
    fieldVersionByKey.set(fieldKey, tail.ordinal);
  }

  return {
    ok: true,
    resolved: {
      effectiveByField,
      chainsByField,
      fieldVersionByKey,
    },
  };
}

export interface RenderedFieldAtomV1 {
  readonly fieldKey: M06MaterialFieldKey;
  readonly atom: DraftFieldAtomV1;
  readonly decisionId: string;
  readonly decisionRecordFingerprint: string;
  readonly separatorAfterOrNull: M06EditJoinLiteral | null;
}

export type ComputedFieldRenderingV1 =
  | { readonly status: "UNDECIDED"; readonly renderedAtoms: readonly [] }
  | {
      readonly status: "PUBLISHABLE";
      readonly decision: "ACCEPT" | "EDIT";
      readonly renderedAtoms: readonly RenderedFieldAtomV1[];
    }
  | { readonly status: "HIDDEN"; readonly decision: "HIDE"; readonly renderedAtoms: readonly [] }
  | {
      readonly status: "EXCLUDED_NONPUBLISHABLE";
      readonly decision:
        "REJECT" | "MARK_UNSUPPORTED" | "REQUEST_EVIDENCE" | "REQUEST_CREATOR_CLARIFICATION";
      readonly renderedAtoms: readonly [];
    }
  | {
      readonly status: "INVALID";
      readonly reason: string;
      readonly renderedAtoms: readonly [];
    };

/**
 * Computes the exact per-atom output for a `DraftFieldV1` given its effective `FieldReviewDecisionV1`.
 * Directly reusable by `@ai-ark/publication` during `ApprovedContentV1` assembly (§9.2).
 */
export function computeRenderedFieldAtoms(
  field: DraftFieldV1,
  effectiveDecision: FieldReviewDecisionV1 | undefined,
): ComputedFieldRenderingV1 {
  if (effectiveDecision === undefined) {
    return { status: "UNDECIDED", renderedAtoms: [] };
  }
  if (effectiveDecision.fieldKey !== field.fieldKey) {
    return {
      status: "INVALID",
      reason: `decision fieldKey ${effectiveDecision.fieldKey} does not match field ${field.fieldKey}`,
      renderedAtoms: [],
    };
  }

  switch (effectiveDecision.decision) {
    case "ACCEPT": {
      const renderedAtoms: RenderedFieldAtomV1[] = field.atoms.map((atom, index) => ({
        fieldKey: field.fieldKey,
        atom,
        decisionId: effectiveDecision.decisionId,
        decisionRecordFingerprint: effectiveDecision.recordFingerprint,
        separatorAfterOrNull: index < field.atoms.length - 1 ? DEFAULT_ACCEPT_JOIN_LITERAL : null,
      }));
      return { status: "PUBLISHABLE", decision: "ACCEPT", renderedAtoms };
    }
    case "EDIT": {
      const validation = validateEditProgramForField(field, effectiveDecision.replacementOrNull);
      if (!validation.ok) {
        return { status: "INVALID", reason: validation.reason, renderedAtoms: [] };
      }
      const { program, selectedAtoms } = validation;
      const renderedAtoms: RenderedFieldAtomV1[] = selectedAtoms.map((atom, index) => ({
        fieldKey: field.fieldKey,
        atom,
        decisionId: effectiveDecision.decisionId,
        decisionRecordFingerprint: effectiveDecision.recordFingerprint,
        separatorAfterOrNull: index < selectedAtoms.length - 1 ? program.joinLiteralOrNull : null,
      }));
      return { status: "PUBLISHABLE", decision: "EDIT", renderedAtoms };
    }
    case "HIDE":
      return { status: "HIDDEN", decision: "HIDE", renderedAtoms: [] };
    case "REJECT":
    case "MARK_UNSUPPORTED":
    case "REQUEST_EVIDENCE":
    case "REQUEST_CREATOR_CLARIFICATION":
      return {
        status: "EXCLUDED_NONPUBLISHABLE",
        decision: effectiveDecision.decision,
        renderedAtoms: [],
      };
  }
}

export interface BuildNextFieldDecisionInputV1 {
  readonly reviewId: string;
  readonly field: DraftFieldV1;
  readonly priorDecisionOrNull: FieldReviewDecisionV1 | null;
  readonly expectedFieldVersion: number;
  readonly decision: M06FieldDecision;
  readonly replacementOrNull: unknown;
  readonly reasonCode: M06ReasonCode;
  readonly noteOrNull: string | null;
  readonly reviewerId: string;
  readonly baseReviewVersion: number;
  readonly decidedAt: string;
  readonly decisionId?: string;
}

export type BuildNextFieldDecisionResultV1 =
  | { readonly ok: true; readonly record: FieldReviewDecisionV1 }
  | {
      readonly ok: false;
      readonly code:
        "FIELD_CONFLICT" | "DECISION_INVALID" | "EDIT_REQUIRES_NEW_CLAIM" | "SCHEMA_INVALID";
      readonly reason: string;
      readonly currentFieldVersion?: number;
    };

/**
 * Validates and constructs the next immutable `FieldReviewDecisionV1` in a field's linear
 * supersession chain.
 */
export function buildNextFieldDecision(
  input: BuildNextFieldDecisionInputV1,
): BuildNextFieldDecisionResultV1 {
  const currentFieldVersion = input.priorDecisionOrNull?.ordinal ?? 0;
  if (input.expectedFieldVersion !== currentFieldVersion) {
    return {
      ok: false,
      code: "FIELD_CONFLICT",
      reason: `expected field version ${String(input.expectedFieldVersion)}, actual ${String(currentFieldVersion)}`,
      currentFieldVersion,
    };
  }

  if (input.noteOrNull !== null) {
    const parsedNote = M06InternalNoteSchema.safeParse(input.noteOrNull);
    if (!parsedNote.success) {
      return {
        ok: false,
        code: "SCHEMA_INVALID",
        reason: parsedNote.error.issues.map((issue) => issue.message).join("; "),
      };
    }
  }

  let validatedProgram: EditProgramV1 | null = null;
  let contributingAtoms: readonly DraftFieldAtomV1[] = input.field.atoms;

  if (input.decision === "EDIT") {
    const editResult = validateEditProgramForField(input.field, input.replacementOrNull);
    if (!editResult.ok) {
      return {
        ok: false,
        code: editResult.code,
        reason: editResult.reason,
      };
    }
    validatedProgram = editResult.program;
    contributingAtoms = editResult.selectedAtoms;
  } else if (input.replacementOrNull !== null && input.replacementOrNull !== undefined) {
    return {
      ok: false,
      code: "DECISION_INVALID",
      reason: `replacementOrNull must be null for ${input.decision} decision`,
    };
  }

  const claimIdSet = new Set<string>();
  const evidenceItemIdSet = new Set<string>();
  for (const atom of contributingAtoms) {
    for (const claimId of atom.claimIds) {
      claimIdSet.add(claimId);
    }
    for (const evidenceId of atom.evidenceItemIds) {
      evidenceItemIdSet.add(evidenceId);
    }
  }

  const claimIds = [...claimIdSet];
  const evidenceItemIds = [...evidenceItemIdSet];
  if (evidenceItemIds.length > M06_LIMITS.maxEvidenceItems) {
    return {
      ok: false,
      code: "DECISION_INVALID",
      reason: `evidenceItemIds count ${String(evidenceItemIds.length)} exceeds limit ${String(M06_LIMITS.maxEvidenceItems)}`,
    };
  }

  const ordinal = currentFieldVersion + 1;
  const base = {
    decisionId: input.decisionId ?? generateOpaqueId("dec_"),
    reviewId: input.reviewId,
    fieldKey: input.field.fieldKey,
    ordinal,
    supersedesDecisionIdOrNull: input.priorDecisionOrNull?.decisionId ?? null,
    decision: input.decision,
    replacementOrNull: validatedProgram,
    reasonCode: input.reasonCode,
    noteOrNull: input.noteOrNull,
    evidenceItemIds,
    claimIds,
    reviewerId: input.reviewerId,
    baseReviewVersion: input.baseReviewVersion,
    baseFieldVersion: currentFieldVersion,
    decidedAt: input.decidedAt,
  };

  const parsedRecord = FieldReviewDecisionV1Schema.safeParse({
    ...base,
    recordFingerprint: computeFieldReviewDecisionFingerprint(base),
  });
  if (!parsedRecord.success) {
    return {
      ok: false,
      code: "DECISION_INVALID",
      reason: parsedRecord.error.issues.map((issue) => issue.message).join("; "),
    };
  }

  return { ok: true, record: parsedRecord.data };
}

/**
 * Checks whether a principal has made ANY material field decision (including `ACCEPT` or
 * historical superseded decisions) or blocker override on this review (§4.2 Separation of Duties).
 */
export function hasPriorMaterialDecisionOrOverride(
  principalId: string,
  decisions: readonly FieldReviewDecisionV1[],
  overrides: readonly BlockerOverrideV1[],
): boolean {
  if (decisions.some((decision) => decision.reviewerId === principalId)) {
    return true;
  }
  if (overrides.some((override) => override.authorizedByPrincipalId === principalId)) {
    return true;
  }
  return false;
}

/**
 * Checks whether every nontechnical material field has an effective publishable or permitted-hide
 * decision recorded by a principal holding an Editor role (or optional predicate).
 */
export function areNontechnicalFieldsComplete(
  fields: readonly DraftFieldV1[],
  effectiveByField: ReadonlyMap<M06MaterialFieldKey, FieldReviewDecisionV1>,
  isEditorPrincipal?: (principalId: string) => boolean,
): boolean {
  for (const field of fields) {
    if (field.fieldClass !== "NONTECHNICAL") continue;
    const effective = effectiveByField.get(field.fieldKey);
    if (effective === undefined) return false;
    const isPermittedTerminal =
      effective.decision === "ACCEPT" ||
      effective.decision === "EDIT" ||
      (effective.decision === "HIDE" && field.hidePolicy === "OPTIONAL_HIDE");
    if (!isPermittedTerminal) return false;
    if (isEditorPrincipal !== undefined && !isEditorPrincipal(effective.reviewerId)) {
      return false;
    }
  }
  return true;
}
