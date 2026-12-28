import type { ReactNode } from "react";

import {
  M06_EDIT_JOIN_LITERALS,
  M06_FIELD_DECISIONS,
  M06_REASON_CODES,
  type M06EditJoinLiteral,
  type M06FieldDecision,
} from "@ai-ark/contracts";

import type { InspectorPaneViewModelV1 } from "./view-models.js";

export interface InspectorPaneProps {
  readonly viewModel: InspectorPaneViewModelV1 | null;
}

const DECISION_LABELS: Readonly<Record<M06FieldDecision, string>> = Object.freeze({
  ACCEPT: "ACCEPT — Publish exact original draft atoms",
  EDIT: "EDIT — Select/reorder whole atoms with trusted separator",
  REJECT: "REJECT — Mark field non-publishable (requires Reject Review)",
  MARK_UNSUPPORTED: "MARK_UNSUPPORTED — Exclude field & open unsupported-claim blocker",
  REQUEST_EVIDENCE: "REQUEST_EVIDENCE — Exclude field & require upstream evidence",
  REQUEST_CREATOR_CLARIFICATION:
    "REQUEST_CREATOR_CLARIFICATION — Exclude field & record clarification blocker",
  HIDE: "HIDE — Omit optional non-required field from approved output",
});

const JOIN_LITERAL_LABELS: Readonly<Record<M06EditJoinLiteral, string>> = Object.freeze({
  " ": 'Space (" ")',
  ", ": 'Comma + space (", ")',
  "; ": 'Semicolon + space ("; ")',
  " — ": 'Em-dash (" — ")',
  ". ": 'Period + space (". ")',
});

