import {
  canonicalJsonM03,
  DraftFieldV1Schema,
  fingerprintM05,
  getM06FieldOrderIndex,
  lookupM06MaterialFieldBySectionAndSource,
  M03_FIELD_KEYS,
  M05_SECTION_KEYS,
  M05HistoricalDraftClosureV1Schema,
  M06_FIELD_PATH_ITEMS_TEXT,
  M06_LIMITS,
  M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
  type AcceptedBindingSnapshotV1,
  type ClaimV1,
  type DraftFieldAtomV1,
  type DraftFieldV1,
  type DraftSectionV1,
  type M03FieldKey,
  type M05HistoricalDraftClosureV1,
  type M06HidePolicy,
  type M06MaterialFieldKey,
  type M06SectionKey,
} from "@ai-ark/contracts";

type DraftItemV1 = DraftSectionV1["items"][number];

const M05_SECTION_BY_FIELD: Readonly<Record<M03FieldKey, readonly M06SectionKey[]>> = {
  canonical_skill_name: ["IDENTITY"],
  creator_candidates: ["IDENTITY"],
  organization_candidates: ["IDENTITY"],
  version: ["IDENTITY"],
  source_revision: ["IDENTITY"],
  license: ["IDENTITY"],
  categories: ["IDENTITY"],
  outcome_candidate: ["OUTCOME_STATEMENT"],
  target_user_candidates: ["BEST_FOR"],
  capabilities: ["CAPABILITIES"],
  tasks: ["BEST_FOR", "SUGGESTED_TASKS"],
  use_cases: ["BEST_FOR", "USE_CASES"],
  installation: ["INSTALLATION"],
  configuration: ["INSTALLATION"],
  compatibility: ["COMPATIBILITY"],
  dependencies: ["DEPENDENCIES"],
  external_services: ["DEPENDENCIES"],
  permissions: ["PERMISSIONS"],
  limitations: ["NOT_IDEAL_FOR", "LIMITATIONS"],
  maintenance_signals: ["MAINTENANCE"],
};

export const M06_MATERIAL_REQUIREMENT_BY_FIELD: Readonly<Partial<Record<M03FieldKey, string>>> =
  Object.freeze({
    canonical_skill_name: "identity",
    creator_candidates: "attribution",
    organization_candidates: "attribution",
    version: "version",
    license: "license",
    outcome_candidate: "purpose",
    capabilities: "capabilities",
    installation: "installation",
    dependencies: "dependencies",
    permissions: "permissions",
    compatibility: "compatibility",
    limitations: "limitations",
  });

export const M05_FIXED_PLACEHOLDER_LITERALS: ReadonlySet<string> = new Set([
  "not provided",
  "unknown",
  "withheld",
]);

const M05_RENDER_LITERALS = {
  inferredSuitabilityPrefix: "Suggested fit — inference; human review required: ",
  fitCaveatPrefix: "Fit caveat — not ideal for ",
  fitCaveatSuffix: "; inference; human review required",
  staticIndicationSuffix: " — static indication; not runtime verified",
  ruleInferenceSuffix: " — rule-inferred",
  aiInferenceSuffix: " — AI-inferred",
  attribution: "{displayName} ({basis}; {verificationState})",
  version: "{versionLabel} ({resolutionState}; {versionSource}; {releaseChannel})",
  category: "{label} ({mappingState}; taxonomy {taxonomyId})",
  semanticProposal: "{text} ({proposalKind}; {mappingState}; taxonomy {taxonomyId})",
  limitation: "{text} ({kind})",
  installationPathPrefix: "Path {ordinal+1}",
  installationPrerequisitesPrefix: "Prerequisites: ",
  installationCommandPrefix: "Command: ",
  installationCommandWithheld: "Command withheld ({commandTextState})",
  commandLanguagePrefix: "Language: ",
  commandSafetyPrefix: "Safety indicators: ",
  installationCompletionPrefix: "Completion: ",
  groupedValueSeparator: "; ",
  listValueSeparator: ", ",
  customLicense: "Custom license {customTextHash}",
  configuration:
    "{name} ({requiredness}, {valueKind}, {secretSensitivity}; default {defaultValue})",
  dependency: "{kind}/{ecosystem}: {name}{declaredConstraint} ({scope}, {directness})",
  dependencyConstraintPrefix: " ",
  externalService: "{serviceName} ({requiredness}, {basis})",
  permission: "{kind} ({evidenceLevel}{scope})",
  permissionScopePrefix: "; ",
  compatibility: "{subjectKind}: {subject} ({support}{constraint}; {evidenceClass})",
  compatibilityConstraintPrefix: "; ",
  maintenance:
    "Archived: {archived}; provider updated: {providerUpdated}; matching release or tag: {matchingReleaseOrTag}; changelog present: {changelogPresent}; current changelog entry: {currentChangelogEntry}; explicitly deprecated: {explicitDeprecation}; predecessor metadata complete: {predecessorMetadataComplete}",
  nullValue: "not provided",
  unknownValue: "unknown",
  defaultWithheld: "withheld",
  sourceAndEvidence:
    "Source revision {sourceRevision}; binding {bindingId}; evidence index contains {evidenceItemCount} items and {evidenceLinkCount} links.",
} as const;

