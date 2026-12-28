import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import {
  AuditEventV1Schema,
  canonicalJsonM03,
  compareUnsignedUtf8,
  computeAuditEventId,
  computeAuditEventRecordFingerprint,
  detectAlwaysWithheldSensitiveClasses,
  EvidenceItemV1Schema,
  M06_LIMITS,
  type AuditChainHeadV1,
  type AuditEventV1,
  type EvidenceItemV1,
  type M06AuditStorePortV1,
  type M06EvidenceAvailabilityResultV1,
  type M06EvidenceLocatorReadResultV1,
  type M06RetainedSourceEntrySummaryV1,
  type M06SourceDocumentWindowResultV1,
  type M06SourceEntriesResultV1,
  type M06SourceReadContextV1,
  type M06TransactionPortV1,
  type ObjectStorage,
  type SourceEvidenceReadPortV1,
} from "@ai-ark/contracts";
import type { Pool } from "pg";

import { quoteSqlSchemaIdentifier } from "./postgres-m04-closure-helpers.js";
import {
  M06PersistenceError,
  parsePgSafeBigInt,
  withM06ApiReadClient,
  type M06ApiAuthorityOptionsV1,
} from "./postgres-m06-authority.js";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function sha256Hex(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function objectKeyForFingerprint(contentFingerprint: string): string {
  return `source-files/sha256/${contentFingerprint.slice(0, 2)}/${contentFingerprint}`;
}

const ALWAYS_WITHHELD_REASON_MARKERS = new Set([
  "SECRET",
  "SECRET_DETECTED",
  "CREDENTIAL",
  "CREDENTIAL_DETECTED",
  "API_TOKEN",
  "SESSION_TOKEN",
  "PRIVATE_KEY",
  "RECOVERY_CODE",
  "PERSONAL_CONTACT",
  "WITHHELD_SECRET_LIKE",
  "WITHHELD_PERSONAL_CONTACT",
]);

const RESTRICTED_TECHNICAL_REASON_MARKERS = new Set([
  "RESTRICTED_TECHNICAL",
  "SECURITY_FINDING",
  "SAFETY_FINDING",
  "INTERNAL_ARCHITECTURE",
  "NON_PUBLIC_CONFIG",
]);

const BINARY_REASON_MARKERS = new Set(["BINARY", "NON_UTF8", "BINARY_FILE"]);
const OVERSIZED_REASON_MARKERS = new Set(["OVERSIZED", "SIZE_LIMIT_EXCEEDED", "FILE_TOO_LARGE"]);
const UNSAFE_REASON_MARKERS = new Set([
  "UNSAFE",
  "UNSAFE_PATH",
  "PATH_TRAVERSAL",
  "SYMLINK",
  "SUBMODULE",
  "EXECUTABLE_BINARY",
]);

const ALWAYS_WITHHELD_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)\.env(?:\.[^/]+)?$/iu,
  /(?:^|\/)id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/iu,
  /\.(?:pem|key|p12|pfx|jks|keystore)$/iu,
  /(?:^|\/)(?:credentials|secrets)\.(?:json|ya?ml|toml|txt|ini)$/iu,
];

