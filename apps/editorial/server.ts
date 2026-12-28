import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type {
  HistoricalDraftClosureReadPortV1,
  M06AuditStorePortV1,
  M06AuthStorePortV1,
  M06EditorialStorePortV1,
  M06PublicationStorePortV1,
  M06TransactionPortV1,
  ObjectStorage,
  SourceEvidenceReadPortV1,
} from "@ai-ark/contracts";
import { M06EditorialServiceV1 } from "@ai-ark/editorial";
import {
  createM06PostgresRuntimeBundle,
  OidcAuthenticatorV1,
  type M06ApiAuthorityOptionsV1,
  type M06OidcIssuerConfigV1,
  type M06ProjectionAuthorityOptionsV1,
} from "@ai-ark/job-queue";
import { M06PublicationServiceV1 } from "@ai-ark/publication";
import {
  createProductionCookieConfig,
  getActiveRoleAssignments,
  isAllowedM06OriginUrl,
  M06AdminServiceV1,
  SingleUseBootstrapNonceGuardV1,
  validateBootstrapStartupConfig,
  validateCookieConfig,
  type M06BootstrapConfigV1,
  type M06BootstrapEnvInputV1,
} from "@ai-ark/security";
import { createEditorialHttpHandler, type EditorialHttpHandlerV1 } from "./src/handler.js";

type M06PgPool = Parameters<typeof createM06PostgresRuntimeBundle>[0];

export const EDITORIAL_PRODUCTION_SERVER_NAME = "@ai-ark/editorial-app" as const;

export function assertProductionAuthConfigured(issuer: string | undefined): string {
  if (!issuer || issuer.trim().length === 0) {
    throw new Error("AUTH_PROVIDER_UNCONFIGURED");
  }
  return issuer.trim();
}

export interface EditorialProductionStartupInputV1 {
  readonly oidcIssuers: readonly M06OidcIssuerConfigV1[];
  readonly defaultIssuer?: string;
  readonly allowedOrigin: string;
  readonly oidcRedirectUri: string;
  readonly processSecret: Uint8Array | string;
  readonly bootstrapEnv: M06BootstrapEnvInputV1;
  readonly hasActiveGlobalAdmin: boolean;
  readonly bootstrapCompleted: boolean;
}

export interface ValidatedProductionStartupConfigV1 {
  readonly authenticator: OidcAuthenticatorV1;
  readonly bootstrapConfigOrNull: M06BootstrapConfigV1 | null;
  readonly bootstrapNonceGuardOrNull: SingleUseBootstrapNonceGuardV1 | null;
}

/**
 * Validates all fail-closed M06 production startup invariants (§4.1):
 * - At least one valid production OIDC issuer is configured, else throws AUTH_PROVIDER_UNCONFIGURED.
 * - Production __Host- cookies with Secure=true are mandatory.
 * - Allowed origin is valid HTTPS/loopback.
 * - Bootstrap configuration is strictly validated against current global-Admin state,
 *   throwing BOOTSTRAP_CONFIGURATION_INVALID on missing, partial, invalid, or stale values.
 */
export function validateProductionStartupConfig(
  input: EditorialProductionStartupInputV1,
): ValidatedProductionStartupConfigV1 {
  if (input.oidcIssuers.length === 0) {
    throw new Error("AUTH_PROVIDER_UNCONFIGURED");
  }
  const firstIssuer = input.oidcIssuers[0];
  if (firstIssuer === undefined) {
    throw new Error("AUTH_PROVIDER_UNCONFIGURED");
  }
  assertProductionAuthConfigured(firstIssuer.issuer);

  if (!isAllowedM06OriginUrl(input.allowedOrigin)) {
    throw new Error("AUTH_PROVIDER_UNCONFIGURED");
  }

  const cookieConfig = createProductionCookieConfig();
  validateCookieConfig(cookieConfig, {
    nodeEnv: "production",
    allowLoopbackTestCookies: false,
  });

  const bootstrapCheck = validateBootstrapStartupConfig({
    env: input.bootstrapEnv,
    hasActiveGlobalAdmin: input.hasActiveGlobalAdmin,
    bootstrapCompleted: input.bootstrapCompleted,
  });
  if (!bootstrapCheck.ok) {
    throw new Error(bootstrapCheck.code);
  }

  const authenticator = new OidcAuthenticatorV1({
    issuers: input.oidcIssuers,
    ...(input.defaultIssuer === undefined ? {} : { defaultIssuer: input.defaultIssuer }),
    processSecret: input.processSecret,
  });

  const bootstrapConfigOrNull = bootstrapCheck.configOrNull;
  const bootstrapNonceGuardOrNull =
    bootstrapConfigOrNull !== null
      ? new SingleUseBootstrapNonceGuardV1(bootstrapConfigOrNull.nonceSha256)
      : null;

  return {
    authenticator,
    bootstrapConfigOrNull,
    bootstrapNonceGuardOrNull,
  };
}