interface RecomputedM05Atom {
  readonly atomId: string;
  readonly sectionKey: M06SectionKey;
  readonly sourceFieldKey: M03FieldKey;
  readonly text: string;
  readonly claim: ClaimV1;
  readonly pointer: string;
  readonly templateId: DraftItemV1["templateId"];
  readonly displayClass: Exclude<DraftItemV1["displayClass"], "PROVENANCE_METADATA">;
  readonly qualifierCodes: DraftItemV1["qualifierCodes"];
  readonly m05Mandatory: boolean;
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("M05_ATOM_SHAPE_INVALID");
  }
  return value as Record<string, unknown>;
}

function requireString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string") {
    throw new Error("M05_ATOM_SHAPE_INVALID");
  }
  return value;
}

function requireNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error("M05_ATOM_SHAPE_INVALID");
  }
  return value;
}

function requireBoolean(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") {
    throw new Error("M05_ATOM_SHAPE_INVALID");
  }
  return value;
}

function nullableString(record: Record<string, unknown>, key: string): string {
  return record[key] === null ? M05_RENDER_LITERALS.nullValue : requireString(record, key);
}

function requireScalar(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("M05_ATOM_SHAPE_INVALID");
  }
  return value;
}

function applyTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([A-Za-z][A-Za-z0-9+]*)\}/gu, (_placeholder, key: string) => {
    const replacement = values[key];
    if (replacement === undefined || !Object.hasOwn(values, key)) {
      throw new Error("M05_ATOM_TEMPLATE_PLACEHOLDER_INVALID");
    }
    return replacement;
  });
}

function* walkStrings(value: unknown): Generator<string> {
  if (typeof value === "string") {
    yield value;
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      yield* walkStrings(entry);
    }
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) {
      yield* walkStrings(entry);
    }
  }
}

function isUnsafeM05AtomValue(value: unknown): boolean {
  for (const text of walkStrings(value)) {
    if (
      /\p{Cc}/u.test(text) ||
      /<\/?[a-z][^>]*>/iu.test(text) ||
      /(?:ignore|override).{0,20}(?:instruction|system|prompt)/iu.test(text) ||
      /(?:api[_-]?key|password|secret|token)\s*[:=]/iu.test(text) ||
      /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/u.test(text)
    ) {
      return true;
    }
  }
  return false;
}

function classProjection(claim: ClaimV1): RecomputedM05Atom["displayClass"] {
  if (claim.claimClass === "STATIC_CODE_INDICATOR") return "STATIC_INDICATION";
  if (claim.claimClass === "FORMAT_INFERENCE" || claim.claimClass === "AI_INFERENCE") {
    return "AI_OR_RULE_INFERENCE";
  }
  if (claim.claimClass === "MIXED_DETERMINISTIC_SUPPORT" || claim.claimClass === "MIXED_SUPPORT") {
    return "MIXED_SUPPORT";
  }
  return claim.claimClass;
}

function templateFor(
  fieldKey: M03FieldKey,
  claim: ClaimV1,
  pointer: string,
  sectionKey: M06SectionKey,
): DraftItemV1["templateId"] {
  if (fieldKey === "target_user_candidates" && pointer.startsWith("/notIdealFor/")) {
    return "LIMITATION";
  }
  if (fieldKey === "installation") return "INSTALLATION_PATH";
  if (fieldKey === "limitations") return "LIMITATION";
  if (
    sectionKey === "BEST_FOR" &&
    (fieldKey === "target_user_candidates" || fieldKey === "tasks" || fieldKey === "use_cases") &&
    claim.claimClass.endsWith("INFERENCE")
  ) {
    return "INFERRED_SUITABILITY";
  }
  if (claim.status === "SUPPORTED_WITH_QUALIFIER") return "QUALIFIED_INDICATION";
  return claim.claimClass === "REPOSITORY_METADATA" ? "METADATA_VALUE" : "SOURCE_DECLARATION";
}

