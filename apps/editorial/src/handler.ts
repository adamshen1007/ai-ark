import type { IncomingMessage, ServerResponse } from "node:http";

import {
  M06_LIMITS,
  M06RequestIdSchema,
  sha256HexM06,
  type AuthenticatedPrincipalV1,
  type AuthenticatorV1,
  type M06AuditStorePortV1,
  type M06AuthenticationErrorCode,
  type M06AuthStorePortV1,
  type M06CommandKind,
  type M06CommandResultV1,
  type M06EditorialStorePortV1,
  type M06PublicationStorePortV1,
  type M06TransactionPortV1,
  type SessionRecordV1,
  type SourceEvidenceReadPortV1,
} from "@ai-ark/contracts";
import type { M06EditorialServiceV1 } from "@ai-ark/editorial";
import type { M06PublicationServiceV1 } from "@ai-ark/publication";
import {
  applyM06SecurityHeaders,
  completeAuthenticatedSignIn,
  createBootstrapConfirmPreAuthTransaction,
  executeBootstrap,
  generateOpaqueId,
  getSingleCookieValue,
  hashTokenSha256,
  isMfaAssuranceFresh,
  logoutSession,
  M06_CSRF_HEADER_NAME,
  parseReturnTarget,
  recordAuthenticationDeniedAudit,
  recordAuthorizationDeniedAudit,
  serializeClearPreAuthCookie,
  serializeClearSessionCookie,
  serializePreAuthCookie,
  serializeSessionCookie,
  touchSession,
  unsealPkceVerifier,
  validateBootstrapPostRequest,
  validateCookieConfig,
  validateOidcCallbackQueryParams,
  validatePostSessionMutationRequest,
  verifyPreAuthHandle,
  verifySession,
  type M06AdminServiceV1,
  type M06BootstrapConfigV1,
  type M06CookieConfigV1,
  type SingleUseBootstrapNonceGuardV1,
} from "@ai-ark/security";
import { EDITORIAL_CSS, PROGRESSIVE_CLIENT_SCRIPT } from "@ai-ark/ui";

import {
  queryAuthorizedEditorialReview,
  resolveAuthorizedReviewSourceContext,
} from "./review-query.js";
import {
  EDITORIAL_CSS_ASSET_PATH,
  PROGRESSIVE_CLIENT_ASSET_PATH,
  renderBootstrapConfirmHtml,
  renderEditorialWorkspaceHtml,
} from "./ssr.js";

export const M06_EXACT_HTTP_ROUTES = [
  "GET /auth/oidc/start",
  "GET /auth/oidc/callback",
  "POST /auth/bootstrap",
  "POST /auth/logout",
  "GET /internal/editorial-reviews/:reviewId",
  "GET /internal/editorial-reviews/:reviewId/source-entries",
  "GET /internal/editorial-reviews/:reviewId/source-documents/:documentId",
  "GET /internal/editorial-reviews/:reviewId/evidence/:evidenceItemId",
  "GET /internal/publication-snapshots/:snapshotId",
  "POST /internal/editorial-reviews",
  "POST /internal/editorial-reviews/:reviewId/fields/:fieldKey/decisions",
  "POST /internal/editorial-reviews/:reviewId/notes",
  "POST /internal/editorial-reviews/:reviewId/evaluate",
  "POST /internal/editorial-reviews/:reviewId/blockers/:blockerId/override",
  "POST /internal/editorial-reviews/:reviewId/reject",
  "POST /internal/editorial-reviews/:reviewId/approve",
  "POST /internal/publication-snapshots/:snapshotId/hide",
  "POST /internal/publication-snapshots/:snapshotId/revoke",
  "POST /internal/admin/invitations",
  "POST /internal/admin/invitations/:invitationId/revoke",
  "POST /internal/admin/principals/:principalId/roles",
  "POST /internal/admin/principals/:principalId/roles/:assignmentId/revoke",
  "POST /internal/admin/delegations",
  "POST /internal/admin/delegations/:delegationId/revoke",
] as const;

const FORBIDDEN_ACTOR_FORGERY_KEYS = new Set([
  "actorPrincipalId",
  "actorId",
  "actorRole",
  "actorRoles",
  "principalId",
  "roles",
  "sessionId",
  "issuer",
  "subject",
  "approvedByPrincipalId",
  "reviewerId",
  "authorPrincipalId",
  "authorizedByPrincipalId",
  "grantedByPrincipalIdOrSystem",
]);

export interface EditorialHttpResponseHelpersV1 {
  readonly cookieConfig: M06CookieConfigV1;
  readonly allowedOrigin: string;
  readonly now: () => Date;
  readonly registerSessionCsrfToken: (sessionId: string, rawCsrfToken: string) => void;
  readonly sendJson: (
    res: ServerResponse,
    statusCode: number,
    body: unknown,
    options?: { readonly setCookies?: readonly string[]; readonly cacheControl?: string },
  ) => void;
  readonly readBoundedRawBody: (
    req: IncomingMessage,
    maxBytes: number,
  ) => Promise<{ readonly ok: true; readonly buffer: Buffer } | { readonly ok: false }>;
}

export type EditorialExtraRouteHandlerV1 = (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  helpers: EditorialHttpResponseHelpersV1,
) => Promise<boolean>;

export interface EditorialHttpHandlerDependenciesV1 {
  readonly authenticator: AuthenticatorV1;
  readonly txPort: M06TransactionPortV1;
  readonly authStore: M06AuthStorePortV1;
  readonly auditStore: M06AuditStorePortV1;
  readonly editorialStore: M06EditorialStorePortV1;
  readonly publicationStore: M06PublicationStorePortV1;
  readonly sourceEvidenceReadPort: SourceEvidenceReadPortV1;
  readonly adminService: M06AdminServiceV1;
  readonly editorialService: M06EditorialServiceV1;
  readonly publicationService: M06PublicationServiceV1;
  readonly cookieConfig: M06CookieConfigV1;
  readonly cookieRuntimeEnv: {
    readonly nodeEnv: string | undefined;
    readonly allowLoopbackTestCookies: boolean;
  };
  readonly allowedOrigin: string;
  readonly oidcRedirectUri: string;
  readonly processSecret: Uint8Array | string;
  readonly bootstrapConfigOrNull?: M06BootstrapConfigV1 | null;
  readonly bootstrapNonceGuardOrNull?: SingleUseBootstrapNonceGuardV1 | null;
  readonly nowProvider?: () => Date;
  readonly extraRouteHandler?: EditorialExtraRouteHandlerV1;
}

export interface EditorialHttpHandlerV1 {
  readonly handleRequest: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  readonly registerSessionCsrfToken: (sessionId: string, rawCsrfToken: string) => void;
  readonly getSessionCsrfToken: (sessionId: string) => string | undefined;
}

function getHeaderSingle(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name.toLowerCase()];
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value) && value.length > 0) {
    return value.join("; ");
  }
  return null;
}

function prefersHtml(req: IncomingMessage): boolean {
  const accept = (getHeaderSingle(req, "accept") ?? "").toLowerCase();
  if (accept.length === 0) {
    return false;
  }
  const htmlIndex = accept.indexOf("text/html");
  const jsonIndex = accept.indexOf("application/json");
  if (htmlIndex === -1) {
    return false;
  }
  if (jsonIndex === -1) {
    return true;
  }
  return htmlIndex < jsonIndex;
}

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    if (decoded.length === 0 || decoded.includes("\u0000")) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function readBoundedRawBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ readonly ok: true; readonly buffer: Buffer } | { readonly ok: false }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let exceeded = false;

    req.on("data", (chunk: Buffer | string) => {
      if (exceeded) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        exceeded = true;
        req.resume();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (exceeded) {
        resolve({ ok: false });
        return;
      }
      resolve({ ok: true, buffer: Buffer.concat(chunks, totalBytes) });
    });
    req.on("error", (error) => {
      reject(error);
    });
  });
}

function writeResponseHeaders(
  res: ServerResponse,
  statusCode: number,
  contentType: string,
  options?: {
    readonly setCookies?: readonly string[];
    readonly cacheControl?: string;
    readonly location?: string;
  },
): void {
  const headers = new Headers();
  applyM06SecurityHeaders(headers, {
    cacheControl: options?.cacheControl ?? "no-store",
  });
  headers.set("Content-Type", contentType);
  if (options?.location !== undefined) {
    headers.set("Location", options.location);
  }
  for (const [key, value] of headers.entries()) {
    res.setHeader(key, value);
  }
  if (options?.setCookies !== undefined && options.setCookies.length > 0) {
    res.setHeader("Set-Cookie", [...options.setCookies]);
  }
  res.statusCode = statusCode;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  options?: { readonly setCookies?: readonly string[]; readonly cacheControl?: string },
): void {
  writeResponseHeaders(res, statusCode, "application/json; charset=utf-8", options);
  res.end(JSON.stringify(body));
}

