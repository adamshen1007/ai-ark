import {
  AuditChainHeadV1Schema,
  AuditEventV1Schema,
  computeAuditEventId,
  computeAuditEventRecordFingerprint,
  M06_GLOBAL_AUTH_SCOPE_ID,
  omitKeys,
  type AuditChainHeadV1,
  type AuditEventV1,
  type DistributiveOmit,
  type M06AuditScopeKeyV1,
  type M06AuditScopeKind,
  type M06AuditStorePortV1,
  type M06SerializableTxContextV1,
} from "@ai-ark/contracts";

import {
  assertSafeAuditMetadata,
  assertScopeAllowedForEventType,
  auditScopeKeyToString,
  AuditValidationError,
  compareAuditScopeKeysV1,
  createEmptyAuditChainHeadV1,
  sortAndDedupeAuditScopeKeysV1,
  validateAuditScopeKeyV1,
} from "./builder.js";

export type M06AuditChainVerificationIssueCode =
  | "SCOPE_INVALID"
  | "HEAD_INVALID"
  | "HEAD_SCOPE_MISMATCH"
  | "EVENT_COUNT_MISMATCH"
  | "EVENT_SCHEMA_INVALID"
  | "EVENT_SCOPE_MISMATCH"
  | "EVENT_METADATA_UNSAFE"
  | "SEQUENCE_DISCONTINUITY"
  | "PRIOR_FINGERPRINT_MISMATCH"
  | "EVENT_ID_MISMATCH"
  | "RECORD_FINGERPRINT_MISMATCH"
  | "DUPLICATE_EVENT_ID"
  | "HEAD_LAST_EVENT_ID_MISMATCH"
  | "HEAD_LAST_FINGERPRINT_MISMATCH";

export interface M06AuditChainVerificationIssueV1 {
  readonly code: M06AuditChainVerificationIssueCode;
  readonly sequenceOrNull: number | null;
  readonly message: string;
}

export type M06AuditChainVerificationResultV1 =
  | {
      readonly valid: true;
      readonly scopeKind: M06AuditScopeKind;
      readonly scopeId: string;
      readonly eventCount: number;
      readonly head: AuditChainHeadV1;
    }
  | {
      readonly valid: false;
      readonly scopeKind: M06AuditScopeKind;
      readonly scopeId: string;
      readonly issues: readonly M06AuditChainVerificationIssueV1[];
    };

