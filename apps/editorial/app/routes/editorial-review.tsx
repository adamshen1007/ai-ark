import type { EditorialWorkspaceViewModelV1 } from "@ai-ark/ui";
import { EditorialWorkspace } from "@ai-ark/ui";
import type { ReactElement } from "react";
import { useLoaderData } from "react-router";

export interface EditorialReviewRouteLoaderDataV1 {
  readonly viewModel: EditorialWorkspaceViewModelV1 | null;
}

export function loader(args: {
  readonly context?: Readonly<Record<string, unknown>>;
}): EditorialReviewRouteLoaderDataV1 {
  const candidate = args.context?.editorialWorkspaceViewModel;
  if (candidate !== undefined && candidate !== null && typeof candidate === "object") {
    return { viewModel: candidate as EditorialWorkspaceViewModelV1 };
  }
  return { viewModel: null };
}

export default function EditorialReviewRoute(): ReactElement {
  const data = useLoaderData<EditorialReviewRouteLoaderDataV1>();
  if (data.viewModel === null) {
    return (
      <main id="editorial-main" className="editorial-pane">
        <h1>Editorial Review Unavailable</h1>
        <p className="notice-box">
          Authenticated server context is required to render this internal editorial workspace.
        </p>
      </main>
    );
  }
  return <EditorialWorkspace viewModel={data.viewModel} />;
}