function sendHtml(
  res: ServerResponse,
  statusCode: number,
  html: string,
  options?: { readonly setCookies?: readonly string[]; readonly cacheControl?: string },
): void {
  writeResponseHeaders(res, statusCode, "text/html; charset=utf-8", options);
  res.end(html);
}

function sendRedirect(
  res: ServerResponse,
  location: string,
  options?: { readonly setCookies?: readonly string[] },
): void {
  writeResponseHeaders(res, 303, "text/plain; charset=utf-8", {
    location,
    ...(options?.setCookies === undefined ? {} : { setCookies: options.setCookies }),
    cacheControl: "no-store",
  });
  res.end("");
}

function sendTextAsset(res: ServerResponse, contentType: string, content: string): void {
  writeResponseHeaders(res, 200, contentType, {
    cacheControl: "public, max-age=3600, immutable",
  });
  res.end(content);
}

function mapCommandResultToHttpStatus(result: M06CommandResultV1): number {
  switch (result.kind) {
    case "ACCEPTED":
      return 200;
    case "MALFORMED":
      if (result.code === "REQUEST_TOO_LARGE") return 413;
      if (result.code === "CSRF_INVALID") return 403;
      return 400;
    case "CONFLICT":
      return 409;
    case "REJECTED":
      switch (result.code) {
        case "AUTH_REQUIRED":
        case "AUTH_INVALID":
        case "AUTH_EXPIRED":
        case "SESSION_REVOKED":
          return 401;
        case "INVITATION_REQUIRED":
        case "INVITATION_REVOKED":
        case "MFA_ASSURANCE_REQUIRED":
        case "ROLE_NOT_AUTHORIZED":
        case "OBJECT_NOT_AUTHORIZED":
        case "STATE_NOT_AUTHORIZED":
        case "DELEGATION_REQUIRED":
        case "DELEGATION_EXPIRED":
        case "SEPARATION_OF_DUTIES_REQUIRED":
          return 403;
        case "BOOTSTRAP_ALREADY_COMPLETED":
          return 409;
        case "DRAFT_NOT_FOUND":
          return 404;
        case "AUTH_PROVIDER_UNCONFIGURED":
        case "BOOTSTRAP_CONFIGURATION_INVALID":
          return 503;
        default:
          return 422;
      }
    case "FAILED":
      if (result.code === "CAPACITY_EXCEEDED") return 422;
      if (
        result.code === "PERSISTENCE_INTEGRITY_FAILED" ||
        result.code === "CONTENT_HASH_COLLISION"
      ) {
        return 500;
      }
      return 503;
  }
}

interface MatchedCommandRouteV1 {
  readonly service: "EDITORIAL" | "PUBLICATION" | "ADMIN";
  readonly commandKind: M06CommandKind;
  readonly isApproval: boolean;
  readonly pathBindings: Readonly<Record<string, string>>;
}

function matchPostCommandRoute(rawPathname: string): MatchedCommandRouteV1 | null {
  if (rawPathname === "/internal/editorial-reviews") {
    return {
      service: "EDITORIAL",
      commandKind: "OpenReview",
      isApproval: false,
      pathBindings: {},
    };
  }
  if (rawPathname === "/internal/admin/invitations") {
    return {
      service: "ADMIN",
      commandKind: "InvitePrincipal",
      isApproval: false,
      pathBindings: {},
    };
  }
  if (rawPathname === "/internal/admin/delegations") {
    return {
      service: "ADMIN",
      commandKind: "GrantDelegation",
      isApproval: false,
      pathBindings: {},
    };
  }

  const segments = rawPathname.split("/");
  // Leading slash produces segments[0] === ""
  if (segments[0] !== "") {
    return null;
  }

  // /internal/editorial-reviews/:reviewId/...
  if (segments[1] === "internal" && segments[2] === "editorial-reviews") {
    const rawReviewId = segments[3];
    if (rawReviewId === undefined) return null;
    const reviewId = safeDecodeSegment(rawReviewId);
    if (reviewId === null) return null;

    if (segments.length === 5) {
      if (segments[4] === "notes") {
        return {
          service: "EDITORIAL",
          commandKind: "AddReviewerNote",
          isApproval: false,
          pathBindings: { reviewId },
        };
      }
      if (segments[4] === "evaluate") {
        return {
          service: "EDITORIAL",
          commandKind: "EvaluateReview",
          isApproval: false,
          pathBindings: { reviewId },
        };
      }
      if (segments[4] === "reject") {
        return {
          service: "EDITORIAL",
          commandKind: "RejectReview",
          isApproval: false,
          pathBindings: { reviewId },
        };
      }
      if (segments[4] === "approve") {
        return {
          service: "PUBLICATION",
          commandKind: "ApproveInternalPublication",
          isApproval: true,
          pathBindings: { reviewId },
        };
      }
      return null;
    }

    // /internal/editorial-reviews/:reviewId/fields/:fieldKey/decisions
    if (segments.length === 7 && segments[4] === "fields" && segments[6] === "decisions") {
      const rawFieldKey = segments[5];
      if (rawFieldKey === undefined) return null;
      const fieldKey = safeDecodeSegment(rawFieldKey);
      if (fieldKey === null) return null;
      return {
        service: "EDITORIAL",
        commandKind: "RecordFieldDecision",
        isApproval: false,
        pathBindings: { reviewId, fieldKey },
      };
    }

    // /internal/editorial-reviews/:reviewId/blockers/:blockerId/override
    if (segments.length === 7 && segments[4] === "blockers" && segments[6] === "override") {
      const rawBlockerId = segments[5];
      if (rawBlockerId === undefined) return null;
      const blockerRecordId = safeDecodeSegment(rawBlockerId);
      if (blockerRecordId === null) return null;
      return {
        service: "EDITORIAL",
        commandKind: "OverrideSoftBlocker",
        isApproval: false,
        pathBindings: { reviewId, blockerRecordId },
      };
    }

    return null;
  }

  // /internal/publication-snapshots/:snapshotId/{hide|revoke}
  if (
    segments.length === 5 &&
    segments[1] === "internal" &&
    segments[2] === "publication-snapshots"
  ) {
    const rawSnapshotId = segments[3];
    if (rawSnapshotId === undefined) return null;
    const publicationSnapshotId = safeDecodeSegment(rawSnapshotId);
    if (publicationSnapshotId === null) return null;
    if (segments[4] === "hide") {
      return {
        service: "PUBLICATION",
        commandKind: "HideInternalPublication",
        isApproval: false,
        pathBindings: { publicationSnapshotId },
      };
    }
    if (segments[4] === "revoke") {
      return {
        service: "PUBLICATION",
        commandKind: "RevokeInternalPublication",
        isApproval: false,
        pathBindings: { publicationSnapshotId },
      };
    }
    return null;
  }

  // /internal/admin/...
  if (segments[1] === "internal" && segments[2] === "admin") {
    // /internal/admin/invitations/:invitationId/revoke
    if (segments.length === 6 && segments[3] === "invitations" && segments[5] === "revoke") {
      const rawInvitationId = segments[4];
      if (rawInvitationId === undefined) return null;
      const invitationId = safeDecodeSegment(rawInvitationId);
      if (invitationId === null) return null;
      return {
        service: "ADMIN",
        commandKind: "RevokeInvitation",
        isApproval: false,
        pathBindings: { invitationId },
      };
    }

    // /internal/admin/principals/:principalId/roles
    if (segments.length === 6 && segments[3] === "principals" && segments[5] === "roles") {
      const rawPrincipalId = segments[4];
      if (rawPrincipalId === undefined) return null;
      const targetPrincipalId = safeDecodeSegment(rawPrincipalId);
      if (targetPrincipalId === null) return null;
      return {
        service: "ADMIN",
        commandKind: "AssignRole",
        isApproval: false,
        pathBindings: { targetPrincipalId },
      };
    }

    // /internal/admin/principals/:principalId/roles/:assignmentId/revoke
    if (
      segments.length === 8 &&
      segments[3] === "principals" &&
      segments[5] === "roles" &&
      segments[7] === "revoke"
    ) {
      const rawPrincipalId = segments[4];
      const rawAssignmentId = segments[6];
      if (rawPrincipalId === undefined || rawAssignmentId === undefined) return null;
      const targetPrincipalId = safeDecodeSegment(rawPrincipalId);
      const assignmentId = safeDecodeSegment(rawAssignmentId);
      if (targetPrincipalId === null || assignmentId === null) return null;
      return {
        service: "ADMIN",
        commandKind: "RevokeRole",
        isApproval: false,
        pathBindings: { targetPrincipalId, assignmentId },
      };
    }

    // /internal/admin/delegations/:delegationId/revoke
    if (segments.length === 6 && segments[3] === "delegations" && segments[5] === "revoke") {
      const rawDelegationId = segments[4];
      if (rawDelegationId === undefined) return null;
      const delegationId = safeDecodeSegment(rawDelegationId);
      if (delegationId === null) return null;
      return {
        service: "ADMIN",
        commandKind: "RevokeDelegation",
        isApproval: false,
        pathBindings: { delegationId },
      };
    }
  }

  return null;
}

