import {
  AuditChainHeadV1Schema,
  AuditEventV1Schema,
  compareUnsignedUtf8,
  computeAuditEventId,
  computeAuditEventRecordFingerprint,
  detectDisallowedNoteContent,
  hasDisallowedControlOrBidiChars,
  M06_AUDIT_EVENT_TYPES,
  M06_GLOBAL_AUTH_SCOPE_ID,
  M06AuditEventTypeSchema,
  M06AuditSafeMetadataSchemas,
  M06AuditScopeKindSchema,
  M06PredecessorIdSchema,
  M06PrincipalIdSchema,
  type AuditChainHeadV1,
  type AuditEventV1,
  type DistributiveOmit,
  type M06ActorOrSystem,
  type M06AuditEventType,
  type M06AuditSafeMetadataByEventType,
  type M06AuditScopeKeyV1,
  type M06AuditScopeKind,
  type M06AuditStorePortV1,
  type M06AuditSubjectType,
  type M06SerializableTxContextV1,
} from "@ai-ark/contracts";

export type M06AuditErrorCode =
  | "AUDIT_SCOPE_INVALID"
  | "AUDIT_HEAD_INVALID"
  | "AUDIT_HEAD_NOT_FOUND"
  | "AUDIT_METADATA_INVALID"
  | "AUDIT_METADATA_UNSAFE"
  | "AUDIT_EVENT_INVALID"
  | "AUDIT_CHAIN_INVALID"
  | "AUDIT_STORE_CONFLICT"
  | "AUDIT_UNAVAILABLE";

export class AuditValidationError extends Error {
  readonly code: M06AuditErrorCode;
  readonly details: string | undefined;

  constructor(code: M06AuditErrorCode, message: string, details?: string) {
    super(message);
    this.name = "AuditValidationError";
    this.code = code;
    this.details = details;
  }
}

export const M06_AUDIT_EVENT_ALLOWED_SCOPES: Readonly<
  Record<M06AuditEventType, readonly M06AuditScopeKind[]>
> = Object.freeze({
  BOOTSTRAP_COMPLETED: ["GLOBAL_AUTH", "PRINCIPAL"],
  AUTHENTICATION_DENIED: ["GLOBAL_AUTH", "PRINCIPAL"],
  SESSION_AUTHENTICATED: ["PRINCIPAL", "GLOBAL_AUTH"],
  SESSION_REVOKED: ["PRINCIPAL", "GLOBAL_AUTH"],
  AUTHORIZATION_DENIED: ["GLOBAL_AUTH", "PRINCIPAL", "RESOURCE"],
  REVIEW_OPENED: ["RESOURCE"],
  FIELD_DECISION_RECORDED: ["RESOURCE"],
  REVIEWER_NOTE_ADDED: ["RESOURCE"],
  BLOCKER_OPENED: ["RESOURCE"],
  BLOCKER_RESOLVED: ["RESOURCE"],
  REVIEW_READY: ["RESOURCE"],
  REVIEW_REJECTED: ["RESOURCE"],
  IDENTITY_RECONCILED: ["RESOURCE"],
  PUBLICATION_APPROVED: ["RESOURCE"],
  PUBLICATION_SUPERSEDED: ["RESOURCE"],
  PUBLICATION_HIDDEN: ["RESOURCE"],
  PUBLICATION_REVOKED: ["RESOURCE"],
  ROLE_ASSIGNED: ["GLOBAL_AUTH", "PRINCIPAL", "RESOURCE"],
  ROLE_REVOKED: ["GLOBAL_AUTH", "PRINCIPAL", "RESOURCE"],
  RESTRICTED_EVIDENCE_ACCESSED: ["RESOURCE"],
  BLOCKER_SOFT_OVERRIDE_RECORDED: ["RESOURCE"],
  INVITATION_CREATED: ["GLOBAL_AUTH", "PRINCIPAL"],
  INVITATION_CONSUMED: ["GLOBAL_AUTH", "PRINCIPAL"],
  INVITATION_REVOKED: ["GLOBAL_AUTH", "PRINCIPAL"],
  DELEGATION_GRANTED: ["GLOBAL_AUTH", "PRINCIPAL", "RESOURCE"],
  DELEGATION_CONSUMED: ["GLOBAL_AUTH", "PRINCIPAL", "RESOURCE"],
  DELEGATION_REVOKED: ["GLOBAL_AUTH", "PRINCIPAL", "RESOURCE"],
});

