import { createHash, randomBytes } from "node:crypto";

import {
  encodeM04IdempotencyKeyForDatabase,
  EvidenceItemV1Schema,
  ClaimV1Schema,
  ClaimEvidenceLinkV1Schema,
  M04_TERMINAL_DIAGNOSTIC_RULES_V1,
  EvidenceCompletenessV1Schema,
  canonicalJsonM03,
  type M04AlternateUniqueKeyKindV1,
  type AcceptedBindingReadResultV1,
  type SafeDiagnosticV1,
  type EvidenceBindingResultV1,
} from "@ai-ark/contracts";
import {
  m03LogicalProjection,
  type EvidenceBindingCandidateV1,
  type EvidencePersistencePortV1,
} from "@ai-ark/evidence";
import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

import { assertExactApplicationAcl } from "./postgres-acl-closure.js";
import { expectedM02Triggers } from "./postgres-m02-function-sources.js";
import {
  M04_CANONICAL_RELATIONS,
  M04_PREDECESSOR_RELATIONS,
  PersistenceIntegrityError,
  acceptedFromStored,
  deriveAcceptedIdentity,
  flatLinkScalarObjectEqual,
  logicalBytesFromStored,
  lookupStoredBindingRowsV1,
  readAndVerifyM02PredecessorClosureV1,
  readAndVerifyM04AcceptedBindingClosureV1,
  validateStoredAssociation,
  type DerivedAcceptedIdentityV1,
  type PredecessorMismatchV1,
  type StoredBindingRow,
  type ValidatedStoredAssociation,
} from "./postgres-m04-closure-helpers.js";
import { expectedM04Functions, expectedM04Triggers } from "./postgres-m04-function-sources.js";

export { flatLinkScalarObjectEqual };

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const sha256 = (value: string | Uint8Array): string =>
  createHash("sha256").update(value).digest("hex");
const bytesEqual = (left: Uint8Array, right: Uint8Array): boolean =>
  left.byteLength === right.byteLength &&
  Buffer.compare(Buffer.from(left), Buffer.from(right)) === 0;
const canonicalBytes = (value: unknown): Buffer => Buffer.from(canonicalJsonM03(value), "utf8");

interface CanonicalCollisionV1 {
  readonly stage: "BUNDLE" | "PROJECTION" | "PERSISTENCE";
  readonly kind:
    | "BUNDLE"
    | "REQUEST_ASSOCIATION"
    | "EVIDENCE"
    | "CLAIM"
    | "LINK"
    | "COMPLETENESS"
    | "BINDING_RESULT";
  readonly subjectId: string;
  readonly fingerprint: string;
  readonly incomingFingerprint?: string;
  readonly alternateKeyKind?: M04AlternateUniqueKeyKindV1;
}

function validateAlternateIncumbent(
  kind: CanonicalCollisionV1["kind"],
  row: { id: string; fingerprint: string; payload: Buffer; [column: string]: unknown },
): void {
  let raw: unknown;
  try {
    raw = JSON.parse(decoder.decode(row.payload));
  } catch {
    throw new PersistenceIntegrityError("M04_STORED_ALTERNATE_PAYLOAD_INVALID", kind, row.id);
  }
  if (kind === "BINDING_RESULT") {
    if (
      typeof raw !== "object" ||
      raw === null ||
      Array.isArray(raw) ||
      Object.keys(raw).sort().join(",") !== "bindingId,completenessId,extractionId,kind"
    )
      throw new PersistenceIntegrityError("M04_STORED_ALTERNATE_PAYLOAD_INVALID", kind, row.id);
    const core = raw as Record<string, unknown>;
    if (
      core.kind !== "ACCEPTED" ||
      row.kind !== "ACCEPTED" ||
      core.bindingId !== row.binding_id ||
      core.completenessId !== row.completeness_id ||
      core.extractionId !== row.extraction_id ||
      !bytesEqual(row.payload, canonicalBytes(core)) ||
      row.id !== `m4r_${sha256(row.payload)}` ||
      row.fingerprint !==
        sha256(canonicalBytes({ schemaVersion: "M04_RESULT_V1", resultId: row.id, ...core }))
    )
      throw new PersistenceIntegrityError("M04_STORED_ALTERNATE_PAYLOAD_INVALID", kind, row.id);
    return;
  }
  const parsed =
    kind === "EVIDENCE"
      ? EvidenceItemV1Schema.safeParse(raw)
      : kind === "CLAIM"
        ? ClaimV1Schema.safeParse(raw)
        : kind === "LINK"
          ? ClaimEvidenceLinkV1Schema.safeParse(raw)
          : kind === "COMPLETENESS"
            ? EvidenceCompletenessV1Schema.safeParse(raw)
            : null;
  if (parsed?.success !== true)
    throw new PersistenceIntegrityError("M04_STORED_ALTERNATE_PAYLOAD_INVALID", kind, row.id);
  const record: Record<string, unknown> = parsed.data;
  const { recordFingerprint, ...withId } = record;
  const { id, ...preimage } = withId;
  const prefix =
    kind === "EVIDENCE" ? "evi_" : kind === "CLAIM" ? "clm_" : kind === "LINK" ? "cel_" : "cmp_";
  if (
    !bytesEqual(row.payload, canonicalBytes(record)) ||
    id !== row.id ||
    recordFingerprint !== row.fingerprint ||
    row.id !== `${prefix}${sha256(canonicalBytes(preimage))}` ||
    row.fingerprint !== sha256(canonicalBytes(withId)) ||
    (kind === "EVIDENCE" &&
      (record.extractionId !== row.extraction_id ||
        record.m03SourceReferenceId !== row.m03_source_reference_id ||
        record.sourceSnapshotId !== row.source_snapshot_id ||
        record.sourceRevision !== row.source_revision ||
        record.sourceEntryIdOrNull !== row.source_entry_id ||
        record.sourceDocumentIdOrNull !== row.source_document_id ||
        record.evidenceType !== row.evidence_type)) ||
    (kind === "CLAIM" &&
      (record.extractionId !== row.extraction_id ||
        record.fieldKey !== row.field_key ||
        record.resourceIdentityId !== row.resource_identity_id ||
        record.resourceVersionIdentityId !== row.resource_version_identity_id ||
        record.status !== row.status ||
        record.claimClass !== row.claim_class)) ||
    (kind === "LINK" &&
      (record.claimId !== row.claim_id ||
        record.evidenceItemId !== row.evidence_item_id ||
        record.ordinal !== row.ordinal ||
        record.m03SourceReferenceId !== row.m03_source_reference_id ||
        record.relationship !== row.relationship)) ||
    (kind === "COMPLETENESS" &&
      (record.coverageBasisPoints !== row.coverage_basis_points ||
        record.m05Progression !== row.m05_progression))
  )
    throw new PersistenceIntegrityError("M04_STORED_ALTERNATE_PAYLOAD_INVALID", kind, row.id);
}

export interface PostgresEvidencePersistenceOptionsV1 {
  readonly schema: string;
  readonly loginRole: string;
  readonly peerLoginRole: string;
  readonly now?: () => Date;
}

const CANONICAL_RELATIONS = M04_CANONICAL_RELATIONS;
const PREDECESSOR_RELATIONS = M04_PREDECESSOR_RELATIONS;
const RUNTIME_RELATIONS = [...PREDECESSOR_RELATIONS, ...CANONICAL_RELATIONS].sort((left, right) =>
  Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")),
);
const RUNTIME_FUNCTIONS = [
  "m03_m04_lock_predecessor_shared()",
  "m03_m04_lock_predecessor_exclusive()",
  "m03_m04_bump_predecessor_epoch()",
  "m04_assert_binding_closure(text)",
  "m04_canonical_json(jsonb)",
  "m04_payload_is_canonical_json(bytea)",
  "m04_reject_immutable_mutation()",
  "m04_validate_accepted_result()",
  "m04_validate_bundle_chunks()",
  "m04_validate_canonical_record()",
  "m04_validate_full_binding_closure()",
  "m04_validate_link_lineage()",
] as const;
const RUNTIME_CALLABLE_FUNCTIONS = new Set<string>([
  "m03_m04_lock_predecessor_shared()",
  "m04_assert_binding_closure(text)",
  "m04_canonical_json(jsonb)",
  "m04_payload_is_canonical_json(bytea)",
]);

interface RuntimeCatalogIdentity {
  readonly namespaceOid: string;
  readonly relationOids: ReadonlyMap<string, string>;
  readonly functionIdentities: ReadonlyMap<string, string>;
  readonly triggerIdentities: ReadonlyMap<string, string>;
}

type RejectionError =
  | "IDEMPOTENCY_KEY_REUSED"
  | "BINDING_REQUEST_MISMATCH"
  | "CONTENT_HASH_COLLISION"
  | "ALTERNATE_UNIQUE_KEY_CONFLICT"
  | "PREDECESSOR_NOT_CURRENT";

function requireAlternateKeyKind(
  value: M04AlternateUniqueKeyKindV1 | undefined,
): M04AlternateUniqueKeyKindV1 {
  if (value === undefined) throw new PersistenceIntegrityError("M04_ALTERNATE_KEY_KIND_MISSING");
  return value;
}

