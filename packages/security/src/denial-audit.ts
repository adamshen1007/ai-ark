import {
  M06_GLOBAL_AUTH_SCOPE_ID,
  M06PredecessorIdSchema,
  M06PrincipalIdSchema,
  M06ReviewIdSchema,
  sha256HexM06,
  type M06AuditScopeKind,
  type M06AuditStorePortV1,
  type M06AuditSubjectType,
  type M06AuthenticationErrorCode,
  type M06AuthorizationErrorCode,
  type M06Capability,
  type M06CommandKind,
  type M06QueryKind,
  type M06TransactionPortV1,
} from "@ai-ark/contracts";

import { appendScopedAuditEventsInTx } from "./bootstrap.js";

export interface RecordAuthorizationDeniedAuditInputV1 {
  readonly txPort: M06TransactionPortV1;
  readonly auditStore: M06AuditStorePortV1;
  readonly actorPrincipalId: string;
  readonly sessionIdOrNull: string | null;
  readonly requestId: string;
  readonly errorCode: M06AuthorizationErrorCode | M06AuthenticationErrorCode;
  readonly commandOrQueryKind: M06CommandKind | M06QueryKind;
  readonly requiredCapabilityOrNull: M06Capability | null;
  readonly resourceIdentityIdOrNull: string | null;
  readonly reviewIdOrNull: string | null;
  readonly preferredScopeKind: "PRINCIPAL" | "RESOURCE";
  readonly subjectType?: M06AuditSubjectType;
  readonly subjectId?: string;
}

export interface RecordAuthenticationDeniedAuditInputV1 {
  readonly txPort: M06TransactionPortV1;
  readonly auditStore: M06AuditStorePortV1;
  readonly errorCode: M06AuthenticationErrorCode;
  readonly routeKey: string;
  readonly requestId: string;
  readonly transactionIdOrNull: string | null;
  readonly knownPrincipalIdOrNull?: string | null;
}

/**
 * Writes a durable `AUTHORIZATION_DENIED` audit event in its own committed
 * SERIALIZABLE transaction (outside any rolled-back command transaction).
 *
 * Uses `RESOURCE` scope when `preferredScopeKind === "RESOURCE"` and the
 * resource's audit chain head already exists (so unauthorized actors can never
 * allocate new resource heads or leak existence for unknown IDs); otherwise
 * uses `PRINCIPAL` scope with null resource/review IDs.
 */
