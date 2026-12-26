/* eslint-disable @typescript-eslint/prefer-regexp-exec -- acquired-source safety forbids RegExp.exec */

import { defaultCaseFoldUnicode15_1 } from "./m03-unicode-15-1.js";

const unicodeWhitespace = /\p{White_Space}+/gu;
const unicodeWhitespaceAtEdges = /^\p{White_Space}+|\p{White_Space}+$/gu;

export function countUnicodeScalars(value: string): number | null {
  let count = 0;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return null;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return null;
    count += 1;
  }
  return count;
}

export function containsOnlyUnicodeScalars(value: string): boolean {
  return countUnicodeScalars(value) !== null;
}

export function containsOnlyUnicodeScalarStrings(value: unknown): boolean {
  if (typeof value === "string") return containsOnlyUnicodeScalars(value);
  if (Array.isArray(value)) return value.every(containsOnlyUnicodeScalarStrings);
  if (value === null || typeof value !== "object") return true;
  return Object.entries(value).every(
    ([key, nested]) => containsOnlyUnicodeScalars(key) && containsOnlyUnicodeScalarStrings(nested),
  );
}

function defaultCaseFold(value: string): string {
  return defaultCaseFoldUnicode15_1(value);
}

export function textKey(value: string): string {
  return defaultCaseFold(value.replace(unicodeWhitespaceAtEdges, "").normalize("NFC"))
    .replace(unicodeWhitespace, " ")
    .normalize("NFC");
}

export function handleKey(value: string): string {
  const normalized = textKey(value);
  return normalized.startsWith("@") ? normalized.slice(1) : normalized;
}

