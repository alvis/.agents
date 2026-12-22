import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { copyCrop, loadReport, reportToDict, writeReport } from "./emit";

/** creates an output directory that lasts until the test ends */
function createOutput(): string {
  const out = mkdtempSync(resolve(tmpdir(), "audit-emit-"));
  onTestFinished(() => rmSync(out, { recursive: true, force: true }));
  return out;
}

function sampleReport(): Record<string, unknown> {
  const finding = {
    rule_id: "DES-CONS-01",
    severity: "p1",
    selector: ".hero h1",
    evidence: { dom_value: "opaque-dom-value", crop_path: "crops/hero.png" },
    recommendation: {
      action: "opaque remediation",
      code_suggestion: "opaque suggestion",
      rule_ref: "DES-CONS-01",
    },
    needs_ai_review: true,
    ai_prompt: "opaque prompt",
    hypothesis: "opaque hypothesis",
    ai_verdict: undefined,
  };
  return {
    contract_version: "3.0",
    target: "https://example.com/",
    generated_at: "2026-04-15T00:00:00Z",
    overall_score: 82,
    risk: "MEDIUM",
    pages: [
      {
        url: "https://example.com/",
        title: "Home",
        viewports: [{ label: "desktop", width: 1440, height: 900 }],
        areas: [],
        findings: [finding],
      },
    ],
    findings: [finding],
    recurring_elements: [],
    cross_origin_candidates: ["https://partner.com/login"],
    warnings: [],
  };
}

describe("report emission", () => {
  it("should write report.json and create the crops directory", () => {
    const out = createOutput();
    const target = writeReport(sampleReport(), out);

    expect(target).toBe(resolve(out, "report.json"));
    expect(JSON.parse(readFileSync(target, "utf8"))).toMatchObject({
      contract_version: "3.0",
      overall_score: 82,
      risk: "MEDIUM",
      pages: [{ url: "https://example.com/" }],
      findings: [{ needs_ai_review: true, ai_prompt: "opaque prompt" }],
    });
    expect(readdirSync(out)).toContain("crops");
  });

  it("should prune undefined values recursively", () => {
    const payload = reportToDict(sampleReport()) as {
      findings: Array<Record<string, unknown>>;
      pages: Array<{ findings: Array<Record<string, unknown>> }>;
    };

    expect(payload.findings[0]).not.toHaveProperty("ai_verdict");
    expect(payload.pages[0].findings[0]).not.toHaveProperty("ai_verdict");
    expect(
      reportToDict({ nested: [null, undefined, { value: null, keep: 1 }] }),
    ).toEqual({
      nested: [null, undefined, { keep: 1 }],
    });
  });

  it("should copy crops and load object reports", () => {
    const out = createOutput();
    const source = resolve(out, "source.png");
    writeFileSync(source, "opaque fixture bytes");

    const target = copyCrop(source, out, { name: "hero.png" });

    expect(readFileSync(target, "utf8")).toBe("opaque fixture bytes");
    const reportPath = resolve(out, "loaded.json");
    writeFileSync(reportPath, '{"status":"ok"}');
    expect(loadReport(reportPath)).toEqual({ status: "ok" });
  });

  it("should reject a loaded non-object report", () => {
    const out = createOutput();
    const path = resolve(out, "invalid.json");
    writeFileSync(path, "[]");

    expect(() => loadReport(path)).toThrow();
  });
});