type MatchedGetQueryRouteV1 =
  | { readonly kind: "REVIEW"; readonly reviewId: string }
  | { readonly kind: "SOURCE_ENTRIES"; readonly reviewId: string }
  | { readonly kind: "SOURCE_DOCUMENT"; readonly reviewId: string; readonly documentId: string }
  | { readonly kind: "EVIDENCE"; readonly reviewId: string; readonly evidenceItemId: string }
  | { readonly kind: "PUBLICATION_SNAPSHOT"; readonly snapshotId: string };

function matchGetQueryRoute(rawPathname: string): MatchedGetQueryRouteV1 | null {
  const segments = rawPathname.split("/");
  if (segments[0] !== "" || segments[1] !== "internal") {
    return null;
  }

  if (segments[2] === "editorial-reviews") {
    const rawReviewId = segments[3];
    if (rawReviewId === undefined) return null;
    const reviewId = safeDecodeSegment(rawReviewId);
    if (reviewId === null) return null;

    if (segments.length === 4) {
      return { kind: "REVIEW", reviewId };
    }
    if (segments.length === 5 && segments[4] === "source-entries") {
      return { kind: "SOURCE_ENTRIES", reviewId };
    }
    if (segments.length === 6 && segments[4] === "source-documents") {
      const rawDocId = segments[5];
      if (rawDocId === undefined) return null;
      const documentId = safeDecodeSegment(rawDocId);
      if (documentId === null) return null;
      return { kind: "SOURCE_DOCUMENT", reviewId, documentId };
    }
    if (segments.length === 6 && segments[4] === "evidence") {
      const rawEvId = segments[5];
      if (rawEvId === undefined) return null;
      const evidenceItemId = safeDecodeSegment(rawEvId);
      if (evidenceItemId === null) return null;
      return { kind: "EVIDENCE", reviewId, evidenceItemId };
    }
    return null;
  }

  if (segments.length === 4 && segments[2] === "publication-snapshots") {
    const rawSnapshotId = segments[3];
    if (rawSnapshotId === undefined) return null;
    const snapshotId = safeDecodeSegment(rawSnapshotId);
    if (snapshotId === null) return null;
    return { kind: "PUBLICATION_SNAPSHOT", snapshotId };
  }

  return null;
}

function parseSingleOptionalQueryParam(
  searchParams: URLSearchParams,
  allowedKeys: ReadonlySet<string>,
): { readonly ok: true; readonly values: ReadonlyMap<string, string> } | { readonly ok: false } {
  const values = new Map<string, string>();
  for (const [key, value] of searchParams.entries()) {
    if (!allowedKeys.has(key) || values.has(key)) {
      return { ok: false };
    }
    values.set(key, value);
  }
  return { ok: true, values };
}

function isLoopbackRemoteAddress(remoteAddress: string | undefined): boolean {
  if (remoteAddress === undefined) {
    return false;
  }
  const normalized = remoteAddress.trim().toLowerCase();
  return normalized === "127.0.0.1" || normalized === "::1" || normalized === "::ffff:127.0.0.1";
}

