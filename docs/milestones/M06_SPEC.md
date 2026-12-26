# M06 — Editorial review and internal publication boundary

Version: 1.0. Date: 2026-11-10.

Status: **PROPOSED — NOT APPROVED; NO IMPLEMENTATION AUTHORITY**.

The owner has authorized preparation and independent review only. Approval must identify the exact final whole-file SHA-256; implementation requires a separate authorization against those exact bytes. The hash is recorded outside this file to avoid self-reference. Formatting after review changes the approval target.

## 1. Objective, authority, and conflict resolutions

Create the authenticated human-review boundary that converts one immutable M05 unapproved draft revision into durable field decisions and, only after deterministic validation, one immutable internally approved publication snapshot. Preserve evidence lineage, historical decisions, supersession, audit, and exact source-version binding. No browser, AI/provider, worker, or projection process has approval authority. The API is the trusted executor of authenticated human commands under the explicit credential boundary in §12.

Authority: Technical Alpha execution prompt §15; Technical Alpha architecture §§7.2–7.3, 13–15, 21–24; Technical Alpha PRD §§12–13 and M06; ADR-007, ADR-008, ADR-009, and ADR-011; the approved M05 specification and its frozen predecessor chain. The intended predecessor code baseline is the M05 implementation merged on `main`; actual implementation work must revalidate its exact commit, report decision, migrations 001–004, runtime manifests, and public-CI state before writing M06 code. This proposal cannot rewrite predecessor specifications, migrations, canonical payloads, existing grant cells, or historical records. Its only additive predecessor authority is the explicit migration-005 read/shared-fence overlay in §12.

The following authority ambiguities are resolved narrowly by this specification:

1. The execution prompt says approval may “create or attach Resource” and “create ResourceVersion.” M02 already owns durable `resource_identities` and `resource_version_identities`; M06 must reconcile and reference the exact identities in the verified M05 lineage. It creates neither a duplicate Resource nor a second ResourceVersion identity. A missing, ambiguous, rejected, superseded, mismatched, or stale identity is a blocker returned to the M02 resolution flow under separately authorized M02 commands.
2. The architecture describes four eventual deployable processes, including a separate API. M06 creates one minimal `apps/editorial` React Router server process whose `/internal/...` route actions are the authenticated synchronous API boundary and whose browser code has no database credentials. Splitting that boundary into another deployable is deferred; the domain/API contracts must allow it without changing authority.
3. “Approved Skills browsing,” directory/search, categories, ranking, Follow, and Skill Detail are M07. M06 may query one review and render its approved preview, and may expose one publication snapshot by opaque ID to authorized reviewers. It must not implement list/search/directory discovery or public routes.
4. The architecture permits blocker override by an Admin or authorized Technical Reviewer, while missing revision and unsupported material claims remain non-overridable. M06 therefore defines three exact soft blockers and a closed override command in §8; every other blocker is non-overridable. There is no generic override.
5. The UI requires raw source inspection, but M05 retains the complete source/evidence closure needed to regenerate a draft, not every arbitrary raw repository file. M06 therefore defines a separately authorized, read-only source-evidence retrieval port closed over M01 snapshot metadata and retained object bytes; M05 bytes are never treated as an arbitrary source-file store.

Illustrative `--filter` commands in the execution prompt are replaced by the repository-supported positional Vitest commands and exact-file integration invocations.

## 2. Scope, non-goals, and chosen stack

In scope after exact-hash approval and separate implementation authorization:

- strict versioned M06 contracts in `@ai-ark/contracts`;
- `@ai-ark/security`, `@ai-ark/audit`, `@ai-ark/editorial`, `@ai-ark/publication`, and `@ai-ark/ui` packages with real behavior;
- `apps/editorial` as an internal-only server and three-pane browser client;
- authenticated sessions, role/object/state authorization, CSRF protection, secure headers, and restricted-evidence access audit;
- durable review, decision, note, blocker, publication, pointer, outbox, session, role-assignment, and audit storage;
- migration `005_m06_editorial_publication.sql`, exact runtime privilege manifests, migration/recovery tooling, fixtures, and tests;
- verified read-only M05 draft adoption, verified M02 identity reconciliation, and verified M01/object-store source-evidence retrieval;
- immutable publication snapshots; hide, revoke, and supersede commands; projection-rebuild outbox records only.

Not in scope: public publication or unauthenticated product/data endpoints; M07 directory/search/cards/categories/Skill Detail/Follow; public browsing; production deployment; production migration; invitation-management UI or invitation delivery; live OIDC-provider configuration; paid services; live GitHub/AI/provider use; creator contact workflows; validation outcomes/metrics; role-management UI; autonomous source ingestion; mutable approved content; semantic search; notification delivery; source execution; or changes to migrations 001–004 and predecessor canonical records. The only unauthenticated routes are the bounded OIDC protocol initiation and callback routes in §7; neither returns product data.

The approved implementation stack is deliberately small:

- Node 22 HTTP, URL, Web Crypto, and static-file primitives behind the framework server adapter;
- strict TypeScript 6 and existing Zod contracts;
- React and React DOM rendered on the server through React Router framework mode, using progressive-enhancement form/fetch actions and no client state library, component library, CSS framework, or server-action shortcut around the M06 command service;
- PostgreSQL through the existing `pg` adapter conventions;
- exact-pinned React, React DOM, React Router framework/Node adapter packages and `jose` for OIDC JWT/JWK verification; issuer discovery is configuration, not source-controlled trust;
- exact-pinned `@playwright/test` and `@axe-core/playwright` development dependencies for real Chromium keyboard, focus, responsive, zoom, accessibility, and browser-bypass tests;
- Vitest and the existing deterministic object-storage/PostgreSQL test harnesses.

No production identity vendor is selected. Approval of this specification authorizes the named dependencies and lockfile change only if implementation is separately authorized; it does not authorize network access, account creation, a paid plan, deployment, or a live provider. The exact Playwright version pins the Chromium revision. A repository script installs that revision, records/verifies its revision and executable fingerprint, and uses a cache keyed by lockfile hash plus revision in CI/source-only verification; missing, mismatched, or unlaunchable Chromium fails before E2E. The implementation may download this free test artifact during the separately authorized dependency/bootstrap step, but cannot use a hosted browser or paid service. Substituting Next.js, another web framework, a managed-auth SDK, another JWT library, or another browser harness requires specification review.

## 3. Module and dependency boundaries

`@ai-ark/contracts` owns schemas and types only. `@ai-ark/security` owns authentication/session/authorization policies and inward-facing ports. `@ai-ark/audit` owns append-only event contracts and a write port. `@ai-ark/editorial` owns review state, decisions, notes, blockers, and commands. `@ai-ark/publication` owns approval assembly, immutable snapshots, pointer transitions, and outbox intent. `@ai-ark/ui` owns React server components, safe view models, and progressive-enhancement helpers. PostgreSQL/OIDC/object-store implementations remain infrastructure adapters in the existing infrastructure package unless dependency rules require a narrowly named adapter package. `apps/editorial` is framework routing/composition only.

Allowed direction is:

```text
apps/editorial -> ui -> editorial/publication/security -> contracts
apps/editorial -> infrastructure adapters -> inward-owned ports
publication -> editorial/security/audit/contracts
editorial -> security/audit/contracts
```

Forbidden edges include browser-to-PostgreSQL/object storage/OIDC token endpoint; UI-to-database/provider SDK; M01/M02/M04/M05-to-M06; provider/worker-to-approval command; publication-to-GitHub/AI; and source bytes-to-template/code/instructions. Every new package is registered in dependency-boundary checks; unknown packages fail closed.

## 4. Authentication, session, and authorization contract

### 4.1 Principals and adapters

An authenticated principal is `{principalId, issuer, subject, sessionId, authTime, expiresAt, assurance, firstInvitationId, roleAssignmentsVersion}`. `principalId` is a stable opaque ID bound by a unique `(issuer, subject)` pair. Email, display name, and provider group claims confer no role and are not canonical authorization inputs. First sign-in requires one active, unexpired, single-use invitation bound to exact issuer and subject; the invitation is consumed once when the principal is created. Later sign-ins require the existing active principal and no new invitation. Invitation delivery is external/manual deployment work; validation, first-use consumption, and revocation are M06 domain/API behavior.

`AuthenticatorV1` has exactly two adapters:

1. `OidcAuthenticatorV1` is a real authorization-code-with-PKCE verifier adapter. It validates state, nonce, PKCE binding, exact redirect URI, an issuer allowlist entry, exact audience/authorized party, signature against cached JWKs, `iss`, `sub`, `aud`, `azp`, `exp`, `iat`, optional `nbf`, maximum token age, and configured assurance. It rejects `none`, symmetric-algorithm confusion, unknown algorithms/keys, missing claims, clock-skew excess, multi-issuer substitution, token replay, and discovery/JWK failure. Authorization reads only local durable invitations and role assignments. Tokens and authorization codes are never persisted or logged. A production issuer is deployment configuration, but the adapter and offline protocol tests are M06 implementation—not a fake-auth substitute.
2. `TestAuthenticatorV1` accepts only short-lived HMAC-signed fixture assertions from an injected test key. Construction is impossible unless `NODE_ENV === "test"` and an explicit test-mode flag is true. The default/production composition root never imports or conditionally falls back to it. Unsigned headers such as `X-User`, environment role lists, and query-string principals are forbidden.

If no production issuer is configured, non-test startup fails `AUTH_PROVIDER_UNCONFIGURED`; it never starts an anonymous or test-auth server. Offline gates use an in-process fake OIDC issuer/JWK set and the test adapter separately. No required gate calls the internet.

After authentication, the server atomically creates the principal and consumes its invitation only on first sign-in, then issues an opaque, random 256-bit `__Host-m06-session` cookie whose SHA-256 hash alone is stored. Later sign-ins create a session for the existing principal without touching invitation state. Production cookie attributes are `HttpOnly; Secure; SameSite=Strict; Path=/` with no `Domain`, and a maximum eight-hour lifetime capped by upstream token expiry. Only the explicit loopback HTTP test harness may instead use visibly test-only names `m06-test-session` and `m06-test-preauth` without `Secure`; production composition rejects those names/configuration. Login rotates the identifier; logout, principal disablement, invitation revocation before consumption, and role change revoke sessions. Session lookup checks absolute expiry, 30-minute idle expiry, revocation, principal status, and `roleAssignmentsVersion` on every command. Query endpoints may cache authorization for at most one request. Privileged commands `APPROVE_INTERNAL`, `OVERRIDE_SOFT_BLOCKER`, `HIDE_OR_REVOKE`, and `ROLE_MANAGE` require configured MFA-capable assurance (`acr`/`amr`) no older than 15 minutes; unsupported or absent assurance denies rather than downgrades.

