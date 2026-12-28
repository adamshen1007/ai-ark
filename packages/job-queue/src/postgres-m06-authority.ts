import { AsyncLocalStorage } from "node:async_hooks";

import { compareUnsignedUtf8, type M06SerializableTxContextV1 } from "@ai-ark/contracts";
import type { Pool, PoolClient } from "pg";

import {
  loadM06ApiRuntimePrivilegesManifest,
  loadM06IdentityReadOverlayManifest,
  loadM06ProjectionRuntimePrivilegesManifest,
} from "./postgres-acl-closure.js";
import { quoteSqlSchemaIdentifier } from "./postgres-m04-closure-helpers.js";

export type M06PersistenceErrorCode =
  | "M06_DATABASE_ROLE_AUTHORITY_DRIFT"
  | "M06_LOCK_ORDER_VIOLATION"
  | "SERIALIZATION_RETRY_EXHAUSTED"
  | "PERSISTENCE_UNAVAILABLE"
  | "PERSISTENCE_INTEGRITY_FAILED"
  | "CONTENT_HASH_COLLISION"
  | "AUDIT_UNAVAILABLE"
  | "CONFLICT";

export class M06PersistenceError extends Error {
  public constructor(
    public readonly code: M06PersistenceErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = "M06PersistenceError";
  }
}

export class M06RetryableUniqueLossError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "M06RetryableUniqueLossError";
  }
}

export function databaseErrorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export async function safeRollback(client: PoolClient): Promise<void> {
  await client.query("ROLLBACK").catch(() => undefined);
}

const VALID_ROLE_PATTERN = /^[a-z][a-z0-9_]{0,62}$/u;

export function assertValidM06RoleName(role: string): string {
  if (!VALID_ROLE_PATTERN.test(role)) {
    throw new M06PersistenceError(
      "M06_DATABASE_ROLE_AUTHORITY_DRIFT",
      "M06_DATABASE_ROLE_AUTHORITY_DRIFT",
    );
  }
  return role;
}

export interface M06ApiAuthorityOptionsV1 {
  readonly apiLoginRole?: string;
  readonly predecessorSchema?: string;
  readonly migrationOwnerOid?: string;
}

export interface M06ProjectionAuthorityOptionsV1 {
  readonly projectionLoginRole?: string;
  readonly predecessorSchema?: string;
  readonly migrationOwnerOid?: string;
}

const M06_API_GROUP = "ai_ark_m06_api";
const M06_IDENTITY_READER_GROUP = "ai_ark_m06_identity_reader";
const M06_PROJECTION_GROUP = "ai_ark_m06_projection";

function failAuthority(detail: string): never {
  throw new M06PersistenceError("M06_DATABASE_ROLE_AUTHORITY_DRIFT", detail);
}

function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

