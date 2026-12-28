DO $m06_role_prerequisites$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ai_ark_m06_api' AND NOT rolcanlogin)
    OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ai_ark_m06_identity_reader' AND NOT rolcanlogin)
    OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ai_ark_m06_projection' AND NOT rolcanlogin)
    OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='<M06_API_LOGIN>' AND rolcanlogin)
    OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='<M06_PROJECTION_LOGIN>' AND rolcanlogin)
    OR NOT pg_has_role('<M06_API_LOGIN>', 'ai_ark_m06_api', 'MEMBER')
    OR NOT pg_has_role('<M06_API_LOGIN>', 'ai_ark_m06_identity_reader', 'MEMBER')
    OR NOT pg_has_role('<M06_PROJECTION_LOGIN>', 'ai_ark_m06_projection', 'MEMBER')
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_ROLE_PREREQUISITE_INVALID';
  END IF;
END;
$m06_role_prerequisites$;

CREATE SCHEMA ai_ark_m06;
REVOKE ALL ON SCHEMA ai_ark_m06 FROM PUBLIC, ai_ark_m06_api, ai_ark_m06_identity_reader, ai_ark_m06_projection;
GRANT USAGE ON SCHEMA ai_ark_m06 TO ai_ark_m06_api, ai_ark_m06_projection;

-- 1. global_auth_guard (mutable singleton, seeded)
CREATE TABLE ai_ark_m06.global_auth_guard (
  id text COLLATE "C" PRIMARY KEY CHECK (id = 'global-auth'),
  auth_set_version bigint NOT NULL CHECK (auth_set_version >= 1),
  bootstrap_completed boolean NOT NULL
);

INSERT INTO ai_ark_m06.global_auth_guard (id, auth_set_version, bootstrap_completed)
VALUES ('global-auth', 1, false);

-- 2. invitations (immutable append-only)
CREATE TABLE ai_ark_m06.invitations (
  invitation_id text COLLATE "C" PRIMARY KEY CHECK (invitation_id ~ '^inv_[0-9a-f]{32}$'),
  issuer text COLLATE "C" NOT NULL CHECK (octet_length(issuer) BETWEEN 1 AND 2000),
  subject text COLLATE "C" NOT NULL CHECK (octet_length(subject) BETWEEN 1 AND 1020),
  expires_at timestamptz NOT NULL,
  is_bootstrap boolean NOT NULL,
  created_by_principal_id_or_system text COLLATE "C" NOT NULL CHECK (
    (is_bootstrap AND created_by_principal_id_or_system = 'SYSTEM')
    OR (NOT is_bootstrap AND created_by_principal_id_or_system ~ '^pri_[0-9a-f]{32}$')
  ),
  created_at timestamptz NOT NULL,
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 16384),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  CHECK (expires_at > created_at)
);
CREATE INDEX invitations_issuer_subject_idx
  ON ai_ark_m06.invitations (issuer COLLATE "C", subject COLLATE "C");

-- 3. principals (mutable OCC)
CREATE TABLE ai_ark_m06.principals (
  principal_id text COLLATE "C" PRIMARY KEY CHECK (principal_id ~ '^pri_[0-9a-f]{32}$'),
  issuer text COLLATE "C" NOT NULL CHECK (octet_length(issuer) BETWEEN 1 AND 2000),
  subject text COLLATE "C" NOT NULL CHECK (octet_length(subject) BETWEEN 1 AND 1020),
  first_invitation_id text COLLATE "C" NOT NULL UNIQUE REFERENCES ai_ark_m06.invitations(invitation_id),
  status text COLLATE "C" NOT NULL CHECK (status IN ('ACTIVE', 'DISABLED')),
  role_assignments_version bigint NOT NULL CHECK (role_assignments_version >= 1),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL CHECK (updated_at >= created_at),
  UNIQUE (issuer, subject)
);

-- 4. role_assignments (immutable append-only)
CREATE TABLE ai_ark_m06.role_assignments (
  assignment_id text COLLATE "C" PRIMARY KEY CHECK (assignment_id ~ '^ras_[0-9a-f]{32}$'),
  principal_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.principals(principal_id),
  role text COLLATE "C" NOT NULL CHECK (role IN ('ADMIN', 'EDITOR', 'TECHNICAL_REVIEWER', 'VALIDATION_RESEARCHER', 'VIEWER')),
  scope_kind text COLLATE "C" NOT NULL CHECK (scope_kind IN ('GLOBAL', 'RESOURCE')),
  resource_identity_id_or_null text COLLATE "C" CHECK (
    (scope_kind = 'RESOURCE' AND resource_identity_id_or_null IS NOT NULL AND octet_length(resource_identity_id_or_null) BETWEEN 1 AND 2000)
    OR (scope_kind = 'GLOBAL' AND resource_identity_id_or_null IS NULL)
  ),
  granted_by_principal_id_or_system text COLLATE "C" NOT NULL CHECK (
    (granted_by_principal_id_or_system = 'SYSTEM' OR granted_by_principal_id_or_system ~ '^pri_[0-9a-f]{32}$')
    AND granted_by_principal_id_or_system <> principal_id
  ),
  granted_at timestamptz NOT NULL,
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 16384),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$')
);
CREATE INDEX role_assignments_principal_idx
  ON ai_ark_m06.role_assignments (principal_id COLLATE "C");

-- 5. delegations (immutable append-only)
CREATE TABLE ai_ark_m06.delegations (
  delegation_id text COLLATE "C" PRIMARY KEY CHECK (delegation_id ~ '^del_[0-9a-f]{32}$'),
  principal_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.principals(principal_id),
  delegation_kind text COLLATE "C" NOT NULL CHECK (delegation_kind IN ('TECHNICAL_APPROVAL_DELEGATION', 'SOFT_BLOCKER_OVERRIDE_DELEGATION')),
  resource_identity_id text COLLATE "C" NOT NULL CHECK (octet_length(resource_identity_id) BETWEEN 1 AND 2000),
  review_id text COLLATE "C" NOT NULL CHECK (review_id ~ '^rev_[0-9a-f]{32}$'),
  blocker_code_or_null text COLLATE "C" CHECK (
    (delegation_kind = 'SOFT_BLOCKER_OVERRIDE_DELEGATION' AND blocker_code_or_null IN ('NONMATERIAL_CREATOR_CLARIFICATION', 'NONMATERIAL_SOURCE_BYTES_UNAVAILABLE', 'ADVISORY_ACQUISITION_WARNING'))
    OR (delegation_kind = 'TECHNICAL_APPROVAL_DELEGATION' AND blocker_code_or_null IS NULL)
  ),
  granted_by_principal_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.principals(principal_id) CHECK (granted_by_principal_id <> principal_id),
  granted_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > granted_at AND expires_at <= granted_at + interval '24 hours'),
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 16384),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$')
);
CREATE INDEX delegations_principal_review_idx
  ON ai_ark_m06.delegations (principal_id COLLATE "C", review_id COLLATE "C");

-- 6. auth_transitions (immutable append-only)
CREATE TABLE ai_ark_m06.auth_transitions (
  transition_id text COLLATE "C" PRIMARY KEY CHECK (transition_id ~ '^atr_[0-9a-f]{32}$'),
  target_kind text COLLATE "C" NOT NULL CHECK (target_kind IN ('INVITATION', 'ROLE_ASSIGNMENT', 'DELEGATION')),
  target_id text COLLATE "C" NOT NULL,
  transition_kind text COLLATE "C" NOT NULL CHECK (transition_kind IN ('CONSUMED', 'REVOKED')),
  actor_principal_id_or_system text COLLATE "C" NOT NULL CHECK (actor_principal_id_or_system = 'SYSTEM' OR actor_principal_id_or_system ~ '^pri_[0-9a-f]{32}$'),
  related_review_id_or_null text COLLATE "C" CHECK (related_review_id_or_null IS NULL OR related_review_id_or_null ~ '^rev_[0-9a-f]{32}$'),
  related_snapshot_id_or_null text COLLATE "C" CHECK (related_snapshot_id_or_null IS NULL OR related_snapshot_id_or_null ~ '^pub_[0-9a-f]{64}$'),
  occurred_at timestamptz NOT NULL,
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 16384),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  UNIQUE (target_kind, target_id),
  CHECK (
    (target_kind = 'INVITATION' AND target_id ~ '^inv_[0-9a-f]{32}$')
    OR (target_kind = 'ROLE_ASSIGNMENT' AND target_id ~ '^ras_[0-9a-f]{32}$' AND transition_kind = 'REVOKED')
    OR (target_kind = 'DELEGATION' AND target_id ~ '^del_[0-9a-f]{32}$')
  )
);

-- 7. sessions (mutable OCC)
CREATE TABLE ai_ark_m06.sessions (
  session_id text COLLATE "C" PRIMARY KEY CHECK (session_id ~ '^ses_[0-9a-f]{32}$'),
  principal_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.principals(principal_id),
  session_token_sha256 text COLLATE "C" NOT NULL UNIQUE CHECK (session_token_sha256 ~ '^[0-9a-f]{64}$'),
  csrf_token_sha256 text COLLATE "C" NOT NULL CHECK (csrf_token_sha256 ~ '^[0-9a-f]{64}$'),
  role_assignments_version bigint NOT NULL CHECK (role_assignments_version >= 1),
  auth_time timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > auth_time AND expires_at <= auth_time + interval '8 hours'),
  last_seen_at timestamptz NOT NULL CHECK (last_seen_at >= auth_time),
  assurance_level text COLLATE "C" NOT NULL CHECK (assurance_level IN ('STANDARD', 'MFA')),
  assurance_payload bytea NOT NULL CHECK (octet_length(assurance_payload) BETWEEN 2 AND 4096),
  session_version bigint NOT NULL CHECK (session_version >= 1),
  revoked_at_or_null timestamptz,
  revoked_reason_or_null text COLLATE "C" CHECK (
    revoked_reason_or_null IS NULL
    OR revoked_reason_or_null IN ('LOGOUT', 'PRINCIPAL_DISABLED', 'ROLE_CHANGED', 'INVITATION_REVOKED', 'IDLE_EXPIRED', 'ABSOLUTE_EXPIRED', 'ADMIN_REVOKED')
  ),
  CHECK ((revoked_at_or_null IS NULL) = (revoked_reason_or_null IS NULL))
);
CREATE INDEX sessions_principal_active_idx
  ON ai_ark_m06.sessions (principal_id COLLATE "C")
  WHERE revoked_at_or_null IS NULL;

