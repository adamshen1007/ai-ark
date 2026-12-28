import type { ReactNode } from "react";

import {
  formatFingerprintPrefix,
  sanitizeMetadataDisplayText,
  type SourcePaneViewModelV1,
  type UiSourceDocumentViewV1,
} from "./view-models.js";

export interface SourcePaneProps {
  readonly viewModel: SourcePaneViewModelV1;
}

function renderPlainTextLines(text: string): ReactNode {
  const lines = text.split("\n");
  return (
    <pre
      className="source-code-viewer"
      data-m06-source-viewer="plain-text"
      aria-label="Retained plain-text source content"
      tabIndex={0}
    >
      {lines.map((line, index) => (
        <span className="source-line" key={String(index)}>
          <span className="source-line-number" aria-hidden="true">
            {index + 1}
          </span>
          {line}
          {index < lines.length - 1 ? "\n" : ""}
        </span>
      ))}
    </pre>
  );
}

function renderDocumentBody(
  viewModel: SourcePaneViewModelV1,
  documentView: UiSourceDocumentViewV1,
): ReactNode {
  switch (documentView.kind) {
    case "NONE_SELECTED":
      return (
        <p className="notice-box">
          Select a retained source file or EvidenceItem from the list to inspect verified metadata
          or plain-text excerpts.
        </p>
      );

    case "DOCUMENT_TEXT": {
      const nextUrl =
        documentView.nextCursorOrNull !== null
          ? `/internal/editorial-reviews/${encodeURIComponent(viewModel.reviewId)}/source-documents/${encodeURIComponent(documentView.documentId)}?cursor=${encodeURIComponent(documentView.nextCursorOrNull)}`
          : null;
      return (
        <div>
          <ul className="meta-list">
            <li>
              Document: <code>{documentView.documentId}</code>
            </li>
            <li>
              SHA-256: <code>{formatFingerprintPrefix(documentView.contentFingerprint, 16)}</code>
            </li>
            <li>
              Bytes: {documentView.startByte}–{documentView.endByte} / {documentView.totalBytes}
            </li>
            <li>Lines: {documentView.lineCount}</li>
            <li>
              <span className="badge badge-ok">[PLAIN TEXT]</span>
            </li>
          </ul>
          {renderPlainTextLines(documentView.text)}
          {nextUrl !== null && documentView.nextCursorOrNull !== null ? (
            <div className="action-group">
              <a
                className="btn btn-secondary"
                href={nextUrl}
                data-m06-source-paginate="true"
                data-source-cursor={documentView.nextCursorOrNull}
              >
                Load Next Window (Signed Cursor)
              </a>
            </div>
          ) : null}
        </div>
      );
    }

    case "EVIDENCE_TEXT": {
      const nextUrl =
        documentView.nextCursorOrNull !== null
          ? `/internal/editorial-reviews/${encodeURIComponent(viewModel.reviewId)}/evidence/${encodeURIComponent(documentView.evidenceItemId)}?cursor=${encodeURIComponent(documentView.nextCursorOrNull)}`
          : null;
      return (
        <div>
          <ul className="meta-list">
            <li>
              EvidenceItem: <code>{documentView.evidenceItemId}</code>
            </li>
            <li>Type: {documentView.evidenceType}</li>
            <li>Locator: {documentView.locatorTypeOrRedacted}</li>
            <li>
              SHA-256: <code>{formatFingerprintPrefix(documentView.contentFingerprint, 16)}</code>
            </li>
            <li>
              Bytes: {documentView.startByte}–{documentView.endByte} ({documentView.lineCount}{" "}
              lines)
            </li>
            <li>
              <span
                className={
                  documentView.visibility === "RESTRICTED_TECHNICAL_TEXT"
                    ? "badge badge-soft"
                    : "badge badge-ok"
                }
              >
                {documentView.visibility === "RESTRICTED_TECHNICAL_TEXT"
                  ? "[RESTRICTED TECHNICAL — AUDITED]"
                  : "[ORDINARY INTERNAL EVIDENCE]"}
              </span>
            </li>
          </ul>
          {renderPlainTextLines(documentView.text)}
          {nextUrl !== null && documentView.nextCursorOrNull !== null ? (
            <div className="action-group">
              <a
                className="btn btn-secondary"
                href={nextUrl}
                data-m06-source-paginate="true"
                data-source-cursor={documentView.nextCursorOrNull}
              >
                Load Next Excerpt Window (Signed Cursor)
              </a>
            </div>
          ) : null}
        </div>
      );
    }

    case "SUMMARY_ONLY":
      return (
        <div className="notice-box" role="status">
          <p>
            <span className="badge badge-muted">[SUMMARY ONLY]</span> Source text is not granted for
            your current capability.
          </p>
          <ul className="meta-list">
            <li>
              EvidenceItem: <code>{documentView.evidenceItemId}</code>
            </li>
            <li>Type: {documentView.evidenceType}</li>
            <li>Locator: {documentView.locatorTypeOrRedacted}</li>
            <li>Visibility: {documentView.visibilityState}</li>
            <li>
              SHA-256: <code>{formatFingerprintPrefix(documentView.contentFingerprint, 16)}</code>
            </li>
          </ul>
        </div>
      );

    case "REDACTED_RESTRICTED_TECHNICAL":
      return (
        <div className="notice-box" role="status" data-source-state="REDACTED_RESTRICTED_TECHNICAL">
          <p>
            <span className="badge badge-soft">[RESTRICTED TECHNICAL — REDACTED]</span> Non-secret
            restricted technical evidence for <code>{documentView.targetId}</code> is redacted by
            default.
          </p>
          {documentView.canRequestRestrictedEvidence && documentView.requestPathOrNull !== null ? (
            <div className="action-group">
              <a
                className="btn"
                href={documentView.requestPathOrNull}
                data-m06-restricted-request="true"
              >
                Request Audited Restricted Technical Excerpt
              </a>
            </div>
          ) : (
            <p>
              Restricted technical evidence access requires Technical Reviewer (assigned resource)
              or Admin capability.
            </p>
          )}
        </div>
      );

    case "WITHHELD":
      return (
        <div className="notice-box" role="status" data-source-state="WITHHELD">
          <p>
            <span className="badge badge-hard">[WITHHELD]</span> Content for{" "}
            <code>{documentView.targetId}</code> is permanently withheld across all roles (secret,
            credential, token, private key, or personal contact class). Locator and raw bytes are
            omitted.
          </p>
        </div>
      );

    case "SOURCE_BYTES_UNAVAILABLE":
      return (
        <div className="notice-box" role="alert" data-source-state="SOURCE_BYTES_UNAVAILABLE">
          <p>
            <span className="badge badge-hard">[SOURCE_BYTES_UNAVAILABLE]</span> Retained object
            bytes for <code>{documentView.targetId}</code> could not be located or failed SHA-256
            fingerprint verification. Material claims depending on these bytes remain blocked from
            approval.
          </p>
        </div>
      );

    case "UNAVAILABLE_STATE":
      return (
        <div className="notice-box" role="status" data-source-state={documentView.reason}>
          <p>
            <span className="badge badge-muted">[{documentView.reason}]</span> Source content cannot
            be displayed ({documentView.reason}).
          </p>
        </div>
      );
  }
}

