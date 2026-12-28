import { createHash } from "node:crypto";

import {
  M05HistoricalDraftClosureV1Schema,
  canonicalJsonM03,
  computeM05HistoricalDraftClosureRecordFingerprint,
  fingerprintM05,
  type AcceptedBindingSnapshotV1,
  type DraftRevisionV1,
  type GenerateDraftRequestV1,
  type HistoricalDraftClosureReadPortV1,
  type HistoricalDraftClosureReadResultV1,
  type M05HistoricalDraftClosureV1,
  type M05InputManifestV1,
  type M05PolicyArtifactsV1,
} from "@ai-ark/contracts";
import {
  m03LogicalProjection,
  projectEvidenceBinding,
  recomputeM03OutputFingerprint,
} from "@ai-ark/evidence";

import {
  InMemoryDraftPersistenceV1,
  validateAcceptedBindingSnapshotV1,
  validateDraftPersistenceCandidateV1,
  type DraftPersistenceCandidateV1,
  type DraftPersistencePortV1,
} from "./index.js";

const M05_INPUT_CHUNK_BYTES = 65_536;
const M05_INPUT_MAX_BYTES = 268_435_456;

const sha256Hex = (value: Uint8Array): string => createHash("sha256").update(value).digest("hex");

const canonicalBytes = (value: unknown): Buffer => Buffer.from(canonicalJsonM03(value), "utf8");

const canonicalBytesEqual = (left: unknown, right: unknown): boolean =>
  canonicalBytes(left).equals(canonicalBytes(right));

function omitKey<T extends Record<string, unknown>, K extends keyof T>(
  value: T,
  key: K,
): Omit<T, K> {
  return Object.fromEntries(Object.entries(value).filter(([entryKey]) => entryKey !== key)) as Omit<
    T,
    K
  >;
}

function computePolicyFingerprint(policy: M05PolicyArtifactsV1): string {
  const promptArtifactSha256 = sha256Hex(Buffer.from(policy.promptUtf8Hex, "hex"));
  const atomTemplateArtifactSha256 = sha256Hex(Buffer.from(policy.atomTemplateUtf8Hex, "hex"));
  const providerConfigFingerprintOrNull =
    policy.providerConfigOrNull === null ? null : fingerprintM05(policy.providerConfigOrNull);
  return fingerprintM05({
    policyVersion: policy.policyVersion,
    methodologyVersion: policy.methodologyVersion,
    promptBundleVersion: policy.promptBundleVersion,
    promptArtifactSha256,
    atomTemplateArtifactSha256,
    providerConfigFingerprintOrNull,
  });
}

function buildChunkManifest(
  canonicalInputBytes: Buffer,
  inputFingerprint: string,
  sourceFingerprint: string,
  policyFingerprint: string,
): M05InputManifestV1 {
  const chunkCount = Math.ceil(canonicalInputBytes.byteLength / M05_INPUT_CHUNK_BYTES);
  const chunkHashes: string[] = [];
  for (let ordinal = 0; ordinal < chunkCount; ordinal += 1) {
    const start = ordinal * M05_INPUT_CHUNK_BYTES;
    const end = Math.min(canonicalInputBytes.byteLength, start + M05_INPUT_CHUNK_BYTES);
    chunkHashes.push(sha256Hex(canonicalInputBytes.subarray(start, end)));
  }
  return {
    schemaVersion: "M05_INPUT_MANIFEST_V1",
    byteLength: canonicalInputBytes.byteLength,
    chunkCount,
    payloadSha256: sha256Hex(canonicalInputBytes),
    chunkHashes,
    inputFingerprint,
    sourceFingerprint,
    policyFingerprint,
  };
}

function verifyUniqueCanonicalRecords<
  T extends { readonly id: string; readonly recordFingerprint: string },
>(actual: readonly T[], expected: readonly T[]): boolean {
  if (actual.length !== expected.length) return false;
  const bytesById = new Map<string, Buffer>();
  const bytesByFingerprint = new Map<string, Buffer>();
  for (let index = 0; index < actual.length; index += 1) {
    const actualRecord = actual[index];
    const expectedRecord = expected[index];
    if (actualRecord === undefined || expectedRecord === undefined) return false;
    const actualBytes = canonicalBytes(actualRecord);
    const expectedBytes = canonicalBytes(expectedRecord);
    if (!actualBytes.equals(expectedBytes)) return false;
    const seenById = bytesById.get(actualRecord.id);
    if (seenById !== undefined) return false;
    bytesById.set(actualRecord.id, actualBytes);
    const seenByFingerprint = bytesByFingerprint.get(actualRecord.recordFingerprint);
    if (seenByFingerprint !== undefined && !seenByFingerprint.equals(actualBytes)) return false;
    bytesByFingerprint.set(actualRecord.recordFingerprint, actualBytes);
  }
  return true;
}

