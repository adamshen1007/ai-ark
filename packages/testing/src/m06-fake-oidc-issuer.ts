import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { M06OidcAuthenticatorConfigV1, M06OidcIssuerConfigV1 } from "@ai-ark/job-queue";

export type FakeOidcSigningAlgorithm = "RS256" | "ES256";

export type FakeOidcFaultKind =
  | "NONE"
  | "DISCOVERY_OUTAGE"
  | "JWKS_OUTAGE"
  | "TOKEN_OUTAGE"
  | "WRONG_DISCOVERY_ISSUER"
  | "SYMMETRIC_OCT_KEY_IN_JWKS"
  | "ALG_NONE"
  | "HS256_CONFUSION"
  | "UNKNOWN_KID"
  | "EMBEDDED_JWK_HEADER"
  | "EXPIRED"
  | "FUTURE_IAT"
  | "FUTURE_NBF"
  | "STALE_TOKEN_AGE"
  | "WRONG_ISS"
  | "WRONG_AUD"
  | "WRONG_AZP"
  | "WRONG_NONCE"
  | "MISSING_MFA_AMR"
  | "STALE_MFA_AUTH_TIME"
  | "WRONG_CALLBACK_ISS"
  | "CUSTOM_TOKEN";

export interface FakeOidcIdentityConfigV1 {
  readonly subject: string;
  readonly acrOrNull?: string | null;
  readonly amr?: readonly string[];
  readonly authTimeOffsetSeconds?: number;
  readonly lifetimeSeconds?: number;
  readonly extraClaims?: Readonly<Record<string, unknown>>;
}

export interface FakeOidcCustomTokenContextV1 {
  readonly issuer: string;
  readonly clientId: string;
  readonly subject: string;
  readonly nonce: string;
  readonly nowSec: number;
  readonly signToken: (
    claims: Readonly<Record<string, unknown>>,
    options?: SignFakeIdTokenOptionsV1,
  ) => string;
}

export interface FakeOidcFaultConfigV1 {
  readonly kind: FakeOidcFaultKind;
  readonly httpStatus?: number;
  readonly wrongValue?: string;
  readonly buildCustomToken?: (context: FakeOidcCustomTokenContextV1) => string | Promise<string>;
}

export type FakeOidcPublicJwkV1 = Readonly<Record<string, unknown>> & {
  readonly kid: string;
  readonly use: "sig";
  readonly alg: FakeOidcSigningAlgorithm;
};

export interface FakeOidcKeyEntryV1 {
  readonly kid: string;
  readonly alg: FakeOidcSigningAlgorithm;
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
  readonly publicJwk: FakeOidcPublicJwkV1;
}

export interface SignFakeIdTokenOptionsV1 {
  readonly alg?: FakeOidcSigningAlgorithm | "none" | "HS256";
  readonly kid?: string;
  readonly extraHeader?: Readonly<Record<string, unknown>>;
  readonly hmacSecret?: Buffer | string;
}

export interface MintFakeOidcCodeInputV1 {
  readonly subject?: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly nonce: string;
  readonly codeChallenge?: string;
  readonly codeChallengeMethod?: "S256";
  readonly acrOrNull?: string | null;
  readonly amr?: readonly string[];
  readonly authTimeOffsetSeconds?: number;
  readonly lifetimeSeconds?: number;
  readonly extraClaims?: Readonly<Record<string, unknown>>;
}

interface StoredAuthCode {
  readonly code: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly nonce: string;
  readonly codeChallengeOrNull: string | null;
  readonly identity: FakeOidcIdentityConfigV1;
  consumed: boolean;
}

