export const EDITORIAL_PACKAGE_NAME = "@ai-ark/editorial" as const;

// Re-export inward editorial ports from @ai-ark/contracts.
export type {
  HistoricalDraftClosureReadPortV1,
  HistoricalDraftClosureReadResultV1,
  IdentityApprovalClosurePortV1,
  IdentityReconciliationResultV1,
  M06EditorialStorePortV1,
  M06EvidenceAvailabilityResultV1,
  M06ExpectedIdentityLineageV1,
  M06SerializableTxContextV1,
  M06TransactionPortV1,
  SourceEvidenceReadPortV1,
} from "@ai-ark/contracts";

export {
  classifyAtomHidePolicy,
  deriveDraftFieldsFromClosure,
  M05_FIXED_PLACEHOLDER_LITERALS,
  M06_MATERIAL_REQUIREMENT_BY_FIELD,
  type DerivedSyntheticProvenanceV1,
  type DeriveDraftFieldsResultV1,
} from "./fields.js";

export {
  areNontechnicalFieldsComplete,
  buildEditProgramV1,
  buildNextFieldDecision,
  computeRenderedFieldAtoms,
  DEFAULT_ACCEPT_JOIN_LITERAL,
  hasPriorMaterialDecisionOrOverride,
  isFreeTextEditAttempt,
  resolveEffectiveDecisionsByField,
  validateEditProgramForField,
  type BuildNextFieldDecisionInputV1,
  type BuildNextFieldDecisionResultV1,
  type ComputedFieldRenderingV1,
  type RenderedFieldAtomV1,
  type ResolvedEffectiveDecisionsV1,
  type ResolveEffectiveDecisionsResultV1,
  type ValidateEditProgramResultV1,
} from "./decisions.js";

export {
  blockerSemanticKey,
  evaluateEditorialBlockers,
  reconcileBlockerTransitions,
  resolveActiveBlockerState,
  validateAndBuildBlockerOverride,
  type EvaluatedBlockerConditionV1,
  type EvaluateEditorialBlockersInputV1,
  type EvaluateEditorialBlockersResultV1,
  type M06AdvisoryAcquisitionWarningInputV1,
  type M06SevereSafetyFindingInputV1,
  type ReconcileBlockerTransitionsInputV1,
  type ReconcileBlockerTransitionsResultV1,
  type ResolvedActiveBlockerStateV1,
  type ResolveActiveBlockerStateResultV1,
  type ValidateAndBuildBlockerOverrideInputV1,
  type ValidateAndBuildBlockerOverrideResultV1,
} from "./blockers.js";

export {
  M06EditorialServiceV1,
  type M06EditorialCommandV1,
  type M06EditorialServiceDependenciesV1,
} from "./service.js";
