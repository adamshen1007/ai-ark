import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import {
  M06_LIMITS,
  M06ReturnTargetSchema,
  PreAuthTransactionV1Schema,
  SessionRecordV1Schema,
  sha256HexM06,
  type AuthenticatedPrincipalV1,
  type M06AssuranceV1,
  type M06AuthenticationErrorCode,
  type M06ReturnTarget,
  type M06SessionRevokeReason,
  type PreAuthTransactionV1,
  type PrincipalRecordV1,
  type SessionRecordV1,
} from "@ai-ark/contracts";

export function generateOpaqueId(prefix: string): string {
  return `${prefix}${randomBytes(16).toString("hex")}`;
}

export function generate256BitTokenHex(): string {
  return randomBytes(32).toString("hex");
}

export function generate256BitTokenBase64Url(): string {
  return randomBytes(32).toString("base64url");
}

export interface M06PkcePairV1 {
  readonly verifier: string;
  readonly challenge: string;
  readonly verifierSha256: string;
}

export function generatePkcePair(): M06PkcePairV1 {
  const verifier = generate256BitTokenBase64Url();
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  const verifierSha256 = sha256HexM06(verifier);
  return { verifier, challenge, verifierSha256 };
}

export function hashTokenSha256(token: string): string {
  return sha256HexM06(token);
}

export function constantTimeEqualUtf8(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  if (leftBytes.length !== rightBytes.length) {
    timingSafeEqual(
      createHash("sha256").update(leftBytes).digest(),
      createHash("sha256").update(rightBytes).digest(),
    );
    return false;
  }
  return timingSafeEqual(leftBytes, rightBytes);
}

const sha256HexPattern = /^[a-f0-9]{64}$/u;

export function constantTimeEqualSha256Hex(leftHex: string, rightHex: string): boolean {
  if (!sha256HexPattern.test(leftHex) || !sha256HexPattern.test(rightHex)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(leftHex, "hex"), Buffer.from(rightHex, "hex"));
}

function deriveAes256Key(processSecret: Uint8Array | string, domain: string): Buffer {
  return createHash("sha256").update(domain, "utf8").update(processSecret).digest();
}

