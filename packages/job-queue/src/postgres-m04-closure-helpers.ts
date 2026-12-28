import { createHash } from "node:crypto";

import {
  ClaimEvidenceLinkV1Schema,
  ClaimV1Schema,
  EvidenceBindingRequestV1Schema,
  EvidenceCompletenessV1Schema,
  EvidenceItemV1Schema,
  M03M02InputProjectionV1Schema,
  StructuredExtractionBundleV2Schema,
  canonicalJsonM03,
  decodeM04IdempotencyKeyFromDatabase,
  encodeM04IdempotencyKeyForDatabase,
  type AcceptedBindingReadResultV1,
  type AcceptedBindingSnapshotV1,
  type EvidenceBindingResultV1,
  type ExpectedPredecessorStateV1,
  type StructuredExtractionBundleV2,
} from "@ai-ark/contracts";
import {
  m03LogicalProjection,
  projectEvidenceBinding,
  recomputeM03OutputFingerprint,
  type EvidenceBindingCandidateV1,
} from "@ai-ark/evidence";
import type { PoolClient, QueryResult, QueryResultRow } from "pg";

import { expectedM04Functions } from "./postgres-m04-function-sources.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const sha256 = (value: string | Uint8Array): string =>
  createHash("sha256").update(value).digest("hex");

const canonicalBytes = (value: unknown): Buffer => Buffer.from(canonicalJsonM03(value), "utf8");

const missingFingerprint = sha256(canonicalJsonM03({ schemaVersion: "M04_MISSING_VALUE_V1" }));
const fingerprintValue = (value: unknown): string => sha256(canonicalJsonM03(value));

export const M04_CANONICAL_RELATIONS = [
  "m03_extraction_bundle_chunks",
  "m03_extraction_bundles",
  "m04_binding_requests",
  "m04_binding_results",
  "m04_claim_evidence_links",
  "m04_claims",
  "m04_completeness_snapshots",
  "m04_evidence_items",
] as const;

export const M04_PREDECESSOR_RELATIONS = [
  "acquisition_jobs",
  "acquisition_results",
  "candidate_root_ownership",
  "candidate_roots",
  "identity_decisions",
  "m01_source_documents",
  "m01_source_entries",
  "m02_identity_handoff_markers",
  "m02_jobs",
  "m02_review_states",
  "repository_candidate_root_order",
  "resource_candidates",
  "resource_identities",
  "resource_source_links",
  "resource_version_identities",
  "resource_version_observations",
  "source_repository_identities",
  "source_snapshots",
] as const;

export const M06_EXTRA_IDENTITY_READ_RELATIONS = [
  "duplicate_candidates",
  "fork_relationships",
  "source_repository_relationships",
] as const;