export interface BuildM05HistoricalDraftClosureInputV1 {
  readonly canonicalRequest: GenerateDraftRequestV1;
  readonly draftRevision: DraftRevisionV1;
  readonly acceptedBindingSnapshot: AcceptedBindingSnapshotV1;
  readonly policyArtifacts: M05PolicyArtifactsV1;
  readonly inputManifest?: M05InputManifestV1;
}

export function buildM05HistoricalDraftClosureV1(
  input: BuildM05HistoricalDraftClosureInputV1,
): M05HistoricalDraftClosureV1 {
  const canonicalRequest = structuredClone(input.canonicalRequest);
  const draftRevision = structuredClone(input.draftRevision);
  const acceptedBindingSnapshot = structuredClone(input.acceptedBindingSnapshot);
  const policyArtifacts = structuredClone(input.policyArtifacts);
  const canonicalInput = {
    schemaVersion: "M05_PERSISTED_INPUT_V1" as const,
    source: structuredClone(acceptedBindingSnapshot),
    policy: structuredClone(policyArtifacts),
  };
  const canonicalInputBytes = canonicalBytes(canonicalInput);
  const canonicalInputSha256 = sha256Hex(canonicalInputBytes);
  const canonicalRequestFingerprint = fingerprintM05(canonicalRequest);
  const sourceFingerprint = fingerprintM05(acceptedBindingSnapshot);
  const policyFingerprint = computePolicyFingerprint(policyArtifacts);
  const inputFingerprint = fingerprintM05({
    schemaVersion: "M05_INPUT_V1",
    sourceFingerprint,
    policyFingerprint,
  });
  const generationFingerprint = fingerprintM05({
    schemaVersion: "M05_GENERATION_V1",
    inputFingerprint,
    mode: canonicalRequest.mode,
    regenerationToken: canonicalRequest.regenerationToken,
  });
  const outputFingerprint = fingerprintM05({
    schemaVersion: "M05_OUTPUT_V1",
    label: draftRevision.label,
    state: draftRevision.state,
    sections: draftRevision.sections,
    provenanceIndex: draftRevision.provenanceIndex,
  });
  const inputManifest =
    input.inputManifest === undefined
      ? buildChunkManifest(
          canonicalInputBytes,
          inputFingerprint,
          sourceFingerprint,
          policyFingerprint,
        )
      : structuredClone(input.inputManifest);
  const base = {
    schemaVersion: "M05_HISTORICAL_DRAFT_CLOSURE_V1" as const,
    canonicalRequest,
    draftRevision,
    acceptedBindingSnapshot,
    policyArtifacts,
    inputManifest,
    canonicalInput,
    canonicalInputSha256,
    canonicalRequestFingerprint,
    inputFingerprint,
    sourceFingerprint,
    policyFingerprint,
    generationFingerprint,
    outputFingerprint,
  };
  const recordFingerprint = computeM05HistoricalDraftClosureRecordFingerprint(base);
  return {
    ...base,
    recordFingerprint,
  };
}

export interface VerifyM05HistoricalDraftClosureOptionsV1 {
  readonly trustedProviderConfigs?: readonly NonNullable<
    M05PolicyArtifactsV1["providerConfigOrNull"]
  >[];
}

