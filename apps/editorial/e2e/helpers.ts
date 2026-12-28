import { createHash } from "node:crypto";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";

import {
  canonicalJsonM03,
  compareUnsignedUtf8,
  StructuredExtractionBundleV2Schema,
  type M06MaterialFieldKey,
} from "@ai-ark/contracts";
import { M06EditorialServiceV1 } from "@ai-ark/editorial";
import { M06PublicationServiceV1 } from "@ai-ark/publication";
import { generateOpaqueId, type M06ActorSessionContextV1 } from "@ai-ark/security";
import {
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";

// Workspace `dist` imports: `pnpm build` must run first (scripts/run-e2e.mjs fails closed otherwise).
import { recomputeM03OutputFingerprint } from "../../../packages/evidence/dist/index.js";
import {
  createM06DeterministicDraftClosureFixture,
  createM06MultiAtomBundleFixture,
  EphemeralPostgresHarness,
  FakeOidcIssuerServerV1,
  M06_RETAINED_SOURCE_FIXTURE_IDS,
  seedM06PostgresFixture,
  type M06VerifiedDraftClosureFixtureV1,
  type SeededM06PostgresFixtureV1,
} from "../../../packages/testing/dist/index.js";
import {
  startEditorialTestServer,
  type RunningEditorialTestServerV1,
} from "../dist/test-server.js";

export const M06_E2E_CLIENT_ID = "ai-ark-m06-editorial-e2e-client" as const;
export const M06_E2E_SESSION_COOKIE = "m06-test-session" as const;
export const M06_E2E_CSRF_HEADER = "X-M06-CSRF-Token" as const;
export const M06_E2E_MFA_ACR = "urn:m06:mfa" as const;

/** Untrusted XSS/HTML/script payload required by §14 #4/#7 and M06-AC-11. */
export const M06_E2E_XSS_PAYLOAD =
  "<script>window.__xss=1</script><img src=x onerror=window.__xss=2>" as const;

export const M06_E2E_XSS_DOCUMENT_ID = "document-m06-e2e-untrusted-html" as const;
export const M06_E2E_XSS_ENTRY_ID = "entry-m06-e2e-untrusted-html" as const;
export const M06_E2E_XSS_DOCUMENT_PATH = "docs/untrusted-html-payload.md" as const;

export const M06_E2E_FIELD_KEYS = Object.freeze({
  capabilities: "CAPABILITIES/capabilities/items[*].text",
  categories: "IDENTITY/categories/items[*].text",
  configuration: "INSTALLATION/configuration/items[*].text",
} as const);

export const M06_E2E_SOURCE_IDS = M06_RETAINED_SOURCE_FIXTURE_IDS;

type DerivedFieldV1 = M06VerifiedDraftClosureFixtureV1["derivedFields"]["fields"][number];

export interface M06E2eEnvironmentV1 {
  readonly oidc: FakeOidcIssuerServerV1;
  readonly harness: EphemeralPostgresHarness;
  readonly fixture: SeededM06PostgresFixtureV1;
  readonly server: RunningEditorialTestServerV1;
  readonly baseUrl: string;
  readonly editorialService: M06EditorialServiceV1;
  readonly publicationService: M06PublicationServiceV1;
  readonly fields: readonly DerivedFieldV1[];
  readonly timings: Readonly<Record<string, number>>;
  readonly close: () => Promise<void>;
}

export function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`M06_E2E_EXPECTED_VALUE:${label}`);
  }
  return value;
}

async function reserveLoopbackPort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => {
    probe.close(() => {
      resolve();
    });
  });
  return port;
}

const sha256Hex = (value: string | Uint8Array): string =>
  createHash("sha256").update(value).digest("hex");

/**
 * Builds a verified M05 deterministic draft closure whose optional `categories`
 * field is bound to a dedicated non-shared `SNAPSHOT_METADATA` (`description`)
 * source reference. Because none of `categories`'s EvidenceItems are shared with
 * retained fields, recording `REQUEST_CREATOR_CLARIFICATION` on `categories`
 * legitimately triggers the soft `NONMATERIAL_CREATOR_CLARIFICATION` blocker (§8).
 */
