import type { ReactNode } from "react";

import { ApprovedPreviewPane } from "./ApprovedPreviewPane.js";
import { DraftPreviewPane } from "./DraftPreviewPane.js";
import { InspectorPane } from "./InspectorPane.js";
import { SourcePane } from "./SourcePane.js";
import {
  formatFingerprintPrefix,
  toFieldDomId,
  type EditorialWorkspaceViewModelV1,
} from "./view-models.js";

export interface EditorialShellProps {
  readonly viewModel: EditorialWorkspaceViewModelV1;
  readonly sourcePane: ReactNode;
  readonly previewPane: ReactNode;
  readonly inspectorPane: ReactNode;
}

export function EditorialShell({
  viewModel,
  sourcePane,
  previewPane,
  inspectorPane,
}: EditorialShellProps): ReactNode {
  const { actor, review, statusBannerOrNull, errors, csrfToken, mode } = viewModel;
  const rolesText = actor.activeRoles.length > 0 ? actor.activeRoles.join(", ") : "NONE";

  return (
    <div
      className="editorial-app"
      data-m06-workspace="true"
      data-review-id={review.reviewId}
      data-review-state={review.state}
      data-view-mode={mode}
    >
      <nav className="skip-links" aria-label="Skip links">
        <a className="skip-link" href="#source-pane">
          Skip to Source Pane
        </a>
        <a className="skip-link" href="#preview-pane">
          Skip to Preview Pane
        </a>
        <a className="skip-link" href="#inspector-pane">
          Skip to Inspector Pane
        </a>
      </nav>

      <header className="editorial-header" role="banner">
        <div className="editorial-header-meta">
          <h1 className="editorial-header-title">AI ARK Internal Editorial Review</h1>
          <span className="badge badge-muted">State: {review.state}</span>
          <span>
            Review: <code>{review.reviewId}</code>
          </span>
          <span>
            Version: v{review.recordVersion} (decisions v{review.decisionSetVersion}, blockers v
            {review.blockerSetVersion})
          </span>
          <span>
            Revision: <code>{formatFingerprintPrefix(review.sourceRevision, 12)}</code>
          </span>
        </div>

        <div className="editorial-header-meta">
          <span aria-label="Authenticated principal">
            Principal: <code>{actor.principalId}</code>
          </span>
          <span className="badge badge-muted">Roles: {rolesText}</span>
          <span className={actor.mfaFresh ? "badge badge-ok" : "badge badge-soft"}>
            {actor.mfaFresh ? "[MFA ACTIVE]" : "[MFA REQUIRED FOR PRIVILEGED ACTIONS]"}
          </span>

          <form
            method="post"
            action="/auth/logout"
            data-m06-command-form="logout"
            data-csrf-token={csrfToken}
          >
            <input type="hidden" name="csrfToken" value={csrfToken} />
            <button type="submit" className="btn-secondary">
              Sign Out
            </button>
          </form>
        </div>
      </header>

      <div
        id="editorial-live-status"
        className="editorial-status-region"
        role={statusBannerOrNull?.liveMode === "assertive" ? "alert" : "status"}
        aria-live={statusBannerOrNull?.liveMode ?? "polite"}
        aria-atomic="true"
      >
        {statusBannerOrNull !== null ? statusBannerOrNull.message : ""}
      </div>

      {errors.length > 0 ? (
        <section
          id="editorial-error-summary"
          className="editorial-error-summary"
          role="alert"
          aria-labelledby="editorial-error-summary-heading"
          tabIndex={-1}
        >
          <h2 id="editorial-error-summary-heading">Action Errors ({errors.length})</h2>
          <ul>
            {errors.map((error, index) => (
              <li key={`${error.code}-${String(index)}`}>
                <strong>[{error.code}]</strong> {error.message}{" "}
                {error.fieldKeyOrNull !== null ? (
                  <a href={`#${toFieldDomId(error.fieldKeyOrNull)}`}>
                    Jump to affected field ({error.fieldKeyOrNull})
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <main className="editorial-workspace" id="editorial-main">
        {sourcePane}
        {previewPane}
        {inspectorPane}
      </main>
    </div>
  );
}

export interface EditorialWorkspaceProps {
  readonly viewModel: EditorialWorkspaceViewModelV1;
}

export function EditorialWorkspace({ viewModel }: EditorialWorkspaceProps): ReactNode {
  const previewPane =
    viewModel.previewPane.kind === "INTERNAL_APPROVED_SNAPSHOT" ? (
      <ApprovedPreviewPane viewModel={viewModel.previewPane} />
    ) : (
      <DraftPreviewPane viewModel={viewModel.previewPane} />
    );

  return (
    <EditorialShell
      viewModel={viewModel}
      sourcePane={<SourcePane viewModel={viewModel.sourcePane} />}
      previewPane={previewPane}
      inspectorPane={<InspectorPane viewModel={viewModel.inspectorPane} />}
    />
  );
}