function parseReasonCodes(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

function isAlwaysWithheldEntry(
  normalizedPathOrNull: string | null,
  originalPath: string,
  reasonCodes: readonly string[],
): boolean {
  if (reasonCodes.some((code) => ALWAYS_WITHHELD_REASON_MARKERS.has(code.toUpperCase()))) {
    return true;
  }
  const pathToCheck = normalizedPathOrNull ?? originalPath;
  if (ALWAYS_WITHHELD_PATH_PATTERNS.some((pattern) => pattern.test(pathToCheck))) {
    return true;
  }
  return detectAlwaysWithheldSensitiveClasses(pathToCheck).length > 0;
}

function isRestrictedTechnicalReasonCodes(reasonCodes: readonly string[]): boolean {
  return reasonCodes.some((code) => RESTRICTED_TECHNICAL_REASON_MARKERS.has(code.toUpperCase()));
}

function classifyEntryDisposition(
  entryKind: string,
  disposition: string,
  normalizedPathOrNull: string | null,
  originalPath: string,
  reasonCodes: readonly string[],
  hasUtf8Document: boolean,
): M06RetainedSourceEntrySummaryV1["disposition"] {
  if (isAlwaysWithheldEntry(normalizedPathOrNull, originalPath, reasonCodes)) {
    return "WITHHELD_METADATA_ONLY";
  }
  if (
    entryKind !== "file" ||
    disposition === "QUARANTINED" ||
    disposition === "REJECTED" ||
    reasonCodes.some((code) => UNSAFE_REASON_MARKERS.has(code.toUpperCase()))
  ) {
    return "UNSAFE_METADATA_ONLY";
  }
  if (reasonCodes.some((code) => OVERSIZED_REASON_MARKERS.has(code.toUpperCase()))) {
    return "OVERSIZED_METADATA_ONLY";
  }
  if (reasonCodes.some((code) => BINARY_REASON_MARKERS.has(code.toUpperCase()))) {
    return "BINARY_METADATA_ONLY";
  }
  if (disposition === "SKIPPED") {
    return "EXCLUDED_METADATA_ONLY";
  }
  if ((disposition === "ACQUIRED" || disposition === "SELECTED") && hasUtf8Document) {
    return "RETAINED_TEXT";
  }
  return "BINARY_METADATA_ONLY";
}

export interface SignedSourceCursorPayloadV1 {
  readonly kind: "DOCUMENT" | "EVIDENCE";
  readonly snapshotId: string;
  readonly documentId: string;
  readonly evidenceItemIdOrNull: string | null;
  readonly startByte: number;
  readonly endByte: number;
}

function deriveCursorKey(secret: Uint8Array | string): Buffer {
  return createHash("sha256").update("m06-source-cursor-v1:", "utf8").update(secret).digest();
}

export function signSourceCursor(
  payload: SignedSourceCursorPayloadV1,
  secret: Uint8Array | string,
): string {
  const encodedPayload = Buffer.from(canonicalJsonM03(payload), "utf8").toString("base64url");
  const mac = createHmac("sha256", deriveCursorKey(secret))
    .update(encodedPayload, "utf8")
    .digest("base64url");
  return `v1.${encodedPayload}.${mac}`;
}

export function verifySourceCursor(
  cursor: string,
  expectedKind: "DOCUMENT" | "EVIDENCE",
  expectedSnapshotId: string,
  expectedDocumentId: string,
  expectedEvidenceItemIdOrNull: string | null,
  minStartByte: number,
  maxEndByte: number,
  secret: Uint8Array | string,
): SignedSourceCursorPayloadV1 | null {
  const parts = cursor.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  const encodedPayload = parts[1];
  const presentedMac = parts[2];
  if (
    encodedPayload === undefined ||
    presentedMac === undefined ||
    encodedPayload.length === 0 ||
    presentedMac.length === 0
  ) {
    return null;
  }
  const expectedMac = createHmac("sha256", deriveCursorKey(secret))
    .update(encodedPayload, "utf8")
    .digest("base64url");
  const left = Buffer.from(presentedMac, "utf8");
  const right = Buffer.from(expectedMac, "utf8");
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return null;
  }
  try {
    const rawJson = utf8Decoder.decode(Buffer.from(encodedPayload, "base64url"));
    const parsed: unknown = JSON.parse(rawJson);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (
      (obj.kind !== "DOCUMENT" && obj.kind !== "EVIDENCE") ||
      typeof obj.snapshotId !== "string" ||
      typeof obj.documentId !== "string" ||
      (obj.evidenceItemIdOrNull !== null && typeof obj.evidenceItemIdOrNull !== "string") ||
      typeof obj.startByte !== "number" ||
      typeof obj.endByte !== "number" ||
      !Number.isInteger(obj.startByte) ||
      !Number.isInteger(obj.endByte)
    ) {
      return null;
    }
    if (
      obj.kind !== expectedKind ||
      obj.snapshotId !== expectedSnapshotId ||
      obj.documentId !== expectedDocumentId ||
      obj.evidenceItemIdOrNull !== expectedEvidenceItemIdOrNull ||
      obj.startByte < minStartByte ||
      obj.startByte > maxEndByte ||
      obj.endByte < obj.startByte ||
      obj.endByte > maxEndByte
    ) {
      return null;
    }
    return {
      kind: obj.kind,
      snapshotId: obj.snapshotId,
      documentId: obj.documentId,
      evidenceItemIdOrNull: obj.evidenceItemIdOrNull,
      startByte: obj.startByte,
      endByte: obj.endByte,
    };
  } catch {
    return null;
  }
}

function sliceUtf8BoundedWindow(
  bytes: Uint8Array,
  startByte: number,
  limitEndByte: number,
): {
  readonly startByte: number;
  readonly endByte: number;
  readonly lineCount: number;
  readonly text: string;
} {
  const safeStart = Math.max(0, Math.min(startByte, bytes.byteLength));
  const maxByteEnd = Math.min(
    bytes.byteLength,
    limitEndByte,
    safeStart + M06_LIMITS.maxSourceExcerptBytes,
  );
  // Adjust end backward so we never split a multi-byte UTF-8 sequence.
  let adjustedEnd = maxByteEnd;
  if (adjustedEnd < bytes.byteLength) {
    while (adjustedEnd > safeStart && ((bytes[adjustedEnd] ?? 0) & 0xc0) === 0x80) {
      adjustedEnd -= 1;
    }
  }
  // Adjust start forward if needed so it starts on a UTF-8 lead byte.
  let adjustedStart = safeStart;
  while (adjustedStart < adjustedEnd && ((bytes[adjustedStart] ?? 0) & 0xc0) === 0x80) {
    adjustedStart += 1;
  }

  let candidateText = utf8Decoder.decode(bytes.subarray(adjustedStart, adjustedEnd));
  const lines = candidateText.split(/\r?\n/u);
  if (lines.length > M06_LIMITS.maxSourceExcerptLines) {
    // Bound to exact maxSourceExcerptLines lines preserving exact byte boundary.
    let newlineCount = 0;
    let byteCursor = adjustedStart;
    while (byteCursor < adjustedEnd) {
      if (bytes[byteCursor] === 0x0a) {
        newlineCount += 1;
        if (newlineCount >= M06_LIMITS.maxSourceExcerptLines) {
          byteCursor += 1;
          break;
        }
      }
      byteCursor += 1;
    }
    adjustedEnd = byteCursor;
    candidateText = utf8Decoder.decode(bytes.subarray(adjustedStart, adjustedEnd));
  }
  const actualLines = candidateText.length === 0 ? 0 : candidateText.split(/\r?\n/u).length;
  return {
    startByte: adjustedStart,
    endByte: adjustedEnd,
    lineCount: Math.min(actualLines, M06_LIMITS.maxSourceExcerptLines),
    text: candidateText,
  };
}

