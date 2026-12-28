import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  computeBlockerOverrideFingerprint,
  computeEditProgramFingerprint,
  computeFieldReviewDecisionFingerprint,
  computePublicationSnapshotId,
  computePublicationSnapshotRecordFingerprint,
  computeReviewBlockerFingerprint,
  computeReviewerNoteFingerprint,
  fingerprintM06,
  M05_SECTION_KEYS,
  M06_BLOCKER_POLICY_VERSION,
  M06_EDIT_JOIN_LITERALS,
  M06_FIELD_DECISIONS,
  M06_FIELD_REGISTRY_V1_SHA256,
  M06_PUBLICATION_POLICY_VERSION,
  M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
  type ApprovedContentV1,
  type BlockerOverrideV1,
  type ClaimEvidenceLinkV1,
  type ClaimV1,
  type DraftFieldV1,
  type EditorialReviewV1,
  type FieldReviewDecisionV1,
  type PublicProvenanceSummaryV1,
  type PublicationSnapshotV1,
  type ReviewBlockerV1,
  type ReviewerNoteV1,
} from "@ai-ark/contracts";

import {
  ApprovedPreviewPane,
  buildApprovedPreviewViewModel,
  buildBlockerSummaryViewModels,
  buildCommandPayloadFromForm,
  buildDraftFieldViewModel,
  buildEvidenceLocatorViewFromPortResult,
  buildSourceDocumentViewFromPortResult,
  computeProgressiveClientScriptByteLength,
  DraftPreviewPane,
  EDITORIAL_CSS,
  EditorialShell,
  EditorialWorkspace,
  InspectorPane,
  M06_APPROVED_PREVIEW_BADGE_TEXT,
  M06_UNAPPROVED_DRAFT_BANNER_TEXT,
  PROGRESSIVE_CLIENT_SCRIPT,
  sanitizeMetadataDisplayText,
  sanitizeUiErrorMessage,
  SourcePane,
  type DraftPreviewViewModelV1,
  type EditorialWorkspaceViewModelV1,
  type InspectorPaneViewModelV1,
  type SourcePaneViewModelV1,
} from "./index.js";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);
const GIT_REV = "1".repeat(40);
const REVIEW_ID = "rev_11111111111111111111111111111111";
const PRINCIPAL_EDITOR = "pri_22222222222222222222222222222222";
const PRINCIPAL_ADMIN = "pri_33333333333333333333333333333333";
const CLAIM_ID = `clm_${"4".repeat(64)}`;
const LINK_ID = `cel_${"5".repeat(64)}`;
const EVIDENCE_ID = `evi_${"6".repeat(64)}`;
const ATOM_REQ_ID = `dat_${"7".repeat(64)}`;
const ATOM_OPT_ID = `dat_${"8".repeat(64)}`;
const ATOM_SYNTH_ID = `dat_${"9".repeat(64)}`;
const DRAFT_REV_ID = `drv_${"a".repeat(64)}`;
const DECISION_1_ID = "dec_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const DECISION_2_ID = "dec_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const NOTE_ID = "not_cccccccccccccccccccccccccccccccc";
const BLK_HARD_ID = "blk_11111111111111111111111111111111";
const BOC_HARD_ID = "boc_11111111111111111111111111111111";
const BLK_SOFT_1_ID = "blk_22222222222222222222222222222222";
const BLK_SOFT_2_ID = "blk_33333333333333333333333333333333";
const BLK_SOFT_3_ID = "blk_44444444444444444444444444444444";
const BOC_SOFT_1_ID = "boc_22222222222222222222222222222222";
const BOC_SOFT_2_ID = "boc_33333333333333333333333333333333";
const OVR_OLD_ID = "ovr_55555555555555555555555555555555";
const OVR_CUR_ID = "ovr_66666666666666666666666666666666";

const BASE_REVIEW: EditorialReviewV1 = {
  reviewId: REVIEW_ID,
  draftRevisionId: DRAFT_REV_ID,
  draftRecordFingerprint: SHA_A,
  reviewSourceFingerprint: SHA_B,
  resourceIdentityId: "res_alpha",
  resourceVersionIdentityId: "rvi_alpha_v1",
  sourceSnapshotId: "snap_alpha_1",
  sourceRevision: GIT_REV,
  state: "OPEN",
  recordVersion: 3,
  decisionSetVersion: 2,
  blockerSetVersion: 2,
  openedBy: PRINCIPAL_EDITOR,
  openedAt: "2026-11-10T10:00:00.000Z",
  readyAtOrNull: null,
  closedAtOrNull: null,
};