The first Admin uses one fail-closed bootstrap path. Non-test startup with zero active global Admin assignments requires `M06_BOOTSTRAP_ISSUER`, `M06_BOOTSTRAP_SUBJECT`, and a one-time 256-bit bootstrap nonce supplied through validated secret input; missing/partial values fail startup. The OIDC callback must match issuer/subject, fresh MFA, PKCE/state/nonce, and the nonce presented once through a loopback-only bootstrap form. Under the global-auth lock, the server rechecks that no principal, invitation, role assignment, or prior bootstrap event exists; it creates the principal, one immutable consumed bootstrap invitation, and one global Admin assignment, writes the audit event, revokes the nonce, and commits atomically. Any second/concurrent bootstrap returns `BOOTSTRAP_ALREADY_COMPLETED`. Test mode uses a separate injected fixture. Bootstrap configuration grants no continuing role authority and is rejected after completion.

Pre-session OIDC uses a separate exact protocol. `GET /auth/oidc/start` accepts no query except a closed return target, creates server-side `{transactionId,stateHash,nonceHash,pkceVerifierHash,sealedPkceVerifier,issuer,returnTarget,expiresAt}` with five-minute expiry, and sets a signed random-handle `__Host-m06-preauth` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/; no Domain; Max-Age=300`) before a 303 redirect. `sealedPkceVerifier` is encrypted under a process secret or held in an equivalently protected one-time server record keyed by the opaque cookie; plaintext is never logged, persisted outside that record, or returned. `GET /auth/oidc/callback` accepts only `code`, `state`, and optional protocol `iss`; it requires the cookie, exact state/verifier hash, issuer, nonce, redirect URI, and unsealed verifier, marks the transaction consumed before exchange, and deletes verifier material/cookie on success, failure, or expiry. Replay is rejected. It issues either the authenticated session or a fresh five-minute pre-auth transaction/cookie bound to the verified bootstrap principal and renders no product data. The loopback test exception uses only `m06-test-preauth`; production requires `__Host-` semantics.

`POST /auth/bootstrap` is the sole pre-session state-changing exception. It requires `application/x-www-form-urlencoded`, exact HTTPS/loopback Origin, the verified bootstrap pre-auth cookie, the one-time bootstrap nonce, and a distinct 256-bit pre-auth CSRF value bound into that cookie/server transaction; it rejects JSON, missing Origin, reused values, and cross-site navigation. All post-session state-changing routes, including logout and `/internal` commands, require exact Origin, `application/json`, and a distinct per-session 256-bit CSRF token in a custom header. OIDC callback is the only cross-site top-level GET accepted; it is protected by state/nonce/PKCE and one-time cookie rather than session CSRF. CORS is disabled. Responses set a restrictive CSP, `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, no-referrer, no-store for authenticated/evidence responses, and no source text in error bodies.

### 4.2 Roles and capabilities

Roles are closed: `ADMIN`, `EDITOR`, `TECHNICAL_REVIEWER`, `VALIDATION_RESEARCHER`, `VIEWER`. Role assignment is scoped to `GLOBAL` or one `RESOURCE`; M06 does not implement organization scope. A resource-scoped assignment never authorizes another Resource. Multiple assignments union only their explicitly listed capabilities.

| Capability                  |            ADMIN |            EDITOR |     TECHNICAL_REVIEWER |            VALIDATION_RESEARCHER |                           VIEWER |
| --------------------------- | ---------------: | ----------------: | ---------------------: | -------------------------------: | -------------------------------: |
| `REVIEW_READ`               |              yes | assigned Resource |      assigned Resource | assigned Resource, approved only | assigned Resource, approved only |
| `EVIDENCE_SUMMARY_READ`     |              yes | assigned Resource |      assigned Resource | assigned Resource, approved only |                               no |
| `SOURCE_TEXT_READ`          |              yes | assigned Resource |      assigned Resource |                               no |                               no |
| `RESTRICTED_EVIDENCE_READ`  |              yes |                no |      assigned Resource |                               no |                               no |
| `NONTECHNICAL_FIELD_DECIDE` |              yes | assigned Resource |                     no |                               no |                               no |
| `TECHNICAL_FIELD_DECIDE`    |              yes | assigned Resource |      assigned Resource |                               no |                               no |
| `REVIEW_REJECT`             |              yes | assigned Resource |      assigned Resource |                               no |                               no |
| `APPROVE_INTERNAL`          |              yes | assigned Resource | conditional delegation |                               no |                               no |
| `OVERRIDE_SOFT_BLOCKER`     |              yes |                no | conditional delegation |                               no |                               no |
| `HIDE_OR_REVOKE`            |              yes | assigned Resource |                     no |                               no |                               no |
| `ROLE_MANAGE`               | yes, global only |                no |                     no |                               no |                               no |

`ADMIN` is not a database owner and cannot bypass blockers, OCC, evidence validation, or immutability. `submit source`, `resolve identity`, `browse approved Skills`, and `view validation metrics` are known architecture capabilities but have no M06 command/UI: source submission and identity resolution remain predecessor flows; browse/metrics belong to M07/M09. They must not be silently mapped to M06 permissions.

Object authorization resolves the draft lineage to exactly one `resourceIdentityId`; unresolved identity yields no object grant. State authorization is evaluated after row locks: field commands require an `OPEN` review; approval requires `READY_FOR_APPROVAL`; reject requires `OPEN` or `READY_FOR_APPROVAL`; hide/revoke requires a current `INTERNAL_APPROVED` snapshot. A principal may not approve a review on which it made any material decision or blocker override; a second authorized principal must approve. `ACCEPT` is material for separation of duties.

Technical Reviewer approval is conditional, not implicit in the role. It requires an active, unexpired, Resource-and-review-specific `TECHNICAL_APPROVAL_DELEGATION` granted by a different global Admin; completed effective Editor decisions on every nontechnical material field; no decision or override by the approving Technical Reviewer; MFA assurance; no open hard blocker; and one valid effective override for every open soft blocker. Technical Reviewer override likewise requires an active Resource/review/blocker-code-specific `SOFT_BLOCKER_OVERRIDE_DELEGATION` granted by a different global Admin. Delegations are append-only, one-use, maximum 24 hours, auditable, and cannot be self-granted, role-claim-derived, wildcarded, or extended. Revocation or assignment/delegation version change races approval under the same locks and wins by invalidating stale authorization.

Invitation, role, and delegation changes are API/domain-capable and tested but have no M06 management UI. They require a different global `ADMIN`, MFA assurance, expected assignment-set version, idempotency key, reason, target principal, exact scope, expiry where applicable, and audit. The target cannot authorize its own grant. Removing the last active global Admin is rejected. Self-assigned or newly elevated changes revoke existing sessions; reauthentication is mandatory.

## 5. Upstream handoff and source retrieval

### 5.1 M05 draft adoption

Existing `DraftPersistencePortV1.readRevision` returns only a `DraftRevisionV1`, and `AcceptedBindingReadPortV1` does not return the retained M05 request/policy/input closure. M06 therefore adds the inward-owned historical read operation `HistoricalDraftClosureReadPortV1.readVerifiedClosure(revisionId, expectedRecordFingerprint, expectedInputFingerprint)`. It is implemented by extending the existing M05 PostgreSQL adapter and validators, not by composing partial public results or querying from M06.

The only successful result is `{kind:"FOUND",closure}` where `closure` has exact schema `{schemaVersion:"M05_HISTORICAL_DRAFT_CLOSURE_V1",canonicalRequest:GenerateDraftRequestV1,draftRevision:DraftRevisionV1,acceptedBindingSnapshot:AcceptedBindingSnapshotV1,policyArtifacts:M05PolicyArtifactsV1,inputManifest:M05InputManifestV1,canonicalInput:{schemaVersion:"M05_PERSISTED_INPUT_V1",source:AcceptedBindingSnapshotV1,policy:M05PolicyArtifactsV1},canonicalInputSha256,canonicalRequestFingerprint,inputFingerprint,sourceFingerprint,policyFingerprint,generationFingerprint,outputFingerprint,recordFingerprint}`. Closed non-success arms are `NOT_FOUND`, `EXPECTED_REVISION_MISMATCH`, `AUTHORITY_INVALID`, `INTEGRITY_FAILED`, and `UNAVAILABLE`; none returns partial bytes.

Fingerprint meanings and preimages exactly reuse M05: `canonicalRequestFingerprint = H(C(canonicalRequest))`; `canonicalInputSha256 = H(C(canonicalInput))` and equals the input manifest payload hash; `sourceFingerprint = H(C(acceptedBindingSnapshot))`; `policyFingerprint = H(C({policyVersion,methodologyVersion,promptBundleVersion,promptArtifactSha256,atomTemplateArtifactSha256,providerConfigFingerprintOrNull}))`; `inputFingerprint = H(C({schemaVersion:"M05_INPUT_V1",sourceFingerprint,policyFingerprint}))`; `generationFingerprint = H(C({schemaVersion:"M05_GENERATION_V1",inputFingerprint,mode:canonicalRequest.mode,regenerationToken:canonicalRequest.regenerationToken}))`; `outputFingerprint = H(C({schemaVersion:"M05_OUTPUT_V1",label:draftRevision.label,state:draftRevision.state,sections:draftRevision.sections,provenanceIndex:draftRevision.provenanceIndex}))`; the draft record fingerprint is `H(C(draftRevision excluding its recordFingerprint))`; and closure `recordFingerprint = H(C(closure excluding only recordFingerprint))`.

The adapter runs one repeatable-read, read-only transaction through the existing M05 principal; loads the request, revision, input manifest/chunks, and referenced M04 accepted binding; validates every canonical byte, chunk/order/hash, request/revision/input/generation association, policy artifact hash/config, source closure, aliases, and all M04/M03/M02 lineage with the existing validators; and recomputes every listed fingerprint. For every same fingerprint/ID association it compares canonical bytes, not hashes alone; any byte-distinct match is `INTEGRITY_FAILED`/content-hash collision, never adoption. The M05 stored canonical input is the authority for `policyArtifacts` and `acceptedBindingSnapshot`; caller-supplied policy/input is forbidden. The M06 service receives only the verified value, never M04/M05 SQL credentials or write methods.

Opening a review copies the complete canonical closure into M06 immutable chunks. `reviewSourceFingerprint = H(C(closure))`. No current provider, mutable policy registry, regeneration, or “latest draft” lookup is required. A missing/corrupt/byte-distinct association fails before any review row is written.

### 5.2 Existing Resource/ResourceVersion reconciliation

