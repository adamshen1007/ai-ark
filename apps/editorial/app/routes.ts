import { route, type RouteConfig } from "@react-router/dev/routes";

/**
 * Closed M06 React Router route table (§7, §11).
 * Zero public browsing routes and zero M07 list/search/directory/slug routes.
 */
export default [
  route("internal/editorial-reviews/:reviewId", "routes/editorial-review.tsx"),
] satisfies RouteConfig;