function makeDraftField(): DraftFieldV1 {
  return {
    fieldKey: "IDENTITY/canonical_skill_name/items[*].text",
    sectionKey: "IDENTITY",
    sourceFieldKey: "canonical_skill_name",
    fieldPath: "items[*].text",
    fieldClass: "NONTECHNICAL",
    requiredCapability: "NONTECHNICAL_FIELD_DECIDE",
    hidePolicy: "REQUIRED_NO_HIDE",
    atoms: [
      {
        atomId: ATOM_REQ_ID,
        templateId: "SOURCE_DECLARATION",
        text: "Alpha Skill <script>alert(1)</script>",
        claimIds: [CLAIM_ID],
        evidenceLinkIds: [LINK_ID],
        evidenceItemIds: [EVIDENCE_ID],
        originalClaimClasses: ["SOURCE_FACT"],
        originalStatuses: ["SUPPORTED"],
        displayClass: "SOURCE_FACT",
        qualifierCodes: ["NOT_RUNTIME_VERIFIED"],
        hidePolicy: "REQUIRED_NO_HIDE",
      },
      {
        atomId: ATOM_OPT_ID,
        templateId: "METADATA_VALUE",
        text: "Optional alias value that should be hidden when omitted",
        claimIds: [CLAIM_ID],
        evidenceLinkIds: [LINK_ID],
        evidenceItemIds: [EVIDENCE_ID],
        originalClaimClasses: ["REPOSITORY_METADATA"],
        originalStatuses: ["SUPPORTED"],
        displayClass: "REPOSITORY_METADATA",
        qualifierCodes: [],
        hidePolicy: "OPTIONAL_HIDE",
      },
    ],
  };
}

function makeDecisions(): readonly FieldReviewDecisionV1[] {
  const firstBase = {
    decisionId: DECISION_1_ID,
    reviewId: REVIEW_ID,
    fieldKey: "IDENTITY/canonical_skill_name/items[*].text" as const,
    ordinal: 1,
    supersedesDecisionIdOrNull: null,
    decision: "ACCEPT" as const,
    replacementOrNull: null,
    reasonCode: "SOURCE_CONFIRMED" as const,
    noteOrNull: "Initial confirmation",
    evidenceItemIds: [EVIDENCE_ID],
    claimIds: [CLAIM_ID],
    reviewerId: PRINCIPAL_EDITOR,
    baseReviewVersion: 1,
    baseFieldVersion: 0,
    decidedAt: "2026-11-10T10:05:00.000Z",
  };
  const first: FieldReviewDecisionV1 = {
    ...firstBase,
    recordFingerprint: computeFieldReviewDecisionFingerprint(firstBase),
  };

  const editPreimage = {
    schemaVersion: "M06_EDIT_PROGRAM_V1" as const,
    fieldKey: "IDENTITY/canonical_skill_name/items[*].text" as const,
    selectedAtomIds: [ATOM_REQ_ID],
    joinLiteralOrNull: null,
  };
  const editProgram = {
    ...editPreimage,
    programFingerprint: computeEditProgramFingerprint(editPreimage),
  };
  const secondBase = {
    decisionId: DECISION_2_ID,
    reviewId: REVIEW_ID,
    fieldKey: "IDENTITY/canonical_skill_name/items[*].text" as const,
    ordinal: 2,
    supersedesDecisionIdOrNull: DECISION_1_ID,
    decision: "EDIT" as const,
    replacementOrNull: editProgram,
    reasonCode: "COPY_CLARIFIED" as const,
    noteOrNull: "Kept required atom only",
    evidenceItemIds: [EVIDENCE_ID],
    claimIds: [CLAIM_ID],
    reviewerId: PRINCIPAL_EDITOR,
    baseReviewVersion: 2,
    baseFieldVersion: 1,
    decidedAt: "2026-11-10T10:10:00.000Z",
  };
  const second: FieldReviewDecisionV1 = {
    ...secondBase,
    recordFingerprint: computeFieldReviewDecisionFingerprint(secondBase),
  };
  return [first, second];
}

