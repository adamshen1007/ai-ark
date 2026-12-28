import { createCipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import {
  M06_LIMITS,
  M06AssuranceV1Schema,
  M06IssuerSchema,
  M06ReturnTargetSchema,
  M06SubjectSchema,
  PreAuthTransactionV1Schema,
  sha256HexM06,
  type AuthenticatorV1,
  type M06AssuranceV1,
  type M06AuthVerificationResultV1,
  type M06OidcCallbackVerificationInputV1,
  type M06OidcStartInputV1,
  type M06OidcStartResultV1,
} from "@ai-ark/contracts";
import { decodeProtectedHeader, importJWK, jwtVerify, type JWK, type JWTPayload } from "jose";

export const M06_OIDC_ASYMMETRIC_ALGORITHMS = [
  "RS256",
  "RS384",
  "RS512",
  "ES256",
  "ES384",
  "ES512",
  "PS256",
  "PS384",
  "PS512",
  "EdDSA",
] as const;

export type M06OidcAsymmetricAlgorithm = (typeof M06_OIDC_ASYMMETRIC_ALGORITHMS)[number];

const ASYMMETRIC_ALGORITHM_SET: ReadonlySet<string> = new Set(M06_OIDC_ASYMMETRIC_ALGORITHMS);

const DEFAULT_MFA_AMR_VALUES = new Set(["mfa", "hwk", "fido", "webauthn", "pop", "otp"]);

export interface M06OidcIssuerConfigV1 {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly redirectUri: string;
  readonly allowedAlgorithms?: readonly M06OidcAsymmetricAlgorithm[];
  readonly requiredMfaAcrValues?: readonly string[];
  readonly requiredMfaAmrValues?: readonly string[];
  readonly scopes?: readonly string[];
}

export interface M06OidcAuthenticatorConfigV1 {
  readonly issuers: readonly M06OidcIssuerConfigV1[];
  readonly defaultIssuer?: string;
  readonly processSecret: Uint8Array | string;
  readonly clockSkewSeconds?: number;
  readonly maxTokenAgeSeconds?: number;
  readonly jwksCacheTtlMs?: number;
  readonly discoveryCacheTtlMs?: number;
  readonly httpTimeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
}

interface OidcDiscoveryDocument {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly jwks_uri: string;
}

interface CachedDiscovery {
  readonly document: OidcDiscoveryDocument;
  readonly fetchedAtMs: number;
}

interface CachedJwks {
  readonly keys: readonly JWK[];
  readonly fetchedAtMs: number;
}

function deriveSecretKey(processSecret: Uint8Array | string, domain: string): Buffer {
  return createHash("sha256").update(domain, "utf8").update(processSecret).digest();
}

function sealPkceVerifierLocal(
  verifier: string,
  processSecret: Uint8Array | string,
  associatedData: string,
): string {
  const key = deriveSecretKey(processSecret, "m06-pkce-seal-v1:");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(associatedData, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(verifier, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1.${iv.toString("base64url")}.${authTag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

function signPreAuthHandleLocal(transactionId: string, processSecret: Uint8Array | string): string {
  const mac = createHmac("sha256", deriveSecretKey(processSecret, "m06-preauth-cookie-v1:"))
    .update(transactionId, "utf8")
    .digest("base64url");
  return `${transactionId}.${mac}`;
}

const sha256Pattern = /^[a-f0-9]{64}$/u;

function constantTimeEqualSha256Hex(leftHex: string, rightHex: string): boolean {
  if (!sha256Pattern.test(leftHex) || !sha256Pattern.test(rightHex)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(leftHex, "hex"), Buffer.from(rightHex, "hex"));
}

function isAllowedEndpointUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const isHttps = parsed.protocol === "https:";
    const isLoopbackHttp =
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "[::1]");
    return (isHttps || isLoopbackHttp) && parsed.username === "" && parsed.password === "";
  } catch {
    return false;
  }
}

function parseSafeStringClaim(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLen) {
    return null;
  }
  return value;
}

function parseAssuranceFromClaims(
  payload: JWTPayload,
  issuerConfig: M06OidcIssuerConfigV1,
  authTimeIso: string,
): M06AssuranceV1 | null {
  let acrOrNull: string | null = null;
  if (payload.acr !== undefined && payload.acr !== null) {
    const parsedAcr = parseSafeStringClaim(payload.acr, 200);
    if (parsedAcr === null) return null;
    acrOrNull = parsedAcr;
  }

  const amrValues: string[] = [];
  if (payload.amr !== undefined && payload.amr !== null) {
    if (!Array.isArray(payload.amr) || payload.amr.length > 16) {
      return null;
    }
    const seen = new Set<string>();
    for (const entry of payload.amr) {
      const parsedEntry = parseSafeStringClaim(entry, 64);
      if (parsedEntry === null) return null;
      if (!seen.has(parsedEntry)) {
        seen.add(parsedEntry);
        amrValues.push(parsedEntry);
      }
    }
  }

  const hasRequiredAcrList =
    issuerConfig.requiredMfaAcrValues !== undefined && issuerConfig.requiredMfaAcrValues.length > 0;
  const hasRequiredAmrList =
    issuerConfig.requiredMfaAmrValues !== undefined && issuerConfig.requiredMfaAmrValues.length > 0;

  const isMfa =
    hasRequiredAcrList || hasRequiredAmrList
      ? (hasRequiredAcrList &&
          acrOrNull !== null &&
          issuerConfig.requiredMfaAcrValues.includes(acrOrNull)) ||
        (hasRequiredAmrList &&
          amrValues.some((entry) => issuerConfig.requiredMfaAmrValues?.includes(entry) === true))
      : amrValues.some((entry) => DEFAULT_MFA_AMR_VALUES.has(entry.toLowerCase()));

  const candidate = {
    level: isMfa ? ("MFA" as const) : ("STANDARD" as const),
    acrOrNull,
    amr: amrValues,
    mfaVerifiedAtOrNull: isMfa ? authTimeIso : null,
  };
  const parsed = M06AssuranceV1Schema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

function isJwtExpiredError(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const code = (error as { readonly code?: unknown }).code;
  return code === "ERR_JWT_EXPIRED";
}

export class OidcAuthenticatorV1 implements AuthenticatorV1 {
  public readonly adapterKind = "OIDC" as const;

  private readonly issuerConfigs = new Map<string, M06OidcIssuerConfigV1>();
  private readonly defaultIssuer: string;
  private readonly processSecret: Uint8Array | string;
  private readonly clockSkewSeconds: number;
  private readonly maxTokenAgeSeconds: number;
  private readonly jwksCacheTtlMs: number;
  private readonly discoveryCacheTtlMs: number;
  private readonly httpTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly nowFn: () => Date;

  private readonly discoveryCache = new Map<string, CachedDiscovery>();
  private readonly jwksCache = new Map<string, CachedJwks>();

  public constructor(config: M06OidcAuthenticatorConfigV1) {
    if (config.issuers.length === 0) {
      throw new Error("AUTH_PROVIDER_UNCONFIGURED");
    }
    if (
      (typeof config.processSecret === "string" && config.processSecret.length === 0) ||
      (typeof config.processSecret !== "string" && config.processSecret.byteLength === 0)
    ) {
      throw new Error("OIDC processSecret must be non-empty");
    }

    for (const issuerConfig of config.issuers) {
      M06IssuerSchema.parse(issuerConfig.issuer);
      if (issuerConfig.clientId.length === 0) {
        throw new Error("OIDC clientId must be non-empty");
      }
      if (!isAllowedEndpointUrl(issuerConfig.redirectUri)) {
        throw new Error("OIDC redirectUri must be a valid https or loopback http URL");
      }
      const algorithms = issuerConfig.allowedAlgorithms ?? ["RS256", "ES256"];
      if (algorithms.length === 0) {
        throw new Error("OIDC allowedAlgorithms must be non-empty");
      }
      for (const alg of algorithms) {
        if (!ASYMMETRIC_ALGORITHM_SET.has(alg)) {
          throw new Error(`OIDC disallowed signing algorithm: ${alg}`);
        }
      }
      if (this.issuerConfigs.has(issuerConfig.issuer)) {
        throw new Error(`Duplicate OIDC issuer configured: ${issuerConfig.issuer}`);
      }
      this.issuerConfigs.set(issuerConfig.issuer, {
        ...issuerConfig,
        allowedAlgorithms: [...algorithms],
      });
    }

    const firstIssuer = config.issuers[0]?.issuer;
    const resolvedDefault = config.defaultIssuer ?? firstIssuer;
    if (resolvedDefault === undefined || !this.issuerConfigs.has(resolvedDefault)) {
      throw new Error("OIDC defaultIssuer must be present in issuers allowlist");
    }
    this.defaultIssuer = resolvedDefault;
    this.processSecret = config.processSecret;
    this.clockSkewSeconds = Math.min(Math.max(0, config.clockSkewSeconds ?? 60), 300);
    this.maxTokenAgeSeconds = Math.max(60, config.maxTokenAgeSeconds ?? 3600);
    this.jwksCacheTtlMs = Math.max(1000, config.jwksCacheTtlMs ?? 5 * 60 * 1000);
    this.discoveryCacheTtlMs = Math.max(1000, config.discoveryCacheTtlMs ?? 5 * 60 * 1000);
    this.httpTimeoutMs = Math.max(250, config.httpTimeoutMs ?? 5000);
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;
    this.nowFn = config.now ?? (() => new Date());
  }

  private async fetchJson(url: string, init?: RequestInit): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.httpTimeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        ...init,
        signal: controller.signal,
      });
      if (!response.ok) {
        return null;
      }
      return (await response.json()) as unknown;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async getDiscovery(
    issuerConfig: M06OidcIssuerConfigV1,
    nowMs: number,
  ): Promise<OidcDiscoveryDocument | null> {
    const cached = this.discoveryCache.get(issuerConfig.issuer);
    if (cached !== undefined && nowMs - cached.fetchedAtMs < this.discoveryCacheTtlMs) {
      return cached.document;
    }
    const base = issuerConfig.issuer.endsWith("/")
      ? issuerConfig.issuer.slice(0, -1)
      : issuerConfig.issuer;
    const raw = await this.fetchJson(`${base}/.well-known/openid-configuration`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return null;
    }
    const record = raw as Record<string, unknown>;
    if (
      record.issuer !== issuerConfig.issuer ||
      typeof record.authorization_endpoint !== "string" ||
      typeof record.token_endpoint !== "string" ||
      typeof record.jwks_uri !== "string" ||
      !isAllowedEndpointUrl(record.authorization_endpoint) ||
      !isAllowedEndpointUrl(record.token_endpoint) ||
      !isAllowedEndpointUrl(record.jwks_uri)
    ) {
      return null;
    }
    const document: OidcDiscoveryDocument = {
      issuer: record.issuer,
      authorization_endpoint: record.authorization_endpoint,
      token_endpoint: record.token_endpoint,
      jwks_uri: record.jwks_uri,
    };
    this.discoveryCache.set(issuerConfig.issuer, { document, fetchedAtMs: nowMs });
    return document;
  }

  private async getJwks(
    jwksUri: string,
    nowMs: number,
    forceRefresh: boolean,
  ): Promise<readonly JWK[] | null> {
    if (!forceRefresh) {
      const cached = this.jwksCache.get(jwksUri);
      if (cached !== undefined && nowMs - cached.fetchedAtMs < this.jwksCacheTtlMs) {
        return cached.keys;
      }
    }
    const raw = await this.fetchJson(jwksUri, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return null;
    }
    const keysRaw = (raw as { readonly keys?: unknown }).keys;
    if (!Array.isArray(keysRaw)) {
      return null;
    }
    const keys: JWK[] = [];
    for (const item of keysRaw) {
      if (item !== null && typeof item === "object" && !Array.isArray(item)) {
        const jwk = item as JWK;
        // Reject symmetric oct keys from JWKS (prevents symmetric confusion).
        if (jwk.kty === "oct") {
          continue;
        }
        keys.push(jwk);
      }
    }
    this.jwksCache.set(jwksUri, { keys, fetchedAtMs: nowMs });
    return keys;
  }

  public async startAuth(input: M06OidcStartInputV1): Promise<M06OidcStartResultV1> {
    const returnTarget = M06ReturnTargetSchema.parse(input.returnTarget);
    const targetIssuer = input.issuer ?? this.defaultIssuer;
    const issuerConfig = this.issuerConfigs.get(targetIssuer);
    if (issuerConfig === undefined) {
      throw new Error("AUTH_INVALID");
    }

    const now = this.nowFn();
    const discovery = await this.getDiscovery(issuerConfig, now.getTime());
    if (discovery === null) {
      throw new Error("AUTH_INVALID");
    }

    const transactionId = `otx_${randomBytes(16).toString("hex")}`;
    const state = randomBytes(32).toString("base64url");
    const nonce = randomBytes(32).toString("base64url");
    const pkceVerifier = randomBytes(32).toString("base64url");
    const pkceChallenge = createHash("sha256").update(pkceVerifier, "ascii").digest("base64url");
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + M06_LIMITS.preAuthTtlSeconds * 1000).toISOString();

    const transaction = PreAuthTransactionV1Schema.parse({
      schemaVersion: "M06_PREAUTH_TRANSACTION_V1",
      transactionId,
      kind: "OIDC_LOGIN",
      stateHash: sha256HexM06(state),
      nonceHash: sha256HexM06(nonce),
      pkceVerifierHashOrNull: sha256HexM06(pkceVerifier),
      sealedPkceVerifierOrNull: sealPkceVerifierLocal(
        pkceVerifier,
        this.processSecret,
        transactionId,
      ),
      bootstrapCsrfHashOrNull: null,
      verifiedSubjectOrNull: null,
      verifiedAssuranceOrNull: null,
      issuer: issuerConfig.issuer,
      returnTarget,
      createdAt,
      expiresAt,
      consumedAtOrNull: null,
    });

    const authUrl = new URL(discovery.authorization_endpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", issuerConfig.clientId);
    authUrl.searchParams.set("redirect_uri", issuerConfig.redirectUri);
    authUrl.searchParams.set("scope", (issuerConfig.scopes ?? ["openid"]).join(" "));
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("nonce", nonce);
    authUrl.searchParams.set("code_challenge", pkceChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");

    return {
      authorizationUrl: authUrl.toString(),
      transaction,
      signedPreAuthCookieValue: signPreAuthHandleLocal(transactionId, this.processSecret),
    };
  }

  public async exchangeAndVerifyCallback(
    input: M06OidcCallbackVerificationInputV1,
  ): Promise<M06AuthVerificationResultV1> {
    const nowMs = input.now.getTime();
    if (!Number.isFinite(nowMs)) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    if (input.transaction.kind !== "OIDC_LOGIN") {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    if (nowMs >= Date.parse(input.transaction.expiresAt)) {
      return { kind: "DENIED", code: "AUTH_EXPIRED" };
    }

    const issuerConfig = this.issuerConfigs.get(input.transaction.issuer);
    if (issuerConfig === undefined) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    // RFC 9207 issuer identification check prevents multi-issuer mix-up substitution.
    if (input.issOrNull !== null && input.issOrNull !== issuerConfig.issuer) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    if (input.expectedRedirectUri !== issuerConfig.redirectUri) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    if (
      input.code.length === 0 ||
      input.state.length === 0 ||
      input.unsealedPkceVerifier.length === 0 ||
      input.transaction.pkceVerifierHashOrNull === null
    ) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    if (!constantTimeEqualSha256Hex(sha256HexM06(input.state), input.transaction.stateHash)) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    if (
      !constantTimeEqualSha256Hex(
        sha256HexM06(input.unsealedPkceVerifier),
        input.transaction.pkceVerifierHashOrNull,
      )
    ) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    const discovery = await this.getDiscovery(issuerConfig, nowMs);
    if (discovery === null) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    // Exchange authorization code with PKCE code_verifier at discovered token_endpoint.
    const form = new URLSearchParams();
    form.set("grant_type", "authorization_code");
    form.set("code", input.code);
    form.set("redirect_uri", issuerConfig.redirectUri);
    form.set("client_id", issuerConfig.clientId);
    form.set("code_verifier", input.unsealedPkceVerifier);
    if (issuerConfig.clientSecret !== undefined && issuerConfig.clientSecret.length > 0) {
      form.set("client_secret", issuerConfig.clientSecret);
    }

    const tokenBody = await this.fetchJson(discovery.token_endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
    });
    if (tokenBody === null || typeof tokenBody !== "object" || Array.isArray(tokenBody)) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }
    const idToken = (tokenBody as { readonly id_token?: unknown }).id_token;
    if (typeof idToken !== "string" || idToken.length === 0) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    // Inspect protected header strictly before key resolution.
    let header;
    try {
      header = decodeProtectedHeader(idToken);
    } catch {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    const allowedAlgs = issuerConfig.allowedAlgorithms ?? ["RS256", "ES256"];
    if (
      typeof header.alg !== "string" ||
      header.alg.toLowerCase() === "none" ||
      header.alg.startsWith("HS") ||
      !ASYMMETRIC_ALGORITHM_SET.has(header.alg) ||
      !(allowedAlgs as readonly string[]).includes(header.alg)
    ) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    // Reject embedded key headers (jwk, jku, x5u) to prevent self-signed key injection.
    const rawHeader = header as Record<string, unknown>;
    if (rawHeader.jwk !== undefined || rawHeader.jku !== undefined || rawHeader.x5u !== undefined) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    const kid = typeof header.kid === "string" && header.kid.length > 0 ? header.kid : undefined;

    const selectCandidates = (keys: readonly JWK[]): readonly JWK[] =>
      keys.filter((jwk) => {
        if (jwk.use !== undefined && jwk.use !== "sig") return false;
        if (jwk.alg !== undefined && jwk.alg !== header.alg) return false;
        if (kid !== undefined && jwk.kid !== kid) return false;
        return true;
      });

    const verifyWithKeys = async (
      keys: readonly JWK[],
    ): Promise<
      | { readonly ok: true; readonly payload: JWTPayload }
      | { readonly ok: false; readonly expired: boolean; readonly noMatchingKey: boolean }
    > => {
      const candidates = selectCandidates(keys);
      if (candidates.length === 0) {
        return { ok: false, expired: false, noMatchingKey: true };
      }
      let sawExpired = false;
      for (const jwk of candidates) {
        try {
          const cryptoKey = await importJWK(jwk, header.alg);
          const verified = await jwtVerify(idToken, cryptoKey, {
            algorithms: [...allowedAlgs],
            issuer: issuerConfig.issuer,
            audience: issuerConfig.clientId,
            currentDate: input.now,
            clockTolerance: this.clockSkewSeconds,
          });
          return { ok: true, payload: verified.payload };
        } catch (error) {
          if (isJwtExpiredError(error)) {
            sawExpired = true;
          }
        }
      }
      return { ok: false, expired: sawExpired, noMatchingKey: false };
    };

    const cachedKeys = await this.getJwks(discovery.jwks_uri, nowMs, false);
    if (cachedKeys === null) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }
    let verification = await verifyWithKeys(cachedKeys);
    if (!verification.ok && !verification.expired) {
      // Support JWKS key rotation: force one fresh JWKS fetch and retry verification.
      const refreshedKeys = await this.getJwks(discovery.jwks_uri, nowMs, true);
      if (refreshedKeys === null) {
        return { kind: "DENIED", code: "AUTH_INVALID" };
      }
      verification = await verifyWithKeys(refreshedKeys);
    }

    if (!verification.ok) {
      return {
        kind: "DENIED",
        code: verification.expired ? "AUTH_EXPIRED" : "AUTH_INVALID",
      };
    }

    const payload = verification.payload;
    const nowSec = Math.floor(nowMs / 1000);

    // Exact issuer, subject, audience, and azp validation (OIDC Core §3.1.3.7).
    if (payload.iss !== issuerConfig.issuer) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }
    const parsedSubject = M06SubjectSchema.safeParse(payload.sub);
    if (!parsedSubject.success) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    const aud = payload.aud;
    const audList = typeof aud === "string" ? [aud] : Array.isArray(aud) ? aud : [];
    if (!audList.includes(issuerConfig.clientId)) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }
    if (audList.length > 1) {
      if (typeof payload.azp !== "string" || payload.azp !== issuerConfig.clientId) {
        return { kind: "DENIED", code: "AUTH_INVALID" };
      }
    } else if (payload.azp !== undefined && payload.azp !== issuerConfig.clientId) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    // Required nonce match against pre-auth transaction nonceHash.
    const nonceClaim = payload.nonce;
    if (
      typeof nonceClaim !== "string" ||
      nonceClaim.length === 0 ||
      !constantTimeEqualSha256Hex(sha256HexM06(nonceClaim), input.transaction.nonceHash)
    ) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    // Strict exp, iat, optional nbf, and maximum token age enforcement.
    if (
      typeof payload.exp !== "number" ||
      !Number.isFinite(payload.exp) ||
      typeof payload.iat !== "number" ||
      !Number.isFinite(payload.iat)
    ) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }
    if (payload.iat > nowSec + this.clockSkewSeconds) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }
    if (nowSec - payload.iat > this.maxTokenAgeSeconds + this.clockSkewSeconds) {
      return { kind: "DENIED", code: "AUTH_EXPIRED" };
    }
    if (payload.nbf !== undefined) {
      if (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf)) {
        return { kind: "DENIED", code: "AUTH_INVALID" };
      }
      if (payload.nbf > nowSec + this.clockSkewSeconds) {
        return { kind: "DENIED", code: "AUTH_INVALID" };
      }
    }

    let authTimeSec = payload.iat;
    if (payload.auth_time !== undefined) {
      if (typeof payload.auth_time !== "number" || !Number.isFinite(payload.auth_time)) {
        return { kind: "DENIED", code: "AUTH_INVALID" };
      }
      if (payload.auth_time > nowSec + this.clockSkewSeconds) {
        return { kind: "DENIED", code: "AUTH_INVALID" };
      }
      authTimeSec = payload.auth_time;
    }

    if (payload.exp <= authTimeSec) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    const authTimeIso = new Date(authTimeSec * 1000).toISOString();
    const upstreamExpiresAtIso = new Date(payload.exp * 1000).toISOString();
    const assurance = parseAssuranceFromClaims(payload, issuerConfig, authTimeIso);
    if (assurance === null) {
      return { kind: "DENIED", code: "AUTH_INVALID" };
    }

    return {
      kind: "VERIFIED",
      identity: {
        issuer: issuerConfig.issuer,
        subject: parsedSubject.data,
        authTime: authTimeIso,
        upstreamExpiresAt: upstreamExpiresAtIso,
        assurance,
      },
    };
  }
}