function byteRangeForLineRange(
  bytes: Uint8Array,
  startLine: number,
  endLine: number,
): { readonly startByte: number; readonly endByte: number } {
  let currentLine = 1;
  let rangeStart = 0;
  let foundStart = startLine <= 1;
  let rangeEnd = bytes.byteLength;
  for (let index = 0; index < bytes.byteLength; index += 1) {
    if (bytes[index] === 0x0a) {
      if (currentLine === endLine) {
        rangeEnd = index + 1;
        break;
      }
      currentLine += 1;
      if (!foundStart && currentLine === startLine) {
        rangeStart = index + 1;
        foundStart = true;
      }
    }
  }
  if (!foundStart) {
    return { startByte: bytes.byteLength, endByte: bytes.byteLength };
  }
  return { startByte: rangeStart, endByte: Math.max(rangeStart, rangeEnd) };
}

export interface PostgresM06SourceEvidenceOptionsV1 {
  readonly apiPool: Pool;
  readonly objectStorage: ObjectStorage;
  readonly cursorHmacSecret: Uint8Array | string;
  readonly transactionPort: M06TransactionPortV1;
  readonly auditStore: M06AuditStorePortV1;
  readonly authorityOptions?: M06ApiAuthorityOptionsV1;
}

export class PostgresM06SourceEvidenceAdapterV1 implements SourceEvidenceReadPortV1 {
  public constructor(private readonly options: PostgresM06SourceEvidenceOptionsV1) {
    if (
      (typeof options.cursorHmacSecret === "string" && options.cursorHmacSecret.length === 0) ||
      (typeof options.cursorHmacSecret !== "string" && options.cursorHmacSecret.byteLength === 0)
    ) {
      throw new Error("cursorHmacSecret must be non-empty");
    }
  }

  private get predecessorSchemaSql(): string {
    return quoteSqlSchemaIdentifier(this.options.authorityOptions?.predecessorSchema ?? "public");
  }

  private async verifyAndLoadObjectBytes(
    contentFingerprint: string,
    expectedByteLength?: number,
  ): Promise<{ readonly bytes: Uint8Array; readonly text: string } | null> {
    const key = objectKeyForFingerprint(contentFingerprint);
    let stored;
    try {
      stored = await this.options.objectStorage.get(key);
    } catch {
      return null;
    }
    if (stored === undefined) return null;
    if (
      stored.key !== key ||
      stored.sha256 !== contentFingerprint ||
      sha256Hex(stored.bytes) !== contentFingerprint
    ) {
      return null;
    }
    if (expectedByteLength !== undefined && stored.bytes.byteLength !== expectedByteLength) {
      return null;
    }
    try {
      const text = utf8Decoder.decode(stored.bytes);
      return { bytes: stored.bytes, text };
    } catch {
      return null;
    }
  }

  private async appendEvidenceAccessAudit(input: {
    readonly ctx: M06SourceReadContextV1;
    readonly accessKind:
      "RETAINED_DOCUMENT" | "ORDINARY_EVIDENCE" | "RESTRICTED_TECHNICAL_EVIDENCE";
    readonly documentIdOrNull: string | null;
    readonly evidenceItemIdOrNull: string | null;
    readonly contentFingerprint: string;
    readonly byteLength: number;
    readonly subjectId: string;
  }): Promise<boolean> {
    try {
      await this.options.transactionPort.withSerializableTransaction(async (tx) => {
        const heads = await this.options.auditStore.lockHeadsInOrder(tx, [
          { scopeKind: "RESOURCE", scopeId: input.ctx.resourceIdentityId },
        ]);
        const head = heads[0];
        if (head === undefined) {
          throw new M06PersistenceError("AUDIT_UNAVAILABLE", "RESOURCE audit chain head missing");
        }
        const preimage = {
          scopeKind: "RESOURCE" as const,
          scopeId: input.ctx.resourceIdentityId,
          sequence: head.lastSequence + 1,
          priorEventFingerprint: head.lastEventFingerprintOrNull,
          eventType: "RESTRICTED_EVIDENCE_ACCESSED" as const,
          actorPrincipalIdOrSystem: input.ctx.principal.principalId,
          sessionIdOrNull: input.ctx.principal.sessionId,
          requestId: input.ctx.requestId,
          subjectType: "SOURCE_EVIDENCE" as const,
          subjectId: input.subjectId,
          occurredAt: tx.dbNowIso,
          safeMetadata: {
            reviewId: input.ctx.reviewId,
            resourceIdentityId: input.ctx.resourceIdentityId,
            sourceSnapshotId: input.ctx.sourceSnapshotId,
            accessKind: input.accessKind,
            documentIdOrNull: input.documentIdOrNull,
            evidenceItemIdOrNull: input.evidenceItemIdOrNull,
            contentFingerprint: input.contentFingerprint,
            byteLength: input.byteLength,
          },
        };
        const eventId = computeAuditEventId(preimage);
        const withId = { ...preimage, eventId };
        const recordFingerprint = computeAuditEventRecordFingerprint(withId);
        const event: AuditEventV1 = AuditEventV1Schema.parse({ ...withId, recordFingerprint });
        const nextHead: AuditChainHeadV1 = {
          scopeKind: "RESOURCE",
          scopeId: input.ctx.resourceIdentityId,
          lastSequence: event.sequence,
          lastEventIdOrNull: event.eventId,
          lastEventFingerprintOrNull: event.recordFingerprint,
        };
        await this.options.auditStore.appendEvents(tx, [event], [nextHead]);
      });
      return true;
    } catch {
      return false;
    }
  }