export async function recordAuthorizationDeniedAudit(
  input: RecordAuthorizationDeniedAuditInputV1,
): Promise<{ readonly ok: boolean }> {
  try {
    await input.txPort.withSerializableTransaction(async (tx) => {
      let scopeKind: M06AuditScopeKind = "PRINCIPAL";
      let scopeId: string = input.actorPrincipalId;
      let subjectType: M06AuditSubjectType = "PRINCIPAL";
      let subjectId: string = input.actorPrincipalId;

      if (
        input.preferredScopeKind === "RESOURCE" &&
        input.resourceIdentityIdOrNull !== null &&
        M06PredecessorIdSchema.safeParse(input.resourceIdentityIdOrNull).success
      ) {
        const resourceHead = await input.auditStore.readHead(
          tx,
          "RESOURCE",
          input.resourceIdentityIdOrNull,
        );
        if (resourceHead !== undefined) {
          scopeKind = "RESOURCE";
          scopeId = input.resourceIdentityIdOrNull;
          subjectType =
            input.subjectType ??
            (input.reviewIdOrNull !== null ? "EDITORIAL_REVIEW" : "PUBLICATION_SNAPSHOT");
          subjectId = input.subjectId ?? input.reviewIdOrNull ?? input.resourceIdentityIdOrNull;
        }
      }

      if (scopeKind === "PRINCIPAL") {
        if (!M06PrincipalIdSchema.safeParse(input.actorPrincipalId).success) {
          scopeKind = "GLOBAL_AUTH";
          scopeId = M06_GLOBAL_AUTH_SCOPE_ID;
          subjectType = "GLOBAL_AUTH";
          subjectId = M06_GLOBAL_AUTH_SCOPE_ID;
        } else {
          const principalHead = await input.auditStore.readHead(
            tx,
            "PRINCIPAL",
            input.actorPrincipalId,
          );
          if (principalHead === undefined) {
            await input.auditStore.initializeHead(tx, "PRINCIPAL", input.actorPrincipalId);
          }
        }
      }

      const safeResourceId =
        scopeKind === "RESOURCE" &&
        input.resourceIdentityIdOrNull !== null &&
        M06PredecessorIdSchema.safeParse(input.resourceIdentityIdOrNull).success
          ? input.resourceIdentityIdOrNull
          : null;
      const safeReviewId =
        scopeKind === "RESOURCE" &&
        input.reviewIdOrNull !== null &&
        M06ReviewIdSchema.safeParse(input.reviewIdOrNull).success
          ? input.reviewIdOrNull
          : null;

      await appendScopedAuditEventsInTx(tx, input.auditStore, [
        {
          scopeKind,
          scopeId,
          eventType: "AUTHORIZATION_DENIED",
          actorPrincipalIdOrSystem: M06PrincipalIdSchema.safeParse(input.actorPrincipalId).success
            ? input.actorPrincipalId
            : "SYSTEM",
          sessionIdOrNull: M06PrincipalIdSchema.safeParse(input.actorPrincipalId).success
            ? input.sessionIdOrNull
            : null,
          requestId: input.requestId,
          subjectType,
          subjectId,
          occurredAt: tx.dbNowIso,
          safeMetadata: {
            errorCode: input.errorCode,
            commandOrQueryKind: input.commandOrQueryKind,
            requiredCapabilityOrNull: input.requiredCapabilityOrNull,
            resourceIdentityIdOrNull: safeResourceId,
            reviewIdOrNull: safeReviewId,
          },
        },
      ]);
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/**
 * Writes a durable `AUTHENTICATION_DENIED` audit event in its own committed
 * SERIALIZABLE transaction. Uses `PRINCIPAL` scope when the failed session
 * belonged to a known principal whose chain head exists; otherwise uses the
 * pre-seeded `GLOBAL_AUTH` scope with system actor and safe request fingerprint.
 */
export async function recordAuthenticationDeniedAudit(
  input: RecordAuthenticationDeniedAuditInputV1,
): Promise<{ readonly ok: boolean }> {
  try {
    await input.txPort.withSerializableTransaction(async (tx) => {
      let scopeKind: "GLOBAL_AUTH" | "PRINCIPAL" = "GLOBAL_AUTH";
      let scopeId: string = M06_GLOBAL_AUTH_SCOPE_ID;
      let subjectType: "GLOBAL_AUTH" | "PRINCIPAL" = "GLOBAL_AUTH";
      let subjectId: string = M06_GLOBAL_AUTH_SCOPE_ID;

      const knownPrincipalId = input.knownPrincipalIdOrNull ?? null;
      if (knownPrincipalId !== null && M06PrincipalIdSchema.safeParse(knownPrincipalId).success) {
        const principalHead = await input.auditStore.readHead(tx, "PRINCIPAL", knownPrincipalId);
        if (principalHead !== undefined) {
          scopeKind = "PRINCIPAL";
          scopeId = knownPrincipalId;
          subjectType = "PRINCIPAL";
          subjectId = knownPrincipalId;
        }
      }

      if (scopeKind === "GLOBAL_AUTH") {
        const globalHead = await input.auditStore.readHead(
          tx,
          "GLOBAL_AUTH",
          M06_GLOBAL_AUTH_SCOPE_ID,
        );
        if (globalHead === undefined) {
          await input.auditStore.initializeHead(tx, "GLOBAL_AUTH", M06_GLOBAL_AUTH_SCOPE_ID);
        }
      }

      const safeRouteKey = input.routeKey.slice(0, 100);
      await appendScopedAuditEventsInTx(tx, input.auditStore, [
        {
          scopeKind,
          scopeId,
          eventType: "AUTHENTICATION_DENIED",
          actorPrincipalIdOrSystem: "SYSTEM",
          sessionIdOrNull: null,
          requestId: input.requestId,
          subjectType,
          subjectId,
          occurredAt: tx.dbNowIso,
          safeMetadata: {
            errorCode: input.errorCode,
            routeKey: safeRouteKey,
            requestFingerprint: sha256HexM06(`${safeRouteKey}:${input.requestId}`),
            transactionIdOrNull: input.transactionIdOrNull,
          },
        },
      ]);
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