function makeBlockersAndOverrides(): {
  readonly blockers: readonly ReviewBlockerV1[];
  readonly overrides: readonly BlockerOverrideV1[];
} {
  const hardOpenBase = {
    blockerRecordId: BLK_HARD_ID,
    occurrenceId: BOC_HARD_ID,
    reviewId: REVIEW_ID,
    blockerCode: "INSTALLATION_WITHOUT_EVIDENCE" as const,
    subjectKey: "INSTALLATION/installation/items[*].text",
    policyVersion: M06_BLOCKER_POLICY_VERSION,
    occurrenceOrdinal: 1,
    transitionOrdinal: 1 as const,
    priorBlockerRecordIdOrNull: null,
    supersedesOccurrenceIdOrNull: null,
    state: "OPEN" as const,
    conditionFingerprint: SHA_A,
    createdAt: "2026-11-10T10:01:00.000Z",
  };
  const hardOpen: ReviewBlockerV1 = {
    ...hardOpenBase,
    recordFingerprint: computeReviewBlockerFingerprint(hardOpenBase),
  };

  const soft1OpenBase = {
    blockerRecordId: BLK_SOFT_1_ID,
    occurrenceId: BOC_SOFT_1_ID,
    reviewId: REVIEW_ID,
    blockerCode: "ADVISORY_ACQUISITION_WARNING" as const,
    subjectKey: "snapshot:snap_alpha_1",
    policyVersion: M06_BLOCKER_POLICY_VERSION,
    occurrenceOrdinal: 1,
    transitionOrdinal: 1 as const,
    priorBlockerRecordIdOrNull: null,
    supersedesOccurrenceIdOrNull: null,
    state: "OPEN" as const,
    conditionFingerprint: SHA_B,
    createdAt: "2026-11-10T10:01:00.000Z",
  };
  const soft1Open: ReviewBlockerV1 = {
    ...soft1OpenBase,
    recordFingerprint: computeReviewBlockerFingerprint(soft1OpenBase),
  };

  const soft1ResolvedBase = {
    blockerRecordId: BLK_SOFT_2_ID,
    occurrenceId: BOC_SOFT_1_ID,
    reviewId: REVIEW_ID,
    blockerCode: "ADVISORY_ACQUISITION_WARNING" as const,
    subjectKey: "snapshot:snap_alpha_1",
    policyVersion: M06_BLOCKER_POLICY_VERSION,
    occurrenceOrdinal: 1,
    transitionOrdinal: 2 as const,
    priorBlockerRecordIdOrNull: BLK_SOFT_1_ID,
    supersedesOccurrenceIdOrNull: null,
    state: "RESOLVED" as const,
    conditionFingerprint: SHA_B,
    createdAt: "2026-11-10T10:02:00.000Z",
  };
  const soft1Resolved: ReviewBlockerV1 = {
    ...soft1ResolvedBase,
    recordFingerprint: computeReviewBlockerFingerprint(soft1ResolvedBase),
  };

  const soft2ReopenedBase = {
    blockerRecordId: BLK_SOFT_3_ID,
    occurrenceId: BOC_SOFT_2_ID,
    reviewId: REVIEW_ID,
    blockerCode: "ADVISORY_ACQUISITION_WARNING" as const,
    subjectKey: "snapshot:snap_alpha_1",
    policyVersion: M06_BLOCKER_POLICY_VERSION,
    occurrenceOrdinal: 2,
    transitionOrdinal: 1 as const,
    priorBlockerRecordIdOrNull: BLK_SOFT_2_ID,
    supersedesOccurrenceIdOrNull: BOC_SOFT_1_ID,
    state: "OPEN" as const,
    conditionFingerprint: SHA_C,
    createdAt: "2026-11-10T10:03:00.000Z",
  };
  const soft2Reopened: ReviewBlockerV1 = {
    ...soft2ReopenedBase,
    recordFingerprint: computeReviewBlockerFingerprint(soft2ReopenedBase),
  };

  const oldOverrideBase = {
    overrideId: OVR_OLD_ID,
    reviewId: REVIEW_ID,
    blockerOccurrenceId: BOC_SOFT_1_ID,
    openBlockerRecordId: BLK_SOFT_1_ID,
    openBlockerRecordFingerprint: soft1Open.recordFingerprint,
    blockerCode: "ADVISORY_ACQUISITION_WARNING" as const,
    reasonCode: "OUT_OF_SCOPE_REMOVED" as const,
    note: "Old occurrence override that must not carry forward",
    visiblePublicationNote: "Stale old occurrence note",
    authorizedByPrincipalId: PRINCIPAL_ADMIN,
    delegationIdOrNull: null,
    baseReviewVersion: 1,
    baseBlockerSetVersion: 1,
    createdAt: "2026-11-10T10:01:30.000Z",
  };
  const oldOverride: BlockerOverrideV1 = {
    ...oldOverrideBase,
    recordFingerprint: computeBlockerOverrideFingerprint(oldOverrideBase),
  };

  const currentOverrideBase = {
    overrideId: OVR_CUR_ID,
    reviewId: REVIEW_ID,
    blockerOccurrenceId: BOC_SOFT_2_ID,
    openBlockerRecordId: BLK_SOFT_3_ID,
    openBlockerRecordFingerprint: soft2Reopened.recordFingerprint,
    blockerCode: "ADVISORY_ACQUISITION_WARNING" as const,
    reasonCode: "OUT_OF_SCOPE_REMOVED" as const,
    note: "Current occurrence verified excluded",
    visiblePublicationNote: "Advisory acquisition warning excluded from approved output.",
    authorizedByPrincipalId: PRINCIPAL_ADMIN,
    delegationIdOrNull: null,
    baseReviewVersion: 2,
    baseBlockerSetVersion: 2,
    createdAt: "2026-11-10T10:04:00.000Z",
  };
  const currentOverride: BlockerOverrideV1 = {
    ...currentOverrideBase,
    recordFingerprint: computeBlockerOverrideFingerprint(currentOverrideBase),
  };

  return {
    blockers: [hardOpen, soft1Open, soft1Resolved, soft2Reopened],
    overrides: [oldOverride, currentOverride],
  };
}