async function createE2eDraftClosureFixture(): Promise<M06VerifiedDraftClosureFixtureV1> {
  const base = await createM06MultiAtomBundleFixture();
  const repoRef = must(
    base.sourceReferences.find(
      (ref) => ref.kind === "SNAPSHOT_METADATA" && ref.locator.type === "REPOSITORY_FIELD",
    ),
    "repository metadata source reference",
  );
  const { id: _ignoredRefId, ...refRest } = structuredClone(repoRef);
  void _ignoredRefId;
  const dedicatedPayload = {
    ...refRest,
    locator: { type: "REPOSITORY_FIELD" as const, metadataKey: "description" as const },
  };
  const dedicatedId = `src_${sha256Hex(canonicalJsonM03(dedicatedPayload))}`;
  const dedicatedRef = { ...dedicatedPayload, id: dedicatedId };
  const nextSourceRefs = [...base.sourceReferences, dedicatedRef].sort((left, right) =>
    compareUnsignedUtf8(left.id, right.id),
  );

  const categoryCandidateIds: string[] = [];
  const nextCandidates = base.deterministicCandidates
    .map((candidate) => {
      if (candidate.fieldKey !== "categories") return candidate;
      const {
        id: _ignoredId,
        candidateFingerprint: _ignoredFp,
        ...payload
      } = structuredClone(candidate);
      void _ignoredId;
      void _ignoredFp;
      const rawValue = payload.value as Record<string, unknown>;
      const updatedPayload = {
        ...payload,
        sourceReferenceIds: [dedicatedId],
        value: { ...rawValue, sourceReferenceIds: [dedicatedId] },
      };
      const candidateFingerprint = sha256Hex(canonicalJsonM03(updatedPayload));
      const id = `cand_${candidateFingerprint}`;
      categoryCandidateIds.push(id);
      return { ...updatedPayload, id, candidateFingerprint };
    })
    .sort((left, right) => compareUnsignedUtf8(left.id, right.id));

  const nextFields = base.fields.map((field) => {
    if (field.fieldKey !== "categories") return field;
    const copy = structuredClone(field);
    const items = (copy.value as readonly Record<string, unknown>[]).map((item) => ({
      ...item,
      sourceReferenceIds: [dedicatedId],
    }));
    return {
      ...copy,
      value: items,
      deterministicCandidateIds: [...categoryCandidateIds].sort(compareUnsignedUtf8),
      evidenceIds: [dedicatedId],
    };
  });

  const withoutFingerprint = {
    ...base,
    sourceReferences: nextSourceRefs,
    deterministicCandidates: nextCandidates,
    fields: nextFields,
  };
  const bundle = StructuredExtractionBundleV2Schema.parse({
    ...withoutFingerprint,
    outputFingerprint: recomputeM03OutputFingerprint(withoutFingerprint),
  });
  return createM06DeterministicDraftClosureFixture({ bundle });
}

/**
 * Appends one additional retained M01 UTF-8 document whose plain-text content is the
 * untrusted XSS/HTML/script payload. The bytes are written to the same deterministic
 * object store the loopback server reads, under the content-addressed key that the
 * M06 source-evidence adapter recomputes and verifies.
 */
async function insertUntrustedHtmlRetainedDocument(
  fixture: SeededM06PostgresFixtureV1,
): Promise<void> {
  const content = [
    "# Untrusted acquired document",
    M06_E2E_XSS_PAYLOAD,
    '<a href="javascript:window.__xss=3">untrusted link</a>',
    "<style>body{display:none}</style>",
    "End of untrusted payload.",
  ].join("\n");
  const bytes = Buffer.from(content, "utf8");
  const contentFingerprint = sha256Hex(bytes);
  await fixture.retainedSource.storage.putIfAbsent({
    key: `source-files/sha256/${contentFingerprint.slice(0, 2)}/${contentFingerprint}`,
    bytes,
    contentType: "text/plain; charset=utf-8",
    sha256: contentFingerprint,
  });
  if (!/^[a-z][a-z0-9_]{0,62}$/u.test(fixture.schema)) {
    throw new Error("M06_E2E_INVALID_SCHEMA");
  }
  const client = await fixture.pools.owner.connect();
  try {
    await client.query(`SET search_path TO "${fixture.schema}", public`);
    await client.query(
      `INSERT INTO m01_source_entries
         (id, source_snapshot_id, original_path, normalized_path, entry_kind, byte_length,
          disposition, reason_codes, content_fingerprint)
       VALUES ($1, $2, $3, $3, 'file', $4, 'ACQUIRED', '[]'::jsonb, $5)`,
      [
        M06_E2E_XSS_ENTRY_ID,
        fixture.ids.sourceSnapshotId,
        M06_E2E_XSS_DOCUMENT_PATH,
        bytes.byteLength,
        contentFingerprint,
      ],
    );
    await client.query(
      `INSERT INTO m01_source_documents
         (id, source_snapshot_id, source_entry_id, document_type, encoding, line_count,
          content_fingerprint)
       VALUES ($1, $2, $3, 'UTF8_TEXT', 'utf-8', $4, $5)`,
      [
        M06_E2E_XSS_DOCUMENT_ID,
        fixture.ids.sourceSnapshotId,
        M06_E2E_XSS_ENTRY_ID,
        content.split("\n").length,
        contentFingerprint,
      ],
    );
  } finally {
    client.release();
  }
}

