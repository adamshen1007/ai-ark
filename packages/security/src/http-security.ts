import { M06_LIMITS, utf8ByteLength, type SessionRecordV1 } from "@ai-ark/contracts";

import { verifySessionCsrfToken } from "./session.js";

export const M06_CSRF_HEADER_NAME = "x-m06-csrf-token" as const;

export const M06_CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'none'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" as const;

export const M06_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Content-Security-Policy": M06_CONTENT_SECURITY_POLICY,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
});

const corsHeaderNames: readonly string[] = [
  "access-control-allow-origin",
  "access-control-allow-credentials",
  "access-control-allow-methods",
  "access-control-allow-headers",
  "access-control-expose-headers",
  "access-control-max-age",
];

export function applyM06SecurityHeaders(
  headers: Headers | Record<string, string>,
  options?: { readonly cacheControl?: string },
): void {
  const cacheControl = options?.cacheControl ?? "no-store";
  if (headers instanceof Headers) {
    for (const corsHeader of corsHeaderNames) {
      headers.delete(corsHeader);
    }
    headers.set("Content-Security-Policy", M06_CONTENT_SECURITY_POLICY);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("Cache-Control", cacheControl);
    return;
  }

  for (const existingKey of Object.keys(headers)) {
    if (corsHeaderNames.includes(existingKey.toLowerCase())) {
      Reflect.deleteProperty(headers, existingKey);
    }
  }
  headers["Content-Security-Policy"] = M06_CONTENT_SECURITY_POLICY;
  headers["X-Content-Type-Options"] = "nosniff";
  headers["Referrer-Policy"] = "no-referrer";
  headers["Cache-Control"] = cacheControl;
}

export function hasForbiddenCorsHeaders(
  headers: Headers | Readonly<Record<string, string | undefined>>,
): boolean {
  if (headers instanceof Headers) {
    for (const corsHeader of corsHeaderNames) {
      if (headers.has(corsHeader)) {
        return true;
      }
    }
    return false;
  }
  return Object.keys(headers).some(
    (key) => corsHeaderNames.includes(key.toLowerCase()) && headers[key] !== undefined,
  );
}

export function isAllowedM06OriginUrl(origin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.origin !== origin) {
    return false;
  }
  if (parsed.protocol === "https:") {
    return true;
  }
  return (
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]")
  );
}

export function verifyExactOrigin(
  originHeader: string | null | undefined,
  allowedOrigin: string,
): boolean {
  if (originHeader === null || originHeader === undefined || originHeader.length === 0) {
    return false;
  }
  if (originHeader === "null") {
    return false;
  }
  if (!isAllowedM06OriginUrl(allowedOrigin)) {
    return false;
  }
  return originHeader === allowedOrigin;
}

function parseMediaType(
  contentTypeHeader: string | null | undefined,
): { readonly mediaType: string; readonly charsetOrNull: string | null } | null {
  if (contentTypeHeader === null || contentTypeHeader === undefined) {
    return null;
  }
  const segments = contentTypeHeader.split(";").map((segment) => segment.trim());
  const rawType = segments[0];
  if (rawType === undefined || rawType.length === 0) {
    return null;
  }
  let charsetOrNull: string | null = null;
  for (let index = 1; index < segments.length; index += 1) {
    const param = segments[index];
    if (param === undefined || param.length === 0) {
      continue;
    }
    const eqIndex = param.indexOf("=");
    if (eqIndex <= 0) {
      return null;
    }
    const key = param.slice(0, eqIndex).trim().toLowerCase();
    const rawVal = param
      .slice(eqIndex + 1)
      .trim()
      .replace(/^"|"$/gu, "")
      .toLowerCase();
    if (key === "charset") {
      charsetOrNull = rawVal;
    } else {
      return null;
    }
  }
  return { mediaType: rawType.toLowerCase(), charsetOrNull };
}

export function isJsonContentType(contentTypeHeader: string | null | undefined): boolean {
  const parsed = parseMediaType(contentTypeHeader);
  if (parsed === null) {
    return false;
  }
  if (parsed.mediaType !== "application/json") {
    return false;
  }
  return parsed.charsetOrNull === null || parsed.charsetOrNull === "utf-8";
}

export function isFormUrlEncodedContentType(contentTypeHeader: string | null | undefined): boolean {
  const parsed = parseMediaType(contentTypeHeader);
  if (parsed === null) {
    return false;
  }
  if (parsed.mediaType !== "application/x-www-form-urlencoded") {
    return false;
  }
  return parsed.charsetOrNull === null || parsed.charsetOrNull === "utf-8";
}