The approval transaction must reference the exact M02 `resource_identities.id` and `resource_version_identities.id` already named by M05 provenance. A read-only preflight may produce UI blockers, but only a second validation inside the approval transaction is authoritative. Migration 005 installs the explicit locking/read overlay in §12. Inside the same SERIALIZABLE transaction and physical PostgreSQL connection used for M06 writes, `IdentityReadPortV1` invokes the existing `m03_m04_lock_predecessor_shared()` global fence, then re-reads and validates:

- Resource status is `ACTIVE`, version status is `IDENTITY_RESOLVED`, and the version belongs to the Resource;
- candidate/handoff/source link/observation and source snapshot/revision remain the immutable lineage copied by M05;
- version content fingerprint and canonical payload equal the verified predecessor closure;
- duplicate/fork/mirror dispositions and any supersession do not make this lineage ambiguous or stale;
- expected M02 record versions match the review source guard.

M06 stores the predecessor IDs and expected record versions as guards but creates no M02 row, mutates no M02 row, and receives no M02 write privileges. It receives only the exact SELECT overlay in §12. `create or attach Resource/ResourceVersion` from the broad prompt is satisfied by validated attachment to these existing identities. Reconciliation failure creates or reopens the typed blocker; it never manufactures a replacement identity.

### 5.3 Raw source/evidence retrieval

`SourceEvidenceReadPortV1` exposes `listRetainedEntries`, `readRetainedDocument`, and `readEvidenceLocator`. Every call requires the authorized principal context, exact `sourceSnapshotId`, exact immutable revision, Resource scope, and an M04 EvidenceItem/source-reference ID for restricted excerpt access. The adapter verifies M01 source-entry/document metadata, object key/content fingerprint, byte length, UTF-8 disposition, M04 locator ownership, and source-snapshot lineage before returning bytes.

The file tree lists only retained M01 entries. A selected file is readable only if the retained object exists and passes its original fingerprint; otherwise the UI shows `SOURCE_BYTES_UNAVAILABLE` and the approval blocker remains. Binary, excluded, oversized, unsafe, secret, credential, token, private-key, personal-contact, and non-retained entries are metadata-only with sensitive locator/value redacted. Raw excerpts are bounded to 16 KiB and 400 lines per response, escaped as text, never interpreted as HTML/Markdown, never provider input, and never included in logs/audit metadata. Pagination uses a signed server cursor bound to snapshot/document/byte range. Restricted access emits an audit event before bytes are returned; audit failure denies the read.

Authorization is exact. `EVIDENCE_SUMMARY_READ` returns only IDs, nonsensitive locator type, content hash, Claim/support metadata, and unavailable/redacted state; it never returns source text. `SOURCE_TEXT_READ` returns bounded ordinary retained windows only when the M04 EvidenceItem is `INTERNAL_EVIDENCE`, `displayAuthorization` remains `NOT_GRANTED`, and the safety classifier finds no sensitive class. Secret, credential, API/session token, private key, recovery code, or personal-contact content is always `WITHHELD` for every role, including Admin; its locator/value is absent from responses and audit metadata. `RESTRICTED_EVIDENCE_READ` applies only to non-secret sensitive technical text, such as a security finding, internal architecture detail, or non-public configuration shape containing none of the always-withheld classes. Editor sees a redacted placeholder for that restricted technical text; Technical Reviewer/Admin may request it. Validation Researcher receives summary metadata for approved records only; Viewer receives neither summary nor source. Every text read is object/state checked and audited before return.

The M05 persisted source closure may prove evidence lineage and render draft provenance, but it does not authorize arbitrary file reads. No M06 table stores a second unrestricted repository archive. Offline tests use deterministic retained objects; production object-store credentials/configuration and live source retrieval remain deployment scope.

## 6. Canonical entities and closed states

All IDs are opaque content IDs or random 128-bit identifiers with fixed prefixes. All canonical JSON uses the repository canonicalizer and exact schemas; hashes are lowercase SHA-256. Times are server-generated UTC millisecond timestamps and never participate in content identity unless explicitly listed.

### 6.1 EditorialReview

`EditorialReviewV1` is `{reviewId,draftRevisionId,draftRecordFingerprint,reviewSourceFingerprint,resourceIdentityId,resourceVersionIdentityId,sourceSnapshotId,sourceRevision,state,recordVersion,decisionSetVersion,blockerSetVersion,openedBy,openedAt,readyAtOrNull,closedAtOrNull}`.

States are closed:

```text
OPEN
READY_FOR_APPROVAL
APPROVED
REJECTED
SUPERSEDED
```

Transitions are `OPEN -> READY_FOR_APPROVAL -> APPROVED`, `OPEN|READY_FOR_APPROVAL -> REJECTED`, and `OPEN|READY_FOR_APPROVAL -> SUPERSEDED` when a separately opened successor review is approved or the exact predecessor identity becomes invalid. `APPROVED` and `REJECTED` are terminal. A review has one draft revision and cannot rebase. At most one nonterminal review exists per draft revision and at most one `READY_FOR_APPROVAL` review exists per ResourceVersion.

### 6.2 DraftField and field registry

M06 does not mutate the M05 DraftRevision. `DraftFieldV1` groups the ordered M05 items derived from one source field at deterministic address `{sectionKey,sourceFieldKey,fieldPath:"items[*].text"}`. `fieldKey = sectionKey + "/" + sourceFieldKey + "/items[*].text"`; maximum 300 UTF-8 bytes. Atom membership/order is recomputed from the copied accepted-binding closure and must exactly equal the M05 section items with that provenance. This makes `EDIT` a meaningful whole-atom selection/reorder operation without permitting edits inside a factual atom. Non-item paths are classified separately below. Unknown paths are schema invalid.

The frozen `M06_FIELD_REGISTRY_V1` is exhaustive. Every `items[].text` field is material and uses `EditProgramV1`; authorization and hide policy derive from the verified atom's M03 source field, never from prose inspection:

| M05 section         | Permitted source field(s)                                                             | Class / capability                         |
| ------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------ |
| `IDENTITY`          | `canonical_skill_name`, `creator_candidates`, `organization_candidates`, `categories` | nontechnical / `NONTECHNICAL_FIELD_DECIDE` |
| `IDENTITY`          | `version`, `source_revision`, `license`                                               | technical / `TECHNICAL_FIELD_DECIDE`       |
| `OUTCOME_STATEMENT` | `outcome_candidate`                                                                   | nontechnical / `NONTECHNICAL_FIELD_DECIDE` |
| `BEST_FOR`          | `target_user_candidates`, `tasks`, `use_cases`                                        | nontechnical / `NONTECHNICAL_FIELD_DECIDE` |
| `NOT_IDEAL_FOR`     | `limitations`                                                                         | technical / `TECHNICAL_FIELD_DECIDE`       |
| `CAPABILITIES`      | `capabilities`                                                                        | technical / `TECHNICAL_FIELD_DECIDE`       |
| `SUGGESTED_TASKS`   | `tasks`                                                                               | nontechnical / `NONTECHNICAL_FIELD_DECIDE` |
| `USE_CASES`         | `use_cases`                                                                           | nontechnical / `NONTECHNICAL_FIELD_DECIDE` |
| `INSTALLATION`      | `installation`, `configuration`                                                       | technical / `TECHNICAL_FIELD_DECIDE`       |
| `COMPATIBILITY`     | `compatibility`                                                                       | technical / `TECHNICAL_FIELD_DECIDE`       |
| `DEPENDENCIES`      | `dependencies`, `external_services`                                                   | technical / `TECHNICAL_FIELD_DECIDE`       |
| `PERMISSIONS`       | `permissions`                                                                         | technical / `TECHNICAL_FIELD_DECIDE`       |
| `LIMITATIONS`       | `limitations`                                                                         | technical / `TECHNICAL_FIELD_DECIDE`       |
| `MAINTENANCE`       | `maintenance_signals`                                                                 | technical / `TECHNICAL_FIELD_DECIDE`       |

The synthetic `SOURCE_AND_EVIDENCE/items[].text` provenance item, every section `key`, `state`, and `omittedItemCount`, and item `atomId`, `templateId`, Claim/evidence ID arrays, classes/statuses/display class, and qualifiers are `PRESENTATION_OR_PROVENANCE`: immutable, server-rendered, required as applicable, and never a decision target. Any section/source-field/path combination absent from the table is `SCHEMA_INVALID`; there is no fallback classification.

Hide policy is mechanical and closed. Recompute the M05 mandatory flag from the copied accepted-binding closure and M05 registry: every `limitations` or `installation` atom, every atom with a qualifier, and the first retained atom covering each material requirement `identity`, `attribution`, `version`, `license`, `purpose`, `capabilities`, `installation`, `dependencies`, `permissions`, `compatibility`, and `limitations` is `REQUIRED_NO_HIDE`. `source_revision` and the synthetic provenance item are also `REQUIRED_NO_HIDE`. Every other material item is `OPTIONAL_HIDE`; hiding it removes the entire atom and provenance from approved content, never part of its text. `ACCEPT` and `EDIT` require the capability in the table; `REJECT`, `MARK_UNSUPPORTED`, `REQUEST_EVIDENCE`, `REQUEST_CREATOR_CLARIFICATION`, and `HIDE` require the same field capability. Registry artifact bytes and SHA-256 are versioned and stored with the review/publication.

### 6.3 FieldReviewDecision and edits

Decision values are exactly:

```text
ACCEPT
EDIT
REJECT
MARK_UNSUPPORTED
REQUEST_EVIDENCE
REQUEST_CREATOR_CLARIFICATION
HIDE
```

Each decision is immutable and append-only: `{decisionId,reviewId,fieldKey,ordinal,supersedesDecisionIdOrNull,decision,replacementOrNull,reasonCode,noteOrNull,evidenceItemIds,claimIds,reviewerId,baseReviewVersion,baseFieldVersion,decidedAt,recordFingerprint}`. One effective decision per field is the tail of a linear supersession chain; forks are rejected by OCC. Prior decisions remain inspectable.

Closed semantics:

- `ACCEPT`: exact original field value becomes publishable; replacement is null; all original qualifying Claim/evidence links remain.
- `EDIT`: replacement is exact `EditProgramV1 {schemaVersion:"M06_EDIT_PROGRAM_V1",fieldKey,selectedAtomIds,joinLiteralOrNull,programFingerprint}`. `selectedAtomIds` is a nonempty, ordered, unique subset of the atoms already bound to this field, and it must contain every `REQUIRED_NO_HIDE` atom; only `OPTIONAL_HIDE` atoms may be omitted. Reordering is represented only by that array. `joinLiteralOrNull` is null iff one atom, otherwise one of `" "`, `", "`, `"; "`, `" — "`, or `". "`. `programFingerprint = H(C(program without programFingerprint))`. No operation changes or merges atom bytes, case, spelling, qualifiers, or citations. The join literal is a presentation separator between separately stored per-atom output items, not a new grouped factual string. The server rejects a missing required atom or another field's atom. Grammar correction, new wording, new URLs, or new facts require a new upstream Claim/draft and return `EDIT_REQUIRES_NEW_CLAIM`.
- `REJECT`: field is not publishable and closes the review only through the separate reject-review command; it never silently means hide.
- `MARK_UNSUPPORTED`: field is excluded and creates `UNSUPPORTED_MATERIAL_CLAIM` when material.
- `REQUEST_EVIDENCE`: nonterminal, excludes the field, and creates `UNSUPPORTED_MATERIAL_CLAIM`; M06 has no command to create evidence.
- `REQUEST_CREATOR_CLARIFICATION`: nonterminal, excludes the field, and creates `CREATOR_CLARIFICATION_REQUIRED`; it sends no message and records no contact data.
- `HIDE`: excludes a non-required field from assembly. Hiding a required/material registry field creates the corresponding blocker and cannot be used to evade evidence requirements.

Each rendered edit item retains its original M05 byte/scalar limit; separators do not create a grouped replacement string or permit exceeding the aggregate M05 draft/item limits. Output cannot introduce a character absent from an atom or trusted separator. Notes are optional, 1–2,000 UTF-8 bytes, internal, escaped, and must not contain secrets or personal contact data. Arrays preserve registry order, are duplicate-free, and obey M05 item limits. HTML, Markdown execution, new URLs, control characters other than permitted whitespace, lone surrogates, and bidirectional control characters are rejected. No free-form AI rewrite is called.

Reason codes are closed: `SOURCE_CONFIRMED`, `COPY_CLARIFIED`, `DUPLICATE_REMOVED`, `OUT_OF_SCOPE_REMOVED`, `EVIDENCE_INSUFFICIENT`, `SOURCE_CONFLICT`, `IDENTITY_UNRESOLVED`, `LICENSE_UNRESOLVED`, `SAFETY_WITHHELD`, `CREATOR_INPUT_REQUIRED`, `TECHNICAL_CORRECTION`, `REVIEW_REJECTED`.

### 6.4 ReviewerNote

Notes are immutable append-only records, optionally scoped to one field/blocker, with the same text limits and safety treatment. A note has no decision, blocker-resolution, evidence, identity, or approval authority.

### 6.5 ReviewBlocker

Blockers use an immutable occurrence/transition chain for semantic key `(reviewId, blockerCode, subjectKey, policyVersion)`. `ReviewBlockerV1` is exactly `{blockerRecordId,occurrenceId,reviewId,blockerCode,subjectKey,policyVersion,occurrenceOrdinal,transitionOrdinal,priorBlockerRecordIdOrNull,supersedesOccurrenceIdOrNull,state,conditionFingerprint,createdAt,recordFingerprint}`. The first `OPEN` has occurrence/transition ordinals `1/1`, null prior and null supersedes. A derived resolution appends `RESOLVED` with the same occurrence ID/ordinal, transition ordinal `2`, and the OPEN record as prior. If the condition later becomes true, reopening appends a new occurrence with occurrence ordinal previous plus one, transition ordinal `1`, the preceding RESOLVED tail as prior, and its occurrence ID as supersedes; it never mutates or reuses the old occurrence. No other transition or ordinal is valid. Resolution is derived only when the underlying condition becomes false under the same approval preflight. Manual deletion is forbidden.

The current tail is the unique record reached by following the complete contiguous prior-record chain from ordinal `1/1`; a maximum ordinal query alone is not authoritative. Only a current tail in `OPEN` is an effective blocker. `BlockerOverrideV1` is immutable and append-only: `{overrideId,reviewId,blockerOccurrenceId,openBlockerRecordId,openBlockerRecordFingerprint,blockerCode,reasonCode,note,visiblePublicationNote,authorizedByPrincipalId,delegationIdOrNull,baseReviewVersion,baseBlockerSetVersion,createdAt,recordFingerprint}`. It is accepted only for the exact current OPEN occurrence of a soft code in §8, remains visible in the immutable publication note set, and is revalidated against that same occurrence and OPEN-record fingerprint during approval. Resolution makes it ineffective; a reopened occurrence requires a new override, so an old override can never carry forward. It never changes the blocker condition or resolves a hard blocker.

## 7. Commands, queries, results, and limits

Every command uses schema version `M06_COMMAND_V1`, request ID, opaque 1–200 UTF-8-byte idempotency key using the M04 reversible database encoding, expected object versions, and the authenticated session-derived actor. Actor identity and actor role claims in request bodies are forbidden. Administrative commands may carry the authorized target principal, role, Resource scope, invitation subject, or delegation scope; the server derives the actor and validates every target/scope. Raw request ceiling is 65,536 UTF-8 bytes; approval ceiling is 16,384 bytes because it contains only guards and intent. Commands are:

```text
OpenReview
RecordFieldDecision
AddReviewerNote
EvaluateReview
OverrideSoftBlocker
RejectReview
ApproveInternalPublication
HideInternalPublication
RevokeInternalPublication
InvitePrincipal
RevokeInvitation
AssignRole
RevokeRole
GrantDelegation
RevokeDelegation
```

`OpenReview` requires exact draft revision/fingerprint and expected Resource/ResourceVersion/source lineage. `RecordFieldDecision` requires expected review version and expected field version. `EvaluateReview` deterministically rebuilds blockers and moves to `READY_FOR_APPROVAL` only when every material field has an effective terminal `ACCEPT`, valid `EDIT`, or permitted `HIDE`, no hard blocker is open, and every open soft blocker has one valid effective override. `OverrideSoftBlocker` requires the exact blocker, versions, closed reason, 1–500-scalar internal explanation, 1–300-scalar visible publication note, MFA, and the capability/delegation in §4. `ApproveInternalPublication` requires expected review/decision/blocker/override versions, expected current pointer version, and separation-of-duty confirmation derived server-side. Hide/revoke commands require expected pointer and snapshot versions plus a closed reason code.

Query routes are limited to one authorized object:

```text
GET  /internal/editorial-reviews/{reviewId}
GET  /internal/editorial-reviews/{reviewId}/source-entries
GET  /internal/editorial-reviews/{reviewId}/source-documents/{documentId}
GET  /internal/editorial-reviews/{reviewId}/evidence/{evidenceItemId}
GET  /internal/publication-snapshots/{snapshotId}
```

Routes are exact:

```text
GET  /auth/oidc/start
GET  /auth/oidc/callback
POST /auth/bootstrap
POST /auth/logout
POST /internal/editorial-reviews
POST /internal/editorial-reviews/{reviewId}/fields/{fieldKey}/decisions
POST /internal/editorial-reviews/{reviewId}/notes
POST /internal/editorial-reviews/{reviewId}/evaluate
POST /internal/editorial-reviews/{reviewId}/blockers/{blockerId}/override
POST /internal/editorial-reviews/{reviewId}/reject
POST /internal/editorial-reviews/{reviewId}/approve
POST /internal/publication-snapshots/{snapshotId}/hide
POST /internal/publication-snapshots/{snapshotId}/revoke
POST /internal/admin/invitations
POST /internal/admin/invitations/{invitationId}/revoke
POST /internal/admin/principals/{principalId}/roles
POST /internal/admin/principals/{principalId}/roles/{assignmentId}/revoke
POST /internal/admin/delegations
POST /internal/admin/delegations/{delegationId}/revoke
```

Only `/auth/oidc/start`, `/auth/oidc/callback`, and the one-time `/auth/bootstrap` protocol step can precede a session; they use no product-data query and follow §4. All `/internal` routes authenticate first. No generic resource list, skill slug route, search route, or public route exists. Responses are strict discriminated results: `ACCEPTED`, `REJECTED`, `CONFLICT`, `MALFORMED`, `FAILED`. They contain safe codes and current opaque versions only, never SQL/provider errors, token claims, source text, role-assignment internals, or existence-revealing distinctions for unauthorized callers.

Malformed codes: `REQUEST_TOO_LARGE`, `JSON_INVALID`, `SCHEMA_INVALID`, `CSRF_INVALID`. Authentication codes: `AUTH_REQUIRED`, `AUTH_INVALID`, `AUTH_EXPIRED`, `SESSION_REVOKED`, `AUTH_PROVIDER_UNCONFIGURED`, `INVITATION_REQUIRED`, `INVITATION_REVOKED`, `MFA_ASSURANCE_REQUIRED`, `BOOTSTRAP_CONFIGURATION_INVALID`, `BOOTSTRAP_ALREADY_COMPLETED`. Authorization codes: `ROLE_NOT_AUTHORIZED`, `OBJECT_NOT_AUTHORIZED`, `STATE_NOT_AUTHORIZED`, `DELEGATION_REQUIRED`, `DELEGATION_EXPIRED`, `SEPARATION_OF_DUTIES_REQUIRED`. Conflict codes: `REVIEW_CONFLICT`, `FIELD_CONFLICT`, `POINTER_CONFLICT`, `AUTHORIZATION_CONFLICT`, `IDEMPOTENCY_KEY_REUSED`. Domain rejection codes: `DRAFT_NOT_FOUND`, `DRAFT_INTEGRITY_FAILED`, `IDENTITY_RECONCILIATION_FAILED`, `SOURCE_BYTES_UNAVAILABLE`, `FIELD_UNKNOWN`, `DECISION_INVALID`, `EDIT_REQUIRES_NEW_CLAIM`, `BLOCKER_NOT_OVERRIDABLE`, `BLOCKERS_OPEN`, `REVIEW_NOT_READY`, `PUBLICATION_NOT_CURRENT`, `LAST_ADMIN_REMOVAL_FORBIDDEN`. Failure codes: `PERSISTENCE_UNAVAILABLE`, `PERSISTENCE_INTEGRITY_FAILED`, `AUDIT_UNAVAILABLE`, `CAPACITY_EXCEEDED`, `SERIALIZATION_RETRY_EXHAUSTED`, `CONTENT_HASH_COLLISION`.

Maximums per review: 64 draft items inherited from M05; 256 field addresses; 1,024 decision records including superseded history; 256 notes; 256 blockers; 4,096 EvidenceItems and 81,920 evidence links in private provenance; 32 active role assignments per principal; 128 outbox attempts are operational metadata but do not affect publication state. One-over returns `CAPACITY_EXCEEDED` before writes.