  public async listRetainedEntries(ctx: M06SourceReadContextV1): Promise<M06SourceEntriesResultV1> {
    const canSeeSummary =
      ctx.capabilities.has("EVIDENCE_SUMMARY_READ") ||
      ctx.capabilities.has("SOURCE_TEXT_READ") ||
      ctx.capabilities.has("RESTRICTED_EVIDENCE_READ");
    if (!ctx.capabilities.has("REVIEW_READ") || !canSeeSummary) {
      return { kind: "UNAUTHORIZED" };
    }
    if (
      !ctx.capabilities.has("SOURCE_TEXT_READ") &&
      !ctx.capabilities.has("RESTRICTED_EVIDENCE_READ") &&
      ctx.reviewState !== "APPROVED"
    ) {
      return { kind: "UNAUTHORIZED" };
    }

    try {
      return await withM06ApiReadClient(
        this.options.apiPool,
        this.options.authorityOptions,
        async (client) => {
          const schemaSql = this.predecessorSchemaSql;
          const snapRes = await client.query<{ id: string }>(
            `SELECT id FROM ${schemaSql}.source_snapshots
              WHERE id = $1 AND immutable_revision = $2`,
            [ctx.sourceSnapshotId, ctx.sourceRevision],
          );
          if (snapRes.rowCount !== 1) {
            return { kind: "NOT_FOUND" as const };
          }

          const rows = (
            await client.query<{
              id: string;
              original_path: string;
              normalized_path: string | null;
              entry_kind: string;
              byte_length: string;
              disposition: string;
              reason_codes: unknown;
              content_fingerprint: string | null;
              document_id: string | null;
              document_type: string | null;
              encoding: string | null;
              document_fingerprint: string | null;
            }>(
              `SELECT e.id, e.original_path, e.normalized_path, e.entry_kind,
                      e.byte_length::text, e.disposition, e.reason_codes, e.content_fingerprint,
                      d.id AS document_id, d.document_type, d.encoding,
                      d.content_fingerprint AS document_fingerprint
                 FROM ${schemaSql}.m01_source_entries e
                 LEFT JOIN ${schemaSql}.m01_source_documents d
                   ON d.source_entry_id = e.id AND d.source_snapshot_id = e.source_snapshot_id
                WHERE e.source_snapshot_id = $1
                ORDER BY e.id COLLATE "C"`,
              [ctx.sourceSnapshotId],
            )
          ).rows;

          const entries: M06RetainedSourceEntrySummaryV1[] = rows.map((row) => {
            const reasonCodes = parseReasonCodes(row.reason_codes);
            const hasUtf8Doc =
              row.document_id !== null &&
              row.document_type === "UTF8_TEXT" &&
              row.encoding?.toLowerCase() === "utf-8";
            const classified = classifyEntryDisposition(
              row.entry_kind,
              row.disposition,
              row.normalized_path,
              row.original_path,
              reasonCodes,
              hasUtf8Doc,
            );
            const isWithheld = classified === "WITHHELD_METADATA_ONLY";
            const isRedacted = isWithheld || row.normalized_path === null;
            const readable =
              classified === "RETAINED_TEXT" &&
              (ctx.capabilities.has("SOURCE_TEXT_READ") ||
                ctx.capabilities.has("RESTRICTED_EVIDENCE_READ"));
            const safeWarnings = reasonCodes.filter(
              (code) => !ALWAYS_WITHHELD_REASON_MARKERS.has(code.toUpperCase()),
            );

            return {
              sourceEntryId: row.id,
              sourceDocumentIdOrNull: isWithheld ? null : row.document_id,
              normalizedPathOrRedacted: isWithheld
                ? "[REDACTED_SENSITIVE_PATH]"
                : (row.normalized_path ?? "[UNSAFE_PATH_REDACTED]"),
              disposition: classified,
              byteLength: parsePgSafeBigInt(row.byte_length),
              contentFingerprintOrNull: isWithheld
                ? null
                : (row.document_fingerprint ?? row.content_fingerprint),
              readable,
              redacted: isRedacted,
              warnings: safeWarnings,
            };
          });

          return {
            kind: "OK" as const,
            sourceSnapshotId: ctx.sourceSnapshotId,
            sourceRevision: ctx.sourceRevision,
            entries,
          };
        },
      );
    } catch {
      return { kind: "UNAVAILABLE" };
    }
  }

