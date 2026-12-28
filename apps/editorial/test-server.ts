import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  M06_LIMITS,
  type AuthenticatorV1,
  type HistoricalDraftClosureReadPortV1,
  type IdentityApprovalClosurePortV1,
  type M06AuditStorePortV1,
  type M06AuthStorePortV1,
  type M06EditorialStorePortV1,
  type M06PublicationStorePortV1,
  type M06TransactionPortV1,
  type ObjectStorage,
  type SourceEvidenceReadPortV1,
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
  completeAuthenticatedSignIn,
  createLoopbackTestCookieConfig,
  generateOpaqueId,
  M06AdminServiceV1,
  serializeSessionCookie,
  SingleUseBootstrapNonceGuardV1,
  type M06BootstrapConfigV1,
} from "@ai-ark/security";
import { TestAuthenticatorV1 } from "@ai-ark/security/test-authenticator";
import {
  createEditorialHttpHandler,
  type EditorialExtraRouteHandlerV1,
  type EditorialHttpHandlerV1,
} from "./src/handler.js";

type M06PgPool = Parameters<typeof createM06PostgresRuntimeBundle>[0];

export interface EditorialTestServerOptionsV1 {
  readonly allowTestAuthenticator: boolean;
  readonly signingSecret: string;
}

export function createEditorialTestAuthenticator(
  options: EditorialTestServerOptionsV1,
): TestAuthenticatorV1 {
  return new TestAuthenticatorV1(options);
}

export interface EditorialTestServerPortsV1 {
  readonly txPort: M06TransactionPortV1;
  readonly authStore: M06AuthStorePortV1;
  readonly auditStore: M06AuditStorePortV1;
  readonly editorialStore: M06EditorialStorePortV1;
  readonly publicationStore: M06PublicationStorePortV1;
  readonly identityClosurePort: IdentityApprovalClosurePortV1;
  readonly sourceEvidenceReadPort: SourceEvidenceReadPortV1;
}

export interface StartEditorialTestServerOptionsV1 {
  readonly allowTestAuthenticator: boolean;
  readonly testSigningSecret?: string;
  readonly defaultTestIssuer?: string;
  readonly oidcIssuers?: readonly M06OidcIssuerConfigV1[];
  readonly oidcRedirectUri?: string;
  readonly oidcFetchImpl?: typeof fetch;
  readonly processSecret?: string;
  readonly cursorHmacSecret?: string;
  readonly bootstrapConfigOrNull?: M06BootstrapConfigV1 | null;
  readonly host?: "127.0.0.1" | "localhost";
  readonly port?: number;
  readonly allowedOrigin?: string;
  readonly apiPool?: M06PgPool;
  readonly projectionPool?: M06PgPool;
  readonly objectStorage?: ObjectStorage;
  readonly apiAuthorityOptions?: M06ApiAuthorityOptionsV1;
  readonly projectionAuthorityOptions?: M06ProjectionAuthorityOptionsV1;
  readonly historicalDraftClosurePort: HistoricalDraftClosureReadPortV1;
  readonly portsOverride?: EditorialTestServerPortsV1;
  readonly nowProvider?: () => Date;
}

export interface RunningEditorialTestServerV1 {
  readonly server: Server;
  readonly handler: EditorialHttpHandlerV1;
  readonly port: number;
  readonly baseUrl: string;
  readonly allowedOrigin: string;
  readonly testAuthenticatorOrNull: TestAuthenticatorV1 | null;
  readonly close: () => Promise<void>;
}

/**
 * Explicit test-only loopback HTTP server for contract, integration, and Playwright E2E suites.
 * Fails closed unless NODE_ENV === "test". Supports TestAuthenticatorV1 (via POST /auth/test/session,
 * strictly absent from production server.ts) and/or real OidcAuthenticatorV1 pointed at an in-process
 * FakeOidcIssuerServerV1, using loopback-only m06-test-* cookies.
 */