const FORBIDDEN_METADATA_KEYS: ReadonlySet<string> = new Set([
  "sourcetext",
  "sourceexcerpt",
  "rawsource",
  "excerpt",
  "content",
  "body",
  "text",
  "editoutput",
  "editprogram",
  "selectedatomids",
  "atoms",
  "atomids",
  "note",
  "notes",
  "notebody",
  "notetext",
  "visiblepublicationnote",
  "overridenote",
  "reason",
  "token",
  "accesstoken",
  "idtoken",
  "refreshtoken",
  "sessiontoken",
  "csrftoken",
  "bearer",
  "cookie",
  "cookies",
  "setcookie",
  "preauthcookie",
  "idempotencykey",
  "encodedidempotencykey",
  "authcode",
  "authorizationcode",
  "code",
  "pkceverifier",
  "codeverifier",
  "providererror",
  "errormessage",
  "errordetail",
  "stack",
  "stacktrace",
  "rawerror",
  "email",
  "phone",
  "phonenumber",
  "contact",
  "contactinfo",
  "name",
  "displayname",
  "sql",
  "query",
  "statement",
  "roleclaims",
  "groups",
  "rawroles",
  "claims",
  "jwt",
  "secret",
  "password",
  "privatekey",
  "nonce",
]);

const UNSAFE_AUDIT_STRING_PATTERNS: readonly {
  readonly label: string;
  readonly pattern: RegExp;
}[] = [
  { label: "newline_or_tab", pattern: /[\r\n\t]/u },
  {
    label: "cookie_header_or_value",
    pattern:
      /(?:__Host-m06-(?:session|preauth)|m06-test-(?:session|preauth)|Set-Cookie|Cookie)\s*=|;\s*(?:HttpOnly|Secure|SameSite\s*=)/iu,
  },
  { label: "query_or_fragment", pattern: /[?#]/u },
  {
    label: "token_or_auth_param",
    pattern:
      /\b(?:code|id_token|access_token|refresh_token|session_token|csrf_token|idempotency_key|pkce_verifier)\s*=/iu,
  },
  {
    label: "provider_error_or_stack",
    pattern:
      /\b(?:invalid_grant|invalid_client|unauthorized_client|access_denied|server_error|temporarily_unavailable|interaction_required|login_required)\b|\b(?:Error:|TypeError:|SyntaxError:|RangeError:|ReferenceError:)/iu,
  },
  {
    label: "sql_statement_or_comment",
    pattern:
      /\b(?:SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM|DROP\s+TABLE|ALTER\s+TABLE|TRUNCATE\s+TABLE|CREATE\s+TABLE|UNION\s+(?:ALL\s+)?SELECT)\b|--\s|\/\*|\*\//iu,
  },
  { label: "draft_atom_id", pattern: /\bdat_[a-f0-9]{64}\b/u },
];

export function auditScopeKeyToString(scope: M06AuditScopeKeyV1): string {
  return `${scope.scopeKind}\u0000${scope.scopeId}`;
}

export function compareAuditScopeKeysV1(
  left: M06AuditScopeKeyV1,
  right: M06AuditScopeKeyV1,
): number {
  const kindComparison = compareUnsignedUtf8(left.scopeKind, right.scopeKind);
  if (kindComparison !== 0) {
    return kindComparison;
  }
  return compareUnsignedUtf8(left.scopeId, right.scopeId);
}

export function validateAuditScopeKeyV1(
  scopeKind: M06AuditScopeKind,
  scopeId: string,
): M06AuditScopeKeyV1 {
  const parsedKind = M06AuditScopeKindSchema.safeParse(scopeKind);
  if (!parsedKind.success) {
    throw new AuditValidationError(
      "AUDIT_SCOPE_INVALID",
      `Unsupported audit scopeKind: ${scopeKind}`,
    );
  }
  if (typeof scopeId !== "string" || scopeId.trim().length === 0) {
    throw new AuditValidationError("AUDIT_SCOPE_INVALID", "Audit scopeId must be non-empty");
  }
  assertSafeAuditStringValue(scopeId, "scopeId");

  if (parsedKind.data === "GLOBAL_AUTH") {
    if (scopeId !== M06_GLOBAL_AUTH_SCOPE_ID) {
      throw new AuditValidationError(
        "AUDIT_SCOPE_INVALID",
        `GLOBAL_AUTH scope requires scopeId "${M06_GLOBAL_AUTH_SCOPE_ID}"`,
      );
    }
    return { scopeKind: parsedKind.data, scopeId };
  }

  if (parsedKind.data === "PRINCIPAL") {
    if (!M06PrincipalIdSchema.safeParse(scopeId).success) {
      throw new AuditValidationError(
        "AUDIT_SCOPE_INVALID",
        "PRINCIPAL scope requires a valid pri_ principalId",
      );
    }
    return { scopeKind: parsedKind.data, scopeId };
  }

  if (!M06PredecessorIdSchema.safeParse(scopeId).success) {
    throw new AuditValidationError(
      "AUDIT_SCOPE_INVALID",
      "RESOURCE scope requires a valid resourceIdentityId",
    );
  }
  return { scopeKind: parsedKind.data, scopeId };
}

export function sortAndDedupeAuditScopeKeysV1(
  scopes: readonly M06AuditScopeKeyV1[],
): readonly M06AuditScopeKeyV1[] {
  const validated = scopes.map((scope) => validateAuditScopeKeyV1(scope.scopeKind, scope.scopeId));
  validated.sort(compareAuditScopeKeysV1);
  const unique: M06AuditScopeKeyV1[] = [];
  const seen = new Set<string>();
  for (const scope of validated) {
    const key = auditScopeKeyToString(scope);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(scope);
    }
  }
  return unique;
}

export function createEmptyAuditChainHeadV1(
  scopeKind: M06AuditScopeKind,
  scopeId: string,
): AuditChainHeadV1 {
  const scope = validateAuditScopeKeyV1(scopeKind, scopeId);
  return AuditChainHeadV1Schema.parse({
    scopeKind: scope.scopeKind,
    scopeId: scope.scopeId,
    lastSequence: 0,
    lastEventIdOrNull: null,
    lastEventFingerprintOrNull: null,
  });
}

export function assertScopeAllowedForEventType(
  scopeKind: M06AuditScopeKind,
  eventType: M06AuditEventType,
): void {
  const allowed = M06_AUDIT_EVENT_ALLOWED_SCOPES[eventType];
  if (!allowed.includes(scopeKind)) {
    throw new AuditValidationError(
      "AUDIT_SCOPE_INVALID",
      `Audit event type ${eventType} is not allowed in scope ${scopeKind}`,
    );
  }
}

export function assertSafeAuditStringValue(value: string, fieldPath: string): void {
  if (hasDisallowedControlOrBidiChars(value)) {
    throw new AuditValidationError(
      "AUDIT_METADATA_UNSAFE",
      `Audit field ${fieldPath} contains disallowed Unicode or control characters`,
    );
  }
  const disallowedNoteClasses = detectDisallowedNoteContent(value);
  if (disallowedNoteClasses.length > 0) {
    throw new AuditValidationError(
      "AUDIT_METADATA_UNSAFE",
      `Audit field ${fieldPath} contains prohibited sensitive or unsafe content (${disallowedNoteClasses.join(",")})`,
    );
  }
  for (const rule of UNSAFE_AUDIT_STRING_PATTERNS) {
    if (rule.pattern.test(value)) {
      throw new AuditValidationError(
        "AUDIT_METADATA_UNSAFE",
        `Audit field ${fieldPath} matches prohibited audit content pattern (${rule.label})`,
      );
    }
  }
}

function scanUnsafeAuditMetadataValue(value: unknown, path: string): void {
  if (typeof value === "string") {
    assertSafeAuditStringValue(value, path);
    return;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      scanUnsafeAuditMetadataValue(value[index], `${path}[${String(index)}]`);
    }
    return;
  }
  if (typeof value === "object") {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = key.toLowerCase();
      if (FORBIDDEN_METADATA_KEYS.has(normalizedKey)) {
        throw new AuditValidationError(
          "AUDIT_METADATA_UNSAFE",
          `Audit metadata key "${path}.${key}" is explicitly forbidden`,
        );
      }
      scanUnsafeAuditMetadataValue(entry, `${path}.${key}`);
    }
    return;
  }
  throw new AuditValidationError(
    "AUDIT_METADATA_INVALID",
    `Unsupported value type in audit metadata at ${path}`,
  );
}

