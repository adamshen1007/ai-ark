import { randomBytes } from "node:crypto";

import {
  M06_LIMITS,
  type M06SerializableTxContextV1,
  type M06TransactionPortV1,
  type ObjectStorage,
} from "@ai-ark/contracts";
import type { Pool } from "pg";

import { PostgresM06AuditStoreV1 } from "./postgres-m06-audit.js";
import { PostgresM06AuthStoreV1 } from "./postgres-m06-auth.js";
import {
  assertM06ApiPoolAuthority,
  databaseErrorCode,
  getAmbientM06TransactionHooks,
  M06_LOCK_STAGE,
  M06PersistenceError,
  M06RetryableUniqueLossError,
  registerActiveM06Transaction,
  safeRollback,
  unregisterActiveM06Transaction,
  type M06ApiAuthorityOptionsV1,
  type M06LockStage,
  type M06ProjectionAuthorityOptionsV1,
  type M06TransactionConcurrencyHooksV1,
} from "./postgres-m06-authority.js";
import { PostgresM06EditorialStoreV1 } from "./postgres-m06-editorial.js";
import { PostgresM06IdentityOverlayAdapterV1 } from "./postgres-m06-identity-overlay.js";
import {
  PostgresM06OutboxProjectionStoreV1,
  PostgresM06PublicationStoreV1,
} from "./postgres-m06-publication.js";
import { PostgresM06SourceEvidenceAdapterV1 } from "./postgres-m06-source-evidence.js";

export {
  assertM06LockOrder,
  emitM06LockHook,
  getActiveM06TxClient,
  M06_LOCK_STAGE,
  runWithM06TransactionHooks,
  withM06ApiReadClient,
  type M06LockHookPointV1,
  type M06LockStage,
  type M06TransactionConcurrencyHooksV1,
} from "./postgres-m06-authority.js";

export interface PostgresM06TransactionManagerOptionsV1 {
  readonly authorityOptions?: M06ApiAuthorityOptionsV1;
  readonly defaultMaxAttempts?: number;
  readonly hooks?: M06TransactionConcurrencyHooksV1;
}

export class PostgresM06TransactionManagerV1 implements M06TransactionPortV1 {
  private readonly defaultMaxAttempts: number;

  public constructor(
    private readonly apiPool: Pool,
    private readonly options: PostgresM06TransactionManagerOptionsV1 = {},
  ) {
    const configured = options.defaultMaxAttempts ?? M06_LIMITS.maxSerializationAttempts;
    if (
      !Number.isInteger(configured) ||
      configured < 1 ||
      configured > M06_LIMITS.maxSerializationAttempts
    ) {
      throw new Error("M06 maxAttempts must be an integer between 1 and 3");
    }
    this.defaultMaxAttempts = configured;
  }

  public async withSerializableTransaction<T>(
    work: (tx: M06SerializableTxContextV1) => Promise<T>,
    options?: { readonly maxAttempts?: number },
  ): Promise<T> {
    const requestedMax = options?.maxAttempts ?? this.defaultMaxAttempts;
    const maxAttempts = Math.min(
      Math.max(1, Math.trunc(requestedMax)),
      M06_LIMITS.maxSerializationAttempts,
    );
    const txId = `tx_${randomBytes(16).toString("hex")}`;
    const hooks = getAmbientM06TransactionHooks() ?? this.options.hooks;
    let capturedDbNowIso: string | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const client = await this.apiPool.connect();
      let txContext: M06SerializableTxContextV1 | undefined;
      try {
        await assertM06ApiPoolAuthority(client, this.options.authorityOptions);
        if (capturedDbNowIso === undefined) {
          const nowRow = (
            await client.query<{ now_iso: string }>(
              `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS now_iso`,
            )
          ).rows[0];
          if (nowRow?.now_iso === undefined) {
            throw new M06PersistenceError(
              "PERSISTENCE_UNAVAILABLE",
              "Failed to capture authoritative PostgreSQL UTC timestamp",
            );
          }
          capturedDbNowIso = nowRow.now_iso;
        }
        await client.query("BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE");
        txContext = Object.freeze({
          txId,
          attempt,
          dbNowIso: capturedDbNowIso,
        });
        registerActiveM06Transaction(txContext, {
          client,
          txId,
          attempt,
          lockStage: M06_LOCK_STAGE.NONE,
          lastKeyByStage: new Map<M06LockStage, string>(),
          hooks,
        });
        const result = await work(txContext);
        if (hooks?.onHook !== undefined) {
          await hooks.onHook({ point: "BEFORE_COMMIT", txId, attempt });
        }
        await client.query("COMMIT");
        if (hooks?.onHook !== undefined) {
          await hooks.onHook({ point: "AFTER_COMMIT", txId, attempt });
        }
        return result;
      } catch (error) {
        await safeRollback(client);
        const pgCode = databaseErrorCode(error);
        const isSerializationOrDeadlock = pgCode === "40001" || pgCode === "40P01";
        const isRetryableUniqueLoss = error instanceof M06RetryableUniqueLossError;
        if (isSerializationOrDeadlock || isRetryableUniqueLoss) {
          if (attempt < maxAttempts) {
            continue;
          }
          throw new M06PersistenceError(
            "SERIALIZATION_RETRY_EXHAUSTED",
            "M06 serializable transaction exhausted retry budget",
            { cause: error },
          );
        }
        throw error;
      } finally {
        if (txContext !== undefined) {
          unregisterActiveM06Transaction(txContext);
        }
        client.release();
      }
    }