/**
 * Starts the complete fail-closed loopback E2E environment:
 * FakeOidcIssuerServerV1 (real PKCE/state/nonce redirect flow) → disposable
 * EphemeralPostgresHarness with migrations 001–005 and a verified M01→M05 lineage
 * (seedM06PostgresFixture) → DeterministicObjectStorage retained source objects →
 * `apps/editorial/test-server.ts` with the real OidcAuthenticatorV1 (no test
 * authenticator) on an exact loopback origin, then verifies `/internal/health`.
 */
export async function startM06E2eEnvironment(): Promise<M06E2eEnvironmentV1> {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("M06 E2E requires NODE_ENV=test (set by scripts/run-e2e.mjs)");
  }
  const timings: Record<string, number> = {};
  const startedAt = Date.now();
  const oidc = new FakeOidcIssuerServerV1();
  await oidc.start();
  timings.oidcIssuerMs = Date.now() - startedAt;

  const harness = new EphemeralPostgresHarness();
  let fixture: SeededM06PostgresFixtureV1 | undefined;
  let server: RunningEditorialTestServerV1 | undefined;
  try {
    const seedStart = Date.now();
    const draftFixture = await createE2eDraftClosureFixture();
    fixture = await seedM06PostgresFixture(harness, { issuer: oidc.issuer, draftFixture });
    await insertUntrustedHtmlRetainedDocument(fixture);
    timings.postgresSeedMs = Date.now() - seedStart;

    const serverStart = Date.now();
    const port = await reserveLoopbackPort();
    const baseUrl = `http://127.0.0.1:${String(port)}`;
    const redirectUri = `${baseUrl}/auth/oidc/callback`;
    const bundle = fixture.runtimeBundle;
    server = await startEditorialTestServer({
      allowTestAuthenticator: false,
      host: "127.0.0.1",
      port,
      oidcIssuers: [
        oidc.createOidcIssuerConfig({
          clientId: M06_E2E_CLIENT_ID,
          redirectUri,
          requiredMfaAcrValues: [M06_E2E_MFA_ACR],
        }),
      ],
      oidcRedirectUri: redirectUri,
      processSecret: "m06-e2e-process-secret-256-bit-loopback-only-value",
      cursorHmacSecret: fixture.cursorHmacSecret,
      historicalDraftClosurePort: fixture.historicalDraftReadPort,
      portsOverride: {
        txPort: bundle.transactionPort,
        authStore: bundle.authStore,
        auditStore: bundle.auditStore,
        editorialStore: bundle.editorialStore,
        publicationStore: bundle.publicationStore,
        identityClosurePort: bundle.identityClosurePort,
        sourceEvidenceReadPort: bundle.sourceEvidencePort,
      },
    });
    if (server.baseUrl !== baseUrl || server.allowedOrigin !== baseUrl) {
      throw new Error(`M06_E2E_ORIGIN_MISMATCH:${server.baseUrl}`);
    }
    if (server.testAuthenticatorOrNull !== null) {
      throw new Error("M06_E2E_TEST_AUTHENTICATOR_MUST_BE_DISABLED");
    }
    const health = await fetch(`${baseUrl}/internal/health`);
    if (health.status !== 200) {
      throw new Error(`M06_E2E_HEALTH_FAILED:${String(health.status)}`);
    }
    timings.serverStartMs = Date.now() - serverStart;
    timings.totalEnvironmentMs = Date.now() - startedAt;

    const editorialService = new M06EditorialServiceV1({
      txPort: bundle.transactionPort,
      editorialStore: bundle.editorialStore,
      authStore: bundle.authStore,
      auditStore: bundle.auditStore,
      historicalDraftClosurePort: fixture.historicalDraftReadPort,
      identityApprovalClosurePort: bundle.identityClosurePort,
      sourceEvidenceReadPort: bundle.sourceEvidencePort,
    });
    const publicationService = new M06PublicationServiceV1({
      txPort: bundle.transactionPort,
      publicationStore: bundle.publicationStore,
      editorialStore: bundle.editorialStore,
      authStore: bundle.authStore,
      auditStore: bundle.auditStore,
      identityApprovalClosurePort: bundle.identityClosurePort,
      sourceEvidenceReadPort: bundle.sourceEvidencePort,
    });

    const runningServer = server;
    const seededFixture = fixture;
    return {
      oidc,
      harness,
      fixture: seededFixture,
      server: runningServer,
      baseUrl,
      editorialService,
      publicationService,
      fields: seededFixture.draftFixture.derivedFields.fields,
      timings,
      close: async () => {
        await runningServer.close().catch(() => undefined);
        await seededFixture.cleanup().catch(() => undefined);
        await harness.stop().catch(() => undefined);
        await oidc.stop().catch(() => undefined);
      },
    };
  } catch (error) {
    await server?.close().catch(() => undefined);
    await fixture?.cleanup().catch(() => undefined);
    await harness.stop().catch(() => undefined);
    await oidc.stop().catch(() => undefined);
    throw error;
  }
}