export async function assertM06ApiPoolAuthority(
  client: PoolClient,
  options: M06ApiAuthorityOptionsV1 = {},
): Promise<void> {
  const apiLoginRole = assertValidM06RoleName(options.apiLoginRole ?? "ai_ark_m06_api_login");
  const predecessorSchema = options.predecessorSchema ?? "public";
  const predecessorSchemaSql = quoteSqlSchemaIdentifier(predecessorSchema);
  if (
    options.migrationOwnerOid !== undefined &&
    !/^[1-9][0-9]*$/u.test(options.migrationOwnerOid)
  ) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  }

  const [apiManifest, overlayManifest] = await Promise.all([
    loadM06ApiRuntimePrivilegesManifest(),
    loadM06IdentityReadOverlayManifest(),
  ]);
  const apiGroup = apiManifest.groups[0];
  const overlayGroup = overlayManifest.groups[0];
  if (apiGroup === undefined || overlayGroup === undefined) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  }

  const session = (
    await client.query<{
      session_user: string;
      current_user: string;
      m06_schema_exists: boolean;
      m06_usage: boolean;
      m06_create: boolean;
      pred_schema_exists: boolean;
      pred_usage: boolean;
      pred_create: boolean;
      m05_schema_exists: boolean;
      m05_usage: boolean;
      m06_owner_oid: string | null;
      pred_owner_oid: string | null;
    }>(
      `SELECT session_user,
              current_user,
              EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='ai_ark_m06') m06_schema_exists,
              CASE WHEN EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='ai_ark_m06')
                THEN has_schema_privilege(current_user,'ai_ark_m06','USAGE') ELSE false END m06_usage,
              CASE WHEN EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='ai_ark_m06')
                THEN has_schema_privilege(current_user,'ai_ark_m06','CREATE') ELSE false END m06_create,
              EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$1) pred_schema_exists,
              CASE WHEN EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$1)
                THEN has_schema_privilege(current_user,$1,'USAGE') ELSE false END pred_usage,
              CASE WHEN EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$1)
                THEN has_schema_privilege(current_user,$1,'CREATE') ELSE false END pred_create,
              EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='ai_ark_m05') m05_schema_exists,
              CASE WHEN EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='ai_ark_m05')
                THEN has_schema_privilege(current_user,'ai_ark_m05','USAGE') ELSE false END m05_usage,
              (SELECT nspowner::text FROM pg_namespace WHERE nspname='ai_ark_m06') m06_owner_oid,
              (SELECT nspowner::text FROM pg_namespace WHERE nspname=$1) pred_owner_oid`,
      [predecessorSchema],
    )
  ).rows[0];

  if (session === undefined) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  }
  if (
    session.session_user !== apiLoginRole ||
    session.current_user !== apiLoginRole ||
    !session.m06_schema_exists ||
    !session.m06_usage ||
    session.m06_create ||
    !session.pred_schema_exists ||
    !session.pred_usage ||
    session.pred_create ||
    session.m05_usage ||
    session.m06_owner_oid === null ||
    (options.migrationOwnerOid !== undefined && session.m06_owner_oid !== options.migrationOwnerOid)
  ) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT:api_session");
  }

  const expectedReachable = [apiLoginRole, M06_API_GROUP, M06_IDENTITY_READER_GROUP].sort(
    compareUtf8,
  );
  const reachable = (
    await client.query<{
      oid: string;
      rolname: string;
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
      rolreplication: boolean;
    }>(
      `WITH RECURSIVE reachable(oid) AS (
         SELECT oid FROM pg_roles WHERE rolname=$1
         UNION
         SELECT m.roleid FROM pg_auth_members m
           JOIN reachable prior ON prior.oid=m.member
          WHERE m.inherit_option OR m.set_option
       )
       SELECT r.oid::text oid, r.rolname, r.rolcanlogin, r.rolsuper, r.rolbypassrls,
              r.rolcreaterole, r.rolcreatedb, r.rolreplication
         FROM reachable JOIN pg_roles r USING (oid)
        ORDER BY r.rolname COLLATE "C"`,
      [apiLoginRole],
    )
  ).rows;

  if (
    reachable.map(({ rolname }) => rolname).join(",") !== expectedReachable.join(",") ||
    reachable.some(
      (role) =>
        role.rolcanlogin !== (role.rolname === apiLoginRole) ||
        role.rolsuper ||
        role.rolbypassrls ||
        role.rolcreaterole ||
        role.rolcreatedb ||
        role.rolreplication ||
        role.oid === session.m06_owner_oid ||
        role.oid === session.pred_owner_oid,
    )
  ) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT:api_reachable");
  }

  const directMemberships = (
    await client.query<{
      parent_name: string;
      inherit_option: boolean;
      admin_option: boolean;
    }>(
      `SELECT parent.rolname parent_name, m.inherit_option, m.admin_option
         FROM pg_auth_members m
         JOIN pg_roles member ON member.oid=m.member
         JOIN pg_roles parent ON parent.oid=m.roleid
        WHERE member.rolname=$1
        ORDER BY parent.rolname COLLATE "C"`,
      [apiLoginRole],
    )
  ).rows;

  if (
    directMemberships.length !== 2 ||
    directMemberships.map(({ parent_name }) => parent_name).join(",") !==
      [M06_API_GROUP, M06_IDENTITY_READER_GROUP].sort(compareUtf8).join(",") ||
    directMemberships.some((row) => !row.inherit_option || row.admin_option)
  ) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT:api_direct_memberships");
  }

  const expectedApiRelations = new Map(
    apiGroup.relations.map((relation) => [
      relation.name,
      {
        operations: new Set(relation.operations),
        updateColumns: [...relation.updateColumns].sort(compareUtf8),
      },
    ]),
  );

  const m06Tables = (
    await client.query<{
      relname: string;
      owner_oid: string;
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
      can_truncate: boolean;
      can_references: boolean;
      can_trigger: boolean;
      updatable_columns: string[] | null;
      any_col_priv: boolean;
    }>(
      `SELECT c.relname,
              c.relowner::text owner_oid,
              has_table_privilege(current_user, c.oid, 'SELECT') can_select,
              has_table_privilege(current_user, c.oid, 'INSERT') can_insert,
              has_table_privilege(current_user, c.oid, 'UPDATE') can_update,
              has_table_privilege(current_user, c.oid, 'DELETE') can_delete,
              has_table_privilege(current_user, c.oid, 'TRUNCATE') can_truncate,
              has_table_privilege(current_user, c.oid, 'REFERENCES') can_references,
              has_table_privilege(current_user, c.oid, 'TRIGGER') can_trigger,
              (SELECT array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C")
                 FROM pg_attribute a
                WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
                  AND has_column_privilege(current_user, c.oid, a.attnum, 'UPDATE')) updatable_columns,
              has_any_column_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') any_col_priv
         FROM pg_class c
         JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='ai_ark_m06' AND c.relkind IN ('r','p')
        ORDER BY c.relname COLLATE "C"`,
    )
  ).rows;

  if (m06Tables.length !== 24) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT:api_table_count");
  }

  let matchedApiCount = 0;
  for (const row of m06Tables) {
    if (options.migrationOwnerOid !== undefined && row.owner_oid !== options.migrationOwnerOid) {
      failAuthority(`M06_DATABASE_ROLE_AUTHORITY_DRIFT:api_owner:${row.relname}`);
    }
    const expected = expectedApiRelations.get(row.relname);
    if (expected === undefined) {
      if (
        row.can_select ||
        row.can_insert ||
        row.can_update ||
        row.can_delete ||
        row.can_truncate ||
        row.can_references ||
        row.can_trigger ||
        row.any_col_priv
      ) {
        failAuthority(`M06_DATABASE_ROLE_AUTHORITY_DRIFT:api_unexpected_priv:${row.relname}`);
      }
      continue;
    }
    matchedApiCount += 1;
    const actualUpdateCols = [...(row.updatable_columns ?? [])].sort(compareUtf8);
    if (
      row.can_select !== expected.operations.has("SELECT") ||
      row.can_insert !== expected.operations.has("INSERT") ||
      row.can_update ||
      row.can_delete ||
      row.can_truncate ||
      row.can_references ||
      row.can_trigger ||
      actualUpdateCols.join(",") !== expected.updateColumns.join(",")
    ) {
      failAuthority(`M06_DATABASE_ROLE_AUTHORITY_DRIFT:api_table_priv:${row.relname}`);
    }
  }
  if (matchedApiCount !== expectedApiRelations.size) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT:api_matched_count");
  }

  const m06FunctionPrivs = (
    await client.query<{ executable_count: string }>(
      `SELECT count(*)::text executable_count
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='ai_ark_m06'
          AND has_function_privilege(current_user, p.oid, 'EXECUTE')`,
    )
  ).rows[0];
  if (m06FunctionPrivs?.executable_count !== "0") {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT:api_m06_fn_privs");
  }

  const expectedOverlayRelations = new Set(overlayGroup.relations.map((entry) => entry.name));
  const predTables = (
    await client.query<{
      relname: string;
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
      can_truncate: boolean;
      can_references: boolean;
      can_trigger: boolean;
      any_write_col: boolean;
    }>(
      `SELECT c.relname,
              has_table_privilege(current_user, c.oid, 'SELECT') can_select,
              has_table_privilege(current_user, c.oid, 'INSERT') can_insert,
              has_table_privilege(current_user, c.oid, 'UPDATE') can_update,
              has_table_privilege(current_user, c.oid, 'DELETE') can_delete,
              has_table_privilege(current_user, c.oid, 'TRUNCATE') can_truncate,
              has_table_privilege(current_user, c.oid, 'REFERENCES') can_references,
              has_table_privilege(current_user, c.oid, 'TRIGGER') can_trigger,
              has_any_column_privilege(current_user, c.oid, 'INSERT,UPDATE,REFERENCES') any_write_col
         FROM pg_class c
         JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=$1 AND c.relkind IN ('r','p')
        ORDER BY c.relname COLLATE "C"`,
      [predecessorSchema],
    )
  ).rows;

  let matchedOverlayCount = 0;
  for (const row of predTables) {
    const allowed = expectedOverlayRelations.has(row.relname);
    if (allowed) matchedOverlayCount += 1;
    if (
      row.can_select !== allowed ||
      row.can_insert ||
      row.can_update ||
      row.can_delete ||
      row.can_truncate ||
      row.can_references ||
      row.can_trigger ||
      row.any_write_col
    ) {
      failAuthority(`M06_DATABASE_ROLE_AUTHORITY_DRIFT:overlay_table:${row.relname}`);
    }
  }
  if (matchedOverlayCount !== expectedOverlayRelations.size) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT:overlay_table_count");
  }

  const expectedOverlayFunctions = new Set(overlayGroup.functions);
  const predFunctions = (
    await client.query<{ signature: string; allowed: boolean }>(
      `SELECT p.proname||'('||replace(oidvectortypes(p.proargtypes),', ', ',')||')' signature,
              has_function_privilege(current_user, p.oid, 'EXECUTE') allowed
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname=$1
          AND NOT EXISTS (
            SELECT 1 FROM pg_depend d
             WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e'
          )`,
      [predecessorSchema],
    )
  ).rows;

  let matchedFnCount = 0;
  for (const fn of predFunctions) {
    const allowed = expectedOverlayFunctions.has(fn.signature);
    if (allowed) matchedFnCount += 1;
    if (fn.allowed !== allowed) {
      failAuthority(`M06_DATABASE_ROLE_AUTHORITY_DRIFT:overlay_fn:${fn.signature}`);
    }
  }
  if (matchedFnCount !== expectedOverlayFunctions.size) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT:overlay_fn_count");
  }

  // Also explicitly verify the shared fence is executable and exclusive/bump fences are not.
  const fenceCheck = (
    await client.query<{
      shared_exec: boolean;
      exclusive_exec: boolean;
      bump_exec: boolean;
    }>(
      `SELECT has_function_privilege(current_user, $1, 'EXECUTE') shared_exec,
              has_function_privilege(current_user, $2, 'EXECUTE') exclusive_exec,
              has_function_privilege(current_user, $3, 'EXECUTE') bump_exec`,
      [
        `${predecessorSchemaSql}.m03_m04_lock_predecessor_shared()`,
        `${predecessorSchemaSql}.m03_m04_lock_predecessor_exclusive()`,
        `${predecessorSchemaSql}.m03_m04_bump_predecessor_epoch()`,
      ],
    )
  ).rows[0];
  if (fenceCheck?.shared_exec !== true || fenceCheck.exclusive_exec || fenceCheck.bump_exec) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT:overlay_fence_check");
  }
}

