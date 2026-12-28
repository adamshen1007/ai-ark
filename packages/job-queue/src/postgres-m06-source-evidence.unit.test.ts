import { describe, expect, it } from "vitest";

import { signSourceCursor, verifySourceCursor } from "./postgres-m06-source-evidence.js";

const SECRET = "m06-cursor-unit-test-secret-256bit";
const SNAP = "snap_1";
const DOC = "doc_1";
const EVI_1 = `evi_${"a".repeat(64)}`;
const EVI_2 = `evi_${"b".repeat(64)}`;

describe("M06 signed source & evidence cursor binding", () => {
  it("binds document cursors to DOCUMENT kind and rejects cross-kind replay on evidence reads", () => {
    const docCursor = signSourceCursor(
      {
        kind: "DOCUMENT",
        snapshotId: SNAP,
        documentId: DOC,
        evidenceItemIdOrNull: null,
        startByte: 100,
        endByte: 200,
      },
      SECRET,
    );

    expect(verifySourceCursor(docCursor, "DOCUMENT", SNAP, DOC, null, 0, 500, SECRET)).toEqual({
      kind: "DOCUMENT",
      snapshotId: SNAP,
      documentId: DOC,
      evidenceItemIdOrNull: null,
      startByte: 100,
      endByte: 200,
    });

    // Document cursor MUST be rejected when replayed against readEvidenceLocator.
    expect(verifySourceCursor(docCursor, "EVIDENCE", SNAP, DOC, EVI_1, 0, 500, SECRET)).toBeNull();
  });

  it("binds evidence cursors to exact evidenceItemId and enforces locator [startByte, endByte] bounds", () => {
    const evCursor = signSourceCursor(
      {
        kind: "EVIDENCE",
        snapshotId: SNAP,
        documentId: DOC,
        evidenceItemIdOrNull: EVI_1,
        startByte: 120,
        endByte: 220,
      },
      SECRET,
    );

    // Valid within locator range [100, 300] for EVI_1.
    expect(verifySourceCursor(evCursor, "EVIDENCE", SNAP, DOC, EVI_1, 100, 300, SECRET)).toEqual({
      kind: "EVIDENCE",
      snapshotId: SNAP,
      documentId: DOC,
      evidenceItemIdOrNull: EVI_1,
      startByte: 120,
      endByte: 220,
    });

    // Rejected when replayed against a different evidenceItemId on the same document.
    expect(verifySourceCursor(evCursor, "EVIDENCE", SNAP, DOC, EVI_2, 100, 300, SECRET)).toBeNull();

    // Rejected when replayed against readRetainedDocument.
    expect(verifySourceCursor(evCursor, "DOCUMENT", SNAP, DOC, null, 0, 500, SECRET)).toBeNull();

    // Rejected when cursor startByte is before locatorStartByte (e.g., locator starts at 150).
    expect(verifySourceCursor(evCursor, "EVIDENCE", SNAP, DOC, EVI_1, 150, 300, SECRET)).toBeNull();

    // Rejected when cursor endByte exceeds locatorEndByte (e.g., locator ends at 200).
    expect(verifySourceCursor(evCursor, "EVIDENCE", SNAP, DOC, EVI_1, 100, 200, SECRET)).toBeNull();

    // Rejected when tampered or wrong secret.
    expect(
      verifySourceCursor(`${evCursor}x`, "EVIDENCE", SNAP, DOC, EVI_1, 100, 300, SECRET),
    ).toBeNull();
    expect(
      verifySourceCursor(evCursor, "EVIDENCE", SNAP, DOC, EVI_1, 100, 300, "wrong-secret"),
    ).toBeNull();
  });
});