    throw new M06PersistenceError(
      "SERIALIZATION_RETRY_EXHAUSTED",
      "M06 serializable transaction exhausted retry budget",
    );
  }
}

export interface M06PostgresRuntimeBundleConfigV1 {
  readonly cursorHmacSecret: Uint8Array | string;
  readonly apiAuthorityOptions?: M06ApiAuthorityOptionsV1;
  readonly projectionAuthorityOptions?: M06ProjectionAuthorityOptionsV1;
  readonly defaultMaxAttempts?: number;
  readonly hooks?: M06TransactionConcurrencyHooksV1;
}

export interface M06PostgresRuntimeBundleV1 {
  readonly transactionPort: PostgresM06TransactionManagerV1;
  readonly authStore: PostgresM06AuthStoreV1;
  readonly auditStore: PostgresM06AuditStoreV1;
  readonly editorialStore: PostgresM06EditorialStoreV1;
  readonly publicationStore: PostgresM06PublicationStoreV1;
  readonly outboxProjectionStore: PostgresM06OutboxProjectionStoreV1;
  readonly identityClosurePort: PostgresM06IdentityOverlayAdapterV1;
  readonly sourceEvidencePort: PostgresM06SourceEvidenceAdapterV1;
}

export function createM06PostgresRuntimeBundle(
  apiPool: Pool,
  projectionPool: Pool,
  objectStorage: ObjectStorage,
  config: M06PostgresRuntimeBundleConfigV1,
): M06PostgresRuntimeBundleV1 {
  const transactionPort = new PostgresM06TransactionManagerV1(apiPool, {
    ...(config.apiAuthorityOptions === undefined
      ? {}
      : { authorityOptions: config.apiAuthorityOptions }),
    ...(config.defaultMaxAttempts === undefined
      ? {}
      : { defaultMaxAttempts: config.defaultMaxAttempts }),
    ...(config.hooks === undefined ? {} : { hooks: config.hooks }),
  });
  const authStore = new PostgresM06AuthStoreV1(apiPool, {
    ...(config.apiAuthorityOptions === undefined
      ? {}
      : { authorityOptions: config.apiAuthorityOptions }),
  });
  const auditStore = new PostgresM06AuditStoreV1(apiPool, {
    ...(config.apiAuthorityOptions === undefined
      ? {}
      : { authorityOptions: config.apiAuthorityOptions }),
  });
  const editorialStore = new PostgresM06EditorialStoreV1(apiPool, {
    ...(config.apiAuthorityOptions === undefined
      ? {}
      : { authorityOptions: config.apiAuthorityOptions }),
  });
  const publicationStore = new PostgresM06PublicationStoreV1(apiPool, {
    ...(config.apiAuthorityOptions === undefined
      ? {}
      : { authorityOptions: config.apiAuthorityOptions }),
  });
  const outboxProjectionStore = new PostgresM06OutboxProjectionStoreV1(projectionPool, {
    ...(config.projectionAuthorityOptions === undefined
      ? {}
      : { authorityOptions: config.projectionAuthorityOptions }),
  });
  const identityClosurePort = new PostgresM06IdentityOverlayAdapterV1(apiPool, {
    ...(config.apiAuthorityOptions === undefined
      ? {}
      : { authorityOptions: config.apiAuthorityOptions }),
  });
  const sourceEvidencePort = new PostgresM06SourceEvidenceAdapterV1({
    apiPool,
    objectStorage,
    cursorHmacSecret: config.cursorHmacSecret,
    transactionPort,
    auditStore,
    ...(config.apiAuthorityOptions === undefined
      ? {}
      : { authorityOptions: config.apiAuthorityOptions }),
  });

  return {
    transactionPort,
    authStore,
    auditStore,
    editorialStore,
    publicationStore,
    outboxProjectionStore,
    identityClosurePort,
    sourceEvidencePort,
  };
}