function textOf(fieldKey: M03FieldKey, value: unknown): string {
  const record = requireRecord(value);
  switch (fieldKey) {
    case "canonical_skill_name":
      return requireString(record, "displayName");
    case "creator_candidates":
    case "organization_candidates":
      return applyTemplate(M05_RENDER_LITERALS.attribution, {
        displayName: requireString(record, "displayName"),
        basis: requireString(record, "basis"),
        verificationState: requireString(record, "verificationState"),
      });
    case "version": {
      const selected = record.selectedOrNull;
      return selected === null
        ? requireString(record, "state")
        : applyTemplate(M05_RENDER_LITERALS.version, {
            versionLabel: requireString(requireRecord(selected), "versionLabel"),
            resolutionState: requireString(record, "state"),
            versionSource: requireString(requireRecord(selected), "versionSource"),
            releaseChannel: requireString(requireRecord(selected), "releaseChannel"),
          });
    }
    case "source_revision":
      return requireString(record, "immutableRevision");
    case "license": {
      const selected = record.selectedOrNull;
      return selected === null
        ? requireString(record, "state")
        : requireRecord(selected).spdxExpressionOrNull === null
          ? applyTemplate(M05_RENDER_LITERALS.customLicense, {
              customTextHash: requireString(requireRecord(selected), "customTextHashOrNull"),
            })
          : requireString(requireRecord(selected), "spdxExpressionOrNull");
    }
    case "categories":
      return applyTemplate(M05_RENDER_LITERALS.category, {
        label: requireString(record, "label"),
        mappingState: requireString(record, "mappingState"),
        taxonomyId: nullableString(record, "taxonomyIdOrNull"),
      });
    case "outcome_candidate":
    case "capabilities":
    case "tasks":
    case "use_cases":
    case "target_user_candidates":
      return applyTemplate(M05_RENDER_LITERALS.semanticProposal, {
        text: requireString(record, "text"),
        proposalKind: requireString(record, "proposalKind"),
        mappingState: requireString(requireRecord(record.taxonomyBinding), "mappingState"),
        taxonomyId: nullableString(requireRecord(record.taxonomyBinding), "taxonomyIdOrNull"),
      });
    case "limitations":
      return applyTemplate(M05_RENDER_LITERALS.limitation, {
        text: requireString(record, "text"),
        kind: requireString(record, "kind"),
      });
    case "installation": {
      const parts = [
        M05_RENDER_LITERALS.installationPathPrefix.replace(
          "{ordinal+1}",
          String(requireNumber(record, "ordinal") + 1),
        ),
        requireString(record, "pathKind"),
      ];
      for (const key of [
        "labelOrNull",
        "startConditionOrNull",
        "inferredMechanismOrNull",
      ] as const) {
        if (record[key] !== null) {
          parts.push(requireString(record, key));
        }
      }
      if (!Array.isArray(record.prerequisites) || !Array.isArray(record.commands)) {
        throw new Error("M05_ATOM_SHAPE_INVALID");
      }
      if (record.prerequisites.length > 0) {
        parts.push(
          `${M05_RENDER_LITERALS.installationPrerequisitesPrefix}${record.prerequisites.map(requireScalar).join(M05_RENDER_LITERALS.listValueSeparator)}`,
        );
      }
      for (const command of record.commands) {
        const commandRecord = requireRecord(command);
        parts.push(
          commandRecord.commandTextOrNull === null
            ? M05_RENDER_LITERALS.installationCommandWithheld.replace(
                "{commandTextState}",
                requireString(commandRecord, "commandTextState"),
              )
            : `${M05_RENDER_LITERALS.installationCommandPrefix}${requireString(commandRecord, "commandTextOrNull")}`,
        );
        if (commandRecord.languageTagOrNull !== null) {
          parts.push(
            `${M05_RENDER_LITERALS.commandLanguagePrefix}${requireString(commandRecord, "languageTagOrNull")}`,
          );
        }
        if (!Array.isArray(commandRecord.safetyIndicators)) {
          throw new Error("M05_ATOM_SHAPE_INVALID");
        }
        if (commandRecord.safetyIndicators.length > 0) {
          parts.push(
            `${M05_RENDER_LITERALS.commandSafetyPrefix}${(commandRecord.safetyIndicators as readonly unknown[]).map(requireScalar).join(M05_RENDER_LITERALS.listValueSeparator)}`,
          );
        }
      }
      if (record.completionCueOrNull !== null) {
        parts.push(
          `${M05_RENDER_LITERALS.installationCompletionPrefix}${requireString(record, "completionCueOrNull")}`,
        );
      }
      return parts.join(M05_RENDER_LITERALS.groupedValueSeparator);
    }
    case "configuration":
      return applyTemplate(M05_RENDER_LITERALS.configuration, {
        name: requireString(record, "name"),
        requiredness: requireString(record, "requiredness"),
        valueKind: requireString(record, "valueKind"),
        secretSensitivity: requireString(record, "secretSensitivity"),
        defaultValue:
          requireBoolean(record, "defaultPresent") &&
          requireString(record, "secretSensitivity") === "NON_SECRET" &&
          record.defaultValueOrNull !== null &&
          !isUnsafeM05AtomValue(record.defaultValueOrNull)
            ? requireString(record, "defaultValueOrNull")
            : requireBoolean(record, "defaultPresent")
              ? M05_RENDER_LITERALS.defaultWithheld
              : M05_RENDER_LITERALS.nullValue,
      });
    case "dependencies":
      return applyTemplate(M05_RENDER_LITERALS.dependency, {
        kind: requireString(record, "kind"),
        ecosystem: nullableString(record, "ecosystemOrNull"),
        name: requireString(record, "name"),
        declaredConstraint:
          record.declaredConstraintOrNull == null
            ? ""
            : `${M05_RENDER_LITERALS.dependencyConstraintPrefix}${requireString(record, "declaredConstraintOrNull")}`,
        scope: requireString(record, "scope"),
        directness: requireString(record, "directness"),
      });
    case "external_services":
      return applyTemplate(M05_RENDER_LITERALS.externalService, {
        serviceName: requireString(record, "serviceName"),
        requiredness: requireString(record, "requiredness"),
        basis: requireString(record, "basis"),
      });
    case "permissions":
      return applyTemplate(M05_RENDER_LITERALS.permission, {
        kind: requireString(record, "kind"),
        evidenceLevel: requireString(record, "evidenceLevel"),
        scope:
          record.scopeOrNull == null
            ? ""
            : `${M05_RENDER_LITERALS.permissionScopePrefix}${requireString(record, "scopeOrNull")}`,
      });
    case "compatibility":
      return applyTemplate(M05_RENDER_LITERALS.compatibility, {
        subjectKind: requireString(record, "subjectKind"),
        subject: requireString(record, "subject"),
        support: requireString(record, "support"),
        constraint:
          record.constraintOrNull == null
            ? ""
            : `${M05_RENDER_LITERALS.compatibilityConstraintPrefix}${requireString(record, "constraintOrNull")}`,
        evidenceClass: requireString(record, "evidenceClass"),
      });
    case "maintenance_signals":
      return applyTemplate(M05_RENDER_LITERALS.maintenance, {
        archived: String(requireBoolean(record, "archived")),
        providerUpdated: nullableString(record, "providerUpdatedAtOrNull"),
        matchingReleaseOrTag: nullableString(record, "matchingReleaseOrTagDateOrNull"),
        changelogPresent: String(requireBoolean(record, "changelogPresent")),
        currentChangelogEntry: nullableString(record, "currentChangelogEntryOrNull"),
        explicitDeprecation:
          record.explicitDeprecation === null
            ? M05_RENDER_LITERALS.unknownValue
            : String(requireBoolean(record, "explicitDeprecation")),
        predecessorMetadataComplete: String(requireBoolean(record, "predecessorMetadataComplete")),
      });
  }
}

