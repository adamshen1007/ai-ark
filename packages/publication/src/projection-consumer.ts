import {
  M06_LIMITS,
  OutboxDeliveryStateV1Schema,
  PublicationOutboxEventV1Schema,
  type M06OutboxProjectionStorePortV1,
  type OutboxDeliveryStateV1,
  type PublicationOutboxEventV1,
} from "@ai-ark/contracts";

export interface M06OutboxProjectionHandlerV1 {
  applyOutboxEvent(event: PublicationOutboxEventV1): Promise<void>;
}

export interface M06ProjectionDeliveryLogV1 {
  readonly eventId: string;
  readonly outcome:
    | "DELIVERED"
    | "DEDUPLICATED"
    | "RETRY_SCHEDULED"
    | "DEAD_LETTERED"
    | "LEASE_SKIPPED"
    | "INVALID_EVENT";
  readonly attemptCount: number;
  readonly errorCodeOrNull: string | null;
}

export interface M06OutboxProjectionConsumerOptionsV1 {
  readonly projectionStore: M06OutboxProjectionStorePortV1;
  readonly handler: M06OutboxProjectionHandlerV1;
  readonly leaseOwner: string;
  readonly leaseDurationMs?: number;
  readonly maxAttempts?: number;
  readonly nowProvider?: () => Date;
  readonly onDeliveryLog?: (entry: M06ProjectionDeliveryLogV1) => void;
}

export interface M06ProjectionEventProcessResultV1 {
  readonly eventId: string;
  readonly outcome:
    | "DELIVERED"
    | "DEDUPLICATED"
    | "RETRY_SCHEDULED"
    | "DEAD_LETTERED"
    | "LEASE_SKIPPED"
    | "NOT_FOUND"
    | "INVALID_EVENT";
  readonly deliveryStateOrNull: OutboxDeliveryStateV1 | null;
  readonly errorCodeOrNull: string | null;
}

export interface M06ProjectionBatchResultV1 {
  readonly processed: readonly M06ProjectionEventProcessResultV1[];
  readonly deliveredCount: number;
  readonly deduplicatedCount: number;
  readonly retryScheduledCount: number;
  readonly deadLetteredCount: number;
}

const DEFAULT_LEASE_DURATION_MS = 30_000;

function sanitizeDeliveryErrorCode(error: unknown): string {
  if (error !== null && typeof error === "object") {
    const rawCode = (error as { code?: unknown }).code;
    if (typeof rawCode === "string" && /^[A-Z0-9_]{1,64}$/u.test(rawCode)) {
      return rawCode;
    }
  }
  return "PROJECTION_DELIVERY_FAILED";
}

/**
 * Idempotent M06 projection consumer operating strictly over `M06OutboxProjectionStorePortV1`
 * (§9.4, §10, §12). Holds ZERO reference to canonical publication stores or canonical audit stores,
 * guaranteeing delivery failures can never mutate canonical publication truth or canonical audit.
 */
export class M06OutboxProjectionConsumerV1 {
  readonly #store: M06OutboxProjectionStorePortV1;
  readonly #handler: M06OutboxProjectionHandlerV1;
  readonly #leaseOwner: string;
  readonly #leaseDurationMs: number;
  readonly #maxAttempts: number;
  readonly #nowProvider: () => Date;
  readonly #onDeliveryLog: ((entry: M06ProjectionDeliveryLogV1) => void) | undefined;
  readonly #appliedEventIds = new Set<string>();

  public constructor(options: M06OutboxProjectionConsumerOptionsV1) {
    if (options.leaseOwner.trim().length === 0 || options.leaseOwner.length > 200) {
      throw new Error("leaseOwner must be a non-empty string of at most 200 characters");
    }
    const maxAttempts = options.maxAttempts ?? M06_LIMITS.maxOutboxAttempts;
    if (
      !Number.isSafeInteger(maxAttempts) ||
      maxAttempts < 1 ||
      maxAttempts > M06_LIMITS.maxOutboxAttempts
    ) {
      throw new Error(`maxAttempts must be between 1 and ${String(M06_LIMITS.maxOutboxAttempts)}`);
    }
    this.#store = options.projectionStore;
    this.#handler = options.handler;
    this.#leaseOwner = options.leaseOwner;
    this.#leaseDurationMs = options.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS;
    this.#maxAttempts = maxAttempts;
    this.#nowProvider = options.nowProvider ?? (() => new Date());
    this.#onDeliveryLog = options.onDeliveryLog;
  }

