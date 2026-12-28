import { createHash } from "node:crypto";

import { z } from "zod";

import {
  canonicalJsonM03,
  compareUnsignedUtf8,
  containsOnlyUnicodeScalars,
  countUnicodeScalars,
} from "../m03-normalization.js";
import {
  decodeM04IdempotencyKeyFromDatabase,
  encodeM04IdempotencyKeyForDatabase,
  isValidM04IdempotencyKey,
} from "../m04.js";

export const M06_LIMITS = Object.freeze({
  maxDraftItems: 64,
  maxFieldAddresses: 256,
  maxDecisionsPerReview: 1024,
  maxNotesPerReview: 256,
  maxBlockersPerReview: 256,
  maxEvidenceItems: 4096,
  maxEvidenceLinks: 81_920,
  maxActiveRolesPerPrincipal: 32,
  maxOutboxAttempts: 128,
  maxRawRequestBytes: 65_536,
  maxApprovalRequestBytes: 16_384,
  maxFieldKeyBytes: 300,
  maxIdempotencyKeyBytes: 200,
  maxNoteBytes: 2000,
  maxOverrideNoteScalars: 500,
  maxVisiblePublicationNoteScalars: 300,
  maxVisiblePublicationNotes: 256,
  maxSourceExcerptBytes: 16_384,
  maxSourceExcerptLines: 400,
  sessionMaxHours: 8,
  sessionIdleMinutes: 30,
  mfaFreshnessMinutes: 15,
  preAuthTtlSeconds: 300,
  maxDelegationHours: 24,
  maxSerializationAttempts: 3,
  reviewSourceChunkBytes: 65_536,
});

export function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

export function fingerprintM06(value: unknown): string {
  return createHash("sha256").update(canonicalJsonM03(value), "utf8").digest("hex");
}

export function sha256HexM06(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

const disallowedControlOrBidiPattern =
  // eslint-disable-next-line no-control-regex -- intentional control-character rejection
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

export function hasDisallowedControlOrBidiChars(value: string): boolean {
  return !containsOnlyUnicodeScalars(value) || disallowedControlOrBidiPattern.test(value);
}

export function isSafeUnicodeText(value: string): boolean {
  return containsOnlyUnicodeScalars(value) && !disallowedControlOrBidiPattern.test(value);
}

export const M06_ALWAYS_WITHHELD_TEXT_CLASSES = [
  "SECRET_OR_CREDENTIAL",
  "PERSONAL_CONTACT",
] as const;
export type M06AlwaysWithheldTextClass = (typeof M06_ALWAYS_WITHHELD_TEXT_CLASSES)[number];

export const M06_UNSAFE_NOTE_TEXT_CLASSES = [
  "SECRET_OR_CREDENTIAL",
  "PERSONAL_CONTACT",
  "HTML_OR_SCRIPT",
  "UNSAFE_URL",
] as const;
export type M06UnsafeNoteTextClass = (typeof M06_UNSAFE_NOTE_TEXT_CLASSES)[number];

const secretOrCredentialPatterns: readonly RegExp[] = [
  /\bAKIA[0-9A-Z]{16}\b/u,
  /\bASIA[0-9A-Z]{16}\b/u,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/u,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/u,
  /\bsk-(?:live|test|proj|ant|or)?-?[A-Za-z0-9_-]{16,}\b/u,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/u,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/u,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/u,
  /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|session[_-]?token|private[_-]?key|recovery[_-]?code)\s*[:=]\s*["']?[^\s"']{6,}/iu,
];

const personalContactPatterns: readonly RegExp[] = [
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/u,
  /(?:^|[^\dA-Za-z])\+\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}(?:$|[^\d])/u,
  /\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/u,
];

const htmlOrScriptPatterns: readonly RegExp[] = [
  /<\s*\/?\s*[A-Za-z][A-Za-z0-9-]*(?:\s[^>]*)?>/u,
  /\b(?:javascript|vbscript)\s*:/iu,
  /\bdata\s*:\s*text\/html/iu,
  /\bon[a-z]+\s*=/iu,
];

const urlPatterns: readonly RegExp[] = [
  /\b(?:https?|ftp|file):\/\/[^\s]+/iu,
  /\b(?:mailto|tel):[^\s]+/iu,
];