export interface FakeOidcIssuerServerOptionsV1 {
  readonly port?: number;
  readonly initialAlgorithm?: FakeOidcSigningAlgorithm;
  readonly defaultIdentity?: FakeOidcIdentityConfigV1;
  readonly now?: () => Date;
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function generateFakeKeyEntry(kid: string, alg: FakeOidcSigningAlgorithm): FakeOidcKeyEntryV1 {
  const { privateKey, publicKey } =
    alg === "RS256"
      ? generateKeyPairSync("rsa", { modulusLength: 2048 })
      : generateKeyPairSync("ec", { namedCurve: "P-256" });
  const exported = publicKey.export({ format: "jwk" }) as Readonly<Record<string, unknown>>;
  const publicJwk: FakeOidcPublicJwkV1 = Object.freeze({
    ...exported,
    kid,
    use: "sig" as const,
    alg,
  });
  return { kid, alg, privateKey, publicKey, publicJwk };
}

function signCompactJwt(
  header: Readonly<Record<string, unknown>>,
  payload: Readonly<Record<string, unknown>>,
  keyEntry: FakeOidcKeyEntryV1 | null,
  options: SignFakeIdTokenOptionsV1 = {},
): string {
  const alg = options.alg ?? keyEntry?.alg ?? "RS256";
  const encodedHeader = base64UrlJson({
    typ: "JWT",
    ...header,
    alg,
    ...(options.extraHeader ?? {}),
  });
  const encodedPayload = base64UrlJson(payload);
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  if (alg === "none") {
    return `${signingInput}.`;
  }
  if (alg === "HS256") {
    const secret =
      options.hmacSecret ??
      (keyEntry !== null ? JSON.stringify(keyEntry.publicJwk) : "m06-hs256-confusion-secret");
    const sig = createHmac("sha256", secret).update(signingInput, "ascii").digest("base64url");
    return `${signingInput}.${sig}`;
  }
  if (keyEntry === null) {
    throw new Error("FAKE_OIDC_SIGNING_KEY_REQUIRED");
  }
  const signatureBytes =
    alg === "ES256"
      ? sign("sha256", Buffer.from(signingInput, "ascii"), {
          key: keyEntry.privateKey,
          dsaEncoding: "ieee-p1363",
        })
      : sign("sha256", Buffer.from(signingInput, "ascii"), keyEntry.privateKey);
  return `${signingInput}.${signatureBytes.toString("base64url")}`;
}

function readBodyUtf8(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}

export class FakeOidcIssuerServerV1 {
  private readonly requestedPort: number;
  private readonly nowFn: () => Date;
  private server: Server | undefined;
  private issuerUrl: string | undefined;
  private keySequence = 0;
  private keys: FakeOidcKeyEntryV1[] = [];
  private activeKey: FakeOidcKeyEntryV1;
  private readonly unpublishedKey: FakeOidcKeyEntryV1;
  private fault: FakeOidcFaultConfigV1 = { kind: "NONE" };
  private defaultIdentity: FakeOidcIdentityConfigV1;
  private readonly identityQueue: FakeOidcIdentityConfigV1[] = [];
  private readonly identityByLoginHint = new Map<string, FakeOidcIdentityConfigV1>();
  private readonly codes = new Map<string, StoredAuthCode>();
  private lastTokenRequestParams: Readonly<Record<string, string>> | null = null;
  private jwksRequestCount = 0;
  private discoveryRequestCount = 0;
  private tokenRequestCount = 0;

  public constructor(options: FakeOidcIssuerServerOptionsV1 = {}) {
    this.requestedPort = options.port ?? 0;
    this.nowFn = options.now ?? (() => new Date());
    this.defaultIdentity = options.defaultIdentity ?? {
      subject: "sub-m06-admin-1",
      acrOrNull: "urn:m06:mfa",
      amr: ["pwd", "mfa", "hwk"],
      lifetimeSeconds: 3600,
    };

    const rsKey = this.createKey("RS256");
    const esKey = this.createKey("ES256");
    this.keys = [rsKey, esKey];
    this.activeKey = options.initialAlgorithm === "ES256" ? esKey : rsKey;
    this.unpublishedKey = generateFakeKeyEntry("unpublished-key-0", "RS256");
  }