export function reviewPath(reviewId: string, query?: Readonly<Record<string, string>>): string {
  const base = `/internal/editorial-reviews/${encodeURIComponent(reviewId)}`;
  if (query === undefined) return base;
  const params = new URLSearchParams(query);
  return `${base}?${params.toString()}`;
}

/**
 * Real browser OIDC authorization-code + PKCE sign-in: GET /auth/oidc/start →
 * 303 to the fake issuer /authorize → 302 to /auth/oidc/callback (state, code, iss) →
 * server-side token exchange/JWT verification → 303 to the return target with the
 * HttpOnly SameSite=Strict `m06-test-session` cookie.
 */
export async function signInViaOidc(
  env: M06E2eEnvironmentV1,
  page: Page,
  subject: string,
  returnTarget: string,
): Promise<void> {
  env.oidc.queueNextAuthorizeIdentity({
    subject,
    acrOrNull: M06_E2E_MFA_ACR,
    amr: ["pwd", "mfa", "hwk"],
    lifetimeSeconds: 3600,
  });
  const response = await page.goto(
    `${env.baseUrl}/auth/oidc/start?returnTarget=${encodeURIComponent(returnTarget)}`,
  );
  const expectedStatus = returnTarget === "/" ? 404 : 200;
  expect(response?.status(), "OIDC sign-in must land on the return target").toBe(expectedStatus);
  expect(new URL(page.url()).pathname).toBe(returnTarget.split("?")[0]);
  const cookies = await page.context().cookies(env.baseUrl);
  const session = cookies.find((cookie) => cookie.name === M06_E2E_SESSION_COOKIE);
  expect(session, "m06-test-session cookie must be set").toBeDefined();
  expect(session?.httpOnly).toBe(true);
  expect(session?.sameSite).toBe("Strict");
}

const COMMAND_OBSERVER_STORAGE_KEY = "__m06_e2e_last_command" as const;

/**
 * Test-only observation hook (Playwright init script, not application code): records the
 * JSON command result in sessionStorage before the progressive client receives it, so the
 * outcome survives the client's immediate `location.reload()` canonical refresh.
 */
function installCommandObserver(storageKey: string): void {
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const response = await originalFetch(input, init);
    if ((init?.method ?? "GET").toUpperCase() === "POST") {
      try {
        const body = (await response.clone().json()) as unknown;
        sessionStorage.setItem(storageKey, JSON.stringify({ status: response.status, body }));
      } catch {
        sessionStorage.setItem(storageKey, JSON.stringify({ status: response.status, body: null }));
      }
    }
    return response;
  };
}

export async function newObservedContext(
  env: M06E2eEnvironmentV1,
  browser: Browser,
  contextOptions: Parameters<Browser["newContext"]>[0] = {},
): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL: env.baseUrl, ...contextOptions });
  await context.addInitScript(installCommandObserver, COMMAND_OBSERVER_STORAGE_KEY);
  return context;
}

