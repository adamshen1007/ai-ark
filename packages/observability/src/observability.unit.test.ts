import { describe, expect, it } from "vitest";

import {
  acquisitionMetricNames,
  redactTelemetryFields,
  safeAcquisitionTelemetry,
} from "./index.js";

describe("acquisition observability", () => {
  it("emits identifiers and bounded measurements", () => {
    expect(
      safeAcquisitionTelemetry({
        requestId: "request_1",
        correlationId: "correlation_1",
        submissionId: "submission_1",
        jobId: "job_1",
        snapshotId: null,
        providerRepositoryId: null,
        immutableRevision: null,
        stage: "ACQUIRING_SOURCE",
        event: "acquisition.started",
        entryCount: 2,
      }),
    ).toMatchObject({ requestId: "request_1", jobId: "job_1", entryCount: 2 });
    expect(acquisitionMetricNames).toContain("acquisition_failures_total");
    expect(
      redactTelemetryFields({
        event: "safe",
        githubToken: "secret",
        apiKey: "key-1",
        databaseUrl: "postgres://user:pass@host/db",
        participantEmail: "user@example.test",
        contactPhone: "+1-555-0100",
        sourceText: "untrusted",
      }),
    ).toEqual({ event: "safe" });
  });
});