  public hasAppliedEvent(eventId: string): boolean {
    return this.#appliedEventIds.has(eventId);
  }

  public async pollAndProcessBatch(limit = 32): Promise<M06ProjectionBatchResultV1> {
    const boundedLimit = Math.max(1, Math.min(limit, 256));
    const events = await this.#store.listPendingOutboxEvents(boundedLimit);
    const processed: M06ProjectionEventProcessResultV1[] = [];
    let deliveredCount = 0;
    let deduplicatedCount = 0;
    let retryScheduledCount = 0;
    let deadLetteredCount = 0;

    for (const event of events) {
      const result = await this.processEventById(event.eventId, event);
      processed.push(result);
      if (result.outcome === "DELIVERED") deliveredCount += 1;
      else if (result.outcome === "DEDUPLICATED") deduplicatedCount += 1;
      else if (result.outcome === "RETRY_SCHEDULED") retryScheduledCount += 1;
      else if (result.outcome === "DEAD_LETTERED") deadLetteredCount += 1;
    }

    return {
      processed,
      deliveredCount,
      deduplicatedCount,
      retryScheduledCount,
      deadLetteredCount,
    };
  }

  public async processEventById(
    eventId: string,
    preloadedEvent?: PublicationOutboxEventV1,
  ): Promise<M06ProjectionEventProcessResultV1> {
    const rawEvent = preloadedEvent ?? (await this.#store.readOutboxEvent(eventId));
    if (rawEvent === undefined) {
      return {
        eventId,
        outcome: "NOT_FOUND",
        deliveryStateOrNull: null,
        errorCodeOrNull: null,
      };
    }

    const existingState = await this.#store.readOutboxDeliveryState(eventId);
    if (existingState?.status === "DELIVERED") {
      this.#appliedEventIds.add(eventId);
      this.#emitLog({
        eventId,
        outcome: "DEDUPLICATED",
        attemptCount: existingState.attemptCount,
        errorCodeOrNull: null,
      });
      return {
        eventId,
        outcome: "DEDUPLICATED",
        deliveryStateOrNull: existingState,
        errorCodeOrNull: null,
      };
    }
    if (existingState?.status === "DEAD_LETTERED") {
      return {
        eventId,
        outcome: "DEAD_LETTERED",
        deliveryStateOrNull: existingState,
        errorCodeOrNull: existingState.lastErrorCodeOrNull,
      };
    }