export async function newSignedInPage(
  env: M06E2eEnvironmentV1,
  browser: Browser,
  subject: string,
  returnTarget: string,
  contextOptions: Parameters<Browser["newContext"]>[0] = {},
): Promise<{ readonly context: BrowserContext; readonly page: Page }> {
  const context = await newObservedContext(env, browser, contextOptions);
  const page = await context.newPage();
  await signInViaOidc(env, page, subject, returnTarget);
  return { context, page };
}

export async function readCsrfToken(page: Page): Promise<string> {
  const token = await page.locator('meta[name="m06-csrf-token"]').getAttribute("content");
  expect(token ?? "", "CSRF meta token must be present").toMatch(/^.{16,}$/u);
  return token ?? "";
}

export interface BrowserFetchResultV1 {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

/** Same-origin `fetch` executed inside the real browser page (real cookies + Origin). */
export async function browserFetch(
  page: Page,
  path: string,
  init: {
    readonly method?: "GET" | "POST";
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
  } = {},
): Promise<BrowserFetchResultV1> {
  return page.evaluate(
    async ({ path: targetPath, method, headers, body }) => {
      const response = await fetch(targetPath, {
        method,
        credentials: "same-origin",
        headers,
        ...(body === null ? {} : { body }),
      });
      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = text;
      }
      const headerRecord: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headerRecord[key] = value;
      });
      return { status: response.status, headers: headerRecord, body: parsed };
    },
    {
      path,
      method: init.method ?? "GET",
      headers: { ...(init.headers ?? {}) },
      body: init.body ?? null,
    },
  );
}

export function bodyField(body: unknown, key: string): unknown {
  if (body === null || typeof body !== "object") return undefined;
  return (body as Record<string, unknown>)[key];
}

/** Focuses an element without a pointer and presses a key (keyboard-only interaction). */
export async function pressOn(locator: Locator, key: string): Promise<void> {
  await locator.focus();
  await expect(locator).toBeFocused();
  await locator.page().keyboard.press(key);
}

/** Selects a closed `<select>` option by keyboard type-ahead and verifies the value. */
export async function chooseByTypeahead(
  select: Locator,
  typedText: string,
  expectedValue: string,
): Promise<void> {
  await select.focus();
  await expect(select).toBeFocused();
  await select.page().keyboard.type(typedText);
  await expect(select).toHaveValue(expectedValue);
}

export async function typeInto(locator: Locator, text: string): Promise<void> {
  await locator.focus();
  await expect(locator).toBeFocused();
  await locator.page().keyboard.type(text);
  await expect(locator).toHaveValue(text);
}

export interface CommandOutcomeV1 {
  readonly status: number;
  readonly body: unknown;
}

/**
 * Activates a progressive-enhancement command submit button with the keyboard,
 * captures the JSON command result, and (for ACCEPTED/conflict outcomes) waits
 * for the canonical server refresh (location.reload()).
 */
export async function submitCommandByKeyboard(
  page: Page,
  submitButton: Locator,
  options: { readonly expectReload: boolean },
): Promise<CommandOutcomeV1> {
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.startsWith("/internal/"),
  );
  await page.evaluate((key) => {
    sessionStorage.removeItem(key);
  }, COMMAND_OBSERVER_STORAGE_KEY);
  await expect(submitButton).toBeEnabled();
  const loadPromise: Promise<"LOADED" | "TIMEOUT"> = options.expectReload
    ? page.waitForEvent("load", { timeout: 20_000 }).then(
        () => "LOADED" as const,
        () => "TIMEOUT" as const,
      )
    : Promise.resolve("TIMEOUT" as const);
  await pressOn(submitButton, "Enter");
  const response = await responsePromise;
  if (options.expectReload) {
    const rejectedPromise: Promise<"REJECTED" | "TIMEOUT"> = page
      .locator("#editorial-live-status")
      .filter({ hasText: /Rejected|failed|error/iu })
      .waitFor({ timeout: 20_000 })
      .then(
        () => "REJECTED" as const,
        () => "TIMEOUT" as const,
      );
    const outcome = await Promise.race([loadPromise, rejectedPromise]);
    if (outcome !== "LOADED") {
      const liveText = await page.locator("#editorial-live-status").innerText();
      throw new Error(`M06_E2E_COMMAND_NOT_ACCEPTED:${String(response.status())}:${liveText}`);
    }
    await page.waitForLoadState("load");
  } else {
    await page
      .locator("#editorial-live-status")
      .filter({ hasText: /Rejected|failed|error|Accepted/iu })
      .waitFor({ timeout: 20_000 });
  }
  const observed = await page.evaluate(
    (key) => sessionStorage.getItem(key),
    COMMAND_OBSERVER_STORAGE_KEY,
  );
  const parsed = JSON.parse(must(observed, "observed command result")) as {
    readonly status: number;
    readonly body: unknown;
  };
  expect(parsed.status).toBe(response.status());
  return { status: response.status(), body: parsed.body };
}