-- 8. review_sources (immutable append-only)
CREATE TABLE ai_ark_m06.review_sources (
  review_source_fingerprint text COLLATE "C" PRIMARY KEY CHECK (review_source_fingerprint ~ '^[0-9a-f]{64}$'),
  draft_revision_id text COLLATE "C" NOT NULL CHECK (draft_revision_id ~ '^drv_[0-9a-f]{64}$'),
  draft_record_fingerprint text COLLATE "C" NOT NULL CHECK (draft_record_fingerprint ~ '^[0-9a-f]{64}$'),
  input_fingerprint text COLLATE "C" NOT NULL CHECK (input_fingerprint ~ '^[0-9a-f]{64}$'),
  byte_length bigint NOT NULL CHECK (byte_length BETWEEN 1 AND 268435456),
  chunk_count integer NOT NULL CHECK (chunk_count BETWEEN 1 AND 4096 AND chunk_count = ((byte_length + 65535) / 65536)),
  canonical_manifest bytea NOT NULL CHECK (octet_length(canonical_manifest) BETWEEN 1 AND 1048576),
  manifest_sha256 text COLLATE "C" NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$')
);

-- 9. review_source_chunks (immutable append-only)
CREATE TABLE ai_ark_m06.review_source_chunks (
  review_source_fingerprint text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.review_sources(review_source_fingerprint),
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  payload bytea NOT NULL CHECK (octet_length(payload) BETWEEN 1 AND 65536),
  payload_sha256 text COLLATE "C" NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (review_source_fingerprint, ordinal)
);

-- 10. resource_command_guards (mutable OCC)
CREATE TABLE ai_ark_m06.resource_command_guards (
  resource_identity_id text COLLATE "C" PRIMARY KEY CHECK (octet_length(resource_identity_id) BETWEEN 1 AND 2000),
  guard_version bigint NOT NULL CHECK (guard_version >= 1)
);

-- 11. editorial_reviews (mutable OCC)
CREATE TABLE ai_ark_m06.editorial_reviews (
  review_id text COLLATE "C" PRIMARY KEY CHECK (review_id ~ '^rev_[0-9a-f]{32}$'),
  draft_revision_id text COLLATE "C" NOT NULL CHECK (draft_revision_id ~ '^drv_[0-9a-f]{64}$'),
  draft_record_fingerprint text COLLATE "C" NOT NULL CHECK (draft_record_fingerprint ~ '^[0-9a-f]{64}$'),
  review_source_fingerprint text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.review_sources(review_source_fingerprint),
  resource_identity_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.resource_command_guards(resource_identity_id),
  resource_version_identity_id text COLLATE "C" NOT NULL CHECK (octet_length(resource_version_identity_id) BETWEEN 1 AND 2000),
  source_snapshot_id text COLLATE "C" NOT NULL CHECK (octet_length(source_snapshot_id) BETWEEN 1 AND 2000),
  source_revision text COLLATE "C" NOT NULL CHECK (source_revision ~ '^[0-9a-f]{40}$'),
  field_registry_version text COLLATE "C" NOT NULL CHECK (field_registry_version = 'm06-field-registry-v1'),
  field_registry_fingerprint text COLLATE "C" NOT NULL CHECK (field_registry_fingerprint ~ '^[0-9a-f]{64}$'),
  expected_predecessor_state_payload bytea NOT NULL CHECK (octet_length(expected_predecessor_state_payload) BETWEEN 2 AND 65536),
  state text COLLATE "C" NOT NULL CHECK (state IN ('OPEN', 'READY_FOR_APPROVAL', 'APPROVED', 'REJECTED', 'SUPERSEDED')),
  record_version bigint NOT NULL CHECK (record_version >= 1),
  decision_set_version bigint NOT NULL CHECK (decision_set_version >= 1),
  blocker_set_version bigint NOT NULL CHECK (blocker_set_version >= 1),
  note_set_version bigint NOT NULL CHECK (note_set_version >= 1),
  override_set_version bigint NOT NULL CHECK (override_set_version >= 1),
  opened_by text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.principals(principal_id),
  opened_at timestamptz NOT NULL,
  ready_at_or_null timestamptz,
  closed_at_or_null timestamptz,
  UNIQUE (review_id, resource_identity_id),
  CHECK (
    (state = 'OPEN' AND ready_at_or_null IS NULL AND closed_at_or_null IS NULL)
    OR (state = 'READY_FOR_APPROVAL' AND ready_at_or_null IS NOT NULL AND closed_at_or_null IS NULL)
    OR (state = 'APPROVED' AND ready_at_or_null IS NOT NULL AND closed_at_or_null IS NOT NULL)
    OR (state IN ('REJECTED', 'SUPERSEDED') AND closed_at_or_null IS NOT NULL)
  )
);
CREATE UNIQUE INDEX editorial_reviews_one_nonterminal_per_draft_idx
  ON ai_ark_m06.editorial_reviews (draft_revision_id COLLATE "C")
  WHERE state IN ('OPEN', 'READY_FOR_APPROVAL');
CREATE UNIQUE INDEX editorial_reviews_one_ready_per_version_idx
  ON ai_ark_m06.editorial_reviews (resource_version_identity_id COLLATE "C")
  WHERE state = 'READY_FOR_APPROVAL';
CREATE INDEX editorial_reviews_resource_version_idx
  ON ai_ark_m06.editorial_reviews (resource_version_identity_id COLLATE "C");

-- 12. field_decisions (immutable append-only)
CREATE TABLE ai_ark_m06.field_decisions (
  decision_id text COLLATE "C" PRIMARY KEY CHECK (decision_id ~ '^dec_[0-9a-f]{32}$'),
  review_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.editorial_reviews(review_id),
  field_key text COLLATE "C" NOT NULL CHECK (octet_length(field_key) BETWEEN 1 AND 300),
  ordinal integer NOT NULL CHECK (ordinal >= 1),
  supersedes_decision_id_or_null text COLLATE "C" CHECK (
    (ordinal = 1 AND supersedes_decision_id_or_null IS NULL)
    OR (ordinal > 1 AND supersedes_decision_id_or_null ~ '^dec_[0-9a-f]{32}$')
  ),
  decision text COLLATE "C" NOT NULL CHECK (decision IN ('ACCEPT', 'EDIT', 'REJECT', 'MARK_UNSUPPORTED', 'REQUEST_EVIDENCE', 'REQUEST_CREATOR_CLARIFICATION', 'HIDE')),
  reason_code text COLLATE "C" NOT NULL CHECK (reason_code IN ('SOURCE_CONFIRMED', 'COPY_CLARIFIED', 'DUPLICATE_REMOVED', 'OUT_OF_SCOPE_REMOVED', 'EVIDENCE_INSUFFICIENT', 'SOURCE_CONFLICT', 'IDENTITY_UNRESOLVED', 'LICENSE_UNRESOLVED', 'SAFETY_WITHHELD', 'CREATOR_INPUT_REQUIRED', 'TECHNICAL_CORRECTION', 'REVIEW_REJECTED')),
  reviewer_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.principals(principal_id),
  base_review_version bigint NOT NULL CHECK (base_review_version >= 1),
  base_field_version integer NOT NULL CHECK (base_field_version = ordinal - 1),
  decided_at timestamptz NOT NULL,
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 65536),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  UNIQUE (review_id, field_key, ordinal),
  UNIQUE (review_id, field_key, decision_id),
  FOREIGN KEY (review_id, field_key, supersedes_decision_id_or_null)
    REFERENCES ai_ark_m06.field_decisions(review_id, field_key, decision_id)
);
CREATE UNIQUE INDEX field_decisions_supersedes_unique_idx
  ON ai_ark_m06.field_decisions (supersedes_decision_id_or_null COLLATE "C")
  WHERE supersedes_decision_id_or_null IS NOT NULL;

-- 13. reviewer_notes (immutable append-only)
CREATE TABLE ai_ark_m06.reviewer_notes (
  note_id text COLLATE "C" PRIMARY KEY CHECK (note_id ~ '^not_[0-9a-f]{32}$'),
  review_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.editorial_reviews(review_id),
  scope_field_key_or_null text COLLATE "C" CHECK (scope_field_key_or_null IS NULL OR octet_length(scope_field_key_or_null) BETWEEN 1 AND 300),
  scope_blocker_id_or_null text COLLATE "C" CHECK (scope_blocker_id_or_null IS NULL OR scope_blocker_id_or_null ~ '^blk_[0-9a-f]{32}$'),
  author_principal_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.principals(principal_id),
  base_review_version bigint NOT NULL CHECK (base_review_version >= 1),
  created_at timestamptz NOT NULL,
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 16384),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  CHECK (NOT (scope_field_key_or_null IS NOT NULL AND scope_blocker_id_or_null IS NOT NULL))
);
CREATE INDEX reviewer_notes_review_idx
  ON ai_ark_m06.reviewer_notes (review_id COLLATE "C");