function rejection(
  candidate: EvidenceBindingCandidateV1,
  error: RejectionError,
  expected: string,
  actual: string,
  subjectId = candidate.request.extractionId,
  collisionSubject: {
    readonly stage: "BUNDLE" | "ELIGIBILITY" | "PROJECTION" | "PERSISTENCE";
    readonly kind:
      | "BUNDLE"
      | "REQUEST_ASSOCIATION"
      | "EXTRACTION"
      | "EVIDENCE"
      | "CLAIM"
      | "LINK"
      | "COMPLETENESS"
      | "BINDING_RESULT";
  } = { stage: "PERSISTENCE", kind: "BUNDLE" },
  alternateKeyKind?: M04AlternateUniqueKeyKindV1,
): EvidenceBindingResultV1 {
  const collision = error === "CONTENT_HASH_COLLISION";
  const alternate = error === "ALTERNATE_UNIQUE_KEY_CONFLICT";
  const [ruleCode, ruleStage, ruleSubjectKind] = M04_TERMINAL_DIAGNOSTIC_RULES_V1[error];
  const diagnostics: SafeDiagnosticV1[] = [
    alternate
      ? {
          code: "UNIQUE_KEY_CONFLICT" as const,
          stage: collisionSubject.stage as "PROJECTION" | "PERSISTENCE",
          subjectKind: collisionSubject.kind as
            "EVIDENCE" | "CLAIM" | "LINK" | "COMPLETENESS" | "BINDING_RESULT",
          subjectIdOrNull: subjectId,
          expectedFingerprintOrNull: expected,
          actualFingerprintOrNull: actual,
          alternateKeyKind: requireAlternateKeyKind(alternateKeyKind),
          observedCountOrNull: null,
          limitOrNull: null,
        }
      : {
          code: ruleCode as Exclude<typeof ruleCode, "UNIQUE_KEY_CONFLICT">,
          stage: collision ? collisionSubject.stage : ruleStage,
          subjectKind: collision ? collisionSubject.kind : ruleSubjectKind,
          subjectIdOrNull: subjectId,
          expectedFingerprintOrNull: expected,
          actualFingerprintOrNull: actual,
          observedCountOrNull: null,
          limitOrNull: null,
        },
  ];
  const core = {
    kind: "REJECTED" as const,
    requestFingerprint: candidate.requestFingerprint,
    error,
    diagnostics,
  };
  const resultId = `m4r_${sha256(canonicalJsonM03(core))}` as const;
  return {
    ...core,
    resultId,
    resultFingerprint: sha256(
      canonicalJsonM03({ schemaVersion: "M04_RESULT_V1", resultId, ...core }),
    ),
  };
}

function rejectCollision(
  candidate: EvidenceBindingCandidateV1,
  collision: CanonicalCollisionV1,
): EvidenceBindingResultV1 {
  return rejection(
    candidate,
    collision.alternateKeyKind === undefined
      ? "CONTENT_HASH_COLLISION"
      : "ALTERNATE_UNIQUE_KEY_CONFLICT",
    collision.incomingFingerprint ?? collision.fingerprint,
    collision.fingerprint,
    collision.subjectId,
    { stage: collision.stage, kind: collision.kind },
    collision.alternateKeyKind,
  );
}

function failure(
  candidate: EvidenceBindingCandidateV1,
  failureKind: boolean | "integrity" | "serialization",
  cause?: unknown,
): EvidenceBindingResultV1 {
  const integrity = failureKind === "integrity";
  const serialization = failureKind === "serialization";
  const exhausted = failureKind === true;
  const error = integrity
    ? ("PERSISTENCE_INTEGRITY_FAILED" as const)
    : serialization
      ? ("SERIALIZATION_FAILED" as const)
      : exhausted
        ? ("SERIALIZATION_RETRY_EXHAUSTED" as const)
        : ("PERSISTENCE_UNAVAILABLE" as const);
  const [code, stage, defaultSubjectKind] = M04_TERMINAL_DIAGNOSTIC_RULES_V1[error];
  const integrityMessage = cause instanceof PersistenceIntegrityError ? cause.message : "";
  const inferredSubjectKind = integrity
    ? integrityMessage.includes("REQUEST")
      ? ("REQUEST_ASSOCIATION" as const)
      : integrityMessage.includes("EVIDENCE")
        ? ("EVIDENCE" as const)
        : integrityMessage.includes("CLAIM")
          ? ("CLAIM" as const)
          : integrityMessage.includes("LINK")
            ? ("LINK" as const)
            : integrityMessage.includes("COMPLETENESS")
              ? ("COMPLETENESS" as const)
              : integrityMessage.includes("RESULT")
                ? ("BINDING_RESULT" as const)
                : integrityMessage.includes("BUNDLE") || integrityMessage.includes("CHUNK")
                  ? ("BUNDLE" as const)
                  : defaultSubjectKind
    : defaultSubjectKind;
  const subjectKind =
    integrity && cause instanceof PersistenceIntegrityError && cause.subjectKind !== undefined
      ? cause.subjectKind
      : inferredSubjectKind;
  const requestRecordId = `m4q_${sha256(
    canonicalJsonM03({
      schemaVersion: "M04_REQUEST_RECORD_ID_V1",
      requestFingerprint: candidate.requestFingerprint,
    }),
  )}`;
  const inferredSubjectId = integrity
    ? subjectKind === "REQUEST_ASSOCIATION"
      ? requestRecordId
      : subjectKind === "EVIDENCE"
        ? (candidate.evidenceItems[0]?.id ?? null)
        : subjectKind === "CLAIM"
          ? (candidate.claims[0]?.id ?? null)
          : subjectKind === "LINK"
            ? (candidate.links[0]?.id ?? null)
            : subjectKind === "COMPLETENESS"
              ? candidate.completeness.id
              : subjectKind === "BINDING_RESULT"
                ? deriveAcceptedIdentity(candidate).resultId
                : subjectKind === "BUNDLE"
                  ? candidate.bundle.extractionId
                  : null
    : null;
  const subjectIdOrNull =
    integrity && cause instanceof PersistenceIntegrityError && cause.subjectId !== undefined
      ? cause.subjectId
      : inferredSubjectId;
  const diagnostics = [
    {
      code,
      stage,
      subjectKind,
      subjectIdOrNull,
      expectedFingerprintOrNull: null,
      actualFingerprintOrNull: null,
      observedCountOrNull: null,
      limitOrNull: null,
    },
  ];
  const core = {
    kind: "FAILED" as const,
    requestFingerprint: candidate.requestFingerprint,
    error,
    diagnostics,
  };
  const resultId = `m4r_${sha256(canonicalJsonM03(core))}` as const;
  return {
    ...core,
    resultId,
    resultFingerprint: sha256(
      canonicalJsonM03({ schemaVersion: "M04_RESULT_V1", resultId, ...core }),
    ),
  };
}

function semanticBytes(payload: Buffer): Uint8Array {
  const parsed = JSON.parse(decoder.decode(payload)) as Record<string, unknown>;
  delete parsed.idempotencyKey;
  return encoder.encode(canonicalJsonM03(parsed));
}

export class PostgresEvidencePersistenceAdapterV1 implements EvidencePersistencePortV1 {
  readonly #schemaSql: string;
  readonly #loginRole: string;
  readonly #peerLoginRole: string;
  #startupCatalog: RuntimeCatalogIdentity | undefined;
  readonly #preparedPrefix = randomBytes(8).toString("hex");
  #preparedSequence = 0;