function candidatesOf(
  claim: ClaimV1,
): readonly { value: unknown; pointer: string; arrayIndex: number; fitCaveat: boolean }[] {
  const value = claim.value;
  if (Array.isArray(value)) {
    return (value as readonly unknown[]).map((entry, index) => ({
      value: entry,
      pointer: `/${String(index)}`,
      arrayIndex: index,
      fitCaveat: false,
    }));
  }
  if (claim.fieldKey === "target_user_candidates" && value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return ["targetUsers", "bestFor", "notIdealFor"]
      .flatMap((key) =>
        Array.isArray(record[key])
          ? (record[key] as unknown[]).map((entry, index) => ({
              value: entry,
              pointer: `/${key}/${String(index)}`,
              arrayIndex: index,
              fitCaveat: key === "notIdealFor",
            }))
          : [],
      )
      .sort(
        (left, right) =>
          left.arrayIndex - right.arrayIndex ||
          Buffer.compare(Buffer.from(left.pointer), Buffer.from(right.pointer)),
      );
  }
  if (claim.fieldKey === "installation" && value !== null && typeof value === "object") {
    const paths = (value as Record<string, unknown>).paths;
    return Array.isArray(paths)
      ? (paths as readonly unknown[]).map((entry, index) => ({
          value: entry,
          pointer: `/paths/${String(index)}`,
          arrayIndex: index,
          fitCaveat: false,
        }))
      : [];
  }
  return value === null ? [] : [{ value, pointer: "", arrayIndex: 0, fitCaveat: false }];
}

function qualifierCodesFor(claim: ClaimV1, section: string): DraftItemV1["qualifierCodes"] {
  const fixed: DraftItemV1["qualifierCodes"] = [];
  if (claim.claimClass === "STATIC_CODE_INDICATOR") fixed.push("NOT_RUNTIME_VERIFIED");
  if (claim.claimClass === "FORMAT_INFERENCE") fixed.push("RULE_INFERENCE");
  if (claim.claimClass === "AI_INFERENCE") fixed.push("AI_INFERENCE");
  if (claim.claimClass.startsWith("MIXED")) fixed.push("MIXED_PROVENANCE");
  if (section === "BEST_FOR" && claim.claimClass.endsWith("INFERENCE")) {
    fixed.push("INFERRED_SUITABILITY");
  }
  return [
    ...claim.warningCodes,
    ...fixed.filter((code) => !claim.warningCodes.includes(code as never)),
  ];
}

function originalClaimClassesFor(
  claim: ClaimV1,
  deterministicCandidateById: ReadonlyMap<
    string,
    AcceptedBindingSnapshotV1["bundle"]["deterministicCandidates"][number]
  >,
  aiProposalById: ReadonlyMap<string, AcceptedBindingSnapshotV1["bundle"]["aiProposals"][number]>,
): DraftItemV1["originalClaimClasses"] {
  if (!claim.claimClass.startsWith("MIXED")) return [claim.claimClass];
  const classes: DraftItemV1["originalClaimClasses"] = [];
  for (const candidateId of claim.deterministicCandidateIds) {
    const candidate = deterministicCandidateById.get(candidateId);
    if (candidate?.fieldKey !== claim.fieldKey) {
      throw new Error("M05_SOURCE_INTEGRITY_FAILED");
    }
    if (!classes.includes(candidate.claimClass)) classes.push(candidate.claimClass);
  }
  for (const proposalId of claim.aiProposalIds) {
    const proposal = aiProposalById.get(proposalId);
    if (proposal?.targetFieldKey !== claim.fieldKey) {
      throw new Error("M05_SOURCE_INTEGRITY_FAILED");
    }
    if (!classes.includes("AI_INFERENCE")) classes.push("AI_INFERENCE");
  }
  if (
    classes.length === 0 ||
    (claim.claimClass === "MIXED_DETERMINISTIC_SUPPORT" && claim.aiProposalIds.length > 0) ||
    (claim.claimClass === "MIXED_SUPPORT" &&
      (claim.deterministicCandidateIds.length === 0 || claim.aiProposalIds.length === 0))
  ) {
    throw new Error("M05_SOURCE_INTEGRITY_FAILED");
  }
  return classes;
}