const semverPattern =
  /^(?:v)?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-((?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

export function semverKey(value: string): string | null {
  const match = value.match(semverPattern);
  if (!match) return null;
  const [, major, minor, patch, prerelease] = match;
  return `${major ?? ""}.${minor ?? ""}.${patch ?? ""}${prerelease ? `-${prerelease}` : ""}`;
}

const spdxIdentifiers = new Map(
  [
    "0BSD",
    "Apache-2.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "CC0-1.0",
    "GPL-2.0-only",
    "GPL-3.0-only",
    "ISC",
    "LGPL-2.1-only",
    "LGPL-3.0-only",
    "MIT",
    "MPL-2.0",
    "Unlicense",
  ].map((identifier) => [identifier.toLowerCase(), identifier]),
);

type SpdxNode =
  | { readonly kind: "IDENTIFIER"; readonly identifier: string }
  | { readonly kind: "AND" | "OR"; readonly left: SpdxNode; readonly right: SpdxNode };

function serializeSpdx(node: SpdxNode, parentPrecedence = 0): string {
  if (node.kind === "IDENTIFIER") return node.identifier;
  const precedence = node.kind === "AND" ? 2 : 1;
  const serialized = `${serializeSpdx(node.left, precedence)} ${node.kind} ${serializeSpdx(node.right, precedence)}`;
  return precedence < parentPrecedence ? `(${serialized})` : serialized;
}

export function canonicalizeSpdx(value: string): string | null {
  const tokens = value.match(/[A-Za-z0-9.-]+|\(|\)/gu);
  if (tokens?.join("") !== value.replace(/\s+/gu, "")) return null;
  let index = 0;
  function primary(): SpdxNode | null {
    const token = tokens?.[index];
    if (token === "(") {
      index += 1;
      const nested = disjunction();
      if (nested === null || tokens?.[index] !== ")") return null;
      index += 1;
      return nested;
    }
    if (token === undefined || token === ")" || /^(?:AND|OR|WITH)$/iu.test(token)) return null;
    const identifier = spdxIdentifiers.get(token.toLowerCase());
    if (identifier === undefined) return null;
    index += 1;
    return { kind: "IDENTIFIER", identifier };
  }
  function conjunction(): SpdxNode | null {
    let left = primary();
    if (left === null) return null;
    while (/^AND$/iu.test(tokens?.[index] ?? "")) {
      index += 1;
      const right = primary();
      if (right === null) return null;
      left = { kind: "AND", left, right };
    }
    return left;
  }
  function disjunction(): SpdxNode | null {
    let left = conjunction();
    if (left === null) return null;
    while (/^OR$/iu.test(tokens?.[index] ?? "")) {
      index += 1;
      const right = conjunction();
      if (right === null) return null;
      left = { kind: "OR", left, right };
    }
    return left;
  }
  const expression = disjunction();
  return expression !== null && index === tokens.length ? serializeSpdx(expression) : null;
}

export function normalizeDependencyName(
  ecosystem: "NPM" | "PYPI" | "SYSTEM" | "OTHER" | null,
  value: string,
): string {
  if (ecosystem === "NPM") return value.replace(/[A-Z]/gu, (character) => character.toLowerCase());
  if (ecosystem === "PYPI")
    return value
      .replace(/[A-Z]/gu, (character) => character.toLowerCase())
      .replace(/[-_.]+/gu, "-");
  return textKey(value);
}

export function isValidDependencyName(
  ecosystem: "NPM" | "PYPI" | "SYSTEM" | "OTHER" | null,
  value: string,
): boolean {
  if (ecosystem === "NPM")
    return /^(?:@[A-Za-z0-9][A-Za-z0-9._~-]*\/)?[A-Za-z0-9][A-Za-z0-9._~-]*$/u.test(value);
  if (ecosystem === "PYPI") return /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/u.test(value);
  return true;
}

export function compareUnsignedUtf8(left: string, right: string): number {
  if (left === right) return 0;
  let leftIndex = 0;
  let rightIndex = 0;
  const leftLength = left.length;
  const rightLength = right.length;
  while (leftIndex < leftLength && rightIndex < rightLength) {
    let leftPoint = left.charCodeAt(leftIndex);
    let rightPoint = right.charCodeAt(rightIndex);
    if (leftPoint < 0xd800 && rightPoint < 0xd800) {
      if (leftPoint !== rightPoint) return leftPoint - rightPoint;
      leftIndex += 1;
      rightIndex += 1;
      continue;
    }
    if (leftPoint >= 0xd800 && leftPoint <= 0xdbff) {
      const next = leftIndex + 1 < leftLength ? left.charCodeAt(leftIndex + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        leftPoint = ((leftPoint - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        leftIndex += 2;
      } else {
        leftPoint = 0xfffd;
        leftIndex += 1;
      }
    } else if (leftPoint >= 0xdc00 && leftPoint <= 0xdfff) {
      leftPoint = 0xfffd;
      leftIndex += 1;
    } else {
      leftIndex += 1;
    }
    if (rightPoint >= 0xd800 && rightPoint <= 0xdbff) {
      const next = rightIndex + 1 < rightLength ? right.charCodeAt(rightIndex + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        rightPoint = ((rightPoint - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        rightIndex += 2;
      } else {
        rightPoint = 0xfffd;
        rightIndex += 1;
      }
    } else if (rightPoint >= 0xdc00 && rightPoint <= 0xdfff) {
      rightPoint = 0xfffd;
      rightIndex += 1;
    } else {
      rightIndex += 1;
    }
    if (leftPoint !== rightPoint) return leftPoint - rightPoint;
  }
  return leftIndex < leftLength ? 1 : rightIndex < rightLength ? -1 : 0;
}

function serializeM03Json(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new TypeError("Canonical JSON rejects non-finite numbers");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(serializeM03Json).join(",")}]`;
  }
  const record = value as Readonly<Record<string, unknown>>;
  return `{${Object.keys(record)
    .sort(compareUnsignedUtf8)
    .map((key) => `${JSON.stringify(key)}:${serializeM03Json(record[key])}`)
    .join(",")}}`;
}

export function canonicalJsonM03(value: unknown): string {
  return serializeM03Json(value);
}
