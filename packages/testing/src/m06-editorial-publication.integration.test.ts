/* eslint-disable @typescript-eslint/no-non-null-assertion -- test receipts assert presence with prior expect() checks before dereferencing */
import { verifyAuditChainV1 } from "@ai-ark/audit";
import { M06_LIMITS, type M06MaterialFieldKey } from "@ai-ark/contracts";
import {
  buildEditProgramV1,
  deriveDraftFieldsFromClosure,
  M06EditorialServiceV1,
  type M06AdvisoryAcquisitionWarningInputV1,
} from "@ai-ark/editorial";
import {
  IdempotentOutboxProjectionSinkV1,
  M06OutboxProjectionConsumerV1,
  M06PublicationServiceV1,
} from "@ai-ark/publication";
import { generateOpaqueId } from "@ai-ark/security";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seedM06PostgresFixture, type SeededM06PostgresFixtureV1 } from "./m06-db-fixture.js";
import { createM06DeterministicDraftClosureFixture } from "./m06-fixtures.js";
import { EphemeralPostgresHarness } from "./postgres-harness.js";

describe("M06 editorial lifecycle, publication snapshots, M06-AC-13, and projection consumer integration (§14 #4, #10, #11)", () => {
  const harness = new EphemeralPostgresHarness();
  let fixture: SeededM06PostgresFixtureV1;
  let editorialService: M06EditorialServiceV1;
  let publicationService: M06PublicationServiceV1;
  const advisoryActiveRevisionIds = new Set<string>();
  const advisoryWarningsProvider = (
    closure: SeededM06PostgresFixtureV1["closure"],
  ): readonly M06AdvisoryAcquisitionWarningInputV1[] =>
    advisoryActiveRevisionIds.has(closure.draftRevision.revisionId)
      ? [
          {
            subjectKey: "acquisition:README.md:SOURCE_DISPOSITION_EXCLUDED",
            warningCode: "SOURCE_DISPOSITION_EXCLUDED",
            affectsRetainedOrMaterial: false,
          },
        ]
      : [];

  beforeAll(async () => {
    fixture = await seedM06PostgresFixture(harness, {
      includeAiAssistedDraft: true,
    });

    editorialService = new M06EditorialServiceV1({
      txPort: fixture.runtimeBundle.transactionPort,
      editorialStore: fixture.runtimeBundle.editorialStore,
      authStore: fixture.runtimeBundle.authStore,
      auditStore: fixture.runtimeBundle.auditStore,
      historicalDraftClosurePort: fixture.historicalDraftReadPort,
      identityApprovalClosurePort: fixture.runtimeBundle.identityClosurePort,
      sourceEvidenceReadPort: fixture.runtimeBundle.sourceEvidencePort,
      advisoryWarningsProvider,
    });

    publicationService = new M06PublicationServiceV1({
      txPort: fixture.runtimeBundle.transactionPort,
      publicationStore: fixture.runtimeBundle.publicationStore,
      editorialStore: fixture.runtimeBundle.editorialStore,
      authStore: fixture.runtimeBundle.authStore,
      auditStore: fixture.runtimeBundle.auditStore,
      identityApprovalClosurePort: fixture.runtimeBundle.identityClosurePort,
      sourceEvidenceReadPort: fixture.runtimeBundle.sourceEvidencePort,
      advisoryWarningsProvider,
    });
  }, 120_000);

  afterAll(async () => {
    await fixture.cleanup();
    await harness.stop();
  }, 60_000);

  async function openAcceptAndApproveDraft(params: {
    readonly tag: string;
    readonly draftRevisionId: string;
    readonly draftRecordFingerprint: string;
    readonly draftInputFingerprint: string;
    readonly expectedResourceGuardVersionOrNull: number | null;
    readonly expectedPointerVersion: number;
    readonly closure: SeededM06PostgresFixtureV1["closure"];
  }): Promise<{
    readonly reviewId: string;
    readonly snapshotId: string;
    readonly nextGuardVersion: number;
    readonly nextPointerVersion: number;
    readonly latestTransitionId: string;
  }> {
    const opened = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: `m06-ep-open-${params.tag}`,
      draftRevisionId: params.draftRevisionId,
      expectedDraftRecordFingerprint: params.draftRecordFingerprint,
      expectedInputFingerprint: params.draftInputFingerprint,
      expectedResourceIdentityId: fixture.ids.resourceIdentityId,
      expectedResourceVersionIdentityId: fixture.ids.resourceVersionIdentityId,
      expectedSourceSnapshotId: fixture.ids.sourceSnapshotId,
      expectedSourceRevision: fixture.ids.sourceRevision,
      expectedResourceGuardVersionOrNull: params.expectedResourceGuardVersionOrNull,
    });
    expect(opened.kind).toBe("ACCEPTED");
    if (opened.kind !== "ACCEPTED") {
      throw new Error(`OpenReview failed (${params.tag}): ${JSON.stringify(opened)}`);
    }
    const revId = opened.objectId;
    let revVer = opened.versions.reviewVersionOrNull!;
    let decVer = opened.versions.decisionSetVersionOrNull!;
    let blkVer = opened.versions.blockerSetVersionOrNull!;
    let ovrVer = opened.versions.overrideSetVersionOrNull!;

    const derived = deriveDraftFieldsFromClosure(params.closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) throw new Error("DERIVE_FAILED");

    for (const field of derived.fields) {
      const actor =
        field.fieldClass === "NONTECHNICAL"
          ? fixture.principals.editor.actorContext
          : fixture.principals.technicalReviewer.actorContext;
      const decided = await editorialService.executeCommand(actor, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RecordFieldDecision",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `m06-ep-dec-${params.tag}-${field.fieldKey}`,
        reviewId: revId,
        fieldKey: field.fieldKey,
        decision: "ACCEPT",
        replacementOrNull: null,
        reasonCode: "SOURCE_CONFIRMED",
        noteOrNull: null,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedFieldVersion: 0,
      });
      expect(decided.kind).toBe("ACCEPTED");
      if (decided.kind !== "ACCEPTED") {
        throw new Error(`RecordFieldDecision failed (${params.tag}): ${JSON.stringify(decided)}`);
      }
      revVer = decided.versions.reviewVersionOrNull!;
      decVer = decided.versions.decisionSetVersionOrNull!;
    }

    const evaluated = await editorialService.executeCommand(
      fixture.principals.editor.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "EvaluateReview",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `m06-ep-eval-${params.tag}`,
        reviewId: revId,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
      },
    );
    expect(evaluated.kind).toBe("ACCEPTED");
    if (evaluated.kind !== "ACCEPTED") {
      throw new Error(`EvaluateReview failed (${params.tag}): ${JSON.stringify(evaluated)}`);
    }
    revVer = evaluated.versions.reviewVersionOrNull!;
    decVer = evaluated.versions.decisionSetVersionOrNull!;
    blkVer = evaluated.versions.blockerSetVersionOrNull!;
    ovrVer = evaluated.versions.overrideSetVersionOrNull!;

    const approved = await publicationService.executeCommand(
      fixture.principals.admin2.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "ApproveInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `m06-ep-approve-${params.tag}`,
        reviewId: revId,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
        expectedPointerVersion: params.expectedPointerVersion,
        delegationIdOrNull: null,
      },
    );
    expect(approved.kind).toBe("ACCEPTED");
    if (approved.kind !== "ACCEPTED") {
      throw new Error(
        `ApproveInternalPublication failed (${params.tag}): ${JSON.stringify(approved)}`,
      );
    }
    const snapshotId = approved.createdRecordIdOrNull!;
    const pointer = await fixture.runtimeBundle.publicationStore.findCurrentPublicationPointer(
      null,
      fixture.ids.resourceIdentityId,
    );
    expect(pointer?.approvedSnapshotIdOrNull).toBe(snapshotId);
    const guardRes = await fixture.pools.m06Api.query<{ guard_version: string }>(
      `SELECT guard_version::text FROM ai_ark_m06.resource_command_guards WHERE resource_identity_id = $1`,
      [fixture.ids.resourceIdentityId],
    );
    return {
      reviewId: revId,
      snapshotId,
      nextGuardVersion: Number(guardRes.rows[0]!.guard_version),
      nextPointerVersion: pointer!.pointerVersion,
      latestTransitionId: pointer!.latestTransitionIdOrNull!,
    };
  }

  it("executes the full Postgres lifecycle: all 7 decisions, EditProgram, notes, contiguous blocker reopen & stale-override rejection, INITIAL/SUPERSEDES/HIDE/CORRECTS_HIDDEN/REVOKE/CORRECTS_REVOKED, M06-AC-13, and projection consumer", async () => {
    const derived = deriveDraftFieldsFromClosure(fixture.closure);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    // 1. OpenReview (initializes resource guard, pointer, RESOURCE audit head).
    const opened = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-ep-lifecycle-open-1",
      draftRevisionId: fixture.ids.draftRevisionId,
      expectedDraftRecordFingerprint: fixture.ids.draftRecordFingerprint,
      expectedInputFingerprint: fixture.ids.draftInputFingerprint,
      expectedResourceIdentityId: fixture.ids.resourceIdentityId,
      expectedResourceVersionIdentityId: fixture.ids.resourceVersionIdentityId,
      expectedSourceSnapshotId: fixture.ids.sourceSnapshotId,
      expectedSourceRevision: fixture.ids.sourceRevision,
      expectedResourceGuardVersionOrNull: null,
    });
    expect(opened.kind).toBe("ACCEPTED");
    if (opened.kind !== "ACCEPTED") return;

    const reviewId = opened.objectId;
    let revVer = opened.versions.reviewVersionOrNull!;
    let decVer = opened.versions.decisionSetVersionOrNull!;
    let blkVer = opened.versions.blockerSetVersionOrNull!;
    const noteVer = opened.versions.noteSetVersionOrNull!;
    let ovrVer = opened.versions.overrideSetVersionOrNull!;
    const fieldVersions = new Map<M06MaterialFieldKey, number>();

    const decide = async (
      actor: typeof fixture.principals.editor.actorContext,
      fieldKey: M06MaterialFieldKey,
      decision:
        | "ACCEPT"
        | "EDIT"
        | "REJECT"
        | "MARK_UNSUPPORTED"
        | "REQUEST_EVIDENCE"
        | "REQUEST_CREATOR_CLARIFICATION"
        | "HIDE",
      replacementOrNull: ReturnType<typeof buildEditProgramV1> | null,
      reasonCode:
        | "SOURCE_CONFIRMED"
        | "COPY_CLARIFIED"
        | "OUT_OF_SCOPE_REMOVED"
        | "EVIDENCE_INSUFFICIENT"
        | "CREATOR_INPUT_REQUIRED"
        | "REVIEW_REJECTED",
      keySuffix: string,
    ) => {
      const currentFieldVer = fieldVersions.get(fieldKey) ?? 0;
      const res = await editorialService.executeCommand(actor, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RecordFieldDecision",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `m06-ep-fdec-${keySuffix}`,
        reviewId,
        fieldKey,
        decision,
        replacementOrNull,
        reasonCode,
        noteOrNull: null,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedFieldVersion: currentFieldVer,
      });
      if (res.kind === "ACCEPTED") {
        revVer = res.versions.reviewVersionOrNull!;
        decVer = res.versions.decisionSetVersionOrNull!;
        fieldVersions.set(fieldKey, res.versions.fieldVersionOrNull!);
      }
      return res;
    };

    // 2. Exercise free-text edit rejection & required-atom protection on CAPABILITIES.
    const capFieldKey = "CAPABILITIES/capabilities/items[*].text" as const;
    const capField = derived.fieldByKey.get(capFieldKey)!;
    const requiredCapAtoms = capField.atoms.filter((a) => a.hidePolicy === "REQUIRED_NO_HIDE");
    const optionalCapAtoms = capField.atoms.filter((a) => a.hidePolicy === "OPTIONAL_HIDE");
    expect(requiredCapAtoms.length).toBeGreaterThanOrEqual(1);
    expect(optionalCapAtoms.length).toBeGreaterThanOrEqual(1);

    // (a) Free-text edit smuggling -> EDIT_REQUIRES_NEW_CLAIM.
    const freeTextRes = await editorialService.executeCommand(
      fixture.principals.technicalReviewer.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RecordFieldDecision",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-ep-free-text-reject",
        reviewId,
        fieldKey: capFieldKey,
        decision: "EDIT",
        replacementOrNull: { text: "Hand-edited prose capability" },
        reasonCode: "COPY_CLARIFIED",
        noteOrNull: null,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedFieldVersion: 0,
      },
    );
    expect(freeTextRes.kind).toBe("REJECTED");
    if (freeTextRes.kind === "REJECTED") {
      expect(freeTextRes.code).toBe("EDIT_REQUIRES_NEW_CLAIM");
    }

    // (b) Dropping REQUIRED_NO_HIDE atom in EditProgram -> DECISION_INVALID.
    const dropRequiredEdit = buildEditProgramV1({
      fieldKey: capFieldKey,
      selectedAtomIds: [optionalCapAtoms[0]!.atomId],
      joinLiteralOrNull: null,
    });
    const dropRequiredRes = await decide(
      fixture.principals.technicalReviewer.actorContext,
      capFieldKey,
      "EDIT",
      dropRequiredEdit,
      "COPY_CLARIFIED",
      "drop-req",
    );
    expect(dropRequiredRes.kind).toBe("REJECTED");
    if (dropRequiredRes.kind === "REJECTED") {
      expect(dropRequiredRes.code).toBe("DECISION_INVALID");
    }

    // (c) Valid EDIT retaining all required atoms + subset of optional atoms succeeds!
    const validEdit = buildEditProgramV1({
      fieldKey: capFieldKey,
      selectedAtomIds: [...requiredCapAtoms.map((a) => a.atomId), optionalCapAtoms[0]!.atomId],
      joinLiteralOrNull: "; ",
    });
    expect(
      (
        await decide(
          fixture.principals.technicalReviewer.actorContext,
          capFieldKey,
          "EDIT",
          validEdit,
          "COPY_CLARIFIED",
          "cap-edit-1",
        )
      ).kind,
    ).toBe("ACCEPTED");

    // 3. Exercise all remaining 5 decision types (REJECT, MARK_UNSUPPORTED, REQUEST_EVIDENCE,
    // HIDE, REQUEST_CREATOR_CLARIFICATION) via linear supersession chains on optional fields!
    const optionalCatKey = "IDENTITY/categories/items[*].text" as const;
    const optionalConfigKey = "INSTALLATION/configuration/items[*].text" as const;
    expect(derived.fieldByKey.get(optionalCatKey)?.hidePolicy).toBe("OPTIONAL_HIDE");
    expect(derived.fieldByKey.get(optionalConfigKey)?.hidePolicy).toBe("OPTIONAL_HIDE");

    // Chain on configuration: REJECT -> MARK_UNSUPPORTED -> REQUEST_EVIDENCE -> HIDE (all recorded durably).
    expect(
      (
        await decide(
          fixture.principals.technicalReviewer.actorContext,
          optionalConfigKey,
          "REJECT",
          null,
          "REVIEW_REJECTED",
          "cfg-1-reject",
        )
      ).kind,
    ).toBe("ACCEPTED");
    expect(
      (
        await decide(
          fixture.principals.technicalReviewer.actorContext,
          optionalConfigKey,
          "MARK_UNSUPPORTED",
          null,
          "EVIDENCE_INSUFFICIENT",
          "cfg-2-unsup",
        )
      ).kind,
    ).toBe("ACCEPTED");
    expect(
      (
        await decide(
          fixture.principals.technicalReviewer.actorContext,
          optionalConfigKey,
          "REQUEST_EVIDENCE",
          null,
          "EVIDENCE_INSUFFICIENT",
          "cfg-3-reqev",
        )
      ).kind,
    ).toBe("ACCEPTED");
    expect(
      (
        await decide(
          fixture.principals.technicalReviewer.actorContext,
          optionalConfigKey,
          "HIDE",
          null,
          "OUT_OF_SCOPE_REMOVED",
          "cfg-4-hide",
        )
      ).kind,
    ).toBe("ACCEPTED");

    // REQUEST_CREATOR_CLARIFICATION on categories is recorded durably, then superseded by ACCEPT
    // (completing coverage of all 7 closed decision kinds on linear supersession chains).
    expect(
      (
        await decide(
          fixture.principals.editor.actorContext,
          optionalCatKey,
          "REQUEST_CREATOR_CLARIFICATION",
          null,
          "CREATOR_INPUT_REQUIRED",
          "cat-1-clarify",
        )
      ).kind,
    ).toBe("ACCEPTED");
    expect(
      (
        await decide(
          fixture.principals.editor.actorContext,
          optionalCatKey,
          "ACCEPT",
          null,
          "SOURCE_CONFIRMED",
          "cat-2-accept",
        )
      ).kind,
    ).toBe("ACCEPTED");
    const catChain = (
      await fixture.runtimeBundle.editorialStore.listFieldDecisions(null, reviewId)
    ).filter((d) => d.fieldKey === optionalCatKey);
    expect(catChain.map((d) => d.decision)).toEqual(["REQUEST_CREATOR_CLARIFICATION", "ACCEPT"]);
    expect(catChain[1]?.supersedesDecisionIdOrNull).toBe(catChain[0]?.decisionId);

    // Decide ACCEPT on all remaining fields.
    for (const field of derived.fields) {
      if (
        field.fieldKey === capFieldKey ||
        field.fieldKey === optionalConfigKey ||
        field.fieldKey === optionalCatKey
      ) {
        continue;
      }
      const actor =
        field.fieldClass === "NONTECHNICAL"
          ? fixture.principals.editor.actorContext
          : fixture.principals.technicalReviewer.actorContext;
      const res = await decide(
        actor,
        field.fieldKey,
        "ACCEPT",
        null,
        "SOURCE_CONFIRMED",
        `acc-${field.fieldKey}`,
      );
      expect(res.kind).toBe("ACCEPTED");
    }

    // All 7 decision kinds were durably recorded on this review.
    const allDecisionKinds = new Set(
      (await fixture.runtimeBundle.editorialStore.listFieldDecisions(null, reviewId)).map(
        (d) => d.decision,
      ),
    );
    expect([...allDecisionKinds].sort()).toEqual(
      [
        "ACCEPT",
        "EDIT",
        "HIDE",
        "MARK_UNSUPPORTED",
        "REJECT",
        "REQUEST_CREATOR_CLARIFICATION",
        "REQUEST_EVIDENCE",
      ].sort(),
    );

    // 4. AddReviewerNote (field-scoped note).
    const noteRes = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "AddReviewerNote",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: "m06-ep-note-1",
      reviewId,
      scopeFieldKeyOrNull: optionalCatKey,
      scopeBlockerIdOrNull: null,
      body: "Category taxonomy confirmed after optional creator clarification request.",
      expectedReviewVersion: revVer,
      expectedNoteSetVersion: noteVer,
    });
    expect(noteRes.kind).toBe("ACCEPTED");
    if (noteRes.kind === "ACCEPTED") {
      revVer = noteRes.versions.reviewVersionOrNull!;
    }

    const evaluate = async (key: string) => {
      const res = await editorialService.executeCommand(fixture.principals.editor.actorContext, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "EvaluateReview",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: key,
        reviewId,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
      });
      expect(res.kind).toBe("ACCEPTED");
      if (res.kind === "ACCEPTED") {
        revVer = res.versions.reviewVersionOrNull!;
        blkVer = res.versions.blockerSetVersionOrNull!;
      }
      return res;
    };
    const findSoft = async (occurrenceOrdinal: number, transitionOrdinal: number) =>
      (await fixture.runtimeBundle.editorialStore.listReviewBlockers(null, reviewId)).find(
        (b) =>
          b.blockerCode === "ADVISORY_ACQUISITION_WARNING" &&
          b.occurrenceOrdinal === occurrenceOrdinal &&
          b.transitionOrdinal === transitionOrdinal,
      );

    // 5. Contiguous blocker occurrence chain driven by a deterministic nonmaterial advisory
    // acquisition warning: OPEN (occ 1, tr 1) -> RESOLVED (occ 1, tr 2) -> REOPENED (occ 2, tr 1).
    advisoryActiveRevisionIds.add(fixture.ids.draftRevisionId);
    await evaluate("m06-ep-eval-occ1-open");
    const occ1Open = await findSoft(1, 1);
    expect(occ1Open?.state).toBe("OPEN");
    expect(occ1Open?.priorBlockerRecordIdOrNull).toBeNull();
    expect(occ1Open?.supersedesOccurrenceIdOrNull).toBeNull();

    advisoryActiveRevisionIds.delete(fixture.ids.draftRevisionId);
    await evaluate("m06-ep-eval-occ1-resolve");
    const occ1Resolved = await findSoft(1, 2);
    expect(occ1Resolved?.state).toBe("RESOLVED");
    expect(occ1Resolved?.occurrenceId).toBe(occ1Open?.occurrenceId);
    expect(occ1Resolved?.priorBlockerRecordIdOrNull).toBe(occ1Open?.blockerRecordId);

    advisoryActiveRevisionIds.add(fixture.ids.draftRevisionId);
    await evaluate("m06-ep-eval-occ2-reopen");
    const occ2Open = await findSoft(2, 1);
    expect(occ2Open?.state).toBe("OPEN");
    expect(occ2Open?.priorBlockerRecordIdOrNull).toBe(occ1Resolved?.blockerRecordId);
    expect(occ2Open?.supersedesOccurrenceIdOrNull).toBe(occ1Open?.occurrenceId);

    // Step 5d: Stale prior-occurrence override rejection (attempting to override resolved occ1 fails!).
    const staleOverride = await editorialService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "OverrideSoftBlocker",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-ep-stale-override",
        reviewId,
        blockerRecordId: occ1Open!.blockerRecordId,
        blockerOccurrenceId: occ1Open!.occurrenceId,
        expectedOpenBlockerRecordFingerprint: occ1Open!.recordFingerprint,
        blockerCode: "ADVISORY_ACQUISITION_WARNING",
        reasonCode: "CREATOR_INPUT_REQUIRED",
        note: "Attempting stale prior-occurrence override",
        visiblePublicationNote: "Stale note must be rejected",
        delegationIdOrNull: null,
        expectedReviewVersion: revVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
      },
    );
    expect(staleOverride.kind).toBe("REJECTED");

    // Step 5e: Valid soft blocker override on current occ2Open succeeds (by admin, preserving admin2 for SoD approval).
    const validOverride = await editorialService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "OverrideSoftBlocker",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-ep-valid-override-occ2",
        reviewId,
        blockerRecordId: occ2Open!.blockerRecordId,
        blockerOccurrenceId: occ2Open!.occurrenceId,
        expectedOpenBlockerRecordFingerprint: occ2Open!.recordFingerprint,
        blockerCode: "ADVISORY_ACQUISITION_WARNING",
        reasonCode: "CREATOR_INPUT_REQUIRED",
        note: "Nonmaterial excluded README acquisition warning reviewed and accepted.",
        visiblePublicationNote: "An excluded nonmaterial README file was not part of this review.",
        delegationIdOrNull: null,
        expectedReviewVersion: revVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
      },
    );
    expect(validOverride.kind).toBe("ACCEPTED");
    if (validOverride.kind === "ACCEPTED") {
      revVer = validOverride.versions.reviewVersionOrNull!;
      ovrVer = validOverride.versions.overrideSetVersionOrNull!;
    }

    // EvaluateReview -> transitions review to READY_FOR_APPROVAL.
    const evalReady = await editorialService.executeCommand(
      fixture.principals.editor.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "EvaluateReview",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-ep-eval-ready-1",
        reviewId,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
      },
    );
    expect(evalReady.kind).toBe("ACCEPTED");
    if (evalReady.kind === "ACCEPTED") {
      revVer = evalReady.versions.reviewVersionOrNull!;
      blkVer = evalReady.versions.blockerSetVersionOrNull!;
    }
    const reviewReadyRow = await fixture.runtimeBundle.editorialStore.findEditorialReviewById(
      null,
      reviewId,
    );
    expect(reviewReadyRow?.review.state).toBe("READY_FOR_APPROVAL");

    // 6. ApproveInternalPublication #1 (INITIAL) by admin2 (admin made override, so admin cannot self-approve).
    const adminSelfApprove = await publicationService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "ApproveInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-ep-admin-sod-fail",
        reviewId,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
        expectedPointerVersion: 1,
        delegationIdOrNull: null,
      },
    );
    expect(adminSelfApprove.kind).toBe("REJECTED");
    if (adminSelfApprove.kind === "REJECTED") {
      expect(adminSelfApprove.code).toBe("SEPARATION_OF_DUTIES_REQUIRED");
    }

    const approve1 = await publicationService.executeCommand(
      fixture.principals.admin2.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "ApproveInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-ep-approve-initial-1",
        reviewId,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedBlockerSetVersion: blkVer,
        expectedOverrideSetVersion: ovrVer,
        expectedPointerVersion: 1,
        delegationIdOrNull: null,
      },
    );
    expect(approve1.kind).toBe("ACCEPTED");
    if (approve1.kind !== "ACCEPTED") return;
    const snap1Id = approve1.createdRecordIdOrNull!;
    const snap1 = await fixture.runtimeBundle.publicationStore.findPublicationSnapshotById(
      null,
      snap1Id,
    );
    expect(snap1?.replacementKind).toBe("INITIAL");
    expect(snap1?.predecessorPublicationSnapshotIdOrNull).toBeNull();
    expect(snap1?.approvedContent.visiblePublicationNotes).toHaveLength(1);

    const guard1Row = await fixture.pools.m06Api.query<{ guard_version: string }>(
      `SELECT guard_version::text FROM ai_ark_m06.resource_command_guards WHERE resource_identity_id = $1`,
      [fixture.ids.resourceIdentityId],
    );
    const pointer1 = await fixture.runtimeBundle.publicationStore.findCurrentPublicationPointer(
      null,
      fixture.ids.resourceIdentityId,
    );

    // 7. ApproveInternalPublication #2 (SUPERSEDES_APPROVED) using the AI-assisted draft revision.
    const aiClosure = fixture.aiDraftFixtureOrNull!.closure;
    const pub2 = await openAcceptAndApproveDraft({
      tag: "supersede-2",
      draftRevisionId: aiClosure.draftRevision.revisionId,
      draftRecordFingerprint: aiClosure.draftRevision.recordFingerprint,
      draftInputFingerprint: aiClosure.inputFingerprint,
      expectedResourceGuardVersionOrNull: Number(guard1Row.rows[0]!.guard_version),
      expectedPointerVersion: pointer1!.pointerVersion,
      closure: aiClosure,
    });
    const snap2 = await fixture.runtimeBundle.publicationStore.findPublicationSnapshotById(
      null,
      pub2.snapshotId,
    );
    expect(snap2?.replacementKind).toBe("SUPERSEDES_APPROVED");
    expect(snap2?.predecessorPublicationSnapshotIdOrNull).toBe(snap1Id);

    // Verify snap1 received terminal SUPERSEDED transition.
    const snap1Transitions =
      await fixture.runtimeBundle.publicationStore.listPublicationStatusTransitions(null, snap1Id);
    expect(snap1Transitions.map((t) => t.toStatus)).toEqual(["INTERNAL_APPROVED", "SUPERSEDED"]);

    // 8. HideInternalPublication on snap2 + CORRECTS_HIDDEN on draft #3.
    const hiddenRes = await publicationService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "HideInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-ep-hide-snap2",
        publicationSnapshotId: pub2.snapshotId,
        reasonCode: "EDITORIAL_HIDE",
        expectedPointerVersion: pub2.nextPointerVersion,
        expectedLatestTransitionId: pub2.latestTransitionId,
      },
    );
    expect(hiddenRes.kind).toBe("ACCEPTED");
    const pointerAfterHide =
      await fixture.runtimeBundle.publicationStore.findCurrentPublicationPointer(
        null,
        fixture.ids.resourceIdentityId,
      );
    expect(pointerAfterHide?.approvedSnapshotIdOrNull).toBeNull();
    expect(pointerAfterHide?.latestHistoricalSnapshotIdOrNull).toBe(pub2.snapshotId);
    expect(pointerAfterHide?.latestHistoricalStatusOrNull).toBe("INTERNAL_HIDDEN");

    const draft3 = await createM06DeterministicDraftClosureFixture({
      snapshot: fixture.draftFixture.snapshot,
      idempotencyKey: "m06-ep-draft-3-key",
      regenerationToken: "m06-ep-draft-3-gen",
    });
    await fixture.m05Adapter.persistAccepted(draft3.candidate);
    const guardAfterHide = await fixture.pools.m06Api.query<{ guard_version: string }>(
      `SELECT guard_version::text FROM ai_ark_m06.resource_command_guards WHERE resource_identity_id = $1`,
      [fixture.ids.resourceIdentityId],
    );
    const pub3 = await openAcceptAndApproveDraft({
      tag: "corrects-hidden-3",
      draftRevisionId: draft3.closure.draftRevision.revisionId,
      draftRecordFingerprint: draft3.closure.draftRevision.recordFingerprint,
      draftInputFingerprint: draft3.closure.inputFingerprint,
      expectedResourceGuardVersionOrNull: Number(guardAfterHide.rows[0]!.guard_version),
      expectedPointerVersion: pointerAfterHide!.pointerVersion,
      closure: draft3.closure,
    });
    const snap3 = await fixture.runtimeBundle.publicationStore.findPublicationSnapshotById(
      null,
      pub3.snapshotId,
    );
    expect(snap3?.replacementKind).toBe("CORRECTS_HIDDEN");
    expect(snap3?.predecessorPublicationSnapshotIdOrNull).toBe(pub2.snapshotId);
    // snap2 terminal status remains INTERNAL_HIDDEN (never mutated!).
    const snap2Transitions =
      await fixture.runtimeBundle.publicationStore.listPublicationStatusTransitions(
        null,
        pub2.snapshotId,
      );
    expect(snap2Transitions.map((t) => t.toStatus)).toEqual([
      "INTERNAL_APPROVED",
      "INTERNAL_HIDDEN",
    ]);

    // 9. RevokeInternalPublication on snap3 + CORRECTS_REVOKED on draft #4.
    const revokedRes = await publicationService.executeCommand(
      fixture.principals.admin.actorContext,
      {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RevokeInternalPublication",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: "m06-ep-revoke-snap3",
        publicationSnapshotId: pub3.snapshotId,
        reasonCode: "EVIDENCE_REVOKED",
        expectedPointerVersion: pub3.nextPointerVersion,
        expectedLatestTransitionId: pub3.latestTransitionId,
      },
    );
    expect(revokedRes.kind).toBe("ACCEPTED");
    const pointerAfterRevoke =
      await fixture.runtimeBundle.publicationStore.findCurrentPublicationPointer(
        null,
        fixture.ids.resourceIdentityId,
      );
    expect(pointerAfterRevoke?.approvedSnapshotIdOrNull).toBeNull();
    expect(pointerAfterRevoke?.latestHistoricalSnapshotIdOrNull).toBe(pub3.snapshotId);
    expect(pointerAfterRevoke?.latestHistoricalStatusOrNull).toBe("REVOKED");

    const draft4 = await createM06DeterministicDraftClosureFixture({
      snapshot: fixture.draftFixture.snapshot,
      idempotencyKey: "m06-ep-draft-4-key",
      regenerationToken: "m06-ep-draft-4-gen",
    });
    await fixture.m05Adapter.persistAccepted(draft4.candidate);
    const guardAfterRevoke = await fixture.pools.m06Api.query<{ guard_version: string }>(
      `SELECT guard_version::text FROM ai_ark_m06.resource_command_guards WHERE resource_identity_id = $1`,
      [fixture.ids.resourceIdentityId],
    );
    const pub4 = await openAcceptAndApproveDraft({
      tag: "corrects-revoked-4",
      draftRevisionId: draft4.closure.draftRevision.revisionId,
      draftRecordFingerprint: draft4.closure.draftRevision.recordFingerprint,
      draftInputFingerprint: draft4.closure.inputFingerprint,
      expectedResourceGuardVersionOrNull: Number(guardAfterRevoke.rows[0]!.guard_version),
      expectedPointerVersion: pointerAfterRevoke!.pointerVersion,
      closure: draft4.closure,
    });
    const snap4 = await fixture.runtimeBundle.publicationStore.findPublicationSnapshotById(
      null,
      pub4.snapshotId,
    );
    expect(snap4?.replacementKind).toBe("CORRECTS_REVOKED");
    expect(snap4?.predecessorPublicationSnapshotIdOrNull).toBe(pub3.snapshotId);

    // 10. M06-AC-13 approved-only snapshot query:
    // Superseded (snap1), hidden (snap2), and revoked (snap3) are ABSENT (NOT_FOUND).
    for (const nonApprovedId of [snap1Id, pub2.snapshotId, pub3.snapshotId]) {
      expect(
        await publicationService.queryInternalPublicationSnapshot(
          fixture.principals.admin.actorContext,
          nonApprovedId,
        ),
      ).toEqual({ kind: "NOT_FOUND" });
    }
    // Current approved snapshot (snap4) is FOUND; VALIDATION_RESEARCHER sees provenance; VIEWER sees NO provenance!
    const researcherQuery = await publicationService.queryInternalPublicationSnapshot(
      fixture.principals.validationResearcher.actorContext,
      pub4.snapshotId,
    );
    expect(researcherQuery.kind).toBe("FOUND");
    if (researcherQuery.kind === "FOUND") {
      expect(researcherQuery.publicProvenanceSummaryOrNull).not.toBeNull();
    }
    const viewerQuery = await publicationService.queryInternalPublicationSnapshot(
      fixture.principals.viewer.actorContext,
      pub4.snapshotId,
    );
    expect(viewerQuery.kind).toBe("FOUND");
    if (viewerQuery.kind === "FOUND") {
      expect(viewerQuery.publicProvenanceSummaryOrNull).toBeNull();
      expect(viewerQuery.snapshotOrNull).toBeNull();
    }

    // Verify RESOURCE audit chain hash continuity across the entire lifecycle.
    const resourceAuditEvents = await fixture.runtimeBundle.auditStore.readChain(
      "RESOURCE",
      fixture.ids.resourceIdentityId,
    );
    expect(resourceAuditEvents.length).toBeGreaterThan(20);
    const chainCheck = verifyAuditChainV1(
      "RESOURCE",
      fixture.ids.resourceIdentityId,
      (await fixture.runtimeBundle.auditStore.readHead(
        null,
        "RESOURCE",
        fixture.ids.resourceIdentityId,
      ))!,
      resourceAuditEvents,
    );
    expect(chainCheck.valid).toBe(true);

    // 11. M06OutboxProjectionConsumerV1 running on ai_ark_m06_projection_login:
    // (a) Verify all 6 outbox events exist and deliver idempotently.
    const outboxEvents = await fixture.runtimeBundle.publicationStore.listOutboxEventsForResource(
      null,
      fixture.ids.resourceIdentityId,
    );
    expect(outboxEvents).toHaveLength(6);

    const sink = new IdempotentOutboxProjectionSinkV1();
    const consumer = new M06OutboxProjectionConsumerV1({
      projectionStore: fixture.runtimeBundle.outboxProjectionStore,
      handler: sink,
      leaseOwner: "m06-integration-projection-worker-1",
    });

    // Leave the last event for dead-letter test; deliver first 5 events and verify deduplication!
    for (const evt of outboxEvents.slice(0, 5)) {
      const delivered = await consumer.processEventById(evt.eventId);
      expect(delivered.outcome).toBe("DELIVERED");
      const redelivered = await consumer.processEventById(evt.eventId);
      expect(redelivered.outcome).toBe("DEDUPLICATED");
    }
    expect(sink.getAppliedEvents()).toHaveLength(5);

    // (b) Max-128 dead-lettering proof on the 6th outbox event via ai_ark_m06_projection_login.
    const failingConsumer = new M06OutboxProjectionConsumerV1({
      projectionStore: fixture.runtimeBundle.outboxProjectionStore,
      handler: {
        applyOutboxEvent: () =>
          Promise.reject(Object.assign(new Error("boom"), { code: "SINK_DOWN" })),
      },
      leaseOwner: "m06-integration-dlq-worker",
      maxAttempts: M06_LIMITS.maxOutboxAttempts,
    });
    const dlqEventId = outboxEvents[5]!.eventId;
    let lastOutcome: string | undefined;
    for (let attempt = 1; attempt <= M06_LIMITS.maxOutboxAttempts; attempt += 1) {
      const res = await failingConsumer.processEventById(dlqEventId);
      lastOutcome = res.outcome;
      if (attempt < M06_LIMITS.maxOutboxAttempts) {
        expect(res.outcome).toBe("RETRY_SCHEDULED");
      }
    }
    expect(lastOutcome).toBe("DEAD_LETTERED");
    const dlqState =
      await fixture.runtimeBundle.outboxProjectionStore.readOutboxDeliveryState(dlqEventId);
    expect(dlqState?.status).toBe("DEAD_LETTERED");
    expect(dlqState?.attemptCount).toBe(128);

    // Canonical publication pointer and audit remain completely untouched by projection dead-lettering.
    const pointerAfterDlq =
      await fixture.runtimeBundle.publicationStore.findCurrentPublicationPointer(
        null,
        fixture.ids.resourceIdentityId,
      );
    expect(pointerAfterDlq?.approvedSnapshotIdOrNull).toBe(pub4.snapshotId);

    // (c) Projection role attempting canonical publication or audit write fails with SQL 42501!
    await expect(
      fixture.pools.m06Projection.query(
        `UPDATE ai_ark_m06.current_publications SET approved_snapshot_id_or_null = NULL WHERE resource_identity_id = $1`,
        [fixture.ids.resourceIdentityId],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      fixture.pools.m06Projection.query(
        `INSERT INTO ai_ark_m06.audit_events (event_id, scope_kind, scope_id, sequence, prior_event_fingerprint, event_type, actor_principal_id_or_system, session_id_or_null, subject_type, subject_id, request_id, canonical_payload, occurred_at, record_fingerprint) VALUES ('aud_${"0".repeat(64)}', 'GLOBAL_AUTH', 'global-auth', 999, NULL, 'AUTHENTICATION_DENIED', 'SYSTEM', NULL, 'AUTH_PROTOCOL', 'x', 'req_${"0".repeat(32)}', '\\x7b7d', now(), '${"0".repeat(64)}')`,
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      fixture.pools.m06Projection.query(`SELECT count(*) FROM ai_ark_m06.publication_snapshots`),
    ).rejects.toMatchObject({ code: "42501" });
  }, 120_000);
});