export function verifyAuditChainV1(
  scopeKind: M06AuditScopeKind,
  scopeId: string,
  head: AuditChainHeadV1,
  events: readonly AuditEventV1[],
): M06AuditChainVerificationResultV1 {
  const issues: M06AuditChainVerificationIssueV1[] = [];

  try {
    validateAuditScopeKeyV1(scopeKind, scopeId);
  } catch (error) {
    issues.push({
      code: "SCOPE_INVALID",
      sequenceOrNull: null,
      message: error instanceof Error ? error.message : "Invalid audit scope",
    });
  }

  const parsedHead = AuditChainHeadV1Schema.safeParse(head);
  if (!parsedHead.success) {
    issues.push({
      code: "HEAD_INVALID",
      sequenceOrNull: null,
      message: parsedHead.error.issues.map((issue) => issue.message).join("; "),
    });
  }

  if (head.scopeKind !== scopeKind || head.scopeId !== scopeId) {
    issues.push({
      code: "HEAD_SCOPE_MISMATCH",
      sequenceOrNull: null,
      message: `Head scope ${head.scopeKind}/${head.scopeId} does not match expected ${scopeKind}/${scopeId}`,
    });
  }

  if (events.length !== head.lastSequence) {
    issues.push({
      code: "EVENT_COUNT_MISMATCH",
      sequenceOrNull: null,
      message: `Expected ${String(head.lastSequence)} events matching head.lastSequence, got ${String(events.length)}`,
    });
  }

  const seenEventIds = new Set<string>();
  let previousFingerprint: string | null = null;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event === undefined) {
      continue;
    }
    const expectedSequence = index + 1;

    if (event.scopeKind !== scopeKind || event.scopeId !== scopeId) {
      issues.push({
        code: "EVENT_SCOPE_MISMATCH",
        sequenceOrNull: expectedSequence,
        message: `Event at position ${String(expectedSequence)} has scope ${event.scopeKind}/${event.scopeId}, expected ${scopeKind}/${scopeId}`,
      });
    }

    if (event.sequence !== expectedSequence) {
      issues.push({
        code: "SEQUENCE_DISCONTINUITY",
        sequenceOrNull: expectedSequence,
        message: `Expected contiguous sequence ${String(expectedSequence)}, got ${String(event.sequence)}`,
      });
    }

    if (expectedSequence === 1) {
      if (event.priorEventFingerprint !== null) {
        issues.push({
          code: "PRIOR_FINGERPRINT_MISMATCH",
          sequenceOrNull: expectedSequence,
          message: "First event in scope must have null priorEventFingerprint",
        });
      }
    } else if (event.priorEventFingerprint !== previousFingerprint) {
      issues.push({
        code: "PRIOR_FINGERPRINT_MISMATCH",
        sequenceOrNull: expectedSequence,
        message: `Event sequence ${String(expectedSequence)} priorEventFingerprint does not match prior event recordFingerprint`,
      });
    }

    try {
      const expectedEventId = computeAuditEventId(
        omitKeys(event, ["eventId", "recordFingerprint"]) as DistributiveOmit<
          AuditEventV1,
          "eventId" | "recordFingerprint"
        >,
      );
      if (event.eventId !== expectedEventId) {
        issues.push({
          code: "EVENT_ID_MISMATCH",
          sequenceOrNull: expectedSequence,
          message: `Event sequence ${String(expectedSequence)} eventId does not match canonical preimage hash`,
        });
      }
    } catch {
      issues.push({
        code: "EVENT_ID_MISMATCH",
        sequenceOrNull: expectedSequence,
        message: `Event sequence ${String(expectedSequence)} eventId recomputation failed`,
      });
    }

    try {
      const expectedRecordFingerprint = computeAuditEventRecordFingerprint(
        omitKeys(event, ["recordFingerprint"]) as DistributiveOmit<
          AuditEventV1,
          "recordFingerprint"
        >,
      );
      if (event.recordFingerprint !== expectedRecordFingerprint) {
        issues.push({
          code: "RECORD_FINGERPRINT_MISMATCH",
          sequenceOrNull: expectedSequence,
          message: `Event sequence ${String(expectedSequence)} recordFingerprint does not match canonical preimage hash`,
        });
      }
    } catch {
      issues.push({
        code: "RECORD_FINGERPRINT_MISMATCH",
        sequenceOrNull: expectedSequence,
        message: `Event sequence ${String(expectedSequence)} recordFingerprint recomputation failed`,
      });
    }

    if (seenEventIds.has(event.eventId)) {
      issues.push({
        code: "DUPLICATE_EVENT_ID",
        sequenceOrNull: expectedSequence,
        message: `Duplicate eventId ${event.eventId} detected in audit chain`,
      });
    }
    seenEventIds.add(event.eventId);

    const parsedEvent = AuditEventV1Schema.safeParse(event);
    if (!parsedEvent.success) {
      issues.push({
        code: "EVENT_SCHEMA_INVALID",
        sequenceOrNull: expectedSequence,
        message: parsedEvent.error.issues.map((issue) => issue.message).join("; "),
      });
    } else {
      try {
        assertScopeAllowedForEventType(event.scopeKind, event.eventType);
        assertSafeAuditMetadata(event.eventType, event.safeMetadata);
      } catch (error) {
        issues.push({
          code: "EVENT_METADATA_UNSAFE",
          sequenceOrNull: expectedSequence,
          message: error instanceof Error ? error.message : "Unsafe audit event metadata",
        });
      }
    }

    previousFingerprint = event.recordFingerprint;
  }

  if (events.length > 0 && head.lastSequence > 0) {
    const lastEvent = events[events.length - 1];
    if (lastEvent !== undefined) {
      if (head.lastEventIdOrNull !== lastEvent.eventId) {
        issues.push({
          code: "HEAD_LAST_EVENT_ID_MISMATCH",
          sequenceOrNull: lastEvent.sequence,
          message: "Head lastEventIdOrNull does not match final event eventId",
        });
      }
      if (head.lastEventFingerprintOrNull !== lastEvent.recordFingerprint) {
        issues.push({
          code: "HEAD_LAST_FINGERPRINT_MISMATCH",
          sequenceOrNull: lastEvent.sequence,
          message: "Head lastEventFingerprintOrNull does not match final event recordFingerprint",
        });
      }
    }
  }

  if (issues.length > 0 || !parsedHead.success) {
    return {
      valid: false,
      scopeKind,
      scopeId,
      issues,
    };
  }

  return {
    valid: true,
    scopeKind,
    scopeId,
    eventCount: events.length,
    head: parsedHead.data,
  };
}