function makePublicationSnapshot(): PublicationSnapshotV1 {
  const approvedContent: ApprovedContentV1 = {
    schemaVersion: "M06_APPROVED_CONTENT_V1",
    sections: M05_SECTION_KEYS.map((key) => {
      if (key === "IDENTITY") {
        return {
          key,
          state: "PRESENT" as const,
          items: [
            {
              fieldKey: "IDENTITY/canonical_skill_name/items[*].text" as const,
              atomId: ATOM_REQ_ID,
              text: "Alpha Approved Skill",
              displayClass: "SOURCE_FACT" as const,
              qualifierCodes: ["NOT_RUNTIME_VERIFIED"] as const,
              separatorAfterOrNull: null,
            },
          ],
        };
      }
      if (key === "SOURCE_AND_EVIDENCE") {
        return {
          key,
          state: "PRESENT" as const,
          items: [
            {
              fieldKey: M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
              atomId: ATOM_SYNTH_ID,
              text: `Source revision ${GIT_REV}`,
              displayClass: "PROVENANCE_METADATA" as const,
              qualifierCodes: [] as const,
              separatorAfterOrNull: null,
            },
          ],
        };
      }
      return {
        key,
        state: "NOT_PROVIDED" as const,
        items: [],
      };
    }),
    visiblePublicationNotes: [
      {
        blockerCode: "ADVISORY_ACQUISITION_WARNING",
        note: "Advisory acquisition warning excluded from approved output.",
      },
    ],
  };

  const publicProvenanceSummary: PublicProvenanceSummaryV1 = {
    schemaVersion: "M06_PUBLIC_PROVENANCE_V1",
    sourceRevision: GIT_REV,
    fieldBindings: [
      {
        fieldKey: "IDENTITY/canonical_skill_name/items[*].text",
        atomId: ATOM_REQ_ID,
        decisionIdOrNull: DECISION_2_ID,
        claimIds: [CLAIM_ID],
        evidenceItemIds: [EVIDENCE_ID],
        interpretationClass: "SOURCE_FACT",
      },
      {
        fieldKey: M06_SYNTHETIC_PROVENANCE_FIELD_KEY,
        atomId: ATOM_SYNTH_ID,
        decisionIdOrNull: null,
        claimIds: [],
        evidenceItemIds: [],
        interpretationClass: "PROVENANCE_METADATA",
      },
    ],
  };

  const snapshotPreimage = {
    schemaVersion: "M06_PUBLICATION_SNAPSHOT_V1" as const,
    resourceIdentityId: "res_alpha",
    resourceVersionIdentityId: "rvi_alpha_v1",
    sourceSnapshotId: "snap_alpha_1",
    sourceRevision: GIT_REV,
    draftRevisionId: DRAFT_REV_ID,
    editorialReviewId: REVIEW_ID,
    predecessorPublicationSnapshotIdOrNull: null,
    replacementKind: "INITIAL" as const,
    approvedContent,
    publicProvenanceSummary,
    contentFingerprint: fingerprintM06(approvedContent),
    provenanceFingerprint: fingerprintM06(publicProvenanceSummary),
    privateProvenanceFingerprint: SHA_C,
    publicationPolicyVersion: M06_PUBLICATION_POLICY_VERSION,
    fieldRegistryFingerprint: M06_FIELD_REGISTRY_V1_SHA256,
    approvedByPrincipalId: PRINCIPAL_ADMIN,
    approvedAt: "2026-11-10T11:00:00.000Z",
  };
  const publicationSnapshotId = computePublicationSnapshotId(snapshotPreimage);
  const withId = { ...snapshotPreimage, publicationSnapshotId };
  return {
    ...withId,
    recordFingerprint: computePublicationSnapshotRecordFingerprint(withId),
  };
}

