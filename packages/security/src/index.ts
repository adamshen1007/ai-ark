export const SECURITY_PACKAGE_NAME = "@ai-ark/security" as const;

// Re-export inward security/auth ports from @ai-ark/contracts.
// NEVER re-export TestAuthenticatorV1 from this barrel.
export type {
  AuthenticatorV1,
  M06AuthStorePortV1,
  M06AuthVerificationResultV1,
  M06OidcCallbackVerificationInputV1,
  M06OidcStartInputV1,
  M06OidcStartResultV1,
  M06VerifiedIdentityAssertionV1,
} from "@ai-ark/contracts";

export {
  computeEffectiveCapabilitiesForResource,
  evaluateAuthorization,
  evaluateDelegationStatus,
  evaluateInvitationStatus,
  getActiveRoleAssignments,
  isMfaAssuranceFresh,
  isPrivilegedMfaCapability,
  listAllM06Capabilities,
  listAllM06Roles,
  M06_ROLE_CAPABILITIES,
  type M06AuthorizationDecisionV1,
  type M06AuthorizationDenialCodeV1,
  type M06AuthorizationInputV1,
  type M06GrantStatusV1,
  type M06RoleCapabilityGrantKind,
  type M06RoleCapabilityMatrixV1,
} from "./policy.js";

export {
  computeSessionExpiry,
  constantTimeEqualSha256Hex,
  constantTimeEqualUtf8,
  createBootstrapConfirmPreAuthTransaction,
  createOidcPreAuthTransaction,
  createSessionRecord,
  generate256BitTokenBase64Url,
  generate256BitTokenHex,
  generateOpaqueId,
  generatePkcePair,
  hashTokenSha256,
  parseReturnTarget,
  revokeSessionRecord,
  sealPkceVerifier,
  signPreAuthHandle,
  touchSession,
  unsealPkceVerifier,
  verifyPreAuthHandle,
  verifySession,
  verifySessionCsrfToken,
  type CreateBootstrapConfirmPreAuthResultV1,
  type CreatedSessionResultV1,
  type CreateOidcPreAuthResultV1,
  type M06PkcePairV1,
  type M06SessionVerificationResultV1,
} from "./session.js";

export {
  createLoopbackTestCookieConfig,
  createProductionCookieConfig,
  getSingleCookieValue,
  M06_PROD_PREAUTH_COOKIE_NAME,
  M06_PROD_SESSION_COOKIE_NAME,
  M06_TEST_PREAUTH_COOKIE_NAME,
  M06_TEST_SESSION_COOKIE_NAME,
  parseCookieHeaderEntries,
  serializeClearPreAuthCookie,
  serializeClearSessionCookie,
  serializePreAuthCookie,
  serializeSessionCookie,
  validateCookieConfig,
  type M06CookieConfigV1,
  type M06CookieRuntimeEnvV1,
  type M06SingleCookieLookupResultV1,
} from "./cookies.js";

export {
  applyM06SecurityHeaders,
  checkRawBodyByteLimit,
  hasForbiddenCorsHeaders,
  isAllowedM06OriginUrl,
  isFormUrlEncodedContentType,
  isJsonContentType,
  M06_CONTENT_SECURITY_POLICY,
  M06_CSRF_HEADER_NAME,
  M06_SECURITY_HEADERS,
  validateBootstrapPostRequest,
  validateOidcCallbackQueryParams,
  validatePostSessionMutationRequest,
  verifyExactOrigin,
  type M06BodySizeCheckResultV1,
  type M06HttpGuardValidationResultV1,
  type M06OidcCallbackParamsResultV1,
} from "./http-security.js";

export {
  appendScopedAuditEventsInTx,
  compareAuditScopeKeys,
  executeBootstrap,
  isValid256BitBootstrapNonce,
  M06AuditUnavailableError,
  SingleUseBootstrapNonceGuardV1,
  validateBootstrapStartupConfig,
  type M06AuditEventDraftV1,
  type M06BootstrapConfigV1,
  type M06BootstrapEnvInputV1,
  type M06BootstrapExecutionInputV1,
  type M06BootstrapExecutionResultV1,
  type M06BootstrapStartupValidationResultV1,
} from "./bootstrap.js";

export {
  recordAuthenticationDeniedAudit,
  recordAuthorizationDeniedAudit,
  type RecordAuthenticationDeniedAuditInputV1,
  type RecordAuthorizationDeniedAuditInputV1,
} from "./denial-audit.js";

export {
  completeAuthenticatedSignIn,
  logoutSession,
  M06AdminServiceV1,
  type M06ActorSessionContextV1,
  type M06AdminCommandV1,
  type M06AdminServiceDependenciesV1,
  type M06IdempotencyStoreSubsetV1,
  type M06SignInCompletionResultV1,
} from "./admin-service.js";
