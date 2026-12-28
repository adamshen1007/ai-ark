import { EditorialWorkspace, type EditorialWorkspaceViewModelV1 } from "@ai-ark/ui";
import { renderToStaticMarkup } from "react-dom/server";

export const EDITORIAL_CSS_ASSET_PATH = "/assets/editorial.css" as const;
export const PROGRESSIVE_CLIENT_ASSET_PATH = "/assets/progressive-client.js" as const;

/**
 * Renders the authenticated three-pane M06 editorial review workspace as a
 * self-contained strict-CSP HTML5 document with zero inline scripts and zero
 * raw HTML sinks.
 */
export function renderEditorialWorkspaceHtml(viewModel: EditorialWorkspaceViewModelV1): string {
  const markup = renderToStaticMarkup(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="m06-csrf-token" content={viewModel.csrfToken} />
        <title>{`AI ARK Internal Editorial Review — ${viewModel.review.reviewId}`}</title>
        <link rel="stylesheet" href={viewModel.stylesheetHref} />
      </head>
      <body>
        <EditorialWorkspace viewModel={viewModel} />
        <script defer src={viewModel.clientScriptHref} />
      </body>
    </html>,
  );
  return `<!DOCTYPE html>${markup}`;
}

/**
 * Renders the one-time initial Administrator bootstrap confirmation form (§4.1).
 * Uses application/x-www-form-urlencoded POST to /auth/bootstrap with the
 * distinct 256-bit pre-auth CSRF value and zero product data.
 */
export function renderBootstrapConfirmHtml(input: { readonly bootstrapCsrfToken: string }): string {
  const markup = renderToStaticMarkup(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>AI ARK Internal Bootstrap Confirmation</title>
        <link rel="stylesheet" href={EDITORIAL_CSS_ASSET_PATH} />
      </head>
      <body>
        <main className="editorial-pane" id="bootstrap-main">
          <h1>AI ARK Initial Administrator Bootstrap</h1>
          <p className="notice-box">
            Enter the one-time 256-bit bootstrap nonce configured for this deployment to complete
            initial global administrator provisioning.
          </p>
          <form method="post" action="/auth/bootstrap" encType="application/x-www-form-urlencoded">
            <input type="hidden" name="csrfToken" value={input.bootstrapCsrfToken} />
            <label htmlFor="bootstrap-nonce">
              One-Time Bootstrap Nonce
              <input
                id="bootstrap-nonce"
                name="bootstrapNonce"
                type="password"
                autoComplete="off"
                required
              />
            </label>
            <div className="action-group">
              <button type="submit">Complete Bootstrap</button>
            </div>
          </form>
        </main>
      </body>
    </html>,
  );
  return `<!DOCTYPE html>${markup}`;
}