export function assertValidAuditChainV1(
  scopeKind: M06AuditScopeKind,
  scopeId: string,
  head: AuditChainHeadV1,
  events: readonly AuditEventV1[],
): void {
  const result = verifyAuditChainV1(scopeKind, scopeId, head, events);
  if (!result.valid) {
    throw new AuditValidationError(
      "AUDIT_CHAIN_INVALID",
      `Audit chain verification failed for ${scopeKind}/${scopeId}`,
      result.issues.map((issue) => `${issue.code}: ${issue.message}`).join("; "),
    );
  }
}

export interface InMemoryM06AuditStoreSnapshotV1 {
  readonly heads: readonly AuditChainHeadV1[];
  readonly chains: readonly {
    readonly scopeKind: M06AuditScopeKind;
    readonly scopeId: string;
    readonly events: readonly AuditEventV1[];
  }[];
}

export interface InMemoryM06AuditStoreOptionsV1 {
  readonly seedGlobalAuthHead?: boolean | undefined;
}

export class InMemoryM06AuditStoreV1 implements M06AuditStorePortV1 {
  private readonly heads = new Map<string, AuditChainHeadV1>();
  private readonly chains = new Map<string, AuditEventV1[]>();
  private readonly knownEventIds = new Set<string>();
  private failNextAppendError: Error | null = null;

