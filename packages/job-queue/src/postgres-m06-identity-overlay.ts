import {
  canonicalJsonM03,
  type IdentityApprovalClosurePortV1,
  type IdentityReconciliationResultV1,
  type M06ExpectedIdentityLineageV1,
  type M06HardBlockerCode,
  type M06SerializableTxContextV1,
} from "@ai-ark/contracts";
import type { Pool, PoolClient } from "pg";

import {
  PersistenceIntegrityError,
  readAndCheckM02RelationshipDispositionsV1,
  readAndVerifyM02PredecessorClosureV1,
  readAndVerifyM04AcceptedBindingClosureV1,
  verifyAndAcquireSharedPredecessorFenceV1,
  type PredecessorFailureCategoryV1,
  type SharedPredecessorFenceIdentityV1,
} from "./postgres-m04-closure-helpers.js";
import {
  assertM06ApiPoolAuthority,
  assertM06LockOrder,
  databaseErrorCode,
  emitM06LockHook,
  getActiveM06TxClient,
  M06_LOCK_STAGE,
  M06PersistenceError,
  safeRollback,
  type M06ApiAuthorityOptionsV1,
} from "./postgres-m06-authority.js";

function mapFailureCategoryToBlockers(
  category: PredecessorFailureCategoryV1 | undefined,
  subjectId: string,
  expected: M06ExpectedIdentityLineageV1,
): readonly M06HardBlockerCode[] {
  switch (category) {
    case "SNAPSHOT_OR_REVISION_INVALID":
      return ["MISSING_SOURCE_REVISION"];
    case "REVIEW_STATE_BLOCKING":
    case "DECISION_INVALID":
    case "CANDIDATE_INVALID":
      return ["AMBIGUOUS_RESOURCE_IDENTITY"];
    case "RESOURCE_OR_VERSION_INVALID":
    case "HANDOFF_INVALID":
    case "JOB_INVALID":
    case "OBSERVATION_OR_LINK_INVALID":
    case "OWNERSHIP_OR_ROOT_INVALID":
    case "PROJECTION_MISMATCH":
    case "FINGERPRINT_MISMATCH":
      return ["IDENTITY_VERSION_STALE"];
    case "MISSING_ROW":
      return subjectId === expected.sourceSnapshotId
        ? ["MISSING_SOURCE_REVISION"]
        : ["UPSTREAM_INTEGRITY_FAILED"];
    case "SOURCE_DOCUMENT_INVALID":
    default:
      return ["UPSTREAM_INTEGRITY_FAILED"];
  }
}

export interface PostgresM06IdentityOverlayOptionsV1 {
  readonly authorityOptions?: M06ApiAuthorityOptionsV1;
  readonly expectedSharedFenceIdentity?: SharedPredecessorFenceIdentityV1;
}

export class PostgresM06IdentityOverlayAdapterV1 implements IdentityApprovalClosurePortV1 {
  private cachedFenceIdentity: SharedPredecessorFenceIdentityV1 | undefined;

  public constructor(
    private readonly apiPool: Pool,
    private readonly options: PostgresM06IdentityOverlayOptionsV1 = {},
  ) {
    this.cachedFenceIdentity = options.expectedSharedFenceIdentity;
  }

  private get predecessorSchema(): string {
    return this.options.authorityOptions?.predecessorSchema ?? "public";
  }