export function detectAlwaysWithheldSensitiveClasses(
  value: string,
): readonly M06AlwaysWithheldTextClass[] {
  const detected: M06AlwaysWithheldTextClass[] = [];
  if (secretOrCredentialPatterns.some((pattern) => pattern.test(value))) {
    detected.push("SECRET_OR_CREDENTIAL");
  }
  if (personalContactPatterns.some((pattern) => pattern.test(value))) {
    detected.push("PERSONAL_CONTACT");
  }
  return detected;
}

export function detectDisallowedNoteContent(value: string): readonly M06UnsafeNoteTextClass[] {
  const detected: M06UnsafeNoteTextClass[] = [...detectAlwaysWithheldSensitiveClasses(value)];
  if (htmlOrScriptPatterns.some((pattern) => pattern.test(value))) {
    detected.push("HTML_OR_SCRIPT");
  }
  if (urlPatterns.some((pattern) => pattern.test(value))) {
    detected.push("UNSAFE_URL");
  }
  return detected;
}

export const M06Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
export const M06GitSha40Schema = z.string().regex(/^[a-f0-9]{40}$/u);
export const M06TimestampSchema = z.iso.datetime({ offset: false, precision: 3 });
export const M06PositiveIntSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const M06NonNegativeIntSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export function m06ContentIdSchema(prefix: string) {
  return z.string().regex(new RegExp(`^${prefix}[a-f0-9]{64}$`, "u"));
}

export function m06OpaqueIdSchema(prefix: string) {
  return z.string().regex(new RegExp(`^${prefix}[a-f0-9]{32}$`, "u"));
}

export const M06PrincipalIdSchema = m06OpaqueIdSchema("pri_");
export const M06InvitationIdSchema = m06OpaqueIdSchema("inv_");
export const M06SessionIdSchema = m06OpaqueIdSchema("ses_");
export const M06RoleAssignmentIdSchema = m06OpaqueIdSchema("ras_");
export const M06DelegationIdSchema = m06OpaqueIdSchema("del_");
export const M06AuthTransitionIdSchema = m06OpaqueIdSchema("atr_");
export const M06ReviewIdSchema = m06OpaqueIdSchema("rev_");
export const M06DecisionIdSchema = m06OpaqueIdSchema("dec_");
export const M06NoteIdSchema = m06OpaqueIdSchema("not_");
export const M06BlockerRecordIdSchema = m06OpaqueIdSchema("blk_");
export const M06BlockerOccurrenceIdSchema = m06OpaqueIdSchema("boc_");
export const M06OverrideIdSchema = m06OpaqueIdSchema("ovr_");
export const M06RequestIdSchema = m06OpaqueIdSchema("req_");
export const M06OidcTransactionIdSchema = m06OpaqueIdSchema("otx_");

export const M06PublicationSnapshotIdSchema = m06ContentIdSchema("pub_");
export const M06PublicationStatusTransitionIdSchema = m06ContentIdSchema("pst_");
export const M06OutboxEventIdSchema = m06ContentIdSchema("evt_");
export const M06AuditEventIdSchema = m06ContentIdSchema("aud_");

export const M06DraftRevisionIdSchema = m06ContentIdSchema("drv_");
export const M06DraftAtomIdSchema = m06ContentIdSchema("dat_");
export const M06ClaimIdSchema = m06ContentIdSchema("clm_");
export const M06ClaimEvidenceLinkIdSchema = m06ContentIdSchema("cel_");
export const M06EvidenceItemIdSchema = m06ContentIdSchema("evi_");
export const M06BindingIdSchema = m06ContentIdSchema("bnd_");
export const M06ExtractionIdSchema = m06ContentIdSchema("ext_");

export function boundedSafeScalarString(minimum: number, maximum: number) {
  return z.string().superRefine((value, context) => {
    const count = countUnicodeScalars(value);
    if (count === null || hasDisallowedControlOrBidiChars(value)) {
      context.addIssue({ code: "custom", message: "disallowed Unicode or control character" });
      return;
    }
    if (count < minimum || count > maximum) {
      context.addIssue({ code: "custom", message: "Unicode scalar bound exceeded" });
    }
  });
}