Idempotency identity is the canonical tuple `{principalId,commandKind,objectScopeKind,objectScopeId,encodedKey}`; the database unique key and stored request/result include all five fields. On every lookup, including accepted replay, the server first authenticates the current session, requires the same principal, checks current principal/session/role/delegation versions, MFA freshness where required, current capability over the stored object scope, and result-read visibility. Only then does it integrity-validate canonical request/result bytes. Same tuple and byte-equal command returns the original result with `replayed:true` without re-executing the historical state transition; revoked roles/sessions/delegations or another principal receive an authorization denial with no existence/result disclosure. Same tuple/different canonical command is `IDEMPOTENCY_KEY_REUSED`. Keys in different principal/command/object scopes never alias. Unaccepted authentication/authorization/malformed attempts are not stored in command-idempotency rows, but safe denial audit is written in the applicable scope. Hash equality never replaces canonical byte equality.

## 8. Deterministic blockers and approval eligibility

Hard, non-overridable blocker codes are:

```text
NO_VALID_SKILL
AMBIGUOUS_RESOURCE_IDENTITY
MISSING_SOURCE_REVISION
UNSUPPORTED_MATERIAL_CLAIM
INSTALLATION_WITHOUT_EVIDENCE
UNRESOLVED_LICENSE_CONFLICT
DUPLICATE_UNRESOLVED
SEVERE_SOURCE_SAFETY_FINDING
SCHEMA_INVALID
CREATOR_CLARIFICATION_REQUIRED
SOURCE_BYTES_UNAVAILABLE
UPSTREAM_INTEGRITY_FAILED
INCOMPLETE_FIELD_DECISIONS
IDENTITY_VERSION_STALE
```

Soft, overridable blocker codes are exactly:

```text
NONMATERIAL_CREATOR_CLARIFICATION
NONMATERIAL_SOURCE_BYTES_UNAVAILABLE
ADVISORY_ACQUISITION_WARNING
```

A soft blocker exists only when the affected content is nonmaterial, optional, excluded from `approvedContent`, and unnecessary to validate any retained Claim/evidence association. Override requires `ADMIN` or a Technical Reviewer with the exact delegation in §4, explicit reason, audit, and a visible immutable publication note. The approver cannot be the override actor. `NONMATERIAL_SOURCE_BYTES_UNAVAILABLE` cannot substitute for the hard `SOURCE_BYTES_UNAVAILABLE`: if any retained/material assertion depends on the unavailable bytes, the hard blocker is mandatory. No policy/version may reclassify a hard code as soft without a separately approved specification change.

The evaluator begins with the M04 completeness/blocking requirement set retained by M05, recomputes field/evidence requirements from the copied immutable lineage, evaluates effective decisions, and performs current M02 status reconciliation. It does not turn missing evidence into an editorial interpretation. Material publication requires a supported qualifying Claim and at least one qualifying EvidenceItem for every factual component after edit; evidence cannot self-authorize. Installation text additionally requires installation evidence; license conflicts and severe safety findings always block. Fixed M05 placeholders cannot become approved facts.

`REQUEST_CREATOR_CLARIFICATION` on a required/material field creates hard `CREATOR_CLARIFICATION_REQUIRED`. On an optional field that is fully excluded and unnecessary to any retained assertion, it creates soft `NONMATERIAL_CREATOR_CLARIFICATION`. No request sends a message. Technical Reviewer approval permits no open hard blocker and requires a valid override for every open soft blocker; “no open blocker” never means an overridden soft blocker must disappear.

`SOURCE_BYTES_UNAVAILABLE` is required when a material decision or retained evidence link depends on bytes that cannot be fingerprint-validated; absence of unrelated arbitrary files does not block. Optional excluded bytes may produce the soft code only under the conditions above. `IDENTITY_VERSION_STALE` never silently rebinds to a newer snapshot/version. Resolving any predecessor condition requires a new approved predecessor artifact and a new review, not mutation of the copied draft.

## 9. Approval, immutable publication, pointer, and outbox

### 9.1 Approval transaction

One PostgreSQL serializable transaction, with locks acquired in unsigned UTF-8 order, must:

1. lock `global_auth_guard`, then mutable principal/session rows; validate auth-set version, session/principal status, MFA, role/delegation versions, Resource-scoped approval capability, and separation of duties;
2. on the same connection, acquire the global predecessor shared fence, then lock the existing Resource guard, current pointer, and review rows in §13 order;
3. read without locking and integrity-validate immutable auth grants/transitions, decision/blocker/override tails, review source closure, and expected set/pointer versions;
4. reconcile the exact existing M02 Resource/ResourceVersion and M04 binding lineage through the migration-005 read overlay while holding the shared fence;
5. evaluate all blockers, soft overrides, visible notes, field coverage, and every required selected atom from source records, not caller flags;
6. assemble the complete normalized approved document from effective decisions and fixed trusted presentation copy;
7. validate every material output component against Claim/EvidenceItem lineage and visibility rules;
8. create one immutable `PublicationSnapshotV1` and complete private provenance manifest;
9. link the new snapshot to `latestHistoricalSnapshotId`; append `SUPERSEDED` only when that predecessor is currently approved, otherwise retain its terminal hidden/revoked status and use the exact correction kind;
10. compare-and-swap both approved and latest-historical pointer fields to the new snapshot and increment pointer version;
11. transition the review to `APPROVED` and increment its version;
12. append audit events and one transactional outbox event;
13. commit atomically.

Any failure rolls back all thirteen effects. The browser never submits approved content, actor identity, blockers, evidence closure, status, timestamp, fingerprint, or outbox payload. At most three total serialization/deadlock attempts are allowed; the command is reauthorized and revalidated on every attempt.

### 9.2 PublicationSnapshotV1

`ApprovedContentV1` is exactly `{schemaVersion:"M06_APPROVED_CONTENT_V1",sections,visiblePublicationNotes}`. `sections` has all fourteen M05 section keys in registry order; each is `{key,state:"PRESENT"|"NOT_PROVIDED",items}`; each source-derived item is `{fieldKey,atomId,text,displayClass,qualifierCodes,separatorAfterOrNull}`. There is one item per selected atom, `text` is that atom's exact M05 text, and `separatorAfterOrNull` is the EditProgram join literal between adjacent atoms or null at the end. Items follow field-registry then selected-atom order and are unique by `(fieldKey,atomId)`, not by grouped field. The required synthetic provenance item is `{fieldKey:"SOURCE_AND_EVIDENCE/SYSTEM_PROVENANCE/items[*].text",atomId,text,displayClass:"PROVENANCE_METADATA",qualifierCodes:[],separatorAfterOrNull:null}` and is copied byte-exactly from the valid M05 draft. Total items are exactly the selected source atoms plus this existing synthetic item, at most the valid M05 maximum 64; no concatenated field text has a separate scalar budget. `visiblePublicationNotes` is the UTF-8 byte-sorted unique array of `{blockerCode,note}` from every effective soft override, maximum 256 entries; it is never omitted when an override exists. The draft label, internal notes, confidence, hidden optional atoms, and operational state are absent.

`PublicProvenanceSummaryV1` is exactly `{schemaVersion:"M06_PUBLIC_PROVENANCE_V1",sourceRevision,fieldBindings}`. `fieldBindings` has one entry per approved item in identical order and is unique by `(fieldKey,atomId)`: `{fieldKey,atomId,decisionIdOrNull,claimIds,evidenceItemIds,interpretationClass}`. The synthetic provenance item uses null decision, empty Claim/evidence arrays, and `PROVENANCE_METADATA`; other interpretation classes are `SOURCE_FACT`, `REPOSITORY_METADATA`, `STATIC_INDICATION`, `AI_OR_RULE_INFERENCE`, or `MIXED_SUPPORT`. IDs preserve the verified private closure; arrays are ordered/unique. It contains no excerpt, reviewer note, credential/contact data, raw path, or confidence.

`PrivatePublicationProvenanceV1` is exactly `{schemaVersion:"M06_PRIVATE_PUBLICATION_PROVENANCE_V1",publicationSnapshotId,reviewSourceFingerprint,fieldBindings,overrideIds,recordFingerprint}`. Each field binding is one-to-one with an approved item and unique by `(fieldKey,atomId)`: `{fieldKey,atomId,decisionIdOrNull,decisionRecordFingerprintOrNull,claimIds,evidenceLinkIds,evidenceItemIds}`. The synthetic provenance item has null decision/fingerprint and empty association arrays. `overrideIds` is the ordered exact set behind visible notes. Its record fingerprint hashes the object excluding only itself. It is internal-only and immutable.

`PublicationSnapshotV1` is exactly `{schemaVersion:"M06_PUBLICATION_SNAPSHOT_V1",publicationSnapshotId,resourceIdentityId,resourceVersionIdentityId,sourceSnapshotId,sourceRevision,draftRevisionId,editorialReviewId,predecessorPublicationSnapshotIdOrNull,replacementKind,approvedContent,publicProvenanceSummary,contentFingerprint,provenanceFingerprint,privateProvenanceFingerprint,publicationPolicyVersion:"m06-publication-policy-v1",fieldRegistryFingerprint,approvedByPrincipalId,approvedAt,recordFingerprint}`. `replacementKind` is `INITIAL`, `SUPERSEDES_APPROVED`, `CORRECTS_HIDDEN`, or `CORRECTS_REVOKED` and must match predecessor status.

`contentFingerprint = H(C(approvedContent))`; `provenanceFingerprint = H(C(publicProvenanceSummary))`; `privateProvenanceFingerprint = H(C(private provenance excluding publicationSnapshotId and recordFingerprint))`. The snapshot identity preimage is the exact snapshot object excluding only `publicationSnapshotId` and `recordFingerprint`; `publicationSnapshotId = "pub_" + H(C(identityPreimage))`. After deriving the ID, the private provenance receives it and its record fingerprint; the stored private fingerprint must still equal the prescribed preimage hash. `recordFingerprint = H(C(snapshot excluding only recordFingerprint))`. `approvedAt` is captured once before transaction retries and reused. Indexed columns must equal canonical bytea on every read. Snapshot and provenance records are append-only and immutable.

### 9.3 Publication status

Status values are exactly `INTERNAL_APPROVED`, `INTERNAL_HIDDEN`, `SUPERSEDED`, `REVOKED`. `PublicationStatusTransitionV1` is exactly `{schemaVersion:"M06_PUBLICATION_STATUS_TRANSITION_V1",transitionId,publicationSnapshotId,priorTransitionIdOrNull,fromStatusOrNull,toStatus,reasonCode,actorPrincipalId,occurredAt,recordFingerprint}`. `reasonCode` is `INITIAL_APPROVAL`, `NEW_APPROVED_REVISION`, `EDITORIAL_HIDE`, `EVIDENCE_REVOKED`, `SAFETY_REVOKED`, or `IDENTITY_REVOKED`, constrained to its transition. The identity preimage excludes `transitionId` and `recordFingerprint`; `transitionId = "pst_" + H(C(identityPreimage))`; `recordFingerprint = H(C(record excluding recordFingerprint))`. Allowed transitions are null→approved, approved→superseded, approved→hidden, and approved→revoked. Hidden, superseded, and revoked are terminal; corrections create a new snapshot rather than transitioning the old one.

