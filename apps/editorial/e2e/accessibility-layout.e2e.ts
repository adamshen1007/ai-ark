import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import {
  M06_E2E_FIELD_KEYS,
  must,
  newSignedInPage,
  openReviewViaService,
  reviewPath,
  startM06E2eEnvironment,
  workspaceState,
  type M06E2eEnvironmentV1,
  type ReviewDriverV1,
} from "./helpers.js";

interface AxeStateSummaryV1 {
  readonly state: string;
  readonly totalViolations: number;
  readonly serious: number;
  readonly critical: number;
  readonly violationIds: readonly string[];
}

const axeSummaries: AxeStateSummaryV1[] = [];

async function auditWithAxe(page: Page, state: string, include?: string): Promise<void> {
  let builder = new AxeBuilder({ page }).withTags([
    "wcag2a",
    "wcag2aa",
    "wcag21a",
    "wcag21aa",
    "wcag22aa",
    "best-practice",
  ]);
  if (include !== undefined) {
    builder = builder.include(include);
  }
  const results = await builder.analyze();
  const serious = results.violations.filter((violation) => violation.impact === "serious");
  const critical = results.violations.filter((violation) => violation.impact === "critical");
  const summary: AxeStateSummaryV1 = {
    state,
    totalViolations: results.violations.length,
    serious: serious.length,
    critical: critical.length,
    violationIds: results.violations.map(
      (violation) => `${violation.id}:${violation.impact ?? "n/a"}`,
    ),
  };
  axeSummaries.push(summary);
  console.log(`[m06-e2e] axe ${JSON.stringify(summary)} passes=${String(results.passes.length)}`);
  const blocking = [...serious, ...critical].map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    help: violation.help,
    targets: violation.nodes.slice(0, 5).map((node) => node.target.join(" ")),
  }));
  expect(blocking, `serious/critical axe violations in state ${state}`).toEqual([]);
}

interface PaneBoxV1 {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function paneBoxes(page: Page): Promise<{
  readonly source: PaneBoxV1;
  readonly preview: PaneBoxV1;
  readonly inspector: PaneBoxV1;
}> {
  const box = async (selector: string): Promise<PaneBoxV1> =>
    must(await page.locator(selector).boundingBox(), `${selector} bounding box`);
  return {
    source: await box("#source-pane"),
    preview: await box("#preview-pane"),
    inspector: await box("#inspector-pane"),
  };
}

function overlaps(a: PaneBoxV1, b: PaneBoxV1): boolean {
  const tolerance = 0.5;
  return (
    a.x + a.width - tolerance > b.x &&
    b.x + b.width - tolerance > a.x &&
    a.y + a.height - tolerance > b.y &&
    b.y + b.height - tolerance > a.y
  );
}

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}

async function focusIndicator(page: Page): Promise<{
  readonly tag: string;
  readonly id: string;
  readonly text: string;
  readonly outlineStyle: string;
  readonly outlineWidth: number;
  readonly boxShadow: string;
  readonly inViewport: boolean;
}> {
  return page.evaluate(() => {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement)) {
      return {
        tag: "none",
        id: "",
        text: "",
        outlineStyle: "none",
        outlineWidth: 0,
        boxShadow: "none",
        inViewport: false,
      };
    }
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      tag: element.tagName.toLowerCase(),
      id: element.id,
      text: element.textContent.trim().slice(0, 60),
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth),
      boxShadow: style.boxShadow,
      inViewport:
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.right > 0 &&
        rect.top < window.innerHeight &&
        rect.left < window.innerWidth,
    };
  });
}

