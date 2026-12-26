# Technical Alpha architecture

## Decision

AI ARK uses a modular monolith with separate process roles for `web`, `editorial`, `api`, and worker roles (`orchestrator`, `acquisition`, `analysis`, and `projection`). M00 establishes contracts and tooling only; no deployable app is created before it has milestone-authorized behavior.

## Canonical truth

Canonical truth will consist of immutable source snapshots and documents, Resource candidates and versions, Claims and EvidenceItems, editorial decisions, publication snapshots, and append-only audit history. Generated drafts, directory cards, search documents, and metrics are rebuildable projections.

## Dependency direction

```text
apps
  ↓
application/feature packages
  ↓
domain contracts and ports
  ↓
shared primitives
```

Infrastructure adapters depend inward and implement ports. Browser UI never imports persistence or provider adapters. See `DEPENDENCY_RULES.md`.

## Implemented package map

- `@ai-ark/contracts`: versioned enums, primitives, results, and provider-neutral ports.
- `@ai-ark/config`: startup environment validation and safe redaction.
- `@ai-ark/testing`: deterministic fakes, captures, fixture loading, object storage, and opt-in ephemeral PostgreSQL.
- `@ai-ark/acquisition`, `@ai-ark/github-source`, `@ai-ark/object-storage`, `@ai-ark/job-queue`, and `@ai-ark/observability`: the M01 immutable provider-API acquisition boundary and infrastructure adapters.
- `@ai-ark/analysis`, `@ai-ark/classification`, and `@ai-ark/identity`: the M02 classification, bounded analysis, candidate-root, and stable identity boundary.
- `@ai-ark/extraction`: the M03 deterministic/AI-assisted structured-extraction application layer, including provenance, field reconciliation, limits, and immutable bundle construction.
- `@ai-ark/evidence`: the M04 deterministic evidence/Claim projection, completeness, binding service, and inward-owned persistence port.
- `@ai-ark/job-queue`: also implements the M04 PostgreSQL evidence-persistence port and owns the forward-only migration ledger and validator.

The merged M05 implementation adds `@ai-ark/draft-generation` for evidence-bound unapproved projections and inward-owned source-read, provider-composition, and draft-persistence ports. Its PostgreSQL adapters remain in `@ai-ark/job-queue`. M05 reads verified historical M04 bindings through the existing trusted evidence infrastructure and stores draft projections in a separately inventoried `ai_ark_m05` namespace; it adds no grants to the M04 namespace. See `docs/milestones/M05_GOVERNANCE_CLOSEOUT.md` for verification and publication provenance. M06 specification preparation does not create an implemented editorial, authentication or publication boundary.

Apps and M06+ feature packages remain deferred to their owning milestones.

## Data and infrastructure direction

- PostgreSQL: canonical relational store, durable job queue, and Technical Alpha search.
- S3-compatible storage: content-addressed acquired source bytes and bounded artifacts.
- OIDC-compatible authentication: internal invitation-only identity.
- Provider adapters: GitHub source acquisition and provider-neutral AI analysis.

## Governing invariants

- Source content is permanently untrusted and cannot reach execution authority.
- Every analysis and publication binds to an immutable source revision.
- AI output is a proposal; only authorized human commands can approve internal publication.
- Publication snapshots are immutable and corrected through supersession.
- Uncertainty is represented explicitly.
- Projections are reproducible from canonical records.
- Accepted M03 bundles, EvidenceItems, Claims, links, completeness snapshots, and binding results are immutable, hash-checked, and closed over one source snapshot and ResourceVersion lineage.