  constructor(options?: InMemoryM06AuditStoreOptionsV1) {
    const shouldSeed = options?.seedGlobalAuthHead ?? true;
    if (shouldSeed) {
      const globalHead = createEmptyAuditChainHeadV1("GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
      const key = auditScopeKeyToString(globalHead);
      this.heads.set(key, globalHead);
      this.chains.set(key, []);
    }
  }

  setFailNextAppend(errorOrEnable: Error | boolean = true): void {
    if (errorOrEnable === false) {
      this.failNextAppendError = null;
      return;
    }
    this.failNextAppendError =
      errorOrEnable instanceof Error
        ? errorOrEnable
        : new AuditValidationError("AUDIT_UNAVAILABLE", "Simulated audit append failure");
  }

  createSnapshot(): InMemoryM06AuditStoreSnapshotV1 {
    const heads = this.listAllHeads();
    const chains = heads.map((head) => ({
      scopeKind: head.scopeKind,
      scopeId: head.scopeId,
      events: structuredClone(this.chains.get(auditScopeKeyToString(head)) ?? []),
    }));
    return { heads, chains };
  }

  restoreSnapshot(snapshot: InMemoryM06AuditStoreSnapshotV1): void {
    this.heads.clear();
    this.chains.clear();
    this.knownEventIds.clear();
    for (const head of snapshot.heads) {
      const parsedHead = AuditChainHeadV1Schema.parse(head);
      const key = auditScopeKeyToString(parsedHead);
      this.heads.set(key, structuredClone(parsedHead));
      this.chains.set(key, []);
    }
    for (const chain of snapshot.chains) {
      const scope = validateAuditScopeKeyV1(chain.scopeKind, chain.scopeId);
      const key = auditScopeKeyToString(scope);
      const clonedEvents = structuredClone([...chain.events]);
      this.chains.set(key, clonedEvents);
      for (const event of clonedEvents) {
        this.knownEventIds.add(event.eventId);
      }
    }
  }

  initializeHead(
    _tx: M06SerializableTxContextV1,
    scopeKind: M06AuditScopeKind,
    scopeId: string,
  ): Promise<{ readonly head: AuditChainHeadV1; readonly created: boolean }> {
    const scope = validateAuditScopeKeyV1(scopeKind, scopeId);
    const key = auditScopeKeyToString(scope);
    const existing = this.heads.get(key);
    if (existing !== undefined) {
      return Promise.resolve({ head: structuredClone(existing), created: false });
    }
    const createdHead = createEmptyAuditChainHeadV1(scope.scopeKind, scope.scopeId);
    this.heads.set(key, createdHead);
    this.chains.set(key, []);
    return Promise.resolve({ head: structuredClone(createdHead), created: true });
  }

  lockHeadsInOrder(
    _tx: M06SerializableTxContextV1,
    scopes: readonly M06AuditScopeKeyV1[],
  ): Promise<readonly AuditChainHeadV1[]> {
    const orderedScopes = sortAndDedupeAuditScopeKeysV1(scopes);
    const locked: AuditChainHeadV1[] = [];
    for (const scope of orderedScopes) {
      const head = this.heads.get(auditScopeKeyToString(scope));
      if (head === undefined) {
        return Promise.reject(
          new AuditValidationError(
            "AUDIT_HEAD_NOT_FOUND",
            `Audit chain head does not exist for ${scope.scopeKind}/${scope.scopeId}`,
          ),
        );
      }
      locked.push(structuredClone(head));
    }
    return Promise.resolve(locked);
  }

  appendEvents(
    _tx: M06SerializableTxContextV1,
    events: readonly AuditEventV1[],
    updatedHeads: readonly AuditChainHeadV1[],
  ): Promise<void> {
    if (this.failNextAppendError !== null) {
      const error = this.failNextAppendError;
      this.failNextAppendError = null;
      return Promise.reject(error);
    }

    if (events.length === 0) {
      return Promise.reject(
        new AuditValidationError(
          "AUDIT_EVENT_INVALID",
          "appendEvents requires at least one audit event",
        ),
      );
    }

    const stagedHeads = new Map<string, AuditChainHeadV1>();
    const stagedChains = new Map<string, AuditEventV1[]>();
    const stagedEventIds = new Set<string>();

    for (const rawEvent of events) {
      const parsed = AuditEventV1Schema.safeParse(rawEvent);
      if (!parsed.success) {
        return Promise.reject(
          new AuditValidationError(
            "AUDIT_EVENT_INVALID",
            "Rejected invalid AuditEventV1 during appendEvents",
            parsed.error.issues.map((issue) => issue.message).join("; "),
          ),
        );
      }
      const event = parsed.data;
      try {
        validateAuditScopeKeyV1(event.scopeKind, event.scopeId);
        assertScopeAllowedForEventType(event.scopeKind, event.eventType);
        assertSafeAuditMetadata(event.eventType, event.safeMetadata);
      } catch (error) {
        return Promise.reject(
          error instanceof Error
            ? error
            : new AuditValidationError("AUDIT_EVENT_INVALID", "Audit event validation failed"),
        );
      }

      const key = auditScopeKeyToString({ scopeKind: event.scopeKind, scopeId: event.scopeId });
      let currentHead = stagedHeads.get(key);
      if (currentHead === undefined) {
        const persistedHead = this.heads.get(key);
        if (persistedHead === undefined) {
          return Promise.reject(
            new AuditValidationError(
              "AUDIT_HEAD_NOT_FOUND",
              `Cannot append event to absent audit head ${event.scopeKind}/${event.scopeId}`,
            ),
          );
        }
        currentHead = structuredClone(persistedHead);
        stagedHeads.set(key, currentHead);
        stagedChains.set(key, structuredClone(this.chains.get(key) ?? []));
      }

      if (this.knownEventIds.has(event.eventId) || stagedEventIds.has(event.eventId)) {
        return Promise.reject(
          new AuditValidationError(
            "AUDIT_STORE_CONFLICT",
            `Duplicate audit eventId ${event.eventId}`,
          ),
        );
      }

      if (event.sequence !== currentHead.lastSequence + 1) {
        return Promise.reject(
          new AuditValidationError(
            "AUDIT_STORE_CONFLICT",
            `Audit sequence conflict for ${event.scopeKind}/${event.scopeId}: expected ${String(currentHead.lastSequence + 1)}, got ${String(event.sequence)}`,
          ),
        );
      }

      const expectedPrior =
        currentHead.lastSequence === 0 ? null : currentHead.lastEventFingerprintOrNull;
      if (event.priorEventFingerprint !== expectedPrior) {
        return Promise.reject(
          new AuditValidationError(
            "AUDIT_CHAIN_INVALID",
            `Audit priorEventFingerprint mismatch for ${event.scopeKind}/${event.scopeId} at sequence ${String(event.sequence)}`,
          ),
        );
      }

      stagedEventIds.add(event.eventId);
      const chain = stagedChains.get(key);
      if (chain !== undefined) {
        chain.push(structuredClone(event));
      }
      stagedHeads.set(
        key,
        AuditChainHeadV1Schema.parse({
          scopeKind: event.scopeKind,
          scopeId: event.scopeId,
          lastSequence: event.sequence,
          lastEventIdOrNull: event.eventId,
          lastEventFingerprintOrNull: event.recordFingerprint,
        }),
      );
    }

    if (updatedHeads.length !== stagedHeads.size) {
      return Promise.reject(
        new AuditValidationError(
          "AUDIT_HEAD_INVALID",
          `updatedHeads count (${String(updatedHeads.length)}) must match touched scopes (${String(stagedHeads.size)})`,
        ),
      );
    }

    const seenUpdatedKeys = new Set<string>();
    for (const rawUpdatedHead of updatedHeads) {
      const parsedUpdatedHead = AuditChainHeadV1Schema.safeParse(rawUpdatedHead);
      if (!parsedUpdatedHead.success) {
        return Promise.reject(
          new AuditValidationError(
            "AUDIT_HEAD_INVALID",
            "Invalid AuditChainHeadV1 supplied in updatedHeads",
          ),
        );
      }
      const updatedHead = parsedUpdatedHead.data;
      const key = auditScopeKeyToString(updatedHead);
      if (seenUpdatedKeys.has(key)) {
        return Promise.reject(
          new AuditValidationError(
            "AUDIT_HEAD_INVALID",
            `Duplicate updatedHead for ${updatedHead.scopeKind}/${updatedHead.scopeId}`,
          ),
        );
      }
      seenUpdatedKeys.add(key);

      const expectedHead = stagedHeads.get(key);
      if (
        expectedHead?.lastSequence !== updatedHead.lastSequence ||
        expectedHead.lastEventIdOrNull !== updatedHead.lastEventIdOrNull ||
        expectedHead.lastEventFingerprintOrNull !== updatedHead.lastEventFingerprintOrNull
      ) {
        return Promise.reject(
          new AuditValidationError(
            "AUDIT_HEAD_INVALID",
            `updatedHead for ${updatedHead.scopeKind}/${updatedHead.scopeId} does not match appended events`,
          ),
        );
      }
    }

    for (const [key, stagedHead] of stagedHeads.entries()) {
      const stagedChain = stagedChains.get(key) ?? [];
      const verification = verifyAuditChainV1(
        stagedHead.scopeKind,
        stagedHead.scopeId,
        stagedHead,
        stagedChain,
      );
      if (!verification.valid) {
        return Promise.reject(
          new AuditValidationError(
            "AUDIT_CHAIN_INVALID",
            `Staged audit chain invalid for ${stagedHead.scopeKind}/${stagedHead.scopeId}`,
            verification.issues.map((issue) => `${issue.code}: ${issue.message}`).join("; "),
          ),
        );
      }
    }

    for (const [key, stagedHead] of stagedHeads.entries()) {
      this.heads.set(key, stagedHead);
      this.chains.set(key, stagedChains.get(key) ?? []);
    }
    for (const eventId of stagedEventIds) {
      this.knownEventIds.add(eventId);
    }

    return Promise.resolve();
  }

  readHead(
    _txOrNull: M06SerializableTxContextV1 | null,
    scopeKind: M06AuditScopeKind,
    scopeId: string,
  ): Promise<AuditChainHeadV1 | undefined> {
    const scope = validateAuditScopeKeyV1(scopeKind, scopeId);
    const head = this.heads.get(auditScopeKeyToString(scope));
    return Promise.resolve(head === undefined ? undefined : structuredClone(head));
  }

  readChain(scopeKind: M06AuditScopeKind, scopeId: string): Promise<readonly AuditEventV1[]> {
    const scope = validateAuditScopeKeyV1(scopeKind, scopeId);
    const chain = this.chains.get(auditScopeKeyToString(scope));
    return Promise.resolve(chain === undefined ? [] : structuredClone(chain));
  }

  listAllHeads(): readonly AuditChainHeadV1[] {
    const list = [...this.heads.values()].map((head) => structuredClone(head));
    list.sort(compareAuditScopeKeysV1);
    return list;
  }

  verifyAllChains(): readonly M06AuditChainVerificationResultV1[] {
    return this.listAllHeads().map((head) => {
      const chain = this.chains.get(auditScopeKeyToString(head)) ?? [];
      return verifyAuditChainV1(head.scopeKind, head.scopeId, head, chain);
    });
  }
}