  public async readRetainedDocument(
    ctx: M06SourceReadContextV1,
    documentId: string,
    cursorOrNull: string | null,
  ): Promise<M06SourceDocumentWindowResultV1> {
    if (
      !ctx.capabilities.has("SOURCE_TEXT_READ") &&
      !ctx.capabilities.has("RESTRICTED_EVIDENCE_READ")
    ) {
      return { kind: "UNAUTHORIZED" };
    }

    let docRow:
      | {
          document_id: string;
          source_entry_id: string;
          document_type: string;
          encoding: string;
          doc_fingerprint: string;
          original_path: string;
          normalized_path: string | null;
          entry_kind: string;
          byte_length: string;
          disposition: string;
          reason_codes: unknown;
          entry_fingerprint: string | null;
        }
      | undefined;

    try {
      const lookup = await withM06ApiReadClient(
        this.options.apiPool,
        this.options.authorityOptions,
        async (client) => {
          const schemaSql = this.predecessorSchemaSql;
          const snap = await client.query<{ id: string }>(
            `SELECT id FROM ${schemaSql}.source_snapshots
              WHERE id = $1 AND immutable_revision = $2`,
            [ctx.sourceSnapshotId, ctx.sourceRevision],
          );
          if (snap.rowCount !== 1) return { snapshotFound: false as const };
          const res = await client.query<NonNullable<typeof docRow>>(
            `SELECT d.id AS document_id, d.source_entry_id, d.document_type, d.encoding,
                    d.content_fingerprint AS doc_fingerprint,
                    e.original_path, e.normalized_path, e.entry_kind,
                    e.byte_length::text, e.disposition, e.reason_codes,
                    e.content_fingerprint AS entry_fingerprint
               FROM ${schemaSql}.m01_source_documents d
               JOIN ${schemaSql}.m01_source_entries e
                 ON e.id = d.source_entry_id AND e.source_snapshot_id = d.source_snapshot_id
              WHERE d.id = $1 AND d.source_snapshot_id = $2`,
            [documentId, ctx.sourceSnapshotId],
          );
          return { snapshotFound: true as const, row: res.rows[0] };
        },
      );
      if (!lookup.snapshotFound || lookup.row === undefined) {
        return { kind: "NOT_FOUND" };
      }
      docRow = lookup.row;
    } catch {
      return { kind: "UNAVAILABLE" };
    }

    const reasonCodes = parseReasonCodes(docRow.reason_codes);
    const hasUtf8Doc =
      docRow.document_type === "UTF8_TEXT" && docRow.encoding.toLowerCase() === "utf-8";
    const classified = classifyEntryDisposition(
      docRow.entry_kind,
      docRow.disposition,
      docRow.normalized_path,
      docRow.original_path,
      reasonCodes,
      hasUtf8Doc,
    );
    if (classified === "WITHHELD_METADATA_ONLY") {
      return { kind: "WITHHELD" };
    }
    if (classified !== "RETAINED_TEXT" || docRow.entry_fingerprint !== docRow.doc_fingerprint) {
      return { kind: "SOURCE_BYTES_UNAVAILABLE" };
    }

    const expectedByteLength = parsePgSafeBigInt(docRow.byte_length);
    const verified = await this.verifyAndLoadObjectBytes(
      docRow.doc_fingerprint,
      expectedByteLength,
    );
    if (verified === null) {
      return { kind: "SOURCE_BYTES_UNAVAILABLE" };
    }

    if (detectAlwaysWithheldSensitiveClasses(verified.text).length > 0) {
      return { kind: "WITHHELD" };
    }

    const isRestrictedTechnical = isRestrictedTechnicalReasonCodes(reasonCodes);
    if (isRestrictedTechnical && !ctx.capabilities.has("RESTRICTED_EVIDENCE_READ")) {
      return { kind: "REDACTED_RESTRICTED_TECHNICAL" };
    }

    let startByte = 0;
    if (cursorOrNull !== null) {
      const parsedCursor = verifySourceCursor(
        cursorOrNull,
        "DOCUMENT",
        ctx.sourceSnapshotId,
        documentId,
        null,
        0,
        verified.bytes.byteLength,
        this.options.cursorHmacSecret,
      );
      if (parsedCursor === null) {
        return { kind: "CURSOR_INVALID" };
      }
      startByte = parsedCursor.startByte;
    }

    const window = sliceUtf8BoundedWindow(verified.bytes, startByte, verified.bytes.byteLength);
    const nextCursorOrNull =
      window.endByte < verified.bytes.byteLength
        ? signSourceCursor(
            {
              kind: "DOCUMENT",
              snapshotId: ctx.sourceSnapshotId,
              documentId,
              evidenceItemIdOrNull: null,
              startByte: window.endByte,
              endByte: Math.min(
                verified.bytes.byteLength,
                window.endByte + M06_LIMITS.maxSourceExcerptBytes,
              ),
            },
            this.options.cursorHmacSecret,
          )
        : null;

    const audited = await this.appendEvidenceAccessAudit({
      ctx,
      accessKind: isRestrictedTechnical ? "RESTRICTED_TECHNICAL_EVIDENCE" : "RETAINED_DOCUMENT",
      documentIdOrNull: documentId,
      evidenceItemIdOrNull: null,
      contentFingerprint: docRow.doc_fingerprint,
      byteLength: window.endByte - window.startByte,
      subjectId: documentId,
    });
    if (!audited) {
      return { kind: "AUDIT_UNAVAILABLE" };
    }

    return {
      kind: "OK",
      sourceSnapshotId: ctx.sourceSnapshotId,
      sourceRevision: ctx.sourceRevision,
      documentId,
      contentFingerprint: docRow.doc_fingerprint,
      startByte: window.startByte,
      endByte: window.endByte,
      totalBytes: verified.bytes.byteLength,
      lineCount: window.lineCount,
      text: window.text,
      nextCursorOrNull,
    };
  }

