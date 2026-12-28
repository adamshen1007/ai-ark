import type { ReactElement } from "react";
import { Links, Meta, Outlet } from "react-router";

export default function Root(): ReactElement {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>AI ARK Internal Editorial Review</title>
        <link rel="stylesheet" href="/assets/editorial.css" />
        <Meta />
        <Links />
      </head>
      <body>
        <Outlet />
        <script defer src="/assets/progressive-client.js" />
      </body>
    </html>
  );
}
