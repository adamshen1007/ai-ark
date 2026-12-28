import { M06_UNAPPROVED_DRAFT_BANNER_TEXT } from "@ai-ark/ui";
import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  browserFetch,
  bodyField,
  chooseByTypeahead,
  decisionForm,
  fieldSelectLink,
  M06_E2E_CSRF_HEADER,
  M06_E2E_FIELD_KEYS,
  M06_E2E_SOURCE_IDS,
  must,
  navigateByKeyboard,
  newSignedInPage,
  openReviewViaService,
  pressOn,
  readCsrfToken,
  readCurrentPointer,
  reviewPath,
  startM06E2eEnvironment,
  submitCommandByKeyboard,
  typeInto,
  workspaceState,
  type M06E2eEnvironmentV1,
} from "./helpers.js";

type Decision =
  | "ACCEPT"
  | "EDIT"
  | "REJECT"
  | "MARK_UNSUPPORTED"
  | "REQUEST_EVIDENCE"
  | "REQUEST_CREATOR_CLARIFICATION"
  | "HIDE";

const REASON_FOR: Readonly<Record<Decision, string>> = {
  ACCEPT: "SOURCE_CONFIRMED",
  EDIT: "COPY_CLARIFIED",
  REJECT: "REVIEW_REJECTED",
  MARK_UNSUPPORTED: "EVIDENCE_INSUFFICIENT",
  REQUEST_EVIDENCE: "EVIDENCE_INSUFFICIENT",
  REQUEST_CREATOR_CLARIFICATION: "CREATOR_INPUT_REQUIRED",
  HIDE: "OUT_OF_SCOPE_REMOVED",
};

const REVIEWER_NOTE_BODY =
  "Reviewed retained source windows and evidence links before evaluating readiness";
const OVERRIDE_INTERNAL_NOTE = "Optional category taxonomy excluded pending creator confirmation";
const OVERRIDE_VISIBLE_NOTE = "Optional category metadata excluded pending creator clarification";

async function selectFieldByKeyboard(page: Page, fieldKey: string): Promise<void> {
  const link = fieldSelectLink(page, fieldKey);
  await expect(link).toHaveCount(1);
  await navigateByKeyboard(page, link);
  await expect(link).toHaveAttribute("aria-current", "true");
  await expect(decisionForm(page, fieldKey)).toHaveCount(1);
}

async function recordDecisionByKeyboard(
  page: Page,
  fieldKey: string,
  decision: Decision,
  options: {
    readonly uncheckAtomIds?: readonly string[];
    readonly joinTypeahead?: { readonly typed: string; readonly value: string };
    readonly expectConflict?: boolean;
  } = {},
): Promise<{ readonly status: number; readonly body: unknown }> {
  const form = decisionForm(page, fieldKey);
  const radio = form.locator(`input[type="radio"][name="decision"][value="${decision}"]`);
  await pressOn(radio, "Space");
  await expect(radio).toBeChecked();

  const reason = form.locator('select[name="reasonCode"]');
  const desiredReason = REASON_FOR[decision];
  if ((await reason.inputValue()) !== desiredReason) {
    await chooseByTypeahead(reason, desiredReason, desiredReason);
  }

  for (const atomId of options.uncheckAtomIds ?? []) {
    const checkbox = form.locator(
      `input[type="checkbox"][name="selectedAtomIds"][value="${atomId}"]`,
    );
    await expect(checkbox).toBeChecked();
    await pressOn(checkbox, "Space");
    await expect(checkbox).not.toBeChecked();
  }
  if (options.joinTypeahead !== undefined) {
    await chooseByTypeahead(
      form.locator('select[name="joinLiteralOrNull"]'),
      options.joinTypeahead.typed,
      options.joinTypeahead.value,
    );
  }

  const outcome = await submitCommandByKeyboard(
    page,
    form.getByRole("button", { name: "Record Field Decision" }),
    { expectReload: true },
  );
  if (options.expectConflict === true) {
    expect(outcome.status).toBe(409);
    expect(bodyField(outcome.body, "kind")).toBe("CONFLICT");
    expect(["REVIEW_CONFLICT", "FIELD_CONFLICT"]).toContain(bodyField(outcome.body, "code"));
  } else {
    expect(outcome.status, JSON.stringify(outcome.body)).toBe(200);
    expect(bodyField(outcome.body, "kind")).toBe("ACCEPTED");
    await expect(
      page.locator("#inspector-pane .decision-history-item").filter({
        hasText: `[EFFECTIVE: ${decision}]`,
      }),
    ).toHaveCount(1);
  }
  return outcome;
}