  private createKey(alg: FakeOidcSigningAlgorithm): FakeOidcKeyEntryV1 {
    this.keySequence += 1;
    return generateFakeKeyEntry(`${alg.toLowerCase()}-k${String(this.keySequence)}`, alg);
  }

  public get issuer(): string {
    if (this.issuerUrl === undefined) {
      throw new Error("FAKE_OIDC_SERVER_NOT_STARTED");
    }
    return this.issuerUrl;
  }

  public get discoveryUrl(): string {
    return `${this.issuer}/.well-known/openid-configuration`;
  }

  public get jwksUri(): string {
    return `${this.issuer}/jwks`;
  }

  public get authorizationEndpoint(): string {
    return `${this.issuer}/authorize`;
  }

  public get tokenEndpoint(): string {
    return `${this.issuer}/token`;
  }

  public get activeKeyId(): string {
    return this.activeKey.kid;
  }

  public get activeAlgorithm(): FakeOidcSigningAlgorithm {
    return this.activeKey.alg;
  }

  public get stats(): {
    readonly discoveryRequests: number;
    readonly jwksRequests: number;
    readonly tokenRequests: number;
    readonly lastTokenRequestParams: Readonly<Record<string, string>> | null;
  } {
    return {
      discoveryRequests: this.discoveryRequestCount,
      jwksRequests: this.jwksRequestCount,
      tokenRequests: this.tokenRequestCount,
      lastTokenRequestParams: this.lastTokenRequestParams,
    };
  }