  private constructor(
    private readonly pool: Pool,
    private readonly options: PostgresEvidencePersistenceOptionsV1,
  ) {
    if (
      !/^[a-z][a-z0-9_]{0,62}$/u.test(options.schema) ||
      options.schema.startsWith("pg_") ||
      options.schema === "information_schema" ||
      !/^[a-z][a-z0-9_]{0,62}$/u.test(options.loginRole) ||
      options.loginRole.startsWith("pg_") ||
      options.loginRole === "information_schema"
    )
      throw new Error("M04_DATABASE_SCHEMA_INVALID");
    this.#schemaSql = `"${options.schema}"`;
    this.#loginRole = options.loginRole;
    this.#peerLoginRole = options.peerLoginRole;
    if (!/^[a-z][a-z0-9_]{0,62}$/u.test(this.#peerLoginRole))
      throw new Error("M04_DATABASE_SCHEMA_INVALID");
  }

  public static async open(
    pool: Pool,
    options: PostgresEvidencePersistenceOptionsV1,
  ): Promise<PostgresEvidencePersistenceAdapterV1> {
    const adapter = new PostgresEvidencePersistenceAdapterV1(pool, options);
    let client: PoolClient;
    try {
      client = await pool.connect();
    } catch {
      throw new Error("M04_DATABASE_ROLE_AUTHORITY_DRIFT");
    }
    try {
      await adapter.assertRuntimeAuthority(client);
      return adapter;
    } catch {
      throw new Error("M04_DATABASE_ROLE_AUTHORITY_DRIFT");
    } finally {
      client.release();
    }
  }

  private async assertRuntimeAuthority(client: PoolClient): Promise<void> {
    const drift = (): never => {
      throw new PersistenceIntegrityError("M04_DATABASE_ROLE_AUTHORITY_DRIFT", "DATABASE", null);
    };
    const session = (
      await client.query<{
        session_user: string;
        current_user: string;
        namespace_oid: string | null;
        namespace_name: string | null;
        schema_usage: boolean;
        schema_create: boolean;
      }>(
        `SELECT session_user,current_user,n.oid::text namespace_oid,n.nspname namespace_name,
                has_schema_privilege(current_user,n.oid,'USAGE') schema_usage,
                has_schema_privilege(current_user,n.oid,'CREATE') schema_create
           FROM pg_namespace n WHERE n.nspname=$1`,
        [this.options.schema],
      )
    ).rows;
    if (session.length !== 1)
      throw new PersistenceIntegrityError("M04_DATABASE_ROLE_AUTHORITY_DRIFT", "DATABASE", null);
    const currentSession = session[0];
    if (currentSession?.namespace_oid == null)
      throw new PersistenceIntegrityError("M04_DATABASE_ROLE_AUTHORITY_DRIFT", "DATABASE", null);
    if (
      currentSession.session_user !== this.#loginRole ||
      currentSession.current_user !== this.#loginRole ||
      currentSession.namespace_name !== this.options.schema ||
      !currentSession.schema_usage ||
      currentSession.schema_create
    )
      drift();
    const namespaceOid = currentSession.namespace_oid;
    const roleAuthority = (
      await client.query<{
        role_name: string;
        can_login: boolean;
        is_superuser: boolean;
        bypass_rls: boolean;
        can_create_role: boolean;
        can_create_database: boolean;
        can_replicate: boolean;
        is_owner: boolean;
      }>(
        `SELECT r.rolname role_name,r.rolcanlogin can_login,r.rolsuper is_superuser,
                r.rolbypassrls bypass_rls,r.rolcreaterole can_create_role,
                r.rolcreatedb can_create_database,r.rolreplication can_replicate,
                r.oid=n.nspowner is_owner
           FROM pg_roles r CROSS JOIN pg_namespace n
          WHERE n.oid=$1::oid AND r.rolname=ANY($2::text[])`,
        [namespaceOid, [this.#loginRole, "ai_ark_m04_runtime", "ai_ark_m01_m02_writer"]],
      )
    ).rows;
    if (
      roleAuthority.length !== 3 ||
      roleAuthority.some(
        (role) =>
          role.can_login !== (role.role_name === this.#loginRole) ||
          role.is_superuser ||
          role.bypass_rls ||
          role.can_create_role ||
          role.can_create_database ||
          role.can_replicate ||
          role.is_owner,
      )
    )
      drift();
    try {
      await assertExactApplicationAcl(
        client,
        namespaceOid,
        this.options.schema,
        this.#loginRole,
        "ai_ark_m04_runtime",
        this.#peerLoginRole,
      );
    } catch {
      drift();
    }
    const memberships = (
      await client.query<{ role_name: string; inherit_option: boolean; set_option: boolean }>(
        `SELECT parent.rolname role_name,m.inherit_option,m.set_option
           FROM pg_auth_members m JOIN pg_roles member ON member.oid=m.member
             JOIN pg_roles parent ON parent.oid=m.roleid
          WHERE member.rolname=$1`,
        [this.#loginRole],
      )
    ).rows;
    if (
      memberships.length !== 1 ||
      memberships[0]?.role_name !== "ai_ark_m04_runtime" ||
      !memberships[0].inherit_option
    )
      drift();
    const reachable = (
      await client.query<{ role_name: string; is_owner: boolean; is_superuser: boolean }>(
        `WITH RECURSIVE reachable(oid) AS (
           SELECT oid FROM pg_roles WHERE rolname=$2
           UNION
           SELECT m.roleid FROM pg_auth_members m JOIN reachable prior ON prior.oid=m.member
            WHERE m.inherit_option OR m.set_option
         )
         SELECT r.rolname role_name,r.oid=n.nspowner is_owner,r.rolsuper is_superuser
           FROM reachable JOIN pg_roles r ON r.oid=reachable.oid
             CROSS JOIN pg_namespace n WHERE n.oid=$1::oid`,
        [namespaceOid, this.#loginRole],
      )
    ).rows;
    if (
      reachable.length !== 2 ||
      reachable.some(
        (role) => role.role_name === "ai_ark_m01_m02_writer" || role.is_owner || role.is_superuser,
      )
    )
      drift();
    const relations = (
      await client.query<{
        relname: string;
        relation_oid: string;
        can_select: boolean;
        can_insert: boolean;
        can_update: boolean;
        can_delete: boolean;
        can_truncate: boolean;
        can_references: boolean;
        can_trigger: boolean;
      }>(
        `SELECT c.relname,c.oid::text relation_oid,
                has_table_privilege(current_user,c.oid,'SELECT') can_select,
                has_table_privilege(current_user,c.oid,'INSERT') can_insert,
                has_table_privilege(current_user,c.oid,'UPDATE') can_update,
                has_table_privilege(current_user,c.oid,'DELETE') can_delete,
                has_table_privilege(current_user,c.oid,'TRUNCATE') can_truncate,
                has_table_privilege(current_user,c.oid,'REFERENCES') can_references,
                has_table_privilege(current_user,c.oid,'TRIGGER') can_trigger
           FROM pg_class c WHERE c.relnamespace=$1::oid
             AND c.relkind IN ('r','p') ORDER BY c.relname`,
        [namespaceOid],
      )
    ).rows;
    if (
      RUNTIME_RELATIONS.some((name) => !relations.some((relation) => relation.relname === name)) ||
      relations.some((relation) => {
        const permitted = (RUNTIME_RELATIONS as readonly string[]).includes(relation.relname);
        const canonical = (CANONICAL_RELATIONS as readonly string[]).includes(relation.relname);
        return (
          relation.can_select !== permitted ||
          relation.can_insert !== canonical ||
          relation.can_update ||
          relation.can_delete ||
          relation.can_truncate ||
          relation.can_references ||
          relation.can_trigger
        );
      })
    )
      drift();
    const sequenceRights = (
      await client.query<{ can_use: boolean; can_select: boolean; can_update: boolean }>(
        `SELECT has_sequence_privilege(current_user,c.oid,'USAGE') can_use,
                has_sequence_privilege(current_user,c.oid,'SELECT') can_select,
                has_sequence_privilege(current_user,c.oid,'UPDATE') can_update
           FROM pg_class c WHERE c.relnamespace=$1::oid AND c.relkind='S'`,
        [namespaceOid],
      )
    ).rows;
    if (sequenceRights.some((row) => row.can_use || row.can_select || row.can_update)) drift();
    const directGrants = (
      await client.query<{ granted: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM pg_class c,
             LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) grant_row
            WHERE c.relnamespace=$1::oid
              AND grant_row.grantee=(SELECT oid FROM pg_roles WHERE rolname=$2)
           UNION ALL
           SELECT 1 FROM pg_proc p,
             LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) grant_row
            WHERE p.pronamespace=$1::oid
              AND grant_row.grantee=(SELECT oid FROM pg_roles WHERE rolname=$2)
         ) granted`,
        [namespaceOid, this.#loginRole],
      )
    ).rows[0];
    if (directGrants?.granted !== false) drift();
    const publicGrants = (
      await client.query<{ granted: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM pg_namespace n,
             LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) acl
            WHERE n.oid=$1::oid AND acl.grantee=0
           UNION ALL
           SELECT 1 FROM pg_class c,
             LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) acl
            WHERE c.relnamespace=$1::oid AND acl.grantee=0
           UNION ALL
           SELECT 1 FROM pg_proc p,
             LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
            WHERE p.pronamespace=$1::oid AND acl.grantee=0
              AND NOT EXISTS (SELECT 1 FROM pg_depend d
                WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
         ) granted`,
        [namespaceOid],
      )
    ).rows[0];
    if (publicGrants?.granted !== false) drift();
    const functions = (
      await client.query<{
        signature: string;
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
        `SELECT p.proname||'('||replace(oidvectortypes(p.proargtypes),', ', ',')||')' signature,
                p.oid::text function_oid,
                encode(pg_catalog.sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') definition_hash,
                encode(pg_catalog.sha256(convert_to(p.prosrc,'UTF8')),'hex') source_hash,
                has_function_privilege(current_user,p.oid,'EXECUTE') can_execute,
                p.prosecdef security_definer,
                p.proowner=(SELECT c.relowner FROM pg_class c
                  WHERE c.relnamespace=$1::oid AND c.relname='m04_binding_requests')
                  owner_matches_migration,
                p.proconfig settings,pg_get_function_result(p.oid) return_type,
                l.lanname language,p.provolatile volatility,p.proisstrict strict,
                p.proparallel parallel,p.proleakproof leakproof,p.procost cost,
                p.prorows rows,p.prokind kind,p.proretset returns_set,
                p.pronargdefaults=0 AND p.proargdefaults IS NULL no_defaults,
                p.proallargtypes IS NULL AND p.proargmodes IS NULL no_extra_arguments
           FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
             JOIN pg_language l ON l.oid=p.prolang
          WHERE p.pronamespace=$1::oid
             AND NOT EXISTS (SELECT 1 FROM pg_depend d
               WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
           ORDER BY p.proname,p.oid`,
        [namespaceOid],
      )
    ).rows;
    const expectedFunctions = await expectedM04Functions(this.options.schema);
    if (
      RUNTIME_FUNCTIONS.some((name) => !functions.some((fn) => fn.signature === name)) ||
      functions.some((fn) => fn.can_execute !== RUNTIME_CALLABLE_FUNCTIONS.has(fn.signature)) ||
      functions.some((fn) => {
        if (!(RUNTIME_FUNCTIONS as readonly string[]).includes(fn.signature)) return false;
        const fence = fn.signature.startsWith("m03_m04_");
        const expected = expectedFunctions.get(fn.signature.slice(0, fn.signature.indexOf("(")));
        return (
          expected === undefined ||
          !fn.owner_matches_migration ||
          fn.security_definer !== expected.securityDefiner ||
          fn.security_definer !== fence ||
          fn.source_hash !== sha256(expected.source) ||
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
          fn.settings[0] !==
            (fence ? "search_path=pg_catalog" : `search_path=${this.options.schema}, public`)
        );
      })
    )
      drift();
    const expectedTriggers = await expectedM04Triggers();
    const triggerRows = (
      await client.query<{
        name: string;
        relation: string;
        trigger_oid: string;
        relation_oid: string;
        function_oid: string;
        type: number;
        enabled: string;
        deferrable: boolean;
        initially_deferred: boolean;
        no_when: boolean;
        no_args: boolean;
        definition: string;
      }>(
        `SELECT t.tgname name,c.relname relation,t.oid::text trigger_oid,t.tgrelid::text relation_oid,
                t.tgfoid::text function_oid,t.tgtype type,t.tgenabled enabled,
                t.tgdeferrable deferrable,t.tginitdeferred initially_deferred,
                t.tgqual IS NULL no_when,octet_length(t.tgargs)=0 no_args,
                pg_get_triggerdef(t.oid) definition
           FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
          WHERE c.relnamespace=$1::oid AND NOT t.tgisinternal`,
        [namespaceOid],
      )
    ).rows;
    const expectedLegacyTriggers = await expectedM02Triggers();
    const m04Triggers = triggerRows.filter(
      (trigger) =>
        expectedTriggers.has(trigger.name) ||
        trigger.name.startsWith("m04_") ||
        trigger.name.startsWith("m03_m04_"),
    );
    if (
      triggerRows.length !== expectedTriggers.size + expectedLegacyTriggers.size ||
      triggerRows.some((trigger) => {
        if (expectedTriggers.has(trigger.name)) return false;
        const expected = expectedLegacyTriggers.get(`${trigger.relation}.${trigger.name}`);
        if (expected === undefined) return true;
        const fn = functions.find((row) => row.signature === `${expected.functionName}()`);
        const validWhen =
          expected.when === null
            ? trigger.no_when
            : expected.when === "NEW.state = 'ACTIVE'" &&
              /\bWHEN\s+\(+[Nn][Ee][Ww]\.state\s*=\s*'ACTIVE'::text\)+\s+EXECUTE FUNCTION/u.test(
                trigger.definition,
              );
        return (
          trigger.function_oid !== fn?.function_oid ||
          trigger.type !== expected.type ||
          trigger.enabled !== "O" ||
          trigger.deferrable !== expected.deferrable ||
          trigger.initially_deferred !== expected.initiallyDeferred ||
          !validWhen ||
          !trigger.no_args
        );
      }) ||
      m04Triggers.length !== expectedTriggers.size ||
      m04Triggers.some((trigger) => {
        const expected = expectedTriggers.get(trigger.name);
        if (expected === undefined) return true;
        const relation = relations.find((row) => row.relname === expected.relation);
        const fn = functions.find((row) => row.signature === `${expected.functionName}()`);
        return (
          trigger.relation_oid !== relation?.relation_oid ||
          trigger.function_oid !== fn?.function_oid ||
          trigger.type !== expected.type ||
          trigger.enabled !== "O" ||
          trigger.deferrable !== expected.deferrable ||
          trigger.initially_deferred !== expected.initiallyDeferred ||
          !trigger.no_when ||
          !trigger.no_args
        );
      })
    )
      drift();
    const identity: RuntimeCatalogIdentity = {
      namespaceOid,
      relationOids: new Map(relations.map((relation) => [relation.relname, relation.relation_oid])),
      functionIdentities: new Map(
        functions
          .filter((fn) => (RUNTIME_FUNCTIONS as readonly string[]).includes(fn.signature))
          .map((fn) => [
            fn.signature,
            `${fn.function_oid}:${fn.definition_hash}:${String(fn.security_definer)}:${String(fn.owner_matches_migration)}:${JSON.stringify(fn.settings)}`,
          ]),
      ),
      triggerIdentities: new Map(
        triggerRows.map((trigger) => [`${trigger.relation}.${trigger.name}`, trigger.trigger_oid]),
      ),
    };
    const prior = this.#startupCatalog;
    if (
      prior !== undefined &&
      (prior.namespaceOid !== identity.namespaceOid ||
        RUNTIME_RELATIONS.some(
          (name) => prior.relationOids.get(name) !== identity.relationOids.get(name),
        ) ||
        RUNTIME_FUNCTIONS.some(
          (name) => prior.functionIdentities.get(name) !== identity.functionIdentities.get(name),
        ) ||
        [...prior.triggerIdentities].some(
          ([name, oid]) => identity.triggerIdentities.get(name) !== oid,
        ))
    )
      drift();
    this.#startupCatalog ??= identity;
  }

  private async lockRelations(client: PoolClient, names: readonly string[]): Promise<void> {
    for (const name of names)
      await client.query(`LOCK TABLE ${this.#schemaSql}.${name} IN ACCESS SHARE MODE`);
    const expectedOids = names.map((name) => {
      const oid = this.#startupCatalog?.relationOids.get(name);
      if (oid === undefined)
        throw new PersistenceIntegrityError("M04_DATABASE_SCHEMA_INVALID", "DATABASE", null);
      return oid;
    });
    const held = await client.query<{ relation_oid: string }>(
      `SELECT relation::text relation_oid FROM pg_locks
        WHERE pid=pg_backend_pid() AND locktype='relation' AND granted
          AND mode='AccessShareLock' AND relation=ANY($1::oid[])`,
      [expectedOids],
    );
    const heldOids = new Set(held.rows.map((row) => row.relation_oid));
    if (expectedOids.some((oid) => !heldOids.has(oid)))
      throw new PersistenceIntegrityError("M04_DATABASE_SCHEMA_INVALID", "DATABASE", null);
    await this.assertRuntimeAuthority(client);
  }

  private async queryDomain<T extends QueryResultRow = QueryResultRow>(
    client: PoolClient,
    sql: string,
    values: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    await this.assertRuntimeAuthority(client);
    if (this.#preparedSequence >= 0xffffffff)
      throw new PersistenceIntegrityError("M04_DATABASE_ROLE_AUTHORITY_DRIFT", "DATABASE", null);
    this.#preparedSequence += 1;
    const result = await client.query<T>({
      name: `ai_ark_m04_${this.#preparedPrefix}_${this.#preparedSequence.toString(16).padStart(8, "0")}_${sha256(sql).slice(0, 24)}`,
      text: sql,
      values: [...values],
    });
    await this.assertRuntimeAuthority(client);
    return result;
  }

  public async persistAccepted(
    candidate: EvidenceBindingCandidateV1,
  ): Promise<EvidenceBindingResultV1> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.transaction(candidate);
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        // An advisory-lock waiter can retain the SERIALIZABLE snapshot established by
        // the lock statement.  The winner's immutable unique row is therefore exposed
        // to the waiter as 23505 rather than 40001.  Restart the complete transaction;
        // the replay lookup in the fresh snapshot then converges on the winner.
        if (code === "40001" || code === "23505") {
          if (attempt === 2) {
            if (code === "23505") {
              try {
                const collision = await this.findCollisionAfterUnique(candidate);
                if (collision !== undefined) return rejectCollision(candidate, collision);
              } catch (inspectionError) {
                return failure(candidate, "integrity", inspectionError);
              }
            }
            return failure(candidate, code === "23505" ? "integrity" : true, error);
          }
          continue;
        }
        if (code === "40003") return failure(candidate, "serialization");
        const message = error instanceof Error ? error.message : "";
        return failure(
          candidate,
          error instanceof PersistenceIntegrityError ||
            (message.startsWith("M04_") && /(?:CLOSURE|INTEGRITY|SCALAR|LINEAGE)/u.test(message))
            ? "integrity"
            : false,
          error,
        );
      }
    }
    return failure(candidate, true);
  }

  public async readAcceptedBinding(
    bindingId: string,
    expectedExtractionId: string,
    expectedBindingFingerprint: string,
  ): Promise<AcceptedBindingReadResultV1> {
    if (
      !/^bnd_[a-f0-9]{64}$/u.test(bindingId) ||
      !/^ext_[a-f0-9]{64}$/u.test(expectedExtractionId) ||
      !/^[a-f0-9]{64}$/u.test(expectedBindingFingerprint)
    )
      return { kind: "NOT_FOUND" };
    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch {
      return { kind: "UNAVAILABLE" };
    }
    try {
      await this.assertRuntimeAuthority(client);
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query(`SET LOCAL search_path TO ${this.#schemaSql}, public`);
      await this.lockRelations(client, CANONICAL_RELATIONS);
      const readResult = await readAndVerifyM04AcceptedBindingClosureV1(
        client,
        this.options.schema,
        bindingId,
        expectedExtractionId,
        expectedBindingFingerprint,
        (txClient, sql, queryValues) => this.queryDomain(txClient, sql, queryValues),
      );
      if (readResult.kind === "NOT_FOUND") {
        await client.query("ROLLBACK");
        return readResult;
      }
      await client.query("COMMIT");
      return readResult;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      const message = error instanceof Error ? error.message : "";
      return {
        kind:
          message === "M04_DATABASE_ROLE_AUTHORITY_DRIFT"
            ? "AUTHORITY_INVALID"
            : error instanceof PersistenceIntegrityError
              ? "INTEGRITY_FAILED"
              : "UNAVAILABLE",
      };
    } finally {
      client.release();
    }
  }

  private async findCollisionAfterUnique(
    candidate: EvidenceBindingCandidateV1,
  ): Promise<CanonicalCollisionV1 | undefined> {
    const client = await this.pool.connect();
    try {
      await this.assertRuntimeAuthority(client);
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY");
      await client.query(`SET LOCAL search_path TO ${this.#schemaSql}, public`);
      await this.lockRelations(client, CANONICAL_RELATIONS);
      const collision = await this.findCanonicalCollision(
        client,
        candidate,
        deriveAcceptedIdentity(candidate),
      );
      await client.query("ROLLBACK");
      return collision;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async transaction(
    candidate: EvidenceBindingCandidateV1,
  ): Promise<EvidenceBindingResultV1> {
    const encodedKey = encodeM04IdempotencyKeyForDatabase(candidate.request.idempotencyKey);
    const client = await this.pool.connect();
    const identity = deriveAcceptedIdentity(candidate);
    const locks = [
      {
        original: candidate.request.expectedResourceVersionIdentityId,
        database: candidate.request.expectedResourceVersionIdentityId,
      },
      { original: candidate.request.extractionId, database: candidate.request.extractionId },
      { original: candidate.request.idempotencyKey, database: encodedKey },
    ].sort((left, right) =>
      Buffer.compare(Buffer.from(left.original, "utf8"), Buffer.from(right.original, "utf8")),
    );
    try {
      await this.assertRuntimeAuthority(client);
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await client.query(`SET LOCAL search_path TO ${this.#schemaSql}, public`);
      for (const lock of locks) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [lock.database]);
      }
      await this.lockRelations(client, CANONICAL_RELATIONS);
      const validatedAssociations = new Map<string, ValidatedStoredAssociation>();
      const collision = await this.findCanonicalCollision(
        client,
        candidate,
        identity,
        validatedAssociations,
      );
      if (collision !== undefined) {
        await client.query("ROLLBACK");
        return rejectCollision(candidate, collision);
      }
      const validatedByKey = validatedAssociations.get(encodedKey);
      const byKey =
        validatedByKey?.row ??
        (await this.lookup(client, "request.idempotency_key=$1", [encodedKey]));
      if (byKey) {
        const validatedByKeyOrStored = validatedByKey ?? validateStoredAssociation(byKey);
        if (!bytesEqual(byKey.request_canonical_payload, candidate.requestCanonicalPayload)) {
          await client.query("ROLLBACK");
          return rejection(
            candidate,
            "IDEMPOTENCY_KEY_REUSED",
            byKey.request_fingerprint,
            candidate.requestFingerprint,
          );
        }
        const storedLogical = validatedByKeyOrStored.logicalPayload;
        if (
          byKey.canonical_payload_sha256 === candidate.bundleCanonicalSha256 &&
          !bytesEqual(byKey.bundle_payload, candidate.bundleCanonicalPayload)
        ) {
          await client.query("ROLLBACK");
          return rejection(
            candidate,
            "CONTENT_HASH_COLLISION",
            byKey.canonical_payload_sha256,
            candidate.bundleCanonicalSha256,
          );
        }
        if (!bytesEqual(storedLogical, candidate.logicalPayload)) {
          await client.query("ROLLBACK");
          return rejection(
            candidate,
            "CONTENT_HASH_COLLISION",
            candidate.logicalPayloadSha256,
            candidate.logicalPayloadSha256,
          );
        }
        await client.query("ROLLBACK");
        return validatedByKeyOrStored.accepted;
      }
      const semanticRows = await this.lookupMany(
        client,
        "request.semantic_request_fingerprint=$1",
        [candidate.semanticRequestFingerprint],
      );
      const candidateSemantic = semanticBytes(Buffer.from(candidate.requestCanonicalPayload));
      for (const row of semanticRows) {
        if (!bytesEqual(semanticBytes(row.request_canonical_payload), candidateSemantic)) {
          await client.query("ROLLBACK");
          return rejection(
            candidate,
            "CONTENT_HASH_COLLISION",
            row.semantic_request_fingerprint,
            candidate.semanticRequestFingerprint,
          );
        }
      }
      const semanticReplay = semanticRows[0];
      if (semanticReplay !== undefined) {
        const row = semanticReplay;
        const storedLogical = logicalBytesFromStored(row);
        if (
          row.canonical_payload_sha256 === candidate.bundleCanonicalSha256 &&
          !bytesEqual(row.bundle_payload, candidate.bundleCanonicalPayload)
        ) {
          await client.query("ROLLBACK");
          return rejection(
            candidate,
            "CONTENT_HASH_COLLISION",
            row.canonical_payload_sha256,
            candidate.bundleCanonicalSha256,
          );
        }
        if (!bytesEqual(storedLogical, candidate.logicalPayload)) {
          await client.query("ROLLBACK");
          return rejection(
            candidate,
            "CONTENT_HASH_COLLISION",
            candidate.logicalPayloadSha256,
            candidate.logicalPayloadSha256,
          );
        }
        const validatedReplay = acceptedFromStored(row);
        await this.insertRequestAssociation(client, candidate, row.binding_id, row.result_id);
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        await this.assertRuntimeAuthority(client);
        await client.query("COMMIT");
        return validatedReplay;
      }
      const byExtraction = await this.lookup(client, "result.extraction_id=$1", [
        candidate.request.extractionId,
      ]);
      if (byExtraction) {
        if (
          byExtraction.logical_payload_sha256 === candidate.logicalPayloadSha256 &&
          !bytesEqual(logicalBytesFromStored(byExtraction), candidate.logicalPayload)
        ) {
          await client.query("ROLLBACK");
          return rejection(
            candidate,
            "CONTENT_HASH_COLLISION",
            byExtraction.logical_payload_sha256,
            candidate.logicalPayloadSha256,
          );
        }
        await client.query("ROLLBACK");
        return rejection(
          candidate,
          "BINDING_REQUEST_MISMATCH",
          byExtraction.semantic_request_fingerprint,
          candidate.semanticRequestFingerprint,
        );
      }
      const sharedIdentity = this.#startupCatalog?.functionIdentities.get(
        "m03_m04_lock_predecessor_shared()",
      );
      if (sharedIdentity === undefined)
        throw new PersistenceIntegrityError("M04_DATABASE_ROLE_AUTHORITY_DRIFT", "DATABASE", null);
      const [sharedOid, sharedDefinitionSha256] = sharedIdentity.split(":");
      const sharedLock = await this.queryDomain<{ epoch: string | null }>(
        client,
        `SELECT CASE
           WHEN to_regprocedure($1)::oid=$2::oid
            AND encode(pg_catalog.sha256(convert_to(pg_get_functiondef($2::oid),'UTF8')),'hex')=$3
           THEN ${this.#schemaSql}.m03_m04_lock_predecessor_shared()
           ELSE NULL END AS epoch`,
        [`${this.#schemaSql}.m03_m04_lock_predecessor_shared()`, sharedOid, sharedDefinitionSha256],
      );
      if (sharedLock.rows[0]?.epoch == null)
        throw new PersistenceIntegrityError("M04_DATABASE_ROLE_AUTHORITY_DRIFT", "DATABASE", null);
      await this.lockRelations(client, PREDECESSOR_RELATIONS);
      const predecessor = await this.readPredecessor(client, candidate);
      if (!predecessor.current) {
        await client.query("ROLLBACK");
        return rejection(
          candidate,
          "PREDECESSOR_NOT_CURRENT",
          predecessor.expectedFingerprint,
          predecessor.actualFingerprint,
          predecessor.subjectId,
        );
      }
      const fencedCollision = await this.findCanonicalCollision(client, candidate, identity);
      if (fencedCollision !== undefined) {
        await client.query("ROLLBACK");
        return rejectCollision(candidate, fencedCollision);
      }
      const accepted = await this.insertBinding(client, candidate, identity);
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await this.assertRuntimeAuthority(client);
      await client.query("COMMIT");
      return accepted;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async readPredecessor(
    client: PoolClient,
    candidate: EvidenceBindingCandidateV1,
  ): Promise<{ readonly current: true } | ({ readonly current: false } & PredecessorMismatchV1)> {
    const result = await readAndVerifyM02PredecessorClosureV1(
      client,
      this.options.schema,
      {
        bundle: candidate.bundle,
        expectedPredecessorState: candidate.request.expectedPredecessorState,
      },
      (txClient, sql, values) => this.queryDomain(txClient, sql, values),
    );
    if (result.current) {
      return { current: true };
    }
    return {
      current: false,
      subjectId: result.subjectId,
      expectedFingerprint: result.expectedFingerprint,
      actualFingerprint: result.actualFingerprint,
    };
  }

  private async findCanonicalCollision(
    client: PoolClient,
    candidate: EvidenceBindingCandidateV1,
    identity: DerivedAcceptedIdentityV1,
    validatedAssociations?: Map<string, ValidatedStoredAssociation>,
  ): Promise<CanonicalCollisionV1 | undefined> {
    let firstContentCollision: CanonicalCollisionV1 | undefined;
    const validatedClosure = new Set<string>();
    const rememberValidatedClosure = (
      associations: readonly StoredBindingRow[],
    ): ValidatedStoredAssociation | undefined => {
      // These aliases are learned only from complete, validated associations in
      // this preflight's serializable snapshot. Never reuse across preflights.
      // Keep at most two parsed contexts, not one large bundle per request alias.
      let firstValidated: ValidatedStoredAssociation | undefined;
      let exactKeyValidated: ValidatedStoredAssociation | undefined;
      const encodedCandidateKey = encodeM04IdempotencyKeyForDatabase(
        candidate.request.idempotencyKey,
      );
      for (const association of associations) {
        const validated = validateStoredAssociation(association);
        firstValidated ??= validated;
        if (association.idempotency_key === encodedCandidateKey) exactKeyValidated = validated;
      }
      // No alias or replay context is published until every association passes.
      for (const association of associations) {
        validatedClosure.add(`request.id=$1:${association.request_id}`);
        validatedClosure.add(`result.id=$1:${association.result_id}`);
        validatedClosure.add(`result.extraction_id=$1:${association.extraction_id}`);
      }
      // The caller still completes all collision preflight and byte comparisons
      // before serving this exact-key replay.
      if (exactKeyValidated !== undefined)
        validatedAssociations?.set(encodedCandidateKey, exactKeyValidated);
      return firstValidated;
    };
    const linkParentExtraction = new Map<string, string>();
    const validateMatchedClosure = async (
      kind: CanonicalCollisionV1["kind"],
      row: { id: string; [column: string]: unknown },
    ): Promise<void> => {
      let predicate: string;
      let value: string;
      if (kind === "REQUEST_ASSOCIATION") {
        predicate = "request.id=$1";
        value = row.id;
      } else if (kind === "BINDING_RESULT") {
        predicate = "result.id=$1";
        value = row.id;
      } else {
        let extractionId = row.extraction_id;
        if (kind === "LINK") {
          const claimId = row.claim_id;
          if (typeof claimId !== "string")
            throw new PersistenceIntegrityError("M04_STORED_MATCH_CLOSURE_INVALID", kind, row.id);
          extractionId = linkParentExtraction.get(claimId);
          if (extractionId === undefined) {
            const parent = await this.queryDomain<{ extraction_id: string }>(
              client,
              `SELECT extraction_id FROM ${this.#schemaSql}.m04_claims WHERE id=$1`,
              [claimId],
            );
            extractionId = parent.rows[0]?.extraction_id;
            if (typeof extractionId === "string") linkParentExtraction.set(claimId, extractionId);
          }
        }
        if (typeof extractionId !== "string")
          throw new PersistenceIntegrityError("M04_STORED_MATCH_CLOSURE_INVALID", kind, row.id);
        predicate = "result.extraction_id=$1";
        value = extractionId;
      }
      const key = `${predicate}:${value}`;
      if (validatedClosure.has(key)) return;
      const closure = await this.lookupMany(client, predicate, [value]);
      if (closure.length === 0)
        throw new PersistenceIntegrityError("M04_STORED_MATCH_CLOSURE_INVALID", kind, row.id);
      try {
        rememberValidatedClosure(closure);
      } catch {
        throw new PersistenceIntegrityError("M04_STORED_MATCH_CLOSURE_INVALID", kind, row.id);
      }
      validatedClosure.add(key);
    };
    const bundles = await this.queryDomain<{
      extraction_id: string;
      canonical_payload_sha256: string;
      m02_input_projection_fingerprint: string;
      m03_input_fingerprint: string;
      m03_output_fingerprint: string;
      logical_payload_sha256: string;
      payload: Buffer;
    }>(
      client,
      `SELECT bundle.extraction_id,bundle.canonical_payload_sha256,
              bundle.m02_input_projection_fingerprint,bundle.m03_input_fingerprint,
              bundle.m03_output_fingerprint,bundle.logical_payload_sha256,
              string_agg(chunk.chunk_bytes,''::bytea ORDER BY chunk.chunk_ordinal) payload
         FROM ${this.#schemaSql}.m03_extraction_bundles bundle
         JOIN ${this.#schemaSql}.m03_extraction_bundle_chunks chunk ON chunk.extraction_id=bundle.extraction_id
        WHERE bundle.extraction_id=$1 OR bundle.canonical_payload_sha256=$2
           OR bundle.m02_input_projection_fingerprint=$3 OR bundle.m03_input_fingerprint=$4
           OR bundle.m03_output_fingerprint=$5 OR bundle.logical_payload_sha256=$6
        GROUP BY bundle.extraction_id
        ORDER BY bundle.extraction_id COLLATE pg_catalog."C"`,
      [
        candidate.bundle.extractionId,
        candidate.bundleCanonicalSha256,
        candidate.bundle.m02InputProjectionFingerprint,
        candidate.bundle.inputFingerprint,
        candidate.bundle.outputFingerprint,
        candidate.logicalPayloadSha256,
      ],
    );
    for (const row of bundles.rows) {
      const closure = await this.lookupMany(client, "result.extraction_id=$1", [row.extraction_id]);
      if (closure.length === 0)
        throw new PersistenceIntegrityError(
          "M04_STORED_BUNDLE_CLOSURE_INVALID",
          "BUNDLE",
          row.extraction_id,
        );
      const firstValidated = rememberValidatedClosure(closure);
      // Reuse a bundle only after every association's complete retained closure
      // validates, and every independently selected bundle field and byte agrees.
      // This is local to this preflight/snapshot, never a cross-request cache.
      if (
        firstValidated === undefined ||
        !closure.every(
          (association) =>
            association.extraction_id === row.extraction_id &&
            association.canonical_payload_sha256 === row.canonical_payload_sha256 &&
            association.m02_input_projection_fingerprint === row.m02_input_projection_fingerprint &&
            association.m03_input_fingerprint === row.m03_input_fingerprint &&
            association.m03_output_fingerprint === row.m03_output_fingerprint &&
            association.logical_payload_sha256 === row.logical_payload_sha256 &&
            bytesEqual(association.bundle_payload, row.payload),
        )
      )
        throw new PersistenceIntegrityError(
          "M04_STORED_BUNDLE_INTEGRITY",
          "BUNDLE",
          row.extraction_id,
        );
      const value = firstValidated.bundle;
      const sameInputComponents =
        bytesEqual(
          canonicalBytes(value.m02InputProjection),
          canonicalBytes(candidate.bundle.m02InputProjection),
        ) &&
        bytesEqual(
          canonicalBytes(value.expectedPredecessorState),
          canonicalBytes(candidate.bundle.expectedPredecessorState),
        ) &&
        bytesEqual(
          canonicalBytes(value.analysisConfiguration),
          canonicalBytes(candidate.bundle.analysisConfiguration),
        );
      const sameExtractionPreimage = bytesEqual(
        canonicalBytes({
          resourceVersionIdentityId: value.m02.resourceVersionIdentityId,
          resourceVersionObservationId: value.m02.resourceVersionObservationId,
          inputFingerprint: value.inputFingerprint,
          analysisResultFingerprint: value.analysisResultFingerprint,
        }),
        canonicalBytes({
          resourceVersionIdentityId: candidate.bundle.m02.resourceVersionIdentityId,
          resourceVersionObservationId: candidate.bundle.m02.resourceVersionObservationId,
          inputFingerprint: candidate.bundle.inputFingerprint,
          analysisResultFingerprint: candidate.bundle.analysisResultFingerprint,
        }),
      );
      const outputPreimage = (bundle: typeof value) => {
        const { outputFingerprint: _fingerprint, ...preimage } = m03LogicalProjection(bundle);
        void _fingerprint;
        return canonicalBytes(preimage);
      };
      const collisionDomain = [
        {
          matched: row.extraction_id === candidate.bundle.extractionId && !sameExtractionPreimage,
          fingerprint: candidate.bundle.extractionId.slice(4),
        },
        {
          matched:
            row.canonical_payload_sha256 === candidate.bundleCanonicalSha256 &&
            !bytesEqual(row.payload, candidate.bundleCanonicalPayload),
          fingerprint: candidate.bundleCanonicalSha256,
        },
        {
          matched:
            row.m02_input_projection_fingerprint ===
              candidate.bundle.m02InputProjectionFingerprint &&
            !bytesEqual(
              canonicalBytes(value.m02InputProjection),
              canonicalBytes(candidate.bundle.m02InputProjection),
            ),
          fingerprint: candidate.bundle.m02InputProjectionFingerprint,
        },
        {
          matched:
            row.m03_input_fingerprint === candidate.bundle.inputFingerprint && !sameInputComponents,
          fingerprint: candidate.bundle.inputFingerprint,
        },
        {
          matched:
            row.m03_output_fingerprint === candidate.bundle.outputFingerprint &&
            !bytesEqual(outputPreimage(value), outputPreimage(candidate.bundle)),
          fingerprint: candidate.bundle.outputFingerprint,
        },
        {
          matched:
            row.logical_payload_sha256 === candidate.logicalPayloadSha256 &&
            !bytesEqual(canonicalBytes(m03LogicalProjection(value)), candidate.logicalPayload),
          fingerprint: candidate.logicalPayloadSha256,
        },
      ].find((domain) => domain.matched);
      if (collisionDomain !== undefined && firstContentCollision === undefined)
        firstContentCollision = {
          stage: "BUNDLE",
          kind: "BUNDLE",
          subjectId: row.extraction_id,
          fingerprint: collisionDomain.fingerprint,
        };
    }
    const requestId = `m4q_${sha256(
      canonicalJsonM03({
        schemaVersion: "M04_REQUEST_RECORD_ID_V1",
        requestFingerprint: candidate.requestFingerprint,
      }),
    )}`;
    const checks: readonly {
      table: string;
      idColumn: string;
      fingerprintColumn: string;
      payloadColumn: string;
      id: string;
      fingerprint: string;
      payload: Uint8Array | (() => Uint8Array);
      alternates: readonly { column: string; value: string | number }[];
      stage: "PROJECTION" | "PERSISTENCE";
      kind:
        "REQUEST_ASSOCIATION" | "EVIDENCE" | "CLAIM" | "LINK" | "COMPLETENESS" | "BINDING_RESULT";
    }[] = [
      {
        table: "m04_binding_requests",
        idColumn: "id",
        fingerprintColumn: "request_fingerprint",
        payloadColumn: "request_canonical_payload",
        id: requestId,
        fingerprint: candidate.requestFingerprint,
        payload: candidate.requestCanonicalPayload,
        alternates: [],
        stage: "PERSISTENCE",
        kind: "REQUEST_ASSOCIATION",
      },
      ...candidate.evidenceItems.map((record) => ({
        table: "m04_evidence_items",
        idColumn: "id",
        fingerprintColumn: "record_fingerprint",
        payloadColumn: "canonical_payload",
        id: record.id,
        fingerprint: record.recordFingerprint,
        payload: canonicalBytes(record),
        alternates: [
          { column: "extraction_id", value: record.extractionId },
          { column: "m03_source_reference_id", value: record.m03SourceReferenceId },
        ],
        stage: "PROJECTION" as const,
        kind: "EVIDENCE" as const,
      })),
      ...candidate.claims.map((record) => ({
        table: "m04_claims",
        idColumn: "id",
        fingerprintColumn: "record_fingerprint",
        payloadColumn: "canonical_payload",
        id: record.id,
        fingerprint: record.recordFingerprint,
        payload: canonicalBytes(record),
        alternates: [
          { column: "extraction_id", value: record.extractionId },
          { column: "field_key", value: record.fieldKey },
        ],
        stage: "PROJECTION" as const,
        kind: "CLAIM" as const,
      })),
      ...candidate.links.map((record) => ({
        table: "m04_claim_evidence_links",
        idColumn: "id",
        fingerprintColumn: "record_fingerprint",
        payloadColumn: "canonical_payload",
        id: record.id,
        fingerprint: record.recordFingerprint,
        // Fresh bindings have no incumbent link rows; defer their payload bytes
        // until a collision actually needs the exact comparison.
        payload: () => canonicalBytes(record),
        alternates: [
          { column: "claim_id", value: record.claimId },
          { column: "evidence_item_id", value: record.evidenceItemId },
          { column: "ordinal", value: record.ordinal },
        ],
        stage: "PROJECTION" as const,
        kind: "LINK" as const,
      })),
      {
        table: "m04_completeness_snapshots",
        idColumn: "id",
        fingerprintColumn: "record_fingerprint",
        payloadColumn: "canonical_payload",
        id: candidate.completeness.id,
        fingerprint: candidate.completeness.recordFingerprint,
        payload: canonicalBytes(candidate.completeness),
        alternates: [{ column: "extraction_id", value: candidate.bundle.extractionId }],
        stage: "PROJECTION",
        kind: "COMPLETENESS",
      },
      {
        table: "m04_binding_results",
        idColumn: "id",
        fingerprintColumn: "result_fingerprint",
        payloadColumn: "canonical_payload",
        id: identity.resultId,
        fingerprint: identity.resultFingerprint,
        payload: canonicalBytes(identity.resultCore),
        alternates: [
          { column: "binding_id", value: identity.bindingId },
          { column: "extraction_id", value: candidate.bundle.extractionId },
          { column: "completeness_id", value: candidate.completeness.id },
        ],
        stage: "PERSISTENCE",
        kind: "BINDING_RESULT",
      },
    ];
    let firstAlternateConflict: CanonicalCollisionV1 | undefined;
    type CollisionCheck = (typeof checks)[number];
    interface CollisionRow {
      id: string;
      fingerprint: string;
      payload: Buffer;
      [column: string]: unknown;
    }
    const rowsByCheck = new Map<CollisionCheck, readonly CollisionRow[]>();
    const alternateKeys = (kind: CollisionCheck["kind"]): readonly (readonly string[])[] => {
      switch (kind) {
        case "EVIDENCE":
          return [["extraction_id", "m03_source_reference_id"]];
        case "CLAIM":
          return [["extraction_id", "field_key"]];
        case "LINK":
          return [
            ["claim_id", "evidence_item_id"],
            ["claim_id", "ordinal"],
          ];
        case "COMPLETENESS":
          return [["extraction_id"]];
        case "BINDING_RESULT":
          return [["binding_id"], ["extraction_id"], ["completeness_id"]];
        case "REQUEST_ASSOCIATION":
          return [];
      }
    };
    for (const kind of [
      "REQUEST_ASSOCIATION",
      "EVIDENCE",
      "CLAIM",
      "LINK",
      "COMPLETENESS",
      "BINDING_RESULT",
    ] as const) {
      const kindChecks = checks.filter((check) => check.kind === kind);
      for (let offset = 0; offset < kindChecks.length; offset += 4096) {
        const batch = kindChecks.slice(offset, offset + 4096);
        const first = batch[0];
        if (first === undefined) continue;
        const extraColumns =
          kind === "REQUEST_ASSOCIATION"
            ? ["result_id"]
            : kind === "EVIDENCE"
              ? [
                  "source_snapshot_id",
                  "source_revision",
                  "source_entry_id",
                  "source_document_id",
                  "evidence_type",
                ]
              : kind === "CLAIM"
                ? ["resource_identity_id", "resource_version_identity_id", "status", "claim_class"]
                : kind === "LINK"
                  ? ["m03_source_reference_id", "relationship"]
                  : kind === "COMPLETENESS"
                    ? ["coverage_basis_points", "m05_progression"]
                    : ["kind"];
        const projectedColumns = [
          ...new Set([...first.alternates.map(({ column }) => column), ...extraColumns]),
        ];
        const broadColumns =
          kind === "BINDING_RESULT"
            ? ["binding_id", "extraction_id", "completeness_id"]
            : first.alternates[0] === undefined
              ? []
              : [first.alternates[0].column];
        const broadValues = broadColumns.map((column) => [
          ...new Set(
            batch.map((check) => check.alternates.find((item) => item.column === column)?.value),
          ),
        ]);
        const predicates = [
          `${first.idColumn}=ANY($1::text[])`,
          `${first.fingerprintColumn}=ANY($2::text[])`,
          ...broadColumns.map(
            (column, index) =>
              `${column}=ANY($${String(index + 3)}::${column === "ordinal" ? "integer" : "text"}[])`,
          ),
        ];
        const result = await this.queryDomain<CollisionRow>(
          client,
          `SELECT ${first.idColumn} id,${first.fingerprintColumn} fingerprint,${first.payloadColumn} payload${
            projectedColumns.length === 0 ? "" : `,${projectedColumns.join(",")}`
          } FROM ${this.#schemaSql}.${first.table}
            WHERE ${predicates.join(" OR ")}
            ORDER BY ${first.idColumn} COLLATE pg_catalog."C"`,
          [batch.map(({ id }) => id), batch.map(({ fingerprint }) => fingerprint), ...broadValues],
        );
        const byId = new Map<string, CollisionRow[]>();
        const byFingerprint = new Map<string, CollisionRow[]>();
        const alternateIndexes = alternateKeys(kind).map(() => new Map<string, CollisionRow[]>());
        const add = (index: Map<string, CollisionRow[]>, key: string, row: CollisionRow) => {
          const prior = index.get(key);
          if (prior === undefined) index.set(key, [row]);
          else prior.push(row);
        };
        for (const row of result.rows) {
          add(byId, row.id, row);
          add(byFingerprint, row.fingerprint, row);
          for (const [index, columns] of alternateKeys(kind).entries()) {
            const target = alternateIndexes[index];
            if (target !== undefined)
              add(target, JSON.stringify(columns.map((column) => row[column])), row);
          }
        }
        for (const check of batch) {
          const matches = new Map<string, CollisionRow>();
          for (const row of [
            ...(byId.get(check.id) ?? []),
            ...(byFingerprint.get(check.fingerprint) ?? []),
          ])
            matches.set(row.id, row);
          for (const [index, columns] of alternateKeys(kind).entries()) {
            const key = JSON.stringify(
              columns.map(
                (column) => check.alternates.find((item) => item.column === column)?.value,
              ),
            );
            for (const row of alternateIndexes[index]?.get(key) ?? []) matches.set(row.id, row);
          }
          rowsByCheck.set(
            check,
            [...matches.values()].sort((left, right) =>
              Buffer.compare(Buffer.from(left.id, "utf8"), Buffer.from(right.id, "utf8")),
            ),
          );
        }
      }
    }
    for (const check of checks) {
      const rows = rowsByCheck.get(check) ?? [];
      if (rows.length === 0) continue;
      const expectedPayload = typeof check.payload === "function" ? check.payload() : check.payload;
      for (const row of rows) await validateMatchedClosure(check.kind, row);
      const contentCollision = rows.find(
        (row) =>
          (row.id === check.id ||
            row.fingerprint === check.fingerprint ||
            (check.kind === "BINDING_RESULT" && row.binding_id === identity.bindingId)) &&
          !bytesEqual(row.payload, expectedPayload),
      );
      if (contentCollision !== undefined && firstContentCollision === undefined)
        firstContentCollision = {
          stage: check.stage,
          kind: check.kind,
          subjectId: contentCollision.id,
          fingerprint:
            check.kind === "BINDING_RESULT" && contentCollision.binding_id === identity.bindingId
              ? identity.bindingId.slice(4)
              : contentCollision.id === check.id
                ? check.id.slice(4)
                : check.fingerprint,
        };
      if (firstAlternateConflict !== undefined || check.alternates.length === 0) continue;
      const alternateKinds: readonly {
        kind: M04AlternateUniqueKeyKindV1;
        columns: readonly string[];
      }[] =
        check.kind === "EVIDENCE"
          ? [
              {
                kind: "EVIDENCE_EXTRACTION_REFERENCE",
                columns: ["extraction_id", "m03_source_reference_id"],
              },
            ]
          : check.kind === "CLAIM"
            ? [{ kind: "CLAIM_EXTRACTION_FIELD", columns: ["extraction_id", "field_key"] }]
            : check.kind === "LINK"
              ? [
                  { kind: "LINK_CLAIM_EVIDENCE", columns: ["claim_id", "evidence_item_id"] },
                  { kind: "LINK_CLAIM_ORDINAL", columns: ["claim_id", "ordinal"] },
                ]
              : check.kind === "COMPLETENESS"
                ? [{ kind: "COMPLETENESS_EXTRACTION", columns: ["extraction_id"] }]
                : check.kind === "BINDING_RESULT"
                  ? [
                      { kind: "RESULT_EXTRACTION", columns: ["extraction_id"] },
                      { kind: "RESULT_COMPLETENESS", columns: ["completeness_id"] },
                    ]
                  : [];
      for (const alternate of alternateKinds) {
        for (const row of rows) {
          if (bytesEqual(row.payload, expectedPayload)) continue;
          if (
            alternate.columns.every(
              (column) =>
                row[column] === check.alternates.find((item) => item.column === column)?.value,
            )
          ) {
            validateAlternateIncumbent(check.kind, row);
            firstAlternateConflict = {
              stage: check.stage,
              kind: check.kind,
              subjectId: row.id,
              fingerprint: row.fingerprint,
              incomingFingerprint: check.fingerprint,
              alternateKeyKind: alternate.kind,
            };
            break;
          }
        }
        if (firstAlternateConflict !== undefined) break;
      }
    }
    return firstContentCollision ?? firstAlternateConflict;
  }

  private async lookup(
    client: PoolClient,
    predicate: string,
    values: readonly unknown[],
  ): Promise<StoredBindingRow | undefined> {
    return (await this.lookupMany(client, predicate, values))[0];
  }

  private async lookupMany(
    client: PoolClient,
    predicate: string,
    values: readonly unknown[],
  ): Promise<StoredBindingRow[]> {
    return lookupStoredBindingRowsV1(
      client,
      this.options.schema,
      predicate,
      values,
      (txClient, sql, queryValues) => this.queryDomain(txClient, sql, queryValues),
    );
  }

  private async insertRequestAssociation(
    client: PoolClient,
    candidate: EvidenceBindingCandidateV1,
    bindingId: string,
    resultId: string,
  ): Promise<void> {
    const requestRecordId = `m4q_${sha256(canonicalJsonM03({ schemaVersion: "M04_REQUEST_RECORD_ID_V1", requestFingerprint: candidate.requestFingerprint }))}`;
    await this.queryDomain(
      client,
      `INSERT INTO ${this.#schemaSql}.m04_binding_requests
        (id,idempotency_key,request_fingerprint,semantic_request_fingerprint,request_payload_sha256,
         request_payload_byte_length,request_canonical_payload,binding_id,result_id,created_at)
       VALUES ($1,$2,$3,$4,$3,$5,$6,$7,$8,$9)`,
      [
        requestRecordId,
        encodeM04IdempotencyKeyForDatabase(candidate.request.idempotencyKey),
        candidate.requestFingerprint,
        candidate.semanticRequestFingerprint,
        candidate.requestCanonicalPayload.byteLength,
        Buffer.from(candidate.requestCanonicalPayload),
        bindingId,
        resultId,
        this.now(),
      ],
    );
  }

  private async insertCanonicalRows<T>(
    client: PoolClient,
    statementPrefix: string,
    rows: readonly T[],
    valuesForRow: (row: T) => readonly unknown[],
  ): Promise<void> {
    // One checked, named statement per bounded batch preserves the before/after
    // authority and OID checks while avoiding an unbounded statement count.
    for (let offset = 0; offset < rows.length; offset += 4096) {
      const batch = rows.slice(offset, offset + 4096).map(valuesForRow);
      const width = batch[0]?.length;
      if (width === undefined || width === 0 || batch.some((row) => row.length !== width))
        throw new PersistenceIntegrityError("M04_DATABASE_SCHEMA_INVALID", "DATABASE", null);
      const placeholders = batch.map(
        (_, index) =>
          `(${Array.from({ length: width }, (_unused, ordinal) => `$${String(index * width + ordinal + 1)}`).join(",")})`,
      );
      await this.queryDomain(
        client,
        `${statementPrefix} VALUES ${placeholders.join(",")}`,
        batch.flat(),
      );
    }
  }

  private async insertBinding(
    client: PoolClient,
    candidate: EvidenceBindingCandidateV1,
    identity: DerivedAcceptedIdentityV1,
  ): Promise<EvidenceBindingResultV1> {
    const chunks: Buffer[] = [];
    for (let offset = 0; offset < candidate.bundleCanonicalPayload.byteLength; offset += 1_048_576)
      chunks.push(Buffer.from(candidate.bundleCanonicalPayload.slice(offset, offset + 1_048_576)));
    await this.queryDomain(
      client,
      `INSERT INTO ${this.#schemaSql}.m03_extraction_bundles
       (extraction_id,resource_identity_id,resource_version_identity_id,source_snapshot_id,source_revision,
        m02_input_projection_fingerprint,m03_input_fingerprint,m03_output_fingerprint,
        logical_payload_sha256,canonical_payload_sha256,canonical_payload_byte_length,
        canonical_payload_chunk_count,persisted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        candidate.bundle.extractionId,
        candidate.bundle.m02.resourceIdentityId,
        candidate.bundle.m02.resourceVersionIdentityId,
        candidate.bundle.m02.sourceSnapshotId,
        candidate.bundle.m02.sourceRevision,
        candidate.bundle.m02InputProjectionFingerprint,
        candidate.bundle.inputFingerprint,
        candidate.bundle.outputFingerprint,
        candidate.logicalPayloadSha256,
        candidate.bundleCanonicalSha256,
        candidate.bundleCanonicalPayload.byteLength,
        chunks.length,
        this.now(),
      ],
    );
    for (const [ordinal, chunk] of chunks.entries())
      await this.queryDomain(
        client,
        `INSERT INTO ${this.#schemaSql}.m03_extraction_bundle_chunks(extraction_id,chunk_ordinal,chunk_bytes,chunk_sha256)
         VALUES ($1,$2,$3,$4)`,
        [candidate.bundle.extractionId, ordinal, chunk, sha256(chunk)],
      );
    await this.insertCanonicalRows(
      client,
      `INSERT INTO ${this.#schemaSql}.m04_evidence_items
         (id,extraction_id,m03_source_reference_id,source_snapshot_id,source_revision,source_entry_id,
          source_document_id,evidence_type,canonical_payload,record_fingerprint,created_at)`,
      candidate.evidenceItems,
      (item) => [
        item.id,
        item.extractionId,
        item.m03SourceReferenceId,
        item.sourceSnapshotId,
        item.sourceRevision,
        item.sourceEntryIdOrNull,
        item.sourceDocumentIdOrNull,
        item.evidenceType,
        canonicalBytes(item),
        item.recordFingerprint,
        this.now(),
      ],
    );
    await this.insertCanonicalRows(
      client,
      `INSERT INTO ${this.#schemaSql}.m04_claims
         (id,extraction_id,resource_identity_id,resource_version_identity_id,field_key,status,claim_class,
          canonical_payload,record_fingerprint,created_at)`,
      candidate.claims,
      (claim) => [
        claim.id,
        claim.extractionId,
        claim.resourceIdentityId,
        claim.resourceVersionIdentityId,
        claim.fieldKey,
        claim.status,
        claim.claimClass,
        canonicalBytes(claim),
        claim.recordFingerprint,
        this.now(),
      ],
    );
    await this.insertCanonicalRows(
      client,
      `INSERT INTO ${this.#schemaSql}.m04_claim_evidence_links
         (id,claim_id,evidence_item_id,m03_source_reference_id,ordinal,relationship,canonical_payload,record_fingerprint,created_at)`,
      candidate.links,
      (link) => [
        link.id,
        link.claimId,
        link.evidenceItemId,
        link.m03SourceReferenceId,
        link.ordinal,
        link.relationship,
        canonicalBytes(link),
        link.recordFingerprint,
        this.now(),
      ],
    );
    await this.queryDomain(
      client,
      `INSERT INTO ${this.#schemaSql}.m04_completeness_snapshots
       (id,extraction_id,canonical_payload,coverage_basis_points,m05_progression,record_fingerprint,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        candidate.completeness.id,
        candidate.bundle.extractionId,
        canonicalBytes(candidate.completeness),
        candidate.completeness.coverageBasisPoints,
        candidate.completeness.m05Progression,
        candidate.completeness.recordFingerprint,
        this.now(),
      ],
    );
    const { bindingId, resultCore, resultId, resultFingerprint } = identity;
    await this.queryDomain(
      client,
      `INSERT INTO ${this.#schemaSql}.m04_binding_results
       (id,kind,binding_id,extraction_id,completeness_id,canonical_payload,result_fingerprint,created_at)
       VALUES ($1,'ACCEPTED',$2,$3,$4,$5,$6,$7)`,
      [
        resultId,
        bindingId,
        candidate.bundle.extractionId,
        candidate.completeness.id,
        canonicalBytes(resultCore),
        resultFingerprint,
        this.now(),
      ],
    );
    await this.insertRequestAssociation(client, candidate, bindingId, resultId);
    return {
      kind: "ACCEPTED",
      resultId,
      bindingId,
      extractionId: candidate.bundle.extractionId,
      completeness: candidate.completeness,
      replayed: false,
      resultFingerprint,
    };
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }
}