    const now = this.#nowProvider();
    const nowIso = now.toISOString();
    const leaseExpiresAt = new Date(now.getTime() + this.#leaseDurationMs).toISOString();

    const leased = await this.#store.leaseOutboxDelivery(
      eventId,
      this.#leaseOwner,
      leaseExpiresAt,
      nowIso,
    );
    if (leased === undefined) {
      const latest = await this.#store.readOutboxDeliveryState(eventId);
      if (latest?.status === "DELIVERED") {
        this.#appliedEventIds.add(eventId);
        this.#emitLog({
          eventId,
          outcome: "DEDUPLICATED",
          attemptCount: latest.attemptCount,
          errorCodeOrNull: null,
        });
        return {
          eventId,
          outcome: "DEDUPLICATED",
          deliveryStateOrNull: latest,
          errorCodeOrNull: null,
        };
      }
      this.#emitLog({
        eventId,
        outcome: "LEASE_SKIPPED",
        attemptCount: latest?.attemptCount ?? 0,
        errorCodeOrNull: null,
      });
      return {
        eventId,
        outcome: "LEASE_SKIPPED",
        deliveryStateOrNull: latest ?? null,
        errorCodeOrNull: null,
      };
    }

    const parsedLease = OutboxDeliveryStateV1Schema.parse(leased);

    // Validate canonical outbox event integrity before invoking projection handler.
    const parsedEvent = PublicationOutboxEventV1Schema.safeParse(rawEvent);
    if (!parsedEvent.success) {
      const deadLettered = await this.#store.markOutboxAttemptFailed(
        eventId,
        parsedLease.deliveryVersion,
        "OUTBOX_EVENT_INVALID",
        "DEAD_LETTERED",
      );
      this.#emitLog({
        eventId,
        outcome: "INVALID_EVENT",
        attemptCount: deadLettered.attemptCount,
        errorCodeOrNull: "OUTBOX_EVENT_INVALID",
      });
      return {
        eventId,
        outcome: "INVALID_EVENT",
        deliveryStateOrNull: deadLettered,
        errorCodeOrNull: "OUTBOX_EVENT_INVALID",
      };
    }

    const event = parsedEvent.data;

    // Deduplicate at-least-once redeliveries by eventId (§9.4).
    if (this.#appliedEventIds.has(event.eventId)) {
      const deliveredState = await this.#store.markOutboxDelivered(
        event.eventId,
        parsedLease.deliveryVersion,
        this.#nowProvider().toISOString(),
      );
      this.#emitLog({
        eventId: event.eventId,
        outcome: "DEDUPLICATED",
        attemptCount: deliveredState.attemptCount,
        errorCodeOrNull: null,
      });
      return {
        eventId: event.eventId,
        outcome: "DEDUPLICATED",
        deliveryStateOrNull: deliveredState,
        errorCodeOrNull: null,
      };
    }

    try {
      await this.#handler.applyOutboxEvent(event);
      this.#appliedEventIds.add(event.eventId);
      const deliveredState = await this.#store.markOutboxDelivered(
        event.eventId,
        parsedLease.deliveryVersion,
        this.#nowProvider().toISOString(),
      );
      this.#emitLog({
        eventId: event.eventId,
        outcome: "DELIVERED",
        attemptCount: deliveredState.attemptCount,
        errorCodeOrNull: null,
      });
      return {
        eventId: event.eventId,
        outcome: "DELIVERED",
        deliveryStateOrNull: deliveredState,
        errorCodeOrNull: null,
      };
    } catch (error) {
      const errorCode = sanitizeDeliveryErrorCode(error);
      const nextStatus: "PENDING" | "DEAD_LETTERED" =
        parsedLease.attemptCount >= this.#maxAttempts ? "DEAD_LETTERED" : "PENDING";
      const updatedState = await this.#store.markOutboxAttemptFailed(
        event.eventId,
        parsedLease.deliveryVersion,
        errorCode,
        nextStatus,
      );
      const outcome = nextStatus === "DEAD_LETTERED" ? "DEAD_LETTERED" : "RETRY_SCHEDULED";
      this.#emitLog({
        eventId: event.eventId,
        outcome,
        attemptCount: updatedState.attemptCount,
        errorCodeOrNull: errorCode,
      });
      return {
        eventId: event.eventId,
        outcome,
        deliveryStateOrNull: updatedState,
        errorCodeOrNull: errorCode,
      };
    }
  }

  #emitLog(entry: M06ProjectionDeliveryLogV1): void {
    this.#onDeliveryLog?.(entry);
  }
}

/**
 * Reference idempotent projection sink for M06 outbox testing (§9.4):
 * deduplicates by `eventId` and tracks latest projected pointer state per resource without ever
 * touching canonical publication or audit storage.
 */
export class IdempotentOutboxProjectionSinkV1 implements M06OutboxProjectionHandlerV1 {
  readonly #processedEventIds = new Set<string>();
  readonly #appliedEvents: PublicationOutboxEventV1[] = [];
  readonly #latestPointerByResource = new Map<
    string,
    {
      readonly approvedSnapshotIdOrNull: string | null;
      readonly latestHistoricalSnapshotId: string;
      readonly latestHistoricalStatus: PublicationOutboxEventV1["payload"]["latestHistoricalStatus"];
      readonly pointerVersion: number;
    }
  >();

  public async applyOutboxEvent(event: PublicationOutboxEventV1): Promise<void> {
    if (this.#processedEventIds.has(event.eventId)) {
      return;
    }
    this.#processedEventIds.add(event.eventId);
    this.#appliedEvents.push(event);
    const current = this.#latestPointerByResource.get(event.resourceIdentityId);
    if (current === undefined || event.payload.pointerVersion >= current.pointerVersion) {
      this.#latestPointerByResource.set(event.resourceIdentityId, {
        approvedSnapshotIdOrNull: event.payload.approvedSnapshotIdOrNull,
        latestHistoricalSnapshotId: event.payload.latestHistoricalSnapshotId,
        latestHistoricalStatus: event.payload.latestHistoricalStatus,
        pointerVersion: event.payload.pointerVersion,
      });
    }
    await Promise.resolve();
  }

  public getAppliedEvents(): readonly PublicationOutboxEventV1[] {
    return this.#appliedEvents;
  }

  public hasProcessedEvent(eventId: string): boolean {
    return this.#processedEventIds.has(eventId);
  }

  public getProjectedPointer(resourceIdentityId: string) {
    return this.#latestPointerByResource.get(resourceIdentityId);
  }
}