export function verifyM05HistoricalDraftClosureV1(
  rawClosure: unknown,
  expectedRevisionId: string,
  expectedRecordFingerprint: string,
  expectedInputFingerprint: string,
  options?: VerifyM05HistoricalDraftClosureOptionsV1,
): HistoricalDraftClosureReadResultV1 {
  const parsed = M05HistoricalDraftClosureV1Schema.safeParse(rawClosure);
  if (!parsed.success) return { kind: "INTEGRITY_FAILED" };
  const closure = parsed.data;

  // 1. Canonical-byte equality between canonicalInput and standalone source/policy fields.
  if (
    !canonicalBytesEqual(closure.canonicalInput.source, closure.acceptedBindingSnapshot) ||
    !canonicalBytesEqual(closure.canonicalInput.policy, closure.policyArtifacts)
  ) {
    return { kind: "INTEGRITY_FAILED" };
  }

  // 2. Recompute all 9 M05 fingerprints + content-addressed revisionId from exact preimages.
  const canonicalRequestFingerprint = fingerprintM05(closure.canonicalRequest);
  const canonicalInputBytes = canonicalBytes(closure.canonicalInput);
  if (canonicalInputBytes.byteLength < 1 || canonicalInputBytes.byteLength > M05_INPUT_MAX_BYTES) {
    return { kind: "INTEGRITY_FAILED" };
  }
  const canonicalInputSha256 = sha256Hex(canonicalInputBytes);
  const sourceFingerprint = fingerprintM05(closure.acceptedBindingSnapshot);
  const policyFingerprint = computePolicyFingerprint(closure.policyArtifacts);
  const inputFingerprint = fingerprintM05({
    schemaVersion: "M05_INPUT_V1",
    sourceFingerprint,
    policyFingerprint,
  });
  const generationFingerprint = fingerprintM05({
    schemaVersion: "M05_GENERATION_V1",
    inputFingerprint,
    mode: closure.canonicalRequest.mode,
    regenerationToken: closure.canonicalRequest.regenerationToken,
  });
  const outputFingerprint = fingerprintM05({
    schemaVersion: "M05_OUTPUT_V1",
    label: closure.draftRevision.label,
    state: closure.draftRevision.state,
    sections: closure.draftRevision.sections,
    provenanceIndex: closure.draftRevision.provenanceIndex,
  });
  const expectedRevisionIdFromPreimage = `drv_${fingerprintM05({
    schemaVersion: "M05_REVISION_ID_V1",
    generationFingerprint,
    outputFingerprint,
  })}`;
  const draftRecordFingerprint = fingerprintM05(
    omitKey(closure.draftRevision, "recordFingerprint"),
  );
  const closureRecordFingerprint = computeM05HistoricalDraftClosureRecordFingerprint(
    omitKey(closure, "recordFingerprint"),
  );

  if (
    closure.canonicalRequestFingerprint !== canonicalRequestFingerprint ||
    closure.canonicalInputSha256 !== canonicalInputSha256 ||
    closure.sourceFingerprint !== sourceFingerprint ||
    closure.policyFingerprint !== policyFingerprint ||
    closure.inputFingerprint !== inputFingerprint ||
    closure.generationFingerprint !== generationFingerprint ||
    closure.outputFingerprint !== outputFingerprint ||
    closure.draftRevision.revisionId !== expectedRevisionIdFromPreimage ||
    closure.draftRevision.sourceFingerprint !== sourceFingerprint ||
    closure.draftRevision.policyFingerprint !== policyFingerprint ||
    closure.draftRevision.inputFingerprint !== inputFingerprint ||
    closure.draftRevision.generationFingerprint !== generationFingerprint ||
    closure.draftRevision.outputFingerprint !== outputFingerprint ||
    closure.draftRevision.recordFingerprint !== draftRecordFingerprint ||
    closure.recordFingerprint !== closureRecordFingerprint
  ) {
    return { kind: "INTEGRITY_FAILED" };
  }

  // 3. Recompute chunk manifest from canonical input bytes and verify exact byte/chunk closure.
  const expectedManifest = buildChunkManifest(
    canonicalInputBytes,
    inputFingerprint,
    sourceFingerprint,
    policyFingerprint,
  );
  if (!canonicalBytesEqual(closure.inputManifest, expectedManifest)) {
    return { kind: "INTEGRITY_FAILED" };
  }

  // 4. Verify M04 / M03 / M02 source lineage with existing validators & byte-equality checks.
  const source = closure.acceptedBindingSnapshot;
  let projected: ReturnType<typeof projectEvidenceBinding>;
  try {
    if (recomputeM03OutputFingerprint(source.bundle) !== source.bundle.outputFingerprint) {
      return { kind: "INTEGRITY_FAILED" };
    }
    projected = projectEvidenceBinding(source.bundle);
  } catch {
    return { kind: "INTEGRITY_FAILED" };
  }

  const logicalPayloadSha256 = sha256Hex(canonicalBytes(m03LogicalProjection(source.bundle)));
  const sortedProjectedEvidence = [...projected.evidenceItems].sort((left, right) =>
    Buffer.compare(Buffer.from(left.id, "utf8"), Buffer.from(right.id, "utf8")),
  );
  const recomputedBindingPreimage = {
    schemaVersion: "M04_BINDING_ID_V1" as const,
    extractionId: source.bundle.extractionId,
    logicalPayloadSha256,
    evidencePolicyVersion: source.semanticRequest.evidencePolicyVersion,
    materialFieldRegistryVersion: source.semanticRequest.materialFieldRegistryVersion,
    evidenceItemIds: sortedProjectedEvidence.map(({ id }) => id),
    claimIds: projected.claims.map(({ id }) => id),
    linkIds: projected.links.map(({ id }) => id),
    completenessId: projected.completeness.id,
  };
  const bindingFingerprint = fingerprintM05(recomputedBindingPreimage);
  const bindingId = `bnd_${bindingFingerprint}` as const;
  const acceptedCore = {
    kind: "ACCEPTED" as const,
    bindingId,
    extractionId: source.bundle.extractionId,
    completenessId: projected.completeness.id,
  };
  const recomputedAcceptedResult = {
    schemaVersion: "M04_RESULT_V1" as const,
    resultId: `m4r_${fingerprintM05(acceptedCore)}`,
    ...acceptedCore,
  };

  if (
    !canonicalBytesEqual(source.bindingPreimage, recomputedBindingPreimage) ||
    !canonicalBytesEqual(source.acceptedResultRecord, recomputedAcceptedResult) ||
    !canonicalBytesEqual(source.completeness, projected.completeness) ||
    !verifyUniqueCanonicalRecords(source.evidenceItems, sortedProjectedEvidence) ||
    !verifyUniqueCanonicalRecords(source.claims, projected.claims) ||
    !verifyUniqueCanonicalRecords(source.links, projected.links) ||
    source.semanticRequest.extractionId !== source.bundle.extractionId ||
    source.semanticRequest.expectedM03OutputFingerprint !== source.bundle.outputFingerprint ||
    source.semanticRequest.expectedResourceIdentityId !== source.bundle.m02.resourceIdentityId ||
    source.semanticRequest.expectedResourceVersionIdentityId !==
      source.bundle.m02.resourceVersionIdentityId ||
    source.semanticRequest.expectedSourceSnapshotId !== source.bundle.m02.sourceSnapshotId ||
    source.semanticRequest.expectedSourceRevision !== source.bundle.m02.sourceRevision ||
    !canonicalBytesEqual(
      source.semanticRequest.expectedPredecessorState,
      source.bundle.expectedPredecessorState,
    )
  ) {
    return { kind: "INTEGRITY_FAILED" };
  }

  try {
    validateAcceptedBindingSnapshotV1(source, {
      bindingId: closure.canonicalRequest.bindingId,
      extractionId: closure.canonicalRequest.extractionId,
      bindingFingerprint: closure.canonicalRequest.expectedBindingFingerprint,
    });
  } catch {
    return { kind: "INTEGRITY_FAILED" };
  }

  // 5. Verify draft revision lineage & full M05 draft generation/policy closure.
  const expectedLineage = {
    bindingId: source.acceptedResultRecord.bindingId,
    extractionId: source.bundle.extractionId,
    resourceIdentityId: source.bundle.m02.resourceIdentityId,
    resourceVersionIdentityId: source.bundle.m02.resourceVersionIdentityId,
    sourceSnapshotId: source.bundle.m02.sourceSnapshotId,
    sourceRevision: source.bundle.m02.sourceRevision,
    m03OutputFingerprint: source.bundle.outputFingerprint,
    completenessId: source.completeness.id,
    completenessRecordFingerprint: source.completeness.recordFingerprint,
  };
  if (
    closure.draftRevision.bindingId !== closure.canonicalRequest.bindingId ||
    closure.draftRevision.extractionId !== closure.canonicalRequest.extractionId ||
    !canonicalBytesEqual(closure.draftRevision.provenanceIndex.lineage, expectedLineage)
  ) {
    return { kind: "INTEGRITY_FAILED" };
  }

  const semanticRequestFingerprint = fingerprintM05(
    omitKey(closure.canonicalRequest, "idempotencyKey"),
  );
  const trustedProviderConfigs =
    options?.trustedProviderConfigs ??
    (closure.policyArtifacts.providerConfigOrNull === null
      ? []
      : [closure.policyArtifacts.providerConfigOrNull]);

  try {
    validateDraftPersistenceCandidateV1(
      {
        request: closure.canonicalRequest,
        requestFingerprint: canonicalRequestFingerprint,
        semanticRequestFingerprint,
        source,
        policy: closure.policyArtifacts,
        sourceFingerprint,
        policyFingerprint,
        inputFingerprint,
        generationFingerprint,
        revision: closure.draftRevision,
      },
      trustedProviderConfigs,
    );
  } catch {
    return { kind: "INTEGRITY_FAILED" };
  }

  // 6. Verify caller-expected revision identity & fingerprints only after integrity succeeds.
  if (
    closure.draftRevision.revisionId !== expectedRevisionId ||
    closure.draftRevision.recordFingerprint !== expectedRecordFingerprint ||
    closure.draftRevision.inputFingerprint !== expectedInputFingerprint
  ) {
    return { kind: "EXPECTED_REVISION_MISMATCH" };
  }

  return { kind: "FOUND", closure: structuredClone(closure) };
}

