import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const allowed = new Map([
  ["@ai-ark/contracts", new Set()],
  ["@ai-ark/observability", new Set()],
  ["@ai-ark/config", new Set(["@ai-ark/contracts"])],
  ["@ai-ark/acquisition", new Set(["@ai-ark/contracts"])],
  ["@ai-ark/classification", new Set(["@ai-ark/contracts"])],
  ["@ai-ark/extraction", new Set(["@ai-ark/contracts"])],
  ["@ai-ark/evidence", new Set(["@ai-ark/contracts"])],
  ["@ai-ark/draft-generation", new Set(["@ai-ark/contracts", "@ai-ark/evidence"])],
  ["@ai-ark/github-source", new Set(["@ai-ark/contracts"])],
  ["@ai-ark/identity", new Set(["@ai-ark/classification", "@ai-ark/contracts"])],
  ["@ai-ark/object-storage", new Set(["@ai-ark/contracts"])],
  ["@ai-ark/analysis", new Set(["@ai-ark/classification", "@ai-ark/contracts"])],
  ["@ai-ark/audit", new Set(["@ai-ark/contracts"])],
  ["@ai-ark/security", new Set(["@ai-ark/contracts", "@ai-ark/audit"])],
  ["@ai-ark/editorial", new Set(["@ai-ark/contracts", "@ai-ark/security", "@ai-ark/audit"])],
  [
    "@ai-ark/publication",
    new Set(["@ai-ark/contracts", "@ai-ark/editorial", "@ai-ark/security", "@ai-ark/audit"]),
  ],
  [
    "@ai-ark/ui",
    new Set(["@ai-ark/contracts", "@ai-ark/editorial", "@ai-ark/publication", "@ai-ark/security"]),
  ],
  [
    "@ai-ark/job-queue",
    new Set([
      "@ai-ark/classification",
      "@ai-ark/contracts",
      "@ai-ark/draft-generation",
      "@ai-ark/evidence",
      "@ai-ark/identity",
    ]),
  ],
  [
    "@ai-ark/editorial-app",
    new Set([
      "@ai-ark/audit",
      "@ai-ark/config",
      "@ai-ark/contracts",
      "@ai-ark/editorial",
      "@ai-ark/job-queue",
      "@ai-ark/object-storage",
      "@ai-ark/observability",
      "@ai-ark/publication",
      "@ai-ark/security",
      "@ai-ark/ui",
    ]),
  ],
  [
    "@ai-ark/testing",
    new Set([
      "@ai-ark/acquisition",
      "@ai-ark/analysis",
      "@ai-ark/audit",
      "@ai-ark/classification",
      "@ai-ark/contracts",
      "@ai-ark/draft-generation",
      "@ai-ark/editorial",
      "@ai-ark/evidence",
      "@ai-ark/extraction",
      "@ai-ark/github-source",
      "@ai-ark/identity",
      "@ai-ark/job-queue",
      "@ai-ark/object-storage",
      "@ai-ark/publication",
      "@ai-ark/security",
      "@ai-ark/ui",
    ]),
  ],
]);

const forbiddenExternalDependencies = new Map([
  [
    "@ai-ark/ui",
    new Set([
      "pg",
      "jose",
      "next",
      "redux",
      "zustand",
      "jotai",
      "tailwindcss",
      "styled-components",
      "jsonwebtoken",
      "marked",
      "remark",
    ]),
  ],
  ["@ai-ark/security", new Set(["pg", "jose", "jsonwebtoken"])],
  [
    "@ai-ark/editorial-app",
    new Set([
      "next",
      "redux",
      "zustand",
      "jotai",
      "tailwindcss",
      "styled-components",
      "jsonwebtoken",
      "marked",
      "remark",
      "auth0",
      "@auth0/nextjs-auth0",
      "@clerk/nextjs",
      "next-auth",
    ]),
  ],
]);

const ignoredDirectories = new Set(["dist", "build", ".react-router", "node_modules", ".turbo"]);
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const workspaceRoots = [
  fileURLToPath(new URL("../packages/", import.meta.url)),
  fileURLToPath(new URL("../apps/", import.meta.url)),
];

async function listSourceFiles(rootDir) {
  const results = [];
  let entries;
  try {
    entries = await readdir(rootDir, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === "ENOENT") return results;
    throw error;
  }
  for (const entry of entries) {
    const fullPath = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      if (ignoredDirectories.has(entry.name)) continue;
      results.push(...(await listSourceFiles(fullPath)));
    } else if (sourceExtensions.has(extname(entry.name))) {
      results.push(fullPath);
    }
  }
  return results;
}