The one mutable `current_publications` row per Resource is `{resourceIdentityId,approvedSnapshotIdOrNull,latestHistoricalSnapshotIdOrNull,latestHistoricalStatusOrNull,latestTransitionIdOrNull,pointerVersion}` and is created with null pointers by `OpenReview`. Initial approval requires all four historical fields null and sets both snapshot IDs. Hide/revoke clears only `approvedSnapshotIdOrNull` and preserves latest historical identity/status. A later correction sets `predecessorPublicationSnapshotIdOrNull = latestHistoricalSnapshotIdOrNull`; it uses `SUPERSEDES_APPROVED` and appends an old-snapshot `SUPERSEDED` transition only when the old status is approved, or uses `CORRECTS_HIDDEN`/`CORRECTS_REVOKED` without changing the terminal old status. It then advances both pointers to the new approved snapshot. No hidden/revoked/superseded content is reachable through the approved query, while lineage remains complete.

### 9.4 Transactional outbox

`PublicationOutboxEventV1` is exactly `{schemaVersion:"M06_PUBLICATION_OUTBOX_EVENT_V1",eventId,eventType,resourceIdentityId,aggregateVersion,publicationSnapshotIds,transitionIds,payload,payloadFingerprint,createdAt,recordFingerprint}`. `eventType` is `PUBLICATION_SNAPSHOT_APPROVED_V1`, `PUBLICATION_SNAPSHOT_SUPERSEDED_AND_APPROVED_V1`, `PUBLICATION_SNAPSHOT_HIDDEN_V1`, or `PUBLICATION_SNAPSHOT_REVOKED_V1`. `payload` is exactly `{approvedSnapshotIdOrNull,latestHistoricalSnapshotId,latestHistoricalStatus,pointerVersion}`. Snapshot/transition ID arrays are ordered/unique and complete for the command. `payloadFingerprint = H(C(payload))`; event identity preimage excludes `eventId` and `recordFingerprint`; `eventId = "evt_" + H(C(identityPreimage))`; `recordFingerprint = H(C(record excluding recordFingerprint))`.

Each successful publication command inserts exactly one event. Supersede-and-approve includes old/new snapshot IDs and both transition IDs; correction after hidden/revoked includes both snapshot IDs and only the new approval transition. A dispatcher may mutate only a separate delivery lease/attempt row. Delivery is at-least-once and consumers deduplicate by event ID. Projection failure cannot roll back or corrupt canonical publication.

M06 implements the outbox and a fake/idempotent projection consumer test only. It does not create M07 directory/search projections. A test “approved preview” is assembled directly from the immutable snapshot and is not a browsing product.

## 10. Audit contract

Audit events are append-only and hash-chained by exact scope: `{eventId,scopeKind,scopeId,sequence,priorEventFingerprint,eventType,actorPrincipalIdOrSystem,sessionIdOrNull,requestId,subjectType,subjectId,occurredAt,safeMetadata,recordFingerprint}`. `scopeKind` is `GLOBAL_AUTH`, `PRINCIPAL`, or `RESOURCE`; `scopeId` is respectively the constant `global-auth`, the principal ID, or Resource ID. Bootstrap/invitation/global-role events use `GLOBAL_AUTH`; session/principal-role and pre-object authenticated denials use `PRINCIPAL`; review/evidence/publication events use `RESOURCE`. An event affecting multiple scopes writes one event per scope with distinct IDs and a shared request ID.

Each scope has one `audit_chain_heads` CAS row. Migration 005 seeds the `GLOBAL_AUTH/global-auth` head. Principal creation initializes its PRINCIPAL head while holding `global_auth_guard`; OpenReview initializes its RESOURCE head while holding the Resource command guard. Each initializer uses unique arbitration: a uniqueness loser rolls back its entire transaction, retries under the same guard, loads and byte-validates the incumbent head, and only then proceeds. No event may target an absent head. Transactions thereafter acquire existing head rows in `(scopeKind, unsigned-UTF-8 scopeId)` order, allocate the next positive sequence, bind the exact prior fingerprint, append events, and update heads atomically. First event uses sequence 1 and null prior. Anonymous sign-in denial uses the seeded GLOBAL_AUTH head, system actor, and safe request fingerprint only. Event identity is `"aud_" + H(C(event excluding eventId and recordFingerprint))`; record fingerprint hashes the record excluding only itself. Database time is captured once per command and is authoritative.

Required types are `BOOTSTRAP_COMPLETED`, `AUTHENTICATION_DENIED`, `SESSION_AUTHENTICATED`, `SESSION_REVOKED`, `AUTHORIZATION_DENIED`, `REVIEW_OPENED`, `FIELD_DECISION_RECORDED`, `REVIEWER_NOTE_ADDED`, `BLOCKER_OPENED`, `BLOCKER_RESOLVED`, `REVIEW_READY`, `REVIEW_REJECTED`, `IDENTITY_RECONCILED`, `PUBLICATION_APPROVED`, `PUBLICATION_SUPERSEDED`, `PUBLICATION_HIDDEN`, `PUBLICATION_REVOKED`, `ROLE_ASSIGNED`, `ROLE_REVOKED`, and `RESTRICTED_EVIDENCE_ACCESSED`.

Additional event types are `BLOCKER_SOFT_OVERRIDE_RECORDED`, `INVITATION_CREATED`, `INVITATION_CONSUMED`, `INVITATION_REVOKED`, `DELEGATION_GRANTED`, `DELEGATION_CONSUMED`, and `DELEGATION_REVOKED`. There is no generic blocker override event. Safe metadata is a closed per-event schema containing opaque IDs, versions, reason codes, and fingerprints only. It excludes source excerpts, edit output/program atoms, notes, tokens, cookies, idempotency keys, authorization codes, provider errors, email/contact identity, SQL, and unrestricted role claims. Audit append failure denies the mutation or restricted read. Hash chaining detects ordinary row removal/reorder but is not claimed to defeat a privileged database owner without an external trust anchor.

Outbox delivery lease/attempt/receipt rows are bounded operational state, not canonical audit events. The originating publication command audits the immutable outbox intent in its Resource-scoped publication event. The projection LOGIN has no `audit_events` or `audit_chain_heads` write authority; delivery processing may emit only safe structured logs/metrics and cannot claim canonical audit history.

## 11. UI and accessibility

`apps/editorial` serves one authenticated review route and static assets. The three-pane layout is:

- left: retained source tree, selected plain-text file window, locator, source revision, EvidenceItem metadata, visibility, acquisition/safety warnings, and unavailable-byte states;
- center: exact unapproved M05 preview with label **AI-generated draft — human review required**, section navigation, visible blocker summary, version/source state, and a separate immutable approved-preview state after approval;
- right: selected field value, Claim class/status, support state, confidence as internal metadata, evidence links, conflicts, effective decision/history, allowed actions, and notes.

The browser holds view models only. Source/replacement text is inserted with `textContent`; no acquired Markdown/HTML rendering, dynamic import, `eval`, inline event handler, remote image, external font/script, service worker, or source-controlled URL fetch is allowed. Actions post intent plus expected versions; the server returns the canonical refreshed view. UI hiding is convenience only and never authorization.

The layout supports keyboard traversal, visible focus, skip links, semantic landmarks, form labels, error summary, ARIA live status, 200% zoom without loss, high contrast, reduced motion, and a single-column order of source → preview → inspector below 900 px. Decision controls use buttons/radios, never color alone. Focus returns to the affected field after a conflict refresh. E2E tests cover keyboard-only open/read/decide/evaluate/approve, authorization denial, stale edit recovery, source unavailable, and no unapproved content through an approved query.

`playwright.config.ts` runs Chromium against a loopback server with test authentication explicitly enabled, `forbidOnly:true`, zero retries locally/at most two in CI, trace/screenshot on failure, and no `passWithNoTests`. A preflight asserts at least one discovered M06 E2E file, the exact browser revision/fingerprint, server health, and production construction failure for the test authenticator. `@axe-core/playwright` scans every pane/state with serious/critical violations failing. Named viewport cases are 1280×800 three-pane, 899×900 single-column, 200% browser zoom at 1280×800, keyboard-only focus order, reduced motion, and high contrast. Browser bypass cases use real cookies/origin/CSRF behavior; they are not HTTP-unit substitutes. Root `pnpm test:e2e` is changed from the empty Node Vitest suite to this fail-closed harness when M06 is implemented.

The UI displays no directory/search/category navigation, public URL, creator outreach, validation metrics, role management, or deployment controls.

## 12. Persistence, least privilege, and migration 005

Migration `005_m06_editorial_publication.sql` creates schema `ai_ark_m06` and the minimum relational set:

| Table                                                                                          | Mutability and purpose                                                                                                                              |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `principals`, `invitations`, `role_assignments`, `delegations`, `auth_transitions`, `sessions` | immutable invitation/role/delegation grants plus append-only consume/revoke transitions; principal set-version and sessions use guarded OCC updates |
| `global_auth_guard`                                                                            | one migration-seeded mutable singleton serializing bootstrap/auth-set mutation and approval authorization validation                                |
| `review_sources`, `review_source_chunks`                                                       | immutable copied M05 draft/lineage closure                                                                                                          |
| `editorial_reviews`                                                                            | OCC state/version row; canonical source identity immutable                                                                                          |
| `resource_command_guards`                                                                      | one mutable guard row created with OpenReview to serialize per-Resource commands and initial pointer creation                                       |
| `field_decisions`, `reviewer_notes`, `review_blockers`, `blocker_overrides`                    | append-only decisions/history; blocker state is evaluated, and only exact soft blockers have immutable overrides                                    |
| `publication_snapshots`, `publication_provenance`, `publication_status_transitions`            | append-only immutable publication history                                                                                                           |
| `current_publications`                                                                         | one nullable-pointer CAS row created with OpenReview, holding approved and latest-historical state per Resource                                     |
| `command_requests`                                                                             | immutable accepted idempotency association/result                                                                                                   |
| `audit_events`, `audit_chain_heads`                                                            | append-only multi-scope events plus one guarded CAS head per scope                                                                                  |
| `outbox_events`                                                                                | immutable canonical event intent                                                                                                                    |
| `outbox_delivery`                                                                              | bounded lease/attempt state only                                                                                                                    |