export function boundedSafeUtf8String(minimumBytes: number, maximumBytes: number) {
  return z.string().superRefine((value, context) => {
    if (!isSafeUnicodeText(value)) {
      context.addIssue({ code: "custom", message: "disallowed Unicode or control character" });
      return;
    }
    const byteLength = utf8ByteLength(value);
    if (byteLength < minimumBytes || byteLength > maximumBytes) {
      context.addIssue({ code: "custom", message: "UTF-8 byte bound exceeded" });
    }
  });
}

export const M06PredecessorIdSchema = boundedSafeScalarString(1, 2000);

export const M06IssuerSchema = boundedSafeScalarString(1, 500).superRefine((value, context) => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    context.addIssue({ code: "custom", message: "issuer must be a valid URL" });
    return;
  }
  const isHttps = parsed.protocol === "https:";
  const isLoopbackHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]");
  if (
    (!isHttps && !isLoopbackHttp) ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.hash !== "" ||
    parsed.search !== ""
  ) {
    context.addIssue({ code: "custom", message: "issuer URL violates allowed origin rules" });
  }
});

export const M06SubjectSchema = boundedSafeScalarString(1, 255);

export const M06IdempotencyKeySchema = z
  .string()
  .refine(isValidM04IdempotencyKey, { message: "invalid M06 idempotency key" });

export const M06EncodedIdempotencyKeySchema = z
  .string()
  .regex(/^(?:[0-9a-f]{2}){1,200}$/u)
  .superRefine((value, context) => {
    try {
      decodeM04IdempotencyKeyFromDatabase(value);
    } catch {
      context.addIssue({ code: "custom", message: "invalid encoded M06 idempotency key" });
    }
  });

export const encodeM06IdempotencyKeyForDatabase = encodeM04IdempotencyKeyForDatabase;
export const decodeM06IdempotencyKeyFromDatabase = decodeM04IdempotencyKeyFromDatabase;
export const isValidM06IdempotencyKey = isValidM04IdempotencyKey;

export const M06InternalNoteSchema = boundedSafeUtf8String(1, M06_LIMITS.maxNoteBytes).superRefine(
  (value, context) => {
    const violations = detectDisallowedNoteContent(value);
    if (violations.length > 0) {
      context.addIssue({
        code: "custom",
        message: `disallowed note content: ${violations.join(",")}`,
      });
    }
  },
);

export const M06OverrideNoteSchema = boundedSafeScalarString(
  1,
  M06_LIMITS.maxOverrideNoteScalars,
).superRefine((value, context) => {
  const violations = detectDisallowedNoteContent(value);
  if (violations.length > 0) {
    context.addIssue({
      code: "custom",
      message: `disallowed override note content: ${violations.join(",")}`,
    });
  }
});

export const M06VisiblePublicationNoteTextSchema = boundedSafeScalarString(
  1,
  M06_LIMITS.maxVisiblePublicationNoteScalars,
).superRefine((value, context) => {
  const violations = detectDisallowedNoteContent(value);
  if (violations.length > 0) {
    context.addIssue({
      code: "custom",
      message: `disallowed visible publication note content: ${violations.join(",")}`,
    });
  }
});

export function uniqueStringArraySchema<T extends z.ZodType<string>>(
  itemSchema: T,
  maximum: number,
) {
  return z
    .array(itemSchema)
    .max(maximum)
    .refine((values) => new Set(values).size === values.length, {
      message: "duplicate values forbidden",
    });
}

export function isStrictlySortedUnsignedUtf8(values: readonly string[]): boolean {
  for (let index = 1; index < values.length; index += 1) {
    const previous = values[index - 1];
    const current = values[index];
    if (
      previous !== undefined &&
      current !== undefined &&
      compareUnsignedUtf8(previous, current) >= 0
    ) {
      return false;
    }
  }
  return true;
}

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export function omitKeys<T extends object, K extends keyof T>(
  value: T,
  keys: readonly K[],
): Omit<T, K> {
  const excluded = new Set<PropertyKey>(keys);
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!excluded.has(key)) {
      output[key] = entry;
    }
  }
  return output as Omit<T, K>;
}