  public async readEvidenceLocator(
    ctx: M06SourceReadContextV1,
    evidenceItemId: string,
    cursorOrNull: string | null,
  ): Promise<M06EvidenceLocatorReadResultV1> {
    const hasSummary = ctx.capabilities.has("EVIDENCE_SUMMARY_READ");
    const hasOrdinaryText = ctx.capabilities.has("SOURCE_TEXT_READ");
    const hasRestrictedText = ctx.capabilities.has("RESTRICTED_EVIDENCE_READ");
    if (!hasSummary && !hasOrdinaryText && !hasRestrictedText) {
      return { kind: "UNAUTHORIZED" };
    }
    if (!hasOrdinaryText && !hasRestrictedText && ctx.reviewState !== "APPROVED") {
      return { kind: "UNAUTHORIZED" };
    }

    let evidence: EvidenceItemV1;
    let entryRow:
      | {
          original_path: string;
          normalized_path: string | null;
          entry_kind: string;
          byte_length: string;
          disposition: string;
          reason_codes: unknown;
          entry_fingerprint: string | null;
          doc_type: string | null;
          doc_encoding: string | null;
          doc_fingerprint: string | null;
        }
      | undefined;

    try {
      const lookup = await withM06ApiReadClient(
        this.options.apiPool,
        this.options.authorityOptions,
        async (client) => {
          const schemaSql = this.predecessorSchemaSql;
          const snap = await client.query<{ id: string }>(
            `SELECT id FROM ${schemaSql}.source_snapshots
              WHERE id = $1 AND immutable_revision = $2`,
            [ctx.sourceSnapshotId, ctx.sourceRevision],
          );
          if (snap.rowCount !== 1) return { found: false as const };
          const evRes = await client.query<{ canonical_payload: Buffer }>(
            `SELECT canonical_payload
               FROM ${schemaSql}.m04_evidence_items
              WHERE id = $1
                AND source_snapshot_id = $2
                AND source_revision = $3`,
            [evidenceItemId, ctx.sourceSnapshotId, ctx.sourceRevision],
          );
          const evRow = evRes.rows[0];
          if (evRow === undefined) return { found: false as const };
          const decodedText = utf8Decoder.decode(evRow.canonical_payload);
          const parsedEv = EvidenceItemV1Schema.safeParse(JSON.parse(decodedText));
          if (!parsedEv.success || canonicalJsonM03(parsedEv.data) !== decodedText) {
            throw new M06PersistenceError(
              "PERSISTENCE_INTEGRITY_FAILED",
              "Stored m04_evidence_items payload failed validation",
            );
          }

          let backing: typeof entryRow;
          if (
            parsedEv.data.sourceDocumentIdOrNull !== null &&
            parsedEv.data.sourceEntryIdOrNull !== null
          ) {
            const docRes = await client.query<NonNullable<typeof entryRow>>(
              `SELECT e.original_path, e.normalized_path, e.entry_kind,
                      e.byte_length::text, e.disposition, e.reason_codes,
                      e.content_fingerprint AS entry_fingerprint,
                      d.document_type AS doc_type, d.encoding AS doc_encoding,
                      d.content_fingerprint AS doc_fingerprint
                 FROM ${schemaSql}.m01_source_entries e
                 JOIN ${schemaSql}.m01_source_documents d
                   ON d.source_entry_id = e.id AND d.source_snapshot_id = e.source_snapshot_id
                WHERE e.id = $1 AND d.id = $2 AND e.source_snapshot_id = $3`,
              [
                parsedEv.data.sourceEntryIdOrNull,
                parsedEv.data.sourceDocumentIdOrNull,
                ctx.sourceSnapshotId,
              ],
            );
            backing = docRes.rows[0];
          }
          return { found: true as const, evidence: parsedEv.data, backing };
        },
      );
      if (!lookup.found) {
        return { kind: "NOT_FOUND" };
      }
      evidence = lookup.evidence;
      entryRow = lookup.backing;
    } catch {
      return { kind: "UNAVAILABLE" };
    }

    const reasonCodes = entryRow === undefined ? [] : parseReasonCodes(entryRow.reason_codes);
    const locatorIsSensitive = evidence.locatorOrNull?.type === "SENSITIVE_LOCATOR";
    const entryAlwaysWithheld =
      entryRow !== undefined &&
      isAlwaysWithheldEntry(entryRow.normalized_path, entryRow.original_path, reasonCodes);
    const excerptAlwaysWithheld =
      evidence.excerptOrNull !== null &&
      detectAlwaysWithheldSensitiveClasses(evidence.excerptOrNull).length > 0;

    let verifiedObject: { readonly bytes: Uint8Array; readonly text: string } | null = null;
    let objectBytesAlwaysWithheld = false;
    if (evidence.sourceDocumentIdOrNull !== null && entryRow !== undefined) {
      if (
        entryRow.doc_fingerprint === evidence.contentFingerprint &&
        entryRow.entry_fingerprint === evidence.contentFingerprint &&
        entryRow.doc_type === "UTF8_TEXT" &&
        entryRow.doc_encoding?.toLowerCase() === "utf-8"
      ) {
        verifiedObject = await this.verifyAndLoadObjectBytes(
          evidence.contentFingerprint,
          parsePgSafeBigInt(entryRow.byte_length),
        );
        if (
          verifiedObject !== null &&
          detectAlwaysWithheldSensitiveClasses(verifiedObject.text).length > 0
        ) {
          objectBytesAlwaysWithheld = true;
        }
      }
    }

    const isAlwaysWithheld =
      entryAlwaysWithheld || excerptAlwaysWithheld || objectBytesAlwaysWithheld;
    const isRestrictedTechnical =
      !isAlwaysWithheld && (locatorIsSensitive || isRestrictedTechnicalReasonCodes(reasonCodes));

    // Tier 1: Summary-only callers NEVER receive raw text.
    if (!hasOrdinaryText && !hasRestrictedText) {
      const visibilityState = isAlwaysWithheld
        ? "WITHHELD"
        : isRestrictedTechnical
          ? "RESTRICTED_TECHNICAL"
          : evidence.sourceDocumentIdOrNull !== null && verifiedObject === null
            ? "UNAVAILABLE"
            : "ORDINARY";
      return {
        kind: "SUMMARY_ONLY",
        evidenceItemId: evidence.id,
        evidenceType: evidence.evidenceType,
        contentFingerprint: evidence.contentFingerprint,
        locatorTypeOrRedacted:
          isAlwaysWithheld || locatorIsSensitive
            ? "REDACTED"
            : (evidence.locatorOrNull?.type ?? "NONE"),
        visibilityState,
        redacted: isAlwaysWithheld || isRestrictedTechnical,
      };
    }

    // Tier 2: Always-withheld classes are WITHHELD for EVERY role including ADMIN.
    if (isAlwaysWithheld) {
      return { kind: "WITHHELD" };
    }

    // Metadata / absence evidence has no source document window; return safe summary only.
    if (evidence.sourceDocumentIdOrNull === null) {
      return {
        kind: "SUMMARY_ONLY",
        evidenceItemId: evidence.id,
        evidenceType: evidence.evidenceType,
        contentFingerprint: evidence.contentFingerprint,
        locatorTypeOrRedacted: evidence.locatorOrNull?.type ?? "NONE",
        visibilityState: "ORDINARY",
        redacted: false,
      };
    }

    // Tier 3: Non-secret restricted technical text requires RESTRICTED_EVIDENCE_READ.
    if (isRestrictedTechnical && !hasRestrictedText) {
      return { kind: "REDACTED_RESTRICTED_TECHNICAL" };
    }
    if (!isRestrictedTechnical && !hasOrdinaryText) {
      return { kind: "UNAUTHORIZED" };
    }

    if (entryRow === undefined || verifiedObject === null) {
      return { kind: "SOURCE_BYTES_UNAVAILABLE" };
    }

    // Determine initial locator byte bounds.
    let windowStart = 0;
    let windowLimitEnd = verifiedObject.bytes.byteLength;
    const locator = evidence.locatorOrNull;
    if (locator !== null) {
      if (locator.type === "BYTE_RANGE") {
        windowStart = Math.min(locator.startByte, verifiedObject.bytes.byteLength);
        windowLimitEnd = Math.min(locator.endByteExclusive, verifiedObject.bytes.byteLength);
      } else if (locator.type === "LINE_RANGE") {
        const range = byteRangeForLineRange(
          verifiedObject.bytes,
          locator.startLine,
          locator.endLine,
        );
        windowStart = range.startByte;
        windowLimitEnd = range.endByte;
      } else if (locator.type === "SENSITIVE_LOCATOR") {
        if (locator.originalType === "BYTE_RANGE") {
          windowStart = Math.min(locator.startByte, verifiedObject.bytes.byteLength);
          windowLimitEnd = Math.min(locator.endByteExclusive, verifiedObject.bytes.byteLength);
        } else if (locator.originalType === "LINE_RANGE") {
          const range = byteRangeForLineRange(
            verifiedObject.bytes,
            locator.startLine,
            locator.endLine,
          );
          windowStart = range.startByte;
          windowLimitEnd = range.endByte;
        }
      }
    }

    const locatorStartByte = windowStart;
    const locatorLimitEnd = windowLimitEnd;
    const docId = evidence.sourceDocumentIdOrNull;
    if (cursorOrNull !== null) {
      const parsedCursor = verifySourceCursor(
        cursorOrNull,
        "EVIDENCE",
        ctx.sourceSnapshotId,
        docId,
        evidence.id,
        locatorStartByte,
        locatorLimitEnd,
        this.options.cursorHmacSecret,
      );
      if (parsedCursor === null) {
        return { kind: "CURSOR_INVALID" };
      }
      windowStart = parsedCursor.startByte;
    }

    const window = sliceUtf8BoundedWindow(verifiedObject.bytes, windowStart, locatorLimitEnd);
    const nextCursorOrNull =
      window.endByte < locatorLimitEnd
        ? signSourceCursor(
            {
              kind: "EVIDENCE",
              snapshotId: ctx.sourceSnapshotId,
              documentId: docId,
              evidenceItemIdOrNull: evidence.id,
              startByte: window.endByte,
              endByte: Math.min(locatorLimitEnd, window.endByte + M06_LIMITS.maxSourceExcerptBytes),
            },
            this.options.cursorHmacSecret,
          )
        : null;

    const audited = await this.appendEvidenceAccessAudit({
      ctx,
      accessKind: isRestrictedTechnical ? "RESTRICTED_TECHNICAL_EVIDENCE" : "ORDINARY_EVIDENCE",
      documentIdOrNull: docId,
      evidenceItemIdOrNull: evidence.id,
      contentFingerprint: evidence.contentFingerprint,
      byteLength: window.endByte - window.startByte,
      subjectId: evidence.id,
    });
    if (!audited) {
      return { kind: "AUDIT_UNAVAILABLE" };
    }

    return {
      kind: isRestrictedTechnical ? "RESTRICTED_TECHNICAL_TEXT" : "ORDINARY_TEXT",
      evidenceItemId: evidence.id,
      evidenceType: evidence.evidenceType,
      contentFingerprint: evidence.contentFingerprint,
      locatorTypeOrRedacted: locatorIsSensitive
        ? "SENSITIVE_LOCATOR"
        : (evidence.locatorOrNull?.type ?? "NONE"),
      startByte: window.startByte,
      endByte: window.endByte,
      lineCount: window.lineCount,
      text: window.text,
      nextCursorOrNull,
    };
  }

