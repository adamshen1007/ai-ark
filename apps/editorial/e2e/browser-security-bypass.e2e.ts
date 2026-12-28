import { M06_CONTENT_SECURITY_POLICY } from "@ai-ark/security";
import { expect, test, type Page } from "@playwright/test";

import {
  bodyField,
  browserFetch,
  hideOrRevokeViaService,
  M06_E2E_CSRF_HEADER,
  M06_E2E_SESSION_COOKIE,
  M06_E2E_XSS_DOCUMENT_ID,
  M06_E2E_XSS_PAYLOAD,
  must,
  newSignedInPage,
  openReviewViaService,
  persistAdditionalDraft,
  readCsrfToken,
  readCurrentPointer,
  reviewPath,
  startAttackerOrigin,
  startM06E2eEnvironment,
  submitCommandByKeyboard,
  typeInto,
  type AttackerOriginV1,
  type M06E2eEnvironmentV1,
} from "./helpers.js";

function assertSecurityHeaders(headers: Readonly<Record<string, string>>, label: string): void {
  expect(headers["content-security-policy"], `${label}: CSP`).toBe(M06_CONTENT_SECURITY_POLICY);
  expect(headers["x-content-type-options"], `${label}: nosniff`).toBe("nosniff");
  expect(headers["referrer-policy"], `${label}: referrer-policy`).toBe("no-referrer");
  expect(headers["cache-control"], `${label}: cache-control`).toBe("no-store");
  const cors = Object.keys(headers).filter((name) => name.startsWith("access-control-allow-"));
  expect(cors, `${label}: zero CORS allow headers`).toEqual([]);
}

async function noteCount(env: M06E2eEnvironmentV1, reviewId: string): Promise<number> {
  return (await env.fixture.runtimeBundle.editorialStore.listReviewerNotes(null, reviewId)).length;
}

async function injectedDomCounts(page: Page): Promise<{
  readonly xss: unknown;
  readonly scripts: number;
  readonly externalScripts: readonly string[];
  readonly images: number;
  readonly inlineHandlers: number;
}> {
  return page.evaluate(() => ({
    xss: (window as unknown as { __xss?: unknown }).__xss,
    scripts: document.querySelectorAll("script").length,
    externalScripts: Array.from(document.querySelectorAll("script")).map(
      (script) => script.getAttribute("src") ?? "INLINE",
    ),
    images: document.querySelectorAll("img").length,
    inlineHandlers: Array.from(document.querySelectorAll("*")).filter((element) =>
      Array.from(element.attributes).some((attribute) => attribute.name.startsWith("on")),
    ).length,
  }));
}

const NOTE_PAYLOAD_BODY = `Reviewer note payload ${M06_E2E_XSS_PAYLOAD}`;

