import { describe, expect, it } from "vitest";

import { decodeDocument, encodeDocument } from "../../../../../scripts/state-codec.ts";
import { edit, example, WORK } from "../../../../../scripts/state-codec/test-support.ts";
import { streamFrom } from "./model.ts";

import type { DecodedDocument } from "../../../../../scripts/state-codec.ts";

/** where every decoded fixture claims to sit */
const PATH = `works/${WORK}/state.mdcx`;

/**
 * decodes a stream source the codec must accept
 * @param source the MDCX source
 * @returns the decoded document
 */
function decoded(source: string): DecodedDocument<"stream"> {
  const result = decodeDocument(source, "stream", PATH);
  if (result.status !== "decoded") throw new Error(JSON.stringify(result.issues));

  return result.document;
}

describe("fn:streamFrom", () => {
  it("should draw a decoded root registry as the stream and tasks it records", () => {
    expect(streamFrom(WORK, decoded(example("stream")))).toEqual({
      id: WORK,
      claimed: "",
      phase: "completed",
      updated: "2026-12-05T23:50:47Z",
      owner: "tech-lead",
      next: "Publish the contract pull request.",
      blockedOn: "",
      tasks: [
        {
          id: "task-LFE",
          status: "done",
          task: "Define the contract",
          targets: ["plugins/essential/scripts/state-model.ts"],
          owner: "Tech lead (tech-lead)",
          depends: [],
          required: true,
          acceptance: ["goal.mdcx#sc-1"],
          evidence: ["Contract tests pass"],
          unblock: "",
        },
        {
          id: "task-JSN",
          status: "superseded",
          task: "Generate JSON Schema",
          targets: [],
          owner: "Tech lead",
          depends: [],
          required: false,
          acceptance: [],
          evidence: [],
          unblock: "",
        },
      ],
    });
  });

  it("should carry what frees a blocked task", () => {
    const blocked = edit(
      "stream",
      "status: superseded, summary: Generate JSON Schema, targets: [], dependsOn: [], required: false, acceptance: [], owner: {role: Tech lead}, reason: Zod is the only schema, replacedBy: [task-LFE]",
      "status: blocked, summary: Generate JSON Schema, targets: [], dependsOn: [task-LFE], required: true, acceptance: [], owner: {role: Tech lead}, unblock: Ask the reviewer",
    );

    expect(streamFrom(WORK, decoded(blocked))?.tasks[1]).toMatchObject({
      status: "blocked",
      depends: ["task-LFE"],
      unblock: "Ask the reviewer",
    });
  });

  it("should show an evidence link to another document as the link it records", () => {
    const linked = edit(
      "stream",
      'evidence: ["#ev-contract-tests"]}',
      'evidence: ["journal.mdcx#ev-elsewhere"]}',
    );

    expect(streamFrom(WORK, decoded(linked))?.tasks[0]?.evidence).toEqual([
      "journal.mdcx#ev-elsewhere",
    ]);
  });

  it("should name the work id a registry claims when its directory says otherwise", () => {
    expect(streamFrom("elsewhere", decoded(example("stream")))?.claimed).toBe(WORK);
  });

  it("should draw no stream from a child mirror", () => {
    const child = encodeDocument("stream", {
      attributes: {
        schema: "essential.state/v1",
        workId: WORK,
        role: "child",
        parentTask: "task-LFE",
        stateRevision: 1,
        updated: "2026-12-05T23:50:47Z",
      },
      blocks: [],
    });

    expect(streamFrom(WORK, decoded(child))).toBeUndefined();
  });
});