Canonical payloads are bytea, never JSONB authority. All ID/key columns use `COLLATE "C"`; all cross-row identities use composite FKs where possible. Immutable-table triggers reject UPDATE/DELETE/TRUNCATE. Mutable tables have closed-column triggers, positive versions, and CAS updates only. Deferred closure triggers verify chunks, decision chains, snapshot/provenance completeness, status chains, pointer/transition linkage, audit sequence, and outbox payload identity. Application validation independently regenerates every canonical record.

Migration 005 inserts exactly one `global_auth_guard` row and the matching empty `GLOBAL_AUTH/global-auth` audit head. Bootstrap and every invitation/role/delegation/principal-status mutation lock the guard `FOR UPDATE`, revalidate the complete auth set, and increment `authSetVersion`; approval locks the same row before reading immutable auth grants/transitions, preventing auth-set races without locking immutable rows. Principal creation also initializes and validates the principal audit head under this guard before its first PRINCIPAL event. Bootstrap absence and first principal events are therefore serializable even when no principal/assignment row previously exists.

`OpenReview` is the only initializer for per-Resource mutable state. After authorization it inserts `resource_command_guards(resourceIdentityId,version=1)` and `current_publications(resourceIdentityId,approvedSnapshotIdOrNull:null,latestHistoricalSnapshotIdOrNull:null,latestHistoricalStatusOrNull:null,latestTransitionIdOrNull:null,pointerVersion:1)` using unique arbitration, locks the guard and pointer rows, and initializes/validates the RESOURCE audit head before inserting the review and its first event. A concurrent initializer or audit-head initializer that loses uniqueness rolls back and retries under the Resource guard by loading and byte-validating every incumbent; approval never operates on an absent pointer/guard/head. Every decision/note/blocker/override writer locks the mutable `editorial_reviews` row and increments the applicable decision/blocker/note set version before appending immutable records. Blocker records must satisfy the exact occurrence/transition-chain constraints in §6.5. Approval locks that review row and reads/validates immutable effective tails; it never applies a locking clause to immutable decision/blocker/override/auth/command rows.

M06 stores predecessor IDs/fingerprints and adds no FK or write grant into schemas owned by migrations 001–004. Migration 005 deliberately adds one separately inventoried read/lock overlay. `M06_IDENTITY_READER_GROUP` receives schema USAGE, SELECT on exactly `acquisition_jobs`, `acquisition_results`, `candidate_root_ownership`, `candidate_roots`, `identity_decisions`, `m01_source_documents`, `m01_source_entries`, `m02_identity_handoff_markers`, `m02_jobs`, `m02_review_states`, `repository_candidate_root_order`, `resource_candidates`, `resource_identities`, `resource_source_links`, `resource_version_identities`, `resource_version_observations`, `source_repository_identities`, `source_snapshots`, `duplicate_candidates`, `fork_relationships`, `source_repository_relationships`, `m03_extraction_bundle_chunks`, `m03_extraction_bundles`, `m04_binding_requests`, `m04_binding_results`, `m04_claim_evidence_links`, `m04_claims`, `m04_completeness_snapshots`, and `m04_evidence_items`; and EXECUTE only on the existing migration-003 `m03_m04_lock_predecessor_shared()` function. No wildcard or future table is included. That accepted SECURITY DEFINER function has a fixed `pg_catalog` search path and takes `FOR SHARE` on the singleton predecessor fence. The `IdentityApprovalClosurePortV1` is the sole adapter path using this overlay and must reuse the existing M04 closure validators on the supplied transaction client. The approval transaction invokes the fence on the same physical connection before re-reading lineage; authoritative M02/M04 mutation paths must take the existing `m03_m04_lock_predecessor_exclusive()` fence and therefore cannot race approval.

The overlay gives no INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER, schema CREATE, predecessor writer membership, or other function authority. Tests and startup validation must prove `PostgresSystemIdentityAdapter` and `PostgresManualResolutionAdapter`, plus every other current in-scope M02/M04 authoritative mutation path, take the exclusive fence before mutation; the shared/exclusive functions retain their approved bodies/security/search paths/OIDs/bindings; and approval holds the shared fence through commit. Deterministic barrier tests cover both winner orders from stale pre-fence snapshots: predecessor mutation first forces approval to re-read and block, while approval first holds the fence until its exact publication commits and only then admits mutation. Unknown/new mutation paths fail closed until separately reviewed. The global fence intentionally serializes unrelated identity mutation with approval; it is an alpha correctness tradeoff, not a claim of per-Resource scalability.

This overlay intentionally changes effective read/function authority only after exact M06 approval. Migrations 001–004 and frozen M04/M05 manifest bytes/cells remain byte-identical; their effective privilege environment is not described as unchanged. Aggregate validation requires the frozen predecessor manifests plus exactly the migration-005 overlay and rejects any other third-role ACL. If the existing shared fence and exact SELECT overlay cannot provide same-transaction closure on the target PostgreSQL version, implementation stops for specification review; no broader grant or new SECURITY DEFINER fallback is authorized.

Roles are separate:

- `M06_API_GROUP` NOLOGIN: schema USAGE plus only the exact SELECT/INSERT/UPDATE cells required by authenticated M06 command/query adapters;
- `M06_IDENTITY_READER_GROUP` NOLOGIN: the exact predecessor SELECT and one shared-fence EXECUTE overlay above; membership only for the API LOGIN;
- `M06_PROJECTION_GROUP` NOLOGIN: SELECT immutable outbox payload and SELECT/INSERT/UPDATE only `outbox_delivery`; no publication/pointer/audit writes;
- migration owner: owns M06 objects and is never an application credential.

The API LOGIN is not superuser, owner, BYPASSRLS, CREATEROLE, CREATEDB, REPLICATION, or a member of predecessor writer/projection/owner roles; it holds only `M06_API_GROUP` and `M06_IDENTITY_READER_GROUP`. The projection LOGIN is not a member of API/reader/predecessor/owner roles. Neither gets schema CREATE, table DELETE/TRUNCATE/TRIGGER/REFERENCES, grant option, default privileges, arbitrary function EXECUTE beyond the named shared fence, TEMP-based authority, or any new SECURITY DEFINER path. Only named CAS/guard paths receive column-level UPDATE on `global_auth_guard`, `resource_command_guards`, `editorial_reviews`, `principals` set-version/status columns, `sessions`, `current_publications`, `audit_chain_heads`, and `outbox_delivery`; invitation/role/delegation state changes append `auth_transitions` rather than updating grant rows. Immutable auth/decision/blocker/override/command rows receive no UPDATE and are never row-locked by the application. If PostgreSQL cannot express the exact safe path without a privileged helper, implementation stops for spec review rather than broadening grants.

The M06 API process and its database credential are the trusted publication-command executor. PostgreSQL constraints/triggers enforce canonical shape, closure, immutability, and allowed relational transitions, but cannot independently prove that a human OIDC session authorized each insert made by a fully compromised API credential. Therefore “no browser/AI/worker direct approval” means those actors have no API credential or database path; it is not a claim that credential compromise preserves human proof. Deployment must isolate the credential to the API process, prohibit interactive sharing, rotate/revoke on compromise, and monitor audit/manifest drift. Local adversarial tests prove malformed/incomplete direct writes fail and projection/browser/predecessor roles lack publication writes; they do not overclaim denial of every coherent write by the trusted API LOGIN.

Freeze separate canonical `005_m06_api_runtime_privileges.json`, `005_m06_identity_read_overlay.json`, and `005_m06_projection_runtime_privileges.json` manifests plus SQL/manifest composite hashes. Validate direct/effective/PUBLIC/default/third-role privileges, memberships, ownership/OIDs, function source/security/search_path, predecessor-fence coverage, triggers, RLS state if any, and pool checkout under actual LOGINs. Every allowed cell has a named application path; every denied cell has an executed negative test. Existing M04/M05 manifest bytes/cells remain frozen; aggregate validation treats the exact 005 overlay as additional authority and rejects drift beyond it.

Extend the runner only for exact forward step 005 and its ledger identity. Test blank apply, each exact prefix, upgrade from 004, interruption/retry at every phase, repeat no-op, wrong hash, missing/extra/drifted objects, invalid ACL/function/trigger/owner/OID, and recovery. Production targets/credentials remain forbidden. Before DDL: stop admission, revoke/drain M06 sessions, apply as owner, validate manifests and all predecessor validators, then reopen. This local procedure is not proof of production operational enforcement.

## 13. Concurrency, recovery, and failure semantics

OCC guards are required on global auth-set version, principal/role-assignment-set version, session version, Resource guard version, review/decision/blocker/note set versions, publication status version, and pointer version. Stale guards return the stable relevant conflict with no partial writes. Approval lock order is exact: (1) migration-seeded `global_auth_guard`; (2) mutable principal and session rows by unsigned UTF-8 ID; (3) the global predecessor shared fence; (4) `resource_command_guards`, `current_publications`, and `editorial_reviews` by Resource/review ID; (5) audit-chain heads by `(scopeKind, scopeId)`. After these locks it reads immutable role/delegation transitions and effective decision/blocker/override tails without locking clauses, validates their versions/fingerprints, and writes the result. Resource/ResourceVersion predecessor rows are reread under the shared fence but are not M06-owned row locks. Bootstrap/auth-set mutation uses steps 1–2; field/blocker writers use steps 4–5; every command uses the applicable subsequence and never reverses it.

`command_requests` is not pre-locked and has no UPDATE grant. A new accepted command INSERT relies on its exact unique tuple. On unique conflict the transaction rolls back completely; a fresh transaction reauthenticates/reauthorizes, takes the same guard sequence, loads the incumbent without a locking clause, validates canonical byte equality and record closure, and returns replay or collision. It never treats the unique error alone as success.

Concurrency tests deterministically admit the designated contender at the database lock boundary while preserving both transactions’ pre-winner snapshots. Invocation order or simultaneous barrier release is not commit-order evidence. Both winner orders are required for same-field decisions, decision-versus-approval, two approvals for one Resource, approval-versus-revoke, role/delegation-revoke-versus-approval, and predecessor-exclusive-mutation-versus-approval. The last case must show both transactions captured stale pre-winner state, then prove the shared/exclusive fence makes the actual winner durable: mutation-first blocks/rejects approval after fresh reread; approval-first commits the exact old lineage before mutation proceeds. Assert winner, loser/retry code, durable rows, pointer, audit chain, outbox closure, and predecessor epoch/record versions.

Crash before commit leaves no canonical effect. Crash after commit before response is reconciled by idempotency lookup and returns the original result. Outbox crashes may duplicate delivery, not event intent or publication. Recovery restores PostgreSQL plus retained source objects; checks every canonical byte/fingerprint/link, rebuilds the approved preview from snapshots, resumes undelivered outbox events, and never calls AI/GitHub/OIDC network endpoints. Missing/corrupt source objects preserve publication history but make restricted source inspection unavailable; approving a not-yet-approved review remains blocked when required evidence bytes cannot be validated.