export async function assertM06ProjectionPoolAuthority(
  client: PoolClient,
  options: M06ProjectionAuthorityOptionsV1 = {},
): Promise<void> {
  const projectionLoginRole = assertValidM06RoleName(
    options.projectionLoginRole ?? "ai_ark_m06_projection_login",
  );
  const predecessorSchema = options.predecessorSchema ?? "public";
  quoteSqlSchemaIdentifier(predecessorSchema);
  if (
    options.migrationOwnerOid !== undefined &&
    !/^[1-9][0-9]*$/u.test(options.migrationOwnerOid)
  ) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  }

  const projectionManifest = await loadM06ProjectionRuntimePrivilegesManifest();
  const projectionGroup = projectionManifest.groups[0];
  if (projectionGroup === undefined) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  }

  const session = (
    await client.query<{
      session_user: string;
      current_user: string;
      m06_schema_exists: boolean;
      m06_usage: boolean;
      m06_create: boolean;
      pred_usage: boolean;
      pred_create: boolean;
      m05_usage: boolean;
      m06_owner_oid: string | null;
    }>(
      `SELECT session_user,
              current_user,
              EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='ai_ark_m06') m06_schema_exists,
              CASE WHEN EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='ai_ark_m06')
                THEN has_schema_privilege(current_user,'ai_ark_m06','USAGE') ELSE false END m06_usage,
              CASE WHEN EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='ai_ark_m06')
                THEN has_schema_privilege(current_user,'ai_ark_m06','CREATE') ELSE false END m06_create,
              CASE WHEN EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$1)
                THEN has_schema_privilege(current_user,$1,'USAGE') ELSE false END pred_usage,
              CASE WHEN EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$1)
                THEN has_schema_privilege(current_user,$1,'CREATE') ELSE false END pred_create,
              CASE WHEN EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='ai_ark_m05')
                THEN has_schema_privilege(current_user,'ai_ark_m05','USAGE') ELSE false END m05_usage,
              (SELECT nspowner::text FROM pg_namespace WHERE nspname='ai_ark_m06') m06_owner_oid`,
      [predecessorSchema],
    )
  ).rows[0];

  if (session === undefined) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  }
  if (
    session.session_user !== projectionLoginRole ||
    session.current_user !== projectionLoginRole ||
    !session.m06_schema_exists ||
    !session.m06_usage ||
    session.m06_create ||
    session.pred_usage ||
    session.pred_create ||
    session.m05_usage ||
    session.m06_owner_oid === null ||
    (options.migrationOwnerOid !== undefined && session.m06_owner_oid !== options.migrationOwnerOid)
  ) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  }

  const expectedReachable = [projectionLoginRole, M06_PROJECTION_GROUP].sort(compareUtf8);
  const reachable = (
    await client.query<{
      oid: string;
      rolname: string;
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
      rolreplication: boolean;
    }>(
      `WITH RECURSIVE reachable(oid) AS (
         SELECT oid FROM pg_roles WHERE rolname=$1
         UNION
         SELECT m.roleid FROM pg_auth_members m
           JOIN reachable prior ON prior.oid=m.member
          WHERE m.inherit_option OR m.set_option
       )
       SELECT r.oid::text oid, r.rolname, r.rolcanlogin, r.rolsuper, r.rolbypassrls,
              r.rolcreaterole, r.rolcreatedb, r.rolreplication
         FROM reachable JOIN pg_roles r USING (oid)
        ORDER BY r.rolname COLLATE "C"`,
      [projectionLoginRole],
    )
  ).rows;

  if (
    reachable.map(({ rolname }) => rolname).join(",") !== expectedReachable.join(",") ||
    reachable.some(
      (role) =>
        role.rolcanlogin !== (role.rolname === projectionLoginRole) ||
        role.rolsuper ||
        role.rolbypassrls ||
        role.rolcreaterole ||
        role.rolcreatedb ||
        role.rolreplication ||
        role.oid === session.m06_owner_oid,
    )
  ) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  }

  const directMemberships = (
    await client.query<{
      parent_name: string;
      inherit_option: boolean;
      admin_option: boolean;
    }>(
      `SELECT parent.rolname parent_name, m.inherit_option, m.admin_option
         FROM pg_auth_members m
         JOIN pg_roles member ON member.oid=m.member
         JOIN pg_roles parent ON parent.oid=m.roleid
        WHERE member.rolname=$1`,
      [projectionLoginRole],
    )
  ).rows;

  if (
    directMemberships.length !== 1 ||
    directMemberships[0]?.parent_name !== M06_PROJECTION_GROUP ||
    !directMemberships[0].inherit_option ||
    directMemberships[0].admin_option
  ) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  }

  const expectedProjectionRelations = new Map(
    projectionGroup.relations.map((relation) => [
      relation.name,
      {
        operations: new Set(relation.operations),
        updateColumns: [...relation.updateColumns].sort(compareUtf8),
      },
    ]),
  );

  const m06Tables = (
    await client.query<{
      relname: string;
      owner_oid: string;
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
      can_truncate: boolean;
      can_references: boolean;
      can_trigger: boolean;
      updatable_columns: string[] | null;
      any_col_priv: boolean;
    }>(
      `SELECT c.relname,
              c.relowner::text owner_oid,
              has_table_privilege(current_user, c.oid, 'SELECT') can_select,
              has_table_privilege(current_user, c.oid, 'INSERT') can_insert,
              has_table_privilege(current_user, c.oid, 'UPDATE') can_update,
              has_table_privilege(current_user, c.oid, 'DELETE') can_delete,
              has_table_privilege(current_user, c.oid, 'TRUNCATE') can_truncate,
              has_table_privilege(current_user, c.oid, 'REFERENCES') can_references,
              has_table_privilege(current_user, c.oid, 'TRIGGER') can_trigger,
              (SELECT array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C")
                 FROM pg_attribute a
                WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
                  AND has_column_privilege(current_user, c.oid, a.attnum, 'UPDATE')) updatable_columns,
              has_any_column_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') any_col_priv
         FROM pg_class c
         JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='ai_ark_m06' AND c.relkind IN ('r','p')
        ORDER BY c.relname COLLATE "C"`,
    )
  ).rows;

  if (m06Tables.length !== 24) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  }

  let matchedCount = 0;
  for (const row of m06Tables) {
    if (options.migrationOwnerOid !== undefined && row.owner_oid !== options.migrationOwnerOid) {
      failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
    }
    const expected = expectedProjectionRelations.get(row.relname);
    if (expected === undefined) {
      if (
        row.can_select ||
        row.can_insert ||
        row.can_update ||
        row.can_delete ||
        row.can_truncate ||
        row.can_references ||
        row.can_trigger ||
        row.any_col_priv
      ) {
        failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
      }
      continue;
    }
    matchedCount += 1;
    const actualUpdateCols = [...(row.updatable_columns ?? [])].sort(compareUtf8);
    if (
      row.can_select !== expected.operations.has("SELECT") ||
      row.can_insert !== expected.operations.has("INSERT") ||
      row.can_update ||
      row.can_delete ||
      row.can_truncate ||
      row.can_references ||
      row.can_trigger ||
      actualUpdateCols.join(",") !== expected.updateColumns.join(",")
    ) {
      failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
    }
  }
  if (matchedCount !== expectedProjectionRelations.size) {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  }

  const m06FunctionPrivs = (
    await client.query<{ executable_count: string }>(
      `SELECT count(*)::text executable_count
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='ai_ark_m06'
          AND has_function_privilege(current_user, p.oid, 'EXECUTE')`,
    )
  ).rows[0];
  if (m06FunctionPrivs?.executable_count !== "0") {
    failAuthority("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  }
}

/**
 * Monotonic M06 lock-order stages per M06_SPEC §13:
 * 1. global_auth_guard
 * 2. principals / sessions (sorted unsigned UTF-8 ID)
 * 3. global predecessor shared fence m03_m04_lock_predecessor_shared()
 * 4. resource_command_guards / current_publications
 * 5. editorial_reviews (sorted unsigned UTF-8 ID)
 * 6. audit_chain_heads (sorted (scopeKind, unsigned UTF-8 scopeId))
 */
export const M06_LOCK_STAGE = Object.freeze({
  NONE: 0,
  GLOBAL_AUTH_GUARD: 1,
  PRINCIPALS_AND_SESSIONS: 2,
  PREDECESSOR_SHARED_FENCE: 3,
  RESOURCE_GUARD_AND_POINTER: 4,
  EDITORIAL_REVIEWS: 5,
  AUDIT_CHAIN_HEADS: 6,
});

export type M06LockStage = (typeof M06_LOCK_STAGE)[keyof typeof M06_LOCK_STAGE];

export type M06LockHookPointV1 =
  | "BEFORE_GLOBAL_AUTH_GUARD_LOCK"
  | "AFTER_GLOBAL_AUTH_GUARD_LOCK"
  | "BEFORE_PRINCIPAL_SESSION_LOCK"
  | "AFTER_PRINCIPAL_SESSION_LOCK"
  | "BEFORE_PREDECESSOR_FENCE"
  | "AFTER_PREDECESSOR_FENCE"
  | "BEFORE_RESOURCE_GUARD_LOCK"
  | "AFTER_RESOURCE_GUARD_LOCK"
  | "BEFORE_EDITORIAL_REVIEW_LOCK"
  | "AFTER_EDITORIAL_REVIEW_LOCK"
  | "BEFORE_AUDIT_HEAD_LOCK"
  | "AFTER_AUDIT_HEAD_LOCK"
  | "BEFORE_COMMIT"
  | "AFTER_COMMIT";

export interface M06TransactionConcurrencyHooksV1 {
  readonly onHook?: (event: {
    readonly point: M06LockHookPointV1;
    readonly txId: string;
    readonly attempt: number;
    readonly detail?: string;
  }) => Promise<void> | void;
}

const m06HookStorage = new AsyncLocalStorage<M06TransactionConcurrencyHooksV1>();

export function runWithM06TransactionHooks<T>(
  hooks: M06TransactionConcurrencyHooksV1,
  work: () => Promise<T>,
): Promise<T> {
  return m06HookStorage.run(hooks, work);
}

export function getAmbientM06TransactionHooks(): M06TransactionConcurrencyHooksV1 | undefined {
  return m06HookStorage.getStore();
}

export interface ActiveM06PgTransactionState {
  readonly client: PoolClient;
  readonly txId: string;
  readonly attempt: number;
  lockStage: M06LockStage;
  readonly lastKeyByStage: Map<M06LockStage, string>;
  readonly hooks: M06TransactionConcurrencyHooksV1 | undefined;
}

const activeM06Transactions = new WeakMap<
  M06SerializableTxContextV1,
  ActiveM06PgTransactionState
>();

export function registerActiveM06Transaction(
  tx: M06SerializableTxContextV1,
  state: ActiveM06PgTransactionState,
): void {
  activeM06Transactions.set(tx, state);
}

export function unregisterActiveM06Transaction(tx: M06SerializableTxContextV1): void {
  activeM06Transactions.delete(tx);
}

export function getActiveM06TxClient(tx: M06SerializableTxContextV1): PoolClient {
  const state = activeM06Transactions.get(tx);
  if (state === undefined) {
    throw new M06PersistenceError(
      "PERSISTENCE_UNAVAILABLE",
      "M06 transaction context is not bound to an active PostgreSQL SERIALIZABLE transaction",
    );
  }
  return state.client;
}

export function assertM06LockOrder(
  tx: M06SerializableTxContextV1,
  stage: M06LockStage,
  orderedKey?: string,
): void {
  const state = activeM06Transactions.get(tx);
  if (state === undefined) {
    throw new M06PersistenceError(
      "PERSISTENCE_UNAVAILABLE",
      "M06 transaction context is not bound to an active PostgreSQL SERIALIZABLE transaction",
    );
  }
  if (stage < state.lockStage) {
    throw new M06PersistenceError(
      "M06_LOCK_ORDER_VIOLATION",
      `M06 lock order violation: stage ${String(stage)} requested after stage ${String(state.lockStage)}`,
    );
  }
  if (orderedKey !== undefined && stage === state.lockStage) {
    const previousKey = state.lastKeyByStage.get(stage);
    if (previousKey !== undefined && compareUnsignedUtf8(orderedKey, previousKey) < 0) {
      throw new M06PersistenceError(
        "M06_LOCK_ORDER_VIOLATION",
        `M06 lock key order violation in stage ${String(stage)}`,
      );
    }
    state.lastKeyByStage.set(stage, orderedKey);
  } else if (orderedKey !== undefined) {
    state.lastKeyByStage.set(stage, orderedKey);
  }
  state.lockStage = stage;
}

export async function emitM06LockHook(
  tx: M06SerializableTxContextV1,
  point: M06LockHookPointV1,
  detail?: string,
): Promise<void> {
  const state = activeM06Transactions.get(tx);
  const onHook = state?.hooks?.onHook;
  if (onHook !== undefined && state !== undefined) {
    await onHook({
      point,
      txId: state.txId,
      attempt: state.attempt,
      ...(detail === undefined ? {} : { detail }),
    });
  }
}

export async function withM06ApiReadClient<T>(
  apiPool: Pool,
  authorityOptions: M06ApiAuthorityOptionsV1 | undefined,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await apiPool.connect();
  try {
    await assertM06ApiPoolAuthority(client, authorityOptions);
    return await work(client);
  } finally {
    client.release();
  }
}

export function normalizePgTimestampIso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new M06PersistenceError("PERSISTENCE_INTEGRITY_FAILED", "Invalid PostgreSQL timestamp");
  }
  return date.toISOString();
}

export function parsePgSafeBigInt(value: string | number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new M06PersistenceError(
      "PERSISTENCE_INTEGRITY_FAILED",
      "PostgreSQL integer out of range",
    );
  }
  return parsed;
}