export type M06BodySizeCheckResultV1 =
  | { readonly ok: true; readonly byteLength: number }
  | { readonly ok: false; readonly code: "REQUEST_TOO_LARGE"; readonly byteLength: number };

export function checkRawBodyByteLimit(
  rawBody: string | Uint8Array,
  limitBytes: number = M06_LIMITS.maxRawRequestBytes,
): M06BodySizeCheckResultV1 {
  const byteLength = typeof rawBody === "string" ? utf8ByteLength(rawBody) : rawBody.byteLength;
  if (byteLength > limitBytes) {
    return { ok: false, code: "REQUEST_TOO_LARGE", byteLength };
  }
  return { ok: true, byteLength };
}

export type M06HttpGuardValidationResultV1 =
  | { readonly ok: true; readonly byteLength: number }
  | { readonly ok: false; readonly code: "REQUEST_TOO_LARGE" | "CSRF_INVALID" | "SCHEMA_INVALID" };

export function validatePostSessionMutationRequest(input: {
  readonly originHeader: string | null | undefined;
  readonly allowedOrigin: string;
  readonly contentTypeHeader: string | null | undefined;
  readonly csrfHeader: string | null | undefined;
  readonly session: SessionRecordV1;
  readonly rawBody: string | Uint8Array;
  readonly isApprovalCommand?: boolean;
}): M06HttpGuardValidationResultV1 {
  const limit =
    input.isApprovalCommand === true
      ? M06_LIMITS.maxApprovalRequestBytes
      : M06_LIMITS.maxRawRequestBytes;
  const sizeCheck = checkRawBodyByteLimit(input.rawBody, limit);
  if (!sizeCheck.ok) {
    return { ok: false, code: "REQUEST_TOO_LARGE" };
  }
  if (!verifyExactOrigin(input.originHeader, input.allowedOrigin)) {
    return { ok: false, code: "CSRF_INVALID" };
  }
  if (!verifySessionCsrfToken(input.session, input.csrfHeader)) {
    return { ok: false, code: "CSRF_INVALID" };
  }
  if (!isJsonContentType(input.contentTypeHeader)) {
    return { ok: false, code: "SCHEMA_INVALID" };
  }
  return { ok: true, byteLength: sizeCheck.byteLength };
}

export function validateBootstrapPostRequest(input: {
  readonly originHeader: string | null | undefined;
  readonly allowedOrigin: string;
  readonly contentTypeHeader: string | null | undefined;
  readonly rawBody: string | Uint8Array;
}): M06HttpGuardValidationResultV1 {
  const sizeCheck = checkRawBodyByteLimit(input.rawBody, M06_LIMITS.maxRawRequestBytes);
  if (!sizeCheck.ok) {
    return { ok: false, code: "REQUEST_TOO_LARGE" };
  }
  if (!verifyExactOrigin(input.originHeader, input.allowedOrigin)) {
    return { ok: false, code: "CSRF_INVALID" };
  }
  if (!isFormUrlEncodedContentType(input.contentTypeHeader)) {
    return { ok: false, code: "SCHEMA_INVALID" };
  }
  return { ok: true, byteLength: sizeCheck.byteLength };
}

export type M06OidcCallbackParamsResultV1 =
  | {
      readonly ok: true;
      readonly code: string;
      readonly state: string;
      readonly issOrNull: string | null;
    }
  | { readonly ok: false; readonly code: "AUTH_INVALID" };

const allowedCallbackKeys = new Set(["code", "state", "iss"]);

export function validateOidcCallbackQueryParams(
  searchParams: URLSearchParams,
): M06OidcCallbackParamsResultV1 {
  const counts = new Map<string, number>();
  for (const key of searchParams.keys()) {
    if (!allowedCallbackKeys.has(key)) {
      return { ok: false, code: "AUTH_INVALID" };
    }
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const count of counts.values()) {
    if (count !== 1) {
      return { ok: false, code: "AUTH_INVALID" };
    }
  }
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const issOrNull = searchParams.get("iss");
  if (code === null || code.length === 0 || state === null || state.length === 0) {
    return { ok: false, code: "AUTH_INVALID" };
  }
  if (issOrNull !== null && issOrNull.length === 0) {
    return { ok: false, code: "AUTH_INVALID" };
  }
  return { ok: true, code, state, issOrNull };
}