async function approveFormPayload(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const form = document.querySelector<HTMLFormElement>(
      'form[data-m06-command-form="ApproveInternalPublication"]',
    );
    if (form === null) throw new Error("approve form missing");
    const data = new FormData(form);
    const read = (name: string): string => {
      const value = data.get(name);
      return typeof value === "string" ? value : "";
    };
    const randomHex = (): string =>
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
    return {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "ApproveInternalPublication",
      requestId: `req_${randomHex()}`,
      idempotencyKey: `e2e-sod-probe-${randomHex()}`,
      reviewId: read("reviewId"),
      expectedReviewVersion: Number.parseInt(read("expectedReviewVersion"), 10),
      expectedDecisionSetVersion: Number.parseInt(read("expectedDecisionSetVersion"), 10),
      expectedBlockerSetVersion: Number.parseInt(read("expectedBlockerSetVersion"), 10),
      expectedOverrideSetVersion: Number.parseInt(read("expectedOverrideSetVersion"), 10),
      expectedPointerVersion: Number.parseInt(read("expectedPointerVersion"), 10),
      delegationIdOrNull: null,
    };
  });
}

function sourceDocLink(page: Page, documentId: string): Locator {
  return page.locator(`#source-pane a[href$="?doc=${encodeURIComponent(documentId)}"]`);
}