export interface CreateProductionEditorialServerOptionsV1 {
  readonly oidcIssuers: readonly M06OidcIssuerConfigV1[];
  readonly defaultIssuer?: string;
  readonly allowedOrigin: string;
  readonly oidcRedirectUri: string;
  readonly processSecret: Uint8Array | string;
  readonly cursorHmacSecret: Uint8Array | string;
  readonly bootstrapEnv?: M06BootstrapEnvInputV1;
  readonly apiPool?: M06PgPool;
  readonly projectionPool?: M06PgPool;
  readonly objectStorage?: ObjectStorage;
  readonly historicalDraftClosurePort: HistoricalDraftClosureReadPortV1;
  readonly apiAuthorityOptions?: M06ApiAuthorityOptionsV1;
  readonly projectionAuthorityOptions?: M06ProjectionAuthorityOptionsV1;
  readonly portsOverride?: {
    readonly txPort: M06TransactionPortV1;
    readonly authStore: M06AuthStorePortV1;
    readonly auditStore: M06AuditStorePortV1;
    readonly editorialStore: M06EditorialStorePortV1;
    readonly publicationStore: M06PublicationStorePortV1;
    readonly identityClosurePort: ConstructorParameters<
      typeof M06EditorialServiceV1
    >[0]["identityApprovalClosurePort"];
    readonly sourceEvidenceReadPort: SourceEvidenceReadPortV1;
  };
  readonly nowProvider?: () => Date;
}

export interface RunningEditorialServerV1 {
  readonly server: Server;
  readonly handler: EditorialHttpHandlerV1;
  readonly port: number;
  readonly baseUrl: string;
  readonly allowedOrigin: string;
  readonly close: () => Promise<void>;
}

async function inspectBootstrapDatabaseState(
  txPort: M06TransactionPortV1,
  authStore: M06AuthStorePortV1,
): Promise<{ readonly hasActiveGlobalAdmin: boolean; readonly bootstrapCompleted: boolean }> {
  return txPort.withSerializableTransaction(async (tx) => {
    const guard = await authStore.lockGlobalAuthGuard(tx);
    const adminAssignments = await authStore.listAllGlobalAdminAssignments(tx);
    const transitions = await authStore.listAuthTransitionsForTargets(
      tx,
      "ROLE_ASSIGNMENT",
      adminAssignments.map((assignment) => assignment.assignmentId),
    );
    const activeAdmins = getActiveRoleAssignments(adminAssignments, transitions);
    return {
      hasActiveGlobalAdmin: activeAdmins.length > 0,
      bootstrapCompleted: guard.bootstrapCompleted,
    };
  });
}

/**
 * Production composition root for apps/editorial (§2, §4.1, §7).
 * Uses OidcAuthenticatorV1 and production __Host- cookies exclusively.
 */