export class InMemoryHistoricalDraftClosureReadPortV1 implements HistoricalDraftClosureReadPortV1 {
  readonly #closures = new Map<string, unknown>();
  #fault: "AUTHORITY_INVALID" | "UNAVAILABLE" | null = null;

  public constructor(initialClosures: readonly M05HistoricalDraftClosureV1[] = []) {
    for (const closure of initialClosures) {
      this.setClosure(closure);
    }
  }

  public setClosure(closure: M05HistoricalDraftClosureV1): void {
    this.#closures.set(closure.draftRevision.revisionId, structuredClone(closure));
  }

  public setRawClosureForTest(revisionId: string, rawClosure: unknown): void {
    this.#closures.set(revisionId, structuredClone(rawClosure));
  }

  public setFaultForTest(fault: "AUTHORITY_INVALID" | "UNAVAILABLE" | null): void {
    this.#fault = fault;
  }

  public recordFromCandidate(candidate: DraftPersistenceCandidateV1): M05HistoricalDraftClosureV1 {
    const closure = buildM05HistoricalDraftClosureV1({
      canonicalRequest: candidate.request,
      draftRevision: candidate.revision,
      acceptedBindingSnapshot: candidate.source,
      policyArtifacts: candidate.policy,
    });
    this.setClosure(closure);
    return closure;
  }

