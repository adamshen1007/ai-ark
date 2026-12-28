import { execFileSync, spawn } from "node:child_process";
import { access, constants, readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { verifyChromium } from "./verify-chromium.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const e2eRoot = join(repoRoot, "apps/editorial/e2e");

async function discoverE2eSpecs(dir) {
  const specs = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === "ENOENT") return specs;
    throw error;
  }
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      specs.push(...(await discoverE2eSpecs(fullPath)));
    } else if (entry.name.endsWith(".e2e.ts")) {
      specs.push(fullPath);
    }
  }
  return specs.sort();
}

const REQUIRED_E2E_SPECS = [
  "apps/editorial/e2e/accessibility-layout.e2e.ts",
  "apps/editorial/e2e/browser-security-bypass.e2e.ts",
  "apps/editorial/e2e/editorial-workflow.e2e.ts",
];

// The in-worker loopback harness (apps/editorial/e2e/helpers.ts) imports these built
// workspace outputs; stale or missing `dist` would test bytes other than current source.
const BUILT_HARNESS_ARTIFACTS = [
  ["apps/editorial/test-server.ts", "apps/editorial/dist/test-server.js"],
  ["apps/editorial/src/handler.ts", "apps/editorial/dist/src/handler.js"],
  ["apps/editorial/src/review-query.ts", "apps/editorial/dist/src/review-query.js"],
  ["apps/editorial/src/ssr.tsx", "apps/editorial/dist/src/ssr.js"],
  ["packages/testing/src/index.ts", "packages/testing/dist/index.js"],
  ["packages/testing/src/m06-db-fixture.ts", "packages/testing/dist/m06-db-fixture.js"],
  ["packages/testing/src/m06-fake-oidc-issuer.ts", "packages/testing/dist/m06-fake-oidc-issuer.js"],
  ["packages/testing/src/m06-fixtures.ts", "packages/testing/dist/m06-fixtures.js"],
  ["packages/testing/src/postgres-harness.ts", "packages/testing/dist/postgres-harness.js"],
  ["packages/ui/src/index.ts", "packages/ui/dist/index.js"],
];

async function verifyRequiredSpecs(specs) {
  const discovered = new Set(specs.map((spec) => relative(repoRoot, spec).replaceAll("\\", "/")));
  const missing = REQUIRED_E2E_SPECS.filter((spec) => !discovered.has(spec));
  if (missing.length > 0) {
    throw new Error(
      `Fail-closed E2E preflight: required M06 E2E spec(s) missing: ${missing.join(", ")}`,
    );
  }
}

async function verifyBuiltHarnessArtifacts() {
  for (const [sourceRel, distRel] of BUILT_HARNESS_ARTIFACTS) {
    let sourceStat;
    let distStat;
    try {
      sourceStat = await stat(join(repoRoot, sourceRel));
      distStat = await stat(join(repoRoot, distRel));
    } catch {
      throw new Error(`Missing ${sourceRel} or built ${distRel}. Run "pnpm build" before E2E.`);
    }
    if (sourceStat.mtimeMs > distStat.mtimeMs) {
      throw new Error(
        `Stale build output ${distRel} (older than ${sourceRel}). Run "pnpm build" before E2E.`,
      );
    }
  }
}

async function verifyProductionTestAuthenticatorGuard() {
  const distModulePath = join(repoRoot, "packages/security/dist/test-authenticator.js");
  try {
    await access(distModulePath, constants.R_OK);
  } catch {
    throw new Error(
      `Missing built ${distModulePath}. Run "pnpm build" before executing E2E preflight.`,
    );
  }

  const moduleUrl = pathToFileURL(distModulePath).href;
  const probeScript = [
    `import { TestAuthenticatorV1 } from ${JSON.stringify(moduleUrl)};`,
    `let failed = false;`,
    `try {`,
    `  new TestAuthenticatorV1({ allowTestAuthenticator: true, signingSecret: "probe-secret" });`,
    `} catch {`,
    `  failed = true;`,
    `}`,
    `if (!failed) {`,
    `  console.error("TestAuthenticatorV1 unexpectedly succeeded under NODE_ENV=production");`,
    `  process.exit(1);`,
    `}`,
  ].join("\n");

  execFileSync(process.execPath, ["--input-type=module", "-e", probeScript], {
    cwd: repoRoot,
    env: { ...process.env, NODE_ENV: "production" },
    stdio: "pipe",
  });
}

function assertLoopbackUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    (parsed.hostname !== "127.0.0.1" &&
      parsed.hostname !== "localhost" &&
      parsed.hostname !== "::1")
  ) {
    throw new Error(`M06_E2E_BASE_URL must target loopback only; received ${rawUrl}`);
  }
}

async function waitForLoopbackHealth(baseUrl, timeoutMs = 15_000) {
  assertLoopbackUrl(baseUrl);
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(baseUrl, { redirect: "manual" });
      if (response.status >= 200 && response.status < 500) {
        return;
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Loopback E2E server at ${baseUrl} did not become reachable: ${lastError}`);
}

async function main() {
  const specs = await discoverE2eSpecs(e2eRoot);
  if (specs.length === 0) {
    throw new Error(
      `Fail-closed E2E preflight: zero *.e2e.ts specs discovered under ${e2eRoot}. Empty E2E suites are forbidden.`,
    );
  }
  console.log(`Discovered ${specs.length} M06 E2E spec(s).`);
  await verifyRequiredSpecs(specs);
  console.log(`Verified all ${REQUIRED_E2E_SPECS.length} required M06 E2E specs are present.`);

  await verifyBuiltHarnessArtifacts();
  console.log(
    "Verified built loopback harness artifacts (test-server, @ai-ark/testing, @ai-ark/ui) are current.",
  );

  const chromiumInfo = await verifyChromium();
  console.log(
    `Verified Chromium revision ${chromiumInfo.chromiumRevision} (Playwright ${chromiumInfo.playwrightVersion}, sha256=${chromiumInfo.executableSha256}).`,
  );

  await verifyProductionTestAuthenticatorGuard();
  console.log("Verified TestAuthenticatorV1 fails closed under NODE_ENV=production.");

  if (process.env.M06_E2E_BASE_URL) {
    await waitForLoopbackHealth(process.env.M06_E2E_BASE_URL);
    console.log(`Verified loopback E2E target at ${process.env.M06_E2E_BASE_URL}.`);
  }

  const forwardedArgs = process.argv.slice(2);
  const child = spawn("pnpm", ["exec", "playwright", "test", ...forwardedArgs], {
    cwd: repoRoot,
    env: { ...process.env, NODE_ENV: "test" },
    stdio: "inherit",
  });

  const exitCode = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });

  process.exitCode = exitCode;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