export async function navigateByKeyboard(page: Page, link: Locator): Promise<void> {
  const loadPromise = page.waitForEvent("load");
  await pressOn(link, "Enter");
  await loadPromise;
  await page.waitForLoadState("load");
}

export function fieldSelectLink(page: Page, fieldKey: string): Locator {
  return page.locator(`#preview-pane a[data-m06-select-field="${fieldKey}"]`);
}

export function decisionForm(page: Page, fieldKey: string): Locator {
  return page.locator(
    `#inspector-pane form[data-m06-command-form="RecordFieldDecision"][data-field-key="${fieldKey}"]`,
  );
}

export async function workspaceState(page: Page): Promise<string | null> {
  return page.locator("[data-m06-workspace]").getAttribute("data-review-state");
}

/* -------------------------------------------------------------------------- */
/* Service-level setup drivers (state preparation outside the browser under test) */
/* -------------------------------------------------------------------------- */

interface VersionedResultV1 {
  readonly kind: string;
  readonly code?: string;
  readonly objectId?: string;
  readonly createdRecordIdOrNull?: string | null;
  readonly versions?: {
    readonly reviewVersionOrNull?: number | null;
    readonly decisionSetVersionOrNull?: number | null;
    readonly blockerSetVersionOrNull?: number | null;
    readonly noteSetVersionOrNull?: number | null;
    readonly overrideSetVersionOrNull?: number | null;
    readonly fieldVersionOrNull?: number | null;
    readonly pointerVersionOrNull?: number | null;
  };
}

function asVersioned(result: unknown, label: string): VersionedResultV1 {
  const typed = result as VersionedResultV1;
  if (typed.kind !== "ACCEPTED") {
    throw new Error(`M06_E2E_SETUP_COMMAND_FAILED:${label}:${JSON.stringify(result)}`);
  }
  return typed;
}

export interface ReviewDriverV1 {
  readonly reviewId: string;
  readonly decide: (
    actor: M06ActorSessionContextV1,
    fieldKey: string,
    decision: "ACCEPT" | "REQUEST_CREATOR_CLARIFICATION",
    reasonCode: "SOURCE_CONFIRMED" | "CREATOR_INPUT_REQUIRED",
  ) => Promise<void>;
  readonly decideAllAccept: (skipFieldKeys?: readonly string[]) => Promise<void>;
  readonly evaluate: () => Promise<void>;
  readonly overrideOpenSoftBlocker: (blockerCode: string, visibleNote: string) => Promise<void>;
  readonly approve: (actor: M06ActorSessionContextV1) => Promise<string>;
}

async function readResourceGuardVersion(env: M06E2eEnvironmentV1): Promise<number | null> {
  const result = await env.fixture.pools.m06Api.query<{ guard_version: string }>(
    "SELECT guard_version::text FROM ai_ark_m06.resource_command_guards WHERE resource_identity_id = $1",
    [env.fixture.ids.resourceIdentityId],
  );
  const raw = result.rows[0]?.guard_version;
  return raw === undefined ? null : Number.parseInt(raw, 10);
}

export async function readCurrentPointer(env: M06E2eEnvironmentV1): Promise<{
  readonly pointerVersion: number;
  readonly approvedSnapshotIdOrNull: string | null;
  readonly latestTransitionIdOrNull: string | null;
}> {
  const pointer = await env.fixture.runtimeBundle.publicationStore.findCurrentPublicationPointer(
    null,
    env.fixture.ids.resourceIdentityId,
  );
  const value = must(pointer, "current publication pointer");
  return {
    pointerVersion: value.pointerVersion,
    approvedSnapshotIdOrNull: value.approvedSnapshotIdOrNull,
    latestTransitionIdOrNull: value.latestTransitionIdOrNull,
  };
}