function assertMetadataDomainInvariants<T extends M06AuditEventType>(
  eventType: T,
  parsed: M06AuditSafeMetadataByEventType[T],
): void {
  switch (eventType) {
    case "ROLE_ASSIGNED":
    case "ROLE_REVOKED": {
      const meta = parsed as M06AuditSafeMetadataByEventType["ROLE_ASSIGNED"];
      if ((meta.scopeKind === "RESOURCE") !== (meta.resourceIdentityIdOrNull !== null)) {
        throw new AuditValidationError(
          "AUDIT_METADATA_INVALID",
          `${eventType} requires resourceIdentityIdOrNull iff scopeKind is RESOURCE`,
        );
      }
      break;
    }
    case "DELEGATION_GRANTED": {
      const meta = parsed as M06AuditSafeMetadataByEventType["DELEGATION_GRANTED"];
      if (
        (meta.delegationKind === "SOFT_BLOCKER_OVERRIDE_DELEGATION") !==
        (meta.blockerCodeOrNull !== null)
      ) {
        throw new AuditValidationError(
          "AUDIT_METADATA_INVALID",
          "DELEGATION_GRANTED requires blockerCodeOrNull iff delegationKind is SOFT_BLOCKER_OVERRIDE_DELEGATION",
        );
      }
      break;
    }
    case "IDENTITY_RECONCILED": {
      const meta = parsed as M06AuditSafeMetadataByEventType["IDENTITY_RECONCILED"];
      if (new Set(meta.blockerCodes).size !== meta.blockerCodes.length) {
        throw new AuditValidationError(
          "AUDIT_METADATA_INVALID",
          "IDENTITY_RECONCILED blockerCodes must be unique",
        );
      }
      if (
        meta.outcome === "RECONCILED" &&
        (meta.blockerCodes.length > 0 || meta.predecessorEpochOrNull === null)
      ) {
        throw new AuditValidationError(
          "AUDIT_METADATA_INVALID",
          "IDENTITY_RECONCILED with outcome RECONCILED requires empty blockerCodes and non-null predecessorEpochOrNull",
        );
      }
      if (meta.outcome === "BLOCKED" && meta.blockerCodes.length === 0) {
        throw new AuditValidationError(
          "AUDIT_METADATA_INVALID",
          "IDENTITY_RECONCILED with outcome BLOCKED requires at least one blocker code",
        );
      }
      break;
    }
    case "RESTRICTED_EVIDENCE_ACCESSED": {
      const meta = parsed as M06AuditSafeMetadataByEventType["RESTRICTED_EVIDENCE_ACCESSED"];
      if (meta.accessKind === "RETAINED_DOCUMENT" && meta.documentIdOrNull === null) {
        throw new AuditValidationError(
          "AUDIT_METADATA_INVALID",
          "RESTRICTED_EVIDENCE_ACCESSED RETAINED_DOCUMENT requires non-null documentIdOrNull",
        );
      }
      if (
        (meta.accessKind === "ORDINARY_EVIDENCE" ||
          meta.accessKind === "RESTRICTED_TECHNICAL_EVIDENCE") &&
        meta.evidenceItemIdOrNull === null
      ) {
        throw new AuditValidationError(
          "AUDIT_METADATA_INVALID",
          `RESTRICTED_EVIDENCE_ACCESSED ${meta.accessKind} requires non-null evidenceItemIdOrNull`,
        );
      }
      break;
    }
    case "FIELD_DECISION_RECORDED": {
      const meta = parsed as M06AuditSafeMetadataByEventType["FIELD_DECISION_RECORDED"];
      if ((meta.ordinal === 1) !== (meta.supersedesDecisionIdOrNull === null)) {
        throw new AuditValidationError(
          "AUDIT_METADATA_INVALID",
          "FIELD_DECISION_RECORDED supersedesDecisionIdOrNull must be null iff ordinal is 1",
        );
      }
      break;
    }
    case "BLOCKER_OPENED": {
      const meta = parsed as M06AuditSafeMetadataByEventType["BLOCKER_OPENED"];
      if ((meta.occurrenceOrdinal === 1) !== (meta.supersedesOccurrenceIdOrNull === null)) {
        throw new AuditValidationError(
          "AUDIT_METADATA_INVALID",
          "BLOCKER_OPENED supersedesOccurrenceIdOrNull must be null iff occurrenceOrdinal is 1",
        );
      }
      break;
    }
    case "PUBLICATION_APPROVED": {
      const meta = parsed as M06AuditSafeMetadataByEventType["PUBLICATION_APPROVED"];
      if (
        (meta.replacementKind === "INITIAL") !==
        (meta.predecessorPublicationSnapshotIdOrNull === null)
      ) {
        throw new AuditValidationError(
          "AUDIT_METADATA_INVALID",
          "PUBLICATION_APPROVED predecessorPublicationSnapshotIdOrNull must be null iff replacementKind is INITIAL",
        );
      }
      break;
    }
    default:
      break;
  }
}

