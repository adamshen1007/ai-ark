import { z } from "zod";

import { M03_FIELD_KEYS, type M03FieldKey } from "../m03.js";
import { canonicalJsonM03 } from "../m03-normalization.js";
import { M05_SECTION_KEYS, type M05SectionKeySchema } from "../m05.js";
import { fingerprintM06, M06_LIMITS, utf8ByteLength } from "./primitives.js";

export type M06SectionKey = z.infer<typeof M05SectionKeySchema>;

export const M06_FIELD_REGISTRY_VERSION = "m06-field-registry-v1" as const;
export const M06_FIELD_PATH_ITEMS_TEXT = "items[*].text" as const;
export const M06_SYNTHETIC_PROVENANCE_SOURCE_FIELD = "SYSTEM_PROVENANCE" as const;
export const M06_SYNTHETIC_PROVENANCE_FIELD_KEY =
  "SOURCE_AND_EVIDENCE/SYSTEM_PROVENANCE/items[*].text" as const;

export const M06_FIELD_CLASSES = [
  "NONTECHNICAL",
  "TECHNICAL",
  "PRESENTATION_OR_PROVENANCE",
] as const;
export const M06FieldClassSchema = z.enum(M06_FIELD_CLASSES);
export type M06FieldClass = z.infer<typeof M06FieldClassSchema>;

export const M06_MATERIAL_FIELD_CLASSES = ["NONTECHNICAL", "TECHNICAL"] as const;
export const M06MaterialFieldClassSchema = z.enum(M06_MATERIAL_FIELD_CLASSES);
export type M06MaterialFieldClass = z.infer<typeof M06MaterialFieldClassSchema>;

export const M06_FIELD_DECIDE_CAPABILITIES = [
  "NONTECHNICAL_FIELD_DECIDE",
  "TECHNICAL_FIELD_DECIDE",
] as const;
export const M06FieldDecideCapabilitySchema = z.enum(M06_FIELD_DECIDE_CAPABILITIES);
export type M06FieldDecideCapability = z.infer<typeof M06FieldDecideCapabilitySchema>;

export const M06_HIDE_POLICIES = ["REQUIRED_NO_HIDE", "OPTIONAL_HIDE"] as const;
export const M06HidePolicySchema = z.enum(M06_HIDE_POLICIES);
export type M06HidePolicy = z.infer<typeof M06HidePolicySchema>;

export interface M06MaterialFieldRegistryEntryV1 {
  readonly sectionKey: Exclude<M06SectionKey, "SOURCE_AND_EVIDENCE">;
  readonly sourceFieldKey: M03FieldKey;
  readonly fieldPath: typeof M06_FIELD_PATH_ITEMS_TEXT;
  readonly fieldKey: M06MaterialFieldKey;
  readonly fieldClass: M06MaterialFieldClass;
  readonly requiredCapability: M06FieldDecideCapability;
  readonly decisionTarget: true;
  readonly alwaysRequiredNoHide: boolean;
}

export interface M06SyntheticProvenanceRegistryEntryV1 {
  readonly sectionKey: "SOURCE_AND_EVIDENCE";
  readonly sourceFieldKey: typeof M06_SYNTHETIC_PROVENANCE_SOURCE_FIELD;
  readonly fieldPath: typeof M06_FIELD_PATH_ITEMS_TEXT;
  readonly fieldKey: typeof M06_SYNTHETIC_PROVENANCE_FIELD_KEY;
  readonly fieldClass: "PRESENTATION_OR_PROVENANCE";
  readonly requiredCapabilityOrNull: null;
  readonly decisionTarget: false;
  readonly alwaysRequiredNoHide: true;
}

export type M06FieldRegistryEntryV1 =
  M06MaterialFieldRegistryEntryV1 | M06SyntheticProvenanceRegistryEntryV1;