export async function createProductionEditorialServer(
  options: CreateProductionEditorialServerOptionsV1,
): Promise<{ readonly server: Server; readonly handler: EditorialHttpHandlerV1 }> {
  const ports =
    options.portsOverride ??
    (() => {
      if (
        options.apiPool === undefined ||
        options.projectionPool === undefined ||
        options.objectStorage === undefined
      ) {
        throw new Error("PERSISTENCE_UNAVAILABLE");
      }
      const bundle = createM06PostgresRuntimeBundle(
        options.apiPool,
        options.projectionPool,
        options.objectStorage,
        {
          cursorHmacSecret: options.cursorHmacSecret,
          ...(options.apiAuthorityOptions === undefined
            ? {}
            : { apiAuthorityOptions: options.apiAuthorityOptions }),
          ...(options.projectionAuthorityOptions === undefined
            ? {}
            : { projectionAuthorityOptions: options.projectionAuthorityOptions }),
        },
      );
      return {
        txPort: bundle.transactionPort,
        authStore: bundle.authStore,
        auditStore: bundle.auditStore,
        editorialStore: bundle.editorialStore,
        publicationStore: bundle.publicationStore,
        identityClosurePort: bundle.identityClosurePort,
        sourceEvidenceReadPort: bundle.sourceEvidencePort,
      };
    })();

  const dbBootstrapState = await inspectBootstrapDatabaseState(ports.txPort, ports.authStore);
  const validated = validateProductionStartupConfig({
    oidcIssuers: options.oidcIssuers,
    ...(options.defaultIssuer === undefined ? {} : { defaultIssuer: options.defaultIssuer }),
    allowedOrigin: options.allowedOrigin,
    oidcRedirectUri: options.oidcRedirectUri,
    processSecret: options.processSecret,
    bootstrapEnv: options.bootstrapEnv ?? {
      bootstrapIssuer: process.env.M06_BOOTSTRAP_ISSUER,
      bootstrapSubject: process.env.M06_BOOTSTRAP_SUBJECT,
      bootstrapNonce: process.env.M06_BOOTSTRAP_NONCE,
    },
    hasActiveGlobalAdmin: dbBootstrapState.hasActiveGlobalAdmin,
    bootstrapCompleted: dbBootstrapState.bootstrapCompleted,
  });

  const adminService = new M06AdminServiceV1({
    txPort: ports.txPort,
    authStore: ports.authStore,
    auditStore: ports.auditStore,
    idempotencyStore: ports.editorialStore,
  });

  const editorialService = new M06EditorialServiceV1({
    txPort: ports.txPort,
    editorialStore: ports.editorialStore,
    authStore: ports.authStore,
    auditStore: ports.auditStore,
    historicalDraftClosurePort: options.historicalDraftClosurePort,
    identityApprovalClosurePort: ports.identityClosurePort,
    sourceEvidenceReadPort: ports.sourceEvidenceReadPort,
  });

  const publicationService = new M06PublicationServiceV1({
    txPort: ports.txPort,
    publicationStore: ports.publicationStore,
    editorialStore: ports.editorialStore,
    authStore: ports.authStore,
    auditStore: ports.auditStore,
    identityApprovalClosurePort: ports.identityClosurePort,
    sourceEvidenceReadPort: ports.sourceEvidenceReadPort,
    ...(options.nowProvider === undefined ? {} : { nowProvider: options.nowProvider }),
  });

  const handler = createEditorialHttpHandler({
    authenticator: validated.authenticator,
    txPort: ports.txPort,
    authStore: ports.authStore,
    auditStore: ports.auditStore,
    editorialStore: ports.editorialStore,
    publicationStore: ports.publicationStore,
    sourceEvidenceReadPort: ports.sourceEvidenceReadPort,
    adminService,
    editorialService,
    publicationService,
    cookieConfig: createProductionCookieConfig(),
    cookieRuntimeEnv: {
      nodeEnv: "production",
      allowLoopbackTestCookies: false,
    },
    allowedOrigin: options.allowedOrigin,
    oidcRedirectUri: options.oidcRedirectUri,
    processSecret: options.processSecret,
    bootstrapConfigOrNull: validated.bootstrapConfigOrNull,
    bootstrapNonceGuardOrNull: validated.bootstrapNonceGuardOrNull,
    ...(options.nowProvider === undefined ? {} : { nowProvider: options.nowProvider }),
  });

  const server = createServer((req, res) => {
    void handler.handleRequest(req, res).catch(() => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(
          JSON.stringify({
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "FAILED",
            requestIdOrNull: null,
            code: "PERSISTENCE_UNAVAILABLE",
          }),
        );
      }
    });
  });

  return { server, handler };
}

export async function startProductionEditorialServer(
  options: CreateProductionEditorialServerOptionsV1 & {
    readonly host?: string;
    readonly port?: number;
  },
): Promise<RunningEditorialServerV1> {
  const { server, handler } = await createProductionEditorialServer(options);
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 0;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://${host}:${String(address.port)}`;

  return {
    server,
    handler,
    port: address.port,
    baseUrl,
    allowedOrigin: options.allowedOrigin,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error !== undefined) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    },
  };
}