function isTestFile(relPath) {
  const normalized = relPath.replaceAll("\\", "/");
  return (
    normalized.endsWith(".test.ts") ||
    normalized.endsWith(".test.tsx") ||
    normalized.endsWith(".e2e.ts") ||
    normalized.startsWith("apps/editorial/e2e/")
  );
}

const failures = [];
let checkedPackages = 0;

for (const rootDir of workspaceRoots) {
  let directories;
  try {
    directories = await readdir(rootDir, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === "ENOENT") continue;
    throw error;
  }

  for (const directory of directories.filter((entry) => entry.isDirectory())) {
    const pkgDir = join(rootDir, directory.name);
    const manifestPath = join(pkgDir, "package.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const declared = {
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
      ...manifest.optionalDependencies,
    };
    const permitted = allowed.get(manifest.name);

    if (!permitted) {
      failures.push(`${manifest.name}: package is missing from the boundary policy`);
      continue;
    }

    checkedPackages += 1;

    for (const dependency of Object.keys(declared).filter((name) => name.startsWith("@ai-ark/"))) {
      if (!permitted.has(dependency)) {
        failures.push(`${manifest.name}: forbidden dependency on ${dependency}`);
      }
    }

    const forbiddenExternal = forbiddenExternalDependencies.get(manifest.name);
    if (forbiddenExternal) {
      for (const dependency of Object.keys(declared)) {
        if (forbiddenExternal.has(dependency)) {
          failures.push(`${manifest.name}: forbidden external dependency on ${dependency}`);
        }
      }
    }
  }
}

// Static import & DOM-sink checks
const forbiddenPgOrJoseImport =
  /(?:from\s+["'](?:pg|jose)(?:\/[^"']*)?["']|require\s*\(\s*["'](?:pg|jose)(?:\/[^"']*)?["']\s*\))/;
for (const pkgRel of ["packages/ui", "packages/security"]) {
  const files = await listSourceFiles(join(repoRoot, pkgRel));
  for (const filePath of files) {
    const relPath = relative(repoRoot, filePath).replaceAll("\\", "/");
    const source = await readFile(filePath, "utf8");
    if (forbiddenPgOrJoseImport.test(source)) {
      failures.push(`${relPath}: forbidden pg/jose import in ${pkgRel}`);
    }
  }
}

const allowedTestAuthenticatorFiles = new Set([
  "apps/editorial/test-server.ts",
  "apps/editorial/src/test-server.ts",
]);
const forbiddenTestAuthRef = /(?:@ai-ark\/security\/test-authenticator|\bTestAuthenticatorV1\b)/;

const editorialAppFiles = await listSourceFiles(join(repoRoot, "apps/editorial"));
for (const filePath of editorialAppFiles) {
  const relPath = relative(repoRoot, filePath).replaceAll("\\", "/");
  if (allowedTestAuthenticatorFiles.has(relPath) || isTestFile(relPath)) continue;
  const source = await readFile(filePath, "utf8");
  if (forbiddenTestAuthRef.test(source)) {
    failures.push(
      `${relPath}: production file in apps/editorial must not reference TestAuthenticatorV1 or @ai-ark/security/test-authenticator`,
    );
  }
}

const forbiddenDomSinks = [
  { label: "dangerouslySetInnerHTML", pattern: /\bdangerouslySetInnerHTML\b/ },
  { label: "innerHTML", pattern: /\.innerHTML\b/ },
  { label: "outerHTML", pattern: /\.outerHTML\b/ },
  { label: "document.write", pattern: /\bdocument\.write\s*\(/ },
  { label: "eval", pattern: /\beval\s*\(/ },
];

for (const sinkRoot of ["packages/ui", "apps/editorial"]) {
  const files = await listSourceFiles(join(repoRoot, sinkRoot));
  for (const filePath of files) {
    const relPath = relative(repoRoot, filePath).replaceAll("\\", "/");
    if (isTestFile(relPath)) continue;
    const source = await readFile(filePath, "utf8");
    for (const sink of forbiddenDomSinks) {
      if (sink.pattern.test(source)) {
        failures.push(`${relPath}: forbidden unsafe DOM/eval sink (${sink.label})`);
      }
    }
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `Dependency boundaries and static safety checks valid for ${checkedPackages} workspace packages/apps.`,
  );
}