  private async reconcileOnClient(
    client: PoolClient,
    expected: M06ExpectedIdentityLineageV1,
    predecessorEpoch: number,
  ): Promise<IdentityReconciliationResultV1> {
    const bundle = expected.acceptedBindingSnapshot.bundle;
    if (
      bundle.m02.resourceIdentityId !== expected.resourceIdentityId ||
      bundle.m02.resourceVersionIdentityId !== expected.resourceVersionIdentityId ||
      bundle.m02.sourceSnapshotId !== expected.sourceSnapshotId ||
      bundle.m02.sourceRevision !== expected.sourceRevision ||
      bundle.extractionId !== expected.extractionId ||
      bundle.outputFingerprint !== expected.expectedM03OutputFingerprint ||
      expected.acceptedBindingSnapshot.acceptedResultRecord.bindingId !== expected.bindingId ||
      canonicalJsonM03(bundle.expectedPredecessorState) !==
        canonicalJsonM03(expected.expectedPredecessorState)
    ) {
      return { kind: "BLOCKED", blockerCodes: ["UPSTREAM_INTEGRITY_FAILED"] };
    }

    const blockers = new Set<M06HardBlockerCode>();

    // 1. Re-read and byte-validate M04 accepted binding closure through the read overlay.
    const bindingFingerprint = expected.bindingId.startsWith("bnd_")
      ? expected.bindingId.slice("bnd_".length)
      : "";
    const m04Read = await readAndVerifyM04AcceptedBindingClosureV1(
      client,
      this.predecessorSchema,
      expected.bindingId,
      expected.extractionId,
      bindingFingerprint,
    );
    if (m04Read.kind !== "FOUND") {
      blockers.add("UPSTREAM_INTEGRITY_FAILED");
    } else if (
      canonicalJsonM03(m04Read.snapshot) !== canonicalJsonM03(expected.acceptedBindingSnapshot)
    ) {
      blockers.add("UPSTREAM_INTEGRITY_FAILED");
    }

    // 2. Re-read and verify complete M02 predecessor closure (versions, statuses, fingerprints).
    const m02Closure = await readAndVerifyM02PredecessorClosureV1(client, this.predecessorSchema, {
      bundle,
      expectedPredecessorState: expected.expectedPredecessorState,
    });
    if (!m02Closure.current) {
      for (const code of mapFailureCategoryToBlockers(
        m02Closure.failureCategory,
        m02Closure.subjectId,
        expected,
      )) {
        blockers.add(code);
      }
    }

    // 3. Re-read duplicate, fork, and mirror dispositions from the 3 extra M06 overlay tables.
    const dispositions = await readAndCheckM02RelationshipDispositionsV1(
      client,
      this.predecessorSchema,
      {
        resourceCandidateId: bundle.m02.resourceCandidateId,
        resourceVersionIdentityId: expected.resourceVersionIdentityId,
        sourceRepositoryId: bundle.m02.sourceRepositoryId,
        resourceSourceLinkId: bundle.m02.resourceSourceLinkId,
        identityDecisionId: bundle.m02.identityDecisionId,
        expectedIdentityOutcome: bundle.m02InputProjection.candidate.identityOutcome,
      },
    );
    if (dispositions.hasUnresolvedDuplicate || dispositions.hasConflictingDuplicateTarget) {
      blockers.add("DUPLICATE_UNRESOLVED");
    }
    if (dispositions.hasConflictingForkOrMirrorDisposition) {
      blockers.add("AMBIGUOUS_RESOURCE_IDENTITY");
    }

    if (blockers.size > 0 || !m02Closure.current) {
      return {
        kind: "BLOCKED",
        blockerCodes: [...blockers],
      };
    }

    return {
      kind: "RECONCILED",
      predecessorEpoch,
      verifiedResourceIdentityVersion: m02Closure.resourceIdentityVersion,
      verifiedResourceVersionIdentityVersion: m02Closure.resourceVersionIdentityVersion,
    };
  }

  public async reconcileWithSharedFence(
    tx: M06SerializableTxContextV1,
    expected: M06ExpectedIdentityLineageV1,
  ): Promise<IdentityReconciliationResultV1> {
    assertM06LockOrder(tx, M06_LOCK_STAGE.PREDECESSOR_SHARED_FENCE, this.predecessorSchema);
    await emitM06LockHook(tx, "BEFORE_PREDECESSOR_FENCE", expected.resourceIdentityId);
    const client = getActiveM06TxClient(tx);

    try {
      const fenced = await verifyAndAcquireSharedPredecessorFenceV1(
        client,
        this.predecessorSchema,
        this.cachedFenceIdentity === undefined
          ? undefined
          : { expectedIdentity: this.cachedFenceIdentity },
      );
      this.cachedFenceIdentity = fenced.identity;
      await emitM06LockHook(
        tx,
        "AFTER_PREDECESSOR_FENCE",
        `${expected.resourceIdentityId}:epoch=${String(fenced.epoch)}`,
      );
      return await this.reconcileOnClient(client, expected, fenced.epoch);
    } catch (error) {
      const pgCode = databaseErrorCode(error);
      // Serialization/deadlock MUST propagate so the outer SERIALIZABLE tx manager retries.
      if (pgCode === "40001" || pgCode === "40P01") {
        throw error;
      }
      if (
        error instanceof M06PersistenceError &&
        error.code === "M06_DATABASE_ROLE_AUTHORITY_DRIFT"
      ) {
        return { kind: "AUTHORITY_INVALID" };
      }
      if (error instanceof PersistenceIntegrityError) {
        if (error.message === "M04_DATABASE_ROLE_AUTHORITY_DRIFT") {
          return { kind: "AUTHORITY_INVALID" };
        }
        return { kind: "BLOCKED", blockerCodes: ["UPSTREAM_INTEGRITY_FAILED"] };
      }
      return { kind: "UNAVAILABLE" };
    }
  }

  public async preflightReadOnly(
    expected: M06ExpectedIdentityLineageV1,
  ): Promise<IdentityReconciliationResultV1> {
    const client = await this.apiPool.connect();
    try {
      await assertM06ApiPoolAuthority(client, this.options.authorityOptions);
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const result = await this.reconcileOnClient(client, expected, 1);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await safeRollback(client);
      if (
        error instanceof M06PersistenceError &&
        error.code === "M06_DATABASE_ROLE_AUTHORITY_DRIFT"
      ) {
        return { kind: "AUTHORITY_INVALID" };
      }
      if (error instanceof PersistenceIntegrityError) {
        if (error.message === "M04_DATABASE_ROLE_AUTHORITY_DRIFT") {
          return { kind: "AUTHORITY_INVALID" };
        }
        return { kind: "BLOCKED", blockerCodes: ["UPSTREAM_INTEGRITY_FAILED"] };
      }
      return { kind: "UNAVAILABLE" };
    } finally {
      client.release();
    }
  }
}