  public asDraftPersistenceWrapper(
    inner: DraftPersistencePortV1 = new InMemoryDraftPersistenceV1(),
  ): DraftPersistencePortV1 {
    return {
      findByRequest: (request, signal) => inner.findByRequest(request, signal),
      findBySemanticRequest: (request, signal) => inner.findBySemanticRequest(request, signal),
      associateAlias: (request, revision, signal) =>
        inner.associateAlias(request, revision, signal),
      persistAccepted: async (candidate, signal) => {
        const revision = await inner.persistAccepted(candidate, signal);
        if (revision.revisionId === candidate.revision.revisionId) {
          this.recordFromCandidate(candidate);
        }
        return revision;
      },
      persistAcceptedWithDisposition: async (candidate, signal) => {
        const result =
          inner.persistAcceptedWithDisposition === undefined
            ? { revision: await inner.persistAccepted(candidate, signal), replayed: false }
            : await inner.persistAcceptedWithDisposition(candidate, signal);
        if (result.revision.revisionId === candidate.revision.revisionId) {
          this.recordFromCandidate(candidate);
        }
        return result;
      },
      readRevision: (revisionId, signal) => inner.readRevision(revisionId, signal),
    };
  }

  public readVerifiedClosure(
    revisionId: string,
    expectedRecordFingerprint: string,
    expectedInputFingerprint: string,
  ): Promise<HistoricalDraftClosureReadResultV1> {
    if (this.#fault !== null) {
      return Promise.resolve({ kind: this.#fault });
    }
    if (!/^drv_[a-f0-9]{64}$/u.test(revisionId)) {
      return Promise.resolve({ kind: "NOT_FOUND" });
    }
    if (!this.#closures.has(revisionId)) {
      return Promise.resolve({ kind: "NOT_FOUND" });
    }
    const rawClosure = this.#closures.get(revisionId);
    return Promise.resolve(
      verifyM05HistoricalDraftClosureV1(
        rawClosure,
        revisionId,
        expectedRecordFingerprint,
        expectedInputFingerprint,
      ),
    );
  }
}