export const M06_MATERIAL_FIELD_KEYS = [
  "IDENTITY/canonical_skill_name/items[*].text",
  "IDENTITY/creator_candidates/items[*].text",
  "IDENTITY/organization_candidates/items[*].text",
  "IDENTITY/categories/items[*].text",
  "IDENTITY/version/items[*].text",
  "IDENTITY/source_revision/items[*].text",
  "IDENTITY/license/items[*].text",
  "OUTCOME_STATEMENT/outcome_candidate/items[*].text",
  "BEST_FOR/target_user_candidates/items[*].text",
  "BEST_FOR/tasks/items[*].text",
  "BEST_FOR/use_cases/items[*].text",
  "NOT_IDEAL_FOR/limitations/items[*].text",
  "CAPABILITIES/capabilities/items[*].text",
  "SUGGESTED_TASKS/tasks/items[*].text",
  "USE_CASES/use_cases/items[*].text",
  "INSTALLATION/installation/items[*].text",
  "INSTALLATION/configuration/items[*].text",
  "COMPATIBILITY/compatibility/items[*].text",
  "DEPENDENCIES/dependencies/items[*].text",
  "DEPENDENCIES/external_services/items[*].text",
  "PERMISSIONS/permissions/items[*].text",
  "LIMITATIONS/limitations/items[*].text",
  "MAINTENANCE/maintenance_signals/items[*].text",
] as const;

export const M06MaterialFieldKeySchema = z.enum(M06_MATERIAL_FIELD_KEYS);
export type M06MaterialFieldKey = z.infer<typeof M06MaterialFieldKeySchema>;

export const M06_APPROVED_FIELD_KEYS = [
  ...M06_MATERIAL_FIELD_KEYS,
  M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
] as const;

export const M06ApprovedFieldKeySchema = z.enum(M06_APPROVED_FIELD_KEYS);
export type M06ApprovedFieldKey = z.infer<typeof M06ApprovedFieldKeySchema>;

function makeMaterialEntry(
  sectionKey: Exclude<M06SectionKey, "SOURCE_AND_EVIDENCE">,
  sourceFieldKey: M03FieldKey,
  fieldClass: M06MaterialFieldClass,
  alwaysRequiredNoHide = false,
): M06MaterialFieldRegistryEntryV1 {
  const fieldKey =
    `${sectionKey}/${sourceFieldKey}/${M06_FIELD_PATH_ITEMS_TEXT}` as M06MaterialFieldKey;
  if (utf8ByteLength(fieldKey) > M06_LIMITS.maxFieldKeyBytes) {
    throw new Error(`M06 fieldKey exceeds byte limit: ${fieldKey}`);
  }
  return Object.freeze({
    sectionKey,
    sourceFieldKey,
    fieldPath: M06_FIELD_PATH_ITEMS_TEXT,
    fieldKey,
    fieldClass,
    requiredCapability:
      fieldClass === "NONTECHNICAL" ? "NONTECHNICAL_FIELD_DECIDE" : "TECHNICAL_FIELD_DECIDE",
    decisionTarget: true as const,
    alwaysRequiredNoHide,
  });
}

export const M06_MATERIAL_FIELD_REGISTRY_V1: readonly M06MaterialFieldRegistryEntryV1[] =
  Object.freeze([
    makeMaterialEntry("IDENTITY", "canonical_skill_name", "NONTECHNICAL"),
    makeMaterialEntry("IDENTITY", "creator_candidates", "NONTECHNICAL"),
    makeMaterialEntry("IDENTITY", "organization_candidates", "NONTECHNICAL"),
    makeMaterialEntry("IDENTITY", "categories", "NONTECHNICAL"),
    makeMaterialEntry("IDENTITY", "version", "TECHNICAL"),
    makeMaterialEntry("IDENTITY", "source_revision", "TECHNICAL", true),
    makeMaterialEntry("IDENTITY", "license", "TECHNICAL"),
    makeMaterialEntry("OUTCOME_STATEMENT", "outcome_candidate", "NONTECHNICAL"),
    makeMaterialEntry("BEST_FOR", "target_user_candidates", "NONTECHNICAL"),
    makeMaterialEntry("BEST_FOR", "tasks", "NONTECHNICAL"),
    makeMaterialEntry("BEST_FOR", "use_cases", "NONTECHNICAL"),
    makeMaterialEntry("NOT_IDEAL_FOR", "limitations", "TECHNICAL", true),
    makeMaterialEntry("CAPABILITIES", "capabilities", "TECHNICAL"),
    makeMaterialEntry("SUGGESTED_TASKS", "tasks", "NONTECHNICAL"),
    makeMaterialEntry("USE_CASES", "use_cases", "NONTECHNICAL"),
    makeMaterialEntry("INSTALLATION", "installation", "TECHNICAL", true),
    makeMaterialEntry("INSTALLATION", "configuration", "TECHNICAL"),
    makeMaterialEntry("COMPATIBILITY", "compatibility", "TECHNICAL"),
    makeMaterialEntry("DEPENDENCIES", "dependencies", "TECHNICAL"),
    makeMaterialEntry("DEPENDENCIES", "external_services", "TECHNICAL"),
    makeMaterialEntry("PERMISSIONS", "permissions", "TECHNICAL"),
    makeMaterialEntry("LIMITATIONS", "limitations", "TECHNICAL", true),
    makeMaterialEntry("MAINTENANCE", "maintenance_signals", "TECHNICAL"),
  ]);