-- 14. review_blockers (immutable append-only)
CREATE TABLE ai_ark_m06.review_blockers (
  blocker_record_id text COLLATE "C" PRIMARY KEY CHECK (blocker_record_id ~ '^blk_[0-9a-f]{32}$'),
  occurrence_id text COLLATE "C" NOT NULL CHECK (occurrence_id ~ '^boc_[0-9a-f]{32}$'),
  review_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.editorial_reviews(review_id),
  blocker_code text COLLATE "C" NOT NULL CHECK (blocker_code IN (
    'NO_VALID_SKILL', 'AMBIGUOUS_RESOURCE_IDENTITY', 'MISSING_SOURCE_REVISION',
    'UNSUPPORTED_MATERIAL_CLAIM', 'INSTALLATION_WITHOUT_EVIDENCE', 'UNRESOLVED_LICENSE_CONFLICT',
    'DUPLICATE_UNRESOLVED', 'SEVERE_SOURCE_SAFETY_FINDING', 'SCHEMA_INVALID',
    'CREATOR_CLARIFICATION_REQUIRED', 'SOURCE_BYTES_UNAVAILABLE', 'UPSTREAM_INTEGRITY_FAILED',
    'INCOMPLETE_FIELD_DECISIONS', 'IDENTITY_VERSION_STALE',
    'NONMATERIAL_CREATOR_CLARIFICATION', 'NONMATERIAL_SOURCE_BYTES_UNAVAILABLE', 'ADVISORY_ACQUISITION_WARNING'
  )),
  subject_key text COLLATE "C" NOT NULL CHECK (octet_length(subject_key) BETWEEN 1 AND 2000),
  policy_version text COLLATE "C" NOT NULL CHECK (policy_version = 'm06-blocker-policy-v1'),
  occurrence_ordinal integer NOT NULL CHECK (occurrence_ordinal >= 1),
  transition_ordinal integer NOT NULL CHECK (transition_ordinal IN (1, 2)),
  prior_blocker_record_id_or_null text COLLATE "C" CHECK (prior_blocker_record_id_or_null IS NULL OR prior_blocker_record_id_or_null ~ '^blk_[0-9a-f]{32}$'),
  supersedes_occurrence_id_or_null text COLLATE "C" CHECK (supersedes_occurrence_id_or_null IS NULL OR supersedes_occurrence_id_or_null ~ '^boc_[0-9a-f]{32}$'),
  state text COLLATE "C" NOT NULL CHECK (state IN ('OPEN', 'RESOLVED')),
  condition_fingerprint text COLLATE "C" NOT NULL CHECK (condition_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 16384),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  UNIQUE (review_id, blocker_code, subject_key, policy_version, occurrence_ordinal, transition_ordinal),
  UNIQUE (occurrence_id, transition_ordinal),
  UNIQUE (review_id, blocker_record_id, occurrence_id, blocker_code, record_fingerprint),
  FOREIGN KEY (prior_blocker_record_id_or_null) REFERENCES ai_ark_m06.review_blockers(blocker_record_id),
  CHECK (
    (occurrence_ordinal = 1 AND transition_ordinal = 1 AND state = 'OPEN' AND prior_blocker_record_id_or_null IS NULL AND supersedes_occurrence_id_or_null IS NULL)
    OR (transition_ordinal = 2 AND state = 'RESOLVED' AND prior_blocker_record_id_or_null IS NOT NULL AND supersedes_occurrence_id_or_null IS NULL)
    OR (occurrence_ordinal > 1 AND transition_ordinal = 1 AND state = 'OPEN' AND prior_blocker_record_id_or_null IS NOT NULL AND supersedes_occurrence_id_or_null IS NOT NULL AND supersedes_occurrence_id_or_null <> occurrence_id)
  )
);
CREATE UNIQUE INDEX review_blockers_prior_unique_idx
  ON ai_ark_m06.review_blockers (prior_blocker_record_id_or_null COLLATE "C")
  WHERE prior_blocker_record_id_or_null IS NOT NULL;
CREATE UNIQUE INDEX review_blockers_supersedes_occ_unique_idx
  ON ai_ark_m06.review_blockers (supersedes_occurrence_id_or_null COLLATE "C")
  WHERE supersedes_occurrence_id_or_null IS NOT NULL;

-- 15. blocker_overrides (immutable append-only)
CREATE TABLE ai_ark_m06.blocker_overrides (
  override_id text COLLATE "C" PRIMARY KEY CHECK (override_id ~ '^ovr_[0-9a-f]{32}$'),
  review_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.editorial_reviews(review_id),
  blocker_occurrence_id text COLLATE "C" NOT NULL CHECK (blocker_occurrence_id ~ '^boc_[0-9a-f]{32}$'),
  open_blocker_record_id text COLLATE "C" NOT NULL CHECK (open_blocker_record_id ~ '^blk_[0-9a-f]{32}$'),
  open_blocker_record_fingerprint text COLLATE "C" NOT NULL CHECK (open_blocker_record_fingerprint ~ '^[0-9a-f]{64}$'),
  blocker_code text COLLATE "C" NOT NULL CHECK (blocker_code IN ('NONMATERIAL_CREATOR_CLARIFICATION', 'NONMATERIAL_SOURCE_BYTES_UNAVAILABLE', 'ADVISORY_ACQUISITION_WARNING')),
  reason_code text COLLATE "C" NOT NULL CHECK (reason_code IN ('SOURCE_CONFIRMED', 'COPY_CLARIFIED', 'DUPLICATE_REMOVED', 'OUT_OF_SCOPE_REMOVED', 'EVIDENCE_INSUFFICIENT', 'SOURCE_CONFLICT', 'IDENTITY_UNRESOLVED', 'LICENSE_UNRESOLVED', 'SAFETY_WITHHELD', 'CREATOR_INPUT_REQUIRED', 'TECHNICAL_CORRECTION', 'REVIEW_REJECTED')),
  authorized_by_principal_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.principals(principal_id),
  delegation_id_or_null text COLLATE "C" REFERENCES ai_ark_m06.delegations(delegation_id),
  base_review_version bigint NOT NULL CHECK (base_review_version >= 1),
  base_blocker_set_version bigint NOT NULL CHECK (base_blocker_set_version >= 1),
  created_at timestamptz NOT NULL,
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 16384),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  UNIQUE (review_id, blocker_occurrence_id),
  FOREIGN KEY (review_id, open_blocker_record_id, blocker_occurrence_id, blocker_code, open_blocker_record_fingerprint)
    REFERENCES ai_ark_m06.review_blockers(review_id, blocker_record_id, occurrence_id, blocker_code, record_fingerprint)
);

-- 16. publication_snapshots (immutable append-only)
CREATE TABLE ai_ark_m06.publication_snapshots (
  publication_snapshot_id text COLLATE "C" PRIMARY KEY CHECK (publication_snapshot_id ~ '^pub_[0-9a-f]{64}$'),
  resource_identity_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.resource_command_guards(resource_identity_id),
  resource_version_identity_id text COLLATE "C" NOT NULL CHECK (octet_length(resource_version_identity_id) BETWEEN 1 AND 2000),
  source_snapshot_id text COLLATE "C" NOT NULL CHECK (octet_length(source_snapshot_id) BETWEEN 1 AND 2000),
  source_revision text COLLATE "C" NOT NULL CHECK (source_revision ~ '^[0-9a-f]{40}$'),
  draft_revision_id text COLLATE "C" NOT NULL CHECK (draft_revision_id ~ '^drv_[0-9a-f]{64}$'),
  editorial_review_id text COLLATE "C" NOT NULL UNIQUE CHECK (editorial_review_id ~ '^rev_[0-9a-f]{32}$'),
  predecessor_publication_snapshot_id_or_null text COLLATE "C" CHECK (predecessor_publication_snapshot_id_or_null IS NULL OR predecessor_publication_snapshot_id_or_null ~ '^pub_[0-9a-f]{64}$'),
  replacement_kind text COLLATE "C" NOT NULL CHECK (replacement_kind IN ('INITIAL', 'SUPERSEDES_APPROVED', 'CORRECTS_HIDDEN', 'CORRECTS_REVOKED')),
  content_fingerprint text COLLATE "C" NOT NULL CHECK (content_fingerprint ~ '^[0-9a-f]{64}$'),
  provenance_fingerprint text COLLATE "C" NOT NULL CHECK (provenance_fingerprint ~ '^[0-9a-f]{64}$'),
  private_provenance_fingerprint text COLLATE "C" NOT NULL CHECK (private_provenance_fingerprint ~ '^[0-9a-f]{64}$'),
  publication_policy_version text COLLATE "C" NOT NULL CHECK (publication_policy_version = 'm06-publication-policy-v1'),
  field_registry_fingerprint text COLLATE "C" NOT NULL CHECK (field_registry_fingerprint ~ '^[0-9a-f]{64}$'),
  approved_by_principal_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.principals(principal_id),
  approved_at timestamptz NOT NULL,
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 16777216),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  UNIQUE (publication_snapshot_id, resource_identity_id),
  FOREIGN KEY (editorial_review_id, resource_identity_id)
    REFERENCES ai_ark_m06.editorial_reviews(review_id, resource_identity_id),
  FOREIGN KEY (predecessor_publication_snapshot_id_or_null, resource_identity_id)
    REFERENCES ai_ark_m06.publication_snapshots(publication_snapshot_id, resource_identity_id),
  CHECK ((replacement_kind = 'INITIAL') = (predecessor_publication_snapshot_id_or_null IS NULL))
);
CREATE UNIQUE INDEX publication_snapshots_predecessor_unique_idx
  ON ai_ark_m06.publication_snapshots (predecessor_publication_snapshot_id_or_null COLLATE "C")
  WHERE predecessor_publication_snapshot_id_or_null IS NOT NULL;
CREATE UNIQUE INDEX publication_snapshots_one_initial_per_resource_idx
  ON ai_ark_m06.publication_snapshots (resource_identity_id COLLATE "C")
  WHERE replacement_kind = 'INITIAL';

-- 17. publication_provenance (immutable append-only)
CREATE TABLE ai_ark_m06.publication_provenance (
  publication_snapshot_id text COLLATE "C" PRIMARY KEY REFERENCES ai_ark_m06.publication_snapshots(publication_snapshot_id),
  review_source_fingerprint text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.review_sources(review_source_fingerprint),
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 33554432),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$')
);