export function assertSafeAuditMetadata<T extends M06AuditEventType>(
  eventType: T,
  metadata: unknown,
): M06AuditSafeMetadataByEventType[T] {
  const parsedType = M06AuditEventTypeSchema.safeParse(eventType);
  if (!parsedType.success) {
    throw new AuditValidationError(
      "AUDIT_EVENT_INVALID",
      `Unknown audit event type (expected one of ${String(M06_AUDIT_EVENT_TYPES.length)} closed M06 types)`,
    );
  }
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) {
    throw new AuditValidationError(
      "AUDIT_METADATA_INVALID",
      `safeMetadata for ${eventType} must be a non-null object`,
    );
  }

  scanUnsafeAuditMetadataValue(metadata, "safeMetadata");

  const schema = M06AuditSafeMetadataSchemas[eventType];
  const parsed = schema.safeParse(metadata);
  if (!parsed.success) {
    throw new AuditValidationError(
      "AUDIT_METADATA_INVALID",
      `safeMetadata failed closed schema validation for ${eventType}`,
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }

  const typedMetadata = parsed.data as M06AuditSafeMetadataByEventType[T];
  assertMetadataDomainInvariants(eventType, typedMetadata);
  return typedMetadata;
}

function assertScopeMetadataConsistency(
  scopeKind: M06AuditScopeKind,
  scopeId: string,
  metadata: Record<string, unknown>,
): void {
  if (scopeKind === "RESOURCE") {
    const resourceId = metadata.resourceIdentityId;
    if (typeof resourceId === "string" && resourceId !== scopeId) {
      throw new AuditValidationError(
        "AUDIT_SCOPE_INVALID",
        "RESOURCE scopeId must match safeMetadata.resourceIdentityId",
      );
    }
    const resourceIdOrNull = metadata.resourceIdentityIdOrNull;
    if (typeof resourceIdOrNull === "string" && resourceIdOrNull !== scopeId) {
      throw new AuditValidationError(
        "AUDIT_SCOPE_INVALID",
        "RESOURCE scopeId must match safeMetadata.resourceIdentityIdOrNull",
      );
    }
  }
}