test.describe("M06 keyboard-only editorial workflow (§11, §14 #12, M06-AC-03/04/05/11)", () => {
  test.describe.configure({ mode: "serial", timeout: 300_000 });

  let env: M06E2eEnvironmentV1;

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    env = await startM06E2eEnvironment();
    console.log(`[m06-e2e] workflow environment timings ${JSON.stringify(env.timings)}`);
  });

  test.afterAll(async () => {
    await (env as M06E2eEnvironmentV1 | undefined)?.close();
  });

  test("OIDC/PKCE sign-in → inspect source → decide (all 7 + EditProgramV1) → note → evaluate → override → second-principal approve → immutable approved preview, with stale-edit focus recovery", async ({
    browser,
  }) => {
    const fixture = env.fixture;
    const driver = await openReviewViaService(env);
    const reviewId = driver.reviewId;
    const reviewUrl = reviewPath(reviewId);

    // 1. Real browser OIDC authorization-code + PKCE sign-in as the global ADMIN.
    const admin = await newSignedInPage(env, browser, fixture.principals.admin.subject, reviewUrl);
    const page = admin.page;
    await expect(page.locator("#source-pane")).toBeVisible();
    await expect(page.locator("#preview-pane")).toHaveAttribute(
      "data-preview-mode",
      "UNAPPROVED_DRAFT",
    );
    await expect(page.locator("[data-m06-unapproved-banner]")).toContainText(
      M06_UNAPPROVED_DRAFT_BANNER_TEXT,
    );
    expect(await workspaceState(page)).toBe("OPEN");

    // 2. Inspect the retained plain-text source document (keyboard navigation).
    await navigateByKeyboard(page, sourceDocLink(page, M06_E2E_SOURCE_IDS.ordinaryDocumentId));
    const viewer = page.locator('[data-m06-source-viewer="plain-text"]');
    await expect(viewer).toContainText("Technical reviewers.");
    await expect(page.locator("#source-pane")).toContainText(fixture.ids.sourceRevision);

    // 3. Signed pagination cursor across the >16 KiB / >400-line retained document.
    await navigateByKeyboard(page, sourceDocLink(page, M06_E2E_SOURCE_IDS.multiPageDocumentId));
    await expect(viewer).toContainText("Line 001:");
    const nextWindow = page.locator("a[data-m06-source-paginate]");
    await expect(nextWindow).toHaveCount(1);
    const firstCursor = must(await nextWindow.getAttribute("data-source-cursor"), "cursor");
    const paginationResponse = page.waitForResponse(
      (response) =>
        response.url().includes("/source-documents/") && response.url().includes("cursor="),
    );
    await pressOn(nextWindow, "Enter");
    expect((await paginationResponse).status()).toBe(200);
    await expect(viewer).not.toContainText("Line 001:");
    await expect(viewer).toContainText(/Line [0-9]{3}:/u);
    await expect(page.locator("#editorial-live-status")).toContainText("Loaded next");
    if ((await nextWindow.count()) > 0) {
      expect(await nextWindow.getAttribute("data-source-cursor")).not.toBe(firstCursor);
    }

    // 4. SOURCE_BYTES_UNAVAILABLE (retained object missing from object storage).
    const missingLink = sourceDocLink(page, M06_E2E_SOURCE_IDS.missingObjectDocumentId);
    if ((await missingLink.count()) > 0) {
      await navigateByKeyboard(page, missingLink);
    } else {
      await page.goto(reviewPath(reviewId, { doc: M06_E2E_SOURCE_IDS.missingObjectDocumentId }));
    }
    await expect(page.locator('[data-source-state="SOURCE_BYTES_UNAVAILABLE"]')).toBeVisible();
    await expect(page.locator('[data-source-state="SOURCE_BYTES_UNAVAILABLE"]')).toHaveAttribute(
      "role",
      "alert",
    );

    // 5. WITHHELD (secret/token class) — locator and raw bytes never reach the browser.
    for (const withheldId of [
      M06_E2E_SOURCE_IDS.withheldSecretDocumentId,
      M06_E2E_SOURCE_IDS.withheldPrivateKeyDocumentId,
      M06_E2E_SOURCE_IDS.withheldPersonalContactDocumentId,
    ]) {
      await expect(sourceDocLink(page, withheldId)).toHaveCount(0);
      await page.goto(reviewPath(reviewId, { doc: withheldId }));
      await expect(page.locator('[data-source-state="WITHHELD"]')).toBeVisible();
      const html = await page.content();
      expect(html).not.toContain("synthetic_fixture_withheld_token");
      expect(html).not.toContain("NOT_A_REAL_KEY_MATERIAL");
      expect(html).not.toContain("fixture-maintainer@example.invalid");
    }
    await page.goto(reviewUrl);

    // 6. Stale-edit conflict: a second tab of the same reviewer records a decision first.
    const fields = env.fields;
    const special = new Set<string>(Object.values(M06_E2E_FIELD_KEYS));
    const conflictField = must(
      fields.find((field) => field.fieldClass === "NONTECHNICAL" && !special.has(field.fieldKey)),
      "nontechnical conflict field",
    );
    await selectFieldByKeyboard(page, conflictField.fieldKey);
    const secondTab = await admin.context.newPage();
    await secondTab.goto(reviewPath(reviewId, { field: conflictField.fieldKey }));
    await recordDecisionByKeyboard(secondTab, conflictField.fieldKey, "ACCEPT");
    await secondTab.close();

    const staleOutcome = await recordDecisionByKeyboard(page, conflictField.fieldKey, "ACCEPT", {
      expectConflict: true,
    });
    console.log(`[m06-e2e] stale-edit outcome ${JSON.stringify(staleOutcome.body)}`);
    const focusedFieldKey = await page.evaluate(
      () => document.activeElement?.getAttribute("data-field-key") ?? null,
    );
    expect(focusedFieldKey, "focus must return to the affected field after refresh").toBe(
      conflictField.fieldKey,
    );
    await expect(page.locator("#inspector-pane .decision-history-item")).toHaveCount(1);
    // Clean recovery: the refreshed canonical view accepts a superseding decision.
    await recordDecisionByKeyboard(page, conflictField.fieldKey, "ACCEPT");
    await expect(page.locator("#inspector-pane .decision-history-item")).toHaveCount(2);

    // 7. EDIT with EditProgramV1 (whole-atom selection + trusted separator).
    const capField = must(
      fields.find((field) => field.fieldKey === M06_E2E_FIELD_KEYS.capabilities),
      "capabilities field",
    );
    const optionalCapAtoms = capField.atoms.filter((atom) => atom.hidePolicy === "OPTIONAL_HIDE");
    const removedCapAtom = must(optionalCapAtoms.at(-1), "optional capability atom");
    await selectFieldByKeyboard(page, capField.fieldKey);
    await recordDecisionByKeyboard(page, capField.fieldKey, "EDIT", {
      uncheckAtomIds: [removedCapAtom.atomId],
      joinTypeahead: { typed: "Semicolon", value: "; " },
    });
    await expect(page.locator("#inspector-pane .decision-history-item").first()).toContainText(
      "EditProgram atoms",
    );
    await expect(page.locator("#inspector-pane")).toContainText('Separator: "; "');

    // 8. REJECT → MARK_UNSUPPORTED → REQUEST_EVIDENCE → HIDE supersession chain (optional field).
    const configField = must(
      fields.find((field) => field.fieldKey === M06_E2E_FIELD_KEYS.configuration),
      "configuration field",
    );
    await selectFieldByKeyboard(page, configField.fieldKey);
    for (const decision of ["REJECT", "MARK_UNSUPPORTED", "REQUEST_EVIDENCE", "HIDE"] as const) {
      await recordDecisionByKeyboard(page, configField.fieldKey, decision);
    }
    await expect(page.locator("#inspector-pane .decision-history-item")).toHaveCount(4);

    // 9. REQUEST_CREATOR_CLARIFICATION on an optional field (opens a soft blocker on evaluate).
    await selectFieldByKeyboard(page, M06_E2E_FIELD_KEYS.categories);
    await recordDecisionByKeyboard(
      page,
      M06_E2E_FIELD_KEYS.categories,
      "REQUEST_CREATOR_CLARIFICATION",
    );

    // 10. ACCEPT every remaining material field.
    for (const field of fields) {
      if (special.has(field.fieldKey) || field.fieldKey === conflictField.fieldKey) continue;
      await selectFieldByKeyboard(page, field.fieldKey);
      await recordDecisionByKeyboard(page, field.fieldKey, "ACCEPT");
    }

    // 11. Reviewer note (internal, non-authoritative).
    const noteBody = page.locator("#reviewer-note-body");
    await typeInto(noteBody, REVIEWER_NOTE_BODY);
    const noteOutcome = await submitCommandByKeyboard(
      page,
      page.getByRole("button", { name: "Add Reviewer Note" }),
      { expectReload: true },
    );
    expect(bodyField(noteOutcome.body, "kind")).toBe("ACCEPTED");
    await expect(page.locator("#inspector-pane .note-item")).toContainText(REVIEWER_NOTE_BODY);

    // 12. Evaluate → soft blocker NONMATERIAL_CREATOR_CLARIFICATION opens.
    const evaluateButton = page.getByRole("button", { name: "Evaluate Review Readiness" });
    expect(
      bodyField(
        (await submitCommandByKeyboard(page, evaluateButton, { expectReload: true })).body,
        "kind",
      ),
    ).toBe("ACCEPTED");
    expect(await workspaceState(page)).toBe("OPEN");
    const softBlocker = page.locator(
      '#preview-pane li[data-blocker-severity="SOFT"][data-blocker-state="OPEN"]',
    );
    await expect(softBlocker).toContainText("NONMATERIAL_CREATOR_CLARIFICATION");
    const overrideForm = page.locator('form[data-m06-command-form="OverrideSoftBlocker"]');
    await expect(overrideForm).toHaveCount(1);

    // 13. Soft-blocker override with internal explanation + visible publication note.
    await chooseByTypeahead(
      overrideForm.locator('select[name="reasonCode"]'),
      "CREATOR_INPUT_REQUIRED",
      "CREATOR_INPUT_REQUIRED",
    );
    await typeInto(overrideForm.locator('textarea[name="note"]'), OVERRIDE_INTERNAL_NOTE);
    await typeInto(
      overrideForm.locator('textarea[name="visiblePublicationNote"]'),
      OVERRIDE_VISIBLE_NOTE,
    );
    const overrideOutcome = await submitCommandByKeyboard(
      page,
      overrideForm.getByRole("button", { name: "Record Soft Blocker Override" }),
      { expectReload: true },
    );
    expect(bodyField(overrideOutcome.body, "kind")).toBe("ACCEPTED");
    await expect(softBlocker).toContainText("[OVERRIDDEN]");

    // 14. Re-evaluate → READY_FOR_APPROVAL.
    expect(
      bodyField(
        (await submitCommandByKeyboard(page, evaluateButton, { expectReload: true })).body,
        "kind",
      ),
    ).toBe("ACCEPTED");
    expect(await workspaceState(page)).toBe("READY_FOR_APPROVAL");

    // 15. Two-person separation of duties: the deciding/overriding admin cannot approve.
    const approveButton = page.getByRole("button", { name: "Approve Internal Publication" });
    await expect(approveButton).toBeDisabled();
    await expect(page.locator("#inspector-pane")).toContainText("[SEPARATION OF DUTIES]");
    const sodProbe = await browserFetch(
      page,
      `/internal/editorial-reviews/${encodeURIComponent(reviewId)}/approve`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          [M06_E2E_CSRF_HEADER]: await readCsrfToken(page),
        },
        body: JSON.stringify(await approveFormPayload(page)),
      },
    );
    expect(sodProbe.status).toBe(403);
    expect(bodyField(sodProbe.body, "code")).toBe("SEPARATION_OF_DUTIES_REQUIRED");
    expect((await readCurrentPointer(env)).approvedSnapshotIdOrNull).toBeNull();

    // 16. Second distinct principal (admin2, fresh OIDC MFA) approves by keyboard.
    const approver = await newSignedInPage(
      env,
      browser,
      fixture.principals.admin2.subject,
      reviewUrl,
    );
    const approverPage = approver.page;
    expect(await workspaceState(approverPage)).toBe("READY_FOR_APPROVAL");
    const approveOutcome = await submitCommandByKeyboard(
      approverPage,
      approverPage.getByRole("button", { name: "Approve Internal Publication" }),
      { expectReload: true },
    );
    expect(approveOutcome.status, JSON.stringify(approveOutcome.body)).toBe(200);
    const snapshotId = must(
      bodyField(approveOutcome.body, "createdRecordIdOrNull") as string | null,
      "snapshot id",
    );
    expect((await readCurrentPointer(env)).approvedSnapshotIdOrNull).toBe(snapshotId);

    // 17. Separate immutable Internal Approved Preview rendered from PublicationSnapshotV1.
    const preview = approverPage.locator("#preview-pane");
    await expect(preview).toHaveAttribute("data-preview-mode", "INTERNAL_APPROVED_SNAPSHOT");
    await expect(approverPage.locator("[data-m06-approved-banner]")).toBeVisible();
    await expect(approverPage.locator("[data-m06-unapproved-banner]")).toHaveCount(0);
    await expect(approverPage.locator("body")).not.toContainText(M06_UNAPPROVED_DRAFT_BANNER_TEXT);
    await expect(approverPage.locator("[data-m06-visible-publication-notes]")).toContainText(
      OVERRIDE_VISIBLE_NOTE,
    );
    const bodyText = await approverPage.locator("body").innerText();
    expect(bodyText).not.toContain(REVIEWER_NOTE_BODY);
    expect(bodyText).not.toContain(OVERRIDE_INTERNAL_NOTE);
    expect(bodyText).not.toContain("Internal Confidence");
    const previewText = await preview.innerText();
    const approvedAtomTexts = new Set(
      fields
        .filter((field) => field.fieldKey !== configField.fieldKey)
        .flatMap((field) => field.atoms)
        .filter((atom) => atom.atomId !== removedCapAtom.atomId)
        .map((atom) => atom.text),
    );
    const hiddenAtomTexts = [
      ...configField.atoms.map((atom) => atom.text),
      removedCapAtom.text,
    ].filter((text) => !approvedAtomTexts.has(text));
    expect(hiddenAtomTexts.length).toBeGreaterThan(0);
    for (const hiddenText of hiddenAtomTexts) {
      expect(previewText, `hidden atom leaked: ${hiddenText}`).not.toContain(hiddenText);
    }
    await expect(
      approverPage.locator('form[data-m06-command-form]:not([data-m06-command-form="logout"])'),
    ).toHaveCount(0);
    await expect(approverPage.locator("#inspector-pane")).toContainText("read-only");

    const snapshotQuery = await browserFetch(
      approverPage,
      `/internal/publication-snapshots/${encodeURIComponent(snapshotId)}`,
      { headers: { Accept: "application/json" } },
    );
    expect(snapshotQuery.status).toBe(200);
    expect(bodyField(snapshotQuery.body, "currentStatus")).toBe("INTERNAL_APPROVED");
    const snapshotJson = JSON.stringify(snapshotQuery.body);
    expect(snapshotJson).toContain(OVERRIDE_VISIBLE_NOTE);
    expect(snapshotJson).not.toContain(REVIEWER_NOTE_BODY);
    expect(snapshotJson).not.toContain(OVERRIDE_INTERNAL_NOTE);
    for (const hiddenText of hiddenAtomTexts) {
      expect(snapshotJson).not.toContain(hiddenText);
    }

    // The deciding admin's refreshed view also switches to the immutable approved preview.
    await page.reload();
    await expect(page.locator("#preview-pane")).toHaveAttribute(
      "data-preview-mode",
      "INTERNAL_APPROVED_SNAPSHOT",
    );

    await approver.context.close();
    await admin.context.close();
  });
});
