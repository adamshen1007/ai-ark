# M05 governance closeout

Date: 2026-11-10. Decision: **GO — M05 GOVERNANCE CLOSED** for the merged implementation only, not deployment or go-live.

## Published identity

- Implementation commit: `b4ab833c80b09953531b2c321c9175bbc167214d`; base: `e9b62f80f2c5dd2402d145df5e4afda403691f2f`.
- [PR #3](https://github.com/adamshen1007/ai-ark/pull/3), merged 2026-11-10; merge commit: `2e84997d30dab1f76f79c4ffffb433b0a9922fed`.
- Implementation and merge trees both: `89e2a4b5c8b73ac29ea53f4c96db4ca7b40870ec`.
- [PR CI](https://github.com/adamshen1007/ai-ark/actions/runs/42746018227) and [main CI](https://github.com/adamshen1007/ai-ark/actions/runs/42746295902): success, rechecked through GitHub at closeout with exact commit identities.
- Approved [M05 specification](M05_SPEC.md): SHA-256 `dd92ed72cab610298c66918137acd9e959795801bd85b4f1b51bbe630fa72a1d`.
- Reviewed Candidate 06: 305 tracked/nonignored files excluding only `M05_REPORT.md`, digest `dcf74189547dad9c3d1ef5c07f4337fedefedc7f2618470232731f58b42bf3f8`. Algorithm: unsigned UTF-8 path order; SHA-256 stream of path, NUL, lowercase hex SHA-256(file bytes), newline. This identifies the historical implementation, not this later documentation patch.
- Committed [implementation report](M05_REPORT.md): SHA-256 `292e006a0cc6519315c342ee901712d6dbf50393fb2cb369d5bae7231451b7d6`. Its pre-publication status statements remain historical facts; this document records subsequent Git publication.
- Migration 004 SQL: `8e0ebdc73bdee46a9b21a761ecfd2489f5c4112d7ba5bea3fe6ca3ba9a42fa37`; manifest: `1a6251b3e7a5155bb3d5fad9354247cd1b5d383db3b628d164d5af0fdd4f6a9f`; composite ledger identity: `6bbd7ebad0a199c24149f10ae150b90c286e207179db0b886f6ed605d53c0f30`.

## Verification provenance

| Evidence               | Executed result and limits                                                                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frozen `pnpm verify`   | Build/lint/format/typecheck, 202 unit and 193 contract tests passed; fresh pinned-runtime verification also passed before publication                      |
| Fixtures / adversarial | 61 / 149 passed                                                                                                                                            |
| Exact M05 integration  | 3 files / 19 tests passed, including actual LOGIN, concurrency and maximum backup/restore                                                                  |
| Full integration       | 15 files / 383 tests passed in 7683.56 seconds                                                                                                             |
| Full tests             | 66 files / 988 tests passed in 6842.84 seconds                                                                                                             |
| Source-only copy       | Frozen installation and clean rebuild/verify passed with unchanged source identity                                                                         |
| Independent R2         | Whole-patch review and exact-candidate rechecks returned GO; reviewer inspected gate receipts and independently ran authority/patch audits, not full tests |
| Fresh publication R3   | Read-only exact-candidate publication review returned GO; rollback is Git revert, not database rollback                                                    |
| GitHub CI              | Frozen installation plus `pnpm verify`; it does not reproduce the full PostgreSQL suite                                                                    |

Counts overlap and are not additive. Local receipts and reviewer messages are execution evidence, not GitHub approval reviews or downloadable CI artifacts. Historical failures remain preserved in the implementation report; no timeout, specification hash or predecessor privilege boundary was waived. All twelve approved specifications and migrations 001–003 stayed frozen. No source files changed between the reviewed candidate, commit and merge.

## Governance and residual boundaries

The owner separately authorized stage, commit, push, PR and merge after successful CI. Those actions completed. At publication GitHub reported no main branch protection, active rulesets or CODEOWNERS; no bypass was used. Branch protection is an operational follow-up, not silently added by this task.

M05 now durably generates **unapproved** draft projections. It provides no editorial product, human approval service, deployment or production environment. Evidence uses fake providers and disposable PostgreSQL, not live providers or real users. Privileged coherent-history rewriting requires an external trust anchor to detect. Bounded secret scanning is not a comprehensive security certification. Migration 004 was not applied to production; recovery and administrative-DDL limits remain in the [M05 runbook](../operations/M05_DATABASE_CHANGE_RUNBOOK.md).

No deployment, release, product-content publication, production migration or M06 implementation occurred. The current task authorizes only M06 specification preparation and independent review. Implementation requires owner approval of the exact final whole-file SHA-256 **and separate implementation authorization**. The specification-review verdict is not implementation GO. Publication of this new documentation patch also needs separate authorization.
