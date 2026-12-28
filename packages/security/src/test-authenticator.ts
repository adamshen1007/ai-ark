import { createHmac, timingSafeEqual } from "node:crypto";

import {
  boundedSafeScalarString,
  canonicalJsonM03,
  M06AssuranceV1Schema,
  M06IssuerSchema,
  M06SubjectSchema,
  M06TimestampSchema,
  type AuthenticatorV1,
  type M06AssuranceV1,
  type M06AuthVerificationResultV1,
  type M06OidcCallbackVerificationInputV1,
  type M06OidcStartInputV1,
  type M06OidcStartResultV1,
} from "@ai-ark/contracts";

import { createOidcPreAuthTransaction, generate256BitTokenBase64Url } from "./session.js";

const TEST_ASSERTION_VERSION = "v1" as const;
const TEST_ASSERTION_DOMAIN = "m06-test-assertion-v1:" as const;
const testAssertionNonceSchema = boundedSafeScalarString(1, 128);

const allowedTestAssertionKeys = new Set([
  "schemaVersion",
  "issuer",
  "subject",
  "authTime",
  "expiresAt",
  "upstreamExpiresAt",
  "assurance",
  "nonce",
]);

export interface M06TestAssertionPayloadV1 {
  readonly schemaVersion: "M06_TEST_ASSERTION_V1";
  readonly issuer: string;
  readonly subject: string;
  readonly authTime: string;
  readonly expiresAt: string;
  readonly upstreamExpiresAt: string;
  readonly assurance: M06AssuranceV1;
  readonly nonce: string;
}

export function parseTestAssertionPayload(raw: unknown): M06TestAssertionPayloadV1 | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== allowedTestAssertionKeys.size) {
    return null;
  }
  for (const key of keys) {
    if (!allowedTestAssertionKeys.has(key)) {
      return null;
    }
  }
  if (record.schemaVersion !== "M06_TEST_ASSERTION_V1") {
    return null;
  }
  const issuer = M06IssuerSchema.safeParse(record.issuer);
  const subject = M06SubjectSchema.safeParse(record.subject);
  const authTime = M06TimestampSchema.safeParse(record.authTime);
  const expiresAt = M06TimestampSchema.safeParse(record.expiresAt);
  const upstreamExpiresAt = M06TimestampSchema.safeParse(record.upstreamExpiresAt);
  const assurance = M06AssuranceV1Schema.safeParse(record.assurance);
  const nonce = testAssertionNonceSchema.safeParse(record.nonce);

  if (
    !issuer.success ||
    !subject.success ||
    !authTime.success ||
    !expiresAt.success ||
    !upstreamExpiresAt.success ||
    !assurance.success ||
    !nonce.success
  ) {
    return null;
  }

  const authMs = Date.parse(authTime.data);
  if (Date.parse(expiresAt.data) <= authMs || Date.parse(upstreamExpiresAt.data) <= authMs) {
    return null;
  }

  return {
    schemaVersion: "M06_TEST_ASSERTION_V1",
    issuer: issuer.data,
    subject: subject.data,
    authTime: authTime.data,
    expiresAt: expiresAt.data,
    upstreamExpiresAt: upstreamExpiresAt.data,
    assurance: assurance.data,
    nonce: nonce.data,
  };
}

export interface CreateSignedTestAssertionInputV1 {
  readonly issuer: string;
  readonly subject: string;
  readonly authTime: string;
  readonly expiresAt: string;
  readonly upstreamExpiresAt?: string;
  readonly assurance: M06AssuranceV1;
  readonly nonce?: string;
}

export function createSignedTestAssertion(
  input: CreateSignedTestAssertionInputV1,
  signingSecret: string,
): string {
  if (signingSecret.length === 0) {
    throw new Error("createSignedTestAssertion requires a non-empty signingSecret");
  }
  const payload = parseTestAssertionPayload({
    schemaVersion: "M06_TEST_ASSERTION_V1",
    issuer: input.issuer,
    subject: input.subject,
    authTime: input.authTime,
    expiresAt: input.expiresAt,
    upstreamExpiresAt: input.upstreamExpiresAt ?? input.expiresAt,
    assurance: input.assurance,
    nonce: input.nonce ?? generate256BitTokenBase64Url(),
  });
  if (payload === null) {
    throw new Error("Invalid M06 test assertion payload");
  }
  const payloadB64 = Buffer.from(canonicalJsonM03(payload), "utf8").toString("base64url");
  const signatureB64 = createHmac("sha256", signingSecret)
    .update(`${TEST_ASSERTION_DOMAIN}${payloadB64}`, "utf8")
    .digest("base64url");
  return `${TEST_ASSERTION_VERSION}.${payloadB64}.${signatureB64}`;
}

export interface TestAuthenticatorOptionsV1 {
  readonly allowTestAuthenticator: boolean;
  readonly signingSecret: string;
  readonly defaultIssuer?: string;
  readonly allowedIssuers?: readonly string[];
  readonly maxClockSkewSeconds?: number;
  readonly maxAssertionAgeSeconds?: number;
}

export class TestAuthenticatorV1 implements AuthenticatorV1 {
  public readonly adapterKind = "TEST" as const;

