import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { PoolClient } from "pg";

export interface M04RuntimePrivilegesManifestGroup {
  role: "M01_M02_WRITER_GROUP" | "M04_RUNTIME_GROUP";
  relations: readonly { name: string; operations: readonly string[] }[];
  functions: readonly string[];
  sequences: readonly { name: string; operations: readonly string[] }[];
}

export interface M04RuntimePrivilegesManifest {
  schemaVersion: string;
  groups: readonly M04RuntimePrivilegesManifestGroup[];
}

export interface M06ColumnRuntimePrivilegesManifestGroup {
  role: "M06_API_GROUP" | "M06_PROJECTION_GROUP";
  relations: readonly {
    name: string;
    operations: readonly string[];
    updateColumns: readonly string[];
  }[];
  functions: readonly string[];
  sequences: readonly { name: string; operations: readonly string[] }[];
}

export interface M06ColumnRuntimePrivilegesManifest {
  schemaVersion: string;
  groups: readonly M06ColumnRuntimePrivilegesManifestGroup[];
}

export interface M06IdentityReadOverlayManifestGroup {
  role: "M06_IDENTITY_READER_GROUP";
  relations: readonly { name: string; operations: readonly string[] }[];
  functions: readonly string[];
  sequences: readonly { name: string; operations: readonly string[] }[];
}

export interface M06IdentityReadOverlayManifest {
  schemaVersion: string;
  groups: readonly M06IdentityReadOverlayManifestGroup[];
}

const FROZEN_M04_MANIFEST_SHA256 =
  "09de293bd6132c124c086d4d3e75a357e6867383d36821602c53e5b496a8a991";
const FROZEN_M06_API_MANIFEST_SHA256 =
  "74efae5f51f67b5b25ec54f0202504b6991bf5f6077970d20fc2950e215e7af1";
const FROZEN_M06_OVERLAY_MANIFEST_SHA256 =
  "92de207f07a96a89db6c79547b5d15cdb6d8e9f7b5a7306a89292d986a2d069f";
const FROZEN_M06_PROJECTION_MANIFEST_SHA256 =
  "887ff3dbbdbdbf203e87c6fe917d591cb85b434f327af048c6d1800503f4a2aa";

const manifestPromise = readFile(
  new URL("../migrations/003_m04_runtime_privileges.json", import.meta.url),
).then((bytes): M04RuntimePrivilegesManifest => {
  if (createHash("sha256").update(bytes).digest("hex") !== FROZEN_M04_MANIFEST_SHA256)
    throw new Error("M04_DATABASE_ROLE_AUTHORITY_DRIFT");
  const manifest = JSON.parse(bytes.toString("utf8")) as M04RuntimePrivilegesManifest;
  if (manifest.schemaVersion !== "M04_RUNTIME_PRIVILEGES_V2" || manifest.groups.length !== 2)
    throw new Error("M04_DATABASE_ROLE_AUTHORITY_DRIFT");
  return manifest;
});

