import { describe, expect, it, vi } from "vitest";

import {
  DraftGenerationServiceV1,
  hasDuplicateObjectKeys,
  parseGenerateDraftRequestV1,
} from "./index.js";

const valid = {
  schemaVersion: "M05_GENERATE_DRAFT_REQUEST_V1",
  idempotencyKey: "key-1",
  bindingId: `bnd_${"a".repeat(64)}`,
  extractionId: `ext_${"b".repeat(64)}`,
  expectedBindingFingerprint: "a".repeat(64),
  mode: "DETERMINISTIC",
  regenerationToken: "generation-1",
  policyVersion: "m05-draft-policy-v1",
  methodologyVersion: "m05-draft-methodology-v1",
  promptBundleVersion: "m05-draft-prompt-v1",
  providerConfigIdOrNull: null,
} as const;

describe("M05 strict raw request parser", () => {
  it("accepts canonical semantic input", () => {
    expect(parseGenerateDraftRequestV1(Buffer.from(JSON.stringify(valid)))).toEqual(valid);
  });

  it("rejects duplicate keys at any object depth", () => {
    expect(hasDuplicateObjectKeys('{"outer":{"x":1,"x":2}}')).toBe(true);
    const result = parseGenerateDraftRequestV1(
      Buffer.from(
        '{"schemaVersion":"M05_GENERATE_DRAFT_REQUEST_V1","schemaVersion":"M05_GENERATE_DRAFT_REQUEST_V1"}',
      ),
    );
    expect(result).toMatchObject({ kind: "MALFORMED", code: "REQUEST_JSON_INVALID" });
  });

  it("rejects invalid UTF-8, lone surrogates, exponent numbers, and unknown keys", () => {
    expect(parseGenerateDraftRequestV1(Uint8Array.from([0xff]))).toMatchObject({
      kind: "MALFORMED",
      code: "REQUEST_JSON_INVALID",
    });
    expect(
      parseGenerateDraftRequestV1(
        Buffer.from(JSON.stringify({ ...valid, idempotencyKey: "\ud800" })),
      ),
    ).toMatchObject({ kind: "MALFORMED", code: "REQUEST_SCHEMA_INVALID" });
    expect(
      parseGenerateDraftRequestV1(Buffer.from(JSON.stringify({ ...valid, exponent: 1e3 }))),
    ).toMatchObject({ kind: "MALFORMED", code: "REQUEST_SCHEMA_INVALID" });
    expect(
      parseGenerateDraftRequestV1(Buffer.from(JSON.stringify({ ...valid, unknown: true }))),
    ).toMatchObject({ kind: "MALFORMED", code: "REQUEST_SCHEMA_INVALID" });
  });

  it("enforces the raw byte ceiling", () => {
    const canonical = JSON.stringify(valid);
    const exact = Buffer.from(`${canonical}${" ".repeat(16_384 - Buffer.byteLength(canonical))}`);
    expect(exact).toHaveLength(16_384);
    expect(parseGenerateDraftRequestV1(exact)).toEqual(valid);
    expect(parseGenerateDraftRequestV1(Buffer.alloc(16_385, 0x20))).toMatchObject({
      kind: "MALFORMED",
      code: "REQUEST_TOO_LARGE",
    });
  });

  it("preserves the inherited U+0000 scalar domain", () => {
    expect(
      parseGenerateDraftRequestV1(
        Buffer.from(JSON.stringify({ ...valid, idempotencyKey: "key\u0000value" })),
      ),
    ).toMatchObject({ idempotencyKey: "key\u0000value" });
  });

  it("handles deep JSON nesting iteratively and fails closed on excessive depth or syntax errors", () => {
    const deepValid = `${"[".repeat(120)}{"a":1,"b":-2.5e+1,"c":true,"d":false,"e":null,"f":"x\\"y"}${"]".repeat(120)}`;
    const deepDuplicate = `${"[".repeat(120)}{"k":1,"k":2}${"]".repeat(120)}`;
    const excessiveDepth = `${"[".repeat(600)}{"k":1,"k":2}${"]".repeat(600)}`;
    expect(hasDuplicateObjectKeys(deepValid)).toBe(false);
    expect(hasDuplicateObjectKeys(deepDuplicate)).toBe(true);
    expect(hasDuplicateObjectKeys(excessiveDepth)).toBe(true);
    expect(hasDuplicateObjectKeys("{")).toBe(true);
    expect(hasDuplicateObjectKeys("[1,]")).toBe(true);
    expect(hasDuplicateObjectKeys('{"a":1,}')).toBe(true);
    expect(parseGenerateDraftRequestV1(Buffer.from(excessiveDepth))).toMatchObject({
      kind: "MALFORMED",
      code: "REQUEST_JSON_INVALID",
    });
  });

  it("propagates the outer application deadline abort signal cleanly", async () => {
    vi.useFakeTimers();
    try {
      let observedSignal: AbortSignal | undefined;
      const service = new DraftGenerationServiceV1(
        {
          readAcceptedBinding: () => Promise.resolve({ kind: "NOT_FOUND" as const }),
        },
        {
          findByRequest: (_request, signal) => {
            observedSignal = signal;
            return new Promise(() => undefined);
          },
          findBySemanticRequest: () => Promise.resolve(undefined),
          associateAlias: () => Promise.reject(new Error("unused")),
          persistAccepted: () => Promise.reject(new Error("unused")),
          readRevision: () => Promise.resolve(undefined),
        },
      );
      const pending = service.generate(Buffer.from(JSON.stringify(valid)));
      await vi.advanceTimersByTimeAsync(240_000);
      await expect(pending).resolves.toMatchObject({
        kind: "FAILED",
        code: "DEADLINE_EXCEEDED",
      });
      expect(observedSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
