import {
  defaultCaseFoldUnicode15_1 as foldUnicode15_1,
  isUnicode15_1Assigned,
} from "@ai-ark/contracts";

export { isUnicode15_1Assigned };

export function defaultCaseFoldUnicode15_1(value: string): string | null {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined || !isUnicode15_1Assigned(codePoint)) return null;
  }
  return foldUnicode15_1(value);
}
