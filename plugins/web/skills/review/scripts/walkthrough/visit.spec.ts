import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { readVisit, videoOffset, writeVisit } from "./visit";

import type { VisitRecord } from "./visit";

const record: VisitRecord = {
  name: "desktop",
  url: "http://127.0.0.1/",
  device: null,
  viewport: { width: 1440, height: 900 },
  seed: 7,
  network: "default",
  cold: false,
  cdp: null,
  session: null,
  redacted_input: false,
  forced_scale_factor: null,
  started_at: "2026-12-26T00:00:00.000Z",
  recording_started_at_ms: 1_000_000,
  prng_state: 7,
  picks: 0,
  network_hold_pid: null,
  stopped_at: null,
  video_duration: null,
};

describe("fn:readVisit", () => {
  it("should read back the record a visit wrote", () => {
    const dir = mkdtempSync(join(tmpdir(), "walk-visit-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

    writeVisit(dir, record);

    expect(readVisit(dir)).toEqual(record);
  });
});

describe("fn:videoOffset", () => {
  it("should measure seconds from video time zero", () => {
    expect(videoOffset(record, 1_002_345)).toBe(2.345);
  });
});