export const M06_IDENTITY_READ_OVERLAY_RELATIONS = [
  ...M04_PREDECESSOR_RELATIONS,
  ...M06_EXTRA_IDENTITY_READ_RELATIONS,
  ...M04_CANONICAL_RELATIONS,
].sort((left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")));

export type IntegritySubjectKind =
  | "BUNDLE"
  | "REQUEST_ASSOCIATION"
  | "EVIDENCE"
  | "CLAIM"
  | "LINK"
  | "COMPLETENESS"
  | "BINDING_RESULT"
  | "DATABASE";

export class PersistenceIntegrityError extends Error {
  public constructor(
    message: string,
    public readonly subjectKind?: IntegritySubjectKind,
    public readonly subjectId?: string | null,
  ) {
    super(message);
  }
}

export type PredecessorQueryExecutorV1 = <T extends QueryResultRow = QueryResultRow>(
  client: PoolClient,
  sql: string,
  values?: readonly unknown[],
) => Promise<QueryResult<T>>;

const defaultQueryExecutor: PredecessorQueryExecutorV1 = <
  T extends QueryResultRow = QueryResultRow,
>(
  client: PoolClient,
  sql: string,
  values: readonly unknown[] = [],
) => client.query<T>(sql, [...values]);

export function quoteSqlSchemaIdentifier(schema: string): string {
  if (
    !/^[a-z][a-z0-9_]{0,62}$/u.test(schema) ||
    schema.startsWith("pg_") ||
    schema === "information_schema"
  ) {
    throw new Error("M04_DATABASE_SCHEMA_INVALID");
  }
  return `"${schema}"`;
}

export interface DerivedAcceptedIdentityV1 {
  readonly bindingId: `bnd_${string}`;
  readonly resultCore: {
    readonly kind: "ACCEPTED";
    readonly bindingId: `bnd_${string}`;
    readonly extractionId: string;
    readonly completenessId: string;
  };
  readonly resultId: `m4r_${string}`;
  readonly resultFingerprint: string;
}

export function deriveAcceptedIdentity(
  candidate: EvidenceBindingCandidateV1,
): DerivedAcceptedIdentityV1 {
  const bindingCore = {
    schemaVersion: "M04_BINDING_ID_V1",
    extractionId: candidate.bundle.extractionId,
    logicalPayloadSha256: candidate.logicalPayloadSha256,
    evidencePolicyVersion: candidate.request.evidencePolicyVersion,
    materialFieldRegistryVersion: candidate.request.materialFieldRegistryVersion,
    evidenceItemIds: candidate.evidenceItems
      .map(({ id }) => id)
      .sort((left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"))),
    claimIds: candidate.claims.map(({ id }) => id),
    linkIds: candidate.links.map(({ id }) => id),
    completenessId: candidate.completeness.id,
  };
  const bindingId = `bnd_${sha256(canonicalJsonM03(bindingCore))}` as const;
  const resultCore = {
    kind: "ACCEPTED" as const,
    bindingId,
    extractionId: candidate.bundle.extractionId,
    completenessId: candidate.completeness.id,
  };
  const resultId = `m4r_${sha256(canonicalJsonM03(resultCore))}` as const;
  return {
    bindingId,
    resultCore,
    resultId,
    resultFingerprint: sha256(
      canonicalJsonM03({ schemaVersion: "M04_RESULT_V1", resultId, ...resultCore }),
    ),
  };
}

export interface StoredBindingRow {
  request_id: string;
  idempotency_key: string;
  request_canonical_payload: Buffer;
  request_fingerprint: string;
  request_payload_sha256: string;
  request_payload_byte_length: number;
  semantic_request_fingerprint: string;
  binding_id: string;
  result_id: string;
  result_fingerprint: string;
  result_binding_id: string;
  result_completeness_id: string;
  result_kind: string;
  extraction_id: string;
  result_payload: Buffer;
  completeness_payload: Buffer;
  completeness_id: string;
  completeness_record_fingerprint: string;
  completeness_coverage_basis_points: number;
  completeness_m05_progression: string;
  evidence_payloads: Buffer[];
  evidence_relations: string[];
  claim_payloads: Buffer[];
  claim_relations: string[];
  link_payloads: Buffer[];
  link_relations: string[];
  bundle_payload: Buffer;
  canonical_payload_sha256: string;
  m02_input_projection_fingerprint: string;
  m03_input_fingerprint: string;
  canonical_payload_byte_length: string;
  canonical_payload_chunk_count: number;
  logical_payload_sha256: string;
  m03_output_fingerprint: string;
  resource_identity_id: string;
  resource_version_identity_id: string;
  source_snapshot_id: string;
  source_revision: string;
  chunks_valid: boolean;
}

export interface ValidatedStoredAssociation {
  readonly row: StoredBindingRow;
  readonly bundle: StructuredExtractionBundleV2;
  readonly logicalPayload: Uint8Array;
  readonly accepted: EvidenceBindingResultV1;
}

function withoutIdempotencyKey(request: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(request).filter(([key]) => key !== "idempotencyKey"));
}

function storedIdempotencyKeyMatchesRequest(encoded: string, original: string): boolean {
  try {
    return (
      decodeM04IdempotencyKeyFromDatabase(encoded) === original &&
      encodeM04IdempotencyKeyForDatabase(original) === encoded
    );
  } catch {
    return false;
  }
}

interface RuntimeSchema<T extends Record<string, unknown>> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

// Link payloads and their relational projection contain only required JSON
// scalars. After schema and raw canonical-byte validation, exact own keys and
// scalar values are equivalent to canonicalJsonM03 equality for this shape.
function isJsonScalar(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

export function flatLinkScalarObjectEqual(left: unknown, right: unknown): boolean {
  if (
    typeof left !== "object" ||
    left === null ||
    Array.isArray(left) ||
    typeof right !== "object" ||
    right === null ||
    Array.isArray(right)
  )
    return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);
  if (keys.length !== Object.keys(rightRecord).length) return false;
  for (const key of keys) {
    const value = leftRecord[key];
    const expected = rightRecord[key];
    if (
      !Object.prototype.hasOwnProperty.call(rightRecord, key) ||
      !isJsonScalar(value) ||
      !isJsonScalar(expected) ||
      value !== expected
    )
      return false;
  }
  return true;
}

function verifyCanonicalRecordSet<T extends Record<string, unknown>>(
  payloads: readonly Buffer[],
  relations: readonly string[],
  expected: readonly T[],
  schema: RuntimeSchema<T>,
  relationalProjection: (record: T) => Record<string, unknown>,
  kind: "EVIDENCE" | "CLAIM" | "LINK",
): void {
  if (payloads.length !== relations.length || payloads.length !== expected.length)
    throw new PersistenceIntegrityError(`M04_STORED_${kind}_COUNT_INVALID`, kind, null);
  const expectedById = new Map(expected.map((record) => [String(record.id), record]));
  for (let index = 0; index < payloads.length; index += 1) {
    const payload = payloads[index];
    const relation = relations[index];
    const expectedAtIndex = expected[index];
    if (payload === undefined || relation === undefined)
      throw new PersistenceIntegrityError(
        `M04_STORED_${kind}_MISSING`,
        kind,
        expectedAtIndex === undefined ? null : String(expectedAtIndex.id),
      );
    let value: unknown;
    let relationalValue: unknown;
    let payloadText: string;
    try {
      payloadText = decoder.decode(payload);
      value = JSON.parse(payloadText);
      relationalValue = JSON.parse(relation);
    } catch {
      throw new PersistenceIntegrityError(
        `M04_STORED_${kind}_JSON_INVALID`,
        kind,
        expectedAtIndex === undefined ? null : String(expectedAtIndex.id),
      );
    }
    const parsed = schema.safeParse(value);
    const parsedCanonical = parsed.success ? canonicalJsonM03(parsed.data) : undefined;
    if (!parsed.success || parsedCanonical !== payloadText)
      throw new PersistenceIntegrityError(
        `M04_STORED_${kind}_PAYLOAD_INVALID`,
        kind,
        expectedAtIndex === undefined ? null : String(expectedAtIndex.id),
      );
    const expectedRecord = expectedById.get(String(parsed.data.id));
    if (
      expectedRecord === undefined ||
      (kind === "LINK"
        ? !flatLinkScalarObjectEqual(parsed.data, expectedRecord)
        : parsedCanonical !== canonicalJsonM03(expectedRecord)) ||
      (kind === "LINK"
        ? !flatLinkScalarObjectEqual(relationalValue, relationalProjection(parsed.data))
        : canonicalJsonM03(relationalValue) !== canonicalJsonM03(relationalProjection(parsed.data)))
    )
      throw new PersistenceIntegrityError(
        `M04_STORED_${kind}_CLOSURE_INVALID`,
        kind,
        String(parsed.data.id),
      );
  }
}

export function rehydrateM03ContractOrder(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const bundle = value as Record<string, unknown>;
  if (!Array.isArray(bundle.fields)) return value;
  return {
    ...bundle,
    fields: (bundle.fields as unknown[]).map((fieldValue: unknown): unknown => {
      if (fieldValue === null || typeof fieldValue !== "object" || Array.isArray(fieldValue))
        return fieldValue;
      const field = fieldValue as Record<string, unknown>;
      const valueRecord = field.value;
      if (valueRecord === null || typeof valueRecord !== "object" || Array.isArray(valueRecord))
        return fieldValue;
      const record = valueRecord as Record<string, unknown>;
      if (field.fieldKey === "target_user_candidates")
        return {
          ...field,
          value: {
            targetUsers: record.targetUsers,
            bestFor: record.bestFor,
            notIdealFor: record.notIdealFor,
          },
        };
      if (field.fieldKey === "installation")
        return { ...field, value: { state: record.state, paths: record.paths } };
      if (field.fieldKey === "version" || field.fieldKey === "license")
        return {
          ...field,
          value: {
            state: record.state,
            selectedOrNull: record.selectedOrNull,
            preferredCandidateIdOrNull: record.preferredCandidateIdOrNull,
          },
        };
      return fieldValue;
    }),
  };
}

export function bundleAndLogicalFromStored(row: StoredBindingRow): {
  readonly bundle: StructuredExtractionBundleV2;
  readonly logicalPayload: Uint8Array;
} {
  if (
    !row.chunks_valid ||
    row.bundle_payload.byteLength !== Number(row.canonical_payload_byte_length) ||
    sha256(row.bundle_payload) !== row.canonical_payload_sha256
  )
    throw new PersistenceIntegrityError("M04_STORED_CHUNKS_INVALID");
  const decoded = decoder.decode(row.bundle_payload);
  let value: unknown;
  try {
    value = JSON.parse(decoded);
  } catch {
    throw new PersistenceIntegrityError("M04_STORED_BUNDLE_JSON_INVALID");
  }
  const parsed = StructuredExtractionBundleV2Schema.safeParse(rehydrateM03ContractOrder(value));
  if (!parsed.success) throw new PersistenceIntegrityError("M04_STORED_BUNDLE_SCHEMA_INVALID");
  if (canonicalJsonM03(parsed.data) !== decoded)
    throw new PersistenceIntegrityError("M04_STORED_BUNDLE_NOT_CANONICAL");
  const logical = encoder.encode(canonicalJsonM03(m03LogicalProjection(parsed.data)));
  if (
    recomputeM03OutputFingerprint(parsed.data) !== row.m03_output_fingerprint ||
    parsed.data.outputFingerprint !== row.m03_output_fingerprint ||
    parsed.data.m02InputProjectionFingerprint !== row.m02_input_projection_fingerprint ||
    parsed.data.inputFingerprint !== row.m03_input_fingerprint ||
    sha256(logical) !== row.logical_payload_sha256 ||
    parsed.data.extractionId !== row.extraction_id ||
    parsed.data.m02.resourceIdentityId !== row.resource_identity_id ||
    parsed.data.m02.resourceVersionIdentityId !== row.resource_version_identity_id ||
    parsed.data.m02.sourceSnapshotId !== row.source_snapshot_id ||
    parsed.data.m02.sourceRevision !== row.source_revision
  )
    throw new PersistenceIntegrityError("M04_STORED_BUNDLE_FINGERPRINT_INVALID");
  return { bundle: parsed.data, logicalPayload: logical };
}

export function logicalBytesFromStored(row: StoredBindingRow): Uint8Array {
  return bundleAndLogicalFromStored(row).logicalPayload;
}

export function validateStoredAssociation(row: StoredBindingRow): ValidatedStoredAssociation {
  let coreValue: unknown;
  let completenessValue: unknown;
  try {
    coreValue = JSON.parse(decoder.decode(row.result_payload));
    completenessValue = JSON.parse(decoder.decode(row.completeness_payload));
  } catch {
    throw new PersistenceIntegrityError("M04_STORED_RESULT_JSON_INVALID");
  }
  if (coreValue === null || typeof coreValue !== "object" || Array.isArray(coreValue))
    throw new PersistenceIntegrityError("M04_STORED_RESULT_INVALID");
  const coreRecord = coreValue as Record<string, unknown>;
  if (
    Object.keys(coreRecord).sort().join("\0") !==
      ["bindingId", "completenessId", "extractionId", "kind"].sort().join("\0") ||
    coreRecord.kind !== "ACCEPTED" ||
    typeof coreRecord.bindingId !== "string" ||
    typeof coreRecord.extractionId !== "string" ||
    typeof coreRecord.completenessId !== "string" ||
    canonicalJsonM03(coreRecord) !== decoder.decode(row.result_payload)
  )
    throw new PersistenceIntegrityError("M04_STORED_RESULT_INVALID");
  const core = coreRecord as {
    kind: "ACCEPTED";
    bindingId: `bnd_${string}`;
    extractionId: `ext_${string}`;
    completenessId: string;
  };
  const parsedCompleteness = EvidenceCompletenessV1Schema.safeParse(completenessValue);
  if (
    !parsedCompleteness.success ||
    canonicalJsonM03(parsedCompleteness.data) !== decoder.decode(row.completeness_payload) ||
    parsedCompleteness.data.id !== core.completenessId
  )
    throw new PersistenceIntegrityError("M04_STORED_COMPLETENESS_INVALID");
  const completeness = parsedCompleteness.data;
  const requestDecoded = decoder.decode(row.request_canonical_payload);
  let requestValue: unknown;
  try {
    requestValue = JSON.parse(requestDecoded);
  } catch {
    throw new PersistenceIntegrityError("M04_STORED_REQUEST_JSON_INVALID");
  }
  const parsedRequest = EvidenceBindingRequestV1Schema.safeParse(requestValue);
  const expectedRequestId = `m4q_${sha256(
    canonicalJsonM03({
      schemaVersion: "M04_REQUEST_RECORD_ID_V1",
      requestFingerprint: row.request_fingerprint,
    }),
  )}`;
  if (
    !parsedRequest.success ||
    canonicalJsonM03(parsedRequest.data) !== requestDecoded ||
    row.request_id !== expectedRequestId ||
    !storedIdempotencyKeyMatchesRequest(row.idempotency_key, parsedRequest.data.idempotencyKey) ||
    row.request_payload_sha256 !== sha256(row.request_canonical_payload) ||
    row.request_payload_sha256 !== row.request_fingerprint ||
    row.request_payload_byte_length !== row.request_canonical_payload.byteLength ||
    row.request_fingerprint !== sha256(row.request_canonical_payload) ||
    row.semantic_request_fingerprint !==
      sha256(canonicalBytes(withoutIdempotencyKey(parsedRequest.data))) ||
    row.binding_id !== core.bindingId
  )
    throw new PersistenceIntegrityError("M04_STORED_REQUEST_INVALID");

  const { bundle, logicalPayload } = bundleAndLogicalFromStored(row);
  const projected = projectEvidenceBinding(bundle);
  const request = parsedRequest.data;
  if (
    request.extractionId !== bundle.extractionId ||
    request.expectedM03OutputFingerprint !== bundle.outputFingerprint ||
    request.expectedResourceIdentityId !== bundle.m02.resourceIdentityId ||
    request.expectedResourceVersionIdentityId !== bundle.m02.resourceVersionIdentityId ||
    request.expectedSourceSnapshotId !== bundle.m02.sourceSnapshotId ||
    request.expectedSourceRevision !== bundle.m02.sourceRevision ||
    canonicalJsonM03(request.expectedPredecessorState) !==
      canonicalJsonM03(bundle.expectedPredecessorState)
  )
    throw new PersistenceIntegrityError("M04_STORED_REQUEST_CLOSURE_INVALID");
  verifyCanonicalRecordSet(
    row.evidence_payloads,
    row.evidence_relations,
    projected.evidenceItems,
    EvidenceItemV1Schema,
    (record) => ({
      id: record.id,
      extractionId: record.extractionId,
      m03SourceReferenceId: record.m03SourceReferenceId,
      sourceSnapshotId: record.sourceSnapshotId,
      sourceRevision: record.sourceRevision,
      sourceEntryIdOrNull: record.sourceEntryIdOrNull,
      sourceDocumentIdOrNull: record.sourceDocumentIdOrNull,
      evidenceType: record.evidenceType,
      recordFingerprint: record.recordFingerprint,
    }),
    "EVIDENCE",
  );
  verifyCanonicalRecordSet(
    row.claim_payloads,
    row.claim_relations,
    projected.claims,
    ClaimV1Schema,
    (record) => ({
      id: record.id,
      extractionId: record.extractionId,
      resourceIdentityId: record.resourceIdentityId,
      resourceVersionIdentityId: record.resourceVersionIdentityId,
      fieldKey: record.fieldKey,
      status: record.status,
      claimClass: record.claimClass,
      recordFingerprint: record.recordFingerprint,
    }),
    "CLAIM",
  );
  verifyCanonicalRecordSet(
    row.link_payloads,
    row.link_relations,
    projected.links,
    ClaimEvidenceLinkV1Schema,
    (record) => ({
      id: record.id,
      claimId: record.claimId,
      evidenceItemId: record.evidenceItemId,
      m03SourceReferenceId: record.m03SourceReferenceId,
      ordinal: record.ordinal,
      relationship: record.relationship,
      recordFingerprint: record.recordFingerprint,
    }),
    "LINK",
  );
  if (
    canonicalJsonM03(completeness) !== canonicalJsonM03(projected.completeness) ||
    row.completeness_id !== completeness.id ||
    row.completeness_record_fingerprint !== completeness.recordFingerprint ||
    row.completeness_coverage_basis_points !== completeness.coverageBasisPoints ||
    row.completeness_m05_progression !== completeness.m05Progression
  )
    throw new PersistenceIntegrityError("M04_STORED_COMPLETENESS_CLOSURE_INVALID");
  const expectedIdentity = deriveAcceptedIdentity({
    ...projected,
    request,
    requestCanonicalPayload: row.request_canonical_payload,
    requestFingerprint: row.request_fingerprint,
    semanticRequestFingerprint: row.semantic_request_fingerprint,
    bundle,
    bundleCanonicalPayload: row.bundle_payload,
    bundleCanonicalSha256: row.canonical_payload_sha256,
    logicalPayload,
    logicalPayloadSha256: row.logical_payload_sha256,
  });
  if (
    core.bindingId !== expectedIdentity.bindingId ||
    canonicalJsonM03(core) !== canonicalJsonM03(expectedIdentity.resultCore) ||
    row.result_binding_id !== core.bindingId ||
    row.result_completeness_id !== core.completenessId ||
    row.result_kind !== core.kind ||
    row.extraction_id !== core.extractionId
  )
    throw new PersistenceIntegrityError("M04_STORED_RESULT_CLOSURE_INVALID");
  const expectedResultId = `m4r_${sha256(canonicalJsonM03(core))}`;
  const expectedResultFingerprint = sha256(
    canonicalJsonM03({ schemaVersion: "M04_RESULT_V1", resultId: expectedResultId, ...core }),
  );
  if (row.result_id !== expectedResultId || row.result_fingerprint !== expectedResultFingerprint)
    throw new PersistenceIntegrityError("M04_STORED_RESULT_INVALID");
  return {
    row,
    bundle,
    logicalPayload,
    accepted: {
      kind: "ACCEPTED",
      resultId: row.result_id,
      bindingId: core.bindingId,
      extractionId: core.extractionId,
      completeness,
      replayed: true,
      resultFingerprint: row.result_fingerprint,
    },
  };
}

export function acceptedFromStored(row: StoredBindingRow): EvidenceBindingResultV1 {
  return validateStoredAssociation(row).accepted;
}

export function snapshotFromStoredAssociation(
  association: ValidatedStoredAssociation,
): AcceptedBindingSnapshotV1 {
  const { row, bundle, logicalPayload, accepted } = association;
  const request = EvidenceBindingRequestV1Schema.parse(
    JSON.parse(decoder.decode(row.request_canonical_payload)),
  );
  const projected = projectEvidenceBinding(bundle);
  if (accepted.kind !== "ACCEPTED")
    throw new PersistenceIntegrityError("M05_M04_READ_RESULT_INVALID", "BINDING_RESULT", null);
  const evidenceItems = [...projected.evidenceItems].sort((left, right) =>
    Buffer.compare(Buffer.from(left.id, "utf8"), Buffer.from(right.id, "utf8")),
  );
  const bindingPreimage = {
    schemaVersion: "M04_BINDING_ID_V1" as const,
    extractionId: bundle.extractionId,
    logicalPayloadSha256: sha256(logicalPayload),
    evidencePolicyVersion: request.evidencePolicyVersion,
    materialFieldRegistryVersion: request.materialFieldRegistryVersion,
    evidenceItemIds: evidenceItems.map(({ id }) => id),
    claimIds: projected.claims.map(({ id }) => id),
    linkIds: projected.links.map(({ id }) => id),
    completenessId: projected.completeness.id,
  };
  const { idempotencyKey: _idempotencyKey, ...semanticRequest } = request;
  void _idempotencyKey;
  return {
    schemaVersion: "M05_ACCEPTED_BINDING_SNAPSHOT_V1",
    bindingPreimage,
    acceptedResultRecord: {
      schemaVersion: "M04_RESULT_V1",
      resultId: accepted.resultId,
      kind: "ACCEPTED",
      bindingId: accepted.bindingId,
      extractionId: accepted.extractionId,
      completenessId: accepted.completeness.id,
    },
    bundle,
    semanticRequest,
    evidenceItems,
    claims: [...projected.claims],
    links: [...projected.links],
    completeness: projected.completeness,
  };
}

export async function lookupStoredBindingRowsV1(
  client: PoolClient,
  schema: string,
  predicate: string,
  values: readonly unknown[],
  executeQuery: PredecessorQueryExecutorV1 = defaultQueryExecutor,
): Promise<StoredBindingRow[]> {
  const schemaSql = quoteSqlSchemaIdentifier(schema);
  const result = await executeQuery<StoredBindingRow>(
    client,
    `SELECT request.id AS request_id,request.idempotency_key,
            request.request_canonical_payload,request.request_fingerprint,
            request.request_payload_sha256,request.request_payload_byte_length,
            request.semantic_request_fingerprint,request.binding_id,request.result_id,
            result.result_fingerprint,result.binding_id AS result_binding_id,
            result.completeness_id AS result_completeness_id,result.kind AS result_kind,
            result.extraction_id,result.canonical_payload AS result_payload,
            completeness.canonical_payload AS completeness_payload,
            completeness.id AS completeness_id,
            completeness.record_fingerprint AS completeness_record_fingerprint,
            completeness.coverage_basis_points AS completeness_coverage_basis_points,
            completeness.m05_progression AS completeness_m05_progression,
            bundle.canonical_payload_sha256,bundle.canonical_payload_byte_length,
            bundle.canonical_payload_chunk_count,bundle.logical_payload_sha256,
            bundle.m02_input_projection_fingerprint,bundle.m03_input_fingerprint,
            bundle.m03_output_fingerprint,bundle.resource_identity_id,
            bundle.resource_version_identity_id,bundle.source_snapshot_id,bundle.source_revision,
            ARRAY(SELECT evidence.canonical_payload FROM ${schemaSql}.m04_evidence_items evidence
                   WHERE evidence.extraction_id=result.extraction_id ORDER BY evidence.id)
              AS evidence_payloads,
            ARRAY(SELECT json_build_object(
                     'id',evidence.id,'extractionId',evidence.extraction_id,
                     'm03SourceReferenceId',evidence.m03_source_reference_id,
                     'sourceSnapshotId',evidence.source_snapshot_id,
                     'sourceRevision',evidence.source_revision,
                     'sourceEntryIdOrNull',evidence.source_entry_id,
                     'sourceDocumentIdOrNull',evidence.source_document_id,
                     'evidenceType',evidence.evidence_type,
                     'recordFingerprint',evidence.record_fingerprint)::text
                   FROM ${schemaSql}.m04_evidence_items evidence
                   WHERE evidence.extraction_id=result.extraction_id ORDER BY evidence.id)
              AS evidence_relations,
            ARRAY(SELECT claim.canonical_payload FROM ${schemaSql}.m04_claims claim
                   WHERE claim.extraction_id=result.extraction_id ORDER BY claim.id)
              AS claim_payloads,
            ARRAY(SELECT json_build_object(
                     'id',claim.id,'extractionId',claim.extraction_id,
                     'resourceIdentityId',claim.resource_identity_id,
                     'resourceVersionIdentityId',claim.resource_version_identity_id,
                     'fieldKey',claim.field_key,'status',claim.status,
                     'claimClass',claim.claim_class,
                     'recordFingerprint',claim.record_fingerprint)::text
                   FROM ${schemaSql}.m04_claims claim
                   WHERE claim.extraction_id=result.extraction_id ORDER BY claim.id)
              AS claim_relations,
            ARRAY(SELECT link.canonical_payload
                   FROM ${schemaSql}.m04_claim_evidence_links link
                   JOIN ${schemaSql}.m04_claims claim ON claim.id=link.claim_id
                   WHERE claim.extraction_id=result.extraction_id ORDER BY link.id)
              AS link_payloads,
            ARRAY(SELECT json_build_object(
                     'id',link.id,'claimId',link.claim_id,
                     'evidenceItemId',link.evidence_item_id,
                     'm03SourceReferenceId',link.m03_source_reference_id,
                     'ordinal',link.ordinal,'relationship',link.relationship,
                     'recordFingerprint',link.record_fingerprint)::text
                   FROM ${schemaSql}.m04_claim_evidence_links link
                   JOIN ${schemaSql}.m04_claims claim ON claim.id=link.claim_id
                   WHERE claim.extraction_id=result.extraction_id ORDER BY link.id)
              AS link_relations,
            string_agg(chunks.chunk_bytes,''::bytea ORDER BY chunks.chunk_ordinal) AS bundle_payload,
            bool_and(encode(digest(chunks.chunk_bytes,'sha256'),'hex')=chunks.chunk_sha256)
              AND min(chunks.chunk_ordinal)=0
              AND max(chunks.chunk_ordinal)=bundle.canonical_payload_chunk_count-1
              AND count(*)=bundle.canonical_payload_chunk_count AS chunks_valid
     FROM ${schemaSql}.m04_binding_requests request
     JOIN ${schemaSql}.m04_binding_results result ON result.id=request.result_id
     JOIN ${schemaSql}.m04_completeness_snapshots completeness ON completeness.extraction_id=result.extraction_id
     JOIN ${schemaSql}.m03_extraction_bundle_chunks chunks ON chunks.extraction_id=result.extraction_id
     JOIN ${schemaSql}.m03_extraction_bundles bundle ON bundle.extraction_id=result.extraction_id
     WHERE ${predicate}
     GROUP BY request.id,result.id,completeness.id,bundle.extraction_id
     ORDER BY request.id COLLATE pg_catalog."C"`,
    [...values],
  );
  return result.rows;
}

export async function readAndVerifyM04AcceptedBindingClosureV1(
  client: PoolClient,
  schema: string,
  bindingId: string,
  expectedExtractionId: string,
  expectedBindingFingerprint: string,
  executeQuery: PredecessorQueryExecutorV1 = defaultQueryExecutor,
): Promise<AcceptedBindingReadResultV1> {
  if (
    !/^bnd_[a-f0-9]{64}$/u.test(bindingId) ||
    !/^ext_[a-f0-9]{64}$/u.test(expectedExtractionId) ||
    !/^[a-f0-9]{64}$/u.test(expectedBindingFingerprint)
  )
    return { kind: "NOT_FOUND" };
  const schemaSql = quoteSqlSchemaIdentifier(schema);
  const requestIds = (
    await executeQuery<{ id: string }>(
      client,
      `SELECT id FROM ${schemaSql}.m04_binding_requests WHERE binding_id=$1 ORDER BY id COLLATE pg_catalog."C"`,
      [bindingId],
    )
  ).rows;
  if (requestIds.length === 0) return { kind: "NOT_FOUND" };
  let snapshot: AcceptedBindingSnapshotV1 | undefined;
  let firstCanonical: string | undefined;
  for (const { id } of requestIds) {
    const rows = await lookupStoredBindingRowsV1(
      client,
      schema,
      "request.id=$1",
      [id],
      executeQuery,
    );
    if (rows.length !== 1)
      throw new PersistenceIntegrityError(
        "M05_M04_READ_ASSOCIATION_HIDDEN",
        "REQUEST_ASSOCIATION",
        id,
      );
    const [row] = rows;
    if (row === undefined)
      throw new PersistenceIntegrityError(
        "M05_M04_READ_ASSOCIATION_HIDDEN",
        "REQUEST_ASSOCIATION",
        id,
      );
    const association = validateStoredAssociation(row);
    const candidateSnapshot = snapshotFromStoredAssociation(association);
    const candidateCanonical = canonicalJsonM03(candidateSnapshot);
    if (firstCanonical !== undefined && candidateCanonical !== firstCanonical)
      throw new PersistenceIntegrityError(
        "M05_M04_READ_ALIAS_DIVERGENCE",
        "REQUEST_ASSOCIATION",
        null,
      );
    if (snapshot === undefined) {
      snapshot = candidateSnapshot;
      firstCanonical = candidateCanonical;
    }
  }
  if (snapshot === undefined) throw new PersistenceIntegrityError("M05_M04_READ_EMPTY");
  if (
    snapshot.bundle.extractionId !== expectedExtractionId ||
    snapshot.acceptedResultRecord.bindingId.slice(4) !== expectedBindingFingerprint
  ) {
    return { kind: "EXPECTED_BINDING_MISMATCH" };
  }
  return { kind: "FOUND", snapshot };
}

export interface SharedPredecessorFenceIdentityV1 {
  readonly functionOid: string;
  readonly definitionSha256: string;
  readonly sourceSha256: string;
}

export async function verifyAndAcquireSharedPredecessorFenceV1(
  client: PoolClient,
  schema: string,
  options?: {
    readonly expectedIdentity?: SharedPredecessorFenceIdentityV1;
    readonly executeQuery?: PredecessorQueryExecutorV1;
  },
): Promise<{
  readonly epoch: number;
  readonly identity: SharedPredecessorFenceIdentityV1;
}> {
  const schemaSql = quoteSqlSchemaIdentifier(schema);
  const executeQuery = options?.executeQuery ?? defaultQueryExecutor;
  const expectedFunctions = await expectedM04Functions(schema);
  const expected = expectedFunctions.get("m03_m04_lock_predecessor_shared");
  if (expected === undefined) {
    throw new PersistenceIntegrityError("M04_DATABASE_ROLE_AUTHORITY_DRIFT", "DATABASE", null);
  }
  const rows = (
    await executeQuery<{
      function_oid: string;
      definition_hash: string;
      source_hash: string;
      can_execute: boolean;
      security_definer: boolean;
      owner_matches_migration: boolean;
      settings: string[] | null;
      return_type: string;
      language: string;
      volatility: string;
      strict: boolean;
      parallel: string;
      leakproof: boolean;
      cost: number;
      rows: number;
      kind: string;
      returns_set: boolean;
      no_defaults: boolean;
      no_extra_arguments: boolean;
    }>(
      client,
      `SELECT p.oid::text function_oid,
              encode(pg_catalog.sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') definition_hash,
              encode(pg_catalog.sha256(convert_to(p.prosrc,'UTF8')),'hex') source_hash,
              has_function_privilege(current_user,p.oid,'EXECUTE') can_execute,
              p.prosecdef security_definer,
              p.proowner=(SELECT c.relowner FROM pg_class c
                WHERE c.relnamespace=n.oid AND c.relname='m04_binding_requests')
                owner_matches_migration,
              p.proconfig settings,pg_get_function_result(p.oid) return_type,
              l.lanname language,p.provolatile volatility,p.proisstrict strict,
              p.proparallel parallel,p.proleakproof leakproof,p.procost cost,
              p.prorows rows,p.prokind kind,p.proretset returns_set,
              p.pronargdefaults=0 AND p.proargdefaults IS NULL no_defaults,
              p.proallargtypes IS NULL AND p.proargmodes IS NULL no_extra_arguments
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid=p.pronamespace
         JOIN pg_language l ON l.oid=p.prolang
        WHERE n.nspname=$1
          AND p.proname='m03_m04_lock_predecessor_shared'
          AND oidvectortypes(p.proargtypes)=''
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
            WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')`,
      [schema],
    )
  ).rows;
  const fn = rows[0];
  const expectedSourceHash = sha256(expected.source);
  if (
    rows.length !== 1 ||
    fn === undefined ||
    !fn.can_execute ||
    !fn.owner_matches_migration ||
    !fn.security_definer ||
    fn.source_hash !== expectedSourceHash ||
    fn.return_type !== expected.returnType ||
    fn.language !== "plpgsql" ||
    fn.volatility !== expected.volatility ||
    fn.strict !== expected.strict ||
    fn.parallel !== "u" ||
    fn.leakproof ||
    fn.cost !== 100 ||
    fn.rows !== 0 ||
    fn.kind !== "f" ||
    fn.returns_set ||
    !fn.no_defaults ||
    !fn.no_extra_arguments ||
    fn.settings?.length !== 1 ||
    fn.settings[0] !== "search_path=pg_catalog"
  ) {
    throw new PersistenceIntegrityError("M04_DATABASE_ROLE_AUTHORITY_DRIFT", "DATABASE", null);
  }
  const identity: SharedPredecessorFenceIdentityV1 = {
    functionOid: fn.function_oid,
    definitionSha256: fn.definition_hash,
    sourceSha256: fn.source_hash,
  };
  if (
    options?.expectedIdentity !== undefined &&
    (options.expectedIdentity.functionOid !== identity.functionOid ||
      options.expectedIdentity.definitionSha256 !== identity.definitionSha256 ||
      options.expectedIdentity.sourceSha256 !== identity.sourceSha256)
  ) {
    throw new PersistenceIntegrityError("M04_DATABASE_ROLE_AUTHORITY_DRIFT", "DATABASE", null);
  }
  const locked = await executeQuery<{ epoch: string | null }>(
    client,
    `SELECT CASE
       WHEN to_regprocedure($1)::oid=$2::oid
        AND encode(pg_catalog.sha256(convert_to(pg_get_functiondef($2::oid),'UTF8')),'hex')=$3
       THEN ${schemaSql}.m03_m04_lock_predecessor_shared()
       ELSE NULL END AS epoch`,
    [
      `${schemaSql}.m03_m04_lock_predecessor_shared()`,
      identity.functionOid,
      identity.definitionSha256,
    ],
  );
  const rawEpoch = locked.rows[0]?.epoch;
  if (rawEpoch == null || !/^[0-9]+$/u.test(rawEpoch)) {
    throw new PersistenceIntegrityError("M04_DATABASE_ROLE_AUTHORITY_DRIFT", "DATABASE", null);
  }
  const epoch = Number(rawEpoch);
  if (!Number.isSafeInteger(epoch)) {
    throw new PersistenceIntegrityError("M04_DATABASE_ROLE_AUTHORITY_DRIFT", "DATABASE", null);
  }
  return { epoch, identity };
}

export interface PredecessorMismatchV1 {
  readonly subjectId: string;
  readonly expectedFingerprint: string;
  readonly actualFingerprint: string;
}

export type PredecessorFailureCategoryV1 =
  | "MISSING_ROW"
  | "HANDOFF_INVALID"
  | "JOB_INVALID"
  | "CANDIDATE_INVALID"
  | "REVIEW_STATE_BLOCKING"
  | "RESOURCE_OR_VERSION_INVALID"
  | "OBSERVATION_OR_LINK_INVALID"
  | "DECISION_INVALID"
  | "SNAPSHOT_OR_REVISION_INVALID"
  | "SOURCE_DOCUMENT_INVALID"
  | "OWNERSHIP_OR_ROOT_INVALID"
  | "PROJECTION_MISMATCH"
  | "FINGERPRINT_MISMATCH";

export type PredecessorReadResultV1 =
  | {
      readonly current: true;
      readonly resourceIdentityVersion: string;
      readonly resourceVersionIdentityVersion: string;
      readonly candidateGroupId: string;
    }
  | ({
      readonly current: false;
      readonly failureCategory?: PredecessorFailureCategoryV1;
    } & PredecessorMismatchV1);

export interface PredecessorClosureCheckInputV1 {
  readonly bundle: StructuredExtractionBundleV2;
  readonly expectedPredecessorState: ExpectedPredecessorStateV1;
}

const timestamp = (value: unknown): string => {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return new Date(value).toISOString();
  throw new PersistenceIntegrityError("M04_PREDECESSOR_TIMESTAMP_INVALID");
};

const mismatch = (
  subjectId: string,
  expected: unknown,
  actual: unknown,
  failureCategory?: PredecessorFailureCategoryV1,
): PredecessorReadResultV1 => ({
  current: false,
  subjectId,
  expectedFingerprint: fingerprintValue(expected),
  actualFingerprint: actual === undefined ? missingFingerprint : fingerprintValue(actual),
  ...(failureCategory === undefined ? {} : { failureCategory }),
});

export async function readAndVerifyM02PredecessorClosureV1(
  client: PoolClient,
  schema: string,
  input: PredecessorClosureCheckInputV1,
  executeQuery: PredecessorQueryExecutorV1 = defaultQueryExecutor,
): Promise<PredecessorReadResultV1> {
  const schemaSql = quoteSqlSchemaIdentifier(schema);
  const ids = input.bundle.m02;
  const sortable = (value: unknown): string => {
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value;
    return canonicalJsonM03(value);
  };
  const compare = (left: unknown, right: unknown): number =>
    Buffer.compare(Buffer.from(sortable(left), "utf8"), Buffer.from(sortable(right), "utf8"));
  const one = async (sql: string, id: string): Promise<Record<string, unknown> | undefined> =>
    (await executeQuery<Record<string, unknown>>(client, sql, [id])).rows[0];
  let eligibilityMismatch: PredecessorReadResultV1 | undefined;
  const markMismatch = (
    subjectId: string,
    expected: unknown,
    actual: unknown,
    failureCategory: PredecessorFailureCategoryV1,
  ): void => {
    eligibilityMismatch ??= mismatch(subjectId, expected, actual, failureCategory);
  };
  const markFingerprintMismatch = (
    subjectId: string,
    expectedFingerprint: string,
    actual: unknown,
    failureCategory: PredecessorFailureCategoryV1,
  ): void => {
    eligibilityMismatch ??= {
      current: false,
      subjectId,
      expectedFingerprint,
      actualFingerprint: fingerprintValue(actual),
      failureCategory,
    };
  };
  const present = (
    await executeQuery<Record<string, boolean>>(
      client,
      `SELECT
         EXISTS(SELECT 1 FROM ${schemaSql}.acquisition_jobs WHERE id=$1) "acquisitionJob",
         EXISTS(SELECT 1 FROM ${schemaSql}.m02_jobs WHERE id=$1) "m02Job",
         EXISTS(SELECT 1 FROM ${schemaSql}.m02_identity_handoff_markers WHERE id=$2) "handoff",
         EXISTS(SELECT 1 FROM ${schemaSql}.resource_candidates WHERE id=$3) "candidate",
         EXISTS(SELECT 1 FROM ${schemaSql}.resource_identities WHERE id=$4) "resourceIdentity",
         EXISTS(SELECT 1 FROM ${schemaSql}.resource_version_identities WHERE id=$5) "resourceVersionIdentity",
         EXISTS(SELECT 1 FROM ${schemaSql}.resource_source_links WHERE id=$6) "sourceLink",
         EXISTS(SELECT 1 FROM ${schemaSql}.source_repository_identities WHERE id=$7) "sourceRepository",
         EXISTS(SELECT 1 FROM ${schemaSql}.identity_decisions WHERE id=$8) "identityDecision",
         EXISTS(SELECT 1 FROM ${schemaSql}.m02_review_states WHERE id=$9) "candidateReviewState",
         EXISTS(SELECT 1 FROM ${schemaSql}.candidate_roots WHERE id=$10) "candidateRoot"`,
      [
        ids.controllingM02JobId,
        ids.handoffMarkerId,
        ids.resourceCandidateId,
        ids.resourceIdentityId,
        ids.resourceVersionIdentityId,
        ids.resourceSourceLinkId,
        ids.sourceRepositoryId,
        ids.identityDecisionId,
        ids.m02ReviewStateId,
        ids.candidateRootId,
      ],
    )
  ).rows[0];
  const requiredRows = [
    ["acquisitionJob", ids.controllingM02JobId],
    ["m02Job", ids.controllingM02JobId],
    ["handoff", ids.handoffMarkerId],
    ["candidate", ids.resourceCandidateId],
    ["resourceIdentity", ids.resourceIdentityId],
    ["resourceVersionIdentity", ids.resourceVersionIdentityId],
    ["sourceLink", ids.resourceSourceLinkId],
    ["sourceRepository", ids.sourceRepositoryId],
    ["identityDecision", ids.identityDecisionId],
    ["candidateReviewState", ids.m02ReviewStateId],
    ["candidateRoot", ids.candidateRootId],
  ] as const;
  for (const [key, subjectId] of requiredRows)
    if (present?.[key] !== true)
      return mismatch(subjectId, input.bundle.m02InputProjection[key], undefined, "MISSING_ROW");

  const handoff = await one(
    `SELECT id,resource_candidate_id,resource_identity_id,resource_version_identity_id,
            controlling_m02_job_id,source_snapshot_id,identity_decision_id,origin_type,
            logical_key,controlling_job_state,state,record_version::text
       FROM ${schemaSql}.m02_identity_handoff_markers WHERE id=$1`,
    ids.handoffMarkerId,
  );
  if (handoff === undefined)
    return mismatch(
      ids.handoffMarkerId,
      input.bundle.m02InputProjection.handoff,
      undefined,
      "MISSING_ROW",
    );
  if (
    handoff.state !== "ACTIVE" ||
    handoff.resource_candidate_id !== ids.resourceCandidateId ||
    handoff.resource_identity_id !== ids.resourceIdentityId ||
    handoff.resource_version_identity_id !== ids.resourceVersionIdentityId ||
    handoff.source_snapshot_id !== ids.sourceSnapshotId ||
    handoff.identity_decision_id !== ids.identityDecisionId ||
    handoff.controlling_job_state !== "CONTROLLING" ||
    handoff.id !== ids.handoffMarkerId
  )
    markMismatch(ids.handoffMarkerId, "EXACT_ACTIVE_HANDOFF_TUPLE", handoff, "HANDOFF_INVALID");

  const acquisitionJob = await one(
    `SELECT id,status,current_stage,source_snapshot_id,cancellation_requested,record_version::text
       FROM ${schemaSql}.acquisition_jobs WHERE id=$1`,
    ids.controllingM02JobId,
  );
  const m02Job = await one(
    `SELECT id,job_lineage_id,source_snapshot_id,operation_scope,current_stage,review_state,
            supersession_state,superseded_by_job_id,supersession_sequence::text,
            controlling_classification_decision_id,job_scope_key,input_fingerprint,
            classification_policy_version,identity_policy_version,analysis_policy_version,
            parser_profile_version,prompt_bundle_version,analysis_provider_adapter_id,
            analysis_model_id,analysis_methodology_version,replacement_reason_code,
            replacement_input_payload,replacement_input_fingerprint,replacement_source_job_id,
            replacement_source_operation_scope,replacement_requested_operation_scope,
            replacement_predecessor_job_ids,replacement_original_source_snapshot_id,
            replacement_source_snapshot_id,record_version::text
       FROM ${schemaSql}.m02_jobs WHERE id=$1`,
    ids.controllingM02JobId,
  );
  if (acquisitionJob === undefined)
    return mismatch(
      ids.controllingM02JobId,
      input.bundle.m02InputProjection.acquisitionJob,
      undefined,
      "MISSING_ROW",
    );
  if (m02Job === undefined)
    return mismatch(
      ids.controllingM02JobId,
      input.bundle.m02InputProjection.m02Job,
      undefined,
      "MISSING_ROW",
    );
  if (
    acquisitionJob.status !== "COMPLETED" ||
    acquisitionJob.cancellation_requested !== false ||
    m02Job.supersession_state !== "CONTROLLING" ||
    m02Job.current_stage !== "RESOLVING_IDENTITY" ||
    m02Job.review_state !== "RESOLVED" ||
    handoff.controlling_m02_job_id !== m02Job.id
  )
    markMismatch(
      ids.controllingM02JobId,
      "COMPLETED_CONTROLLING",
      {
        acquisitionStatus: acquisitionJob.status,
        cancellationRequested: acquisitionJob.cancellation_requested,
        m02SupersessionState: m02Job.supersession_state,
        handoffController: handoff.controlling_m02_job_id,
      },
      "JOB_INVALID",
    );

  const candidateRow = await one(
    `SELECT id,source_snapshot_id,candidate_root_id,candidate_root_fingerprint,
            candidate_content_fingerprint,reconciled_classification_run_id,
            classification_policy_version,identity_policy_version,identity_outcome,status,
            resource_identity_id,resource_version_identity_id,record_version::text
       FROM ${schemaSql}.resource_candidates WHERE id=$1`,
    ids.resourceCandidateId,
  );
  if (candidateRow === undefined)
    return mismatch(
      ids.resourceCandidateId,
      input.bundle.m02InputProjection.candidate,
      undefined,
      "MISSING_ROW",
    );
  if (candidateRow.status !== "IDENTITY_RESOLVED")
    markMismatch(
      ids.resourceCandidateId,
      "IDENTITY_RESOLVED",
      candidateRow.status,
      "CANDIDATE_INVALID",
    );
  if (
    candidateRow.source_snapshot_id !== ids.sourceSnapshotId ||
    candidateRow.candidate_root_id !== ids.candidateRootId ||
    candidateRow.candidate_content_fingerprint !== ids.candidateContentFingerprint ||
    candidateRow.resource_identity_id !== ids.resourceIdentityId ||
    candidateRow.resource_version_identity_id !== ids.resourceVersionIdentityId ||
    candidateRow.classification_policy_version !== m02Job.classification_policy_version ||
    candidateRow.identity_policy_version !== m02Job.identity_policy_version
  )
    markMismatch(
      ids.resourceCandidateId,
      "EXACT_RESOLVED_CANDIDATE_TUPLE",
      candidateRow,
      "CANDIDATE_INVALID",
    );

  const candidateRoot = await one(
    `SELECT id,group_id,classification_run_id,source_snapshot_id,normalized_root_path,
            candidate_root_fingerprint,candidate_content_fingerprint,state,record_version::text
       FROM ${schemaSql}.candidate_roots WHERE id=$1`,
    ids.candidateRootId,
  );
  if (candidateRoot === undefined)
    return mismatch(
      ids.candidateRootId,
      input.bundle.m02InputProjection.candidateRoot,
      undefined,
      "MISSING_ROW",
    );
  const reviewRows = (
    await executeQuery<Record<string, unknown>>(
      client,
      `SELECT id,group_id,resource_candidate_id,review_state,record_version::text,
              superseded_by_review_id
         FROM ${schemaSql}.m02_review_states
        WHERE resource_candidate_id=$1 OR group_id=$2`,
      [ids.resourceCandidateId, candidateRoot.group_id],
    )
  ).rows;
  const reviewProjection = reviewRows
    .map((row) => ({
      id: row.id,
      groupIdOrNull: row.group_id,
      resourceCandidateIdOrNull: row.resource_candidate_id,
      reviewState: row.review_state,
      recordVersion: row.record_version,
      supersededByReviewIdOrNull: row.superseded_by_review_id,
    }))
    .sort(
      (left, right) =>
        compare(left.resourceCandidateIdOrNull, right.resourceCandidateIdOrNull) ||
        compare(left.groupIdOrNull, right.groupIdOrNull) ||
        compare(left.id, right.id),
    );
  const currentReviews = reviewRows.filter(
    (row) => row.superseded_by_review_id === null && row.review_state !== "SUPERSEDED",
  );
  const selectedReview = currentReviews.filter(
    (row) =>
      row.id === ids.m02ReviewStateId &&
      row.resource_candidate_id === ids.resourceCandidateId &&
      ["NOT_REQUIRED", "RESOLVED"].includes(String(row.review_state)),
  );
  const candidateReviewRow = reviewRows.find((row) => row.id === ids.m02ReviewStateId);
  if (candidateReviewRow === undefined)
    return mismatch(
      ids.m02ReviewStateId,
      input.bundle.m02InputProjection.candidateReviewState,
      undefined,
      "MISSING_ROW",
    );
  const currentCandidateReviews = currentReviews.filter(
    (row) => row.resource_candidate_id === ids.resourceCandidateId,
  );
  const activeBlockingReview = currentReviews.some((row) =>
    [
      "CLASSIFICATION_REVIEW_REQUIRED",
      "IDENTITY_REVIEW_REQUIRED",
      "CLARIFICATION_REQUESTED",
    ].includes(String(row.review_state)),
  );
  if (
    selectedReview.length !== 1 &&
    currentCandidateReviews.length === 1 &&
    currentCandidateReviews[0]?.id === ids.m02ReviewStateId
  ) {
    const actualReview = reviewProjection.find((row) => row.id === ids.m02ReviewStateId);
    markMismatch(
      ids.m02ReviewStateId,
      input.bundle.m02InputProjection.candidateReviewState,
      actualReview,
      "REVIEW_STATE_BLOCKING",
    );
  }
  if (selectedReview.length !== 1 || currentCandidateReviews.length !== 1 || activeBlockingReview)
    markFingerprintMismatch(
      "m04_guard:review_state_set",
      input.expectedPredecessorState.fingerprintExpectations.reviewStateSet,
      reviewProjection,
      "REVIEW_STATE_BLOCKING",
    );

  const resource = await one(
    `SELECT id,resource_type,status,reliable_identity_token,reliable_token_evidence_id,
            guard_anchor_candidate_id,record_version::text
       FROM ${schemaSql}.resource_identities WHERE id=$1`,
    ids.resourceIdentityId,
  );
  const version = await one(
    `SELECT id,resource_identity_id,content_fingerprint,first_observed_source_snapshot_id,
            first_observed_candidate_root_id,first_observed_source_revision,observation_label,
            status,record_version::text
       FROM ${schemaSql}.resource_version_identities WHERE id=$1`,
    ids.resourceVersionIdentityId,
  );
  if (resource === undefined)
    return mismatch(
      ids.resourceIdentityId,
      input.bundle.m02InputProjection.resourceIdentity,
      undefined,
      "MISSING_ROW",
    );
  if (version === undefined)
    return mismatch(
      ids.resourceVersionIdentityId,
      input.bundle.m02InputProjection.resourceVersionIdentity,
      undefined,
      "MISSING_ROW",
    );
  if (
    resource.status !== "ACTIVE" ||
    version.status !== "IDENTITY_RESOLVED" ||
    version.resource_identity_id !== resource.id ||
    candidateRow.resource_identity_id !== resource.id ||
    candidateRow.resource_version_identity_id !== version.id ||
    version.content_fingerprint !== ids.candidateContentFingerprint ||
    version.first_observed_source_snapshot_id !== ids.firstObservedSourceSnapshotId ||
    version.first_observed_source_revision !== ids.firstObservedSourceRevision ||
    version.first_observed_candidate_root_id !== ids.candidateRootId
  )
    markMismatch(
      ids.resourceVersionIdentityId,
      "ACTIVE_IDENTITY_RESOLVED_TUPLE",
      {
        resourceStatus: resource.status,
        versionStatus: version.status,
        resourceId: version.resource_identity_id,
        contentFingerprint: version.content_fingerprint,
      },
      "RESOURCE_OR_VERSION_INVALID",
    );

  const observationRecord = await one(
    `SELECT id,resource_version_identity_id,source_snapshot_id,candidate_root_id,
            resource_source_link_id,source_repository_id,provider,provider_repository_id,
            normalized_root_path,immutable_revision,observed_at
       FROM ${schemaSql}.resource_version_observations WHERE id=$1`,
    ids.resourceVersionObservationId,
  );
  const observationMissing = observationRecord === undefined;
  const observation = observationRecord ?? {};
  const sourceRepository = await one(
    `SELECT id,provider,provider_repository_id,first_observed_source_snapshot_id,record_version::text
       FROM ${schemaSql}.source_repository_identities WHERE id=$1`,
    ids.sourceRepositoryId,
  );
  if (sourceRepository === undefined)
    return mismatch(
      ids.sourceRepositoryId,
      input.bundle.m02InputProjection.sourceRepository,
      undefined,
      "MISSING_ROW",
    );
  if (
    observation.resource_version_identity_id !== ids.resourceVersionIdentityId ||
    observation.source_snapshot_id !== ids.sourceSnapshotId ||
    observation.candidate_root_id !== ids.candidateRootId ||
    observation.resource_source_link_id !== ids.resourceSourceLinkId ||
    observation.source_repository_id !== ids.sourceRepositoryId ||
    observation.provider !== sourceRepository.provider ||
    observation.provider_repository_id !== sourceRepository.provider_repository_id ||
    observation.immutable_revision !== ids.sourceRevision
  )
    markMismatch(
      ids.resourceVersionObservationId,
      "EXACT_OBSERVATION_TUPLE",
      observation,
      "OBSERVATION_OR_LINK_INVALID",
    );

  const sourceLink = await one(
    `SELECT id,source_repository_id,normalized_root_path,target_resource_version_id,
            relationship,decision_id,state,record_version::text
       FROM ${schemaSql}.resource_source_links WHERE id=$1`,
    ids.resourceSourceLinkId,
  );
  if (sourceLink === undefined)
    return mismatch(
      ids.resourceSourceLinkId,
      input.bundle.m02InputProjection.sourceLink,
      undefined,
      "MISSING_ROW",
    );
  if (
    sourceLink.state !== "ACTIVE" ||
    sourceLink.source_repository_id !== ids.sourceRepositoryId ||
    sourceLink.target_resource_version_id !== ids.resourceVersionIdentityId ||
    sourceLink.normalized_root_path !== observation.normalized_root_path
  )
    markMismatch(
      ids.resourceSourceLinkId,
      "ACTIVE_EXACT_SOURCE_LINK",
      sourceLink,
      "OBSERVATION_OR_LINK_INVALID",
    );

  const decision = await one(
    `SELECT id,resource_candidate_id,outcome,matched_tier,confidence,identity_policy_version,
            decision_source,state,record_version::text
       FROM ${schemaSql}.identity_decisions WHERE id=$1`,
    ids.identityDecisionId,
  );
  if (decision === undefined)
    return mismatch(
      ids.identityDecisionId,
      input.bundle.m02InputProjection.identityDecision,
      undefined,
      "MISSING_ROW",
    );
  if (
    decision.state !== "ACTIVE" ||
    decision.resource_candidate_id !== ids.resourceCandidateId ||
    decision.outcome !== candidateRow.identity_outcome ||
    decision.identity_policy_version !== candidateRow.identity_policy_version ||
    handoff.identity_decision_id !== decision.id ||
    sourceLink.decision_id !== decision.id
  )
    markMismatch(
      ids.identityDecisionId,
      "CONTROLLING_IDENTITY_DECISION",
      decision,
      "DECISION_INVALID",
    );

  const snapshotRecord = await one(
    `SELECT id,identity_key,provider,provider_repository_id,immutable_revision,
            acquisition_policy_version,acquired_at
       FROM ${schemaSql}.source_snapshots WHERE id=$1`,
    ids.sourceSnapshotId,
  );
  const acquisitionResultRecord = await one(
    `SELECT job_id,source_snapshot_id,result,created_at
       FROM ${schemaSql}.acquisition_results WHERE job_id=$1`,
    ids.controllingM02JobId,
  );
  const snapshotMissing = snapshotRecord === undefined;
  const acquisitionResultMissing = acquisitionResultRecord === undefined;
  const snapshot = snapshotRecord ?? {};
  const acquisitionResult = acquisitionResultRecord ?? { result: {} };
  if (
    acquisitionResult.source_snapshot_id !== snapshot.id ||
    acquisitionJob.source_snapshot_id !== snapshot.id ||
    m02Job.source_snapshot_id !== snapshot.id ||
    candidateRow.source_snapshot_id !== snapshot.id ||
    candidateRoot.source_snapshot_id !== snapshot.id ||
    handoff.source_snapshot_id !== snapshot.id
  )
    markMismatch(
      ids.sourceSnapshotId,
      "EXACT_SNAPSHOT_LINEAGE",
      snapshot,
      "SNAPSHOT_OR_REVISION_INVALID",
    );
  if (sourceRepository.provider_repository_id !== snapshot.provider_repository_id)
    markMismatch(
      ids.sourceRepositoryId,
      "EXACT_SOURCE_REPOSITORY_TUPLE",
      sourceRepository,
      "SNAPSHOT_OR_REVISION_INVALID",
    );
  if (
    snapshot.immutable_revision !== ids.sourceRevision ||
    observation.immutable_revision !== ids.sourceRevision
  )
    markMismatch(
      ids.sourceSnapshotId,
      ids.sourceRevision,
      snapshot.immutable_revision,
      "SNAPSHOT_OR_REVISION_INVALID",
    );

  const consumedDocuments = input.bundle.sourceReferences.filter(
    (reference) => reference.kind === "DOCUMENT",
  );
  for (const reference of consumedDocuments) {
    const entry = await one(
      `SELECT id,source_snapshot_id,original_path,normalized_path,entry_kind,byte_length,
              disposition,reason_codes,content_fingerprint
         FROM ${schemaSql}.m01_source_entries WHERE id=$1`,
      reference.sourceEntryId,
    );
    if (entry === undefined)
      return mismatch(
        reference.sourceEntryId,
        "EXACT_CONSUMED_SOURCE_ENTRY",
        undefined,
        "SOURCE_DOCUMENT_INVALID",
      );
    if (
      entry.id !== reference.sourceEntryId ||
      entry.source_snapshot_id !== reference.sourceSnapshotId ||
      !["ACQUIRED", "SELECTED"].includes(String(entry.disposition)) ||
      entry.entry_kind !== "file" ||
      typeof entry.normalized_path !== "string" ||
      entry.normalized_path.length === 0 ||
      Number(entry.byte_length) < 0 ||
      !Array.isArray(entry.reason_codes) ||
      entry.content_fingerprint !== reference.contentHash
    )
      markMismatch(
        reference.sourceEntryId,
        "EXACT_CONSUMED_SOURCE_ENTRY",
        entry,
        "SOURCE_DOCUMENT_INVALID",
      );
    const document = await one(
      `SELECT id,source_snapshot_id,source_entry_id,document_type,encoding,line_count,
              content_fingerprint
         FROM ${schemaSql}.m01_source_documents WHERE id=$1`,
      reference.sourceDocumentId,
    );
    if (document === undefined)
      return mismatch(
        reference.sourceDocumentId,
        "EXACT_CONSUMED_SOURCE_DOCUMENT",
        undefined,
        "SOURCE_DOCUMENT_INVALID",
      );
    if (
      document.id !== reference.sourceDocumentId ||
      document.source_snapshot_id !== reference.sourceSnapshotId ||
      document.source_entry_id !== reference.sourceEntryId ||
      document.document_type !== "UTF8_TEXT" ||
      String(document.encoding).toLowerCase() !== "utf-8" ||
      Number(document.line_count) < 0 ||
      document.content_fingerprint !== reference.contentHash
    )
      markMismatch(
        reference.sourceDocumentId,
        "EXACT_CONSUMED_SOURCE_DOCUMENT",
        document,
        "SOURCE_DOCUMENT_INVALID",
      );
    const locator = reference.locator;
    if (
      locator.type !== "SENSITIVE_LOCATOR" &&
      "path" in locator &&
      locator.path !== entry.normalized_path
    )
      markMismatch(
        reference.sourceEntryId,
        locator.path,
        entry.normalized_path,
        "SOURCE_DOCUMENT_INVALID",
      );
  }

  const ownershipRows = (
    await executeQuery<Record<string, unknown>>(
      client,
      `SELECT id,candidate_root_id,source_snapshot_id,source_entry_id,ownership
         FROM ${schemaSql}.candidate_root_ownership
        WHERE candidate_root_id=$1 AND source_snapshot_id=$2`,
      [ids.candidateRootId, ids.sourceSnapshotId],
    )
  ).rows;
  const rootOrderRows = (
    await executeQuery<Record<string, unknown>>(
      client,
      `SELECT id,group_id,classification_run_id,candidate_root_id,source_snapshot_id,root_ordinal
         FROM ${schemaSql}.repository_candidate_root_order
        WHERE group_id=$1 AND classification_run_id=$2 AND source_snapshot_id=$3`,
      [candidateRoot.group_id, candidateRoot.classification_run_id, ids.sourceSnapshotId],
    )
  ).rows;
  const ownershipProjection = {
    ownershipRows: ownershipRows
      .map((row) => ({
        id: row.id,
        candidateRootId: row.candidate_root_id,
        sourceSnapshotId: row.source_snapshot_id,
        sourceEntryId: row.source_entry_id,
        ownership: row.ownership,
      }))
      .sort(
        (left, right) =>
          compare(left.candidateRootId, right.candidateRootId) ||
          compare(left.sourceEntryId, right.sourceEntryId) ||
          compare(left.id, right.id),
      ),
    rootOrderRows: rootOrderRows
      .map((row) => ({
        id: row.id,
        groupId: row.group_id,
        classificationRunId: row.classification_run_id,
        candidateRootId: row.candidate_root_id,
        sourceSnapshotId: row.source_snapshot_id,
        rootOrdinal: Number(row.root_ordinal),
      }))
      .sort(
        (left, right) =>
          compare(left.groupId, right.groupId) ||
          left.rootOrdinal - right.rootOrdinal ||
          compare(left.candidateRootId, right.candidateRootId) ||
          compare(left.id, right.id),
      ),
  };
  if (
    candidateRoot.state !== "ACTIVE" ||
    candidateRow.reconciled_classification_run_id !== candidateRoot.classification_run_id ||
    candidateRoot.normalized_root_path !== observation.normalized_root_path ||
    candidateRoot.candidate_root_fingerprint !== candidateRow.candidate_root_fingerprint ||
    candidateRoot.candidate_content_fingerprint !== ids.candidateContentFingerprint
  )
    markMismatch(
      ids.candidateRootId,
      "EXACT_ACTIVE_CANDIDATE_ROOT",
      candidateRoot,
      "OWNERSHIP_OR_ROOT_INVALID",
    );
  if (ownershipRows.length === 0 || rootOrderRows.length === 0)
    markFingerprintMismatch(
      "m04_guard:ownership_topology",
      input.expectedPredecessorState.fingerprintExpectations.ownershipTopology,
      ownershipProjection,
      "OWNERSHIP_OR_ROOT_INVALID",
    );

  const expected = input.expectedPredecessorState;
  const snapshotProjection = snapshotMissing
    ? { schemaVersion: "M04_MISSING_VALUE_V1" }
    : {
        id: snapshot.id,
        identityKey: snapshot.identity_key,
        provider: snapshot.provider,
        providerRepositoryId: snapshot.provider_repository_id,
        immutableRevision: snapshot.immutable_revision,
        acquisitionPolicyVersion: snapshot.acquisition_policy_version,
        acquiredAt: timestamp(snapshot.acquired_at),
      };
  const acquisitionResultProjection = acquisitionResultMissing
    ? { schemaVersion: "M04_MISSING_VALUE_V1" }
    : {
        jobId: acquisitionResult.job_id,
        sourceSnapshotId: acquisitionResult.source_snapshot_id,
        result: acquisitionResult.result,
        createdAt: timestamp(acquisitionResult.created_at),
      };
  const observationProjection = observationMissing
    ? { schemaVersion: "M04_MISSING_VALUE_V1" }
    : {
        id: observation.id,
        resourceVersionIdentityId: observation.resource_version_identity_id,
        sourceSnapshotId: observation.source_snapshot_id,
        candidateRootId: observation.candidate_root_id,
        resourceSourceLinkId: observation.resource_source_link_id,
        sourceRepositoryId: observation.source_repository_id,
        provider: observation.provider,
        providerRepositoryId: observation.provider_repository_id,
        normalizedRootPath: observation.normalized_root_path,
        immutableRevision: observation.immutable_revision,
        observedAt: timestamp(observation.observed_at),
      };
  const result = acquisitionResult.result as Record<string, unknown>;
  const providerProjection = {
    repositoryMetadata: result.repositoryMetadata,
    releaseSignals: result.releaseSignals,
    licenseSignals: result.licenseSignals,
    forkSignals: result.forkSignals,
  };
  const fingerprintChecks: readonly [string, unknown, string][] = [
    [ids.sourceSnapshotId, snapshotProjection, expected.fingerprintExpectations.sourceSnapshot],
    [
      ids.controllingM02JobId,
      acquisitionResultProjection,
      expected.fingerprintExpectations.acquisitionResult,
    ],
    [
      ids.resourceVersionObservationId,
      observationProjection,
      expected.fingerprintExpectations.resourceVersionObservation,
    ],
    [
      "m04_guard:ownership_topology",
      ownershipProjection,
      expected.fingerprintExpectations.ownershipTopology,
    ],
    [
      "m04_guard:review_state_set",
      reviewProjection,
      expected.fingerprintExpectations.reviewStateSet,
    ],
    [
      "m04_guard:provider_metadata",
      providerProjection,
      expected.fingerprintExpectations.providerMetadata,
    ],
  ];
  const replacement =
    m02Job.replacement_reason_code === null
      ? {
          kind: "ORIGINAL" as const,
          reasonCodeOrNull: null,
          inputPayloadOrNull: null,
          inputFingerprintOrNull: null,
          sourceJobIdOrNull: null,
          sourceOperationScopeOrNull: null,
          requestedOperationScopeOrNull: null,
          predecessorJobIds: [] as const,
          originalSourceSnapshotIdOrNull: null,
          replacementSourceSnapshotIdOrNull: null,
        }
      : {
          kind: "REPLACEMENT" as const,
          reasonCode: m02Job.replacement_reason_code,
          inputPayloadOrNull: {
            byteLength: (m02Job.replacement_input_payload as Buffer).byteLength,
            base64: (m02Job.replacement_input_payload as Buffer).toString("base64"),
          },
          inputFingerprintOrNull: m02Job.replacement_input_fingerprint,
          sourceJobIdOrNull: m02Job.replacement_source_job_id,
          sourceOperationScopeOrNull: m02Job.replacement_source_operation_scope,
          requestedOperationScopeOrNull: m02Job.replacement_requested_operation_scope,
          predecessorJobIds: m02Job.replacement_predecessor_job_ids,
          originalSourceSnapshotIdOrNull: m02Job.replacement_original_source_snapshot_id,
          replacementSourceSnapshotIdOrNull: m02Job.replacement_source_snapshot_id,
        };
  const currentProjectionValue = {
    handoff: {
      id: handoff.id,
      resourceCandidateId: handoff.resource_candidate_id,
      resourceIdentityId: handoff.resource_identity_id,
      resourceVersionIdentityId: handoff.resource_version_identity_id,
      controllingM02JobId: handoff.controlling_m02_job_id,
      sourceSnapshotId: handoff.source_snapshot_id,
      identityDecisionId: handoff.identity_decision_id,
      originType: handoff.origin_type,
      logicalKey: handoff.logical_key,
      state: handoff.state,
      recordVersion: handoff.record_version,
    },
    acquisitionJob: {
      id: acquisitionJob.id,
      status: acquisitionJob.status,
      currentStage: acquisitionJob.current_stage,
      sourceSnapshotId: acquisitionJob.source_snapshot_id,
      cancellationRequested: acquisitionJob.cancellation_requested,
      recordVersion: acquisitionJob.record_version,
    },
    m02Job: {
      id: m02Job.id,
      jobLineageId: m02Job.job_lineage_id,
      sourceSnapshotId: m02Job.source_snapshot_id,
      operationScope: m02Job.operation_scope,
      currentStage: m02Job.current_stage,
      reviewState: m02Job.review_state,
      supersessionState: m02Job.supersession_state,
      supersededByJobIdOrNull: m02Job.superseded_by_job_id,
      supersessionSequence: m02Job.supersession_sequence,
      controllingClassificationDecisionIdOrNull: m02Job.controlling_classification_decision_id,
      jobScopeKey: m02Job.job_scope_key,
      inputFingerprint: m02Job.input_fingerprint,
      classificationPolicyVersion: m02Job.classification_policy_version,
      identityPolicyVersion: m02Job.identity_policy_version,
      analysisPolicyVersion: m02Job.analysis_policy_version,
      parserProfileVersion: m02Job.parser_profile_version,
      promptBundleVersion: m02Job.prompt_bundle_version,
      analysisProviderAdapterIdOrNull: m02Job.analysis_provider_adapter_id,
      analysisModelIdOrNull: m02Job.analysis_model_id,
      analysisMethodologyVersionOrNull: m02Job.analysis_methodology_version,
      recordVersion: m02Job.record_version,
      replacement,
    },
    candidate: {
      id: candidateRow.id,
      sourceSnapshotId: candidateRow.source_snapshot_id,
      candidateRootId: candidateRow.candidate_root_id,
      candidateRootFingerprint: candidateRow.candidate_root_fingerprint,
      candidateContentFingerprint: candidateRow.candidate_content_fingerprint,
      reconciledClassificationRunId: candidateRow.reconciled_classification_run_id,
      classificationPolicyVersion: candidateRow.classification_policy_version,
      identityPolicyVersion: candidateRow.identity_policy_version,
      identityOutcome: candidateRow.identity_outcome,
      status: candidateRow.status,
      resourceIdentityId: candidateRow.resource_identity_id,
      resourceVersionIdentityId: candidateRow.resource_version_identity_id,
      recordVersion: candidateRow.record_version,
    },
    resourceIdentity: {
      id: resource.id,
      resourceType: resource.resource_type,
      status: resource.status,
      reliableIdentityTokenOrNull: resource.reliable_identity_token,
      reliableTokenEvidenceIdOrNull: resource.reliable_token_evidence_id,
      guardAnchorCandidateId: resource.guard_anchor_candidate_id,
      recordVersion: resource.record_version,
    },
    resourceVersionIdentity: {
      id: version.id,
      resourceIdentityId: version.resource_identity_id,
      contentFingerprint: version.content_fingerprint,
      firstObservedSourceSnapshotId: version.first_observed_source_snapshot_id,
      firstObservedCandidateRootId: version.first_observed_candidate_root_id,
      firstObservedSourceRevision: version.first_observed_source_revision,
      observationLabel: version.observation_label,
      status: version.status,
      recordVersion: version.record_version,
    },
    observation: {
      id: observation.id,
      resourceVersionIdentityId: observation.resource_version_identity_id,
      sourceSnapshotId: observation.source_snapshot_id,
      candidateRootId: observation.candidate_root_id,
      resourceSourceLinkId: observation.resource_source_link_id,
      sourceRepositoryId: observation.source_repository_id,
      provider: observation.provider,
      providerRepositoryId: observation.provider_repository_id,
      normalizedRootPath: observation.normalized_root_path,
      immutableRevision: observation.immutable_revision,
      observedAt: observationMissing ? undefined : timestamp(observation.observed_at),
    },
    sourceLink: {
      id: sourceLink.id,
      sourceRepositoryId: sourceLink.source_repository_id,
      normalizedRootPath: sourceLink.normalized_root_path,
      targetResourceVersionId: sourceLink.target_resource_version_id,
      relationship: sourceLink.relationship,
      decisionId: sourceLink.decision_id,
      state: sourceLink.state,
      recordVersion: sourceLink.record_version,
    },
    sourceRepository: {
      id: sourceRepository.id,
      provider: sourceRepository.provider,
      providerRepositoryId: sourceRepository.provider_repository_id,
      firstObservedSourceSnapshotId: sourceRepository.first_observed_source_snapshot_id,
      recordVersion: sourceRepository.record_version,
    },
    identityDecision: {
      id: decision.id,
      resourceCandidateId: decision.resource_candidate_id,
      outcome: decision.outcome,
      matchedTierOrNull: decision.matched_tier,
      confidenceOrNull: decision.confidence === null ? null : Number(decision.confidence),
      identityPolicyVersion: decision.identity_policy_version,
      decisionSource: decision.decision_source,
      state: decision.state,
      recordVersion: decision.record_version,
    },
    candidateReviewState: {
      id: candidateReviewRow.id,
      groupIdOrNull: candidateReviewRow.group_id,
      resourceCandidateId: candidateReviewRow.resource_candidate_id,
      reviewState: candidateReviewRow.review_state,
      supersededByReviewIdOrNull: candidateReviewRow.superseded_by_review_id,
      recordVersion: candidateReviewRow.record_version,
    },
    candidateRoot: {
      id: candidateRoot.id,
      groupId: candidateRoot.group_id,
      classificationRunId: candidateRoot.classification_run_id,
      sourceSnapshotId: candidateRoot.source_snapshot_id,
      normalizedRootPath: candidateRoot.normalized_root_path,
      candidateRootFingerprint: candidateRoot.candidate_root_fingerprint,
      candidateContentFingerprint: candidateRoot.candidate_content_fingerprint,
      state: candidateRoot.state,
      recordVersion: candidateRoot.record_version,
    },
  };
  const currentProjection = M03M02InputProjectionV1Schema.safeParse(currentProjectionValue);
  const expectedProjection = input.bundle.m02InputProjection;
  const rowOrder = [
    [ids.controllingM02JobId, "acquisitionJob"],
    [ids.controllingM02JobId, "m02Job"],
    [ids.handoffMarkerId, "handoff"],
    [ids.resourceCandidateId, "candidate"],
    [ids.resourceIdentityId, "resourceIdentity"],
    [ids.resourceVersionIdentityId, "resourceVersionIdentity"],
    [ids.resourceSourceLinkId, "sourceLink"],
    [ids.sourceRepositoryId, "sourceRepository"],
    [ids.identityDecisionId, "identityDecision"],
    [ids.m02ReviewStateId, "candidateReviewState"],
    [ids.candidateRootId, "candidateRoot"],
  ] as const;
  for (const [subjectId, key] of rowOrder) {
    const expectedRow = expectedProjection[key];
    const actualRow = currentProjection.success
      ? currentProjection.data[key]
      : currentProjectionValue[key];
    if (canonicalJsonM03(expectedRow) !== canonicalJsonM03(actualRow))
      return mismatch(subjectId, expectedRow, actualRow, "PROJECTION_MISMATCH");
  }
  for (const [subjectId, projection, expectedFingerprint] of fingerprintChecks) {
    const actualFingerprint = fingerprintValue(projection);
    if (actualFingerprint !== expectedFingerprint)
      return {
        current: false,
        subjectId,
        expectedFingerprint,
        actualFingerprint,
        failureCategory: "FINGERPRINT_MISMATCH",
      };
  }
  if (eligibilityMismatch !== undefined) return eligibilityMismatch;
  if (!currentProjection.success)
    throw new PersistenceIntegrityError("M04_PREDECESSOR_PROJECTION_INVALID", "DATABASE", null);
  return {
    current: true,
    resourceIdentityVersion: String(resource.record_version),
    resourceVersionIdentityVersion: String(version.record_version),
    candidateGroupId: String(candidateRoot.group_id),
  };
}

export interface M02DispositionCheckResultV1 {
  readonly hasUnresolvedDuplicate: boolean;
  readonly hasConflictingDuplicateTarget: boolean;
  readonly hasConflictingForkOrMirrorDisposition: boolean;
  readonly duplicateCandidates: readonly {
    readonly id: string;
    readonly resourceCandidateId: string;
    readonly targetResourceVersionId: string;
    readonly status: string;
    readonly decisionId: string;
    readonly recordVersion: string;
  }[];
  readonly forkRelationships: readonly {
    readonly id: string;
    readonly forkResourceVersionId: string;
    readonly originResourceVersionId: string;
    readonly state: string;
    readonly decisionId: string;
    readonly recordVersion: string;
  }[];
  readonly sourceRepositoryRelationships: readonly {
    readonly id: string;
    readonly mirrorSourceRepositoryId: string;
    readonly originSourceRepositoryId: string;
    readonly state: string;
    readonly targetResourceVersionId: string;
    readonly deliverySourceLinkId: string;
    readonly decisionId: string;
    readonly recordVersion: string;
  }[];
}

export async function readAndCheckM02RelationshipDispositionsV1(
  client: PoolClient,
  schema: string,
  ids: {
    readonly resourceCandidateId: string;
    readonly resourceVersionIdentityId: string;
    readonly sourceRepositoryId: string;
    readonly resourceSourceLinkId: string;
    readonly identityDecisionId: string;
    readonly expectedIdentityOutcome: string;
  },
  executeQuery: PredecessorQueryExecutorV1 = defaultQueryExecutor,
): Promise<M02DispositionCheckResultV1> {
  const schemaSql = quoteSqlSchemaIdentifier(schema);
  const duplicateRows = (
    await executeQuery<{
      id: string;
      resource_candidate_id: string;
      target_resource_version_id: string;
      status: string;
      decision_id: string;
      record_version: string;
    }>(
      client,
      `SELECT id,resource_candidate_id,target_resource_version_id,status,decision_id,record_version::text
         FROM ${schemaSql}.duplicate_candidates
        WHERE resource_candidate_id=$1 OR target_resource_version_id=$2
        ORDER BY id COLLATE pg_catalog."C"`,
      [ids.resourceCandidateId, ids.resourceVersionIdentityId],
    )
  ).rows;
  const forkRows = (
    await executeQuery<{
      id: string;
      fork_resource_version_id: string;
      origin_resource_version_id: string;
      state: string;
      decision_id: string;
      record_version: string;
    }>(
      client,
      `SELECT id,fork_resource_version_id,origin_resource_version_id,state,decision_id,record_version::text
         FROM ${schemaSql}.fork_relationships
        WHERE fork_resource_version_id=$1 OR origin_resource_version_id=$1
        ORDER BY id COLLATE pg_catalog."C"`,
      [ids.resourceVersionIdentityId],
    )
  ).rows;
  const mirrorRows = (
    await executeQuery<{
      id: string;
      mirror_source_repository_id: string;
      origin_source_repository_id: string;
      state: string;
      target_resource_version_id: string;
      delivery_source_link_id: string;
      decision_id: string;
      record_version: string;
    }>(
      client,
      `SELECT id,mirror_source_repository_id,origin_source_repository_id,state,
              target_resource_version_id,delivery_source_link_id,decision_id,record_version::text
         FROM ${schemaSql}.source_repository_relationships
        WHERE target_resource_version_id=$1
           OR mirror_source_repository_id=$2
           OR origin_source_repository_id=$2
        ORDER BY id COLLATE pg_catalog."C"`,
      [ids.resourceVersionIdentityId, ids.sourceRepositoryId],
    )
  ).rows;

  const hasUnresolvedDuplicate =
    ids.expectedIdentityOutcome === "POSSIBLE_DUPLICATE" ||
    duplicateRows.some((row) => row.status === "PROPOSED");
  const hasConflictingDuplicateTarget = duplicateRows.some(
    (row) =>
      row.resource_candidate_id === ids.resourceCandidateId &&
      row.status === "CONFIRMED" &&
      row.target_resource_version_id !== ids.resourceVersionIdentityId,
  );
  const hasConflictingFork = forkRows.some(
    (row) =>
      row.state === "ACTIVE" &&
      row.fork_resource_version_id === ids.resourceVersionIdentityId &&
      (ids.expectedIdentityOutcome !== "FORK_OF_EXISTING_RESOURCE" ||
        row.decision_id !== ids.identityDecisionId),
  );
  const hasConflictingMirror = mirrorRows.some(
    (row) =>
      row.state === "ACTIVE" &&
      row.mirror_source_repository_id === ids.sourceRepositoryId &&
      ((row.target_resource_version_id === ids.resourceVersionIdentityId &&
        (ids.expectedIdentityOutcome !== "MIRROR" ||
          row.delivery_source_link_id !== ids.resourceSourceLinkId ||
          row.decision_id !== ids.identityDecisionId)) ||
        (row.target_resource_version_id !== ids.resourceVersionIdentityId &&
          row.delivery_source_link_id === ids.resourceSourceLinkId)),
  );
  const hasConflictingForkOrMirrorDisposition =
    ids.expectedIdentityOutcome === "AMBIGUOUS_IDENTITY" ||
    hasConflictingFork ||
    hasConflictingMirror;

  return {
    hasUnresolvedDuplicate,
    hasConflictingDuplicateTarget,
    hasConflictingForkOrMirrorDisposition,
    duplicateCandidates: duplicateRows.map((row) => ({
      id: row.id,
      resourceCandidateId: row.resource_candidate_id,
      targetResourceVersionId: row.target_resource_version_id,
      status: row.status,
      decisionId: row.decision_id,
      recordVersion: row.record_version,
    })),
    forkRelationships: forkRows.map((row) => ({
      id: row.id,
      forkResourceVersionId: row.fork_resource_version_id,
      originResourceVersionId: row.origin_resource_version_id,
      state: row.state,
      decisionId: row.decision_id,
      recordVersion: row.record_version,
    })),
    sourceRepositoryRelationships: mirrorRows.map((row) => ({
      id: row.id,
      mirrorSourceRepositoryId: row.mirror_source_repository_id,
      originSourceRepositoryId: row.origin_source_repository_id,
      state: row.state,
      targetResourceVersionId: row.target_resource_version_id,
      deliverySourceLinkId: row.delivery_source_link_id,
      decisionId: row.decision_id,
      recordVersion: row.record_version,
    })),
  };
}