  public async checkEvidenceBytesAvailability(
    sourceSnapshotId: string,
    sourceRevision: string,
    evidenceItems: readonly EvidenceItemV1[],
  ): Promise<M06EvidenceAvailabilityResultV1> {
    const docItems = evidenceItems.filter(
      (item) => item.sourceDocumentIdOrNull !== null && item.sourceEntryIdOrNull !== null,
    );
    if (docItems.length === 0) {
      return { unavailableEvidenceItemIds: [], unavailableDocumentIds: [] };
    }

    const unavailableEvidence = new Set<string>();
    const unavailableDocuments = new Set<string>();

    const docMetadataById = new Map<
      string,
      {
        readonly sourceEntryId: string;
        readonly contentFingerprint: string;
        readonly byteLength: number;
      }
    >();

    try {
      await withM06ApiReadClient(
        this.options.apiPool,
        this.options.authorityOptions,
        async (client) => {
          const schemaSql = this.predecessorSchemaSql;
          const snap = await client.query<{ id: string }>(
            `SELECT id FROM ${schemaSql}.source_snapshots
              WHERE id = $1 AND immutable_revision = $2`,
            [sourceSnapshotId, sourceRevision],
          );
          if (snap.rowCount !== 1) return;

          const docIds = [
            ...new Set(
              docItems
                .map((item) => item.sourceDocumentIdOrNull)
                .filter((id): id is string => id !== null),
            ),
          ];
          const res = await client.query<{
            id: string;
            source_entry_id: string;
            content_fingerprint: string;
            byte_length: string;
            entry_fingerprint: string | null;
          }>(
            `SELECT d.id, d.source_entry_id, d.content_fingerprint,
                    e.byte_length::text, e.content_fingerprint AS entry_fingerprint
               FROM ${schemaSql}.m01_source_documents d
               JOIN ${schemaSql}.m01_source_entries e
                 ON e.id = d.source_entry_id AND e.source_snapshot_id = d.source_snapshot_id
              WHERE d.source_snapshot_id = $1
                AND d.id = ANY($2::text[])
                AND d.document_type = 'UTF8_TEXT'
                AND lower(d.encoding) = 'utf-8'`,
            [sourceSnapshotId, docIds],
          );
          for (const row of res.rows) {
            if (row.entry_fingerprint === row.content_fingerprint) {
              docMetadataById.set(row.id, {
                sourceEntryId: row.source_entry_id,
                contentFingerprint: row.content_fingerprint,
                byteLength: parsePgSafeBigInt(row.byte_length),
              });
            }
          }
        },
      );
    } catch {
      for (const item of docItems) {
        unavailableEvidence.add(item.id);
        if (item.sourceDocumentIdOrNull !== null) {
          unavailableDocuments.add(item.sourceDocumentIdOrNull);
        }
      }
      return {
        unavailableEvidenceItemIds: [...unavailableEvidence].sort(compareUnsignedUtf8),
        unavailableDocumentIds: [...unavailableDocuments].sort(compareUnsignedUtf8),
      };
    }

    const verifiedCache = new Map<string, boolean>();
    for (const item of docItems) {
      const docId = item.sourceDocumentIdOrNull;
      const entryId = item.sourceEntryIdOrNull;
      if (docId === null || entryId === null) continue;
      const meta = docMetadataById.get(docId);
      if (meta?.sourceEntryId !== entryId || meta.contentFingerprint !== item.contentFingerprint) {
        unavailableEvidence.add(item.id);
        unavailableDocuments.add(docId);
        continue;
      }
      const cacheKey = `${docId}:${meta.contentFingerprint}`;
      let ok = verifiedCache.get(cacheKey);
      if (ok === undefined) {
        const verified = await this.verifyAndLoadObjectBytes(
          meta.contentFingerprint,
          meta.byteLength,
        );
        ok = verified !== null;
        verifiedCache.set(cacheKey, ok);
      }
      if (!ok) {
        unavailableEvidence.add(item.id);
        unavailableDocuments.add(docId);
      }
    }

    return {
      unavailableEvidenceItemIds: [...unavailableEvidence].sort(compareUnsignedUtf8),
      unavailableDocumentIds: [...unavailableDocuments].sort(compareUnsignedUtf8),
    };
  }
}
