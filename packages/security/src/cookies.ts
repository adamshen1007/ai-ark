import { M06_LIMITS } from "@ai-ark/contracts";

export const M06_PROD_SESSION_COOKIE_NAME = "__Host-m06-session" as const;
export const M06_PROD_PREAUTH_COOKIE_NAME = "__Host-m06-preauth" as const;
export const M06_TEST_SESSION_COOKIE_NAME = "m06-test-session" as const;
export const M06_TEST_PREAUTH_COOKIE_NAME = "m06-test-preauth" as const;

export interface M06CookieConfigV1 {
  readonly mode: "production" | "loopback-test";
  readonly sessionCookieName: string;
  readonly preAuthCookieName: string;
  readonly secure: boolean;
}

export function createProductionCookieConfig(): M06CookieConfigV1 {
  return Object.freeze({
    mode: "production",
    sessionCookieName: M06_PROD_SESSION_COOKIE_NAME,
    preAuthCookieName: M06_PROD_PREAUTH_COOKIE_NAME,
    secure: true,
  });
}

export function createLoopbackTestCookieConfig(): M06CookieConfigV1 {
  return Object.freeze({
    mode: "loopback-test",
    sessionCookieName: M06_TEST_SESSION_COOKIE_NAME,
    preAuthCookieName: M06_TEST_PREAUTH_COOKIE_NAME,
    secure: false,
  });
}

export interface M06CookieRuntimeEnvV1 {
  readonly nodeEnv: string | undefined;
  readonly allowLoopbackTestCookies: boolean;
}

export function validateCookieConfig(
  config: M06CookieConfigV1,
  runtimeEnv: M06CookieRuntimeEnvV1,
): void {
  const loopbackTestAllowed = runtimeEnv.nodeEnv === "test" && runtimeEnv.allowLoopbackTestCookies;

  if (config.mode === "loopback-test") {
    if (!loopbackTestAllowed) {
      throw new Error(
        "Loopback test cookie configuration is forbidden outside NODE_ENV=test with allowLoopbackTestCookies=true",
      );
    }
    if (
      config.sessionCookieName !== M06_TEST_SESSION_COOKIE_NAME ||
      config.preAuthCookieName !== M06_TEST_PREAUTH_COOKIE_NAME
    ) {
      throw new Error("Loopback test cookie names must be m06-test-session and m06-test-preauth");
    }
    if (config.secure) {
      throw new Error("Loopback HTTP test cookie mode expects secure=false");
    }
    return;
  }

  // Production mode validation: strictly requires __Host- names and Secure=true.
  if (!config.secure) {
    throw new Error("Production cookie configuration requires Secure=true");
  }
  if (
    config.sessionCookieName === M06_TEST_SESSION_COOKIE_NAME ||
    config.preAuthCookieName === M06_TEST_PREAUTH_COOKIE_NAME
  ) {
    throw new Error("Production cookie configuration rejects test cookie names");
  }
  if (
    config.sessionCookieName !== M06_PROD_SESSION_COOKIE_NAME ||
    config.preAuthCookieName !== M06_PROD_PREAUTH_COOKIE_NAME
  ) {
    throw new Error(
      "Production cookie configuration requires __Host-m06-session and __Host-m06-preauth",
    );
  }
}

const safeCookieValuePattern = /^[A-Za-z0-9._~+/=-]+$/u;

function assertSafeCookieValue(value: string): void {
  if (value.length === 0 || !safeCookieValuePattern.test(value)) {
    throw new Error("Cookie value contains invalid characters");
  }
}

export function serializeSessionCookie(
  config: M06CookieConfigV1,
  rawSessionToken: string,
  maxAgeSeconds: number,
): string {
  assertSafeCookieValue(rawSessionToken);
  const maxAllowed = M06_LIMITS.sessionMaxHours * 60 * 60;
  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds <= 0 || maxAgeSeconds > maxAllowed) {
    throw new Error("Session cookie Max-Age must be a positive integer within 8 hours");
  }
  const attributes = [
    `${config.sessionCookieName}=${rawSessionToken}`,
    "HttpOnly",
    ...(config.secure ? ["Secure"] : []),
    "SameSite=Strict",
    "Path=/",
    `Max-Age=${String(maxAgeSeconds)}`,
  ];
  return attributes.join("; ");
}

export function serializeClearSessionCookie(config: M06CookieConfigV1): string {
  const attributes = [
    `${config.sessionCookieName}=`,
    "HttpOnly",
    ...(config.secure ? ["Secure"] : []),
    "SameSite=Strict",
    "Path=/",
    "Max-Age=0",
  ];
  return attributes.join("; ");
}

export function serializePreAuthCookie(
  config: M06CookieConfigV1,
  signedPreAuthHandle: string,
  maxAgeSeconds: number = M06_LIMITS.preAuthTtlSeconds,
): string {
  assertSafeCookieValue(signedPreAuthHandle);
  if (
    !Number.isInteger(maxAgeSeconds) ||
    maxAgeSeconds <= 0 ||
    maxAgeSeconds > M06_LIMITS.preAuthTtlSeconds
  ) {
    throw new Error("Pre-auth cookie Max-Age must be a positive integer within 300 seconds");
  }
  const attributes = [
    `${config.preAuthCookieName}=${signedPreAuthHandle}`,
    "HttpOnly",
    ...(config.secure ? ["Secure"] : []),
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${String(maxAgeSeconds)}`,
  ];
  return attributes.join("; ");
}

export function serializeClearPreAuthCookie(config: M06CookieConfigV1): string {
  const attributes = [
    `${config.preAuthCookieName}=`,
    "HttpOnly",
    ...(config.secure ? ["Secure"] : []),
    "SameSite=Lax",
    "Path=/",
    "Max-Age=0",
  ];
  return attributes.join("; ");
}

export type M06SingleCookieLookupResultV1 =
  | { readonly kind: "FOUND"; readonly value: string }
  | { readonly kind: "MISSING" }
  | { readonly kind: "DUPLICATE" };

export function parseCookieHeaderEntries(
  cookieHeader: string | null | undefined,
): readonly { readonly name: string; readonly value: string }[] {
  if (cookieHeader === null || cookieHeader === undefined || cookieHeader.trim().length === 0) {
    return [];
  }
  const entries: { readonly name: string; readonly value: string }[] = [];
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }
    const name = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim();
    if (name.length > 0) {
      entries.push({ name, value });
    }
  }
  return entries;
}

export function getSingleCookieValue(
  cookieHeader: string | null | undefined,
  cookieName: string,
): M06SingleCookieLookupResultV1 {
  const matches = parseCookieHeaderEntries(cookieHeader).filter(
    (entry) => entry.name === cookieName,
  );
  if (matches.length === 0) {
    return { kind: "MISSING" };
  }
  if (matches.length > 1) {
    return { kind: "DUPLICATE" };
  }
  const first = matches[0];
  if (first === undefined || first.value.length === 0) {
    return { kind: "MISSING" };
  }
  return { kind: "FOUND", value: first.value };
}
