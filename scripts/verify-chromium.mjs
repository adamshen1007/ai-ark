import { createHash } from "node:crypto";
import { access, constants, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import { chromium } from "@playwright/test";

const require = createRequire(import.meta.url);

export async function verifyChromium() {
  const playwrightPkgPath = require.resolve("@playwright/test/package.json");
  const playwrightPkg = JSON.parse(await readFile(playwrightPkgPath, "utf8"));
  const playwrightVersion = String(playwrightPkg.version ?? "");

  const playwrightRequire = createRequire(playwrightPkgPath);
  const playwrightCorePkgPath = playwrightRequire.resolve("playwright-core/package.json");
  const browsersJsonPath = new URL("./browsers.json", pathToFileURL(playwrightCorePkgPath));
  const browsersJson = JSON.parse(await readFile(browsersJsonPath, "utf8"));
  const chromiumEntry = Array.isArray(browsersJson.browsers)
    ? browsersJson.browsers.find((entry) => entry && entry.name === "chromium")
    : undefined;

  if (!chromiumEntry || typeof chromiumEntry.revision !== "string") {
    throw new Error("Unable to locate pinned Chromium revision in playwright-core/browsers.json");
  }
  const chromiumRevision = chromiumEntry.revision;

  const executablePath = chromium.executablePath();
  if (!executablePath) {
    throw new Error("Playwright returned an empty Chromium executable path");
  }

  try {
    await access(executablePath, constants.X_OK);
  } catch {
    throw new Error(
      `Pinned Playwright Chromium executable is missing or not executable at ${executablePath}. Run "pnpm exec playwright install chromium".`,
    );
  }

  if (!executablePath.includes(`chromium-${chromiumRevision}`)) {
    throw new Error(
      `Chromium executable path (${executablePath}) does not match pinned revision ${chromiumRevision}`,
    );
  }

  const executableBytes = await readFile(executablePath);
  const executableSha256 = createHash("sha256").update(executableBytes).digest("hex");

  const expectedSha256 = process.env.M06_CHROMIUM_SHA256;
  if (expectedSha256 && expectedSha256 !== executableSha256) {
    throw new Error(
      `Chromium executable SHA-256 mismatch: expected ${expectedSha256}, got ${executableSha256}`,
    );
  }

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const sum = await page.evaluate(() => 1 + 1);
    if (sum !== 2) {
      throw new Error("Chromium launch smoke evaluation returned unexpected result");
    }
  } finally {
    await browser.close();
  }

  return {
    playwrightVersion,
    chromiumRevision,
    executablePath,
    executableSha256,
    launchable: true,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await verifyChromium();
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