export interface BuildAuditEventInputV1<T extends M06AuditEventType = M06AuditEventType> {
  readonly head: AuditChainHeadV1;
  readonly eventType: T;
  readonly actorPrincipalIdOrSystem: M06ActorOrSystem;
  readonly sessionIdOrNull: string | null;
  readonly requestId: string;
  readonly subjectType: M06AuditSubjectType;
  readonly subjectId: string;
  readonly occurredAt: string;
  readonly safeMetadata: M06AuditSafeMetadataByEventType[T];
}

export interface BuiltAuditEventV1<T extends M06AuditEventType = M06AuditEventType> {
  readonly event: Extract<AuditEventV1, { readonly eventType: T }>;
  readonly nextHead: AuditChainHeadV1;
}

export function buildAuditEventV1<T extends M06AuditEventType>(
  input: BuildAuditEventInputV1<T>,
): BuiltAuditEventV1<T> {
  const parsedHead = AuditChainHeadV1Schema.safeParse(input.head);
  if (!parsedHead.success) {
    throw new AuditValidationError(
      "AUDIT_HEAD_INVALID",
      "Invalid AuditChainHeadV1 supplied to buildAuditEventV1",
      parsedHead.error.issues.map((issue) => issue.message).join("; "),
    );
  }
  const head = parsedHead.data;
  validateAuditScopeKeyV1(head.scopeKind, head.scopeId);

  const parsedEventType = M06AuditEventTypeSchema.safeParse(input.eventType);
  if (!parsedEventType.success) {
    throw new AuditValidationError(
      "AUDIT_EVENT_INVALID",
      `Unsupported audit eventType: ${input.eventType}`,
    );
  }
  assertScopeAllowedForEventType(head.scopeKind, input.eventType);

  const validatedMetadata = assertSafeAuditMetadata(input.eventType, input.safeMetadata);
  assertScopeMetadataConsistency(head.scopeKind, head.scopeId, validatedMetadata);

  if (typeof input.subjectId !== "string" || input.subjectId.trim().length === 0) {
    throw new AuditValidationError("AUDIT_EVENT_INVALID", "Audit subjectId must be non-empty");
  }
  assertSafeAuditStringValue(input.subjectId, "subjectId");

  if (head.lastSequence >= Number.MAX_SAFE_INTEGER) {
    throw new AuditValidationError("AUDIT_HEAD_INVALID", "Audit chain sequence overflow");
  }
  const sequence = head.lastSequence + 1;
  const priorEventFingerprint = head.lastSequence === 0 ? null : head.lastEventFingerprintOrNull;

  const preimageWithoutIdOrRecordFingerprint = {
    scopeKind: head.scopeKind,
    scopeId: head.scopeId,
    sequence,
    priorEventFingerprint,
    eventType: input.eventType,
    actorPrincipalIdOrSystem: input.actorPrincipalIdOrSystem,
    sessionIdOrNull: input.sessionIdOrNull,
    requestId: input.requestId,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    occurredAt: input.occurredAt,
    safeMetadata: validatedMetadata,
  } as DistributiveOmit<AuditEventV1, "eventId" | "recordFingerprint">;

  const eventId = computeAuditEventId(preimageWithoutIdOrRecordFingerprint);
  const preimageWithEventId = {
    ...preimageWithoutIdOrRecordFingerprint,
    eventId,
  } as DistributiveOmit<AuditEventV1, "recordFingerprint">;
  const recordFingerprint = computeAuditEventRecordFingerprint(preimageWithEventId);

  const candidateEvent = {
    ...preimageWithEventId,
    recordFingerprint,
  };

  const parsedEvent = AuditEventV1Schema.safeParse(candidateEvent);
  if (!parsedEvent.success) {
    throw new AuditValidationError(
      "AUDIT_EVENT_INVALID",
      `Constructed AuditEventV1 failed schema validation for ${input.eventType}`,
      parsedEvent.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    );
  }

  const event = parsedEvent.data as Extract<AuditEventV1, { readonly eventType: T }>;
  const nextHead = AuditChainHeadV1Schema.parse({
    scopeKind: head.scopeKind,
    scopeId: head.scopeId,
    lastSequence: event.sequence,
    lastEventIdOrNull: event.eventId,
    lastEventFingerprintOrNull: event.recordFingerprint,
  });

  return { event, nextHead };
}