/** Opens a review through the M06 editorial service as the seeded resource EDITOR. */
export async function openReviewViaService(
  env: M06E2eEnvironmentV1,
  draft: {
    readonly draftRevisionId: string;
    readonly draftRecordFingerprint: string;
    readonly draftInputFingerprint: string;
  } = {
    draftRevisionId: env.fixture.ids.draftRevisionId,
    draftRecordFingerprint: env.fixture.ids.draftRecordFingerprint,
    draftInputFingerprint: env.fixture.ids.draftInputFingerprint,
  },
  fields: readonly DerivedFieldV1[] = env.fields,
): Promise<ReviewDriverV1> {
  const editor = env.fixture.principals.editor.actorContext;
  const technical = env.fixture.principals.technicalReviewer.actorContext;
  const opened = asVersioned(
    await env.editorialService.executeCommand(editor, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind: "OpenReview",
      requestId: generateOpaqueId("req_"),
      idempotencyKey: `m06-e2e-open-${generateOpaqueId("k_")}`,
      draftRevisionId: draft.draftRevisionId,
      expectedDraftRecordFingerprint: draft.draftRecordFingerprint,
      expectedInputFingerprint: draft.draftInputFingerprint,
      expectedResourceIdentityId: env.fixture.ids.resourceIdentityId,
      expectedResourceVersionIdentityId: env.fixture.ids.resourceVersionIdentityId,
      expectedSourceSnapshotId: env.fixture.ids.sourceSnapshotId,
      expectedSourceRevision: env.fixture.ids.sourceRevision,
      expectedResourceGuardVersionOrNull: await readResourceGuardVersion(env),
    }),
    "OpenReview",
  );
  const reviewId = must(opened.objectId, "reviewId");
  const versions = must(opened.versions, "open versions");
  let revVer = must(versions.reviewVersionOrNull, "rev");
  let decVer = must(versions.decisionSetVersionOrNull, "dec");
  let blkVer = must(versions.blockerSetVersionOrNull, "blk");
  let ovrVer = must(versions.overrideSetVersionOrNull, "ovr");
  const fieldVersions = new Map<string, number>();

  const decide: ReviewDriverV1["decide"] = async (actor, fieldKey, decision, reasonCode) => {
    const result = asVersioned(
      await env.editorialService.executeCommand(actor, {
        schemaVersion: "M06_COMMAND_V1",
        commandKind: "RecordFieldDecision",
        requestId: generateOpaqueId("req_"),
        idempotencyKey: `m06-e2e-dec-${generateOpaqueId("k_")}`,
        reviewId,
        fieldKey: fieldKey as M06MaterialFieldKey,
        decision,
        replacementOrNull: null,
        reasonCode,
        noteOrNull: null,
        expectedReviewVersion: revVer,
        expectedDecisionSetVersion: decVer,
        expectedFieldVersion: fieldVersions.get(fieldKey) ?? 0,
      }),
      `RecordFieldDecision:${fieldKey}`,
    );
    const next = must(result.versions, "decision versions");
    revVer = must(next.reviewVersionOrNull, "rev");
    decVer = must(next.decisionSetVersionOrNull, "dec");
    fieldVersions.set(fieldKey, must(next.fieldVersionOrNull, "field"));
  };

  return {
    reviewId,
    decide,
    decideAllAccept: async (skipFieldKeys = []) => {
      for (const field of fields) {
        if (skipFieldKeys.includes(field.fieldKey)) continue;
        await decide(
          field.fieldClass === "NONTECHNICAL" ? editor : technical,
          field.fieldKey,
          "ACCEPT",
          "SOURCE_CONFIRMED",
        );
      }
    },
    evaluate: async () => {
      const result = asVersioned(
        await env.editorialService.executeCommand(editor, {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "EvaluateReview",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `m06-e2e-eval-${generateOpaqueId("k_")}`,
          reviewId,
          expectedReviewVersion: revVer,
          expectedDecisionSetVersion: decVer,
          expectedBlockerSetVersion: blkVer,
          expectedOverrideSetVersion: ovrVer,
        }),
        "EvaluateReview",
      );
      const next = must(result.versions, "evaluate versions");
      revVer = must(next.reviewVersionOrNull, "rev");
      blkVer = must(next.blockerSetVersionOrNull, "blk");
      ovrVer = next.overrideSetVersionOrNull ?? ovrVer;
    },
    overrideOpenSoftBlocker: async (blockerCode, visibleNote) => {
      const blockers = await env.fixture.runtimeBundle.editorialStore.listReviewBlockers(
        null,
        reviewId,
      );
      const open = blockers
        .filter((blocker) => blocker.blockerCode === blockerCode && blocker.state === "OPEN")
        .sort((left, right) => right.occurrenceOrdinal - left.occurrenceOrdinal)[0];
      const target = must(open, `open blocker ${blockerCode}`);
      const result = asVersioned(
        await env.editorialService.executeCommand(env.fixture.principals.admin.actorContext, {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "OverrideSoftBlocker",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `m06-e2e-ovr-${generateOpaqueId("k_")}`,
          reviewId,
          blockerRecordId: target.blockerRecordId,
          blockerOccurrenceId: target.occurrenceId,
          expectedOpenBlockerRecordFingerprint: target.recordFingerprint,
          blockerCode,
          reasonCode: "CREATOR_INPUT_REQUIRED",
          note: "Optional field excluded pending creator confirmation.",
          visiblePublicationNote: visibleNote,
          delegationIdOrNull: null,
          expectedReviewVersion: revVer,
          expectedBlockerSetVersion: blkVer,
          expectedOverrideSetVersion: ovrVer,
        }),
        "OverrideSoftBlocker",
      );
      const next = must(result.versions, "override versions");
      revVer = must(next.reviewVersionOrNull, "rev");
      ovrVer = must(next.overrideSetVersionOrNull, "ovr");
    },
    approve: async (actor) => {
      const pointer = await readCurrentPointer(env);
      const result = asVersioned(
        await env.publicationService.executeCommand(actor, {
          schemaVersion: "M06_COMMAND_V1",
          commandKind: "ApproveInternalPublication",
          requestId: generateOpaqueId("req_"),
          idempotencyKey: `m06-e2e-approve-${generateOpaqueId("k_")}`,
          reviewId,
          expectedReviewVersion: revVer,
          expectedDecisionSetVersion: decVer,
          expectedBlockerSetVersion: blkVer,
          expectedOverrideSetVersion: ovrVer,
          expectedPointerVersion: pointer.pointerVersion,
          delegationIdOrNull: null,
        }),
        "ApproveInternalPublication",
      );
      return must(result.createdRecordIdOrNull, "snapshotId");
    },
  };
}

