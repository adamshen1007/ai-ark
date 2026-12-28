import { createDecipheriv, createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { OidcAuthenticatorV1 } from "./m06-oidc-authenticator.js";

const PROCESS_SECRET = "m06-test-process-secret-32-bytes-minimum-value";
const CLIENT_ID = "ai-ark-editorial-test";
const REDIRECT_URI = "http://127.0.0.1:4100/auth/oidc/callback";

function unsealLocal(sealed: string, associatedData: string): string {
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("bad sealed");
  const key = createHash("sha256")
    .update("m06-pkce-seal-v1:", "utf8")
    .update(PROCESS_SECRET)
    .digest();
  const iv = Buffer.from(parts[1] ?? "", "base64url");
  const tag = Buffer.from(parts[2] ?? "", "base64url");
  const ct = Buffer.from(parts[3] ?? "", "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(associatedData, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

interface FakeKeyEntry {
  readonly kid: string;
  readonly alg: "RS256" | "ES256" | "PS256";
  readonly privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
  readonly publicJwk: JWK;
}

interface FakeOidcServerState {
  discoveryStatus: number;
  jwksStatus: number;
  tokenStatus: number;
  activeKeys: FakeKeyEntry[];
  nextTokenBuilder: ((nonce: string, nowSec: number, issuer: string) => Promise<string>) | null;
  expectedCodeChallenge: string | null;
  lastCodeVerifier: string | null;
}

async function createKeyEntry(
  kid: string,
  alg: "RS256" | "ES256" | "PS256",
): Promise<FakeKeyEntry> {
  const { privateKey, publicKey } = await generateKeyPair(alg, { extractable: true });
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = kid;
  publicJwk.use = "sig";
  publicJwk.alg = alg;
  return { kid, alg, privateKey, publicJwk };
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

describe("OidcAuthenticatorV1 offline loopback OIDC protocol verification", () => {
  let server: Server;
  let issuerUrl: string;
  let rsKey1: FakeKeyEntry;
  let rsKey2: FakeKeyEntry;
  let esKey1: FakeKeyEntry;
  let psKey1: FakeKeyEntry;
  let lastAuthNonce = "";

  const state: FakeOidcServerState = {
    discoveryStatus: 200,
    jwksStatus: 200,
    tokenStatus: 200,
    activeKeys: [],
    nextTokenBuilder: null,
    expectedCodeChallenge: null,
    lastCodeVerifier: null,
  };

  beforeAll(async () => {
    rsKey1 = await createKeyEntry("rs-k1", "RS256");
    rsKey2 = await createKeyEntry("rs-k2", "RS256");
    esKey1 = await createKeyEntry("es-k1", "ES256");
    psKey1 = await createKeyEntry("ps-k1", "PS256");
    state.activeKeys = [rsKey1, esKey1];

    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      void (async () => {
        const url = new URL(req.url ?? "/", issuerUrl);
        if (url.pathname === "/.well-known/openid-configuration") {
          if (state.discoveryStatus !== 200) {
            res.writeHead(state.discoveryStatus, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "outage" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              issuer: issuerUrl,
              authorization_endpoint: `${issuerUrl}/authorize`,
              token_endpoint: `${issuerUrl}/token`,
              jwks_uri: `${issuerUrl}/jwks`,
            }),
          );
          return;
        }
        if (url.pathname === "/jwks") {
          if (state.jwksStatus !== 200) {
            res.writeHead(state.jwksStatus, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "jwks_outage" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ keys: state.activeKeys.map((k) => k.publicJwk) }));
          return;
        }
        if (url.pathname === "/token" && req.method === "POST") {
          const rawBody = await readRequestBody(req);
          if (state.tokenStatus !== 200) {
            res.writeHead(state.tokenStatus, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "token_outage" }));
            return;
          }
          const params = new URLSearchParams(rawBody);
          const verifier = params.get("code_verifier") ?? "";
          state.lastCodeVerifier = verifier;
          if (state.expectedCodeChallenge !== null) {
            const actualChallenge = createHash("sha256")
              .update(verifier, "ascii")
              .digest("base64url");
            if (actualChallenge !== state.expectedCodeChallenge) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "invalid_grant" }));
              return;
            }
          }
          const nowSec = Math.floor(Date.now() / 1000);
          const idToken =
            state.nextTokenBuilder !== null
              ? await state.nextTokenBuilder(lastAuthNonce, nowSec, issuerUrl)
              : await new SignJWT({
                  sub: "sub-editor-1",
                  nonce: lastAuthNonce,
                  amr: ["pwd", "hwk", "mfa"],
                  acr: "urn:ai-ark:mfa",
                  auth_time: nowSec - 10,
                })
                  .setProtectedHeader({ alg: "RS256", kid: rsKey1.kid })
                  .setIssuer(issuerUrl)
                  .setAudience(CLIENT_ID)
                  .setIssuedAt(nowSec - 10)
                  .setExpirationTime(nowSec + 600)
                  .sign(rsKey1.privateKey);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id_token: idToken, token_type: "Bearer" }));
          return;
        }
        res.writeHead(404);
        res.end();
      })();
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    const addr = server.address();
    if (addr === null || typeof addr === "string") {
      throw new Error("Expected TCP address");
    }
    issuerUrl = `http://127.0.0.1:${String(addr.port)}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });

  beforeEach(() => {
    state.discoveryStatus = 200;
    state.jwksStatus = 200;
    state.tokenStatus = 200;
    state.activeKeys = [rsKey1, esKey1];
    state.nextTokenBuilder = null;
    state.expectedCodeChallenge = null;
    state.lastCodeVerifier = null;
    lastAuthNonce = "";
  });

  function makeAuthenticator(overrides?: {
    readonly requiredMfaAcrValues?: readonly string[];
    readonly requiredMfaAmrValues?: readonly string[];
    readonly maxTokenAgeSeconds?: number;
    readonly clockSkewSeconds?: number;
  }): OidcAuthenticatorV1 {
    return new OidcAuthenticatorV1({
      issuers: [
        {
          issuer: issuerUrl,
          clientId: CLIENT_ID,
          redirectUri: REDIRECT_URI,
          allowedAlgorithms: ["RS256", "ES256"],
          ...(overrides?.requiredMfaAcrValues === undefined
            ? {}
            : { requiredMfaAcrValues: overrides.requiredMfaAcrValues }),
          ...(overrides?.requiredMfaAmrValues === undefined
            ? {}
            : { requiredMfaAmrValues: overrides.requiredMfaAmrValues }),
        },
      ],
      processSecret: PROCESS_SECRET,
      clockSkewSeconds: overrides?.clockSkewSeconds ?? 30,
      maxTokenAgeSeconds: overrides?.maxTokenAgeSeconds ?? 600,
    });
  }

  async function startFlow(auth: OidcAuthenticatorV1) {
    const started = await auth.startAuth({ returnTarget: "/" });
    const parsedUrl = new URL(started.authorizationUrl);
    const stateParam = parsedUrl.searchParams.get("state") ?? "";
    const nonceParam = parsedUrl.searchParams.get("nonce") ?? "";
    const challenge = parsedUrl.searchParams.get("code_challenge") ?? "";
    lastAuthNonce = nonceParam;
    state.expectedCodeChallenge = challenge;
    const unsealedVerifier = unsealLocal(
      started.transaction.sealedPkceVerifierOrNull ?? "",
      started.transaction.transactionId,
    );
    return { started, stateParam, nonceParam, unsealedVerifier };
  }

  it("verifies RS256 authorization code + PKCE S256 login with MFA assurance", async () => {
    const auth = makeAuthenticator({
      requiredMfaAcrValues: ["urn:ai-ark:mfa"],
      requiredMfaAmrValues: ["mfa", "hwk"],
    });
    const { started, stateParam, unsealedVerifier } = await startFlow(auth);

    expect(started.transaction.sealedPkceVerifierOrNull).not.toContain(unsealedVerifier);
    expect(
      started.signedPreAuthCookieValue.startsWith(`${started.transaction.transactionId}.`),
    ).toBe(true);

    const verified = await auth.exchangeAndVerifyCallback({
      code: "auth-code-1",
      state: stateParam,
      issOrNull: issuerUrl,
      transaction: started.transaction,
      unsealedPkceVerifier: unsealedVerifier,
      expectedRedirectUri: REDIRECT_URI,
      now: new Date(),
    });

    expect(verified.kind).toBe("VERIFIED");
    if (verified.kind === "VERIFIED") {
      expect(verified.identity.issuer).toBe(issuerUrl);
      expect(verified.identity.subject).toBe("sub-editor-1");
      expect(verified.identity.assurance.level).toBe("MFA");
      expect(verified.identity.assurance.acrOrNull).toBe("urn:ai-ark:mfa");
      expect(verified.identity.assurance.amr).toEqual(["pwd", "hwk", "mfa"]);
      expect(verified.identity.assurance.mfaVerifiedAtOrNull).toBe(verified.identity.authTime);
    }
  });

  it("verifies ES256 token and classifies absent MFA claims as STANDARD without elevation", async () => {
    const auth = makeAuthenticator();
    const { started, stateParam, unsealedVerifier } = await startFlow(auth);
    state.nextTokenBuilder = async (nonce, nowSec, iss) =>
      new SignJWT({ sub: "sub-es256", nonce, amr: ["pwd"] })
        .setProtectedHeader({ alg: "ES256", kid: esKey1.kid })
        .setIssuer(iss)
        .setAudience(CLIENT_ID)
        .setIssuedAt(nowSec - 5)
        .setExpirationTime(nowSec + 600)
        .sign(esKey1.privateKey);

    const verified = await auth.exchangeAndVerifyCallback({
      code: "auth-code-es256",
      state: stateParam,
      issOrNull: issuerUrl,
      transaction: started.transaction,
      unsealedPkceVerifier: unsealedVerifier,
      expectedRedirectUri: REDIRECT_URI,
      now: new Date(),
    });

    expect(verified.kind).toBe("VERIFIED");
    if (verified.kind === "VERIFIED") {
      expect(verified.identity.subject).toBe("sub-es256");
      expect(verified.identity.assurance.level).toBe("STANDARD");
      expect(verified.identity.assurance.mfaVerifiedAtOrNull).toBeNull();
    }
  });

  it("refreshes cached JWKS on unknown kid during RS256/ES256 key rotation", async () => {
    const auth = makeAuthenticator();
    // First login caches JWKS with [rsKey1, esKey1]
    const first = await startFlow(auth);
    const r1 = await auth.exchangeAndVerifyCallback({
      code: "code-1",
      state: first.stateParam,
      issOrNull: issuerUrl,
      transaction: first.started.transaction,
      unsealedPkceVerifier: first.unsealedVerifier,
      expectedRedirectUri: REDIRECT_URI,
      now: new Date(),
    });
    expect(r1.kind).toBe("VERIFIED");

    // Server rotates active JWKS to [rsKey2] and signs next token with rsKey2.kid
    state.activeKeys = [rsKey2];
    const second = await startFlow(auth);
    state.nextTokenBuilder = async (nonce, nowSec, iss) =>
      new SignJWT({ sub: "sub-rotated", nonce, amr: ["mfa"] })
        .setProtectedHeader({ alg: "RS256", kid: rsKey2.kid })
        .setIssuer(iss)
        .setAudience(CLIENT_ID)
        .setIssuedAt(nowSec - 5)
        .setExpirationTime(nowSec + 600)
        .sign(rsKey2.privateKey);

    const r2 = await auth.exchangeAndVerifyCallback({
      code: "code-2",
      state: second.stateParam,
      issOrNull: issuerUrl,
      transaction: second.started.transaction,
      unsealedPkceVerifier: second.unsealedVerifier,
      expectedRedirectUri: REDIRECT_URI,
      now: new Date(),
    });
    expect(r2.kind).toBe("VERIFIED");
    if (r2.kind === "VERIFIED") {
      expect(r2.identity.subject).toBe("sub-rotated");
    }
  });

  it("rejects alg:none unsigned JWT", async () => {
    const auth = makeAuthenticator();
    const { started, stateParam, unsealedVerifier } = await startFlow(auth);
    state.nextTokenBuilder = (nonce, nowSec, iss) => {
      const h = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
      const p = Buffer.from(
        JSON.stringify({
          iss,
          sub: "attacker",
          aud: CLIENT_ID,
          nonce,
          iat: nowSec - 5,
          exp: nowSec + 600,
        }),
      ).toString("base64url");
      return Promise.resolve(`${h}.${p}.`);
    };

    const res = await auth.exchangeAndVerifyCallback({
      code: "code-none",
      state: stateParam,
      issOrNull: issuerUrl,
      transaction: started.transaction,
      unsealedPkceVerifier: unsealedVerifier,
      expectedRedirectUri: REDIRECT_URI,
      now: new Date(),
    });
    expect(res).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });
  });

  it("rejects HS256 symmetric algorithm confusion and disallowed PS256 algorithm", async () => {
    const auth = makeAuthenticator();

    const first = await startFlow(auth);
    state.nextTokenBuilder = async (nonce, nowSec, iss) =>
      new SignJWT({ sub: "hs-attacker", nonce })
        .setProtectedHeader({ alg: "HS256", kid: rsKey1.kid })
        .setIssuer(iss)
        .setAudience(CLIENT_ID)
        .setIssuedAt(nowSec - 5)
        .setExpirationTime(nowSec + 600)
        .sign(Buffer.from(JSON.stringify(rsKey1.publicJwk), "utf8"));

    const hsRes = await auth.exchangeAndVerifyCallback({
      code: "code-hs256",
      state: first.stateParam,
      issOrNull: issuerUrl,
      transaction: first.started.transaction,
      unsealedPkceVerifier: first.unsealedVerifier,
      expectedRedirectUri: REDIRECT_URI,
      now: new Date(),
    });
    expect(hsRes).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });

    state.activeKeys = [rsKey1, psKey1];
    const second = await startFlow(auth);
    state.nextTokenBuilder = async (nonce, nowSec, iss) =>
      new SignJWT({ sub: "ps-attacker", nonce })
        .setProtectedHeader({ alg: "PS256", kid: psKey1.kid })
        .setIssuer(iss)
        .setAudience(CLIENT_ID)
        .setIssuedAt(nowSec - 5)
        .setExpirationTime(nowSec + 600)
        .sign(psKey1.privateKey);

    const psRes = await auth.exchangeAndVerifyCallback({
      code: "code-ps256",
      state: second.stateParam,
      issOrNull: issuerUrl,
      transaction: second.started.transaction,
      unsealedPkceVerifier: second.unsealedVerifier,
      expectedRedirectUri: REDIRECT_URI,
      now: new Date(),
    });
    expect(psRes).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });
  });

  it("rejects expired tokens, future nbf/iat, and tokens exceeding maxTokenAgeSeconds", async () => {
    const auth = makeAuthenticator({ maxTokenAgeSeconds: 120, clockSkewSeconds: 15 });

    // Expired exp
    const t1 = await startFlow(auth);
    state.nextTokenBuilder = async (nonce, nowSec, iss) =>
      new SignJWT({ sub: "sub-exp", nonce })
        .setProtectedHeader({ alg: "RS256", kid: rsKey1.kid })
        .setIssuer(iss)
        .setAudience(CLIENT_ID)
        .setIssuedAt(nowSec - 300)
        .setExpirationTime(nowSec - 60)
        .sign(rsKey1.privateKey);
    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c1",
        state: t1.stateParam,
        issOrNull: issuerUrl,
        transaction: t1.started.transaction,
        unsealedPkceVerifier: t1.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_EXPIRED" });

    // Future nbf
    const t2 = await startFlow(auth);
    state.nextTokenBuilder = async (nonce, nowSec, iss) =>
      new SignJWT({ sub: "sub-nbf", nonce })
        .setProtectedHeader({ alg: "RS256", kid: rsKey1.kid })
        .setIssuer(iss)
        .setAudience(CLIENT_ID)
        .setIssuedAt(nowSec)
        .setNotBefore(nowSec + 120)
        .setExpirationTime(nowSec + 600)
        .sign(rsKey1.privateKey);
    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c2",
        state: t2.stateParam,
        issOrNull: issuerUrl,
        transaction: t2.started.transaction,
        unsealedPkceVerifier: t2.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });

    // Future iat
    const t3 = await startFlow(auth);
    state.nextTokenBuilder = async (nonce, nowSec, iss) =>
      new SignJWT({ sub: "sub-future-iat", nonce })
        .setProtectedHeader({ alg: "RS256", kid: rsKey1.kid })
        .setIssuer(iss)
        .setAudience(CLIENT_ID)
        .setIssuedAt(nowSec + 120)
        .setExpirationTime(nowSec + 600)
        .sign(rsKey1.privateKey);
    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c3",
        state: t3.stateParam,
        issOrNull: issuerUrl,
        transaction: t3.started.transaction,
        unsealedPkceVerifier: t3.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });

    // Exceeds maxTokenAgeSeconds even though exp is in future
    const t4 = await startFlow(auth);
    state.nextTokenBuilder = async (nonce, nowSec, iss) =>
      new SignJWT({ sub: "sub-too-old", nonce })
        .setProtectedHeader({ alg: "RS256", kid: rsKey1.kid })
        .setIssuer(iss)
        .setAudience(CLIENT_ID)
        .setIssuedAt(nowSec - 300)
        .setExpirationTime(nowSec + 600)
        .sign(rsKey1.privateKey);
    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c4",
        state: t4.stateParam,
        issOrNull: issuerUrl,
        transaction: t4.started.transaction,
        unsealedPkceVerifier: t4.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_EXPIRED" });
  });

  it("rejects wrong iss, wrong aud, wrong/missing azp, wrong nonce, wrong state, and wrong redirect", async () => {
    const auth = makeAuthenticator();

    // Callback iss mismatch (multi-issuer substitution)
    const tIssParam = await startFlow(auth);
    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c-iss-param",
        state: tIssParam.stateParam,
        issOrNull: "https://other-issuer.example",
        transaction: tIssParam.started.transaction,
        unsealedPkceVerifier: tIssParam.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });

    // Token iss mismatch
    const tIssClaim = await startFlow(auth);
    state.nextTokenBuilder = async (nonce, nowSec) =>
      new SignJWT({ sub: "sub-1", nonce })
        .setProtectedHeader({ alg: "RS256", kid: rsKey1.kid })
        .setIssuer("https://evil.example")
        .setAudience(CLIENT_ID)
        .setIssuedAt(nowSec - 5)
        .setExpirationTime(nowSec + 600)
        .sign(rsKey1.privateKey);
    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c-iss-claim",
        state: tIssClaim.stateParam,
        issOrNull: issuerUrl,
        transaction: tIssClaim.started.transaction,
        unsealedPkceVerifier: tIssClaim.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });

    // Wrong aud
    const tAud = await startFlow(auth);
    state.nextTokenBuilder = async (nonce, nowSec, iss) =>
      new SignJWT({ sub: "sub-1", nonce })
        .setProtectedHeader({ alg: "RS256", kid: rsKey1.kid })
        .setIssuer(iss)
        .setAudience("different-client")
        .setIssuedAt(nowSec - 5)
        .setExpirationTime(nowSec + 600)
        .sign(rsKey1.privateKey);
    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c-aud",
        state: tAud.stateParam,
        issOrNull: issuerUrl,
        transaction: tAud.started.transaction,
        unsealedPkceVerifier: tAud.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });

    // Multi-audience missing azp
    const tAzpMissing = await startFlow(auth);
    state.nextTokenBuilder = async (nonce, nowSec, iss) =>
      new SignJWT({ sub: "sub-1", nonce })
        .setProtectedHeader({ alg: "RS256", kid: rsKey1.kid })
        .setIssuer(iss)
        .setAudience([CLIENT_ID, "second-audience"])
        .setIssuedAt(nowSec - 5)
        .setExpirationTime(nowSec + 600)
        .sign(rsKey1.privateKey);
    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c-azp-missing",
        state: tAzpMissing.stateParam,
        issOrNull: issuerUrl,
        transaction: tAzpMissing.started.transaction,
        unsealedPkceVerifier: tAzpMissing.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });

    // Wrong azp
    const tAzpWrong = await startFlow(auth);
    state.nextTokenBuilder = async (nonce, nowSec, iss) =>
      new SignJWT({ sub: "sub-1", nonce, azp: "wrong-azp" })
        .setProtectedHeader({ alg: "RS256", kid: rsKey1.kid })
        .setIssuer(iss)
        .setAudience([CLIENT_ID, "second-audience"])
        .setIssuedAt(nowSec - 5)
        .setExpirationTime(nowSec + 600)
        .sign(rsKey1.privateKey);
    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c-azp-wrong",
        state: tAzpWrong.stateParam,
        issOrNull: issuerUrl,
        transaction: tAzpWrong.started.transaction,
        unsealedPkceVerifier: tAzpWrong.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });

    // Wrong nonce
    const tNonce = await startFlow(auth);
    state.nextTokenBuilder = async (_nonce, nowSec, iss) =>
      new SignJWT({ sub: "sub-1", nonce: "wrong-nonce-value" })
        .setProtectedHeader({ alg: "RS256", kid: rsKey1.kid })
        .setIssuer(iss)
        .setAudience(CLIENT_ID)
        .setIssuedAt(nowSec - 5)
        .setExpirationTime(nowSec + 600)
        .sign(rsKey1.privateKey);
    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c-nonce",
        state: tNonce.stateParam,
        issOrNull: issuerUrl,
        transaction: tNonce.started.transaction,
        unsealedPkceVerifier: tNonce.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });

    // Wrong state and wrong redirect_uri
    const tState = await startFlow(auth);
    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c-state",
        state: "tampered-state",
        issOrNull: issuerUrl,
        transaction: tState.started.transaction,
        unsealedPkceVerifier: tState.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });

    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c-redir",
        state: tState.stateParam,
        issOrNull: issuerUrl,
        transaction: tState.started.transaction,
        unsealedPkceVerifier: tState.unsealedVerifier,
        expectedRedirectUri: "http://127.0.0.1:4100/wrong",
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });
  });

  it("denies cleanly on discovery, JWKS, and token endpoint outages without throwing raw provider details", async () => {
    const auth = makeAuthenticator();

    // Token endpoint outage
    const t1 = await startFlow(auth);
    state.tokenStatus = 503;
    expect(
      await auth.exchangeAndVerifyCallback({
        code: "c-tok-503",
        state: t1.stateParam,
        issOrNull: issuerUrl,
        transaction: t1.started.transaction,
        unsealedPkceVerifier: t1.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });

    // JWKS endpoint outage on fresh authenticator
    const auth2 = makeAuthenticator();
    const t2 = await startFlow(auth2);
    state.tokenStatus = 200;
    state.jwksStatus = 503;
    expect(
      await auth2.exchangeAndVerifyCallback({
        code: "c-jwks-503",
        state: t2.stateParam,
        issOrNull: issuerUrl,
        transaction: t2.started.transaction,
        unsealedPkceVerifier: t2.unsealedVerifier,
        expectedRedirectUri: REDIRECT_URI,
        now: new Date(),
      }),
    ).toEqual({ kind: "DENIED", code: "AUTH_INVALID" });

    // Discovery outage on fresh authenticator
    const auth3 = makeAuthenticator();
    state.discoveryStatus = 500;
    await expect(auth3.startAuth({ returnTarget: "/" })).rejects.toThrow("AUTH_INVALID");
  });

  it("rejects construction when no issuer is configured", () => {
    expect(
      () =>
        new OidcAuthenticatorV1({
          issuers: [],
          processSecret: PROCESS_SECRET,
        }),
    ).toThrow("AUTH_PROVIDER_UNCONFIGURED");
  });
});