  readonly #signingSecret: string;
  readonly #defaultIssuer: string;
  readonly #allowedIssuers: ReadonlySet<string> | null;
  readonly #maxClockSkewMs: number;
  readonly #maxAssertionAgeMs: number;

  public constructor(options: TestAuthenticatorOptionsV1) {
    if (process.env.NODE_ENV !== "test" || !options.allowTestAuthenticator) {
      throw new Error(
        "TestAuthenticatorV1 cannot be constructed outside NODE_ENV=test with allowTestAuthenticator=true",
      );
    }
    if (options.signingSecret.length === 0) {
      throw new Error("TestAuthenticatorV1 requires a non-empty signingSecret");
    }
    this.#signingSecret = options.signingSecret;
    this.#defaultIssuer = options.defaultIssuer ?? "http://127.0.0.1:0/test-issuer";
    this.#allowedIssuers =
      options.allowedIssuers !== undefined ? new Set(options.allowedIssuers) : null;
    this.#maxClockSkewMs = (options.maxClockSkewSeconds ?? 30) * 1000;
    this.#maxAssertionAgeMs = (options.maxAssertionAgeSeconds ?? 300) * 1000;
  }

  public get isConfigured(): boolean {
    return this.#signingSecret.length > 0;
  }

  public startAuth(input: M06OidcStartInputV1): Promise<M06OidcStartResultV1> {
    const issuer = input.issuer ?? this.#defaultIssuer;
    const preAuth = createOidcPreAuthTransaction({
      issuer,
      returnTarget: input.returnTarget,
      processSecret: this.#signingSecret,
      now: new Date(),
    });
    const url = new URL("/auth/test-authorize", "http://127.0.0.1");
    url.searchParams.set("state", preAuth.state);
    url.searchParams.set("nonce", preAuth.nonce);
    url.searchParams.set("code_challenge", preAuth.pkceChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    return Promise.resolve({
      authorizationUrl: url.toString(),
      transaction: preAuth.transaction,
      signedPreAuthCookieValue: preAuth.signedCookieValue,
    });
  }

  public exchangeAndVerifyCallback(
    input: M06OidcCallbackVerificationInputV1,
  ): Promise<M06AuthVerificationResultV1> {
    return this.verifyTestAssertion(input.code, input.now);
  }

  public verifyTestAssertion(assertion: string, now: Date): Promise<M06AuthVerificationResultV1> {
    const parts = assertion.split(".");
    if (parts.length !== 3 || parts[0] !== TEST_ASSERTION_VERSION) {
      return Promise.resolve({ kind: "DENIED", code: "AUTH_INVALID" });
    }
    const payloadB64 = parts[1];
    const sigB64 = parts[2];
    if (
      payloadB64 === undefined ||
      sigB64 === undefined ||
      payloadB64.length === 0 ||
      sigB64.length === 0
    ) {
      return Promise.resolve({ kind: "DENIED", code: "AUTH_INVALID" });
    }

    const expectedSig = createHmac("sha256", this.#signingSecret)
      .update(`${TEST_ASSERTION_DOMAIN}${payloadB64}`, "utf8")
      .digest();
    let presentedSig: Buffer;
    try {
      presentedSig = Buffer.from(sigB64, "base64url");
    } catch {
      return Promise.resolve({ kind: "DENIED", code: "AUTH_INVALID" });
    }
    if (
      presentedSig.byteLength !== expectedSig.byteLength ||
      !timingSafeEqual(presentedSig, expectedSig)
    ) {
      return Promise.resolve({ kind: "DENIED", code: "AUTH_INVALID" });
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    } catch {
      return Promise.resolve({ kind: "DENIED", code: "AUTH_INVALID" });
    }

    const payload = parseTestAssertionPayload(rawJson);
    if (payload === null) {
      return Promise.resolve({ kind: "DENIED", code: "AUTH_INVALID" });
    }

    if (this.#allowedIssuers !== null && !this.#allowedIssuers.has(payload.issuer)) {
      return Promise.resolve({ kind: "DENIED", code: "AUTH_INVALID" });
    }

    const nowMs = now.getTime();
    const authMs = Date.parse(payload.authTime);
    const expiresMs = Date.parse(payload.expiresAt);
    const upstreamExpiresMs = Date.parse(payload.upstreamExpiresAt);

    if (authMs > nowMs + this.#maxClockSkewMs) {
      return Promise.resolve({ kind: "DENIED", code: "AUTH_INVALID" });
    }
    if (expiresMs - authMs > this.#maxAssertionAgeMs) {
      return Promise.resolve({ kind: "DENIED", code: "AUTH_INVALID" });
    }
    if (expiresMs <= nowMs || upstreamExpiresMs <= nowMs) {
      return Promise.resolve({ kind: "DENIED", code: "AUTH_EXPIRED" });
    }

    return Promise.resolve({
      kind: "VERIFIED",
      identity: {
        issuer: payload.issuer,
        subject: payload.subject,
        authTime: payload.authTime,
        upstreamExpiresAt: payload.upstreamExpiresAt,
        assurance: payload.assurance,
      },
    });
  }
}