export function createEditorialHttpHandler(
  deps: EditorialHttpHandlerDependenciesV1,
): EditorialHttpHandlerV1 {
  validateCookieConfig(deps.cookieConfig, deps.cookieRuntimeEnv);

  const now = deps.nowProvider ?? (() => new Date());
  const sessionCsrfTokens = new Map<string, string>();
  const bootstrapUpstreamExpiryByTx = new Map<string, string>();

  const registerSessionCsrfToken = (sessionId: string, rawCsrfToken: string): void => {
    sessionCsrfTokens.set(sessionId, rawCsrfToken);
  };

  const getSessionCsrfToken = (sessionId: string): string | undefined =>
    sessionCsrfTokens.get(sessionId);

  const helpers: EditorialHttpResponseHelpersV1 = {
    cookieConfig: deps.cookieConfig,
    allowedOrigin: deps.allowedOrigin,
    now,
    registerSessionCsrfToken,
    sendJson,
    readBoundedRawBody,
  };

  async function recordAnonymousAuthDeniedAudit(input: {
    readonly errorCode: M06AuthenticationErrorCode;
    readonly routeKey: string;
    readonly requestId: string;
    readonly transactionIdOrNull: string | null;
    readonly knownPrincipalIdOrNull?: string | null;
  }): Promise<void> {
    await recordAuthenticationDeniedAudit({
      txPort: deps.txPort,
      auditStore: deps.auditStore,
      errorCode: input.errorCode,
      routeKey: input.routeKey,
      requestId: input.requestId,
      transactionIdOrNull: input.transactionIdOrNull,
      ...(input.knownPrincipalIdOrNull === undefined
        ? {}
        : { knownPrincipalIdOrNull: input.knownPrincipalIdOrNull }),
    });
  }

  async function authenticateSessionFromRequest(
    req: IncomingMessage,
    options?: { readonly touch?: boolean },
  ): Promise<
    | {
        readonly ok: true;
        readonly session: SessionRecordV1;
        readonly principal: AuthenticatedPrincipalV1;
      }
    | {
        readonly ok: false;
        readonly code: M06AuthenticationErrorCode;
        readonly knownPrincipalIdOrNull: string | null;
      }
  > {
    const cookieLookup = getSingleCookieValue(
      getHeaderSingle(req, "cookie"),
      deps.cookieConfig.sessionCookieName,
    );
    if (cookieLookup.kind === "MISSING") {
      return { ok: false, code: "AUTH_REQUIRED", knownPrincipalIdOrNull: null };
    }
    if (cookieLookup.kind === "DUPLICATE") {
      return { ok: false, code: "AUTH_INVALID", knownPrincipalIdOrNull: null };
    }

    const tokenSha256 = hashTokenSha256(cookieLookup.value);
    const session = await deps.authStore.findSessionByTokenSha256(null, tokenSha256);
    if (session === undefined) {
      return { ok: false, code: "AUTH_REQUIRED", knownPrincipalIdOrNull: null };
    }
    const principalRecord = await deps.authStore.findPrincipalById(null, session.principalId);
    const currentTime = now();
    const verified = verifySession({
      session,
      principal: principalRecord,
      now: currentTime,
    });
    if (!verified.ok) {
      return {
        ok: false,
        code: verified.code,
        knownPrincipalIdOrNull: principalRecord?.principalId ?? session.principalId,
      };
    }

    if (options?.touch !== false && currentTime.getTime() > Date.parse(session.lastSeenAt)) {
      try {
        const touchedResult = await deps.txPort.withSerializableTransaction(async (tx) => {
          const locked = await deps.authStore.lockPrincipalsAndSessionsInOrder(
            tx,
            [session.principalId],
            [session.sessionId],
          );
          const lockedPrincipal = locked.principals[0];
          const lockedSession = locked.sessions[0];
          const touchNow = deps.nowProvider !== undefined ? currentTime : new Date(tx.dbNowIso);
          const reVerified = verifySession({
            session: lockedSession,
            principal: lockedPrincipal,
            now: touchNow,
          });
          if (!reVerified.ok || lockedSession === undefined) {
            return {
              ok: false as const,
              code: reVerified.ok ? ("SESSION_REVOKED" as const) : reVerified.code,
              knownPrincipalIdOrNull: lockedPrincipal?.principalId ?? session.principalId,
            };
          }
          if (touchNow.getTime() > Date.parse(lockedSession.lastSeenAt)) {
            const updatedSession = touchSession(lockedSession, touchNow.toISOString());
            await deps.authStore.updateSession(tx, lockedSession.sessionVersion, updatedSession);
            return {
              ok: true as const,
              session: updatedSession,
              principal: reVerified.principal,
            };
          }
          return {
            ok: true as const,
            session: lockedSession,
            principal: reVerified.principal,
          };
        });
        return touchedResult;
      } catch {
        // Fall back to the already-verified session if touch could not be persisted concurrently.
      }
    }

    return { ok: true, session, principal: verified.principal };
  }

  async function isBootstrapStillPending(): Promise<boolean> {
    if (deps.bootstrapConfigOrNull === undefined || deps.bootstrapConfigOrNull === null) {
      return false;
    }
    if (deps.bootstrapNonceGuardOrNull?.isConsumed === true) {
      return false;
    }
    try {
      return await deps.txPort.withSerializableTransaction(async (tx) => {
        const guard = await deps.authStore.lockGlobalAuthGuard(tx);
        if (guard.bootstrapCompleted) {
          return false;
        }
        const counts = await deps.authStore.countAllAuthRecordsForBootstrap(tx);
        return counts.principals === 0 && counts.invitations === 0 && counts.roleAssignments === 0;
      });
    } catch {
      return false;
    }
  }

  async function handleOidcStart(res: ServerResponse, url: URL): Promise<void> {
    const queryCheck = parseSingleOptionalQueryParam(url.searchParams, new Set(["returnTarget"]));
    if (!queryCheck.ok) {
      sendJson(res, 400, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "SCHEMA_INVALID",
      });
      return;
    }
    const returnTarget = parseReturnTarget(queryCheck.values.get("returnTarget"));
    if (returnTarget === null) {
      sendJson(res, 400, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "SCHEMA_INVALID",
      });
      return;
    }

    try {
      const started = await deps.authenticator.startAuth({ returnTarget });
      await deps.authStore.savePreAuthTransaction(started.transaction);
      const cookie = serializePreAuthCookie(
        deps.cookieConfig,
        started.signedPreAuthCookieValue,
        M06_LIMITS.preAuthTtlSeconds,
      );
      sendRedirect(res, started.authorizationUrl, { setCookies: [cookie] });
    } catch {
      sendJson(res, 503, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: null,
        code: "AUTH_PROVIDER_UNCONFIGURED",
        blockerCodes: [],
      });
    }
  }

  async function handleOidcCallback(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const requestId = generateOpaqueId("req_");
    const clearPreAuthCookie = serializeClearPreAuthCookie(deps.cookieConfig);
    const paramsResult = validateOidcCallbackQueryParams(url.searchParams);
    if (!paramsResult.ok) {
      await recordAnonymousAuthDeniedAudit({
        errorCode: "AUTH_INVALID",
        routeKey: "GET /auth/oidc/callback",
        requestId,
        transactionIdOrNull: null,
      });
      sendJson(
        res,
        401,
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: requestId,
          code: "AUTH_INVALID",
          blockerCodes: [],
        },
        { setCookies: [clearPreAuthCookie] },
      );
      return;
    }

    const cookieLookup = getSingleCookieValue(
      getHeaderSingle(req, "cookie"),
      deps.cookieConfig.preAuthCookieName,
    );
    if (cookieLookup.kind !== "FOUND") {
      await recordAnonymousAuthDeniedAudit({
        errorCode: "AUTH_INVALID",
        routeKey: "GET /auth/oidc/callback",
        requestId,
        transactionIdOrNull: null,
      });
      sendJson(
        res,
        401,
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: requestId,
          code: "AUTH_INVALID",
          blockerCodes: [],
        },
        { setCookies: [clearPreAuthCookie] },
      );
      return;
    }

    const transactionId = verifyPreAuthHandle(cookieLookup.value, deps.processSecret);
    if (transactionId === null) {
      await recordAnonymousAuthDeniedAudit({
        errorCode: "AUTH_INVALID",
        routeKey: "GET /auth/oidc/callback",
        requestId,
        transactionIdOrNull: null,
      });
      sendJson(
        res,
        401,
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: requestId,
          code: "AUTH_INVALID",
          blockerCodes: [],
        },
        { setCookies: [clearPreAuthCookie] },
      );
      return;
    }

    const currentTime = now();
    let consumedTx;
    try {
      consumedTx = await deps.authStore.consumePreAuthTransaction(
        transactionId,
        currentTime.toISOString(),
      );
    } catch {
      consumedTx = undefined;
    }

    try {
      if (consumedTx?.kind !== "OIDC_LOGIN") {
        await recordAnonymousAuthDeniedAudit({
          errorCode: "AUTH_INVALID",
          routeKey: "GET /auth/oidc/callback",
          requestId,
          transactionIdOrNull: transactionId,
        });
        sendJson(
          res,
          401,
          {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "REJECTED",
            requestIdOrNull: requestId,
            code: "AUTH_INVALID",
            blockerCodes: [],
          },
          { setCookies: [clearPreAuthCookie] },
        );
        return;
      }

      if (Date.parse(consumedTx.expiresAt) <= currentTime.getTime()) {
        await recordAnonymousAuthDeniedAudit({
          errorCode: "AUTH_EXPIRED",
          routeKey: "GET /auth/oidc/callback",
          requestId,
          transactionIdOrNull: consumedTx.transactionId,
        });
        sendJson(
          res,
          401,
          {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "REJECTED",
            requestIdOrNull: requestId,
            code: "AUTH_EXPIRED",
            blockerCodes: [],
          },
          { setCookies: [clearPreAuthCookie] },
        );
        return;
      }

      if (
        sha256HexM06(paramsResult.state) !== consumedTx.stateHash ||
        consumedTx.sealedPkceVerifierOrNull === null ||
        consumedTx.pkceVerifierHashOrNull === null
      ) {
        await recordAnonymousAuthDeniedAudit({
          errorCode: "AUTH_INVALID",
          routeKey: "GET /auth/oidc/callback",
          requestId,
          transactionIdOrNull: consumedTx.transactionId,
        });
        sendJson(
          res,
          401,
          {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "REJECTED",
            requestIdOrNull: requestId,
            code: "AUTH_INVALID",
            blockerCodes: [],
          },
          { setCookies: [clearPreAuthCookie] },
        );
        return;
      }

      const unsealedVerifier = unsealPkceVerifier(
        consumedTx.sealedPkceVerifierOrNull,
        deps.processSecret,
        consumedTx.transactionId,
      );
      if (
        unsealedVerifier === null ||
        sha256HexM06(unsealedVerifier) !== consumedTx.pkceVerifierHashOrNull
      ) {
        await recordAnonymousAuthDeniedAudit({
          errorCode: "AUTH_INVALID",
          routeKey: "GET /auth/oidc/callback",
          requestId,
          transactionIdOrNull: consumedTx.transactionId,
        });
        sendJson(
          res,
          401,
          {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "REJECTED",
            requestIdOrNull: requestId,
            code: "AUTH_INVALID",
            blockerCodes: [],
          },
          { setCookies: [clearPreAuthCookie] },
        );
        return;
      }

      const verification = await deps.authenticator.exchangeAndVerifyCallback({
        code: paramsResult.code,
        state: paramsResult.state,
        issOrNull: paramsResult.issOrNull,
        transaction: consumedTx,
        unsealedPkceVerifier: unsealedVerifier,
        expectedRedirectUri: deps.oidcRedirectUri,
        now: currentTime,
      });

      if (verification.kind === "DENIED") {
        await recordAnonymousAuthDeniedAudit({
          errorCode: verification.code,
          routeKey: "GET /auth/oidc/callback",
          requestId,
          transactionIdOrNull: consumedTx.transactionId,
        });
        sendJson(
          res,
          401,
          {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "REJECTED",
            requestIdOrNull: requestId,
            code: verification.code,
            blockerCodes: [],
          },
          { setCookies: [clearPreAuthCookie] },
        );
        return;
      }

      const identity = verification.identity;
      const bootstrapConfig = deps.bootstrapConfigOrNull ?? null;
      if (
        bootstrapConfig !== null &&
        identity.issuer === bootstrapConfig.issuer &&
        identity.subject === bootstrapConfig.subject &&
        (await isBootstrapStillPending())
      ) {
        if (!isMfaAssuranceFresh(identity.assurance, currentTime)) {
          await recordAnonymousAuthDeniedAudit({
            errorCode: "MFA_ASSURANCE_REQUIRED",
            routeKey: "GET /auth/oidc/callback",
            requestId,
            transactionIdOrNull: consumedTx.transactionId,
          });
          sendJson(
            res,
            403,
            {
              schemaVersion: "M06_COMMAND_RESULT_V1",
              kind: "REJECTED",
              requestIdOrNull: requestId,
              code: "MFA_ASSURANCE_REQUIRED",
              blockerCodes: [],
            },
            { setCookies: [clearPreAuthCookie] },
          );
          return;
        }

        const bootstrapPreAuth = createBootstrapConfirmPreAuthTransaction({
          issuer: identity.issuer,
          verifiedSubject: identity.subject,
          verifiedAssurance: identity.assurance,
          returnTarget: consumedTx.returnTarget,
          processSecret: deps.processSecret,
          now: currentTime,
        });
        await deps.authStore.savePreAuthTransaction(bootstrapPreAuth.transaction);
        bootstrapUpstreamExpiryByTx.set(
          bootstrapPreAuth.transaction.transactionId,
          identity.upstreamExpiresAt,
        );
        const bootstrapCookie = serializePreAuthCookie(
          deps.cookieConfig,
          bootstrapPreAuth.signedCookieValue,
          M06_LIMITS.preAuthTtlSeconds,
        );
        if (prefersHtml(req)) {
          sendHtml(
            res,
            200,
            renderBootstrapConfirmHtml({
              bootstrapCsrfToken: bootstrapPreAuth.bootstrapCsrfToken,
            }),
            { setCookies: [bootstrapCookie] },
          );
        } else {
          sendJson(
            res,
            200,
            {
              kind: "BOOTSTRAP_REQUIRED",
              bootstrapCsrfToken: bootstrapPreAuth.bootstrapCsrfToken,
              returnTarget: consumedTx.returnTarget,
            },
            { setCookies: [bootstrapCookie] },
          );
        }
        return;
      }

      const signIn = await completeAuthenticatedSignIn({
        txPort: deps.txPort,
        authStore: deps.authStore,
        auditStore: deps.auditStore,
        verifiedIdentity: identity,
        requestId,
      });

      if (signIn.kind === "DENIED") {
        await recordAnonymousAuthDeniedAudit({
          errorCode: signIn.code,
          routeKey: "GET /auth/oidc/callback",
          requestId,
          transactionIdOrNull: consumedTx.transactionId,
        });
        const statusCode =
          signIn.code === "INVITATION_REQUIRED" || signIn.code === "INVITATION_REVOKED" ? 403 : 401;
        sendJson(
          res,
          statusCode,
          {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "REJECTED",
            requestIdOrNull: requestId,
            code: signIn.code,
            blockerCodes: [],
          },
          { setCookies: [clearPreAuthCookie] },
        );
        return;
      }

      if (signIn.kind === "FAILED") {
        sendJson(
          res,
          503,
          {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "FAILED",
            requestIdOrNull: requestId,
            code: signIn.code,
          },
          { setCookies: [clearPreAuthCookie] },
        );
        return;
      }

      registerSessionCsrfToken(signIn.session.sessionId, signIn.rawCsrfToken);
      const sessionCookie = serializeSessionCookie(
        deps.cookieConfig,
        signIn.rawSessionToken,
        signIn.maxAgeSeconds,
      );
      if (prefersHtml(req)) {
        sendRedirect(res, consumedTx.returnTarget, {
          setCookies: [clearPreAuthCookie, sessionCookie],
        });
      } else {
        sendJson(
          res,
          200,
          {
            kind: "AUTHENTICATED",
            principalId: signIn.principal.principalId,
            sessionId: signIn.session.sessionId,
            csrfToken: signIn.rawCsrfToken,
            returnTarget: consumedTx.returnTarget,
          },
          { setCookies: [clearPreAuthCookie, sessionCookie] },
        );
      }
    } finally {
      await deps.authStore.deletePreAuthTransaction(transactionId).catch(() => undefined);
    }
  }

  async function handleBootstrapPost(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestId = generateOpaqueId("req_");
    const clearPreAuthCookie = serializeClearPreAuthCookie(deps.cookieConfig);
    // §4.1: Bootstrap confirmation form is strictly loopback-only.
    if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
      await recordAnonymousAuthDeniedAudit({
        errorCode: "AUTH_INVALID",
        routeKey: "POST /auth/bootstrap",
        requestId,
        transactionIdOrNull: null,
      });
      sendJson(
        res,
        403,
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: requestId,
          code: "AUTH_INVALID",
          blockerCodes: [],
        },
        { setCookies: [clearPreAuthCookie] },
      );
      return;
    }

    const rawBodyResult = await readBoundedRawBody(req, M06_LIMITS.maxRawRequestBytes);
    if (!rawBodyResult.ok) {
      sendJson(
        res,
        413,
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "MALFORMED",
          requestIdOrNull: requestId,
          code: "REQUEST_TOO_LARGE",
        },
        { setCookies: [clearPreAuthCookie] },
      );
      return;
    }

    const guardCheck = validateBootstrapPostRequest({
      originHeader: getHeaderSingle(req, "origin"),
      allowedOrigin: deps.allowedOrigin,
      contentTypeHeader: getHeaderSingle(req, "content-type"),
      rawBody: rawBodyResult.buffer,
    });
    if (!guardCheck.ok) {
      const status =
        guardCheck.code === "REQUEST_TOO_LARGE"
          ? 413
          : guardCheck.code === "CSRF_INVALID"
            ? 403
            : 400;
      sendJson(
        res,
        status,
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "MALFORMED",
          requestIdOrNull: requestId,
          code: guardCheck.code,
        },
        { setCookies: [clearPreAuthCookie] },
      );
      return;
    }

    const bootstrapConfig = deps.bootstrapConfigOrNull ?? null;
    if (bootstrapConfig === null) {
      sendJson(
        res,
        409,
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: requestId,
          code: "BOOTSTRAP_ALREADY_COMPLETED",
          blockerCodes: [],
        },
        { setCookies: [clearPreAuthCookie] },
      );
      return;
    }

    const cookieLookup = getSingleCookieValue(
      getHeaderSingle(req, "cookie"),
      deps.cookieConfig.preAuthCookieName,
    );
    if (cookieLookup.kind !== "FOUND") {
      sendJson(
        res,
        401,
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: requestId,
          code: "AUTH_INVALID",
          blockerCodes: [],
        },
        { setCookies: [clearPreAuthCookie] },
      );
      return;
    }

    const transactionId = verifyPreAuthHandle(cookieLookup.value, deps.processSecret);
    if (transactionId === null) {
      sendJson(
        res,
        401,
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: requestId,
          code: "AUTH_INVALID",
          blockerCodes: [],
        },
        { setCookies: [clearPreAuthCookie] },
      );
      return;
    }

    const currentTime = now();
    const formParams = new URLSearchParams(rawBodyResult.buffer.toString("utf8"));
    const parsedForm = parseSingleOptionalQueryParam(
      formParams,
      new Set(["bootstrapNonce", "csrfToken"]),
    );
    const presentedBootstrapNonce = parsedForm.ok
      ? parsedForm.values.get("bootstrapNonce")
      : undefined;
    const presentedBootstrapCsrfToken = parsedForm.ok
      ? parsedForm.values.get("csrfToken")
      : undefined;
    if (
      !parsedForm.ok ||
      presentedBootstrapNonce === undefined ||
      presentedBootstrapCsrfToken === undefined
    ) {
      await deps.authStore.deletePreAuthTransaction(transactionId).catch(() => undefined);
      bootstrapUpstreamExpiryByTx.delete(transactionId);
      sendJson(
        res,
        400,
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "MALFORMED",
          requestIdOrNull: requestId,
          code: "SCHEMA_INVALID",
        },
        { setCookies: [clearPreAuthCookie] },
      );
      return;
    }

    const consumedTx = await deps.authStore.consumePreAuthTransaction(
      transactionId,
      currentTime.toISOString(),
    );
    const upstreamExpiresAt =
      bootstrapUpstreamExpiryByTx.get(transactionId) ??
      new Date(currentTime.getTime() + M06_LIMITS.sessionMaxHours * 60 * 60 * 1000).toISOString();
    bootstrapUpstreamExpiryByTx.delete(transactionId);

    try {
      if (consumedTx?.kind !== "BOOTSTRAP_CONFIRM") {
        sendJson(
          res,
          401,
          {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "REJECTED",
            requestIdOrNull: requestId,
            code: "AUTH_INVALID",
            blockerCodes: [],
          },
          { setCookies: [clearPreAuthCookie] },
        );
        return;
      }

      const bootstrapResult = await executeBootstrap({
        txPort: deps.txPort,
        authStore: deps.authStore,
        auditStore: deps.auditStore,
        bootstrapConfig,
        ...(deps.bootstrapNonceGuardOrNull === undefined || deps.bootstrapNonceGuardOrNull === null
          ? {}
          : { nonceGuard: deps.bootstrapNonceGuardOrNull }),
        preAuthTransaction: consumedTx,
        presentedBootstrapNonce,
        presentedBootstrapCsrfToken,
        requestId,
        upstreamExpiresAt,
      });

      if (bootstrapResult.kind === "REJECTED") {
        const status =
          bootstrapResult.code === "CSRF_INVALID" ||
          bootstrapResult.code === "MFA_ASSURANCE_REQUIRED"
            ? 403
            : bootstrapResult.code === "BOOTSTRAP_ALREADY_COMPLETED"
              ? 409
              : 401;
        sendJson(
          res,
          status,
          bootstrapResult.code === "CSRF_INVALID"
            ? {
                schemaVersion: "M06_COMMAND_RESULT_V1",
                kind: "MALFORMED",
                requestIdOrNull: requestId,
                code: "CSRF_INVALID",
              }
            : {
                schemaVersion: "M06_COMMAND_RESULT_V1",
                kind: "REJECTED",
                requestIdOrNull: requestId,
                code: bootstrapResult.code,
                blockerCodes: [],
              },
          { setCookies: [clearPreAuthCookie] },
        );
        return;
      }

      if (bootstrapResult.kind === "FAILED") {
        sendJson(
          res,
          503,
          {
            schemaVersion: "M06_COMMAND_RESULT_V1",
            kind: "FAILED",
            requestIdOrNull: requestId,
            code: bootstrapResult.code,
          },
          { setCookies: [clearPreAuthCookie] },
        );
        return;
      }

      registerSessionCsrfToken(bootstrapResult.session.sessionId, bootstrapResult.rawCsrfToken);
      const sessionCookie = serializeSessionCookie(
        deps.cookieConfig,
        bootstrapResult.rawSessionToken,
        bootstrapResult.maxAgeSeconds,
      );
      if (prefersHtml(req)) {
        sendRedirect(res, consumedTx.returnTarget, {
          setCookies: [clearPreAuthCookie, sessionCookie],
        });
      } else {
        sendJson(
          res,
          200,
          {
            kind: "BOOTSTRAPPED",
            principalId: bootstrapResult.principal.principalId,
            sessionId: bootstrapResult.session.sessionId,
            csrfToken: bootstrapResult.rawCsrfToken,
            authSetVersion: bootstrapResult.authSetVersion,
          },
          { setCookies: [clearPreAuthCookie, sessionCookie] },
        );
      }
    } finally {
      await deps.authStore.deletePreAuthTransaction(transactionId).catch(() => undefined);
    }
  }

  async function handleLogoutPost(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rawBodyResult = await readBoundedRawBody(req, M06_LIMITS.maxRawRequestBytes);
    if (!rawBodyResult.ok) {
      sendJson(res, 413, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "REQUEST_TOO_LARGE",
      });
      return;
    }

    const auth = await authenticateSessionFromRequest(req, { touch: false });
    if (!auth.ok) {
      await recordAnonymousAuthDeniedAudit({
        errorCode: auth.code,
        routeKey: "POST /auth/logout",
        requestId: generateOpaqueId("req_"),
        transactionIdOrNull: null,
        knownPrincipalIdOrNull: auth.knownPrincipalIdOrNull,
      });
      sendJson(res, 401, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: null,
        code: auth.code,
        blockerCodes: [],
      });
      return;
    }

    const guardCheck = validatePostSessionMutationRequest({
      originHeader: getHeaderSingle(req, "origin"),
      allowedOrigin: deps.allowedOrigin,
      contentTypeHeader: getHeaderSingle(req, "content-type"),
      csrfHeader: getHeaderSingle(req, M06_CSRF_HEADER_NAME),
      session: auth.session,
      rawBody: rawBodyResult.buffer,
      isApprovalCommand: false,
    });
    if (!guardCheck.ok) {
      const status =
        guardCheck.code === "REQUEST_TOO_LARGE"
          ? 413
          : guardCheck.code === "CSRF_INVALID"
            ? 403
            : 400;
      sendJson(res, status, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: guardCheck.code,
      });
      return;
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawBodyResult.buffer.toString("utf8"));
    } catch {
      sendJson(res, 400, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "JSON_INVALID",
      });
      return;
    }
    if (
      parsedBody === null ||
      typeof parsedBody !== "object" ||
      Array.isArray(parsedBody) ||
      Object.keys(parsedBody).some((key) => key !== "requestId")
    ) {
      sendJson(res, 400, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "SCHEMA_INVALID",
      });
      return;
    }

    const rawReqId = (parsedBody as Record<string, unknown>).requestId;
    let requestId: string;
    if (rawReqId === undefined) {
      requestId = generateOpaqueId("req_");
    } else {
      const parsedReqId = M06RequestIdSchema.safeParse(rawReqId);
      if (!parsedReqId.success) {
        sendJson(res, 400, {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "MALFORMED",
          requestIdOrNull: null,
          code: "SCHEMA_INVALID",
        });
        return;
      }
      requestId = parsedReqId.data;
    }

    const logoutOutcome = await logoutSession({
      txPort: deps.txPort,
      authStore: deps.authStore,
      auditStore: deps.auditStore,
      principalId: auth.principal.principalId,
      sessionId: auth.session.sessionId,
      requestId,
    });

    sessionCsrfTokens.delete(auth.session.sessionId);
    const clearSessionCookie = serializeClearSessionCookie(deps.cookieConfig);

    if (logoutOutcome.kind === "REVOKED") {
      sendJson(res, 200, { kind: "LOGGED_OUT" }, { setCookies: [clearSessionCookie] });
      return;
    }
    if (logoutOutcome.kind === "DENIED") {
      sendJson(
        res,
        401,
        {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: requestId,
          code: logoutOutcome.code,
          blockerCodes: [],
        },
        { setCookies: [clearSessionCookie] },
      );
      return;
    }
    sendJson(res, 503, {
      schemaVersion: "M06_COMMAND_RESULT_V1",
      kind: "FAILED",
      requestIdOrNull: requestId,
      code: logoutOutcome.code,
    });
  }

  async function handlePostCommand(
    req: IncomingMessage,
    res: ServerResponse,
    matched: MatchedCommandRouteV1,
  ): Promise<void> {
    const byteLimit = matched.isApproval
      ? M06_LIMITS.maxApprovalRequestBytes
      : M06_LIMITS.maxRawRequestBytes;
    const rawBodyResult = await readBoundedRawBody(req, byteLimit);
    if (!rawBodyResult.ok) {
      sendJson(res, 413, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "REQUEST_TOO_LARGE",
      });
      return;
    }

    const auth = await authenticateSessionFromRequest(req);
    if (!auth.ok) {
      await recordAnonymousAuthDeniedAudit({
        errorCode: auth.code,
        routeKey: `POST /internal/${matched.commandKind}`,
        requestId: generateOpaqueId("req_"),
        transactionIdOrNull: null,
        knownPrincipalIdOrNull: auth.knownPrincipalIdOrNull,
      });
      sendJson(res, 401, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: null,
        code: auth.code,
        blockerCodes: [],
      });
      return;
    }

    const guardCheck = validatePostSessionMutationRequest({
      originHeader: getHeaderSingle(req, "origin"),
      allowedOrigin: deps.allowedOrigin,
      contentTypeHeader: getHeaderSingle(req, "content-type"),
      csrfHeader: getHeaderSingle(req, M06_CSRF_HEADER_NAME),
      session: auth.session,
      rawBody: rawBodyResult.buffer,
      isApprovalCommand: matched.isApproval,
    });
    if (!guardCheck.ok) {
      const status =
        guardCheck.code === "REQUEST_TOO_LARGE"
          ? 413
          : guardCheck.code === "CSRF_INVALID"
            ? 403
            : 400;
      sendJson(res, status, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: guardCheck.code,
      });
      return;
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawBodyResult.buffer.toString("utf8"));
    } catch {
      sendJson(res, 400, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "JSON_INVALID",
      });
      return;
    }

    if (parsedBody === null || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
      sendJson(res, 400, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "SCHEMA_INVALID",
      });
      return;
    }

    const record = parsedBody as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (FORBIDDEN_ACTOR_FORGERY_KEYS.has(key)) {
        sendJson(res, 400, {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "MALFORMED",
          requestIdOrNull: null,
          code: "SCHEMA_INVALID",
        });
        return;
      }
    }

    if (record.commandKind !== matched.commandKind) {
      sendJson(res, 400, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "SCHEMA_INVALID",
      });
      return;
    }

    const commandPayload: Record<string, unknown> = { ...record };
    for (const [key, expectedValue] of Object.entries(matched.pathBindings)) {
      if (commandPayload[key] !== undefined && commandPayload[key] !== expectedValue) {
        sendJson(res, 400, {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "MALFORMED",
          requestIdOrNull: null,
          code: "SCHEMA_INVALID",
        });
        return;
      }
      commandPayload[key] = expectedValue;
    }

    const actorContext = {
      actorPrincipalId: auth.principal.principalId,
      actorSessionId: auth.session.sessionId,
    };

    let result: M06CommandResultV1;
    if (matched.service === "EDITORIAL") {
      result = await deps.editorialService.executeCommand(actorContext, commandPayload);
    } else if (matched.service === "PUBLICATION") {
      result = await deps.publicationService.executeCommand(actorContext, commandPayload);
    } else {
      result = await deps.adminService.executeCommand(actorContext, commandPayload);
    }

    sendJson(res, mapCommandResultToHttpStatus(result), result);
  }

  async function handleGetQuery(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    matched: MatchedGetQueryRouteV1,
  ): Promise<void> {
    const requestId = generateOpaqueId("req_");
    const auth = await authenticateSessionFromRequest(req);
    if (!auth.ok) {
      await recordAnonymousAuthDeniedAudit({
        errorCode: auth.code,
        routeKey: `GET /internal/${matched.kind}`,
        requestId,
        transactionIdOrNull: null,
        knownPrincipalIdOrNull: auth.knownPrincipalIdOrNull,
      });
      sendJson(res, 401, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: requestId,
        code: auth.code,
        blockerCodes: [],
      });
      return;
    }

    const currentTime = now();

    if (matched.kind === "PUBLICATION_SNAPSHOT") {
      if ([...url.searchParams.keys()].length > 0) {
        sendJson(res, 400, {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "MALFORMED",
          requestIdOrNull: requestId,
          code: "SCHEMA_INVALID",
        });
        return;
      }
      const queryResult = await deps.publicationService.queryInternalPublicationSnapshot(
        {
          actorPrincipalId: auth.principal.principalId,
          actorSessionId: auth.session.sessionId,
        },
        matched.snapshotId,
        { approvedOnly: true, now: currentTime },
      );

      if (queryResult.kind === "FOUND") {
        sendJson(res, 200, {
          schemaVersion: "M06_PUBLICATION_SNAPSHOT_QUERY_V1",
          publicationSnapshotId: queryResult.publicationSnapshotId,
          resourceIdentityId: queryResult.resourceIdentityId,
          resourceVersionIdentityId: queryResult.resourceVersionIdentityId,
          sourceSnapshotId: queryResult.sourceSnapshotId,
          sourceRevision: queryResult.sourceRevision,
          replacementKind: queryResult.replacementKind,
          currentStatus: queryResult.currentStatus,
          pointerVersion: queryResult.pointerVersion,
          approvedContent: queryResult.approvedContent,
          contentFingerprint: queryResult.contentFingerprint,
          approvedAt: queryResult.approvedAt,
          recordFingerprint: queryResult.recordFingerprint,
          publicProvenanceSummaryOrNull: queryResult.publicProvenanceSummaryOrNull,
        });
        return;
      }
      if (queryResult.kind === "NOT_FOUND") {
        sendJson(res, 404, { kind: "NOT_FOUND" });
        return;
      }
      if (queryResult.kind === "REJECTED") {
        const status =
          queryResult.code === "AUTH_REQUIRED" ||
          queryResult.code === "AUTH_INVALID" ||
          queryResult.code === "AUTH_EXPIRED" ||
          queryResult.code === "SESSION_REVOKED"
            ? 401
            : 403;
        sendJson(res, status, {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: requestId,
          code: queryResult.code,
          blockerCodes: [],
        });
        return;
      }
      sendJson(res, queryResult.code === "PERSISTENCE_INTEGRITY_FAILED" ? 500 : 503, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: requestId,
        code: queryResult.code,
      });
      return;
    }

    if (matched.kind === "REVIEW") {
      const wantsHtml = prefersHtml(req);
      const allowedQueryKeys = wantsHtml
        ? new Set(["field", "doc", "evidence", "cursor"])
        : new Set<string>();
      const queryCheck = parseSingleOptionalQueryParam(url.searchParams, allowedQueryKeys);
      if (!queryCheck.ok) {
        sendJson(res, 400, {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "MALFORMED",
          requestIdOrNull: requestId,
          code: "SCHEMA_INVALID",
        });
        return;
      }

      const reviewOutcome = await queryAuthorizedEditorialReview({
        deps: {
          txPort: deps.txPort,
          auditStore: deps.auditStore,
          authStore: deps.authStore,
          editorialStore: deps.editorialStore,
          publicationStore: deps.publicationStore,
          publicationService: deps.publicationService,
          sourceEvidenceReadPort: deps.sourceEvidenceReadPort,
        },
        actor: auth.principal,
        reviewId: matched.reviewId,
        requestId,
        now: currentTime,
      });

      if (reviewOutcome.kind === "NOT_FOUND") {
        sendJson(res, 404, { kind: "NOT_FOUND" });
        return;
      }
      if (reviewOutcome.kind === "REJECTED") {
        sendJson(res, 403, {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: requestId,
          code: reviewOutcome.code,
          blockerCodes: [],
        });
        return;
      }
      if (reviewOutcome.kind === "FAILED") {
        sendJson(res, reviewOutcome.code === "PERSISTENCE_INTEGRITY_FAILED" ? 500 : 503, {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "FAILED",
          requestIdOrNull: requestId,
          code: reviewOutcome.code,
        });
        return;
      }

      if (!wantsHtml) {
        sendJson(res, 200, reviewOutcome.jsonPayload);
        return;
      }

      const csrfToken = getSessionCsrfToken(auth.session.sessionId) ?? "";
      const viewModel = await reviewOutcome.buildViewModel({
        csrfToken,
        selectedFieldKeyOrNull: queryCheck.values.get("field") ?? null,
        selectedDocumentIdOrNull: queryCheck.values.get("doc") ?? null,
        selectedEvidenceItemIdOrNull: queryCheck.values.get("evidence") ?? null,
        cursorOrNull: queryCheck.values.get("cursor") ?? null,
      });
      sendHtml(res, 200, renderEditorialWorkspaceHtml(viewModel));
      return;
    }

    // Source entries / source document / evidence locator routes
    const allowedParams =
      matched.kind === "SOURCE_ENTRIES" ? new Set<string>() : new Set(["cursor"]);
    const queryCheck = parseSingleOptionalQueryParam(url.searchParams, allowedParams);
    if (!queryCheck.ok) {
      sendJson(res, 400, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: requestId,
        code: "SCHEMA_INVALID",
      });
      return;
    }

    const ctxResult = await resolveAuthorizedReviewSourceContext({
      deps: {
        txPort: deps.txPort,
        auditStore: deps.auditStore,
        authStore: deps.authStore,
        editorialStore: deps.editorialStore,
        publicationStore: deps.publicationStore,
        publicationService: deps.publicationService,
        sourceEvidenceReadPort: deps.sourceEvidenceReadPort,
      },
      actor: auth.principal,
      reviewId: matched.reviewId,
      requestId,
      queryKind:
        matched.kind === "SOURCE_ENTRIES"
          ? "ListSourceEntries"
          : matched.kind === "SOURCE_DOCUMENT"
            ? "ReadSourceDocument"
            : "ReadEvidenceLocator",
      now: currentTime,
    });
    if (ctxResult.kind === "NOT_FOUND") {
      sendJson(res, 404, { kind: "NOT_FOUND" });
      return;
    }
    if (ctxResult.kind === "REJECTED") {
      sendJson(res, 403, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: requestId,
        code: ctxResult.code,
        blockerCodes: [],
      });
      return;
    }
    if (ctxResult.kind === "FAILED") {
      sendJson(res, 503, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: requestId,
        code: ctxResult.code,
      });
      return;
    }

    if (matched.kind === "SOURCE_ENTRIES") {
      const entriesResult = await deps.sourceEvidenceReadPort.listRetainedEntries(
        ctxResult.sourceCtx,
      );
      if (entriesResult.kind === "OK") {
        sendJson(res, 200, entriesResult);
        return;
      }
      if (entriesResult.kind === "UNAUTHORIZED") {
        await recordAuthorizationDeniedAudit({
          txPort: deps.txPort,
          auditStore: deps.auditStore,
          actorPrincipalId: auth.principal.principalId,
          sessionIdOrNull: auth.principal.sessionId,
          requestId,
          errorCode: "ROLE_NOT_AUTHORIZED",
          commandOrQueryKind: "ListSourceEntries",
          requiredCapabilityOrNull: "EVIDENCE_SUMMARY_READ",
          resourceIdentityIdOrNull: ctxResult.reviewResourceIdentityId,
          reviewIdOrNull: matched.reviewId,
          preferredScopeKind: "RESOURCE",
          subjectType: "SOURCE_EVIDENCE",
          subjectId: matched.reviewId,
        });
        sendJson(res, 403, {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: requestId,
          code: "ROLE_NOT_AUTHORIZED",
          blockerCodes: [],
        });
        return;
      }
      if (entriesResult.kind === "NOT_FOUND") {
        sendJson(res, 404, { kind: "NOT_FOUND" });
        return;
      }
      sendJson(res, 503, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: requestId,
        code: "PERSISTENCE_UNAVAILABLE",
      });
      return;
    }

    const cursorOrNull = queryCheck.values.get("cursor") ?? null;

    if (matched.kind === "SOURCE_DOCUMENT") {
      const docResult = await deps.sourceEvidenceReadPort.readRetainedDocument(
        ctxResult.sourceCtx,
        matched.documentId,
        cursorOrNull,
      );
      if (
        docResult.kind === "OK" ||
        docResult.kind === "WITHHELD" ||
        docResult.kind === "REDACTED_RESTRICTED_TECHNICAL"
      ) {
        sendJson(res, 200, docResult);
        return;
      }
      if (docResult.kind === "SOURCE_BYTES_UNAVAILABLE") {
        sendJson(res, 422, {
          kind: "SOURCE_BYTES_UNAVAILABLE",
          code: "SOURCE_BYTES_UNAVAILABLE",
        });
        return;
      }
      if (docResult.kind === "CURSOR_INVALID") {
        sendJson(res, 400, {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "MALFORMED",
          requestIdOrNull: requestId,
          code: "SCHEMA_INVALID",
        });
        return;
      }
      if (docResult.kind === "NOT_FOUND") {
        sendJson(res, 404, { kind: "NOT_FOUND" });
        return;
      }
      if (docResult.kind === "UNAUTHORIZED") {
        await recordAuthorizationDeniedAudit({
          txPort: deps.txPort,
          auditStore: deps.auditStore,
          actorPrincipalId: auth.principal.principalId,
          sessionIdOrNull: auth.principal.sessionId,
          requestId,
          errorCode: "ROLE_NOT_AUTHORIZED",
          commandOrQueryKind: "ReadSourceDocument",
          requiredCapabilityOrNull: "SOURCE_TEXT_READ",
          resourceIdentityIdOrNull: ctxResult.reviewResourceIdentityId,
          reviewIdOrNull: matched.reviewId,
          preferredScopeKind: "RESOURCE",
          subjectType: "SOURCE_EVIDENCE",
          subjectId: matched.documentId,
        });
        sendJson(res, 403, {
          schemaVersion: "M06_COMMAND_RESULT_V1",
          kind: "REJECTED",
          requestIdOrNull: requestId,
          code: "ROLE_NOT_AUTHORIZED",
          blockerCodes: [],
        });
        return;
      }
      sendJson(res, 503, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "FAILED",
        requestIdOrNull: requestId,
        code:
          docResult.kind === "AUDIT_UNAVAILABLE" ? "AUDIT_UNAVAILABLE" : "PERSISTENCE_UNAVAILABLE",
      });
      return;
    }

    // matched.kind === "EVIDENCE"
    const evResult = await deps.sourceEvidenceReadPort.readEvidenceLocator(
      ctxResult.sourceCtx,
      matched.evidenceItemId,
      cursorOrNull,
    );
    if (
      evResult.kind === "SUMMARY_ONLY" ||
      evResult.kind === "ORDINARY_TEXT" ||
      evResult.kind === "RESTRICTED_TECHNICAL_TEXT" ||
      evResult.kind === "WITHHELD" ||
      evResult.kind === "REDACTED_RESTRICTED_TECHNICAL"
    ) {
      sendJson(res, 200, evResult);
      return;
    }
    if (evResult.kind === "SOURCE_BYTES_UNAVAILABLE") {
      sendJson(res, 422, {
        kind: "SOURCE_BYTES_UNAVAILABLE",
        code: "SOURCE_BYTES_UNAVAILABLE",
      });
      return;
    }
    if (evResult.kind === "CURSOR_INVALID") {
      sendJson(res, 400, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: requestId,
        code: "SCHEMA_INVALID",
      });
      return;
    }
    if (evResult.kind === "NOT_FOUND") {
      sendJson(res, 404, { kind: "NOT_FOUND" });
      return;
    }
    if (evResult.kind === "UNAUTHORIZED") {
      await recordAuthorizationDeniedAudit({
        txPort: deps.txPort,
        auditStore: deps.auditStore,
        actorPrincipalId: auth.principal.principalId,
        sessionIdOrNull: auth.principal.sessionId,
        requestId,
        errorCode: "ROLE_NOT_AUTHORIZED",
        commandOrQueryKind: "ReadEvidenceLocator",
        requiredCapabilityOrNull: "EVIDENCE_SUMMARY_READ",
        resourceIdentityIdOrNull: ctxResult.reviewResourceIdentityId,
        reviewIdOrNull: matched.reviewId,
        preferredScopeKind: "RESOURCE",
        subjectType: "SOURCE_EVIDENCE",
        subjectId: matched.evidenceItemId,
      });
      sendJson(res, 403, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "REJECTED",
        requestIdOrNull: requestId,
        code: "ROLE_NOT_AUTHORIZED",
        blockerCodes: [],
      });
      return;
    }
    sendJson(res, 503, {
      schemaVersion: "M06_COMMAND_RESULT_V1",
      kind: "FAILED",
      requestIdOrNull: requestId,
      code: evResult.kind === "AUDIT_UNAVAILABLE" ? "AUDIT_UNAVAILABLE" : "PERSISTENCE_UNAVAILABLE",
    });
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const rawUrl = req.url ?? "/";

    let url: URL;
    try {
      url = new URL(rawUrl, deps.allowedOrigin);
    } catch {
      sendJson(res, 400, {
        schemaVersion: "M06_COMMAND_RESULT_V1",
        kind: "MALFORMED",
        requestIdOrNull: null,
        code: "SCHEMA_INVALID",
      });
      return;
    }

    const rawPathname = url.pathname;

    // 1. Static assets (zero product/source data)
    if (method === "GET" && rawPathname === EDITORIAL_CSS_ASSET_PATH) {
      sendTextAsset(res, "text/css; charset=utf-8", EDITORIAL_CSS);
      return;
    }
    if (method === "GET" && rawPathname === PROGRESSIVE_CLIENT_ASSET_PATH) {
      sendTextAsset(res, "application/javascript; charset=utf-8", PROGRESSIVE_CLIENT_SCRIPT);
      return;
    }

    // 2. Optional test-only route extension (never wired in production server.ts)
    if (deps.extraRouteHandler !== undefined) {
      const handled = await deps.extraRouteHandler(req, res, url, helpers);
      if (handled) {
        return;
      }
    }

    // 4. Pre-session auth routes (3 exact)
    if (method === "GET" && rawPathname === "/auth/oidc/start") {
      await handleOidcStart(res, url);
      return;
    }
    if (method === "GET" && rawPathname === "/auth/oidc/callback") {
      await handleOidcCallback(req, res, url);
      return;
    }
    if (method === "POST" && rawPathname === "/auth/bootstrap") {
      await handleBootstrapPost(req, res);
      return;
    }

    // 5. Post-session auth route (1 exact)
    if (method === "POST" && rawPathname === "/auth/logout") {
      await handleLogoutPost(req, res);
      return;
    }

    // 6. Authenticated GET query & SSR UI routes (5 exact)
    if (method === "GET") {
      const matchedGet = matchGetQueryRoute(rawPathname);
      if (matchedGet !== null) {
        await handleGetQuery(req, res, url, matchedGet);
        return;
      }
    }

    // 7. Authenticated POST command routes (15 exact)
    if (method === "POST") {
      const matchedPost = matchPostCommandRoute(rawPathname);
      if (matchedPost !== null) {
        await handlePostCommand(req, res, matchedPost);
        return;
      }
    }

    // 8. Closed fail-safe 404 for all unmatched routes (zero M07/public routes)
    sendJson(res, 404, { kind: "NOT_FOUND" });
  }

  return {
    handleRequest,
    registerSessionCsrfToken,
    getSessionCsrfToken,
  };
}
