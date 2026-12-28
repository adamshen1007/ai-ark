import type { ReactNode } from "react";

import { M05_SECTION_KEYS } from "@ai-ark/contracts";

import {
  formatFingerprintPrefix,
  M06_SECTION_LABELS,
  toFieldDomId,
  toSectionDomId,
  type DraftPreviewViewModelV1,
} from "./view-models.js";

export interface DraftPreviewPaneProps {
  readonly viewModel: DraftPreviewViewModelV1;
}

export function DraftPreviewPane({ viewModel }: DraftPreviewPaneProps): ReactNode {
  const { review, sections, blockers, selectedFieldKeyOrNull } = viewModel;
  const hardBlockers = blockers.filter((blocker) => blocker.severity === "HARD");
  const softBlockers = blockers.filter((blocker) => blocker.severity === "SOFT");

  return (
    <section
      id="preview-pane"
      className="editorial-pane"
      aria-labelledby="preview-pane-heading"
      data-preview-mode="UNAPPROVED_DRAFT"
      tabIndex={-1}
    >
      <div
        className="banner-unapproved-draft"
        role="region"
        aria-label="Draft status notice"
        data-m06-unapproved-banner="true"
      >
        [UNAPPROVED DRAFT] {viewModel.bannerText}
      </div>

      <h2 id="preview-pane-heading">Draft Preview (14 Sections)</h2>

      <ul className="meta-list">
        <li>
          Review State: <strong>{review.state}</strong>
        </li>
        <li>
          Generation Mode: <strong>{viewModel.draftMode}</strong>
        </li>
        <li>
          Draft Revision: <code>{formatFingerprintPrefix(review.draftRevisionId, 16)}</code>
        </li>
        <li>
          Source Revision: <code>{review.sourceRevision}</code>
        </li>
        <li>
          Versions: review v{review.recordVersion} / decisions v{review.decisionSetVersion} /
          blockers v{review.blockerSetVersion} / pointer v{viewModel.pointerVersion}
        </li>
      </ul>

      <section aria-labelledby="blocker-summary-heading">
        <h3 id="blocker-summary-heading">
          Blocker Summary (Hard Open: {viewModel.hardOpenCount}, Soft Unoverridden:{" "}
          {viewModel.softOpenUnoverriddenCount}, Soft Overridden:{" "}
          {viewModel.softOpenOverriddenCount})
        </h3>
        {blockers.length === 0 ? (
          <p className="notice-box">
            <span className="badge badge-ok">[NO OPEN BLOCKERS]</span> No blockers recorded for this
            review.
          </p>
        ) : (
          <div>
            {hardBlockers.length > 0 ? (
              <div>
                <h4>Hard Blockers — Non-Overridable ({hardBlockers.length})</h4>
                <ul className="blocker-list">
                  {hardBlockers.map((blocker) => (
                    <li
                      key={blocker.blockerRecordId}
                      className="blocker-item"
                      data-blocker-severity="HARD"
                      data-blocker-state={blocker.state}
                    >
                      <span
                        className={blocker.state === "OPEN" ? "badge badge-hard" : "badge badge-ok"}
                      >
                        [HARD — {blocker.state}]
                      </span>{" "}
                      <strong>{blocker.blockerCode}</strong> ({blocker.subjectKey}) — Occurrence #
                      {blocker.occurrenceOrdinal}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {softBlockers.length > 0 ? (
              <div>
                <h4>Soft Blockers — Overridable With Visible Note ({softBlockers.length})</h4>
                <ul className="blocker-list">
                  {softBlockers.map((blocker) => (
                    <li
                      key={blocker.blockerRecordId}
                      className="blocker-item"
                      data-blocker-severity="SOFT"
                      data-blocker-state={blocker.state}
                    >
                      <span
                        className={blocker.state === "OPEN" ? "badge badge-soft" : "badge badge-ok"}
                      >
                        [SOFT — {blocker.state}]
                      </span>{" "}
                      <strong>{blocker.blockerCode}</strong> ({blocker.subjectKey}) — Occurrence #
                      {blocker.occurrenceOrdinal}
                      {blocker.overrideOrNull !== null ? (
                        <div className="notice-box">
                          <span className="badge badge-ok">[OVERRIDDEN]</span> Reason:{" "}
                          {blocker.overrideOrNull.reasonCode} — Visible Publication Note:{" "}
                          {blocker.overrideOrNull.visiblePublicationNote} (by{" "}
                          <code>{blocker.overrideOrNull.authorizedByPrincipalId}</code>)
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        )}
      </section>

      <nav className="section-nav" aria-label="Draft sections">
        <strong>Section Landmarks (14)</strong>
        <ul>
          {M05_SECTION_KEYS.map((sectionKey) => (
            <li key={sectionKey}>
              <a href={`#${toSectionDomId(sectionKey, "draft")}`}>
                {M06_SECTION_LABELS[sectionKey]}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <div data-m06-keyboard-list="draft-fields">
        {sections.map((section) => (
          <article
            key={section.key}
            id={toSectionDomId(section.key, "draft")}
            aria-labelledby={`${toSectionDomId(section.key, "draft")}-heading`}
          >
            <h3 id={`${toSectionDomId(section.key, "draft")}-heading`}>
              {M06_SECTION_LABELS[section.key]}{" "}
              <span className="badge badge-muted">[{section.state}]</span>
            </h3>

            {section.omittedItemCount > 0 ? (
              <p className="meta-list">Omitted draft items: {section.omittedItemCount}</p>
            ) : null}

            {section.fields.length === 0 && section.syntheticProvenanceItemOrNull === null ? (
              <p className="notice-box">No items present in this section.</p>
            ) : null}

            {section.fields.map((fieldVm) => {
              const isSelected = fieldVm.field.fieldKey === selectedFieldKeyOrNull;
              const decisionLabel =
                fieldVm.effectiveDecisionOrNull !== null
                  ? fieldVm.effectiveDecisionOrNull.decision
                  : "UNDECIDED";
              const decisionBadgeClass =
                decisionLabel === "ACCEPT" || decisionLabel === "EDIT"
                  ? "badge badge-ok"
                  : decisionLabel === "UNDECIDED"
                    ? "badge badge-muted"
                    : "badge badge-soft";

              return (
                <div
                  key={fieldVm.field.fieldKey}
                  id={toFieldDomId(fieldVm.field.fieldKey)}
                  className="field-card"
                  data-field-key={fieldVm.field.fieldKey}
                  data-selected={isSelected ? "true" : "false"}
                  tabIndex={-1}
                >
                  <div className="meta-list">
                    <a
                      href={`/internal/editorial-reviews/${encodeURIComponent(review.reviewId)}?field=${encodeURIComponent(fieldVm.field.fieldKey)}`}
                      aria-current={isSelected ? "true" : undefined}
                      data-m06-select-field={fieldVm.field.fieldKey}
                    >
                      <strong>{fieldVm.field.sourceFieldKey}</strong> (
                      <code>{fieldVm.field.fieldKey}</code>)
                    </a>
                    <span className="badge badge-muted">[{fieldVm.field.fieldClass}]</span>
                    <span
                      className={
                        fieldVm.field.hidePolicy === "REQUIRED_NO_HIDE"
                          ? "badge badge-hard"
                          : "badge badge-muted"
                      }
                    >
                      [{fieldVm.field.hidePolicy}]
                    </span>
                    <span className={decisionBadgeClass}>[DECISION: {decisionLabel}]</span>
                  </div>

                  <ul>
                    {fieldVm.field.atoms.map((atom) => (
                      <li key={atom.atomId}>
                        <span>{atom.text}</span>{" "}
                        <span className="badge badge-muted">[{atom.displayClass}]</span>{" "}
                        <span className="badge badge-muted">[{atom.hidePolicy}]</span>
                        {atom.qualifierCodes.length > 0 ? (
                          <span> Qualifiers: {atom.qualifierCodes.join(", ")}</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}

            {section.syntheticProvenanceItemOrNull !== null ? (
              <div
                className="field-card"
                data-presentation-only="true"
                aria-label="Immutable system provenance metadata"
              >
                <div className="meta-list">
                  <span className="badge badge-muted">[PRESENTATION_OR_PROVENANCE]</span>
                  <span className="badge badge-hard">[REQUIRED_NO_HIDE]</span>
                  <span>Immutable system provenance (not a decision target)</span>
                </div>
                <p>{section.syntheticProvenanceItemOrNull.text}</p>
              </div>
            ) : null}
          </article>
        ))}
      </div>
    </section>
  );
}