export function InspectorPane({ viewModel }: InspectorPaneProps): ReactNode {
  if (viewModel === null) {
    return (
      <section
        id="inspector-pane"
        className="editorial-pane"
        aria-labelledby="inspector-pane-heading"
        tabIndex={-1}
      >
        <h2 id="inspector-pane-heading">Inspector</h2>
        <p className="notice-box">
          Immutable internal approved snapshot view is read-only. Editorial decision controls are
          closed for this view.
        </p>
      </section>
    );
  }

  const {
    review,
    selectedFieldOrNull,
    notes,
    openSoftBlockers,
    csrfToken,
    noteSetVersion,
    overrideSetVersion,
    pointerVersion,
  } = viewModel;

  const isReviewOpen = review.state === "OPEN";
  const isReviewReady = review.state === "READY_FOR_APPROVAL";
  const canSubmitReject = viewModel.canReject && (isReviewOpen || isReviewReady);
  const canSubmitApprove =
    viewModel.canApprove &&
    isReviewReady &&
    viewModel.mfaFresh &&
    !viewModel.actorHasPriorMaterialDecisionOrOverride;

  const effectiveEditProgram = selectedFieldOrNull?.effectiveDecisionOrNull?.replacementOrNull;
  const selectedAtomSet = new Set<string>(
    effectiveEditProgram?.selectedAtomIds ??
      selectedFieldOrNull?.field.atoms.map((atom) => atom.atomId) ??
      [],
  );

  return (
    <section
      id="inspector-pane"
      className="editorial-pane"
      aria-labelledby="inspector-pane-heading"
      data-conflict-field={viewModel.conflictFieldKeyOrNull ?? ""}
      tabIndex={-1}
    >
      <h2 id="inspector-pane-heading">Field Inspector &amp; Editorial Controls</h2>

      {selectedFieldOrNull === null ? (
        <p className="notice-box">
          Select a draft field in the center preview pane to inspect Claims, evidence links,
          decision history, and recording controls.
        </p>
      ) : (
        <div>
          <section aria-labelledby="selected-field-heading">
            <h3 id="selected-field-heading">Selected Field</h3>
            <ul className="meta-list">
              <li>
                Key: <code>{selectedFieldOrNull.field.fieldKey}</code>
              </li>
              <li>
                Class:{" "}
                <span className="badge badge-muted">[{selectedFieldOrNull.field.fieldClass}]</span>
              </li>
              <li>
                Capability: <code>{selectedFieldOrNull.field.requiredCapability}</code>
              </li>
              <li>
                Hide Policy:{" "}
                <span
                  className={
                    selectedFieldOrNull.field.hidePolicy === "REQUIRED_NO_HIDE"
                      ? "badge badge-hard"
                      : "badge badge-muted"
                  }
                >
                  [{selectedFieldOrNull.field.hidePolicy}]
                </span>
              </li>
              <li>Field Version: v{selectedFieldOrNull.fieldVersion}</li>
            </ul>

            <h4>Draft Field Atoms ({selectedFieldOrNull.field.atoms.length})</h4>
            <ul>
              {selectedFieldOrNull.field.atoms.map((atom) => (
                <li key={atom.atomId}>
                  <code>{atom.atomId.slice(0, 14)}</code>: {atom.text}{" "}
                  <span className="badge badge-muted">[{atom.hidePolicy}]</span>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="claim-metadata-heading">
            <h3 id="claim-metadata-heading">Claims, Support &amp; Internal Confidence</h3>
            {selectedFieldOrNull.claims.length === 0 ? (
              <p className="notice-box">No Claims bound to this field.</p>
            ) : (
              <ul>
                {selectedFieldOrNull.claims.map((claim) => (
                  <li key={claim.claimId} className="evidence-item">
                    <div>
                      <code>{claim.claimId}</code>{" "}
                      <span className="badge badge-muted">[{claim.claimClass}]</span>{" "}
                      <span
                        className={
                          claim.status === "SUPPORTED"
                            ? "badge badge-ok"
                            : claim.status === "SUPPORTED_WITH_QUALIFIER"
                              ? "badge badge-soft"
                              : "badge badge-hard"
                        }
                      >
                        [{claim.status}]
                      </span>
                    </div>
                    <div className="meta-list">
                      <span>Support State: {claim.supportState}</span>
                      <span>
                        Internal Confidence (not published):{" "}
                        {claim.internalConfidenceOrNull !== null
                          ? `${String(Math.round(claim.internalConfidenceOrNull * 100))}%`
                          : "N/A"}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {selectedFieldOrNull.conflicts.length > 0 ? (
              <div className="notice-box" role="region" aria-label="Field conflicts">
                <span className="badge badge-hard">[CONFLICTS]</span>{" "}
                {selectedFieldOrNull.conflicts.join(", ")}
              </div>
            ) : null}

            <h4>Evidence Links ({selectedFieldOrNull.evidenceLinks.length})</h4>
            {selectedFieldOrNull.evidenceLinks.length === 0 ? (
              <p>No evidence links bound.</p>
            ) : (
              <ul>
                {selectedFieldOrNull.evidenceLinks.map((link) => (
                  <li key={link.linkId}>
                    <span className="badge badge-muted">[{link.relationship}]</span>{" "}
                    <a
                      href={`/internal/editorial-reviews/${encodeURIComponent(review.reviewId)}?evidence=${encodeURIComponent(link.evidenceItemId)}&field=${encodeURIComponent(selectedFieldOrNull.field.fieldKey)}`}
                    >
                      <code>{link.evidenceItemId}</code>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="decision-history-heading">
            <h3 id="decision-history-heading">
              Effective Decision &amp; Immutable History (
              {selectedFieldOrNull.decisionHistory.length})
            </h3>
            {selectedFieldOrNull.effectiveDecisionOrNull === null ? (
              <p className="notice-box">
                <span className="badge badge-muted">[UNDECIDED]</span> No decision recorded yet.
              </p>
            ) : (
              <ol className="decision-history-list">
                {selectedFieldOrNull.decisionHistory.map((decision) => {
                  const isEffective =
                    decision.decisionId === selectedFieldOrNull.effectiveDecisionOrNull?.decisionId;
                  return (
                    <li key={decision.decisionId} className="decision-history-item">
                      <div>
                        <strong>#{decision.ordinal}</strong>{" "}
                        <span className={isEffective ? "badge badge-ok" : "badge badge-muted"}>
                          [{isEffective ? "EFFECTIVE" : "SUPERSEDED"}: {decision.decision}]
                        </span>{" "}
                        Reason: {decision.reasonCode}
                      </div>
                      <div className="meta-list">
                        <span>
                          Reviewer: <code>{decision.reviewerId}</code>
                        </span>
                        <span>At: {decision.decidedAt}</span>
                        {decision.supersedesDecisionIdOrNull !== null ? (
                          <span>
                            Supersedes: <code>{decision.supersedesDecisionIdOrNull}</code>
                          </span>
                        ) : null}
                      </div>
                      {decision.replacementOrNull !== null ? (
                        <div>
                          EditProgram atoms ({decision.replacementOrNull.selectedAtomIds.length}):{" "}
                          <code>{decision.replacementOrNull.selectedAtomIds.join(", ")}</code>
                          {decision.replacementOrNull.joinLiteralOrNull !== null
                            ? ` | Separator: ${JSON.stringify(decision.replacementOrNull.joinLiteralOrNull)}`
                            : ""}
                        </div>
                      ) : null}
                      {decision.noteOrNull !== null ? <p>Note: {decision.noteOrNull}</p> : null}
                    </li>
                  );
                })}
              </ol>
            )}
          </section>

          <section aria-labelledby="record-decision-heading">
            <h3 id="record-decision-heading">Record Field Decision</h3>
            <form
              method="post"
              action={`/internal/editorial-reviews/${encodeURIComponent(review.reviewId)}/fields/${encodeURIComponent(selectedFieldOrNull.field.fieldKey)}/decisions`}
              data-m06-command-form="RecordFieldDecision"
              data-csrf-token={csrfToken}
              data-field-key={selectedFieldOrNull.field.fieldKey}
            >
              <input type="hidden" name="csrfToken" value={csrfToken} />
              <input type="hidden" name="reviewId" value={review.reviewId} />
              <input type="hidden" name="fieldKey" value={selectedFieldOrNull.field.fieldKey} />
              <input type="hidden" name="expectedReviewVersion" value={review.recordVersion} />
              <input
                type="hidden"
                name="expectedDecisionSetVersion"
                value={review.decisionSetVersion}
              />
              <input
                type="hidden"
                name="expectedFieldVersion"
                value={selectedFieldOrNull.fieldVersion}
              />

              <fieldset>
                <legend>Field Decision (7 Closed Values)</legend>
                {M06_FIELD_DECISIONS.map((decisionCode) => {
                  const defaultChecked =
                    (selectedFieldOrNull.effectiveDecisionOrNull?.decision ?? "ACCEPT") ===
                    decisionCode;
                  const inputId = `decision-radio-${decisionCode}`;
                  return (
                    <label key={decisionCode} htmlFor={inputId} className="radio-option">
                      <input
                        id={inputId}
                        type="radio"
                        name="decision"
                        value={decisionCode}
                        defaultChecked={defaultChecked}
                        disabled={!selectedFieldOrNull.canDecide || !isReviewOpen}
                      />
                      <span>
                        <strong>[{decisionCode}]</strong> {DECISION_LABELS[decisionCode]}
                      </span>
                    </label>
                  );
                })}
              </fieldset>

              <fieldset>
                <legend>EditProgramV1 (Whole-Atom Selection, Order &amp; Trusted Separator)</legend>
                <p>
                  Used only when EDIT is selected. Required atoms cannot be omitted. No free-form
                  text rewriting is permitted.
                </p>
                {selectedFieldOrNull.field.atoms.map((atom, index) => {
                  const isRequired = atom.hidePolicy === "REQUIRED_NO_HIDE";
                  const checkboxId = `edit-atom-${atom.atomId}`;
                  const orderId = `edit-order-${atom.atomId}`;
                  const existingOrderIndex = effectiveEditProgram?.selectedAtomIds.indexOf(
                    atom.atomId,
                  );
                  const defaultOrder =
                    existingOrderIndex !== undefined && existingOrderIndex >= 0
                      ? existingOrderIndex + 1
                      : index + 1;

                  return (
                    <div key={atom.atomId} className="checkbox-option">
                      <input
                        id={checkboxId}
                        type="checkbox"
                        name="selectedAtomIds"
                        value={atom.atomId}
                        defaultChecked={isRequired || selectedAtomSet.has(atom.atomId)}
                        disabled={isRequired || !selectedFieldOrNull.canDecide || !isReviewOpen}
                        data-required-atom={isRequired ? "true" : "false"}
                      />
                      {isRequired ? (
                        <input type="hidden" name="requiredAtomIds" value={atom.atomId} />
                      ) : null}
                      <label htmlFor={checkboxId}>
                        <span className={isRequired ? "badge badge-hard" : "badge badge-muted"}>
                          [{atom.hidePolicy}]
                        </span>{" "}
                        {atom.text}
                      </label>
                      <label htmlFor={orderId}>
                        Order
                        <input
                          id={orderId}
                          className="order-input"
                          type="number"
                          name={`atomOrder:${atom.atomId}`}
                          min={1}
                          max={selectedFieldOrNull.field.atoms.length}
                          defaultValue={defaultOrder}
                          disabled={!selectedFieldOrNull.canDecide || !isReviewOpen}
                        />
                      </label>
                    </div>
                  );
                })}

                <label htmlFor="edit-join-literal">
                  Separator (for 2+ selected atoms)
                  <select
                    id="edit-join-literal"
                    name="joinLiteralOrNull"
                    defaultValue={effectiveEditProgram?.joinLiteralOrNull ?? ", "}
                    disabled={!selectedFieldOrNull.canDecide || !isReviewOpen}
                  >
                    {M06_EDIT_JOIN_LITERALS.map((literal) => (
                      <option key={literal} value={literal}>
                        {JOIN_LITERAL_LABELS[literal]}
                      </option>
                    ))}
                  </select>
                </label>
              </fieldset>

              <label htmlFor="decision-reason-code">
                Reason Code
                <select
                  id="decision-reason-code"
                  name="reasonCode"
                  defaultValue={
                    selectedFieldOrNull.effectiveDecisionOrNull?.reasonCode ?? "SOURCE_CONFIRMED"
                  }
                  disabled={!selectedFieldOrNull.canDecide || !isReviewOpen}
                >
                  {M06_REASON_CODES.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </label>

              <label htmlFor="decision-note">
                Internal Note (optional, max 2,000 UTF-8 bytes; no secrets, contact info, HTML, or
                URLs)
                <textarea
                  id="decision-note"
                  name="noteOrNull"
                  rows={3}
                  maxLength={2000}
                  disabled={!selectedFieldOrNull.canDecide || !isReviewOpen}
                />
              </label>

              <div className="action-group">
                <button type="submit" disabled={!selectedFieldOrNull.canDecide || !isReviewOpen}>
                  Record Field Decision
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      <section aria-labelledby="reviewer-notes-heading">
        <h3 id="reviewer-notes-heading">Internal Reviewer Notes ({notes.length})</h3>
        {notes.length === 0 ? (
          <p>No reviewer notes recorded.</p>
        ) : (
          <ul className="notes-list">
            {notes.map((note) => (
              <li key={note.noteId} className="note-item">
                <div className="meta-list">
                  <span>
                    Author: <code>{note.authorPrincipalId}</code>
                  </span>
                  <span>At: {note.createdAt}</span>
                  {note.scopeFieldKeyOrNull !== null ? (
                    <span>
                      Field: <code>{note.scopeFieldKeyOrNull}</code>
                    </span>
                  ) : null}
                  {note.scopeBlockerIdOrNull !== null ? (
                    <span>
                      Blocker: <code>{note.scopeBlockerIdOrNull}</code>
                    </span>
                  ) : null}
                </div>
                <p>{note.body}</p>
              </li>
            ))}
          </ul>
        )}

        <form
          method="post"
          action={`/internal/editorial-reviews/${encodeURIComponent(review.reviewId)}/notes`}
          data-m06-command-form="AddReviewerNote"
          data-csrf-token={csrfToken}
        >
          <input type="hidden" name="csrfToken" value={csrfToken} />
          <input type="hidden" name="reviewId" value={review.reviewId} />
          <input type="hidden" name="expectedReviewVersion" value={review.recordVersion} />
          <input type="hidden" name="expectedNoteSetVersion" value={noteSetVersion} />
          <input
            type="hidden"
            name="scopeFieldKeyOrNull"
            value={selectedFieldOrNull?.field.fieldKey ?? ""}
          />

          <label htmlFor="reviewer-note-body">
            Add Internal Note (non-authoritative; never published)
            <textarea
              id="reviewer-note-body"
              name="body"
              rows={3}
              required
              maxLength={2000}
              disabled={!viewModel.canAddNote || (!isReviewOpen && !isReviewReady)}
            />
          </label>
          <button
            type="submit"
            className="btn-secondary"
            disabled={!viewModel.canAddNote || (!isReviewOpen && !isReviewReady)}
          >
            Add Reviewer Note
          </button>
        </form>
      </section>

      <section aria-labelledby="review-workflow-actions-heading">
        <h3 id="review-workflow-actions-heading">Review Workflow Actions</h3>

        <form
          method="post"
          action={`/internal/editorial-reviews/${encodeURIComponent(review.reviewId)}/evaluate`}
          data-m06-command-form="EvaluateReview"
          data-csrf-token={csrfToken}
        >
          <input type="hidden" name="csrfToken" value={csrfToken} />
          <input type="hidden" name="reviewId" value={review.reviewId} />
          <input type="hidden" name="expectedReviewVersion" value={review.recordVersion} />
          <input
            type="hidden"
            name="expectedDecisionSetVersion"
            value={review.decisionSetVersion}
          />
          <input type="hidden" name="expectedBlockerSetVersion" value={review.blockerSetVersion} />
          <input type="hidden" name="expectedOverrideSetVersion" value={overrideSetVersion} />
          <div className="action-group">
            <button type="submit" disabled={!viewModel.canEvaluate || !isReviewOpen}>
              Evaluate Review Readiness
            </button>
          </div>
        </form>

        {openSoftBlockers.length > 0 ? (
          <div aria-labelledby="soft-blocker-override-heading">
            <h4 id="soft-blocker-override-heading">
              Soft Blocker Overrides ({openSoftBlockers.length} open)
            </h4>
            {openSoftBlockers.map((blocker) => {
              const delegationId =
                viewModel.availableDelegations.overrideDelegationByBlockerCode[
                  blocker.blockerCode
                ] ?? "";
              const canSubmitOverride =
                viewModel.canOverrideSoftBlocker &&
                viewModel.mfaFresh &&
                (isReviewOpen || isReviewReady) &&
                blocker.overrideOrNull === null;
              return (
                <form
                  key={blocker.blockerRecordId}
                  method="post"
                  action={`/internal/editorial-reviews/${encodeURIComponent(review.reviewId)}/blockers/${encodeURIComponent(blocker.blockerRecordId)}/override`}
                  data-m06-command-form="OverrideSoftBlocker"
                  data-csrf-token={csrfToken}
                >
                  <fieldset>
                    <legend>
                      Override Soft Blocker: {blocker.blockerCode} (Occurrence #
                      {blocker.occurrenceOrdinal})
                    </legend>
                    <input type="hidden" name="csrfToken" value={csrfToken} />
                    <input type="hidden" name="reviewId" value={review.reviewId} />
                    <input type="hidden" name="blockerRecordId" value={blocker.blockerRecordId} />
                    <input type="hidden" name="blockerOccurrenceId" value={blocker.occurrenceId} />
                    <input
                      type="hidden"
                      name="expectedOpenBlockerRecordFingerprint"
                      value={blocker.recordFingerprint}
                    />
                    <input type="hidden" name="blockerCode" value={blocker.blockerCode} />
                    <input type="hidden" name="delegationIdOrNull" value={delegationId} />
                    <input
                      type="hidden"
                      name="expectedReviewVersion"
                      value={review.recordVersion}
                    />
                    <input
                      type="hidden"
                      name="expectedBlockerSetVersion"
                      value={review.blockerSetVersion}
                    />
                    <input
                      type="hidden"
                      name="expectedOverrideSetVersion"
                      value={overrideSetVersion}
                    />

                    <label htmlFor={`override-reason-${blocker.blockerRecordId}`}>
                      Override Reason Code
                      <select
                        id={`override-reason-${blocker.blockerRecordId}`}
                        name="reasonCode"
                        defaultValue="OUT_OF_SCOPE_REMOVED"
                        disabled={!canSubmitOverride}
                      >
                        {M06_REASON_CODES.map((code) => (
                          <option key={code} value={code}>
                            {code}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label htmlFor={`override-note-${blocker.blockerRecordId}`}>
                      Internal Override Explanation (1–500 scalars)
                      <textarea
                        id={`override-note-${blocker.blockerRecordId}`}
                        name="note"
                        rows={2}
                        required
                        maxLength={500}
                        disabled={!canSubmitOverride}
                      />
                    </label>

                    <label htmlFor={`override-visible-${blocker.blockerRecordId}`}>
                      Visible Publication Note (1–300 scalars; included in approved snapshot)
                      <textarea
                        id={`override-visible-${blocker.blockerRecordId}`}
                        name="visiblePublicationNote"
                        rows={2}
                        required
                        maxLength={300}
                        disabled={!canSubmitOverride}
                      />
                    </label>

                    <button type="submit" disabled={!canSubmitOverride}>
                      Record Soft Blocker Override
                    </button>
                  </fieldset>
                </form>
              );
            })}
          </div>
        ) : null}

        <form
          method="post"
          action={`/internal/editorial-reviews/${encodeURIComponent(review.reviewId)}/reject`}
          data-m06-command-form="RejectReview"
          data-csrf-token={csrfToken}
        >
          <fieldset>
            <legend>Reject Review (Terminal)</legend>
            <input type="hidden" name="csrfToken" value={csrfToken} />
            <input type="hidden" name="reviewId" value={review.reviewId} />
            <input type="hidden" name="expectedReviewVersion" value={review.recordVersion} />

            <label htmlFor="reject-reason-code">
              Rejection Reason Code
              <select
                id="reject-reason-code"
                name="reasonCode"
                defaultValue="REVIEW_REJECTED"
                disabled={!canSubmitReject}
              >
                {M06_REASON_CODES.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </label>

            <label htmlFor="reject-note">
              Rejection Note (optional)
              <textarea
                id="reject-note"
                name="noteOrNull"
                rows={2}
                maxLength={2000}
                disabled={!canSubmitReject}
              />
            </label>

            <button type="submit" className="btn-danger" disabled={!canSubmitReject}>
              Reject Review
            </button>
          </fieldset>
        </form>

        <form
          method="post"
          action={`/internal/editorial-reviews/${encodeURIComponent(review.reviewId)}/approve`}
          data-m06-command-form="ApproveInternalPublication"
          data-csrf-token={csrfToken}
        >
          <fieldset>
            <legend>Approve Internal Publication (Two-Person SoD &amp; MFA Required)</legend>
            <input type="hidden" name="csrfToken" value={csrfToken} />
            <input type="hidden" name="reviewId" value={review.reviewId} />
            <input type="hidden" name="expectedReviewVersion" value={review.recordVersion} />
            <input
              type="hidden"
              name="expectedDecisionSetVersion"
              value={review.decisionSetVersion}
            />
            <input
              type="hidden"
              name="expectedBlockerSetVersion"
              value={review.blockerSetVersion}
            />
            <input type="hidden" name="expectedOverrideSetVersion" value={overrideSetVersion} />
            <input type="hidden" name="expectedPointerVersion" value={pointerVersion} />
            <input
              type="hidden"
              name="delegationIdOrNull"
              value={viewModel.availableDelegations.approvalDelegationIdOrNull ?? ""}
            />

            {viewModel.actorHasPriorMaterialDecisionOrOverride ? (
              <p className="notice-box">
                <span className="badge badge-soft">[SEPARATION OF DUTIES]</span> You recorded a
                material decision or blocker override on this review. A second authorized principal
                must approve.
              </p>
            ) : null}

            <button type="submit" disabled={!canSubmitApprove}>
              Approve Internal Publication
            </button>
          </fieldset>
        </form>
      </section>
    </section>
  );
}