export function sealPkceVerifier(
  verifier: string,
  processSecret: Uint8Array | string,
  associatedData: string,
): string {
  if (verifier.length === 0) {
    throw new Error("PKCE verifier must be non-empty");
  }
  if (
    (typeof processSecret === "string" && processSecret.length === 0) ||
    (typeof processSecret !== "string" && processSecret.byteLength === 0)
  ) {
    throw new Error("processSecret must be non-empty");
  }
  const key = deriveAes256Key(processSecret, "m06-pkce-seal-v1:");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(associatedData, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(verifier, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1.${iv.toString("base64url")}.${authTag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

export function unsealPkceVerifier(
  sealed: string,
  processSecret: Uint8Array | string,
  associatedData: string,
): string | null {
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") {
    return null;
  }
  const ivPart = parts[1];
  const tagPart = parts[2];
  const cipherPart = parts[3];
  if (
    ivPart === undefined ||
    tagPart === undefined ||
    cipherPart === undefined ||
    ivPart.length === 0 ||
    tagPart.length === 0 ||
    cipherPart.length === 0
  ) {
    return null;
  }
  try {
    const iv = Buffer.from(ivPart, "base64url");
    const authTag = Buffer.from(tagPart, "base64url");
    const ciphertext = Buffer.from(cipherPart, "base64url");
    if (iv.length !== 12 || authTag.length !== 16) {
      return null;
    }
    const key = deriveAes256Key(processSecret, "m06-pkce-seal-v1:");
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(associatedData, "utf8"));
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString("utf8");
  } catch {
    return null;
  }
}

export function signPreAuthHandle(
  transactionId: string,
  processSecret: Uint8Array | string,
): string {
  const mac = createHmac("sha256", deriveAes256Key(processSecret, "m06-preauth-cookie-v1:"))
    .update(transactionId, "utf8")
    .digest("base64url");
  return `${transactionId}.${mac}`;
}

const preAuthIdPattern = /^otx_[a-f0-9]{32}$/u;

export function verifyPreAuthHandle(
  cookieValue: string,
  processSecret: Uint8Array | string,
): string | null {
  const parts = cookieValue.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const transactionId = parts[0];
  const presentedMac = parts[1];
  if (
    transactionId === undefined ||
    presentedMac === undefined ||
    !preAuthIdPattern.test(transactionId) ||
    presentedMac.length === 0
  ) {
    return null;
  }
  const expectedMac = createHmac("sha256", deriveAes256Key(processSecret, "m06-preauth-cookie-v1:"))
    .update(transactionId, "utf8")
    .digest("base64url");
  if (!constantTimeEqualUtf8(presentedMac, expectedMac)) {
    return null;
  }
  return transactionId;
}

export function parseReturnTarget(raw: string | null | undefined): M06ReturnTarget | null {
  if (raw === null || raw === undefined || raw === "") {
    return "/";
  }
  const parsed = M06ReturnTargetSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export interface CreateOidcPreAuthResultV1 {
  readonly transaction: PreAuthTransactionV1;
  readonly state: string;
  readonly nonce: string;
  readonly pkceChallenge: string;
  readonly signedCookieValue: string;
}

export function createOidcPreAuthTransaction(input: {
  readonly issuer: string;
  readonly returnTarget: M06ReturnTarget;
  readonly processSecret: Uint8Array | string;
  readonly now: Date;
}): CreateOidcPreAuthResultV1 {
  const transactionId = generateOpaqueId("otx_");
  const state = generate256BitTokenBase64Url();
  const nonce = generate256BitTokenBase64Url();
  const pkce = generatePkcePair();
  const createdAt = input.now.toISOString();
  const expiresAt = new Date(
    input.now.getTime() + M06_LIMITS.preAuthTtlSeconds * 1000,
  ).toISOString();
  const sealedPkceVerifier = sealPkceVerifier(pkce.verifier, input.processSecret, transactionId);

  const transaction = PreAuthTransactionV1Schema.parse({
    schemaVersion: "M06_PREAUTH_TRANSACTION_V1",
    transactionId,
    kind: "OIDC_LOGIN",
    stateHash: sha256HexM06(state),
    nonceHash: sha256HexM06(nonce),
    pkceVerifierHashOrNull: pkce.verifierSha256,
    sealedPkceVerifierOrNull: sealedPkceVerifier,
    bootstrapCsrfHashOrNull: null,
    verifiedSubjectOrNull: null,
    verifiedAssuranceOrNull: null,
    issuer: input.issuer,
    returnTarget: input.returnTarget,
    createdAt,
    expiresAt,
    consumedAtOrNull: null,
  });

  return {
    transaction,
    state,
    nonce,
    pkceChallenge: pkce.challenge,
    signedCookieValue: signPreAuthHandle(transactionId, input.processSecret),
  };
}

export interface CreateBootstrapConfirmPreAuthResultV1 {
  readonly transaction: PreAuthTransactionV1;
  readonly bootstrapCsrfToken: string;
  readonly signedCookieValue: string;
}

export function createBootstrapConfirmPreAuthTransaction(input: {
  readonly issuer: string;
  readonly verifiedSubject: string;
  readonly verifiedAssurance: M06AssuranceV1;
  readonly returnTarget: M06ReturnTarget;
  readonly processSecret: Uint8Array | string;
  readonly now: Date;
}): CreateBootstrapConfirmPreAuthResultV1 {
  const transactionId = generateOpaqueId("otx_");
  const bootstrapCsrfToken = generate256BitTokenBase64Url();
  const stateSentinel = generate256BitTokenBase64Url();
  const nonceSentinel = generate256BitTokenBase64Url();
  const createdAt = input.now.toISOString();
  const expiresAt = new Date(
    input.now.getTime() + M06_LIMITS.preAuthTtlSeconds * 1000,
  ).toISOString();

  const transaction = PreAuthTransactionV1Schema.parse({
    schemaVersion: "M06_PREAUTH_TRANSACTION_V1",
    transactionId,
    kind: "BOOTSTRAP_CONFIRM",
    stateHash: sha256HexM06(stateSentinel),
    nonceHash: sha256HexM06(nonceSentinel),
    pkceVerifierHashOrNull: null,
    sealedPkceVerifierOrNull: null,
    bootstrapCsrfHashOrNull: sha256HexM06(bootstrapCsrfToken),
    verifiedSubjectOrNull: input.verifiedSubject,
    verifiedAssuranceOrNull: input.verifiedAssurance,
    issuer: input.issuer,
    returnTarget: input.returnTarget,
    createdAt,
    expiresAt,
    consumedAtOrNull: null,
  });

  return {
    transaction,
    bootstrapCsrfToken,
    signedCookieValue: signPreAuthHandle(transactionId, input.processSecret),
  };
}

export function computeSessionExpiry(authTime: Date, upstreamExpiresAt: Date): Date {
  const authMs = authTime.getTime();
  const upstreamMs = upstreamExpiresAt.getTime();
  if (!Number.isFinite(authMs) || !Number.isFinite(upstreamMs) || upstreamMs <= authMs) {
    throw new Error("upstreamExpiresAt must be strictly after authTime");
  }
  const maxExpiryMs = authMs + M06_LIMITS.sessionMaxHours * 60 * 60 * 1000;
  return new Date(Math.min(maxExpiryMs, upstreamMs));
}

export interface CreatedSessionResultV1 {
  readonly session: SessionRecordV1;
  readonly rawSessionToken: string;
  readonly rawCsrfToken: string;
  readonly maxAgeSeconds: number;
}

export function createSessionRecord(input: {
  readonly principal: PrincipalRecordV1;
  readonly authTime: Date;
  readonly upstreamExpiresAt: Date;
  readonly assurance: M06AssuranceV1;
  readonly now?: Date;
}): CreatedSessionResultV1 {
  const rawSessionToken = generate256BitTokenBase64Url();
  const rawCsrfToken = generate256BitTokenBase64Url();
  const expiresAtDate = computeSessionExpiry(input.authTime, input.upstreamExpiresAt);
  const nowDate = input.now ?? input.authTime;
  const maxAgeSeconds = Math.max(
    1,
    Math.floor((expiresAtDate.getTime() - nowDate.getTime()) / 1000),
  );

  const session = SessionRecordV1Schema.parse({
    schemaVersion: "M06_SESSION_V1",
    sessionId: generateOpaqueId("ses_"),
    principalId: input.principal.principalId,
    sessionTokenSha256: sha256HexM06(rawSessionToken),
    csrfTokenSha256: sha256HexM06(rawCsrfToken),
    roleAssignmentsVersion: input.principal.roleAssignmentsVersion,
    authTime: input.authTime.toISOString(),
    expiresAt: expiresAtDate.toISOString(),
    lastSeenAt: nowDate.toISOString(),
    assurance: input.assurance,
    sessionVersion: 1,
    revokedAtOrNull: null,
    revokedReasonOrNull: null,
  });

  return { session, rawSessionToken, rawCsrfToken, maxAgeSeconds };
}

export type M06SessionVerificationResultV1 =
  | { readonly ok: true; readonly principal: AuthenticatedPrincipalV1 }
  | { readonly ok: false; readonly code: M06AuthenticationErrorCode };

export function verifySession(input: {
  readonly session: SessionRecordV1 | undefined;
  readonly principal: PrincipalRecordV1 | undefined;
  readonly now: Date;
}): M06SessionVerificationResultV1 {
  const { session, principal, now } = input;
  if (session === undefined) {
    return { ok: false, code: "AUTH_REQUIRED" };
  }
  if (session.revokedAtOrNull !== null) {
    return { ok: false, code: "SESSION_REVOKED" };
  }
  if (principal === undefined) {
    return { ok: false, code: "SESSION_REVOKED" };
  }
  if (principal.principalId !== session.principalId || principal.status !== "ACTIVE") {
    return { ok: false, code: "SESSION_REVOKED" };
  }
  if (session.roleAssignmentsVersion !== principal.roleAssignmentsVersion) {
    return { ok: false, code: "SESSION_REVOKED" };
  }

  const nowMs = now.getTime();
  const authMs = Date.parse(session.authTime);
  const expiresMs = Date.parse(session.expiresAt);
  const lastSeenMs = Date.parse(session.lastSeenAt);
  const maxAbsoluteMs = M06_LIMITS.sessionMaxHours * 60 * 60 * 1000;
  const maxIdleMs = M06_LIMITS.sessionIdleMinutes * 60 * 1000;

  if (
    !Number.isFinite(nowMs) ||
    !Number.isFinite(authMs) ||
    !Number.isFinite(expiresMs) ||
    !Number.isFinite(lastSeenMs)
  ) {
    return { ok: false, code: "AUTH_INVALID" };
  }

  if (nowMs < authMs || nowMs >= expiresMs || expiresMs - authMs > maxAbsoluteMs) {
    return { ok: false, code: "AUTH_EXPIRED" };
  }

  if (nowMs - lastSeenMs > maxIdleMs) {
    return { ok: false, code: "AUTH_EXPIRED" };
  }

  return {
    ok: true,
    principal: {
      principalId: principal.principalId,
      issuer: principal.issuer,
      subject: principal.subject,
      sessionId: session.sessionId,
      authTime: session.authTime,
      expiresAt: session.expiresAt,
      assurance: session.assurance,
      firstInvitationId: principal.firstInvitationId,
      roleAssignmentsVersion: principal.roleAssignmentsVersion,
    },
  };
}

export function touchSession(session: SessionRecordV1, nowIso: string): SessionRecordV1 {
  return SessionRecordV1Schema.parse({
    ...session,
    lastSeenAt: nowIso,
    sessionVersion: session.sessionVersion + 1,
  });
}

export function revokeSessionRecord(
  session: SessionRecordV1,
  revokedAtIso: string,
  reason: M06SessionRevokeReason,
): SessionRecordV1 {
  return SessionRecordV1Schema.parse({
    ...session,
    revokedAtOrNull: revokedAtIso,
    revokedReasonOrNull: reason,
    sessionVersion: session.sessionVersion + 1,
  });
}

export function verifySessionCsrfToken(
  session: SessionRecordV1,
  presentedToken: string | null | undefined,
): boolean {
  if (presentedToken === null || presentedToken === undefined || presentedToken.length === 0) {
    return false;
  }
  return constantTimeEqualSha256Hex(sha256HexM06(presentedToken), session.csrfTokenSha256);
}