  public async start(): Promise<string> {
    if (this.server !== undefined) {
      throw new Error("FAKE_OIDC_SERVER_ALREADY_STARTED");
    }
    const server = createServer((req, res) => {
      void this.handleRequest(req, res).catch(() => {
        if (!res.headersSent) {
          writeJson(res, 500, { error: "server_error" });
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.requestedPort, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    const address = server.address() as AddressInfo | null;
    if (address === null) {
      server.close();
      throw new Error("FAKE_OIDC_SERVER_ADDRESS_UNAVAILABLE");
    }
    this.server = server;
    this.issuerUrl = `http://127.0.0.1:${String(address.port)}`;
    return this.issuerUrl;
  }

  public async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.issuerUrl = undefined;
    this.codes.clear();
    if (server === undefined) return;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error !== undefined) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }

  public setSigningAlgorithm(alg: FakeOidcSigningAlgorithm): string {
    const existing = this.keys.find((entry) => entry.alg === alg);
    if (existing !== undefined) {
      this.activeKey = existing;
      return existing.kid;
    }
    const created = this.createKey(alg);
    this.keys.push(created);
    this.activeKey = created;
    return created.kid;
  }

  public rotateKey(
    alg: FakeOidcSigningAlgorithm = this.activeKey.alg,
    options: { readonly retainPrevious?: boolean } = {},
  ): string {
    const nextKey = this.createKey(alg);
    if (options.retainPrevious === false) {
      this.keys = [nextKey];
    } else {
      this.keys = [...this.keys, nextKey];
    }
    this.activeKey = nextKey;
    return nextKey.kid;
  }

  public setFault(fault: FakeOidcFaultConfigV1 | FakeOidcFaultKind | null): void {
    if (fault === null) {
      this.fault = { kind: "NONE" };
      return;
    }
    this.fault = typeof fault === "string" ? { kind: fault } : fault;
  }

  public clearFault(): void {
    this.fault = { kind: "NONE" };
  }

  public setDefaultIdentity(identity: FakeOidcIdentityConfigV1): void {
    this.defaultIdentity = { ...identity };
  }

  public queueNextAuthorizeIdentity(identity: FakeOidcIdentityConfigV1): void {
    this.identityQueue.push({ ...identity });
  }

  public registerIdentityForLoginHint(loginHint: string, identity: FakeOidcIdentityConfigV1): void {
    this.identityByLoginHint.set(loginHint, { ...identity });
  }

  public mintAuthorizationCode(input: MintFakeOidcCodeInputV1): string {
    const code = `code_${randomBytes(16).toString("hex")}`;
    this.codes.set(code, {
      code,
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      nonce: input.nonce,
      codeChallengeOrNull: input.codeChallenge ?? null,
      identity: {
        subject: input.subject ?? this.defaultIdentity.subject,
        acrOrNull:
          input.acrOrNull !== undefined
            ? input.acrOrNull
            : (this.defaultIdentity.acrOrNull ?? "urn:m06:mfa"),
        amr: input.amr ?? this.defaultIdentity.amr ?? ["pwd", "mfa", "hwk"],
        ...(input.authTimeOffsetSeconds !== undefined
          ? { authTimeOffsetSeconds: input.authTimeOffsetSeconds }
          : this.defaultIdentity.authTimeOffsetSeconds !== undefined
            ? { authTimeOffsetSeconds: this.defaultIdentity.authTimeOffsetSeconds }
            : {}),
        ...(input.lifetimeSeconds !== undefined
          ? { lifetimeSeconds: input.lifetimeSeconds }
          : this.defaultIdentity.lifetimeSeconds !== undefined
            ? { lifetimeSeconds: this.defaultIdentity.lifetimeSeconds }
            : {}),
        ...(input.extraClaims !== undefined ? { extraClaims: input.extraClaims } : {}),
      },
      consumed: false,
    });
    return code;
  }

  public signIdToken(
    claims: Readonly<Record<string, unknown>>,
    options: SignFakeIdTokenOptionsV1 = {},
  ): string {
    const requestedAlg = options.alg ?? this.activeKey.alg;
    const keyEntry =
      requestedAlg === "none" || requestedAlg === "HS256"
        ? this.activeKey
        : options.kid !== undefined
          ? (this.keys.find((entry) => entry.kid === options.kid) ??
            (options.kid === this.unpublishedKey.kid ? this.unpublishedKey : this.activeKey))
          : (this.keys.find((entry) => entry.alg === requestedAlg) ?? this.activeKey);
    const header: Record<string, unknown> = {};
    if (requestedAlg !== "none") {
      header.kid = options.kid ?? keyEntry.kid;
    }
    return signCompactJwt(header, claims, keyEntry, options);
  }

  public createOidcIssuerConfig(options: {
    readonly clientId: string;
    readonly redirectUri: string;
    readonly clientSecret?: string;
    readonly allowedAlgorithms?: readonly FakeOidcSigningAlgorithm[];
    readonly requiredMfaAcrValues?: readonly string[];
    readonly requiredMfaAmrValues?: readonly string[];
    readonly scopes?: readonly string[];
  }): M06OidcIssuerConfigV1 {
    return {
      issuer: this.issuer,
      clientId: options.clientId,
      redirectUri: options.redirectUri,
      ...(options.clientSecret !== undefined ? { clientSecret: options.clientSecret } : {}),
      allowedAlgorithms: options.allowedAlgorithms ?? ["RS256", "ES256"],
      ...(options.requiredMfaAcrValues !== undefined
        ? { requiredMfaAcrValues: options.requiredMfaAcrValues }
        : {}),
      ...(options.requiredMfaAmrValues !== undefined
        ? { requiredMfaAmrValues: options.requiredMfaAmrValues }
        : {}),
      ...(options.scopes !== undefined ? { scopes: options.scopes } : {}),
    };
  }

  public createOidcAuthenticatorConfig(options: {
    readonly clientId: string;
    readonly redirectUri: string;
    readonly processSecret: Uint8Array | string;
    readonly clientSecret?: string;
    readonly allowedAlgorithms?: readonly FakeOidcSigningAlgorithm[];
    readonly requiredMfaAcrValues?: readonly string[];
    readonly requiredMfaAmrValues?: readonly string[];
    readonly clockSkewSeconds?: number;
    readonly maxTokenAgeSeconds?: number;
    readonly jwksCacheTtlMs?: number;
    readonly discoveryCacheTtlMs?: number;
    readonly now?: () => Date;
  }): M06OidcAuthenticatorConfigV1 {
    return {
      issuers: [
        this.createOidcIssuerConfig({
          clientId: options.clientId,
          redirectUri: options.redirectUri,
          ...(options.clientSecret !== undefined ? { clientSecret: options.clientSecret } : {}),
          ...(options.allowedAlgorithms !== undefined
            ? { allowedAlgorithms: options.allowedAlgorithms }
            : {}),
          ...(options.requiredMfaAcrValues !== undefined
            ? { requiredMfaAcrValues: options.requiredMfaAcrValues }
            : {}),
          ...(options.requiredMfaAmrValues !== undefined
            ? { requiredMfaAmrValues: options.requiredMfaAmrValues }
            : {}),
        }),
      ],
      defaultIssuer: this.issuer,
      processSecret: options.processSecret,
      ...(options.clockSkewSeconds !== undefined
        ? { clockSkewSeconds: options.clockSkewSeconds }
        : {}),
      ...(options.maxTokenAgeSeconds !== undefined
        ? { maxTokenAgeSeconds: options.maxTokenAgeSeconds }
        : {}),
      ...(options.jwksCacheTtlMs !== undefined ? { jwksCacheTtlMs: options.jwksCacheTtlMs } : {}),
      ...(options.discoveryCacheTtlMs !== undefined
        ? { discoveryCacheTtlMs: options.discoveryCacheTtlMs }
        : {}),
      ...(options.now !== undefined ? { now: options.now } : {}),
    };
  }

  private async buildIdTokenForCode(record: StoredAuthCode): Promise<string> {
    const nowSec = Math.floor(this.nowFn().getTime() / 1000);
    const identity = record.identity;
    const lifetime = identity.lifetimeSeconds ?? 3600;
    const authTimeSec = nowSec + (identity.authTimeOffsetSeconds ?? 0);

    const baseClaims: Record<string, unknown> = {
      iss: this.issuer,
      sub: identity.subject,
      aud: record.clientId,
      azp: record.clientId,
      nonce: record.nonce,
      iat: nowSec,
      auth_time: authTimeSec,
      exp: nowSec + lifetime,
      ...(identity.acrOrNull !== undefined && identity.acrOrNull !== null
        ? { acr: identity.acrOrNull }
        : {}),
      ...(identity.amr !== undefined ? { amr: [...identity.amr] } : {}),
      ...(identity.extraClaims ?? {}),
    };

    switch (this.fault.kind) {
      case "NONE":
      case "DISCOVERY_OUTAGE":
      case "JWKS_OUTAGE":
      case "TOKEN_OUTAGE":
      case "WRONG_DISCOVERY_ISSUER":
      case "SYMMETRIC_OCT_KEY_IN_JWKS":
      case "WRONG_CALLBACK_ISS":
        return this.signIdToken(baseClaims);
      case "ALG_NONE":
        return this.signIdToken(baseClaims, { alg: "none" });
      case "HS256_CONFUSION":
        return this.signIdToken(baseClaims, { alg: "HS256", kid: this.activeKey.kid });
      case "UNKNOWN_KID":
        return signCompactJwt(
          { kid: this.fault.wrongValue ?? "unknown-kid-999" },
          baseClaims,
          this.unpublishedKey,
          { alg: "RS256" },
        );
      case "EMBEDDED_JWK_HEADER":
        return this.signIdToken(baseClaims, {
          extraHeader: { jwk: this.activeKey.publicJwk },
        });
      case "EXPIRED":
        return this.signIdToken({
          ...baseClaims,
          iat: nowSec - 1200,
          auth_time: nowSec - 1200,
          exp: nowSec - 600,
        });
      case "FUTURE_IAT":
        return this.signIdToken({
          ...baseClaims,
          iat: nowSec + 3600,
          auth_time: nowSec,
          exp: nowSec + 7200,
        });
      case "FUTURE_NBF":
        return this.signIdToken({
          ...baseClaims,
          nbf: nowSec + 3600,
        });
      case "STALE_TOKEN_AGE":
        return this.signIdToken({
          ...baseClaims,
          iat: nowSec - 7200,
          auth_time: nowSec - 7200,
          exp: nowSec + 3600,
        });
      case "WRONG_ISS":
        return this.signIdToken({
          ...baseClaims,
          iss: this.fault.wrongValue ?? "https://wrong-issuer.example.invalid",
        });
      case "WRONG_AUD":
        return this.signIdToken({
          ...baseClaims,
          aud: this.fault.wrongValue ?? "wrong-client-id",
          azp: this.fault.wrongValue ?? "wrong-client-id",
        });
      case "WRONG_AZP":
        return this.signIdToken({
          ...baseClaims,
          aud: [record.clientId, this.fault.wrongValue ?? "other-audience"],
          azp: this.fault.wrongValue ?? "other-audience",
        });
      case "WRONG_NONCE":
        return this.signIdToken({
          ...baseClaims,
          nonce: this.fault.wrongValue ?? "wrong-nonce-value",
        });
      case "MISSING_MFA_AMR": {
        const claimsWithoutMfa = { ...baseClaims };
        delete claimsWithoutMfa.acr;
        claimsWithoutMfa.amr = ["pwd"];
        return this.signIdToken(claimsWithoutMfa);
      }
      case "STALE_MFA_AUTH_TIME":
        return this.signIdToken({
          ...baseClaims,
          auth_time: nowSec - 20 * 60,
        });
      case "CUSTOM_TOKEN":
        if (this.fault.buildCustomToken === undefined) {
          throw new Error("FAKE_OIDC_CUSTOM_TOKEN_BUILDER_MISSING");
        }
        return this.fault.buildCustomToken({
          issuer: this.issuer,
          clientId: record.clientId,
          subject: identity.subject,
          nonce: record.nonce,
          nowSec,
          signToken: (claims, signOptions) => this.signIdToken(claims, signOptions),
        });
    }
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const base = this.issuerUrl ?? "http://127.0.0.1";
    const url = new URL(req.url ?? "/", base);

    if (req.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
      this.discoveryRequestCount += 1;
      if (this.fault.kind === "DISCOVERY_OUTAGE") {
        writeJson(res, this.fault.httpStatus ?? 503, { error: "discovery_unavailable" });
        return;
      }
      const advertisedIssuer =
        this.fault.kind === "WRONG_DISCOVERY_ISSUER"
          ? (this.fault.wrongValue ?? "https://wrong-discovery.example.invalid")
          : this.issuer;
      writeJson(res, 200, {
        issuer: advertisedIssuer,
        authorization_endpoint: this.authorizationEndpoint,
        token_endpoint: this.tokenEndpoint,
        jwks_uri: this.jwksUri,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256", "ES256"],
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/jwks") {
      this.jwksRequestCount += 1;
      if (this.fault.kind === "JWKS_OUTAGE") {
        writeJson(res, this.fault.httpStatus ?? 503, { error: "jwks_unavailable" });
        return;
      }
      const jwks: Readonly<Record<string, unknown>>[] = this.keys.map((entry) => entry.publicJwk);
      if (this.fault.kind === "SYMMETRIC_OCT_KEY_IN_JWKS") {
        jwks.push({
          kty: "oct",
          kid: "oct-symmetric-key",
          use: "sig",
          alg: "HS256",
          k: Buffer.from("synthetic-symmetric-key-bytes", "utf8").toString("base64url"),
        });
      }
      writeJson(res, 200, { keys: jwks });
      return;
    }

    if (req.method === "GET" && url.pathname === "/authorize") {
      const clientId = url.searchParams.get("client_id") ?? "";
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      const state = url.searchParams.get("state") ?? "";
      const nonce = url.searchParams.get("nonce") ?? "";
      const codeChallenge = url.searchParams.get("code_challenge");
      const loginHint = url.searchParams.get("login_hint");

      if (
        clientId.length === 0 ||
        redirectUri.length === 0 ||
        state.length === 0 ||
        nonce.length === 0
      ) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }

      const hintedIdentity =
        loginHint !== null ? this.identityByLoginHint.get(loginHint) : undefined;
      const queuedIdentity = this.identityQueue.shift();
      const chosenIdentity = hintedIdentity ?? queuedIdentity ?? this.defaultIdentity;

      const code = this.mintAuthorizationCode({
        clientId,
        redirectUri,
        nonce,
        ...(codeChallenge !== null && codeChallenge.length > 0 ? { codeChallenge } : {}),
        subject: chosenIdentity.subject,
        ...(chosenIdentity.acrOrNull !== undefined ? { acrOrNull: chosenIdentity.acrOrNull } : {}),
        ...(chosenIdentity.amr !== undefined ? { amr: chosenIdentity.amr } : {}),
        ...(chosenIdentity.authTimeOffsetSeconds !== undefined
          ? { authTimeOffsetSeconds: chosenIdentity.authTimeOffsetSeconds }
          : {}),
        ...(chosenIdentity.lifetimeSeconds !== undefined
          ? { lifetimeSeconds: chosenIdentity.lifetimeSeconds }
          : {}),
        ...(chosenIdentity.extraClaims !== undefined
          ? { extraClaims: chosenIdentity.extraClaims }
          : {}),
      });

      const callbackUrl = new URL(redirectUri);
      callbackUrl.searchParams.set("code", code);
      callbackUrl.searchParams.set("state", state);
      callbackUrl.searchParams.set(
        "iss",
        this.fault.kind === "WRONG_CALLBACK_ISS"
          ? (this.fault.wrongValue ?? "https://wrong-callback-issuer.example.invalid")
          : this.issuer,
      );
      res.writeHead(302, {
        Location: callbackUrl.toString(),
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }

    if (req.method === "POST" && url.pathname === "/token") {
      this.tokenRequestCount += 1;
      const rawBody = await readBodyUtf8(req);
      const params = new URLSearchParams(rawBody);
      this.lastTokenRequestParams = Object.fromEntries(params.entries());

      if (this.fault.kind === "TOKEN_OUTAGE") {
        writeJson(res, this.fault.httpStatus ?? 503, { error: "token_unavailable" });
        return;
      }

      const grantType = params.get("grant_type");
      const code = params.get("code") ?? "";
      const redirectUri = params.get("redirect_uri") ?? "";
      const clientId = params.get("client_id") ?? "";
      const codeVerifier = params.get("code_verifier") ?? "";

      if (grantType !== "authorization_code") {
        writeJson(res, 400, { error: "unsupported_grant_type" });
        return;
      }
      const record = this.codes.get(code);
      if (record === undefined || record.consumed) {
        writeJson(res, 400, { error: "invalid_grant" });
        return;
      }
      if (record.clientId !== clientId || record.redirectUri !== redirectUri) {
        writeJson(res, 400, { error: "invalid_grant" });
        return;
      }
      if (record.codeChallengeOrNull !== null) {
        const computedChallenge = createHash("sha256")
          .update(codeVerifier, "ascii")
          .digest("base64url");
        if (computedChallenge !== record.codeChallengeOrNull) {
          writeJson(res, 400, { error: "invalid_grant" });
          return;
        }
      }

      record.consumed = true;
      const idToken = await this.buildIdTokenForCode(record);
      writeJson(res, 200, {
        token_type: "Bearer",
        access_token: `fake-at-${randomBytes(12).toString("hex")}`,
        id_token: idToken,
        expires_in: record.identity.lifetimeSeconds ?? 3600,
      });
      return;
    }

    writeJson(res, 404, { error: "not_found" });
  }
}