const m06ApiManifestPromise = readFile(
  new URL("../migrations/005_m06_api_runtime_privileges.json", import.meta.url),
).then((bytes): M06ColumnRuntimePrivilegesManifest => {
  if (createHash("sha256").update(bytes).digest("hex") !== FROZEN_M06_API_MANIFEST_SHA256)
    throw new Error("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  const manifest = JSON.parse(bytes.toString("utf8")) as M06ColumnRuntimePrivilegesManifest;
  if (manifest.schemaVersion !== "M06_API_RUNTIME_PRIVILEGES_V1" || manifest.groups.length !== 1)
    throw new Error("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  return manifest;
});

const m06OverlayManifestPromise = readFile(
  new URL("../migrations/005_m06_identity_read_overlay.json", import.meta.url),
).then((bytes): M06IdentityReadOverlayManifest => {
  if (createHash("sha256").update(bytes).digest("hex") !== FROZEN_M06_OVERLAY_MANIFEST_SHA256)
    throw new Error("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  const manifest = JSON.parse(bytes.toString("utf8")) as M06IdentityReadOverlayManifest;
  if (manifest.schemaVersion !== "M06_IDENTITY_READ_OVERLAY_V1" || manifest.groups.length !== 1)
    throw new Error("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  return manifest;
});

const m06ProjectionManifestPromise = readFile(
  new URL("../migrations/005_m06_projection_runtime_privileges.json", import.meta.url),
).then((bytes): M06ColumnRuntimePrivilegesManifest => {
  if (createHash("sha256").update(bytes).digest("hex") !== FROZEN_M06_PROJECTION_MANIFEST_SHA256)
    throw new Error("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  const manifest = JSON.parse(bytes.toString("utf8")) as M06ColumnRuntimePrivilegesManifest;
  if (
    manifest.schemaVersion !== "M06_PROJECTION_RUNTIME_PRIVILEGES_V1" ||
    manifest.groups.length !== 1
  )
    throw new Error("M06_DATABASE_ROLE_AUTHORITY_DRIFT");
  return manifest;
});

export function loadM04RuntimePrivilegesManifest(): Promise<M04RuntimePrivilegesManifest> {
  return manifestPromise;
}

export function loadM06ApiRuntimePrivilegesManifest(): Promise<M06ColumnRuntimePrivilegesManifest> {
  return m06ApiManifestPromise;
}

export function loadM06IdentityReadOverlayManifest(): Promise<M06IdentityReadOverlayManifest> {
  return m06OverlayManifestPromise;
}

export function loadM06ProjectionRuntimePrivilegesManifest(): Promise<M06ColumnRuntimePrivilegesManifest> {
  return m06ProjectionManifestPromise;
}

const fail = (): never => {
  throw new Error("M04_DATABASE_ROLE_AUTHORITY_DRIFT");
};

interface AclRow {
  kind: "schema" | "relation" | "sequence" | "function";
  name: string;
  owner_oid: string;
  grantee_oid: string;
  grantor_oid: string;
  privilege: string;
  grantable: boolean;
}

const cell = (kind: string, name: string, grantee: string, privilege: string): string =>
  JSON.stringify([kind, name, grantee, privilege]);

async function isM06IdentityOverlayInstalled(
  client: PoolClient,
  namespaceOid: string,
): Promise<boolean> {
  const probe = (
    await client.query<{
      m06_schema_exists: boolean;
      reader_role_exists: boolean;
      reader_has_usage: boolean;
    }>(
      `SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='ai_ark_m06') m06_schema_exists,
              EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ai_ark_m06_identity_reader' AND NOT rolcanlogin) reader_role_exists,
              EXISTS (
                SELECT 1 FROM pg_namespace n,
                  LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) acl
                 WHERE n.oid=$1::oid
                   AND acl.grantee=(SELECT oid FROM pg_roles WHERE rolname='ai_ark_m06_identity_reader')
                   AND acl.privilege_type='USAGE'
              ) reader_has_usage`,
      [namespaceOid],
    )
  ).rows[0];
  if (probe === undefined) return false;
  if (!probe.m06_schema_exists) return false;
  return probe.reader_role_exists && probe.reader_has_usage;
}

/** Close every application ACL, including grants to roles other than the configured LOGINs. */
export async function assertExactApplicationAcl(
  client: PoolClient,
  namespaceOid: string,
  schema: string,
  loginRole: string,
  currentGroupRole: "ai_ark_m01_m02_writer" | "ai_ark_m04_runtime",
  peerLoginRole: string,
  m06ApiLoginRole = "ai_ark_m06_api_login",
): Promise<void> {
  const manifest = await manifestPromise;
  const overlayInstalled = await isM06IdentityOverlayInstalled(client, namespaceOid);
  const overlayManifest = overlayInstalled ? await m06OverlayManifestPromise : undefined;
  const roleNames = {
    M01_M02_WRITER_GROUP: "ai_ark_m01_m02_writer",
    M04_RUNTIME_GROUP: "ai_ark_m04_runtime",
  } as const;
  const queriedGroupNames = overlayInstalled
    ? [...Object.values(roleNames), "ai_ark_m06_identity_reader"]
    : Object.values(roleNames);
  const roles = (
    await client.query<{
      name: string;
      oid: string;
      can_login: boolean;
      is_superuser: boolean;
      bypass_rls: boolean;
      can_create_role: boolean;
      can_create_database: boolean;
      can_replicate: boolean;
    }>(
      `SELECT rolname name,oid::text oid,rolcanlogin can_login,rolsuper is_superuser,
              rolbypassrls bypass_rls,rolcreaterole can_create_role,
              rolcreatedb can_create_database,rolreplication can_replicate
         FROM pg_roles WHERE rolname=ANY($1::text[])`,
      [queriedGroupNames],
    )
  ).rows;
  if (
    roles.length !== queriedGroupNames.length ||
    roles.some(
      (role) =>
        role.can_login ||
        role.is_superuser ||
        role.bypass_rls ||
        role.can_create_role ||
        role.can_create_database ||
        role.can_replicate,
    )
  )
    fail();
  const expected = new Set<string>();
  for (const group of manifest.groups) {
    if (!(group.role in roleNames)) fail();
    const roleName = roleNames[group.role];
    const oid = roles.find((row) => row.name === roleName)?.oid;
    if (oid === undefined) throw new Error("M04_DATABASE_ROLE_AUTHORITY_DRIFT");
    expected.add(cell("schema", schema, oid, "USAGE"));
    for (const relation of group.relations)
      for (const operation of relation.operations)
        expected.add(cell("relation", relation.name, oid, operation));
    for (const sequence of group.sequences)
      for (const operation of sequence.operations)
        expected.add(cell("sequence", sequence.name, oid, operation));
    for (const signature of group.functions)
      expected.add(cell("function", signature, oid, "EXECUTE"));
  }
  if (overlayManifest !== undefined) {
    const readerOid = roles.find((row) => row.name === "ai_ark_m06_identity_reader")?.oid;
    if (readerOid === undefined) throw new Error("M04_DATABASE_ROLE_AUTHORITY_DRIFT");
    const overlayGroup = overlayManifest.groups[0];
    if (overlayGroup === undefined) throw new Error("M04_DATABASE_ROLE_AUTHORITY_DRIFT");
    expected.add(cell("schema", schema, readerOid, "USAGE"));
    for (const relation of overlayGroup.relations)
      for (const operation of relation.operations)
        expected.add(cell("relation", relation.name, readerOid, operation));
    for (const signature of overlayGroup.functions)
      expected.add(cell("function", signature, readerOid, "EXECUTE"));
  }
  const rows = (
    await client.query<AclRow>(
      `SELECT 'schema' kind,n.nspname name,n.nspowner::text owner_oid,
              acl.grantee::text grantee_oid,acl.grantor::text grantor_oid,
              acl.privilege_type privilege,acl.is_grantable grantable
         FROM pg_namespace n,
              LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) acl
        WHERE n.oid=$1::oid
       UNION ALL
       SELECT CASE WHEN c.relkind='S' THEN 'sequence' ELSE 'relation' END kind,
              c.relname name,c.relowner::text owner_oid,
              acl.grantee::text grantee_oid,acl.grantor::text grantor_oid,
              acl.privilege_type privilege,acl.is_grantable grantable
         FROM pg_class c,
              LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) acl
        WHERE c.relnamespace=$1::oid AND c.relkind IN ('r','p','S')
       UNION ALL
       SELECT 'function' kind,
              p.proname||'('||replace(oidvectortypes(p.proargtypes),', ', ',')||')' name,
              p.proowner::text owner_oid,acl.grantee::text grantee_oid,
              acl.grantor::text grantor_oid,acl.privilege_type privilege,
              acl.is_grantable grantable
         FROM pg_proc p,
              LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        WHERE p.pronamespace=$1::oid
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
            WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')`,
      [namespaceOid],
    )
  ).rows;
  const ownership = (
    await client.query<{ owner_oid: string; database_owner_oid: string }>(
      `SELECT ledger.relowner::text owner_oid,db_owner.oid::text database_owner_oid
         FROM pg_class ledger JOIN pg_roles db_owner ON db_owner.rolname='pg_database_owner'
        WHERE ledger.relnamespace=$1::oid AND ledger.relname='schema_migrations'
          AND ledger.relkind='r'`,
      [namespaceOid],
    )
  ).rows;
  if (ownership.length !== 1) fail();
  const migrationOwner = ownership[0]?.owner_oid;
  const databaseOwner = ownership[0]?.database_owner_oid;
  const objectOwners = (
    await client.query<{ kind: "schema" | "object"; owner_oid: string }>(
      `SELECT 'schema' kind,n.nspowner::text owner_oid FROM pg_namespace n WHERE n.oid=$1::oid
       UNION ALL
       SELECT 'object',c.relowner::text FROM pg_class c
        WHERE c.relnamespace=$1::oid AND c.relkind IN ('r','p','S')
       UNION ALL
       SELECT 'object',p.proowner::text FROM pg_proc p
        WHERE p.pronamespace=$1::oid
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
            WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')`,
      [namespaceOid],
    )
  ).rows;
  if (
    objectOwners.length === 0 ||
    objectOwners.some((row) =>
      row.kind === "schema"
        ? row.owner_oid !== migrationOwner && row.owner_oid !== databaseOwner
        : row.owner_oid !== migrationOwner,
    )
  )
    fail();
  for (const row of rows) {
    if (
      row.kind === "schema"
        ? row.owner_oid !== migrationOwner && row.owner_oid !== databaseOwner
        : row.owner_oid !== migrationOwner
    )
      fail();
    if (row.grantee_oid === row.owner_oid) continue;
    const key = cell(row.kind, row.name, row.grantee_oid, row.privilege);
    if (row.grantable || row.grantor_oid !== row.owner_oid || !expected.delete(key)) fail();
  }
  if (expected.size !== 0) fail();
  const columns = (
    await client.query<{ relation: string; column: string }>(
      `SELECT c.relname relation,a.attname column
         FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid,
              LATERAL aclexplode(a.attacl) acl
        WHERE c.relnamespace=$1::oid AND a.attnum>0 AND NOT a.attisdropped`,
      [namespaceOid],
    )
  ).rows;
  if (columns.length !== 0) fail();
  const loginGroups = new Map([
    [loginRole, currentGroupRole],
    [
      peerLoginRole,
      currentGroupRole === "ai_ark_m04_runtime" ? "ai_ark_m01_m02_writer" : "ai_ark_m04_runtime",
    ],
  ] as const);
  const loginAuthority = (
    await client.query<{
      login_name: string;
      role_name: string;
      can_login: boolean;
      is_superuser: boolean;
      bypass_rls: boolean;
      can_create_role: boolean;
      can_create_database: boolean;
      can_replicate: boolean;
      is_owner: boolean;
    }>(
      `WITH RECURSIVE reachable(login_name,oid) AS (
         SELECT rolname,oid FROM pg_roles WHERE rolname=ANY($2::text[])
         UNION
         SELECT prior.login_name,m.roleid FROM reachable prior
           JOIN pg_auth_members m ON m.member=prior.oid
          WHERE m.inherit_option OR m.set_option
       )
       SELECT reachable.login_name,r.rolname role_name,r.rolcanlogin can_login,
              r.rolsuper is_superuser,r.rolbypassrls bypass_rls,
              r.rolcreaterole can_create_role,r.rolcreatedb can_create_database,
              r.rolreplication can_replicate,r.oid=n.nspowner is_owner
         FROM reachable JOIN pg_roles r ON r.oid=reachable.oid
           CROSS JOIN pg_namespace n WHERE n.oid=$1::oid`,
      [namespaceOid, [loginRole, peerLoginRole]],
    )
  ).rows;
  if (
    loginRole === peerLoginRole ||
    loginAuthority.length !== 4 ||
    [...loginGroups].some(
      ([configuredLogin, expectedGroup]) =>
        loginAuthority.filter(({ login_name }) => login_name === configuredLogin).length !== 2 ||
        loginAuthority.some(
          (role) =>
            role.login_name === configuredLogin &&
            ![configuredLogin, expectedGroup].includes(role.role_name),
        ),
    ) ||
    loginAuthority.some(
      (role) =>
        role.can_login !== (role.role_name === role.login_name) ||
        role.is_superuser ||
        role.bypass_rls ||
        role.can_create_role ||
        role.can_create_database ||
        role.can_replicate ||
        role.is_owner,
    )
  )
    fail();
  const directOutbound = (
    await client.query<{
      login_name: string;
      role_name: string;
      inherit_option: boolean;
      set_option: boolean;
      admin_option: boolean;
    }>(
      `SELECT member.rolname login_name,parent.rolname role_name,
              membership.inherit_option,membership.set_option,membership.admin_option
         FROM pg_auth_members membership
         JOIN pg_roles member ON member.oid=membership.member
         JOIN pg_roles parent ON parent.oid=membership.roleid
        WHERE member.rolname=ANY($1::text[])`,
      [[loginRole, peerLoginRole]],
    )
  ).rows;
  if (
    directOutbound.length !== 2 ||
    [...loginGroups].some(
      ([configuredLogin, expectedGroup]) =>
        directOutbound.filter(
          (membership) =>
            membership.login_name === configuredLogin &&
            membership.role_name === expectedGroup &&
            membership.inherit_option &&
            !membership.admin_option,
        ).length !== 1,
    )
  )
    fail();
  const inbound = (
    await client.query<{
      group_name: string;
      member_name: string;
      login: boolean;
      inherit_option: boolean | null;
      admin_option: boolean | null;
    }>(
      `WITH RECURSIVE inbound(group_name,member_oid) AS (
         SELECT parent.rolname,m.member FROM pg_auth_members m
           JOIN pg_roles parent ON parent.oid=m.roleid
          WHERE parent.rolname=ANY($1::text[])
         UNION
         SELECT prior.group_name,m.member FROM inbound prior
           JOIN pg_auth_members m ON m.roleid=prior.member_oid
       )
       SELECT i.group_name,member.rolname member_name,member.rolcanlogin login,
              direct.inherit_option,direct.admin_option
         FROM inbound i JOIN pg_roles member ON member.oid=i.member_oid
           JOIN pg_roles parent ON parent.rolname=i.group_name
           LEFT JOIN pg_auth_members direct
             ON direct.roleid=parent.oid AND direct.member=i.member_oid`,
      [queriedGroupNames],
    )
  ).rows;
  const expectedInboundByGroup = new Map<string, string>([
    [currentGroupRole, loginRole],
    [
      currentGroupRole === "ai_ark_m04_runtime" ? "ai_ark_m01_m02_writer" : "ai_ark_m04_runtime",
      peerLoginRole,
    ],
  ]);
  if (overlayInstalled) {
    if (m06ApiLoginRole === loginRole || m06ApiLoginRole === peerLoginRole) fail();
    expectedInboundByGroup.set("ai_ark_m06_identity_reader", m06ApiLoginRole);
  }
  if (
    inbound.length !== queriedGroupNames.length ||
    queriedGroupNames.some(
      (groupRole) => inbound.filter((row) => row.group_name === groupRole).length !== 1,
    ) ||
    inbound.some(
      (row) =>
        !row.login ||
        !row.inherit_option ||
        row.admin_option !== false ||
        row.member_name !== expectedInboundByGroup.get(row.group_name),
    )
  )
    fail();
  if (overlayInstalled) {
    const readerLoginAuthority = (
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
        `WITH RECURSIVE reachable(oid) AS (
           SELECT oid FROM pg_roles WHERE rolname=$2
           UNION
           SELECT m.roleid FROM reachable prior
             JOIN pg_auth_members m ON m.member=prior.oid
            WHERE m.inherit_option OR m.set_option
         )
         SELECT r.rolname role_name,r.rolcanlogin can_login,r.rolsuper is_superuser,
                r.rolbypassrls bypass_rls,r.rolcreaterole can_create_role,
                r.rolcreatedb can_create_database,r.rolreplication can_replicate,
                r.oid=n.nspowner is_owner
           FROM reachable JOIN pg_roles r ON r.oid=reachable.oid
             CROSS JOIN pg_namespace n WHERE n.oid=$1::oid`,
        [namespaceOid, m06ApiLoginRole],
      )
    ).rows;
    const expectedM06Reachable = new Set([
      m06ApiLoginRole,
      "ai_ark_m06_api",
      "ai_ark_m06_identity_reader",
    ]);
    if (
      readerLoginAuthority.length !== 3 ||
      readerLoginAuthority.some(
        (role) =>
          !expectedM06Reachable.has(role.role_name) ||
          role.can_login !== (role.role_name === m06ApiLoginRole) ||
          role.is_superuser ||
          role.bypass_rls ||
          role.can_create_role ||
          role.can_create_database ||
          role.can_replicate ||
          role.is_owner,
      )
    )
      fail();
  }
}
