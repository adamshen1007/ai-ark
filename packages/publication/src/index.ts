export const PUBLICATION_PACKAGE_NAME = "@ai-ark/publication" as const;

// Re-export inward publication & outbox projection ports from @ai-ark/contracts.
export type {
  M06OutboxProjectionStorePortV1,
  M06PublicationStorePortV1,
  M06SerializableTxContextV1,
  M06TransactionPortV1,
} from "@ai-ark/contracts";

export {
  assemblePublicationArtifactV1,
  buildPublicationOutboxEventV1,
  buildPublicationStatusTransitionV1,
  verifyPublicationSnapshotIntegrityV1,
  type AssembledPublicationArtifactV1,
  type AssemblePublicationArtifactInputV1,
  type AssemblePublicationArtifactResultV1,
  type BuildPublicationOutboxEventInputV1,
  type BuildPublicationStatusTransitionInputV1,
  type VerifyPublicationSnapshotIntegrityResultV1,
} from "./assembly.js";

export {
  M06PublicationServiceV1,
  type M06PublicationCommandV1,
  type M06PublicationServiceDependenciesV1,
  type M06PublicationSnapshotQueryResultV1,
  type M06QueryPublicationSnapshotOptionsV1,
} from "./service.js";

export {
  IdempotentOutboxProjectionSinkV1,
  M06OutboxProjectionConsumerV1,
  type M06OutboxProjectionConsumerOptionsV1,
  type M06OutboxProjectionHandlerV1,
  type M06ProjectionBatchResultV1,
  type M06ProjectionDeliveryLogV1,
  type M06ProjectionEventProcessResultV1,
} from "./projection-consumer.js";