export function SourcePane({ viewModel }: SourcePaneProps): ReactNode {
  return (
    <section
      id="source-pane"
      className="editorial-pane"
      aria-labelledby="source-pane-heading"
      tabIndex={-1}
    >
      <h2 id="source-pane-heading">Source &amp; Retained Evidence</h2>

      <ul className="meta-list">
        <li>
          Snapshot: <code>{viewModel.sourceSnapshotId}</code>
        </li>
        <li>
          Source Revision: <code>{viewModel.sourceRevision}</code>
        </li>
      </ul>

      {viewModel.acquisitionWarnings.length > 0 ? (
        <div className="notice-box" role="region" aria-label="Acquisition and safety warnings">
          <strong>Acquisition &amp; Safety Warnings:</strong>
          <ul>
            {viewModel.acquisitionWarnings.map((warning, index) => (
              <li key={`${warning}-${String(index)}`}>
                <span className="badge badge-soft">[WARNING]</span>{" "}
                {sanitizeMetadataDisplayText(warning)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <nav aria-label="Retained source files">
        <h3>Retained M01 Source Tree ({viewModel.entries.length})</h3>
        {viewModel.entries.length === 0 ? (
          <p>No retained source entries listed for this snapshot.</p>
        ) : (
          <ul className="source-tree-list" data-m06-keyboard-list="source-tree">
            {viewModel.entries.map((entry) => {
              const isSelected =
                entry.sourceDocumentIdOrNull !== null &&
                entry.sourceDocumentIdOrNull === viewModel.selectedDocumentIdOrNull;
              const isWithheld = entry.disposition === "WITHHELD_METADATA_ONLY";
              const safePath = isWithheld
                ? "[WITHHELD]"
                : sanitizeMetadataDisplayText(entry.normalizedPathOrRedacted);
              const badgeClass = isWithheld
                ? "badge badge-hard"
                : entry.readable
                  ? "badge badge-ok"
                  : "badge badge-muted";

              return (
                <li
                  key={entry.sourceEntryId}
                  className="source-tree-item"
                  data-disposition={entry.disposition}
                >
                  <div>
                    <span className={badgeClass}>[{entry.disposition}]</span>{" "}
                    {entry.readable &&
                    entry.sourceDocumentIdOrNull !== null &&
                    viewModel.canReadSourceText ? (
                      <a
                        href={`/internal/editorial-reviews/${encodeURIComponent(viewModel.reviewId)}?doc=${encodeURIComponent(entry.sourceDocumentIdOrNull)}`}
                        aria-current={isSelected ? "true" : undefined}
                      >
                        {safePath}
                      </a>
                    ) : (
                      <span>{safePath}</span>
                    )}
                  </div>
                  <div className="meta-list">
                    <span>{entry.byteLength} bytes</span>
                    {entry.contentFingerprintOrNull !== null ? (
                      <span>
                        sha256:{" "}
                        <code>{formatFingerprintPrefix(entry.contentFingerprintOrNull)}</code>
                      </span>
                    ) : null}
                    {entry.redacted ? <span className="badge badge-soft">[REDACTED]</span> : null}
                  </div>
                  {entry.warnings.length > 0 ? (
                    <div>
                      {entry.warnings.map((warning, warningIdx) => (
                        <span
                          className="badge badge-soft"
                          key={`${entry.sourceEntryId}-warn-${String(warningIdx)}`}
                        >
                          [WARN: {sanitizeMetadataDisplayText(warning)}]
                        </span>
                      ))}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </nav>

      <div aria-labelledby="source-viewer-heading">
        <h3 id="source-viewer-heading">Plain-Text Source Viewer</h3>
        {renderDocumentBody(viewModel, viewModel.documentView)}
      </div>

      <div aria-labelledby="source-evidence-items-heading">
        <h3 id="source-evidence-items-heading">
          EvidenceItem Metadata ({viewModel.evidenceItems.length})
        </h3>
        {viewModel.evidenceItems.length === 0 ? (
          <p>No EvidenceItems available for this view.</p>
        ) : (
          <ul className="evidence-list">
            {viewModel.evidenceItems.map((item) => {
              const isSelected = item.evidenceItemId === viewModel.selectedEvidenceItemIdOrNull;
              const visibilityBadgeClass =
                item.visibilityState === "WITHHELD" || item.visibilityState === "UNAVAILABLE"
                  ? "badge badge-hard"
                  : item.visibilityState === "RESTRICTED_TECHNICAL"
                    ? "badge badge-soft"
                    : "badge badge-ok";
              return (
                <li key={item.evidenceItemId} className="evidence-item">
                  <div>
                    <span className={visibilityBadgeClass}>[{item.visibilityState}]</span>{" "}
                    <a
                      href={`/internal/editorial-reviews/${encodeURIComponent(viewModel.reviewId)}?evidence=${encodeURIComponent(item.evidenceItemId)}`}
                      aria-current={isSelected ? "true" : undefined}
                    >
                      <code>{item.evidenceItemId}</code>
                    </a>
                  </div>
                  <div className="meta-list">
                    <span>Type: {item.evidenceType}</span>
                    <span>
                      Locator:{" "}
                      {item.visibilityState === "WITHHELD"
                        ? "[WITHHELD]"
                        : sanitizeMetadataDisplayText(item.locatorTypeOrRedacted)}
                    </span>
                    <span>
                      SHA-256: <code>{formatFingerprintPrefix(item.contentFingerprint)}</code>
                    </span>
                  </div>
                  {item.warnings.length > 0 ? (
                    <div>
                      {item.warnings.map((warning, warningIdx) => (
                        <span
                          className="badge badge-soft"
                          key={`${item.evidenceItemId}-warn-${String(warningIdx)}`}
                        >
                          [WARN: {sanitizeMetadataDisplayText(warning)}]
                        </span>
                      ))}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