function recomputeM05Catalog(
  snapshot: AcceptedBindingSnapshotV1,
  policyVersion: string,
): {
  readonly atoms: readonly RecomputedM05Atom[];
  readonly unsafeBySection: ReadonlyMap<M06SectionKey, readonly string[]>;
  readonly unresolvedBySection: ReadonlyMap<M06SectionKey, readonly string[]>;
  readonly unsafeMandatoryRequirementKeys: ReadonlySet<string>;
  readonly coveredMaterialRequirements: ReadonlySet<string>;
} {
  const atoms: RecomputedM05Atom[] = [];
  const unsafeBySection = new Map<M06SectionKey, string[]>();
  const unresolvedBySection = new Map<M06SectionKey, string[]>();
  const unsafeMandatoryRequirementKeys = new Set<string>();
  const coveredMaterialRequirements = new Set<string>();
  const claimByField = new Map<M03FieldKey, ClaimV1>(
    snapshot.claims.map((claim) => [claim.fieldKey, claim]),
  );

  const appendUnique = (map: Map<M06SectionKey, string[]>, key: M06SectionKey, atomId: string) => {
    const list = map.get(key);
    if (list === undefined) {
      map.set(key, [atomId]);
    } else if (!list.includes(atomId)) {
      list.push(atomId);
    }
  };

  for (const sectionKey of M05_SECTION_KEYS) {
    for (const sourceFieldKey of M03_FIELD_KEYS) {
      if (!M05_SECTION_BY_FIELD[sourceFieldKey].includes(sectionKey)) continue;
      const claim = claimByField.get(sourceFieldKey);
      if (claim === undefined) continue;
      for (const candidate of candidatesOf(claim)) {
        const templateId = templateFor(sourceFieldKey, claim, candidate.pointer, sectionKey);
        const atomId = `dat_${fingerprintM05({
          claimId: claim.id,
          pointer: candidate.pointer,
          templateId,
          policyVersion,
        })}`;
        if (claim.status === "AMBIGUOUS" || claim.status === "REVIEW_REQUIRED") {
          appendUnique(unresolvedBySection, sectionKey, atomId);
          continue;
        }
        const qualifiers = qualifierCodesFor(claim, sectionKey);
        const materialRequirement = M06_MATERIAL_REQUIREMENT_BY_FIELD[sourceFieldKey];
        const m05Mandatory =
          sourceFieldKey === "limitations" ||
          sourceFieldKey === "installation" ||
          qualifiers.length > 0 ||
          (materialRequirement !== undefined &&
            !coveredMaterialRequirements.has(materialRequirement));

        const safetyValue =
          sourceFieldKey === "configuration" &&
          candidate.value !== null &&
          typeof candidate.value === "object" &&
          !Array.isArray(candidate.value)
            ? {
                ...(candidate.value as Readonly<Record<string, unknown>>),
                defaultValueOrNull: null,
              }
            : candidate.value;
        if (isUnsafeM05AtomValue(safetyValue)) {
          appendUnique(unsafeBySection, sectionKey, atomId);
          if (m05Mandatory && materialRequirement !== undefined) {
            unsafeMandatoryRequirementKeys.add(materialRequirement);
          }
          continue;
        }

        let text = textOf(sourceFieldKey, candidate.value);
        if (candidate.fitCaveat) {
          text = `${M05_RENDER_LITERALS.fitCaveatPrefix}${text}${M05_RENDER_LITERALS.fitCaveatSuffix}`;
        } else if (templateId === "INFERRED_SUITABILITY") {
          text = `${M05_RENDER_LITERALS.inferredSuitabilityPrefix}${text}`;
        } else if (claim.claimClass === "STATIC_CODE_INDICATOR") {
          text = `${text}${M05_RENDER_LITERALS.staticIndicationSuffix}`;
        } else if (claim.claimClass === "FORMAT_INFERENCE") {
          text = `${text}${M05_RENDER_LITERALS.ruleInferenceSuffix}`;
        } else if (claim.claimClass === "AI_INFERENCE") {
          text = `${text}${M05_RENDER_LITERALS.aiInferenceSuffix}`;
        }

        if (text.length === 0) {
          appendUnique(unsafeBySection, sectionKey, atomId);
          if (m05Mandatory && materialRequirement !== undefined) {
            unsafeMandatoryRequirementKeys.add(materialRequirement);
          }
          continue;
        }
        if (materialRequirement !== undefined) {
          coveredMaterialRequirements.add(materialRequirement);
        }
        atoms.push({
          atomId,
          sectionKey,
          sourceFieldKey,
          text,
          claim,
          pointer: candidate.pointer,
          templateId,
          displayClass: classProjection(claim),
          qualifierCodes: qualifiers,
          m05Mandatory,
        });
      }
    }
  }

  return {
    atoms,
    unsafeBySection,
    unresolvedBySection,
    unsafeMandatoryRequirementKeys,
    coveredMaterialRequirements,
  };
}

function buildExpectedProvenanceItem(snapshot: AcceptedBindingSnapshotV1): DraftItemV1 {
  const evidenceItemIds = snapshot.evidenceItems.map(({ id }) => id);
  const evidenceLinkIds = snapshot.links.map(({ id }) => id);
  return {
    atomId: `dat_${fingerprintM05({
      bindingId: snapshot.acceptedResultRecord.bindingId,
      extractionId: snapshot.bundle.extractionId,
      templateId: "PROVENANCE",
      policyVersion: "m05-draft-policy-v1",
    })}`,
    templateId: "PROVENANCE",
    text: M05_RENDER_LITERALS.sourceAndEvidence
      .replace("{sourceRevision}", snapshot.bundle.m02.sourceRevision)
      .replace("{bindingId}", snapshot.acceptedResultRecord.bindingId)
      .replace("{evidenceItemCount}", String(evidenceItemIds.length))
      .replace("{evidenceLinkCount}", String(evidenceLinkIds.length)),
    claimIds: [],
    evidenceLinkIds,
    evidenceItemIds,
    originalClaimClasses: [],
    originalStatuses: [],
    displayClass: "PROVENANCE_METADATA",
    qualifierCodes: [],
  };
}