test.describe("M06 accessibility, responsive layout, and keyboard focus (§11, §14 #12, M06-AC-11)", () => {
  test.describe.configure({ mode: "serial", timeout: 300_000 });

  let env: M06E2eEnvironmentV1;
  let driver: ReviewDriverV1;
  let reviewUrl: string;

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    env = await startM06E2eEnvironment();
    console.log(`[m06-e2e] accessibility environment timings ${JSON.stringify(env.timings)}`);
    driver = await openReviewViaService(env);
    reviewUrl = reviewPath(driver.reviewId);
  });

  test.afterAll(async () => {
    console.log(`[m06-e2e] axe summary ${JSON.stringify(axeSummaries)}`);
    await (env as M06E2eEnvironmentV1 | undefined)?.close();
  });

  test("1280×800 three-pane layout with axe audit of the unapproved draft view and inspector controls", async ({
    browser,
  }) => {
    const { context, page } = await newSignedInPage(
      env,
      browser,
      env.fixture.principals.admin.subject,
      reviewUrl,
      { viewport: { width: 1280, height: 800 } },
    );
    const boxes = await paneBoxes(page);
    // Side-by-side: Source (left) → Preview (center) → Inspector (right), aligned top edge.
    expect(boxes.source.x + boxes.source.width).toBeLessThanOrEqual(boxes.preview.x + 0.5);
    expect(boxes.preview.x + boxes.preview.width).toBeLessThanOrEqual(boxes.inspector.x + 0.5);
    expect(Math.abs(boxes.source.y - boxes.preview.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(boxes.preview.y - boxes.inspector.y)).toBeLessThanOrEqual(1);
    expect(boxes.inspector.x + boxes.inspector.width).toBeLessThanOrEqual(1280 + 0.5);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    await expect(page.locator("main#editorial-main")).toHaveCount(1);
    await expect(page.locator("header[role='banner']")).toHaveCount(1);
    await expect(page.locator("#editorial-live-status")).toHaveAttribute(
      "aria-live",
      /polite|assertive/u,
    );

    await auditWithAxe(page, "unapproved-draft:full-page");
    await auditWithAxe(page, "unapproved-draft:source-pane", "#source-pane");
    await auditWithAxe(page, "unapproved-draft:preview-pane", "#preview-pane");

    // Inspector controls for the selected EDIT-capable field (radios, atom checkboxes, separator).
    await page.goto(reviewPath(driver.reviewId, { field: M06_E2E_FIELD_KEYS.capabilities }));
    await expect(page.locator('input[name="decision"]')).toHaveCount(7);
    await expect(page.locator('input[name="selectedAtomIds"]').first()).toBeVisible();
    await auditWithAxe(page, "inspector-controls:inspector-pane", "#inspector-pane");
    await auditWithAxe(page, "inspector-controls:full-page");

    // Retained source document selected (plain-text viewer + pagination control).
    await page.goto(reviewPath(driver.reviewId, { doc: "document-m06-multipage" }));
    await expect(page.locator('[data-m06-source-viewer="plain-text"]')).toBeVisible();
    await auditWithAxe(page, "source-document-window:full-page");
    await context.close();
  });

  test("200% browser zoom at 1280×800 keeps all panes usable without clipping or overlap", async ({
    browser,
  }) => {
    // 200% zoom of a 1280×800 window == 640×400 CSS-pixel layout viewport at devicePixelRatio 2.
    const { context, page } = await newSignedInPage(
      env,
      browser,
      env.fixture.principals.admin.subject,
      reviewUrl,
      { viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 },
    );
    expect(await page.evaluate(() => window.devicePixelRatio)).toBe(2);
    expect(await page.evaluate(() => window.innerWidth)).toBe(640);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    const boxes = await paneBoxes(page);
    expect(overlaps(boxes.source, boxes.preview)).toBe(false);
    expect(overlaps(boxes.preview, boxes.inspector)).toBe(false);
    expect(overlaps(boxes.source, boxes.inspector)).toBe(false);
    for (const pane of [boxes.source, boxes.preview, boxes.inspector]) {
      expect(pane.width).toBeGreaterThan(200);
      expect(pane.x).toBeGreaterThanOrEqual(-0.5);
      expect(pane.x + pane.width).toBeLessThanOrEqual(640 + 0.5);
    }
    // No clipped (overflow-hidden) content inside panes, and key controls reachable by scrolling.
    const clipped = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("#editorial-main *"))
        .filter((element) => {
          const style = getComputedStyle(element);
          return (
            (style.overflowX === "hidden" || style.overflowX === "clip") &&
            element.scrollWidth > element.clientWidth + 1
          );
        })
        .map((element) => element.tagName + (element.id === "" ? "" : `#${element.id}`)),
    );
    expect(clipped).toEqual([]);
    for (const name of [
      "Record Field Decision",
      "Evaluate Review Readiness",
      "Add Reviewer Note",
    ]) {
      const control = page.getByRole("button", { name });
      await control.scrollIntoViewIfNeeded();
      await expect(control).toBeInViewport();
    }
    await auditWithAxe(page, "zoom-200:full-page");
    await context.close();
  });

  test("899×900 single-column order is Source → Preview → Inspector in DOM and visual order", async ({
    browser,
  }) => {
    const { context, page } = await newSignedInPage(
      env,
      browser,
      env.fixture.principals.admin.subject,
      reviewUrl,
      { viewport: { width: 899, height: 900 } },
    );
    const boxes = await paneBoxes(page);
    expect(Math.abs(boxes.source.x - boxes.preview.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(boxes.preview.x - boxes.inspector.x)).toBeLessThanOrEqual(1);
    expect(boxes.source.y + boxes.source.height).toBeLessThanOrEqual(boxes.preview.y + 0.5);
    expect(boxes.preview.y + boxes.preview.height).toBeLessThanOrEqual(boxes.inspector.y + 0.5);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    const domOrder = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#editorial-main > section")).map(
        (section) => section.id,
      ),
    );
    expect(domOrder).toEqual(["source-pane", "preview-pane", "inspector-pane"]);
    const gridColumns = await page
      .locator("#editorial-main")
      .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length);
    expect(gridColumns).toBe(1);
    await auditWithAxe(page, "single-column-899:full-page");
    await context.close();
  });

  test("keyboard-only Tab traversal, skip links, and visible focus indicators", async ({
    browser,
  }) => {
    const { context, page } = await newSignedInPage(
      env,
      browser,
      env.fixture.principals.admin.subject,
      reviewUrl,
      { viewport: { width: 1280, height: 800 } },
    );
    await page.goto(reviewUrl);
    // First Tab reveals the first skip link with a visible focus ring.
    await page.keyboard.press("Tab");
    let focus = await focusIndicator(page);
    expect(focus.tag).toBe("a");
    expect(focus.text).toBe("Skip to Source Pane");
    expect(focus.inViewport).toBe(true);
    expect(focus.outlineStyle).not.toBe("none");
    expect(focus.outlineWidth).toBeGreaterThanOrEqual(2);

    await page.keyboard.press("Tab");
    expect((await focusIndicator(page)).text).toBe("Skip to Preview Pane");
    await page.keyboard.press("Tab");
    expect((await focusIndicator(page)).text).toBe("Skip to Inspector Pane");
    await page.keyboard.press("Enter");
    await expect(page.locator("#inspector-pane")).toBeFocused();
    expect(new URL(page.url()).hash).toBe("#inspector-pane");

    // Skip to preview, then Tab continues inside the preview pane.
    await page.goto(reviewUrl);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(page.locator("#preview-pane")).toBeFocused();
    await page.keyboard.press("Tab");
    expect(
      await page.evaluate(() => document.activeElement?.closest("#preview-pane") !== null),
    ).toBe(true);

    // Every one of the first 40 Tab stops shows a visible focus indicator.
    await page.goto(reviewUrl);
    const visited: string[] = [];
    for (let index = 0; index < 40; index += 1) {
      await page.keyboard.press("Tab");
      focus = await focusIndicator(page);
      if (focus.tag === "body" || focus.tag === "none") break;
      visited.push(`${focus.tag}${focus.id === "" ? "" : `#${focus.id}`}`);
      const visible =
        (focus.outlineStyle !== "none" && focus.outlineWidth >= 2) || focus.boxShadow !== "none";
      expect(visible, `focus indicator for ${focus.tag} "${focus.text}"`).toBe(true);
      expect(focus.inViewport, `focused ${focus.tag} "${focus.text}" scrolled into view`).toBe(
        true,
      );
    }
    expect(visited.length).toBeGreaterThanOrEqual(10);

    // Arrow-key traversal inside the draft field list.
    const firstFieldLink = page.locator("#preview-pane a[data-m06-select-field]").first();
    await firstFieldLink.focus();
    await page.keyboard.press("ArrowDown");
    expect(
      await page.evaluate(
        () => document.activeElement?.closest("[data-m06-keyboard-list]") !== null,
      ),
    ).toBe(true);
    await expect(firstFieldLink).not.toBeFocused();
    await context.close();
  });

  test("reduced motion and forced-colors (high contrast) emulation", async ({ browser }) => {
    const { context, page } = await newSignedInPage(
      env,
      browser,
      env.fixture.principals.admin.subject,
      reviewUrl,
      { viewport: { width: 1280, height: 800 }, reducedMotion: "reduce", forcedColors: "active" },
    );
    expect(
      await page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches),
    ).toBe(true);
    expect(await page.evaluate(() => window.matchMedia("(forced-colors: active)").matches)).toBe(
      true,
    );
    const longMotion = await page.evaluate(() => {
      const toSeconds = (value: string): number =>
        Math.max(
          ...value.split(",").map((part) => {
            const trimmed = part.trim();
            return trimmed.endsWith("ms")
              ? Number.parseFloat(trimmed) / 1000
              : Number.parseFloat(trimmed);
          }),
        );
      return Array.from(document.querySelectorAll<HTMLElement>("*"))
        .filter((element) => {
          const style = getComputedStyle(element);
          return (
            toSeconds(style.transitionDuration) > 0.01 || toSeconds(style.animationDuration) > 0.01
          );
        })
        .map((element) => element.tagName);
    });
    expect(longMotion).toEqual([]);

    await page.keyboard.press("Tab");
    const focus = await focusIndicator(page);
    expect(focus.outlineStyle).not.toBe("none");
    expect(focus.outlineWidth).toBeGreaterThanOrEqual(2);
    // Banners and badges remain distinguishable without color (text labels present).
    await expect(page.locator("[data-m06-unapproved-banner]")).toContainText("[UNAPPROVED DRAFT]");
    await auditWithAxe(page, "forced-colors-reduced-motion:full-page");
    await context.close();
  });

  test("blocker/override state and internal approved preview pass axe with zero serious/critical violations", async ({
    browser,
  }) => {
    // Drive the review via the M06 services: decisions by EDITOR/TECHNICAL_REVIEWER, a
    // creator-clarification soft blocker, an ADMIN override, and approval by admin2.
    await driver.decideAllAccept([M06_E2E_FIELD_KEYS.categories]);
    await driver.decide(
      env.fixture.principals.editor.actorContext,
      M06_E2E_FIELD_KEYS.categories,
      "REQUEST_CREATOR_CLARIFICATION",
      "CREATOR_INPUT_REQUIRED",
    );
    await driver.evaluate();

    const { context, page } = await newSignedInPage(
      env,
      browser,
      env.fixture.principals.admin.subject,
      reviewUrl,
      { viewport: { width: 1280, height: 800 } },
    );
    await expect(
      page.locator('#preview-pane li[data-blocker-severity="SOFT"][data-blocker-state="OPEN"]'),
    ).toContainText("NONMATERIAL_CREATOR_CLARIFICATION");
    await expect(page.locator('form[data-m06-command-form="OverrideSoftBlocker"]')).toHaveCount(1);
    await auditWithAxe(page, "soft-blocker-open:full-page");
    await auditWithAxe(page, "soft-blocker-open:inspector-pane", "#inspector-pane");

    await driver.overrideOpenSoftBlocker(
      "NONMATERIAL_CREATOR_CLARIFICATION",
      "Optional category metadata excluded pending creator clarification",
    );
    await driver.evaluate();
    await page.reload();
    expect(await workspaceState(page)).toBe("READY_FOR_APPROVAL");
    await expect(page.locator("#preview-pane")).toContainText("[OVERRIDDEN]");
    await auditWithAxe(page, "soft-blocker-overridden-ready:full-page");

    await driver.approve(env.fixture.principals.admin2.actorContext);
    await page.reload();
    await expect(page.locator("#preview-pane")).toHaveAttribute(
      "data-preview-mode",
      "INTERNAL_APPROVED_SNAPSHOT",
    );
    await auditWithAxe(page, "internal-approved-preview:full-page");
    await auditWithAxe(page, "internal-approved-preview:preview-pane", "#preview-pane");

    // Approved preview at the 899px single-column breakpoint as well.
    await page.setViewportSize({ width: 899, height: 900 });
    await auditWithAxe(page, "internal-approved-preview-899:full-page");
    await context.close();

    const totalSerious = axeSummaries.reduce((sum, entry) => sum + entry.serious, 0);
    const totalCritical = axeSummaries.reduce((sum, entry) => sum + entry.critical, 0);
    expect(totalSerious).toBe(0);
    expect(totalCritical).toBe(0);
  });
});