export async function startEditorialTestServer(
  options: StartEditorialTestServerOptionsV1,
): Promise<RunningEditorialTestServerV1> {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("startEditorialTestServer requires NODE_ENV=test");
  }

  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 0;
  const testSigningSecret = options.testSigningSecret ?? "m06-test-assertion-signing-secret";
  const usingOidcPrimary = options.oidcIssuers !== undefined && options.oidcIssuers.length > 0;
  const processSecret =
    options.processSecret ??
    (usingOidcPrimary ? "m06-test-process-secret-256bit-key" : testSigningSecret);
  const cursorHmacSecret = options.cursorHmacSecret ?? "m06-test-cursor-secret-256bit-key";

  const ports: EditorialTestServerPortsV1 =
    options.portsOverride ??
    (() => {
      if (
        options.apiPool === undefined ||
        options.projectionPool === undefined ||
        options.objectStorage === undefined
      ) {
        throw new Error(
          "startEditorialTestServer requires either portsOverride or (apiPool, projectionPool, objectStorage)",
        );
      }
      const bundle = createM06PostgresRuntimeBundle(
        options.apiPool,
        options.projectionPool,
        options.objectStorage,
        {
          cursorHmacSecret,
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

  let testAuthenticatorOrNull: TestAuthenticatorV1 | null = null;
  if (options.allowTestAuthenticator) {
    testAuthenticatorOrNull = new TestAuthenticatorV1({
      allowTestAuthenticator: true,
      signingSecret: testSigningSecret,
      ...(options.defaultTestIssuer === undefined
        ? {}
        : { defaultIssuer: options.defaultTestIssuer }),
    });
  }

  let primaryAuthenticator: AuthenticatorV1;
  if (options.oidcIssuers !== undefined && options.oidcIssuers.length > 0) {
    primaryAuthenticator = new OidcAuthenticatorV1({
      issuers: options.oidcIssuers,
      processSecret,
      ...(options.oidcFetchImpl === undefined ? {} : { fetchImpl: options.oidcFetchImpl }),
      ...(options.nowProvider === undefined ? {} : { now: options.nowProvider }),
    });
  } else if (testAuthenticatorOrNull !== null) {
    primaryAuthenticator = testAuthenticatorOrNull;
  } else {
    throw new Error("AUTH_PROVIDER_UNCONFIGURED");
  }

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

  // Bind socket first so ephemeral port (port: 0) resolves exact allowedOrigin and redirectUri.
  const handlerRef: { current: EditorialHttpHandlerV1 | undefined } = { current: undefined };
  const server = createServer((req, res) => {
    const activeHandler = handlerRef.current;
    if (activeHandler === undefined) {
      res.statusCode = 503;
      res.end();
      return;
    }
    void activeHandler.handleRequest(req, res).catch(() => {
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

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://${host}:${String(address.port)}`;
  const allowedOrigin = options.allowedOrigin ?? baseUrl;
  const oidcRedirectUri = options.oidcRedirectUri ?? `${baseUrl}/auth/oidc/callback`;

  // Test-only route extensions (NEVER present in production server.ts / handler.ts):
  // - GET /internal/health for test/E2E loopback readiness probes
  // - POST /auth/test/session when allowTestAuthenticator is enabled
  const extraRouteHandler: EditorialExtraRouteHandlerV1 = async (req, res, url, helpers) => {
    const method = (req.method ?? "GET").toUpperCase();
    if (method === "GET" && url.pathname === "/internal/health") {
      helpers.sendJson(res, 200, { status: "ok" });
      return true;
    }
    if (
      testAuthenticatorOrNull === null ||
      method !== "POST" ||
      url.pathname !== "/auth/test/session"
    ) {
      return false;
    }
    const rawBody = await helpers.readBoundedRawBody(req, M06_LIMITS.maxRawRequestBytes);
    if (!rawBody.ok) {
      helpers.sendJson(res, 413, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "REQUEST_TOO_LARGE",
      });
      return true;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.buffer.toString("utf8"));
    } catch {
      helpers.sendJson(res, 400, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "JSON_INVALID",
      });
      return true;
    }
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      Object.keys(parsed).length !== 1 ||
      typeof (parsed as { assertion?: unknown }).assertion !== "string"
    ) {
      helpers.sendJson(res, 400, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "SCHEMA_INVALID",
      });
      return true;
    }
    const verification = await testAuthenticatorOrNull.verifyTestAssertion(
      (parsed as { assertion: string }).assertion,
      helpers.now(),
    );
    if (verification.kind === "DENIED") {
      helpers.sendJson(res, 401, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: null,
        code: verification.code,
        blockerCodes: [],
      });
      return true;
    }
    const requestId = generateOpaqueId("req_");
    const signIn = await completeAuthenticatedSignIn({
      txPort: ports.txPort,
      authStore: ports.authStore,
      auditStore: ports.auditStore,
      verifiedIdentity: verification.identity,
      requestId,
    });
    if (signIn.kind === "DENIED") {
      const status =
        signIn.code === "INVITATION_REQUIRED" || signIn.code === "INVITATION_REVOKED" ? 403 : 401;
      helpers.sendJson(res, status, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: requestId,
        code: signIn.code,
        blockerCodes: [],
      });
      return true;
    }
    if (signIn.kind === "FAILED") {
      helpers.sendJson(res, 503, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: requestId,
        code: signIn.code,
      });
      return true;
    }
    helpers.registerSessionCsrfToken(signIn.session.sessionId, signIn.rawCsrfToken);
    const sessionCookie = serializeSessionCookie(
      helpers.cookieConfig,
      signIn.rawSessionToken,
      signIn.maxAgeSeconds,
    );
    helpers.sendJson(
      res,
      200,
      {
        kind: "AUTHENTICATED",
        principalId: signIn.principal.principalId,
        sessionId: signIn.session.sessionId,
        csrfToken: signIn.rawCsrfToken,
      },
      { setCookies: [sessionCookie] },
    );
    return true;
  };

  const bootstrapConfigOrNull = options.bootstrapConfigOrNull ?? null;
  const bootstrapNonceGuardOrNull =
    bootstrapConfigOrNull !== null
      ? new SingleUseBootstrapNonceGuardV1(bootstrapConfigOrNull.nonceSha256)
      : null;

  const activeHandler = createEditorialHttpHandler({
    authenticator: primaryAuthenticator,
    txPort: ports.txPort,
    authStore: ports.authStore,
    auditStore: ports.auditStore,
    editorialStore: ports.editorialStore,
    publicationStore: ports.publicationStore,
    sourceEvidenceReadPort: ports.sourceEvidenceReadPort,
    adminService,
    editorialService,
    publicationService,
    cookieConfig: createLoopbackTestCookieConfig(),
    cookieRuntimeEnv: {
      nodeEnv: process.env.NODE_ENV,
      allowLoopbackTestCookies: true,
    },
    allowedOrigin,
    oidcRedirectUri,
    processSecret,
    bootstrapConfigOrNull,
    bootstrapNonceGuardOrNull,
    ...(options.nowProvider === undefined ? {} : { nowProvider: options.nowProvider }),
    extraRouteHandler,
  });

  handlerRef.current = activeHandler;

  return {
    server,
    handler: activeHandler,
    port: address.port,
    baseUrl,
    allowedOrigin,
    testAuthenticatorOrNull,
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