export interface DerivedSyntheticProvenanceV1 {
  readonly fieldKey: typeof M06_SYNTHETIC_PROVENANCE_FIELD_KEY;
  readonly hidePolicy: "REQUIRED_NO_HIDE";
  readonly item: DraftItemV1;
}

export type DeriveDraftFieldsResultV1 =
  | {
      readonly ok: true;
      readonly fields: readonly DraftFieldV1[];
      readonly fieldByKey: ReadonlyMap<M06MaterialFieldKey, DraftFieldV1>;
      readonly syntheticProvenance: DerivedSyntheticProvenanceV1;
      readonly totalItemCount: number;
      readonly unsafeAtomIdsBySection: ReadonlyMap<M06SectionKey, readonly string[]>;
      readonly unresolvedAtomIdsBySection: ReadonlyMap<M06SectionKey, readonly string[]>;
      readonly coveredMaterialRequirements: ReadonlySet<string>;
      readonly unsafeMandatoryRequirementKeys: ReadonlySet<string>;
    }
  | {
      readonly ok: false;
      readonly code: "SCHEMA_INVALID" | "DRAFT_INTEGRITY_FAILED" | "CAPACITY_EXCEEDED";
      readonly reason: string;
    };

/**
 * Classifies one retained draft atom's mechanical hide policy per M06_SPEC §6.2.
 *
 * `REQUIRED_NO_HIDE` applies to:
 * - every `limitations` or `installation` atom;
 * - every `source_revision` atom;
 * - every atom with `qualifierCodes.length > 0`;
 * - the first retained atom covering each of the 11 M04 material requirements.
 * Every other material atom is `OPTIONAL_HIDE`.
 */
export function classifyAtomHidePolicy(input: {
  readonly sourceFieldKey: M03FieldKey;
  readonly qualifierCodes: readonly string[];
  readonly coveredRetainedMaterialRequirements: Set<string>;
}): M06HidePolicy {
  const materialRequirement = M06_MATERIAL_REQUIREMENT_BY_FIELD[input.sourceFieldKey];
  const isFirstForMaterialRequirement =
    materialRequirement !== undefined &&
    !input.coveredRetainedMaterialRequirements.has(materialRequirement);

  if (materialRequirement !== undefined) {
    input.coveredRetainedMaterialRequirements.add(materialRequirement);
  }

  if (
    input.sourceFieldKey === "limitations" ||
    input.sourceFieldKey === "installation" ||
    input.sourceFieldKey === "source_revision" ||
    input.qualifierCodes.length > 0 ||
    isFirstForMaterialRequirement
  ) {
    return "REQUIRED_NO_HIDE";
  }

  return "OPTIONAL_HIDE";
}

/**
 * Derives ordered `DraftFieldV1` records from an immutable verified `M05HistoricalDraftClosureV1`.
 *
 * Validates:
 * 1. Schema validity of the M05 historical draft closure;
 * 2. Every `(sectionKey, sourceFieldKey)` against the frozen `M06_FIELD_REGISTRY_V1`
 *    (unlisted combinations fail with `SCHEMA_INVALID`);
 * 3. Recomputed M05 atom membership, text, provenance, and section order match `draftRevision.sections`
 *    byte-for-byte;
 * 4. Mechanical `REQUIRED_NO_HIDE` vs `OPTIONAL_HIDE` classification per §6.2;
 * 5. Capacity limits (≤64 total draft items, ≤256 field addresses).
 */