function makeDraftWorkspaceViewModel(): EditorialWorkspaceViewModelV1 {
  const field = makeDraftField();
  const decisions = makeDecisions();
  const claims: ClaimV1[] = [
    {
      schemaVersion: "M04_CLAIM_V1",
      id: CLAIM_ID,
      extractionId: `ext_${"1".repeat(64)}`,
      resourceIdentityId: "res_alpha",
      resourceVersionIdentityId: "rvi_alpha_v1",
      fieldKey: "canonical_skill_name",
      value: "Alpha Skill",
      claimClass: "SOURCE_FACT",
      status: "SUPPORTED",
      confidenceOrNull: 0.94,
      deterministicCandidateIds: ["cand_1"],
      aiProposalIds: [],
      conflictIds: [],
      warningCodes: [],
      recordFingerprint: SHA_A,
    },
  ];
  const links: ClaimEvidenceLinkV1[] = [
    {
      schemaVersion: "M04_CLAIM_EVIDENCE_LINK_V1",
      id: LINK_ID,
      claimId: CLAIM_ID,
      evidenceItemId: EVIDENCE_ID,
      m03SourceReferenceId: "sref_1",
      relationship: "SUPPORTS",
      ordinal: 0,
      recordFingerprint: SHA_B,
    },
  ];
  const fieldVm = buildDraftFieldViewModel({
    field,
    decisions,
    claims,
    links,
    canDecide: true,
  });

  const { blockers, overrides } = makeBlockersAndOverrides();
  const blockerSummaries = buildBlockerSummaryViewModels(blockers, overrides);

  const noteBase = {
    schemaVersion: "M06_REVIEWER_NOTE_V1" as const,
    noteId: NOTE_ID,
    reviewId: REVIEW_ID,
    scopeFieldKeyOrNull: field.fieldKey,
    scopeBlockerIdOrNull: null,
    body: "Internal reviewer note checking phrasing without HTML",
    authorPrincipalId: PRINCIPAL_EDITOR,
    baseReviewVersion: 2,
    createdAt: "2026-11-10T10:15:00.000Z",
  };
  const note: ReviewerNoteV1 = {
    ...noteBase,
    recordFingerprint: computeReviewerNoteFingerprint(noteBase),
  };

  const sourcePane: SourcePaneViewModelV1 = {
    reviewId: REVIEW_ID,
    sourceSnapshotId: "snap_alpha_1",
    sourceRevision: GIT_REV,
    entries: [
      {
        sourceEntryId: "ent_readme",
        sourceDocumentIdOrNull: "doc_readme",
        normalizedPathOrRedacted: "README.md",
        disposition: "RETAINED_TEXT",
        byteLength: 2048,
        contentFingerprintOrNull: SHA_A,
        readable: true,
        redacted: false,
        warnings: [],
      },
      {
        sourceEntryId: "ent_secret",
        sourceDocumentIdOrNull: null,
        normalizedPathOrRedacted: ".env.secret",
        disposition: "WITHHELD_METADATA_ONLY",
        byteLength: 128,
        contentFingerprintOrNull: null,
        readable: false,
        redacted: true,
        warnings: ["SECRET_DETECTED"],
      },
    ],
    selectedDocumentIdOrNull: "doc_readme",
    selectedEvidenceItemIdOrNull: null,
    documentView: buildSourceDocumentViewFromPortResult("doc_readme", {
      kind: "OK",
      sourceSnapshotId: "snap_alpha_1",
      sourceRevision: GIT_REV,
      documentId: "doc_readme",
      contentFingerprint: SHA_A,
      startByte: 0,
      endByte: 96,
      totalBytes: 2048,
      lineCount: 2,
      text: '# Untrusted README\n<script>alert("pwn")</script><img src=x onerror=alert(2)>',
      nextCursorOrNull: "signed_cursor_token_v1_abc",
    }),
    evidenceItems: [
      {
        evidenceItemId: EVIDENCE_ID,
        evidenceType: "SOURCE_TEXT",
        locatorTypeOrRedacted: "LINE_RANGE",
        contentFingerprint: SHA_A,
        visibilityState: "ORDINARY",
        redacted: false,
        warnings: [],
      },
    ],
    acquisitionWarnings: ["TRUNCATED_NON_SKILL_ARCHIVE"],
    canReadSourceText: true,
    canRequestRestrictedEvidence: true,
    csrfToken: "csrf_test_token_value",
  };

  const previewPane: DraftPreviewViewModelV1 = {
    kind: "UNAPPROVED_DRAFT",
    bannerText: M06_UNAPPROVED_DRAFT_BANNER_TEXT,
    review: BASE_REVIEW,
    draftMode: "AI_ASSISTED",
    noteSetVersion: 2,
    overrideSetVersion: 2,
    pointerVersion: 1,
    sections: M05_SECTION_KEYS.map((key) => {
      if (key === "IDENTITY") {
        return {
          key,
          state: "PRESENT" as const,
          omittedItemCount: 0,
          fields: [fieldVm],
          syntheticProvenanceItemOrNull: null,
        };
      }
      if (key === "SOURCE_AND_EVIDENCE") {
        return {
          key,
          state: "PRESENT" as const,
          omittedItemCount: 0,
          fields: [],
          syntheticProvenanceItemOrNull: {
            atomId: ATOM_SYNTH_ID,
            text: `Source revision ${GIT_REV}`,
            displayClass: "PROVENANCE_METADATA",
          },
        };
      }
      return {
        key,
        state: "NOT_PROVIDED" as const,
        omittedItemCount: 0,
        fields: [],
        syntheticProvenanceItemOrNull: null,
      };
    }),
    selectedFieldKeyOrNull: field.fieldKey,
    blockers: blockerSummaries,
    hardOpenCount: 1,
    softOpenUnoverriddenCount: 0,
    softOpenOverriddenCount: 1,
  };

  const inspectorPane: InspectorPaneViewModelV1 = {
    review: BASE_REVIEW,
    noteSetVersion: 2,
    overrideSetVersion: 2,
    pointerVersion: 1,
    selectedFieldOrNull: fieldVm,
    notes: [note],
    openSoftBlockers: blockerSummaries.filter((b) => b.severity === "SOFT" && b.state === "OPEN"),
    canEvaluate: true,
    canOverrideSoftBlocker: true,
    canReject: true,
    canApprove: true,
    canAddNote: true,
    actorHasPriorMaterialDecisionOrOverride: false,
    mfaFresh: true,
    availableDelegations: {
      approvalDelegationIdOrNull: null,
      overrideDelegationByBlockerCode: {},
    },
    csrfToken: "csrf_test_token_value",
    conflictFieldKeyOrNull: null,
  };

  return {
    mode: "DRAFT",
    actor: {
      principalId: PRINCIPAL_EDITOR,
      activeRoles: ["EDITOR"],
      capabilities: ["REVIEW_READ", "SOURCE_TEXT_READ", "NONTECHNICAL_FIELD_DECIDE"],
      mfaFresh: true,
    },
    review: BASE_REVIEW,
    sourcePane,
    previewPane,
    inspectorPane,
    statusBannerOrNull: {
      tone: "neutral",
      message: "Loaded canonical review state.",
      liveMode: "polite",
    },
    errors: [
      {
        code: "FIELD_CONFLICT",
        message: sanitizeUiErrorMessage("FIELD_CONFLICT"),
        fieldKeyOrNull: field.fieldKey,
      },
    ],
    csrfToken: "csrf_test_token_value",
    stylesheetHref: "/assets/editorial.css",
    clientScriptHref: "/assets/editorial-client.js",
  };
}

