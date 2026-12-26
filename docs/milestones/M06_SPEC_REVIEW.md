# M06 specification independent review record

Date: 2026-11-10. Decision: **GO — M06 SPEC READY FOR HUMAN APPROVAL**. No implementation authority.

Final independently reviewed whole-file SHA-256 of [M06_SPEC.md](M06_SPEC.md): `4bb637acb53de5ea7a9232e3daa0bf728642a9b72439e514f152182da51d4eb3`.

The owner authorized M05 governance closeout and M06 specification preparation and independent review only. Exact-hash approval and separate implementation authorization remain required. This record is local agent review evidence, not a GitHub approval or implementation verification.

## Review provenance

The specification writer and fresh read-only R2 reviewer are separate agents. The coordinator reconciles findings against repository contracts and authoritative Technical Alpha documents. The review covers authentication, authorization, evidence integrity, immutable publication, transaction boundaries, least privilege, concurrency/recovery, browser verification, and milestone scope.

The reviewer confirmed that the existing migration-003 shared predecessor fence can support same-transaction identity validation, provided the exact additive M06 read/EXECUTE overlay and all authoritative exclusive-fence mutation paths are tested. This is a proposed privilege extension, not a claim that effective predecessor privileges remain unchanged.

Initial stable candidate SHA-256: `c9581bebb9f6661ca11f7da19590d043d1b9c152c2935764874ac359c03275e3`. Independent verdict: **NO-GO**. Preliminary drafting also corrected inconsistent override/stack wording, the cross-principal locking design, browser-test tooling, and field-permission mapping before this candidate.

## Material finding ledger

| Finding                                                           | Required correction                                                                                                          |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Authentication lifecycle and routes incomplete                    | Explicit pre-session OIDC routes, repeat-login semantics, auditable first-admin bootstrap, and administrative command routes |
| Existing M05 read port lacks historical policy/input closure      | Additive verified historical closure read contract using retained M05 artifacts and existing row validation                  |
| Accepted replay lacks actor scope and current authorization       | Principal-scoped keys, authentication and current authorization before lookup/disclosure, post-commit replay rules           |
| Nested publication artifacts not closed                           | Exact edit/snapshot/provenance/status/outbox schemas, visible override notes, ordering and fingerprint preimages             |
| Database-principal denial claim unenforceable                     | Explicitly trust the API database credential as command executor; narrow bypass tests and document compromise limits         |
| Resource-only audit cannot represent global authentication events | Closed global/principal/resource scopes and deterministic chain locking                                                      |
| Creator clarification blocker absent from closed registry         | Exact hard/soft code and subject mapping, including nonmaterial metadata distinction                                         |
| Hide/revoke loses correction ancestry                             | Retain historical latest-snapshot identity separately from approved read pointer                                             |
| Raw-source access capability ambiguous                            | Explicit ordinary/restricted/withheld access classes and audit-before-return rules                                           |
| Lock wording suggests unauthorized predecessor row locks          | Exact shared-fence and M06-row lock order; no predecessor UPDATE grant                                                       |

Technical Reviewer approval must also consistently allow only valid soft overrides while rejecting every hard blocker. No finding is waived by passing formatting or by M05's historical implementation gates.

Revised candidate `f61de393e48a686b90a407927e504047380396374a36f668f4398531c7f5dc4c` closed the original ten findings, but independent rereview remained **NO-GO**: atom selection needed an explicit mandatory-atom retention rule and lossless maximum-size publication shape; personal-contact/secret source bytes needed unconditional withholding; pre-session authentication needed a distinct CSRF protocol; and the new historical-closure fingerprint preimages needed exact definitions. Coordinator review also identified that immutable-row locks would require privileges outside the proposed grant set, requiring mutable coordination-row locking instead. These are specification findings, not runtime test failures.

Candidate `6991386de5bf8c5469207321d1b8b8ee9e239baeddfc24902c68696c40249c91` resolved those issues, including protected one-time PKCE verifier storage, exact cookie behavior, and operational rather than canonical-audit outbox delivery state. Independent review remained **NO-GO** on two persistence gaps: immutable blocker reopening needed occurrence-specific override binding, and audit-chain heads needed guarded first-creation semantics. Both were required before final approval readiness.

Final candidate `4bb637acb53de5ea7a9232e3daa0bf728642a9b72439e514f152182da51d4eb3` defines contiguous immutable blocker occurrence/transition chains, binds overrides to the exact current OPEN occurrence, seeds the global audit head, and initializes principal/resource heads under existing guards with unique-loss rollback/retry and incumbent validation. The independent reviewer checked these exact bytes and returned **GO — M06 SPEC READY FOR HUMAN APPROVAL**, with no remaining material findings. It independently checked the hash, formatting of all seven documents, tracked/cached diff whitespace, 16 then-existing relative links, and documentation-only scope. The additional specification link in this final review record is checked separately during final reconciliation. No runtime M06 tests exist or were claimed to run.

## Preparation checks and boundary

- M05 PR #3, merge identity, PR CI and main CI success were verified through GitHub; see [M05 governance closeout](M05_GOVERNANCE_CLOSEOUT.md).
- Twelve approved predecessor specifications and six migration/manifest files passed the existing authority audit. M05 specification and implementation-report hashes are unchanged.
- Repository `pnpm format:check` passed on the initial and revised stable drafts and again with the final review record.
- `git diff --check`, an unstaged-index assertion, direct whitespace checks including all new files, and all 17 final local Markdown links passed. The changed-file inventory contains only the seven documentation/instruction files listed below.
- A bounded private-key/GitHub-token/AWS-access-key/API-token pattern scan passed across those seven files; it is not a comprehensive security certification.
- No runtime suites are claimed as M06 evidence. This task changes documentation only, not application code, dependencies, migrations or runtime configuration.
- No staging, commit, push, PR, merge, deployment, release, production operation, live-provider use or M06 implementation is authorized by this review.

## Approval handoff and residual limits

The reviewed proposal includes a React Router internal review UI, real provider-neutral OIDC verification with offline tests, two-person approval, atom-preserving edits, narrowly delegated soft-blocker overrides, an additive predecessor SELECT/shared-fence privilege overlay, and migration 005 with durable review/publication/audit state. It reuses M02 identities and preserves M01–M05 specification/migration bytes. Exact dependency versions and implementation artifacts will be pinned during separately authorized implementation within these named choices; no production identity vendor is selected.

The API database credential is a trusted command executor, not cryptographic proof of human intent after credential compromise. Privileged coherent history rewriting remains outside hash-chain detection without an external trust anchor. Global coordination fences favor alpha correctness over throughput. These limits are explicit rather than hidden behind a specification GO.

Next: the owner must approve the exact final specification SHA-256 above and separately authorize M06 implementation. Until both occur, stop at this documentation handoff. No additional manual action is needed to finish specification preparation and review. Git publication, deployment, release, production operations, live-provider use and M07+ remain outside this task.

## Documentation inventory

Modified: `AGENTS.md`, `README.md`, `docs/architecture/ARCHITECTURE.md`, and `docs/governance/TRACEABILITY.md`. Added: `docs/milestones/M05_GOVERNANCE_CLOSEOUT.md`, `docs/milestones/M06_SPEC.md`, and this record. No files removed. Repository: `/Users/adam/Developer/ai-ark`; branch/base/upstream: `main` / `main` / `origin/main`; HEAD: `2e84997d30dab1f76f79c4ffffb433b0a9922fed`. All changes are local and unstaged; no new Git publication occurred.