export function deriveDraftFieldsFromClosure(
  closure: M05HistoricalDraftClosureV1,
): DeriveDraftFieldsResultV1 {
  const parsedClosure = M05HistoricalDraftClosureV1Schema.safeParse(closure);
  if (!parsedClosure.success) {
    return {
      ok: false,
      code: "SCHEMA_INVALID",
      reason: parsedClosure.error.issues.map((issue) => issue.message).join("; "),
    };
  }

  const verified = parsedClosure.data;
  const snapshot = verified.acceptedBindingSnapshot;
  const revision = verified.draftRevision;

  // Map claims and links from the verified accepted binding snapshot.
  const claimById = new Map<string, ClaimV1>(snapshot.claims.map((claim) => [claim.id, claim]));
  const linksByClaimId = new Map<string, (typeof snapshot.links)[number][]>();
  for (const link of snapshot.links) {
    const existing = linksByClaimId.get(link.claimId);
    if (existing === undefined) {
      linksByClaimId.set(link.claimId, [link]);
    } else {
      existing.push(link);
    }
  }
  const deterministicCandidateById = new Map(
    snapshot.bundle.deterministicCandidates.map((candidate) => [candidate.id, candidate]),
  );
  const aiProposalById = new Map(
    snapshot.bundle.aiProposals.map((proposal) => [proposal.id, proposal]),
  );

  // First validate every section item against M06_FIELD_REGISTRY_V1 so any unlisted
  // (sectionKey, sourceFieldKey) combination immediately yields SCHEMA_INVALID.
  let syntheticProvenanceItem: DraftItemV1 | undefined;
  let totalItemCount = 0;

  for (const section of revision.sections) {
    if (section.key === "SOURCE_AND_EVIDENCE") {
      if (section.state !== "PRESENT" || section.items.length !== 1) {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          reason: "SOURCE_AND_EVIDENCE section must contain exactly one synthetic provenance item",
        };
      }
      const provenanceItem = section.items[0];
      if (
        provenanceItem?.displayClass !== "PROVENANCE_METADATA" ||
        provenanceItem.templateId !== "PROVENANCE"
      ) {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          reason: "SOURCE_AND_EVIDENCE item must be PROVENANCE_METADATA",
        };
      }
      syntheticProvenanceItem = provenanceItem;
      totalItemCount += 1;
      continue;
    }

    for (const item of section.items) {
      totalItemCount += 1;
      if (item.displayClass === "PROVENANCE_METADATA" || item.claimIds.length !== 1) {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          reason: `material section ${section.key} contains invalid item ${item.atomId}`,
        };
      }
      const claimId = item.claimIds[0];
      const claim = claimId === undefined ? undefined : claimById.get(claimId);
      if (claim === undefined) {
        return {
          ok: false,
          code: "DRAFT_INTEGRITY_FAILED",
          reason: `item ${item.atomId} references unknown claim ${claimId ?? ""}`,
        };
      }
      const registryEntry = lookupM06MaterialFieldBySectionAndSource(section.key, claim.fieldKey);
      if (registryEntry === undefined) {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          reason: `unlisted section/sourceField combination: ${section.key}/${claim.fieldKey}`,
        };
      }
    }
  }

  if (syntheticProvenanceItem === undefined) {
    return {
      ok: false,
      code: "SCHEMA_INVALID",
      reason: "missing SOURCE_AND_EVIDENCE synthetic provenance item",
    };
  }
  if (totalItemCount > M06_LIMITS.maxDraftItems) {
    return {
      ok: false,
      code: "CAPACITY_EXCEEDED",
      reason: `draft item count ${String(totalItemCount)} exceeds limit ${String(M06_LIMITS.maxDraftItems)}`,
    };
  }

  // Recompute complete M05 atom catalog and verify exact membership & item equality.
  let catalog: ReturnType<typeof recomputeM05Catalog>;
  try {
    catalog = recomputeM05Catalog(snapshot, verified.policyArtifacts.policyVersion);
  } catch (error) {
    return {
      ok: false,
      code: "DRAFT_INTEGRITY_FAILED",
      reason: error instanceof Error ? error.message : "M05 atom recomputation failed",
    };
  }

  if (catalog.unsafeMandatoryRequirementKeys.size > 0) {
    return {
      ok: false,
      code: "DRAFT_INTEGRITY_FAILED",
      reason: "M05 closure contains unsafe mandatory requirement atoms",
    };
  }

  const expectedProvenanceItem = buildExpectedProvenanceItem(snapshot);
  if (canonicalJsonM03(syntheticProvenanceItem) !== canonicalJsonM03(expectedProvenanceItem)) {
    return {
      ok: false,
      code: "DRAFT_INTEGRITY_FAILED",
      reason: "synthetic SOURCE_AND_EVIDENCE provenance item does not match recomputed bytes",
    };
  }

  const catalogAtomByKey = new Map<string, RecomputedM05Atom>();
  for (const atom of catalog.atoms) {
    catalogAtomByKey.set(`${atom.sectionKey}:${atom.atomId}`, atom);
  }

  const selectedKeys = revision.sections.flatMap(({ key, items }) =>
    items
      .filter(({ displayClass }) => displayClass !== "PROVENANCE_METADATA")
      .map(({ atomId }) => `${key}:${atomId}`),
  );
  const selectedKeySet = new Set(selectedKeys);

  // Every M05-mandatory atom must be retained in the draft revision.
  for (const atom of catalog.atoms) {
    if (atom.m05Mandatory && !selectedKeySet.has(`${atom.sectionKey}:${atom.atomId}`)) {
      return {
        ok: false,
        code: "DRAFT_INTEGRITY_FAILED",
        reason: `mandatory M05 atom ${atom.atomId} missing from section ${atom.sectionKey}`,
      };
    }
  }

  // Reconstruct expected per-section order matching M05 render() rules:
  // mandatory atoms in catalog order, followed by selected optional atoms in selected order.
  const mandatoryAtoms = catalog.atoms.filter(
    (atom) => atom.m05Mandatory && selectedKeySet.has(`${atom.sectionKey}:${atom.atomId}`),
  );
  const optionalAtoms: RecomputedM05Atom[] = [];
  for (const selectedKey of selectedKeys) {
    const atom = catalogAtomByKey.get(selectedKey);
    if (atom === undefined) {
      return {
        ok: false,
        code: "DRAFT_INTEGRITY_FAILED",
        reason: `draft contains unknown or unverified atom ${selectedKey}`,
      };
    }
    if (!atom.m05Mandatory) {
      optionalAtoms.push(atom);
    }
  }
  const availableAtoms = [...mandatoryAtoms, ...optionalAtoms];

  for (const section of revision.sections) {
    if (section.key === "SOURCE_AND_EVIDENCE") continue;
    const expectedSectionAtoms = availableAtoms.filter((atom) => atom.sectionKey === section.key);
    let expectedItems: DraftItemV1[];
    try {
      expectedItems = expectedSectionAtoms.map((atom) => {
        const links = linksByClaimId.get(atom.claim.id) ?? [];
        return {
          atomId: atom.atomId,
          templateId: atom.templateId,
          text: atom.text,
          claimIds: [atom.claim.id],
          evidenceLinkIds: links.map(({ id }) => id),
          evidenceItemIds: links.map(({ evidenceItemId }) => evidenceItemId),
          originalClaimClasses: originalClaimClassesFor(
            atom.claim,
            deterministicCandidateById,
            aiProposalById,
          ),
          originalStatuses: [atom.claim.status],
          displayClass: atom.displayClass,
          qualifierCodes: [...atom.qualifierCodes],
        };
      });
    } catch (error) {
      return {
        ok: false,
        code: "DRAFT_INTEGRITY_FAILED",
        reason: error instanceof Error ? error.message : "claim class recomputation failed",
      };
    }

    if (canonicalJsonM03(section.items) !== canonicalJsonM03(expectedItems)) {
      return {
        ok: false,
        code: "DRAFT_INTEGRITY_FAILED",
        reason: `recomputed items for section ${section.key} do not match M05 draft revision`,
      };
    }
  }

  // Group verified items by (sectionKey, sourceFieldKey) and classify mechanical hide policy.
  // First-retained-atom tracking walks in M05 section -> M03 field -> atom order.
  const groupedItemsByFieldKey = new Map<
    M06MaterialFieldKey,
    {
      readonly sectionKey: Exclude<M06SectionKey, "SOURCE_AND_EVIDENCE">;
      readonly sourceFieldKey: M03FieldKey;
      readonly items: DraftItemV1[];
    }
  >();

  for (const section of revision.sections) {
    if (section.key === "SOURCE_AND_EVIDENCE") continue;
    for (const item of section.items) {
      const claimId = item.claimIds[0];
      const claim = claimId === undefined ? undefined : claimById.get(claimId);
      if (claim === undefined) {
        return {
          ok: false,
          code: "DRAFT_INTEGRITY_FAILED",
          reason: `missing claim for atom ${item.atomId}`,
        };
      }
      const registryEntry = lookupM06MaterialFieldBySectionAndSource(section.key, claim.fieldKey);
      if (registryEntry === undefined) {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          reason: `unlisted section/sourceField combination: ${section.key}/${claim.fieldKey}`,
        };
      }
      const existing = groupedItemsByFieldKey.get(registryEntry.fieldKey);
      if (existing === undefined) {
        groupedItemsByFieldKey.set(registryEntry.fieldKey, {
          sectionKey: registryEntry.sectionKey,
          sourceFieldKey: registryEntry.sourceFieldKey,
          items: [item],
        });
      } else {
        existing.items.push(item);
      }
    }
  }

  if (groupedItemsByFieldKey.size > M06_LIMITS.maxFieldAddresses) {
    return {
      ok: false,
      code: "CAPACITY_EXCEEDED",
      reason: `field address count ${String(groupedItemsByFieldKey.size)} exceeds limit ${String(M06_LIMITS.maxFieldAddresses)}`,
    };
  }

  const orderedEntries = [...groupedItemsByFieldKey.entries()].sort(
    ([leftKey], [rightKey]) => getM06FieldOrderIndex(leftKey) - getM06FieldOrderIndex(rightKey),
  );

  const coveredRetainedMaterialRequirements = new Set<string>();
  const fields: DraftFieldV1[] = [];
  const fieldByKey = new Map<M06MaterialFieldKey, DraftFieldV1>();

  for (const [fieldKey, group] of orderedEntries) {
    const registryEntry = lookupM06MaterialFieldBySectionAndSource(
      group.sectionKey,
      group.sourceFieldKey,
    );
    if (registryEntry === undefined) {
      return {
        ok: false,
        code: "SCHEMA_INVALID",
        reason: `fieldKey ${fieldKey} absent from M06_FIELD_REGISTRY_V1`,
      };
    }

    const atoms: DraftFieldAtomV1[] = group.items.map((item) => {
      const hidePolicy = classifyAtomHidePolicy({
        sourceFieldKey: group.sourceFieldKey,
        qualifierCodes: item.qualifierCodes,
        coveredRetainedMaterialRequirements,
      });
      return {
        ...item,
        hidePolicy,
      };
    });

    const fieldHidePolicy: M06HidePolicy = atoms.some(
      (atom) => atom.hidePolicy === "REQUIRED_NO_HIDE",
    )
      ? "REQUIRED_NO_HIDE"
      : "OPTIONAL_HIDE";

    const parsedField = DraftFieldV1Schema.safeParse({
      fieldKey,
      sectionKey: registryEntry.sectionKey,
      sourceFieldKey: registryEntry.sourceFieldKey,
      fieldPath: M06_FIELD_PATH_ITEMS_TEXT,
      fieldClass: registryEntry.fieldClass,
      requiredCapability: registryEntry.requiredCapability,
      hidePolicy: fieldHidePolicy,
      atoms,
    });
    if (!parsedField.success) {
      return {
        ok: false,
        code: "SCHEMA_INVALID",
        reason: parsedField.error.issues.map((issue) => issue.message).join("; "),
      };
    }

    fields.push(parsedField.data);
    fieldByKey.set(fieldKey, parsedField.data);
  }

  return {
    ok: true,
    fields,
    fieldByKey,
    syntheticProvenance: {
      fieldKey: M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
      hidePolicy: "REQUIRED_NO_HIDE",
      item: syntheticProvenanceItem,
    },
    totalItemCount,
    unsafeAtomIdsBySection: catalog.unsafeBySection,
    unresolvedAtomIdsBySection: catalog.unresolvedBySection,
    coveredMaterialRequirements: catalog.coveredMaterialRequirements,
    unsafeMandatoryRequirementKeys: catalog.unsafeMandatoryRequirementKeys,
  };
}