describe("@ai-ark/ui M06 accessible server-rendered editorial components", () => {
  it("renders three-pane draft workspace with skip links, ARIA landmarks, strict DOM order, mandatory unapproved banner, and zero M07 links", () => {
    const vm = makeDraftWorkspaceViewModel();
    const html = renderToStaticMarkup(<EditorialWorkspace viewModel={vm} />);
    const hydratedHtml = renderToString(<EditorialWorkspace viewModel={vm} />);

    expect(hydratedHtml.length).toBeGreaterThan(0);

    // Skip links and landmarks
    expect(html).toContain('aria-label="Skip links"');
    expect(html).toContain('href="#source-pane"');
    expect(html).toContain('href="#preview-pane"');
    expect(html).toContain('href="#inspector-pane"');
    expect(html).toContain('role="banner"');
    expect(html).toContain('role="status"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('<main class="editorial-workspace"');

    // Strict DOM order: Source -> Preview -> Inspector
    const sourceIdx = html.indexOf('id="source-pane"');
    const previewIdx = html.indexOf('id="preview-pane"');
    const inspectorIdx = html.indexOf('id="inspector-pane"');
    expect(sourceIdx).toBeGreaterThan(-1);
    expect(previewIdx).toBeGreaterThan(sourceIdx);
    expect(inspectorIdx).toBeGreaterThan(previewIdx);

    // Mandatory unapproved banner
    expect(html).toContain(M06_UNAPPROVED_DRAFT_BANNER_TEXT);

    // All 14 section navigation landmarks
    for (const sectionKey of M05_SECTION_KEYS) {
      expect(html).toContain(`href="#draft-section-${sectionKey}"`);
      expect(html).toContain(`id="draft-section-${sectionKey}"`);
    }

    // Blocker summary hard vs soft and override visibility (no stale old occurrence carry-forward)
    expect(html).toContain("INSTALLATION_WITHOUT_EVIDENCE");
    expect(html).toContain("ADVISORY_ACQUISITION_WARNING");
    expect(html).toContain("Advisory acquisition warning excluded from approved output.");
    expect(html).not.toContain("Stale old occurrence note");

    // Pagination button with signed cursor
    expect(html).toContain('data-source-cursor="signed_cursor_token_v1_abc"');
    expect(html).toContain("Load Next Window (Signed Cursor)");

    // All 7 field decisions & all 5 EditProgram join literals
    for (const decision of M06_FIELD_DECISIONS) {
      expect(html).toContain(`value="${decision}"`);
    }
    for (const literal of M06_EDIT_JOIN_LITERALS) {
      expect(html).toContain(`value="${literal}"`);
    }

    // Internal confidence shown in Inspector (draft mode)
    expect(html).toContain("Internal Confidence (not published): 94%");

    // Zero M07 directory/search/ranking/public/role-management links
    const forbiddenM07Paths = [
      "/skills",
      "/directory",
      "/search",
      "/categories",
      "/explore",
      "/ranking",
      "/follow",
      "/public/",
      "/validation",
      "/creators",
      "/admin/roles",
    ];
    for (const path of forbiddenM07Paths) {
      expect(html).not.toContain(`href="${path}`);
    }
  });

  it("strictly escapes untrusted HTML/script payloads in source text, draft atoms, and reviewer notes", () => {
    const vm = makeDraftWorkspaceViewModel();
    const baseInspector = vm.inspectorPane;
    const firstNote = baseInspector?.notes[0];
    if (
      baseInspector === null ||
      firstNote === undefined ||
      vm.previewPane.kind !== "UNAPPROVED_DRAFT"
    ) {
      throw new Error("Expected draft workspace with inspector and note");
    }
    const injectedInspector: InspectorPaneViewModelV1 = {
      ...baseInspector,
      notes: [
        {
          ...firstNote,
          body: '<script>window.pwn=1</script><img src=x onerror="alert(3)">',
        },
      ],
    };

    const html = renderToStaticMarkup(
      <EditorialShell
        viewModel={vm}
        sourcePane={<SourcePane viewModel={vm.sourcePane} />}
        previewPane={<DraftPreviewPane viewModel={vm.previewPane} />}
        inspectorPane={<InspectorPane viewModel={injectedInspector} />}
      />,
    );

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).toContain("&lt;script&gt;alert(&quot;pwn&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;script&gt;window.pwn=1&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(3)&quot;&gt;");
  });

  it("renders WITHHELD, SOURCE_BYTES_UNAVAILABLE, SUMMARY_ONLY, and REDACTED_RESTRICTED_TECHNICAL states accurately", () => {
    const baseSource = makeDraftWorkspaceViewModel().sourcePane;

    const withheldHtml = renderToStaticMarkup(
      <SourcePane
        viewModel={{
          ...baseSource,
          documentView: buildEvidenceLocatorViewFromPortResult(EVIDENCE_ID, { kind: "WITHHELD" }),
        }}
      />,
    );
    expect(withheldHtml).toContain('data-source-state="WITHHELD"');
    expect(withheldHtml).toContain("[WITHHELD]");
    expect(withheldHtml).not.toContain(".env.secret");

    const unavailableHtml = renderToStaticMarkup(
      <SourcePane
        viewModel={{
          ...baseSource,
          documentView: buildSourceDocumentViewFromPortResult("doc_missing", {
            kind: "SOURCE_BYTES_UNAVAILABLE",
          }),
        }}
      />,
    );
    expect(unavailableHtml).toContain('data-source-state="SOURCE_BYTES_UNAVAILABLE"');
    expect(unavailableHtml).toContain("[SOURCE_BYTES_UNAVAILABLE]");

    const restrictedAllowedHtml = renderToStaticMarkup(
      <SourcePane
        viewModel={{
          ...baseSource,
          canRequestRestrictedEvidence: true,
          documentView: buildEvidenceLocatorViewFromPortResult(
            EVIDENCE_ID,
            { kind: "REDACTED_RESTRICTED_TECHNICAL" },
            {
              canRequestRestrictedEvidence: true,
              requestPathOrNull: `/internal/editorial-reviews/${REVIEW_ID}/evidence/${EVIDENCE_ID}?restricted=1`,
            },
          ),
        }}
      />,
    );
    expect(restrictedAllowedHtml).toContain("Request Audited Restricted Technical Excerpt");

    const restrictedDeniedHtml = renderToStaticMarkup(
      <SourcePane
        viewModel={{
          ...baseSource,
          canRequestRestrictedEvidence: false,
          documentView: buildEvidenceLocatorViewFromPortResult(
            EVIDENCE_ID,
            { kind: "REDACTED_RESTRICTED_TECHNICAL" },
            { canRequestRestrictedEvidence: false, requestPathOrNull: null },
          ),
        }}
      />,
    );
    expect(restrictedDeniedHtml).not.toContain("Request Audited Restricted Technical Excerpt");

    const summaryOnlyHtml = renderToStaticMarkup(
      <SourcePane
        viewModel={{
          ...baseSource,
          documentView: buildEvidenceLocatorViewFromPortResult(EVIDENCE_ID, {
            kind: "SUMMARY_ONLY",
            evidenceItemId: EVIDENCE_ID,
            evidenceType: "SOURCE_TEXT",
            contentFingerprint: SHA_A,
            locatorTypeOrRedacted: "LINE_RANGE",
            visibilityState: "ORDINARY",
            redacted: false,
          }),
        }}
      />,
    );
    expect(summaryOnlyHtml).toContain("[SUMMARY ONLY]");
    expect(summaryOnlyHtml).not.toContain("<pre");
  });

  it("renders ApprovedPreviewPane strictly from PublicationSnapshotV1 without draft banner, hidden atoms, internal notes, or confidence", () => {
    const snapshot = makePublicationSnapshot();
    const approvedVm = buildApprovedPreviewViewModel(snapshot);
    const html = renderToStaticMarkup(<ApprovedPreviewPane viewModel={approvedVm} />);

    expect(html).toContain(M06_APPROVED_PREVIEW_BADGE_TEXT);
    expect(html).toContain("Internal Approved Preview");
    expect(html).toContain("Alpha Approved Skill");
    expect(html).toContain("Advisory acquisition warning excluded from approved output.");

    // Must exclude all draft-only and internal-only concepts
    expect(html).not.toContain(M06_UNAPPROVED_DRAFT_BANNER_TEXT);
    expect(html).not.toContain("Optional alias value that should be hidden");
    expect(html).not.toContain("Internal reviewer note");
    expect(html).not.toContain("Internal Confidence");
    expect(html).not.toContain("94%");

    // All 14 approved section anchors
    for (const sectionKey of M05_SECTION_KEYS) {
      expect(html).toContain(`id="approved-section-${sectionKey}"`);
    }

    // Full workspace in APPROVED mode renders read-only Inspector
    const baseDraft = makeDraftWorkspaceViewModel();
    const approvedWorkspaceHtml = renderToStaticMarkup(
      <EditorialWorkspace
        viewModel={{
          ...baseDraft,
          mode: "APPROVED",
          previewPane: approvedVm,
          inspectorPane: null,
        }}
      />,
    );
    expect(approvedWorkspaceHtml).toContain('data-view-mode="APPROVED"');
    expect(approvedWorkspaceHtml).toContain("read-only");
    expect(approvedWorkspaceHtml).not.toContain(M06_UNAPPROVED_DRAFT_BANNER_TEXT);
  });

  it("keeps progressive client script under 5 KiB, uses textContent only, and enforces responsive & a11y CSS", () => {
    const scriptBytes = computeProgressiveClientScriptByteLength();
    expect(scriptBytes).toBeGreaterThan(200);
    expect(scriptBytes).toBeLessThan(5 * 1024);

    expect(PROGRESSIVE_CLIENT_SCRIPT).toContain("textContent");
    expect(PROGRESSIVE_CLIENT_SCRIPT).toContain("X-M06-CSRF-Token");
    expect(PROGRESSIVE_CLIENT_SCRIPT).toContain("REVIEW_CONFLICT");
    expect(PROGRESSIVE_CLIENT_SCRIPT).toContain("FIELD_CONFLICT");

    expect(EDITORIAL_CSS).toContain("@media (min-width: 900px)");
    expect(EDITORIAL_CSS).toContain("@media (prefers-contrast: more)");
    expect(EDITORIAL_CSS).toContain("@media (forced-colors: active)");
    expect(EDITORIAL_CSS).toContain("@media (prefers-reduced-motion: reduce)");
    expect(EDITORIAL_CSS).toContain(":focus-visible");
    expect(EDITORIAL_CSS).not.toContain("http://");
    expect(EDITORIAL_CSS).not.toContain("https://");

    // Safe error messages and secret redaction
    expect(sanitizeUiErrorMessage("SEPARATION_OF_DUTIES_REQUIRED")).toContain(
      "separation of duties",
    );
    expect(sanitizeUiErrorMessage("SQLSTATE 42P01 raw error")).not.toContain("SQLSTATE");
    expect(sanitizeMetadataDisplayText("contact alice@example.com")).toBe("[WITHHELD]");
    expect(sanitizeMetadataDisplayText("token=ghp_1234567890abcdefghij12345")).toBe("[WITHHELD]");
  });

  it("preserves exact whitespace in all 5 M06_EDIT_JOIN_LITERALS for EDIT payloads without trimming", async () => {
    expect(PROGRESSIVE_CLIENT_SCRIPT).not.toContain('go(fd,"joinLiteralOrNull")');
    expect(PROGRESSIVE_CLIENT_SCRIPT).toContain('gs(fd,"joinLiteralOrNull")');

    const originalFormData = globalThis.FormData;
    const atomA = `atm_${"a".repeat(64)}`;
    const atomB = `atm_${"b".repeat(64)}`;

    for (const joinLiteral of M06_EDIT_JOIN_LITERALS) {
      const entries = new Map<string, string[]>([
        ["reviewId", [REVIEW_ID]],
        ["fieldKey", ["CAPABILITIES/capabilities/items[*].text"]],
        ["decision", ["EDIT"]],
        ["reasonCode", ["COPY_CLARIFIED"]],
        ["selectedAtomIds", [atomA, atomB]],
        [`atomOrder:${atomA}`, ["1"]],
        [`atomOrder:${atomB}`, ["2"]],
        ["joinLiteralOrNull", [joinLiteral]],
        ["expectedReviewVersion", ["1"]],
        ["expectedDecisionSetVersion", ["1"]],
        ["expectedFieldVersion", ["0"]],
      ]);
      class MockFormData {
        get(name: string): string | null {
          return entries.get(name)?.[0] ?? null;
        }
        getAll(name: string): string[] {
          return entries.get(name) ?? [];
        }
      }
      globalThis.FormData = MockFormData as unknown as typeof FormData;
      try {
        const fakeForm = {
          dataset: { m06CommandForm: "RecordFieldDecision", csrfToken: "csrf-test-token" },
        } as unknown as HTMLFormElement;
        const { payload } = await buildCommandPayloadFromForm(fakeForm);
        const replacement = payload.replacementOrNull as {
          readonly joinLiteralOrNull: string | null;
          readonly selectedAtomIds: readonly string[];
          readonly programFingerprint: string;
        };
        expect(replacement.selectedAtomIds).toEqual([atomA, atomB]);
        expect(replacement.joinLiteralOrNull).toBe(joinLiteral);
        expect(replacement.programFingerprint).toMatch(/^[a-f0-9]{64}$/u);
      } finally {
        globalThis.FormData = originalFormData;
      }
    }

    // Single-atom EDIT must still emit joinLiteralOrNull: null.
    const singleEntries = new Map<string, string[]>([
      ["reviewId", [REVIEW_ID]],
      ["fieldKey", ["CAPABILITIES/capabilities/items[*].text"]],
      ["decision", ["EDIT"]],
      ["reasonCode", ["COPY_CLARIFIED"]],
      ["selectedAtomIds", [atomA]],
      [`atomOrder:${atomA}`, ["1"]],
      ["joinLiteralOrNull", ["; "]],
      ["expectedReviewVersion", ["1"]],
      ["expectedDecisionSetVersion", ["1"]],
      ["expectedFieldVersion", ["0"]],
    ]);
    class SingleMockFormData {
      get(name: string): string | null {
        return singleEntries.get(name)?.[0] ?? null;
      }
      getAll(name: string): string[] {
        return singleEntries.get(name) ?? [];
      }
    }
    globalThis.FormData = SingleMockFormData as unknown as typeof FormData;
    try {
      const fakeForm = {
        dataset: { m06CommandForm: "RecordFieldDecision", csrfToken: "csrf-test-token" },
      } as unknown as HTMLFormElement;
      const { payload } = await buildCommandPayloadFromForm(fakeForm);
      const replacement = payload.replacementOrNull as {
        readonly joinLiteralOrNull: string | null;
      };
      expect(replacement.joinLiteralOrNull).toBeNull();
    } finally {
      globalThis.FormData = originalFormData;
    }
  });
});