test.describe("M06 browser security bypass, XSS, headers, existence oracle, and M06-AC-13 (§11, §14 #7/#11, M06-AC-06/11/13/14)", () => {
  test.describe.configure({ mode: "serial", timeout: 300_000 });

  let env: M06E2eEnvironmentV1;
  let attacker: AttackerOriginV1;
  let openReviewId: string;

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    env = await startM06E2eEnvironment();
    attacker = await startAttackerOrigin();
    console.log(`[m06-e2e] security environment timings ${JSON.stringify(env.timings)}`);
    openReviewId = (await openReviewViaService(env)).reviewId;
  });

  test.afterAll(async () => {
    await (attacker as AttackerOriginV1 | undefined)?.close();
    await (env as M06E2eEnvironmentV1 | undefined)?.close();
  });

  test("real HttpOnly SameSite=Strict session cookie, mandatory security headers, and enforced CSP", async ({
    browser,
  }) => {
    const { context, page } = await newSignedInPage(
      env,
      browser,
      env.fixture.principals.admin.subject,
      reviewPath(openReviewId),
    );
    const cookies = await context.cookies(env.baseUrl);
    const session = must(
      cookies.find((cookie) => cookie.name === M06_E2E_SESSION_COOKIE),
      "session cookie",
    );
    expect(session.httpOnly).toBe(true);
    expect(session.sameSite).toBe("Strict");
    expect(session.path).toBe("/");
    expect(session.domain).toBe("127.0.0.1");
    expect(await page.evaluate(() => document.cookie)).not.toContain(M06_E2E_SESSION_COOKIE);
    expect(cookies.some((cookie) => cookie.name.startsWith("__Host-"))).toBe(false);

    const htmlResponse = must(await page.goto(reviewPath(openReviewId)), "html response");
    assertSecurityHeaders(await htmlResponse.allHeaders(), "review HTML");
    expect(htmlResponse.headers()["content-type"]).toContain("text/html");

    const jsonGet = await browserFetch(page, reviewPath(openReviewId), {
      headers: { Accept: "application/json" },
    });
    expect(jsonGet.status).toBe(200);
    assertSecurityHeaders(jsonGet.headers, "review JSON");
    const notFound = await browserFetch(page, "/internal/directory", {
      headers: { Accept: "application/json" },
    });
    expect(notFound.status).toBe(404);
    assertSecurityHeaders(notFound.headers, "404");
    const command = await browserFetch(page, `${reviewPath(openReviewId)}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: "{}",
    });
    expect(command.status).toBe(403);
    assertSecurityHeaders(command.headers, "command rejection");

    // CSP is enforced by the browser: injected inline script never executes.
    const cspViolations: string[] = [];
    page.on("console", (message) => {
      if (message.text().includes("Content Security Policy")) cspViolations.push(message.text());
    });
    const inlineExecuted = await page.evaluate(async () => {
      const violation = new Promise<string>((resolve) => {
        document.addEventListener(
          "securitypolicyviolation",
          (event) => {
            resolve(event.violatedDirective);
          },
          { once: true },
        );
      });
      const script = document.createElement("script");
      script.textContent = "window.__cspProbe = 1;";
      document.body.append(script);
      const directive = await violation;
      return {
        directive,
        executed: (window as unknown as { __cspProbe?: unknown }).__cspProbe !== undefined,
      };
    });
    expect(inlineExecuted.executed).toBe(false);
    expect(inlineExecuted.directive).toContain("script-src");
    await context.close();
  });

  test("cross-Origin, missing CSRF, and wrong CSRF mutations are rejected with zero durable effect", async ({
    browser,
  }) => {
    const { context, page } = await newSignedInPage(
      env,
      browser,
      env.fixture.principals.admin.subject,
      reviewPath(openReviewId),
    );
    const csrfToken = await readCsrfToken(page);
    const review = must(
      await env.fixture.runtimeBundle.editorialStore.findEditorialReviewById(null, openReviewId),
      "review row",
    );
    const notePayload = (body: string): string =>
      JSON.stringify({
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "AddReviewerNote",
        requestId: `req_${"a".repeat(32)}`,
        idempotencyKey: `e2e-csrf-${String(Date.now())}`,
        reviewId: openReviewId,
        scopeFieldKeyOrNull: null,
        scopeBlockerIdOrNull: null,
        body,
        expectedReviewVersion: review.review.recordVersion,
        expectedNoteSetVersion: review.noteSetVersion,
      });
    const notesPath = `${reviewPath(openReviewId)}/notes`;
    const before = await noteCount(env, openReviewId);

    // (a) Missing X-M06-CSRF-Token (same-origin browser fetch with real cookie).
    const missing = await browserFetch(page, notesPath, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: notePayload("Missing CSRF header attempt"),
    });
    expect(missing.status).toBe(403);
    expect(bodyField(missing.body, "code")).toBe("CSRF_INVALID");

    // (b) Wrong X-M06-CSRF-Token.
    const wrong = await browserFetch(page, notesPath, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        [M06_E2E_CSRF_HEADER]: `${csrfToken.slice(0, -4)}0000`,
      },
      body: notePayload("Wrong CSRF header attempt"),
    });
    expect(wrong.status).toBe(403);
    expect(bodyField(wrong.body, "code")).toBe("CSRF_INVALID");

    // (c) Simple-request content type is not accepted even with a valid token.
    const textPlain = await browserFetch(page, notesPath, {
      method: "POST",
      headers: { "Content-Type": "text/plain", [M06_E2E_CSRF_HEADER]: csrfToken },
      body: notePayload("Text plain attempt"),
    });
    expect(textPlain.status).toBe(400);
    expect(await noteCount(env, openReviewId)).toBe(before);

    // (d) Cross-origin attacker page (same site, distinct origin → session cookie IS attached):
    //     a credentialed fetch with the stolen CSRF token is blocked by CORS preflight, and a
    //     no-preflight HTML form POST is rejected by the exact Origin check.
    const attackerPage = await context.newPage();
    await attackerPage.goto(`${attacker.origin}/`);
    const crossFetch = await attackerPage.evaluate(
      async ({ target, token, body, header }) => {
        try {
          const response = await fetch(target, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json", [header]: token },
            body,
          });
          return `status:${String(response.status)}`;
        } catch (error) {
          return `blocked:${error instanceof Error ? error.name : "unknown"}`;
        }
      },
      {
        target: `${env.baseUrl}${notesPath}`,
        token: csrfToken,
        body: notePayload("Cross-origin fetch attempt"),
        header: M06_E2E_CSRF_HEADER,
      },
    );
    expect(crossFetch).toMatch(/^blocked:/u);

    const crossFormResponse = attackerPage.waitForResponse((response) =>
      response.url().startsWith(`${env.baseUrl}${notesPath}`),
    );
    await attackerPage.evaluate(
      ({ target, body }) => {
        const form = document.createElement("form");
        form.method = "POST";
        form.action = target;
        form.enctype = "text/plain";
        const input = document.createElement("input");
        input.name = body.slice(0, -1);
        input.value = "}";
        form.append(input);
        document.body.append(form);
        form.submit();
      },
      { target: `${env.baseUrl}${notesPath}`, body: notePayload("Cross-origin form attempt") },
    );
    const formResult = await crossFormResponse;
    expect(formResult.request().headers().origin).toBe(attacker.origin);
    expect(formResult.status()).toBe(403);
    expect((await formResult.json()) as unknown).toMatchObject({ code: "CSRF_INVALID" });
    assertSecurityHeaders(await formResult.allHeaders(), "cross-origin rejection");

    // (e) Forged Origin with the real browser cookie jar via the context request API.
    const forged = await context.request.post(`${env.baseUrl}${notesPath}`, {
      headers: {
        Origin: attacker.origin,
        "Content-Type": "application/json",
        [M06_E2E_CSRF_HEADER]: csrfToken,
      },
      data: notePayload("Forged origin attempt"),
    });
    expect(forged.status()).toBe(403);
    expect(await noteCount(env, openReviewId)).toBe(before);

    // (f) Positive control: exact Origin + valid token + JSON is accepted.
    const accepted = await browserFetch(page, notesPath, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        [M06_E2E_CSRF_HEADER]: csrfToken,
      },
      body: notePayload("Positive control note with valid CSRF token"),
    });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(await noteCount(env, openReviewId)).toBe(before + 1);

    // (g) Forged actor fields are rejected (mass assignment).
    const forgedActor = await browserFetch(page, notesPath, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        [M06_E2E_CSRF_HEADER]: csrfToken,
      },
      body: JSON.stringify({
        ...(JSON.parse(notePayload("Forged actor attempt")) as Record<string, unknown>),
        actorPrincipalId: env.fixture.principals.admin2.principal.principalId,
      }),
    });
    expect(forgedActor.status).toBe(400);
    expect(bodyField(forgedActor.body, "code")).toBe("SCHEMA_INVALID");
    expect(await noteCount(env, openReviewId)).toBe(before + 1);
    await context.close();
  });

  test("untrusted HTML/script in source text and reviewer notes stays inert text", async ({
    browser,
  }) => {
    const { context, page } = await newSignedInPage(
      env,
      browser,
      env.fixture.principals.admin.subject,
      reviewPath(openReviewId),
    );
    const dialogs: string[] = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });
    const baseline = await injectedDomCounts(page);
    expect(baseline.xss).toBeUndefined();
    expect(baseline.externalScripts).toEqual(["/assets/progressive-client.js"]);
    expect(baseline.images).toBe(0);

    // Source text: retained document whose bytes are the XSS payload.
    const response = must(
      await page.goto(reviewPath(openReviewId, { doc: M06_E2E_XSS_DOCUMENT_ID })),
      "xss doc response",
    );
    expect(response.status()).toBe(200);
    const viewer = page.locator('[data-m06-source-viewer="plain-text"]');
    await expect(viewer).toContainText(M06_E2E_XSS_PAYLOAD);
    await expect(viewer).toContainText('<a href="javascript:window.__xss=3">untrusted link</a>');
    const html = await page.content();
    expect(html).toContain("&lt;script&gt;window.__xss=1&lt;/script&gt;");
    expect(html).not.toContain("<script>window.__xss=1</script>");
    let counts = await injectedDomCounts(page);
    expect(counts.xss).toBeUndefined();
    expect(counts.scripts).toBe(baseline.scripts);
    expect(counts.externalScripts).toEqual(["/assets/progressive-client.js"]);
    expect(counts.images).toBe(0);
    expect(counts.inlineHandlers).toBe(0);
    expect(await viewer.locator("script, img, a, style").count()).toBe(0);
    await expect(page.locator("body")).toBeVisible();

    // JSON source-document route returns the payload as data (never markup).
    const docJson = await browserFetch(
      page,
      `${reviewPath(openReviewId)}/source-documents/${M06_E2E_XSS_DOCUMENT_ID}`,
      { headers: { Accept: "application/json" } },
    );
    expect(docJson.status).toBe(200);
    expect(docJson.headers["content-type"]).toContain("application/json");
    expect(String(bodyField(docJson.body, "text"))).toContain(M06_E2E_XSS_PAYLOAD);

    // Reviewer note: HTML/script content is rejected server-side and never rendered.
    const before = await noteCount(env, openReviewId);
    await typeInto(page.locator("#reviewer-note-body"), NOTE_PAYLOAD_BODY);
    const outcome = await submitCommandByKeyboard(
      page,
      page.getByRole("button", { name: "Add Reviewer Note" }),
      { expectReload: false },
    );
    expect(outcome.status).toBe(400);
    expect(bodyField(outcome.body, "code")).toBe("SCHEMA_INVALID");
    await expect(page.locator("#editorial-live-status")).toContainText("SCHEMA_INVALID");
    expect(await noteCount(env, openReviewId)).toBe(before);
    counts = await injectedDomCounts(page);
    expect(counts.xss).toBeUndefined();
    expect(counts.images).toBe(0);
    expect(counts.scripts).toBe(baseline.scripts);
    await expect(page.locator("#reviewer-note-body")).toHaveValue(NOTE_PAYLOAD_BODY);

    // Field-decision note with the payload is rejected identically.
    const decisionNote = page.locator("#decision-note");
    await typeInto(decisionNote, NOTE_PAYLOAD_BODY);
    const decisionOutcome = await submitCommandByKeyboard(
      page,
      page.getByRole("button", { name: "Record Field Decision" }),
      { expectReload: false },
    );
    expect(decisionOutcome.status).toBe(400);
    expect((await injectedDomCounts(page)).xss).toBeUndefined();

    // Query-string injection is not reflected as markup.
    await page.goto(`${reviewPath(openReviewId)}?field=${encodeURIComponent(M06_E2E_XSS_PAYLOAD)}`);
    counts = await injectedDomCounts(page);
    expect(counts.xss).toBeUndefined();
    expect(counts.images).toBe(0);
    expect(await page.content()).not.toContain("<script>window.__xss=1</script>");

    // Stored notes created with safe text render via text nodes only.
    const persistedNotes = await env.fixture.runtimeBundle.editorialStore.listReviewerNotes(
      null,
      openReviewId,
    );
    expect(persistedNotes.some((note) => note.body.includes("<script>"))).toBe(false);
    expect(dialogs).toEqual([]);
    await context.close();
  });

  test("unauthorized callers get no existence oracle, and zero M07/public routes exist", async ({
    browser,
  }) => {
    const nonexistentReview = `rev_${"0".repeat(32)}`;

    // Unauthenticated browser: identical 401 for existing and nonexistent reviews.
    const anonymous = await browser.newContext({ baseURL: env.baseUrl });
    const anonPage = await anonymous.newPage();
    await anonPage.goto(`${env.baseUrl}/internal/health`);
    const anonExisting = await browserFetch(anonPage, reviewPath(openReviewId), {
      headers: { Accept: "application/json" },
    });
    const anonMissing = await browserFetch(anonPage, reviewPath(nonexistentReview), {
      headers: { Accept: "application/json" },
    });
    expect(anonExisting.status).toBe(401);
    expect(anonMissing.status).toBe(401);
    expect(bodyField(anonExisting.body, "code")).toBe(bodyField(anonMissing.body, "code"));
    const anonHtml = must(await anonPage.goto(reviewPath(openReviewId)), "anon html");
    expect(anonHtml.status()).toBe(401);
    expect(await anonPage.content()).not.toContain(openReviewId.slice(4));
    await anonymous.close();

    // Signed-in VIEWER (resource-scoped, approved-only): unapproved review is indistinguishable
    // from a nonexistent one on every review route.
    const viewer = await newSignedInPage(env, browser, env.fixture.principals.viewer.subject, "/");
    const viewerPage = viewer.page;
    const routes = (reviewId: string): readonly string[] => [
      reviewPath(reviewId),
      `${reviewPath(reviewId)}/source-entries`,
      `${reviewPath(reviewId)}/source-documents/${M06_E2E_XSS_DOCUMENT_ID}`,
    ];
    for (const [index, route] of routes(openReviewId).entries()) {
      const existing = await browserFetch(viewerPage, route, {
        headers: { Accept: "application/json" },
      });
      const missing = await browserFetch(
        viewerPage,
        must(routes(nonexistentReview)[index], "route"),
        {
          headers: { Accept: "application/json" },
        },
      );
      expect(existing.status, route).toBe(404);
      expect(missing.status, route).toBe(404);
      expect(existing.body).toEqual(missing.body);
      expect(existing.body).toEqual({ kind: "NOT_FOUND" });
    }
    const viewerHtml = must(await viewerPage.goto(reviewPath(openReviewId)), "viewer html");
    expect(viewerHtml.status()).toBe(404);
    expect(await viewerPage.content()).not.toContain("Draft Preview");

    // Zero M07/public/directory/search routes (with and without a session).
    const publicPaths = [
      "/",
      "/directory",
      "/search?q=skill",
      "/skills",
      "/skills/example",
      "/categories",
      "/resources",
      "/follow",
      "/api/skills",
      "/api/v1/resources",
      "/public/publication-snapshots",
      "/internal/directory",
      "/internal/search",
      "/internal/publication-snapshots",
      "/internal/editorial-reviews",
      "/mcp",
      "/sitemap.xml",
    ];
    for (const path of publicPaths) {
      const result = await browserFetch(viewerPage, path, {
        headers: { Accept: "application/json" },
      });
      expect(result.status, path).toBe(404);
      expect(result.body, path).toEqual({ kind: "NOT_FOUND" });
      assertSecurityHeaders(result.headers, path);
    }
    const publishAttempt = await viewerPage.evaluate(async () => {
      const response = await fetch("/internal/publication-snapshots/snp_x/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      return response.status;
    });
    expect(publishAttempt).toBe(404);
    await viewer.context.close();
  });

  test("M06-AC-13: unapproved, superseded, hidden, and revoked snapshots are absent from the approved query", async ({
    browser,
  }) => {
    // snap1 (INITIAL) → superseded by snap2 → snap2 hidden → snap3 (CORRECTS_HIDDEN) revoked →
    // snap4 (CORRECTS_REVOKED) current. The originally opened review is approved first.
    const editorReview = await openReviewViaServiceContinue(env, openReviewId);
    const snap1 = await editorReview();

    const drafts: Awaited<ReturnType<typeof persistAdditionalDraft>>[] = [];
    for (const tag of ["ac13-2", "ac13-3", "ac13-4"]) {
      drafts.push(await persistAdditionalDraft(env, tag));
    }
    const approveDraft = async (index: number): Promise<string> => {
      const draft = must(drafts[index], "draft");
      const next = await openReviewViaService(
        env,
        {
          draftRevisionId: draft.closure.draftRevision.revisionId,
          draftRecordFingerprint: draft.closure.draftRevision.recordFingerprint,
          draftInputFingerprint: draft.closure.inputFingerprint,
        },
        draft.derivedFields.fields,
      );
      await next.decideAllAccept();
      await next.evaluate();
      return next.approve(env.fixture.principals.admin2.actorContext);
    };
    const snap2 = await approveDraft(0);
    await hideOrRevokeViaService(env, snap2, "HideInternalPublication");
    const snap3 = await approveDraft(1);
    await hideOrRevokeViaService(env, snap3, "RevokeInternalPublication");
    const snap4 = await approveDraft(2);
    expect((await readCurrentPointer(env)).approvedSnapshotIdOrNull).toBe(snap4);

    // A further review left OPEN (unapproved draft content).
    const unapprovedDraft = await persistAdditionalDraft(env, "ac13-open");
    const unapproved = await openReviewViaService(
      env,
      {
        draftRevisionId: unapprovedDraft.closure.draftRevision.revisionId,
        draftRecordFingerprint: unapprovedDraft.closure.draftRevision.recordFingerprint,
        draftInputFingerprint: unapprovedDraft.closure.inputFingerprint,
      },
      unapprovedDraft.derivedFields.fields,
    );

    for (const subject of [
      env.fixture.principals.admin.subject,
      env.fixture.principals.viewer.subject,
    ]) {
      const session = await newSignedInPage(env, browser, subject, "/");
      const page = session.page;
      for (const absentId of [snap1, snap2, snap3, `snp_${"f".repeat(64)}`]) {
        const result = await browserFetch(
          page,
          `/internal/publication-snapshots/${encodeURIComponent(absentId)}`,
          { headers: { Accept: "application/json" } },
        );
        expect(result.status, `${subject} ${absentId}`).toBe(404);
        expect(result.body).toEqual({ kind: "NOT_FOUND" });
      }
      const current = await browserFetch(
        page,
        `/internal/publication-snapshots/${encodeURIComponent(snap4)}`,
        { headers: { Accept: "application/json" } },
      );
      expect(current.status).toBe(200);
      expect(bodyField(current.body, "currentStatus")).toBe("INTERNAL_APPROVED");
      expect(bodyField(current.body, "publicationSnapshotId")).toBe(snap4);
      const serialized = JSON.stringify(current.body);
      for (const absentId of [snap1, snap2, snap3]) {
        expect(serialized).not.toContain(absentId);
      }
      if (subject === env.fixture.principals.viewer.subject) {
        expect(bodyField(current.body, "publicProvenanceSummaryOrNull")).toBeNull();
        const openForViewer = await browserFetch(page, reviewPath(unapproved.reviewId), {
          headers: { Accept: "application/json" },
        });
        expect(openForViewer.status).toBe(404);
        // Browser-side approval attempt by a VIEWER is denied with zero publication effect.
        const pointerBefore = await readCurrentPointer(env);
        const viewerApprove = await browserFetch(
          page,
          `${reviewPath(unapproved.reviewId)}/approve`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({
              schemaVersion: "M06_COMMAND_V1",
              commandKind: "ApproveInternalPublication",
              requestId: `req_${"b".repeat(32)}`,
              idempotencyKey: "e2e-viewer-approve",
              reviewId: unapproved.reviewId,
              expectedReviewVersion: 1,
              expectedDecisionSetVersion: 1,
              expectedBlockerSetVersion: 1,
              expectedOverrideSetVersion: 1,
              expectedPointerVersion: pointerBefore.pointerVersion,
              delegationIdOrNull: null,
            }),
          },
        );
        expect([403, 404]).toContain(viewerApprove.status);
        expect(await readCurrentPointer(env)).toEqual(pointerBefore);
      }
      await session.context.close();
    }
  });
});

/**
 * Completes the originally opened review (decide all, evaluate) and returns an approver
 * closure. The review was opened in beforeAll; a fresh driver is not possible for an
 * already-open review, so it is re-driven through a dedicated helper path.
 */
async function openReviewViaServiceContinue(
  env: M06E2eEnvironmentV1,
  reviewId: string,
): Promise<() => Promise<string>> {
  const row = must(
    await env.fixture.runtimeBundle.editorialStore.findEditorialReviewById(null, reviewId),
    "open review",
  );
  const decisions = await env.fixture.runtimeBundle.editorialStore.listFieldDecisions(
    null,
    reviewId,
  );
  expect(decisions).toHaveLength(0);
  void row;
  // Reject the stale open review to free the Resource, then approve a fresh deterministic review.
  const reject = await env.editorialService.executeCommand(
    env.fixture.principals.admin.actorContext,
    {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "RejectReview",
      requestId: `req_${"c".repeat(32)}`,
      idempotencyKey: "e2e-ac13-reject-initial",
      reviewId,
      reasonCode: "REVIEW_REJECTED",
      noteOrNull: null,
      expectedReviewVersion: row.review.recordVersion,
    },
  );
  expect((reject as { readonly kind: string }).kind).toBe("ACCEPTED");
  return async () => {
    const draft = await persistAdditionalDraft(env, "ac13-1");
    const next = await openReviewViaService(
      env,
      {
        draftRevisionId: draft.closure.draftRevision.revisionId,
        draftRecordFingerprint: draft.closure.draftRevision.recordFingerprint,
        draftInputFingerprint: draft.closure.inputFingerprint,
      },
      draft.derivedFields.fields,
    );
    await next.decideAllAccept();
    await next.evaluate();
    return next.approve(env.fixture.principals.admin2.actorContext);
  };
}