-- 18. publication_status_transitions (immutable append-only)
CREATE TABLE ai_ark_m06.publication_status_transitions (
  transition_id text COLLATE "C" PRIMARY KEY CHECK (transition_id ~ '^pst_[0-9a-f]{64}$'),
  publication_snapshot_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.publication_snapshots(publication_snapshot_id),
  prior_transition_id_or_null text COLLATE "C" CHECK (prior_transition_id_or_null IS NULL OR prior_transition_id_or_null ~ '^pst_[0-9a-f]{64}$'),
  from_status_or_null text COLLATE "C" CHECK (from_status_or_null IS NULL OR from_status_or_null IN ('INTERNAL_APPROVED', 'INTERNAL_HIDDEN', 'SUPERSEDED', 'REVOKED')),
  to_status text COLLATE "C" NOT NULL CHECK (to_status IN ('INTERNAL_APPROVED', 'INTERNAL_HIDDEN', 'SUPERSEDED', 'REVOKED')),
  reason_code text COLLATE "C" NOT NULL CHECK (reason_code IN ('INITIAL_APPROVAL', 'NEW_APPROVED_REVISION', 'EDITORIAL_HIDE', 'EVIDENCE_REVOKED', 'SAFETY_REVOKED', 'IDENTITY_REVOKED')),
  actor_principal_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.principals(principal_id),
  occurred_at timestamptz NOT NULL,
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 16384),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  UNIQUE (publication_snapshot_id, transition_id),
  UNIQUE (publication_snapshot_id, transition_id, to_status),
  FOREIGN KEY (publication_snapshot_id, prior_transition_id_or_null)
    REFERENCES ai_ark_m06.publication_status_transitions(publication_snapshot_id, transition_id),
  CHECK (
    (from_status_or_null IS NULL AND to_status = 'INTERNAL_APPROVED' AND prior_transition_id_or_null IS NULL AND reason_code = 'INITIAL_APPROVAL')
    OR (from_status_or_null = 'INTERNAL_APPROVED' AND to_status = 'SUPERSEDED' AND prior_transition_id_or_null IS NOT NULL AND reason_code = 'NEW_APPROVED_REVISION')
    OR (from_status_or_null = 'INTERNAL_APPROVED' AND to_status = 'INTERNAL_HIDDEN' AND prior_transition_id_or_null IS NOT NULL AND reason_code = 'EDITORIAL_HIDE')
    OR (from_status_or_null = 'INTERNAL_APPROVED' AND to_status = 'REVOKED' AND prior_transition_id_or_null IS NOT NULL AND reason_code IN ('EVIDENCE_REVOKED', 'SAFETY_REVOKED', 'IDENTITY_REVOKED'))
  )
);
CREATE UNIQUE INDEX pub_transitions_one_initial_per_snap_idx
  ON ai_ark_m06.publication_status_transitions (publication_snapshot_id COLLATE "C")
  WHERE prior_transition_id_or_null IS NULL;
CREATE UNIQUE INDEX pub_transitions_one_next_per_prior_idx
  ON ai_ark_m06.publication_status_transitions (prior_transition_id_or_null COLLATE "C")
  WHERE prior_transition_id_or_null IS NOT NULL;

-- 19. current_publications (mutable CAS)
CREATE TABLE ai_ark_m06.current_publications (
  resource_identity_id text COLLATE "C" PRIMARY KEY REFERENCES ai_ark_m06.resource_command_guards(resource_identity_id),
  approved_snapshot_id_or_null text COLLATE "C" CHECK (approved_snapshot_id_or_null IS NULL OR approved_snapshot_id_or_null ~ '^pub_[0-9a-f]{64}$'),
  latest_historical_snapshot_id_or_null text COLLATE "C" CHECK (latest_historical_snapshot_id_or_null IS NULL OR latest_historical_snapshot_id_or_null ~ '^pub_[0-9a-f]{64}$'),
  latest_historical_status_or_null text COLLATE "C" CHECK (latest_historical_status_or_null IS NULL OR latest_historical_status_or_null IN ('INTERNAL_APPROVED', 'INTERNAL_HIDDEN', 'SUPERSEDED', 'REVOKED')),
  latest_transition_id_or_null text COLLATE "C" CHECK (latest_transition_id_or_null IS NULL OR latest_transition_id_or_null ~ '^pst_[0-9a-f]{64}$'),
  pointer_version bigint NOT NULL CHECK (pointer_version >= 1),
  FOREIGN KEY (approved_snapshot_id_or_null, resource_identity_id)
    REFERENCES ai_ark_m06.publication_snapshots(publication_snapshot_id, resource_identity_id),
  FOREIGN KEY (latest_historical_snapshot_id_or_null, resource_identity_id)
    REFERENCES ai_ark_m06.publication_snapshots(publication_snapshot_id, resource_identity_id),
  FOREIGN KEY (latest_historical_snapshot_id_or_null, latest_transition_id_or_null, latest_historical_status_or_null)
    REFERENCES ai_ark_m06.publication_status_transitions(publication_snapshot_id, transition_id, to_status),
  CHECK (
    (approved_snapshot_id_or_null IS NULL AND latest_historical_snapshot_id_or_null IS NULL AND latest_historical_status_or_null IS NULL AND latest_transition_id_or_null IS NULL)
    OR (approved_snapshot_id_or_null IS NOT NULL AND latest_historical_snapshot_id_or_null = approved_snapshot_id_or_null AND latest_historical_status_or_null = 'INTERNAL_APPROVED' AND latest_transition_id_or_null IS NOT NULL)
    OR (approved_snapshot_id_or_null IS NULL AND latest_historical_snapshot_id_or_null IS NOT NULL AND latest_historical_status_or_null IN ('INTERNAL_HIDDEN', 'REVOKED') AND latest_transition_id_or_null IS NOT NULL)
  )
);