export interface MultiScopeAuditEntryInputV1<T extends M06AuditEventType = M06AuditEventType> {
  readonly scopeKind: M06AuditScopeKind;
  readonly scopeId: string;
  readonly eventType: T;
  readonly subjectType: M06AuditSubjectType;
  readonly subjectId: string;
  readonly safeMetadata: M06AuditSafeMetadataByEventType[T];
  readonly actorPrincipalIdOrSystem?: M06ActorOrSystem | undefined;
  readonly sessionIdOrNull?: string | null | undefined;
}

export interface BuildMultiScopeAuditEventsInputV1 {
  readonly heads: readonly AuditChainHeadV1[];
  readonly requestId: string;
  readonly occurredAt: string;
  readonly actorPrincipalIdOrSystem: M06ActorOrSystem;
  readonly sessionIdOrNull: string | null;
  readonly entries: readonly MultiScopeAuditEntryInputV1[];
}

export interface BuiltMultiScopeAuditEventsV1 {
  readonly events: readonly AuditEventV1[];
  readonly updatedHeads: readonly AuditChainHeadV1[];
}

export function buildMultiScopeAuditEventsV1(
  input: BuildMultiScopeAuditEventsInputV1,
): BuiltMultiScopeAuditEventsV1 {
  if (input.entries.length === 0) {
    throw new AuditValidationError(
      "AUDIT_EVENT_INVALID",
      "buildMultiScopeAuditEventsV1 requires at least one audit entry",
    );
  }

  const runningHeads = new Map<string, AuditChainHeadV1>();
  for (const rawHead of input.heads) {
    const parsedHead = AuditChainHeadV1Schema.safeParse(rawHead);
    if (!parsedHead.success) {
      throw new AuditValidationError(
        "AUDIT_HEAD_INVALID",
        "Invalid AuditChainHeadV1 in multi-scope input",
        parsedHead.error.issues.map((issue) => issue.message).join("; "),
      );
    }
    const head = parsedHead.data;
    validateAuditScopeKeyV1(head.scopeKind, head.scopeId);
    const key = auditScopeKeyToString(head);
    if (runningHeads.has(key)) {
      throw new AuditValidationError(
        "AUDIT_HEAD_INVALID",
        `Duplicate AuditChainHeadV1 for scope ${head.scopeKind}/${head.scopeId}`,
      );
    }
    runningHeads.set(key, head);
  }

  const events: AuditEventV1[] = [];
  const seenEventIds = new Set<string>();
  const touchedKeys = new Set<string>();

  for (const entry of input.entries) {
    const scope = validateAuditScopeKeyV1(entry.scopeKind, entry.scopeId);
    const key = auditScopeKeyToString(scope);
    const currentHead = runningHeads.get(key);
    if (currentHead === undefined) {
      throw new AuditValidationError(
        "AUDIT_HEAD_NOT_FOUND",
        `Missing initialized audit head for scope ${scope.scopeKind}/${scope.scopeId}`,
      );
    }

    const built = buildAuditEventV1({
      head: currentHead,
      eventType: entry.eventType,
      actorPrincipalIdOrSystem: entry.actorPrincipalIdOrSystem ?? input.actorPrincipalIdOrSystem,
      sessionIdOrNull:
        entry.sessionIdOrNull !== undefined ? entry.sessionIdOrNull : input.sessionIdOrNull,
      requestId: input.requestId,
      subjectType: entry.subjectType,
      subjectId: entry.subjectId,
      occurredAt: input.occurredAt,
      safeMetadata: entry.safeMetadata,
    });

    if (seenEventIds.has(built.event.eventId)) {
      throw new AuditValidationError(
        "AUDIT_EVENT_INVALID",
        `Multi-scope audit batch produced duplicate eventId ${built.event.eventId}`,
      );
    }

    seenEventIds.add(built.event.eventId);
    events.push(built.event);
    runningHeads.set(key, built.nextHead);
    touchedKeys.add(key);
  }

  const updatedHeads: AuditChainHeadV1[] = [];
  for (const key of touchedKeys) {
    const head = runningHeads.get(key);
    if (head !== undefined) {
      updatedHeads.push(head);
    }
  }
  updatedHeads.sort(compareAuditScopeKeysV1);

  return { events, updatedHeads };
}