export const M06_SYNTHETIC_PROVENANCE_REGISTRY_ENTRY_V1: M06SyntheticProvenanceRegistryEntryV1 =
  Object.freeze({
    sectionKey: "SOURCE_AND_EVIDENCE",
    sourceFieldKey: M06_SYNTHETIC_PROVENANCE_SOURCE_FIELD,
    fieldPath: M06_FIELD_PATH_ITEMS_TEXT,
    fieldKey: M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
    fieldClass: "PRESENTATION_OR_PROVENANCE",
    requiredCapabilityOrNull: null,
    decisionTarget: false,
    alwaysRequiredNoHide: true,
  });

export const M06_FIELD_REGISTRY_V1 = Object.freeze({
  schemaVersion: "M06_FIELD_REGISTRY_V1" as const,
  registryVersion: M06_FIELD_REGISTRY_VERSION,
  sections: M05_SECTION_KEYS,
  materialEntries: M06_MATERIAL_FIELD_REGISTRY_V1,
  syntheticProvenanceEntry: M06_SYNTHETIC_PROVENANCE_REGISTRY_ENTRY_V1,
});

export const M06_FIELD_REGISTRY_V1_CANONICAL_BYTES: string =
  canonicalJsonM03(M06_FIELD_REGISTRY_V1);
export const M06_FIELD_REGISTRY_V1_SHA256: string = fingerprintM06(M06_FIELD_REGISTRY_V1);

const registryByFieldKey = new Map<string, M06FieldRegistryEntryV1>();
const materialBySectionAndSource = new Map<string, M06MaterialFieldRegistryEntryV1>();
const fieldOrderByKey = new Map<string, number>();

M06_MATERIAL_FIELD_REGISTRY_V1.forEach((entry, index) => {
  registryByFieldKey.set(entry.fieldKey, entry);
  materialBySectionAndSource.set(`${entry.sectionKey}:${entry.sourceFieldKey}`, entry);
  fieldOrderByKey.set(entry.fieldKey, index);
});
registryByFieldKey.set(
  M06_SYNTHETIC_PROVENANCE_REGISTRY_ENTRY_V1.fieldKey,
  M06_SYNTHETIC_PROVENANCE_REGISTRY_ENTRY_V1,
);
fieldOrderByKey.set(
  M06_SYNTHETIC_PROVENANCE_REGISTRY_ENTRY_V1.fieldKey,
  M06_MATERIAL_FIELD_REGISTRY_V1.length,
);

export function formatM06FieldKey(sectionKey: string, sourceFieldKey: string): string {
  return `${sectionKey}/${sourceFieldKey}/${M06_FIELD_PATH_ITEMS_TEXT}`;
}

export function lookupM06FieldRegistryEntry(fieldKey: string): M06FieldRegistryEntryV1 | undefined {
  return registryByFieldKey.get(fieldKey);
}

export function lookupM06MaterialFieldEntry(
  fieldKey: string,
): M06MaterialFieldRegistryEntryV1 | undefined {
  const entry = registryByFieldKey.get(fieldKey);
  return entry?.decisionTarget === true ? entry : undefined;
}

export function lookupM06MaterialFieldBySectionAndSource(
  sectionKey: string,
  sourceFieldKey: string,
): M06MaterialFieldRegistryEntryV1 | undefined {
  return materialBySectionAndSource.get(`${sectionKey}:${sourceFieldKey}`);
}

export function getM06FieldOrderIndex(fieldKey: string): number {
  return fieldOrderByKey.get(fieldKey) ?? -1;
}

export function isM06KnownM03FieldKey(value: string): value is M03FieldKey {
  return (M03_FIELD_KEYS as readonly string[]).includes(value);
}
