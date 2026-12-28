import type { ReactNode } from "react";

import { M05_SECTION_KEYS } from "@ai-ark/contracts";

import {
  formatFingerprintPrefix,
  M06_SECTION_LABELS,
  toSectionDomId,
  type ApprovedPreviewViewModelV1,
} from "./view-models.js";

export interface ApprovedPreviewPaneProps {
  readonly viewModel: ApprovedPreviewViewModelV1;
}

/**
 * Separate immutable Internal Approved Preview rendered strictly from
 * PublicationSnapshotV1 (approvedContent + publicProvenanceSummary +
 * visiblePublicationNotes). Displays NO draft banner, NO hidden atoms,
 * NO internal reviewer notes, and NO confidence scores.
 */
export function ApprovedPreviewPane({ viewModel }: ApprovedPreviewPaneProps): ReactNode {
  return (
    <section
      id="preview-pane"
      className="editorial-pane"
      aria-labelledby="preview-pane-heading"
      data-preview-mode="INTERNAL_APPROVED_SNAPSHOT"
      tabIndex={-1}
    >
      <div
        className="banner-internal-approved"
        role="region"
        aria-label="Internal approved publication status"
        data-m06-approved-banner="true"
      >
        <span className="badge badge-ok">[{viewModel.statusBadge}]</span> {viewModel.noticeText}
      </div>

      <h2 id="preview-pane-heading">Internal Approved Preview</h2>

      <ul className="meta-list">
        <li>
          Snapshot: <code>{formatFingerprintPrefix(viewModel.publicationSnapshotId, 20)}</code>
        </li>
        <li>
          Replacement: <strong>{viewModel.replacementKind}</strong>
        </li>
        <li>
          Source Revision: <code>{viewModel.sourceRevision}</code>
        </li>
        <li>
          Content SHA-256: <code>{formatFingerprintPrefix(viewModel.contentFingerprint, 16)}</code>
        </li>
        {viewModel.provenanceFingerprint !== null ? (
          <li>
            Provenance SHA-256:{" "}
            <code>{formatFingerprintPrefix(viewModel.provenanceFingerprint, 16)}</code>
          </li>
        ) : null}
        <li>
          {viewModel.approvedByPrincipalId !== null ? (
            <>
              Approved By: <code>{viewModel.approvedByPrincipalId}</code> at {viewModel.approvedAt}
            </>
          ) : (
            <>Approved At: {viewModel.approvedAt}</>
          )}
        </li>
        {viewModel.predecessorPublicationSnapshotIdOrNull !== null ? (
          <li>
            Predecessor Snapshot:{" "}
            <code>
              {formatFingerprintPrefix(viewModel.predecessorPublicationSnapshotIdOrNull, 20)}
            </code>
          </li>
        ) : null}
      </ul>

      {viewModel.visiblePublicationNotes.length > 0 ? (
        <section
          aria-labelledby="visible-publication-notes-heading"
          className="notice-box"
          data-m06-visible-publication-notes="true"
        >
          <h3 id="visible-publication-notes-heading">
            Visible Publication Notes ({viewModel.visiblePublicationNotes.length})
          </h3>
          <ul>
            {viewModel.visiblePublicationNotes.map((entry, index) => (
              <li key={`${entry.blockerCode}-${String(index)}`}>
                <span className="badge badge-soft">[{entry.blockerCode}]</span> {entry.note}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <nav className="section-nav" aria-label="Approved sections">
        <strong>Approved Sections (14)</strong>
        <ul>
          {M05_SECTION_KEYS.map((sectionKey) => (
            <li key={sectionKey}>
              <a href={`#${toSectionDomId(sectionKey, "approved")}`}>
                {M06_SECTION_LABELS[sectionKey]}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <div>
        {viewModel.sections.map((section) => (
          <article
            key={section.key}
            id={toSectionDomId(section.key, "approved")}
            aria-labelledby={`${toSectionDomId(section.key, "approved")}-heading`}
          >
            <h3 id={`${toSectionDomId(section.key, "approved")}-heading`}>
              {M06_SECTION_LABELS[section.key]}{" "}
              <span className="badge badge-muted">[{section.state}]</span>
            </h3>

            {section.items.length === 0 ? (
              <p className="notice-box">Not provided in approved snapshot.</p>
            ) : (
              <ul>
                {section.items.map((item) => (
                  <li key={`${item.fieldKey}::${item.atomId}`} className="field-card">
                    <div>
                      <span>{item.text}</span>
                      {item.separatorAfterOrNull !== null ? (
                        <span aria-hidden="true">{item.separatorAfterOrNull}</span>
                      ) : null}
                    </div>
                    <div className="meta-list">
                      <span className="badge badge-muted">[{item.displayClass}]</span>
                      {item.provenance !== null ? (
                        <span className="badge badge-muted">
                          [{item.provenance.interpretationClass}]
                        </span>
                      ) : null}
                      {item.qualifierCodes.length > 0 ? (
                        <span>Qualifiers: {item.qualifierCodes.join(", ")}</span>
                      ) : null}
                      {item.provenance !== null && item.provenance.claimIds.length > 0 ? (
                        <span>Claims: {item.provenance.claimIds.length}</span>
                      ) : null}
                      {item.provenance !== null && item.provenance.evidenceItemIds.length > 0 ? (
                        <span>Evidence items: {item.provenance.evidenceItemIds.length}</span>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
