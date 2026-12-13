import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { recordPlanApproval } from "./state-approvals.ts";
import { decodeDocument, entitiesOf } from "./state-codec.ts";
import { example, WORK } from "./state-codec/test-support.ts";

import type { PlanApproval } from "./state-approvals.ts";

const PATH = `works/${WORK}/approvals.mdcx`;
const HASH = {
  goal: "a".repeat(64),
  plan: "b".repeat(64),
  receipt: "c".repeat(64),
};

/** one approval of revision 3 binding both projections and the receipt */
const APPROVAL: PlanApproval = {
  workId: WORK,
  revision: 3,
  decidedAt: "2026-12-06T10:00:00Z",
  subjects: { "goal.mdcx": HASH.goal, "plan.mdcx": HASH.plan },
  receipt: { uri: "artifacts/plan-approvals/x.json", hash: HASH.receipt },
};

/**
 * decodes a recorded approvals document
 * @param source its MDCX source
 * @returns its approval nodes
 */
function nodesOf(source: string) {
  const decoded = decodeDocument(source, "approvals", PATH);

  if (decoded.status !== "decoded") throw new Error(JSON.stringify(decoded.issues));

  return entitiesOf(decoded.document, "approval");
}

describe("fn:recordPlanApproval", () => {
  it("should start the stream's approvals with one approved node per projection, approved by the owner", () => {
    expect(nodesOf(recordPlanApproval(undefined, APPROVAL))).toEqual([
      expect.objectContaining({
        ref: "approval-charter-3",
        attributes: expect.objectContaining({
          state: "approved",
          subject: { uri: "goal.mdcx", hash: `file:sha256:${HASH.goal}` },
          approver: "../../actors.mdcx#owner",
          receipt: { uri: APPROVAL.receipt.uri, hash: `file:sha256:${HASH.receipt}` },
        }),
      }),
      expect.objectContaining({
        ref: "approval-plan-3",
        attributes: expect.objectContaining({ subject: { uri: "plan.mdcx", hash: `file:sha256:${HASH.plan}` } }),
      }),
    ]);
  });

  it("should append after the nodes the stream already holds, never editing them", () => {
    const nodes = nodesOf(recordPlanApproval(example("approvals"), APPROVAL));

    expect(nodes.map(({ ref }) => ref)).toEqual([
      "approval-charter-1",
      "approval-plan-1-request",
      "approval-plan-1",
      "approval-charter-3",
      "approval-plan-3",
    ]);
  });

  it("should return the same bytes when a retry finds its nodes already recorded", () => {
    const once = recordPlanApproval(undefined, APPROVAL);

    expect(recordPlanApproval(once, { ...APPROVAL, decidedAt: "2026-12-07T10:00:00Z" })).toBe(once);
  });

  it("should return the same bytes when a retry finds its nodes recorded with untagged hashes", () => {
    const untagged = recordPlanApproval(undefined, APPROVAL).replaceAll("file:sha256:", "");

    expect(recordPlanApproval(untagged, APPROVAL)).toBe(untagged);
  });

  it("should refuse a retry whose receipt differs from the one the node binds", () => {
    const once = recordPlanApproval(undefined, APPROVAL);

    expect(() =>
      recordPlanApproval(once, { ...APPROVAL, receipt: { ...APPROVAL.receipt, hash: "e".repeat(64) } }),
    ).toThrow("approval-charter-3");
  });

  it("should refuse a revision whose node names other content", () => {
    const once = recordPlanApproval(undefined, APPROVAL);

    expect(() =>
      recordPlanApproval(once, { ...APPROVAL, subjects: { ...APPROVAL.subjects, "plan.mdcx": "d".repeat(64) } }),
    ).toThrow("approval-plan-3");
  });
});

describe("cmd:state-approvals.ts", () => {
  const command = resolve(import.meta.dirname, "state-approvals.ts");
  const args = [
    "--work-id", WORK, "--revision", "3", "--decided-at", APPROVAL.decidedAt,
    "--goal-hash", HASH.goal, "--plan-hash", HASH.plan,
    "--receipt-uri", APPROVAL.receipt.uri, "--receipt-hash", HASH.receipt,
  ];

  it("should print the recorded document, reading the current one when it is given", () => {
    const directory = mkdtempSync(join(tmpdir(), "state-approvals-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const current = join(directory, "approvals.mdcx");
    writeFileSync(current, example("approvals"));

    const result = spawnSync(command, [...args, "--current", current], { encoding: "utf8" });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(recordPlanApproval(example("approvals"), APPROVAL));
  });

  it("should print when the first node binding a receipt was decided and the hash it binds, and nothing for an unbound receipt", () => {
    const directory = mkdtempSync(join(tmpdir(), "state-approvals-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const current = join(directory, "approvals.mdcx");
    writeFileSync(current, recordPlanApproval(undefined, APPROVAL));

    const bound = spawnSync(command, ["--receipt-binding", APPROVAL.receipt.uri, "--current", current], { encoding: "utf8" });
    const unbound = spawnSync(command, ["--receipt-binding", "artifacts/plan-approvals/y.json", "--current", current], { encoding: "utf8" });

    expect([bound.status, JSON.parse(bound.stdout)]).toEqual([0, { decidedAt: APPROVAL.decidedAt, hash: HASH.receipt }]);
    expect([unbound.status, unbound.stdout]).toEqual([0, ""]);
  });

  it("should exit 2 on an incomplete command line", () => {
    expect(spawnSync(command, ["--work-id", WORK], { encoding: "utf8" }).status).toBe(2);
  });
});