/** Persists an additional verified deterministic M05 draft revision for the same lineage. */
export async function persistAdditionalDraft(
  env: M06E2eEnvironmentV1,
  tag: string,
): Promise<M06VerifiedDraftClosureFixtureV1> {
  const draft = await createM06DeterministicDraftClosureFixture({
    snapshot: env.fixture.draftFixture.snapshot,
    idempotencyKey: `m06-e2e-draft-${tag}-key`,
    regenerationToken: `m06-e2e-draft-${tag}-gen`,
  });
  await env.fixture.m05Adapter.persistAccepted(draft.candidate);
  return draft;
}

export async function hideOrRevokeViaService(
  env: M06E2eEnvironmentV1,
  snapshotId: string,
  commandKind: "HideInternalPublication" | "RevokeInternalPublication",
): Promise<void> {
  const pointer = await readCurrentPointer(env);
  asVersioned(
    await env.publicationService.executeCommand(env.fixture.principals.admin.actorContext, {
      schemaVersion: "M06_COMMAND_V1",
      commandKind,
      requestId: generateOpaqueId("req_"),
      idempotencyKey: `m06-e2e-${commandKind}-${generateOpaqueId("k_")}`,
      publicationSnapshotId: snapshotId,
      reasonCode: commandKind === "HideInternalPublication" ? "EDITORIAL_HIDE" : "EVIDENCE_REVOKED",
      expectedPointerVersion: pointer.pointerVersion,
      expectedLatestTransitionId: must(pointer.latestTransitionIdOrNull, "latest transition"),
    }),
    commandKind,
  );
}

/* -------------------------------------------------------------------------- */
/* Cross-origin attacker page (separate loopback origin)                        */
/* -------------------------------------------------------------------------- */

export interface AttackerOriginV1 {
  readonly origin: string;
  readonly close: () => Promise<void>;
}

/** Serves an empty attacker-controlled page from a distinct loopback origin. */
export async function startAttackerOrigin(): Promise<AttackerOriginV1> {
  const server: Server = createHttpServer((_req, res) => {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      '<!DOCTYPE html><html lang="en"><head><title>attacker</title></head><body></body></html>',
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const port = (server.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