export interface AppendAuditEventsTransactionalInputV1 {
  readonly requestId: string;
  readonly actorPrincipalIdOrSystem: M06ActorOrSystem;
  readonly sessionIdOrNull: string | null;
  readonly entries: readonly MultiScopeAuditEntryInputV1[];
  readonly occurredAt?: string | undefined;
}

export async function appendAuditEventsTransactionalV1(
  store: M06AuditStorePortV1,
  tx: M06SerializableTxContextV1,
  input: AppendAuditEventsTransactionalInputV1,
): Promise<BuiltMultiScopeAuditEventsV1> {
  if (input.entries.length === 0) {
    throw new AuditValidationError(
      "AUDIT_EVENT_INVALID",
      "appendAuditEventsTransactionalV1 requires at least one audit entry",
    );
  }

  const orderedScopes = sortAndDedupeAuditScopeKeysV1(
    input.entries.map((entry) => ({ scopeKind: entry.scopeKind, scopeId: entry.scopeId })),
  );
  const lockedHeads = await store.lockHeadsInOrder(tx, orderedScopes);

  const built = buildMultiScopeAuditEventsV1({
    heads: lockedHeads,
    requestId: input.requestId,
    occurredAt: input.occurredAt ?? tx.dbNowIso,
    actorPrincipalIdOrSystem: input.actorPrincipalIdOrSystem,
    sessionIdOrNull: input.sessionIdOrNull,
    entries: input.entries,
  });

  await store.appendEvents(tx, built.events, built.updatedHeads);
  return built;
}