-- 20. command_requests (immutable append-only)
CREATE TABLE ai_ark_m06.command_requests (
  principal_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.principals(principal_id),
  command_kind text COLLATE "C" NOT NULL CHECK (command_kind IN (
    'OpenReview', 'RecordFieldDecision', 'AddReviewerNote', 'EvaluateReview',
    'OverrideSoftBlocker', 'RejectReview', 'ApproveInternalPublication',
    'HideInternalPublication', 'RevokeInternalPublication', 'InvitePrincipal',
    'RevokeInvitation', 'AssignRole', 'RevokeRole', 'GrantDelegation', 'RevokeDelegation'
  )),
  object_scope_kind text COLLATE "C" NOT NULL CHECK (object_scope_kind IN ('GLOBAL_AUTH', 'PRINCIPAL', 'RESOURCE', 'EDITORIAL_REVIEW', 'PUBLICATION_SNAPSHOT', 'DRAFT_REVISION')),
  object_scope_id text COLLATE "C" NOT NULL CHECK (octet_length(object_scope_id) BETWEEN 1 AND 2000),
  encoded_key text COLLATE "C" NOT NULL CHECK (encoded_key ~ '^(?:[0-9a-f]{2}){1,200}$'),
  request_fingerprint text COLLATE "C" NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  canonical_request bytea NOT NULL CHECK (octet_length(canonical_request) BETWEEN 1 AND 65536),
  canonical_result bytea NOT NULL CHECK (octet_length(canonical_result) BETWEEN 1 AND 65536),
  result_sha256 text COLLATE "C" NOT NULL CHECK (result_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (principal_id, command_kind, object_scope_kind, object_scope_id, encoded_key)
);

-- 21. audit_chain_heads (mutable CAS, seeded for GLOBAL_AUTH/global-auth)
CREATE TABLE ai_ark_m06.audit_chain_heads (
  scope_kind text COLLATE "C" NOT NULL CHECK (scope_kind IN ('GLOBAL_AUTH', 'PRINCIPAL', 'RESOURCE')),
  scope_id text COLLATE "C" NOT NULL CHECK (octet_length(scope_id) BETWEEN 1 AND 2000),
  last_sequence bigint NOT NULL CHECK (last_sequence >= 0),
  last_event_id_or_null text COLLATE "C" CHECK (last_event_id_or_null IS NULL OR last_event_id_or_null ~ '^aud_[0-9a-f]{64}$'),
  last_event_fingerprint_or_null text COLLATE "C" CHECK (last_event_fingerprint_or_null IS NULL OR last_event_fingerprint_or_null ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (scope_kind, scope_id),
  CHECK (
    (scope_kind = 'GLOBAL_AUTH' AND scope_id = 'global-auth')
    OR (scope_kind = 'PRINCIPAL' AND scope_id ~ '^pri_[0-9a-f]{32}$')
    OR (scope_kind = 'RESOURCE')
  ),
  CHECK (
    (last_sequence = 0 AND last_event_id_or_null IS NULL AND last_event_fingerprint_or_null IS NULL)
    OR (last_sequence > 0 AND last_event_id_or_null IS NOT NULL AND last_event_fingerprint_or_null IS NOT NULL)
  )
);

INSERT INTO ai_ark_m06.audit_chain_heads (scope_kind, scope_id, last_sequence, last_event_id_or_null, last_event_fingerprint_or_null)
VALUES ('GLOBAL_AUTH', 'global-auth', 0, NULL, NULL);

-- 22. audit_events (immutable append-only)
CREATE TABLE ai_ark_m06.audit_events (
  event_id text COLLATE "C" PRIMARY KEY CHECK (event_id ~ '^aud_[0-9a-f]{64}$'),
  scope_kind text COLLATE "C" NOT NULL CHECK (scope_kind IN ('GLOBAL_AUTH', 'PRINCIPAL', 'RESOURCE')),
  scope_id text COLLATE "C" NOT NULL CHECK (octet_length(scope_id) BETWEEN 1 AND 2000),
  sequence bigint NOT NULL CHECK (sequence >= 1),
  prior_event_fingerprint text COLLATE "C" CHECK (
    (sequence = 1 AND prior_event_fingerprint IS NULL)
    OR (sequence > 1 AND prior_event_fingerprint ~ '^[0-9a-f]{64}$')
  ),
  event_type text COLLATE "C" NOT NULL CHECK (event_type IN (
    'BOOTSTRAP_COMPLETED', 'AUTHENTICATION_DENIED', 'SESSION_AUTHENTICATED', 'SESSION_REVOKED',
    'AUTHORIZATION_DENIED', 'REVIEW_OPENED', 'FIELD_DECISION_RECORDED', 'REVIEWER_NOTE_ADDED',
    'BLOCKER_OPENED', 'BLOCKER_RESOLVED', 'REVIEW_READY', 'REVIEW_REJECTED',
    'IDENTITY_RECONCILED', 'PUBLICATION_APPROVED', 'PUBLICATION_SUPERSEDED', 'PUBLICATION_HIDDEN',
    'PUBLICATION_REVOKED', 'ROLE_ASSIGNED', 'ROLE_REVOKED', 'RESTRICTED_EVIDENCE_ACCESSED',
    'BLOCKER_SOFT_OVERRIDE_RECORDED', 'INVITATION_CREATED', 'INVITATION_CONSUMED',
    'INVITATION_REVOKED', 'DELEGATION_GRANTED', 'DELEGATION_CONSUMED', 'DELEGATION_REVOKED'
  )),
  actor_principal_id_or_system text COLLATE "C" NOT NULL CHECK (actor_principal_id_or_system = 'SYSTEM' OR actor_principal_id_or_system ~ '^pri_[0-9a-f]{32}$'),
  session_id_or_null text COLLATE "C" CHECK (
    (actor_principal_id_or_system = 'SYSTEM' AND session_id_or_null IS NULL)
    OR (actor_principal_id_or_system <> 'SYSTEM' AND (session_id_or_null IS NULL OR session_id_or_null ~ '^ses_[0-9a-f]{32}$'))
  ),
  request_id text COLLATE "C" NOT NULL CHECK (request_id ~ '^req_[0-9a-f]{32}$'),
  subject_type text COLLATE "C" NOT NULL CHECK (subject_type IN (
    'GLOBAL_AUTH', 'PRINCIPAL', 'INVITATION', 'ROLE_ASSIGNMENT', 'DELEGATION', 'SESSION',
    'EDITORIAL_REVIEW', 'FIELD_DECISION', 'REVIEWER_NOTE', 'REVIEW_BLOCKER',
    'BLOCKER_OVERRIDE', 'PUBLICATION_SNAPSHOT', 'SOURCE_EVIDENCE'
  )),
  subject_id text COLLATE "C" NOT NULL CHECK (octet_length(subject_id) BETWEEN 1 AND 2000),
  occurred_at timestamptz NOT NULL,
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 32768),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  UNIQUE (scope_kind, scope_id, sequence),
  FOREIGN KEY (scope_kind, scope_id) REFERENCES ai_ark_m06.audit_chain_heads(scope_kind, scope_id)
);

-- 23. outbox_events (immutable append-only)
CREATE TABLE ai_ark_m06.outbox_events (
  event_id text COLLATE "C" PRIMARY KEY CHECK (event_id ~ '^evt_[0-9a-f]{64}$'),
  event_type text COLLATE "C" NOT NULL CHECK (event_type IN (
    'PUBLICATION_SNAPSHOT_APPROVED_V1',
    'PUBLICATION_SNAPSHOT_SUPERSEDED_AND_APPROVED_V1',
    'PUBLICATION_SNAPSHOT_HIDDEN_V1',
    'PUBLICATION_SNAPSHOT_REVOKED_V1'
  )),
  resource_identity_id text COLLATE "C" NOT NULL REFERENCES ai_ark_m06.resource_command_guards(resource_identity_id),
  aggregate_version bigint NOT NULL CHECK (aggregate_version >= 1),
  payload_fingerprint text COLLATE "C" NOT NULL CHECK (payload_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  canonical_payload bytea NOT NULL CHECK (octet_length(canonical_payload) BETWEEN 1 AND 32768),
  record_fingerprint text COLLATE "C" NOT NULL UNIQUE CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  UNIQUE (resource_identity_id, aggregate_version)
);

-- 24. outbox_delivery (mutable bounded operational state, projection-owned)
CREATE TABLE ai_ark_m06.outbox_delivery (
  event_id text COLLATE "C" PRIMARY KEY REFERENCES ai_ark_m06.outbox_events(event_id),
  status text COLLATE "C" NOT NULL CHECK (status IN ('PENDING', 'LEASED', 'DELIVERED', 'DEAD_LETTERED')),
  attempt_count integer NOT NULL CHECK (attempt_count BETWEEN 0 AND 128),
  lease_owner_or_null text COLLATE "C" CHECK (lease_owner_or_null IS NULL OR octet_length(lease_owner_or_null) BETWEEN 1 AND 200),
  lease_expires_at_or_null timestamptz,
  delivered_at_or_null timestamptz,
  last_error_code_or_null text COLLATE "C" CHECK (last_error_code_or_null IS NULL OR octet_length(last_error_code_or_null) BETWEEN 1 AND 100),
  delivery_version bigint NOT NULL CHECK (delivery_version >= 1),
  CHECK (
    (status = 'LEASED' AND lease_owner_or_null IS NOT NULL AND lease_expires_at_or_null IS NOT NULL AND delivered_at_or_null IS NULL)
    OR (status = 'DELIVERED' AND delivered_at_or_null IS NOT NULL AND lease_owner_or_null IS NULL AND lease_expires_at_or_null IS NULL)
    OR (status IN ('PENDING', 'DEAD_LETTERED') AND lease_owner_or_null IS NULL AND lease_expires_at_or_null IS NULL AND delivered_at_or_null IS NULL)
  )
);

-- Immutability trigger function
CREATE FUNCTION ai_ark_m06.m06_reject_immutable_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_IMMUTABLE_RECORD';
END;
$$;

-- Closed-column OCC/CAS update guards for the 8 mutable tables
CREATE FUNCTION ai_ark_m06.m06_guard_global_auth_guard_update() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.auth_set_version <> OLD.auth_set_version + 1
    OR (OLD.bootstrap_completed AND NOT NEW.bootstrap_completed)
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_MUTABLE_GUARD_VIOLATION';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_guard_principals_update() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.principal_id IS DISTINCT FROM OLD.principal_id
    OR NEW.issuer IS DISTINCT FROM OLD.issuer
    OR NEW.subject IS DISTINCT FROM OLD.subject
    OR NEW.first_invitation_id IS DISTINCT FROM OLD.first_invitation_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.role_assignments_version <> OLD.role_assignments_version + 1
    OR NEW.updated_at < OLD.updated_at
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_MUTABLE_GUARD_VIOLATION';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_guard_sessions_update() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.session_id IS DISTINCT FROM OLD.session_id
    OR NEW.principal_id IS DISTINCT FROM OLD.principal_id
    OR NEW.session_token_sha256 IS DISTINCT FROM OLD.session_token_sha256
    OR NEW.csrf_token_sha256 IS DISTINCT FROM OLD.csrf_token_sha256
    OR NEW.role_assignments_version IS DISTINCT FROM OLD.role_assignments_version
    OR NEW.auth_time IS DISTINCT FROM OLD.auth_time
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.assurance_level IS DISTINCT FROM OLD.assurance_level
    OR NEW.assurance_payload IS DISTINCT FROM OLD.assurance_payload
    OR NEW.session_version <> OLD.session_version + 1
    OR NEW.last_seen_at < OLD.last_seen_at
    OR (OLD.revoked_at_or_null IS NOT NULL AND (
      NEW.revoked_at_or_null IS DISTINCT FROM OLD.revoked_at_or_null
      OR NEW.revoked_reason_or_null IS DISTINCT FROM OLD.revoked_reason_or_null
    ))
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_MUTABLE_GUARD_VIOLATION';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_guard_resource_command_guards_update() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.resource_identity_id IS DISTINCT FROM OLD.resource_identity_id
    OR NEW.guard_version <> OLD.guard_version + 1
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_MUTABLE_GUARD_VIOLATION';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_guard_editorial_reviews_update() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.review_id IS DISTINCT FROM OLD.review_id
    OR NEW.draft_revision_id IS DISTINCT FROM OLD.draft_revision_id
    OR NEW.draft_record_fingerprint IS DISTINCT FROM OLD.draft_record_fingerprint
    OR NEW.review_source_fingerprint IS DISTINCT FROM OLD.review_source_fingerprint
    OR NEW.resource_identity_id IS DISTINCT FROM OLD.resource_identity_id
    OR NEW.resource_version_identity_id IS DISTINCT FROM OLD.resource_version_identity_id
    OR NEW.source_snapshot_id IS DISTINCT FROM OLD.source_snapshot_id
    OR NEW.source_revision IS DISTINCT FROM OLD.source_revision
    OR NEW.field_registry_version IS DISTINCT FROM OLD.field_registry_version
    OR NEW.field_registry_fingerprint IS DISTINCT FROM OLD.field_registry_fingerprint
    OR NEW.expected_predecessor_state_payload IS DISTINCT FROM OLD.expected_predecessor_state_payload
    OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
    OR NEW.opened_at IS DISTINCT FROM OLD.opened_at
    OR NEW.record_version <> OLD.record_version + 1
    OR NEW.decision_set_version < OLD.decision_set_version
    OR NEW.decision_set_version > OLD.decision_set_version + 1
    OR NEW.blocker_set_version < OLD.blocker_set_version
    OR NEW.blocker_set_version > OLD.blocker_set_version + 1
    OR NEW.note_set_version < OLD.note_set_version
    OR NEW.note_set_version > OLD.note_set_version + 1
    OR NEW.override_set_version < OLD.override_set_version
    OR NEW.override_set_version > OLD.override_set_version + 1
    OR OLD.state IN ('APPROVED', 'REJECTED', 'SUPERSEDED')
    OR (OLD.state = 'OPEN' AND NEW.state NOT IN ('OPEN', 'READY_FOR_APPROVAL', 'REJECTED', 'SUPERSEDED'))
    OR (OLD.state = 'READY_FOR_APPROVAL' AND NEW.state NOT IN ('OPEN', 'READY_FOR_APPROVAL', 'APPROVED', 'REJECTED', 'SUPERSEDED'))
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_MUTABLE_GUARD_VIOLATION';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_guard_current_publications_update() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.resource_identity_id IS DISTINCT FROM OLD.resource_identity_id
    OR NEW.pointer_version <> OLD.pointer_version + 1
    OR (OLD.latest_historical_snapshot_id_or_null IS NOT NULL AND NEW.latest_historical_snapshot_id_or_null IS NULL)
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_MUTABLE_GUARD_VIOLATION';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_guard_audit_chain_heads_update() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.scope_kind IS DISTINCT FROM OLD.scope_kind
    OR NEW.scope_id IS DISTINCT FROM OLD.scope_id
    OR NEW.last_sequence <= OLD.last_sequence
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_MUTABLE_GUARD_VIOLATION';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_guard_outbox_delivery_update() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.event_id IS DISTINCT FROM OLD.event_id
    OR NEW.delivery_version <> OLD.delivery_version + 1
    OR NEW.attempt_count < OLD.attempt_count
    OR OLD.status IN ('DELIVERED', 'DEAD_LETTERED')
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_MUTABLE_GUARD_VIOLATION';
  END IF;
  RETURN NEW;
END;
$$;

-- Immediate chunk validation trigger
CREATE FUNCTION ai_ark_m06.m06_validate_review_source_chunk() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE parent record; expected_hash text;
BEGIN
  SELECT * INTO parent FROM ai_ark_m06.review_sources WHERE review_source_fingerprint = NEW.review_source_fingerprint;
  expected_hash := convert_from(parent.canonical_manifest, 'UTF8')::jsonb->'chunkHashes'->>NEW.ordinal;
  IF parent.review_source_fingerprint IS NULL
    OR NEW.ordinal >= parent.chunk_count
    OR (NEW.ordinal < parent.chunk_count - 1 AND octet_length(NEW.payload) <> 65536)
    OR encode(sha256(NEW.payload), 'hex') <> NEW.payload_sha256
    OR expected_hash IS NULL
    OR expected_hash <> NEW.payload_sha256
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_REVIEW_SOURCE_CHUNK_INVALID';
  END IF;
  RETURN NEW;
END;
$$;

-- Deferred closure validation functions
CREATE FUNCTION ai_ark_m06.m06_validate_auth_transition_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE payload jsonb; target_exists boolean;
BEGIN
  payload := convert_from(NEW.canonical_payload, 'UTF8')::jsonb;
  IF NEW.target_kind = 'INVITATION' THEN
    SELECT EXISTS (SELECT 1 FROM ai_ark_m06.invitations WHERE invitation_id = NEW.target_id) INTO target_exists;
  ELSIF NEW.target_kind = 'ROLE_ASSIGNMENT' THEN
    SELECT EXISTS (SELECT 1 FROM ai_ark_m06.role_assignments WHERE assignment_id = NEW.target_id) INTO target_exists;
  ELSE
    SELECT EXISTS (SELECT 1 FROM ai_ark_m06.delegations WHERE delegation_id = NEW.target_id) INTO target_exists;
  END IF;
  IF NOT target_exists
    OR payload->>'schemaVersion' IS DISTINCT FROM 'M06_AUTH_TRANSITION_V1'
    OR payload->>'transitionId' IS DISTINCT FROM NEW.transition_id
    OR payload->>'targetKind' IS DISTINCT FROM NEW.target_kind
    OR payload->>'targetId' IS DISTINCT FROM NEW.target_id
    OR payload->>'transitionKind' IS DISTINCT FROM NEW.transition_kind
    OR payload->>'actorPrincipalIdOrSystem' IS DISTINCT FROM NEW.actor_principal_id_or_system
    OR payload->>'recordFingerprint' IS DISTINCT FROM NEW.record_fingerprint
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_AUTH_TRANSITION_CLOSURE_INVALID';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_validate_review_source_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE parent record; chunks record; manifest json;
BEGIN
  SELECT * INTO parent FROM ai_ark_m06.review_sources WHERE review_source_fingerprint = NEW.review_source_fingerprint;
  SELECT count(*) count_value, min(ordinal) min_ordinal, max(ordinal) max_ordinal,
         sum(octet_length(payload)) total_bytes,
         bool_and(encode(sha256(payload), 'hex') = payload_sha256) hashes_valid,
         string_agg(payload, ''::bytea ORDER BY ordinal) full_payload
    INTO chunks
    FROM ai_ark_m06.review_source_chunks
   WHERE review_source_fingerprint = NEW.review_source_fingerprint;
  manifest := convert_from(parent.canonical_manifest, 'UTF8')::json;
  IF parent.review_source_fingerprint IS NULL
    OR chunks.count_value <> parent.chunk_count
    OR chunks.min_ordinal <> 0
    OR chunks.max_ordinal <> parent.chunk_count - 1
    OR chunks.total_bytes <> parent.byte_length
    OR NOT chunks.hashes_valid
    OR encode(sha256(chunks.full_payload), 'hex') IS DISTINCT FROM parent.review_source_fingerprint
    OR encode(sha256(parent.canonical_manifest), 'hex') <> parent.manifest_sha256
    OR (manifest->>'schemaVersion') IS DISTINCT FROM 'M06_REVIEW_SOURCE_MANIFEST_V1'
    OR (manifest->>'reviewSourceFingerprint') IS DISTINCT FROM parent.review_source_fingerprint
    OR (manifest->>'draftRevisionId') IS DISTINCT FROM parent.draft_revision_id
    OR (manifest->>'draftRecordFingerprint') IS DISTINCT FROM parent.draft_record_fingerprint
    OR (manifest->>'inputFingerprint') IS DISTINCT FROM parent.input_fingerprint
    OR ((manifest->>'byteLength')::bigint) IS DISTINCT FROM parent.byte_length
    OR ((manifest->>'chunkCount')::integer) IS DISTINCT FROM parent.chunk_count
    OR json_array_length(manifest->'chunkHashes') IS DISTINCT FROM parent.chunk_count
    OR EXISTS (
      SELECT 1 FROM ai_ark_m06.review_source_chunks c
       WHERE c.review_source_fingerprint = NEW.review_source_fingerprint
         AND c.ordinal < parent.chunk_count - 1
         AND octet_length(c.payload) <> 65536
    )
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_REVIEW_SOURCE_CLOSURE_INVALID';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_validate_field_decision_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE payload jsonb; prior_ordinal integer;
BEGIN
  payload := convert_from(NEW.canonical_payload, 'UTF8')::jsonb;
  IF NEW.ordinal > 1 THEN
    SELECT ordinal INTO prior_ordinal
      FROM ai_ark_m06.field_decisions
     WHERE review_id = NEW.review_id
       AND field_key = NEW.field_key
       AND decision_id = NEW.supersedes_decision_id_or_null;
    IF prior_ordinal IS DISTINCT FROM NEW.ordinal - 1 THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_FIELD_DECISION_CLOSURE_INVALID';
    END IF;
  END IF;
  IF payload->>'decisionId' IS DISTINCT FROM NEW.decision_id
    OR payload->>'reviewId' IS DISTINCT FROM NEW.review_id
    OR payload->>'fieldKey' IS DISTINCT FROM NEW.field_key
    OR ((payload->>'ordinal')::integer) IS DISTINCT FROM NEW.ordinal
    OR payload->>'decision' IS DISTINCT FROM NEW.decision
    OR payload->>'reasonCode' IS DISTINCT FROM NEW.reason_code
    OR payload->>'reviewerId' IS DISTINCT FROM NEW.reviewer_id
    OR payload->>'recordFingerprint' IS DISTINCT FROM NEW.record_fingerprint
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_FIELD_DECISION_CLOSURE_INVALID';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_validate_review_blocker_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE payload jsonb; prior_row record;
BEGIN
  payload := convert_from(NEW.canonical_payload, 'UTF8')::jsonb;
  IF NEW.transition_ordinal = 2 THEN
    SELECT * INTO prior_row
      FROM ai_ark_m06.review_blockers
     WHERE blocker_record_id = NEW.prior_blocker_record_id_or_null;
    IF prior_row.blocker_record_id IS NULL
      OR prior_row.review_id IS DISTINCT FROM NEW.review_id
      OR prior_row.blocker_code IS DISTINCT FROM NEW.blocker_code
      OR prior_row.subject_key IS DISTINCT FROM NEW.subject_key
      OR prior_row.policy_version IS DISTINCT FROM NEW.policy_version
      OR prior_row.occurrence_id IS DISTINCT FROM NEW.occurrence_id
      OR prior_row.occurrence_ordinal IS DISTINCT FROM NEW.occurrence_ordinal
      OR prior_row.transition_ordinal <> 1
      OR prior_row.state <> 'OPEN'
    THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_REVIEW_BLOCKER_CLOSURE_INVALID';
    END IF;
  ELSIF NEW.occurrence_ordinal > 1 AND NEW.transition_ordinal = 1 THEN
    SELECT * INTO prior_row
      FROM ai_ark_m06.review_blockers
     WHERE blocker_record_id = NEW.prior_blocker_record_id_or_null;
    IF prior_row.blocker_record_id IS NULL
      OR prior_row.review_id IS DISTINCT FROM NEW.review_id
      OR prior_row.blocker_code IS DISTINCT FROM NEW.blocker_code
      OR prior_row.subject_key IS DISTINCT FROM NEW.subject_key
      OR prior_row.policy_version IS DISTINCT FROM NEW.policy_version
      OR prior_row.occurrence_id IS DISTINCT FROM NEW.supersedes_occurrence_id_or_null
      OR prior_row.occurrence_ordinal <> NEW.occurrence_ordinal - 1
      OR prior_row.transition_ordinal <> 2
      OR prior_row.state <> 'RESOLVED'
    THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_REVIEW_BLOCKER_CLOSURE_INVALID';
    END IF;
  END IF;
  IF payload->>'blockerRecordId' IS DISTINCT FROM NEW.blocker_record_id
    OR payload->>'occurrenceId' IS DISTINCT FROM NEW.occurrence_id
    OR payload->>'reviewId' IS DISTINCT FROM NEW.review_id
    OR payload->>'blockerCode' IS DISTINCT FROM NEW.blocker_code
    OR payload->>'subjectKey' IS DISTINCT FROM NEW.subject_key
    OR payload->>'policyVersion' IS DISTINCT FROM NEW.policy_version
    OR ((payload->>'occurrenceOrdinal')::integer) IS DISTINCT FROM NEW.occurrence_ordinal
    OR ((payload->>'transitionOrdinal')::integer) IS DISTINCT FROM NEW.transition_ordinal
    OR payload->>'state' IS DISTINCT FROM NEW.state
    OR payload->>'conditionFingerprint' IS DISTINCT FROM NEW.condition_fingerprint
    OR payload->>'recordFingerprint' IS DISTINCT FROM NEW.record_fingerprint
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_REVIEW_BLOCKER_CLOSURE_INVALID';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_validate_blocker_override_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE payload jsonb; blocker_row record;
BEGIN
  payload := convert_from(NEW.canonical_payload, 'UTF8')::jsonb;
  SELECT * INTO blocker_row
    FROM ai_ark_m06.review_blockers
   WHERE blocker_record_id = NEW.open_blocker_record_id;
  IF blocker_row.blocker_record_id IS NULL
    OR blocker_row.state <> 'OPEN'
    OR blocker_row.transition_ordinal <> 1
    OR EXISTS (
      SELECT 1 FROM ai_ark_m06.review_blockers r
       WHERE r.occurrence_id = NEW.blocker_occurrence_id
         AND r.transition_ordinal = 2
    )
    OR payload->>'overrideId' IS DISTINCT FROM NEW.override_id
    OR payload->>'reviewId' IS DISTINCT FROM NEW.review_id
    OR payload->>'blockerOccurrenceId' IS DISTINCT FROM NEW.blocker_occurrence_id
    OR payload->>'openBlockerRecordId' IS DISTINCT FROM NEW.open_blocker_record_id
    OR payload->>'openBlockerRecordFingerprint' IS DISTINCT FROM NEW.open_blocker_record_fingerprint
    OR payload->>'blockerCode' IS DISTINCT FROM NEW.blocker_code
    OR payload->>'reasonCode' IS DISTINCT FROM NEW.reason_code
    OR payload->>'authorizedByPrincipalId' IS DISTINCT FROM NEW.authorized_by_principal_id
    OR payload->>'recordFingerprint' IS DISTINCT FROM NEW.record_fingerprint
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_BLOCKER_OVERRIDE_CLOSURE_INVALID';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_validate_publication_snapshot_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE payload jsonb; review_state text; expected_predecessor_status text;
BEGIN
  payload := convert_from(NEW.canonical_payload, 'UTF8')::jsonb;
  SELECT state INTO review_state
    FROM ai_ark_m06.editorial_reviews
   WHERE review_id = NEW.editorial_review_id;
  IF review_state IS DISTINCT FROM 'APPROVED'
    OR NOT EXISTS (
      SELECT 1 FROM ai_ark_m06.publication_provenance p
       WHERE p.publication_snapshot_id = NEW.publication_snapshot_id
    )
    OR NOT EXISTS (
      SELECT 1 FROM ai_ark_m06.publication_status_transitions t
       WHERE t.publication_snapshot_id = NEW.publication_snapshot_id
         AND t.from_status_or_null IS NULL
         AND t.to_status = 'INTERNAL_APPROVED'
    )
    OR payload->>'schemaVersion' IS DISTINCT FROM 'M06_PUBLICATION_SNAPSHOT_V1'
    OR payload->>'publicationSnapshotId' IS DISTINCT FROM NEW.publication_snapshot_id
    OR payload->>'resourceIdentityId' IS DISTINCT FROM NEW.resource_identity_id
    OR payload->>'resourceVersionIdentityId' IS DISTINCT FROM NEW.resource_version_identity_id
    OR payload->>'sourceSnapshotId' IS DISTINCT FROM NEW.source_snapshot_id
    OR payload->>'sourceRevision' IS DISTINCT FROM NEW.source_revision
    OR payload->>'draftRevisionId' IS DISTINCT FROM NEW.draft_revision_id
    OR payload->>'editorialReviewId' IS DISTINCT FROM NEW.editorial_review_id
    OR payload->>'replacementKind' IS DISTINCT FROM NEW.replacement_kind
    OR payload->>'contentFingerprint' IS DISTINCT FROM NEW.content_fingerprint
    OR payload->>'provenanceFingerprint' IS DISTINCT FROM NEW.provenance_fingerprint
    OR payload->>'privateProvenanceFingerprint' IS DISTINCT FROM NEW.private_provenance_fingerprint
    OR payload->>'publicationPolicyVersion' IS DISTINCT FROM NEW.publication_policy_version
    OR payload->>'fieldRegistryFingerprint' IS DISTINCT FROM NEW.field_registry_fingerprint
    OR payload->>'approvedByPrincipalId' IS DISTINCT FROM NEW.approved_by_principal_id
    OR payload->>'recordFingerprint' IS DISTINCT FROM NEW.record_fingerprint
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_PUBLICATION_SNAPSHOT_CLOSURE_INVALID';
  END IF;
  IF NEW.predecessor_publication_snapshot_id_or_null IS NOT NULL THEN
    expected_predecessor_status := CASE NEW.replacement_kind
      WHEN 'SUPERSEDES_APPROVED' THEN 'SUPERSEDED'
      WHEN 'CORRECTS_HIDDEN' THEN 'INTERNAL_HIDDEN'
      WHEN 'CORRECTS_REVOKED' THEN 'REVOKED'
      ELSE NULL
    END;
    IF expected_predecessor_status IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM ai_ark_m06.publication_status_transitions t
         WHERE t.publication_snapshot_id = NEW.predecessor_publication_snapshot_id_or_null
           AND t.to_status = expected_predecessor_status
      )
    THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_PUBLICATION_SNAPSHOT_CLOSURE_INVALID';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_validate_publication_provenance_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE payload jsonb;
BEGIN
  payload := convert_from(NEW.canonical_payload, 'UTF8')::jsonb;
  IF NOT EXISTS (
      SELECT 1 FROM ai_ark_m06.publication_snapshots s
       WHERE s.publication_snapshot_id = NEW.publication_snapshot_id
    )
    OR payload->>'schemaVersion' IS DISTINCT FROM 'M06_PRIVATE_PUBLICATION_PROVENANCE_V1'
    OR payload->>'publicationSnapshotId' IS DISTINCT FROM NEW.publication_snapshot_id
    OR payload->>'reviewSourceFingerprint' IS DISTINCT FROM NEW.review_source_fingerprint
    OR payload->>'recordFingerprint' IS DISTINCT FROM NEW.record_fingerprint
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_PUBLICATION_PROVENANCE_CLOSURE_INVALID';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_validate_publication_transition_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE payload jsonb; prior_to_status text;
BEGIN
  payload := convert_from(NEW.canonical_payload, 'UTF8')::jsonb;
  IF NEW.prior_transition_id_or_null IS NOT NULL THEN
    SELECT to_status INTO prior_to_status
      FROM ai_ark_m06.publication_status_transitions
     WHERE publication_snapshot_id = NEW.publication_snapshot_id
       AND transition_id = NEW.prior_transition_id_or_null;
    IF prior_to_status IS DISTINCT FROM NEW.from_status_or_null THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_PUBLICATION_TRANSITION_CLOSURE_INVALID';
    END IF;
  END IF;
  IF payload->>'schemaVersion' IS DISTINCT FROM 'M06_PUBLICATION_STATUS_TRANSITION_V1'
    OR payload->>'transitionId' IS DISTINCT FROM NEW.transition_id
    OR payload->>'publicationSnapshotId' IS DISTINCT FROM NEW.publication_snapshot_id
    OR payload->>'toStatus' IS DISTINCT FROM NEW.to_status
    OR payload->>'reasonCode' IS DISTINCT FROM NEW.reason_code
    OR payload->>'actorPrincipalId' IS DISTINCT FROM NEW.actor_principal_id
    OR payload->>'recordFingerprint' IS DISTINCT FROM NEW.record_fingerprint
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_PUBLICATION_TRANSITION_CLOSURE_INVALID';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_validate_current_publication_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE ptr record;
BEGIN
  SELECT * INTO ptr
    FROM ai_ark_m06.current_publications
   WHERE resource_identity_id = NEW.resource_identity_id;
  IF ptr.resource_identity_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_CURRENT_PUBLICATION_CLOSURE_INVALID';
  END IF;
  IF ptr.latest_historical_snapshot_id_or_null IS NOT NULL THEN
    IF EXISTS (
        SELECT 1 FROM ai_ark_m06.publication_status_transitions t
         WHERE t.publication_snapshot_id = ptr.latest_historical_snapshot_id_or_null
           AND t.prior_transition_id_or_null = ptr.latest_transition_id_or_null
      )
      OR NOT EXISTS (
        SELECT 1 FROM ai_ark_m06.outbox_events e
         WHERE e.resource_identity_id = ptr.resource_identity_id
           AND e.aggregate_version = ptr.pointer_version
      )
    THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_CURRENT_PUBLICATION_CLOSURE_INVALID';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_validate_command_request_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF encode(sha256(NEW.canonical_request), 'hex') <> NEW.request_fingerprint
    OR encode(sha256(NEW.canonical_result), 'hex') <> NEW.result_sha256
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_COMMAND_REQUEST_CLOSURE_INVALID';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_validate_audit_chain_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE head record; stats record; tail record; prior_fp text; payload jsonb;
BEGIN
  IF TG_TABLE_NAME = 'audit_events' THEN
    payload := convert_from(NEW.canonical_payload, 'UTF8')::jsonb;
    IF NEW.sequence > 1 THEN
      SELECT record_fingerprint INTO prior_fp
        FROM ai_ark_m06.audit_events
       WHERE scope_kind = NEW.scope_kind
         AND scope_id = NEW.scope_id
         AND sequence = NEW.sequence - 1;
      IF prior_fp IS DISTINCT FROM NEW.prior_event_fingerprint THEN
        RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_AUDIT_CHAIN_CLOSURE_INVALID';
      END IF;
    END IF;
    IF payload->>'eventId' IS DISTINCT FROM NEW.event_id
      OR payload->>'scopeKind' IS DISTINCT FROM NEW.scope_kind
      OR payload->>'scopeId' IS DISTINCT FROM NEW.scope_id
      OR ((payload->>'sequence')::bigint) IS DISTINCT FROM NEW.sequence
      OR payload->>'eventType' IS DISTINCT FROM NEW.event_type
      OR payload->>'actorPrincipalIdOrSystem' IS DISTINCT FROM NEW.actor_principal_id_or_system
      OR payload->>'requestId' IS DISTINCT FROM NEW.request_id
      OR payload->>'subjectType' IS DISTINCT FROM NEW.subject_type
      OR payload->>'subjectId' IS DISTINCT FROM NEW.subject_id
      OR payload->>'recordFingerprint' IS DISTINCT FROM NEW.record_fingerprint
    THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_AUDIT_CHAIN_CLOSURE_INVALID';
    END IF;
  END IF;
  SELECT * INTO head
    FROM ai_ark_m06.audit_chain_heads
   WHERE scope_kind = NEW.scope_kind
     AND scope_id = NEW.scope_id;
  SELECT count(*) total_count, coalesce(max(sequence), 0) max_seq
    INTO stats
    FROM ai_ark_m06.audit_events
   WHERE scope_kind = NEW.scope_kind
     AND scope_id = NEW.scope_id;
  IF head.scope_kind IS NULL
    OR stats.total_count <> head.last_sequence
    OR stats.max_seq <> head.last_sequence
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_AUDIT_CHAIN_CLOSURE_INVALID';
  END IF;
  IF head.last_sequence > 0 THEN
    SELECT event_id, record_fingerprint INTO tail
      FROM ai_ark_m06.audit_events
     WHERE scope_kind = NEW.scope_kind
       AND scope_id = NEW.scope_id
       AND sequence = head.last_sequence;
    IF tail.event_id IS DISTINCT FROM head.last_event_id_or_null
      OR tail.record_fingerprint IS DISTINCT FROM head.last_event_fingerprint_or_null
    THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_AUDIT_CHAIN_CLOSURE_INVALID';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION ai_ark_m06.m06_validate_outbox_event_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE payload jsonb; ptr_version bigint;
BEGIN
  payload := convert_from(NEW.canonical_payload, 'UTF8')::jsonb;
  SELECT pointer_version INTO ptr_version
    FROM ai_ark_m06.current_publications
   WHERE resource_identity_id = NEW.resource_identity_id;
  IF ptr_version IS NULL
    OR ptr_version < NEW.aggregate_version
    OR payload->>'schemaVersion' IS DISTINCT FROM 'M06_PUBLICATION_OUTBOX_EVENT_V1'
    OR payload->>'eventId' IS DISTINCT FROM NEW.event_id
    OR payload->>'eventType' IS DISTINCT FROM NEW.event_type
    OR payload->>'resourceIdentityId' IS DISTINCT FROM NEW.resource_identity_id
    OR ((payload->>'aggregateVersion')::bigint) IS DISTINCT FROM NEW.aggregate_version
    OR payload->>'payloadFingerprint' IS DISTINCT FROM NEW.payload_fingerprint
    OR payload->>'recordFingerprint' IS DISTINCT FROM NEW.record_fingerprint
    OR ((payload->'payload'->>'pointerVersion')::bigint) IS DISTINCT FROM NEW.aggregate_version
  THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='M06_OUTBOX_EVENT_CLOSURE_INVALID';
  END IF;
  RETURN NULL;
END;
$$;

-- Attach immutability triggers to all 16 immutable tables
CREATE TRIGGER invitations_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.invitations FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER role_assignments_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.role_assignments FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER delegations_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.delegations FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER auth_transitions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.auth_transitions FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER review_sources_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.review_sources FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER review_source_chunks_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.review_source_chunks FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER field_decisions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.field_decisions FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER reviewer_notes_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.reviewer_notes FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER review_blockers_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.review_blockers FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER blocker_overrides_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.blocker_overrides FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER publication_snapshots_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.publication_snapshots FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER publication_provenance_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.publication_provenance FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER publication_status_transitions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.publication_status_transitions FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER command_requests_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.command_requests FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER audit_events_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.audit_events FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER outbox_events_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ai_ark_m06.outbox_events FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();

-- Attach no-delete/no-truncate + closed-column OCC triggers to all 8 mutable tables
CREATE TRIGGER global_auth_guard_no_delete BEFORE DELETE OR TRUNCATE ON ai_ark_m06.global_auth_guard FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER global_auth_guard_update_guard BEFORE UPDATE ON ai_ark_m06.global_auth_guard FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_guard_global_auth_guard_update();
CREATE TRIGGER principals_no_delete BEFORE DELETE OR TRUNCATE ON ai_ark_m06.principals FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER principals_update_guard BEFORE UPDATE ON ai_ark_m06.principals FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_guard_principals_update();
CREATE TRIGGER sessions_no_delete BEFORE DELETE OR TRUNCATE ON ai_ark_m06.sessions FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER sessions_update_guard BEFORE UPDATE ON ai_ark_m06.sessions FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_guard_sessions_update();
CREATE TRIGGER resource_command_guards_no_delete BEFORE DELETE OR TRUNCATE ON ai_ark_m06.resource_command_guards FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER resource_command_guards_update_guard BEFORE UPDATE ON ai_ark_m06.resource_command_guards FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_guard_resource_command_guards_update();
CREATE TRIGGER editorial_reviews_no_delete BEFORE DELETE OR TRUNCATE ON ai_ark_m06.editorial_reviews FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER editorial_reviews_update_guard BEFORE UPDATE ON ai_ark_m06.editorial_reviews FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_guard_editorial_reviews_update();
CREATE TRIGGER current_publications_no_delete BEFORE DELETE OR TRUNCATE ON ai_ark_m06.current_publications FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER current_publications_update_guard BEFORE UPDATE ON ai_ark_m06.current_publications FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_guard_current_publications_update();
CREATE TRIGGER audit_chain_heads_no_delete BEFORE DELETE OR TRUNCATE ON ai_ark_m06.audit_chain_heads FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER audit_chain_heads_update_guard BEFORE UPDATE ON ai_ark_m06.audit_chain_heads FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_guard_audit_chain_heads_update();
CREATE TRIGGER outbox_delivery_no_delete BEFORE DELETE OR TRUNCATE ON ai_ark_m06.outbox_delivery FOR EACH STATEMENT EXECUTE FUNCTION ai_ark_m06.m06_reject_immutable_mutation();
CREATE TRIGGER outbox_delivery_update_guard BEFORE UPDATE ON ai_ark_m06.outbox_delivery FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_guard_outbox_delivery_update();

-- Attach chunk and deferred closure triggers
CREATE TRIGGER review_source_chunks_validate BEFORE INSERT ON ai_ark_m06.review_source_chunks FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_review_source_chunk();
CREATE CONSTRAINT TRIGGER auth_transitions_closure AFTER INSERT ON ai_ark_m06.auth_transitions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_auth_transition_closure();
CREATE CONSTRAINT TRIGGER review_sources_closure AFTER INSERT ON ai_ark_m06.review_sources DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_review_source_closure();
CREATE CONSTRAINT TRIGGER field_decisions_closure AFTER INSERT ON ai_ark_m06.field_decisions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_field_decision_closure();
CREATE CONSTRAINT TRIGGER review_blockers_closure AFTER INSERT ON ai_ark_m06.review_blockers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_review_blocker_closure();
CREATE CONSTRAINT TRIGGER blocker_overrides_closure AFTER INSERT ON ai_ark_m06.blocker_overrides DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_blocker_override_closure();
CREATE CONSTRAINT TRIGGER publication_snapshots_closure AFTER INSERT ON ai_ark_m06.publication_snapshots DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_publication_snapshot_closure();
CREATE CONSTRAINT TRIGGER publication_provenance_closure AFTER INSERT ON ai_ark_m06.publication_provenance DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_publication_provenance_closure();
CREATE CONSTRAINT TRIGGER publication_status_transitions_closure AFTER INSERT ON ai_ark_m06.publication_status_transitions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_publication_transition_closure();
CREATE CONSTRAINT TRIGGER current_publications_closure AFTER INSERT OR UPDATE ON ai_ark_m06.current_publications DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_current_publication_closure();
CREATE CONSTRAINT TRIGGER command_requests_closure AFTER INSERT ON ai_ark_m06.command_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_command_request_closure();
CREATE CONSTRAINT TRIGGER audit_events_closure AFTER INSERT ON ai_ark_m06.audit_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_audit_chain_closure();
CREATE CONSTRAINT TRIGGER audit_chain_heads_closure AFTER INSERT OR UPDATE ON ai_ark_m06.audit_chain_heads DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_audit_chain_closure();
CREATE CONSTRAINT TRIGGER outbox_events_closure AFTER INSERT ON ai_ark_m06.outbox_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ai_ark_m06.m06_validate_outbox_event_closure();

REVOKE ALL ON ALL TABLES IN SCHEMA ai_ark_m06 FROM PUBLIC, ai_ark_m06_api, ai_ark_m06_identity_reader, ai_ark_m06_projection;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ai_ark_m06 FROM PUBLIC, ai_ark_m06_api, ai_ark_m06_identity_reader, ai_ark_m06_projection;
<M06_RUNTIME_GRANTS>