No failure is translated to success from a unique violation alone. Alternate unique conflicts load and validate every incumbent; byte-distinct same-hash data is `CONTENT_HASH_COLLISION`. Raw database/auth/JWK/object-store errors become safe codes and safe logs.

## 14. Required fixture, adversarial, authorization, and recovery matrix

Every row requires named tests and executed receipts in `M06_REPORT.md`; subsets/skips do not satisfy the row.

1. Deterministic and AI-assisted M05 historical closures; every exact fingerprint preimage and canonical-byte collision; request/policy/input manifest/chunks/binding/revision associations; corrupt/partial/alias mismatch negatives; all fourteen sections; every field class and all seven decisions; EDIT retains every required atom; per-atom publication/provenance and synthetic item at the full valid 64-item bound.
2. Every hard/soft blocker code and false/true transition; contiguous immutable occurrence/transition ordinals and prior links; OPEN → RESOLVED → reopened-new-occurrence; stale prior-occurrence override rejection; hard-override rejection; each soft override by Admin and exactly delegated Technical Reviewer; visible immutable note; expired/revoked/wrong-scope/self-approval negatives; M04 blocker preservation; and no approval with one missing material decision/evidence link.
3. Existing M02 Resource/ResourceVersion exact reuse, new-version identity already created by M02, mismatch, ambiguous/rejected/superseded/stale identity, duplicate/fork/mirror states, proof that M06 creates no predecessor identity row, exact shared-overlay denial matrix, exclusive-fence coverage of both known M02 writer adapters, and both stale-snapshot winner orders from §13.
4. Raw source tree/document/locator reads with exact fingerprints; summary-only versus ordinary versus non-secret restricted technical versus always-withheld secret/credential/token/private-key/personal-contact matrix for every role; audit-before-return; pagination; missing/corrupt/wrong-snapshot objects; binary/excluded/unsafe entries; path/HTML/script injection; and proof M05 closure is not an arbitrary file API.
5. Every role/capability/object scope/state pair allowed and denied; nontechnical/technical field split; conditional Technical Reviewer approval with overridden soft blockers; invitation/delegation scope/expiry/one-use; admin route target validation; separation of duties; role/delegation revoke race; last-admin protection; no self-grant or email/group-claim authorization.
6. Real OIDC adapter offline protocol tests for pre-auth cookie expiry/signature/one-use, state/nonce/PKCE/issuer/redirect and exact callback parameters; bootstrap nonce/pre-auth CSRF/form-content-type/Origin exceptions; post-session JSON/custom-header CSRF; valid/expired/future/wrong audience/authorized-party/key/algorithm/subject/token-age/assurance; JWK rotation/outage; first invitation versus later sign-in; concurrent one-time bootstrap; test-adapter production failure; session fixation/rotation/revocation/idle/absolute expiry; MFA freshness; CORS/security headers.
7. Browser publication bypass; proof browser/projection/predecessor roles have no publication SQL; malformed/incomplete writes rejected under the trusted API LOGIN; forged actor/role/status/blocker/evidence/pointer/outbox fields; AI/worker approval attempts; explicit residual API-credential-compromise boundary; mass assignment, IDOR/existence oracle, XSS/Markdown/URL/source-text injection, SQL/shell/control/Unicode attacks, and no secret/contact/source leakage.
8. Principal/command/object-scoped exact replay; current reauthentication/reauthorization/MFA before result; revoked session/role/delegation and cross-principal no-disclosure negatives; unique-conflict rollback then fresh authorized incumbent validation; same key/different command; canonical-key/Unicode/NUL limits; every byte/scalar/count boundary at and one-over; forced hash collision; corrupted incumbent; strict unknown-field rejection.
9. Both deterministic winner orders for every race in §13; seeded global-auth guard and GLOBAL_AUTH audit head serialize absent bootstrap/auth changes and concurrent first global events; principal creation under that guard serializes concurrent first PRINCIPAL-head/event attempts; OpenReview initializes absent Resource guard/pointer/head and serializes concurrent first RESOURCE events; every unique-loss path rolls back then reloads/byte-validates the incumbent; mutable review row serializes immutable set writers; denied immutable-row UPDATE/lock attempts; serialization/deadlock retries/exhaustion; crash before each insert/update stage; uncertain commit; outbox duplicate delivery; pointer never targets uncommitted/nonapproved content.
10. Every exact EditProgram/content/provenance/snapshot/transition/outbox preimage and collision; visible override notes; approval, supersession, hide, revoke, correction after hidden/revoked through latest-historical pointer, immutable history, terminal transitions, and no in-place canonical update.
11. Migration/recovery cases in §12; backup/restore; global/principal/Resource audit chains and exact guard/fence/M06 lock order; all allowed grants through named paths; immutable-row UPDATE and every other denied grant under actual LOGINs; projection has delivery state but no canonical audit write; trusted-API malformed-write limits; peer/third-role/PUBLIC/default/ownership/function/trigger/OID drift; unchanged M04/M05 manifest regressions.
12. Three-pane desktop and single-column responsive UI; keyboard-only workflow; focus/conflict behavior; 200% zoom; reduced motion; semantic/accessible names; plain-text source rendering; no M07 routes/content.

External services are fakes. PostgreSQL is disposable. No test uses production credentials, live GitHub, live AI, live object storage, live OIDC, or paid services.

## 15. Acceptance mapping and required gates

| ID        | Acceptance                                                                    | Required evidence                                               |
| --------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------- |
| M06-AC-01 | Exact verified M05 handoff and complete predecessor lineage                   | draft adoption, corrupt/mismatch/restart tests                  |
| M06-AC-02 | Existing M02 ResourceVersion reconciled, never duplicated                     | identity integration and zero-write predecessor assertions      |
| M06-AC-03 | Human decisions are closed, durable, attributable, and evidence-safe          | decision matrix, edit-closure, audit tests                      |
| M06-AC-04 | Unresolved deterministic blockers prevent approval                            | complete blocker matrix and rollback assertions                 |
| M06-AC-05 | Authenticated human, role/object/state authorization, separation of duties    | OIDC/session and exhaustive authorization matrix                |
| M06-AC-06 | Browser, AI, worker, and projection cannot approve directly                   | route/role SQL denial, trusted-API boundary, adversarial tests  |
| M06-AC-07 | Approval is atomic, OCC-safe, idempotent, and recoverable                     | both-order concurrency, crash, uncertain-commit tests           |
| M06-AC-08 | Publication snapshots/provenance are immutable; correction supersedes         | canonical bytes, triggers, status/pointer/history tests         |
| M06-AC-09 | Current pointer and outbox change atomically; projection cannot corrupt truth | transaction and duplicate-delivery tests                        |
| M06-AC-10 | Raw evidence retrieval is snapshot-bound, authorized, bounded, and audited    | M01/object-store/evidence locator negative matrix               |
| M06-AC-11 | Three-pane UI is safe, accessible, and internal-only                          | E2E/accessibility/security-header/XSS tests                     |
| M06-AC-12 | Persistence is least-privilege and migrations/recovery preserve predecessors  | manifests, actual-LOGIN, drift, restore, M04/M05 regressions    |
| M06-AC-13 | Unapproved/hidden/revoked/superseded content is absent from approved query    | query integration and adversarial bypass tests                  |
| M06-AC-14 | No M07, public publication, deployment, live-provider, or production behavior | whole-diff, dependency, route, egress, and source-safety review |

Implementation gates under pinned Node 22.23.1 / pnpm 11.7.0:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test:unit -- editorial
pnpm test:unit -- publication
pnpm test:unit -- security
pnpm test:contract -- editorial-api
pnpm test:integration
pnpm exec playwright install chromium
pnpm test:e2e
pnpm test:adversarial -- publication-bypass
pnpm test:fixtures
pnpm test
pnpm verify
pnpm db:validate
git diff --check
git diff --cached --check
```

Also run every new M06 approval/authorization/migration/recovery integration file exactly with `pnpm exec vitest run --config vitest.integration.config.ts <repository-relative-file>`, inspect the selected-file output, and record counts/results. Final frozen-candidate gates build first so workspace `dist` imports match source. Run a source-only copy with frozen install and the complete gates. Verify routes contain no public/M07 surface; scan for secrets, acquired-content execution, unsafe HTML, auth bypasses, and predecessor migration/spec changes.

Empty suites, filtered skips, missing PostgreSQL, unavailable fake issuer/object storage, inaccessible browser harness, or only unit-level evidence do not count. If the chosen React Router UI cannot meet the E2E/accessibility contract, implementation returns to specification review; it does not substitute a framework silently.

## 16. Specification approval, implementation sequence, and owner decisions

Before approval: run Markdown formatting/path/link checks; verify all names against current predecessor code; obtain an independent R2 security/data/auth/persistence review; resolve every material finding; stabilize bytes; compute the whole-file SHA-256 externally; and record the review/approval outside this file. Specification-review GO is not implementation GO.

After exact-hash approval and separate implementation authorization, sequence is: contracts and exhaustive fixtures; security/auth/audit domain; verified M05/M02/M01 read ports; editorial state/decision/blocker engine; publication assembly and canonical schemas; migration/manifests/adapters; approval/pointer/outbox transaction; React Router server-rendered UI; migration/recovery/concurrency/adversarial matrices; frozen-candidate gates and whole-branch review.

The following choices become authorized only if the owner approves this exact specification:

1. the dependency-light React Router server-rendered UI and single `apps/editorial` deployable described in §2, with route actions calling the same server-side command boundary;
2. exact-pinned React, React DOM, React Router Node/framework packages, and `jose` as the named new production dependencies;
3. a real provider-neutral OIDC/PKCE verifier adapter tested against offline issuers plus a separately guarded test authenticator, with no selected/live identity vendor;
4. mandatory two-person separation of duties for approval after any material field decision;
5. overrides only for the three exact soft blockers in §8, with delegation/audit/visible-note/separation rules; every hard blocker remains non-overridable;
6. attachment to existing M02 Resource/ResourceVersion identities, never duplicate creation;
7. internal snapshot-by-ID query only, with directory/browsing deferred to M07.

If the owner does not accept any of those choices, revise and independently review the specification before approval; implementation must not guess. No other owner decision is required for specification review.

Commit, push, PR, merge, deployment, release, production migration, product-content publication beyond the local/internal fixture boundary, live OIDC/provider use, M07+, and paid services each require separate explicit authorization. Stop after the reviewed specification handoff; do not begin M06 implementation.
