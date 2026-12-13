#!/usr/bin/env -S bun --install=force
/**
 * records a user's plan approval as approval nodes in the stream's
 * `approvals.mdcx`, through the state codec, so `save-approved-plan` never
 * hand-writes MDCX. `references/approvals.md` owns what an approval node means.
 *
 * As a command, `state-approvals.ts --work-id ID --revision N --decided-at TS
 * --goal-hash H --plan-hash H --receipt-uri URI --receipt-hash H [--current FILE]`
 * prints the approvals document with the revision's nodes appended to the one
 * in FILE, or to a new document when FILE is not given; exit 2 is an unusable
 * command line, exit 1 a refused record. `state-approvals.ts --receipt-binding URI
 * --current FILE` prints `{decidedAt, hash}` of the first node binding receipt URI,
 * or nothing when none binds it, so a lost receipt is rebuilt at its original
 * instant and checked against the hash its nodes bind.
 */

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { decodeDocument, encodeDocument, fileDigestOf, fileHash } from "./state-codec.ts";

import type { DocumentInput, EntityBlockInput } from "./state-codec.ts";

/** one approval of a plan revision, as the plan-approval receipt records it */
export interface PlanApproval {
  /** the stream the approval belongs to */
  readonly workId: string;
  /** the approval publication revision, which names the nodes */
  readonly revision: number;
  /** when this save recorded the approval, as a UTC ISO-8601 instant */
  readonly decidedAt: string;
  /** sha256 of each approved projection's bytes, by stream-relative file */
  readonly subjects: Readonly<Record<"goal.mdcx" | "plan.mdcx", string>>;
  /** the immutable plan-approval receipt and the sha256 of its bytes */
  readonly receipt: { readonly uri: string; readonly hash: string };
}

/** the node name each approved projection gets, so a charter and a plan approval read apart */
const NODE_NAMES = { "goal.mdcx": "charter", "plan.mdcx": "plan" } as const;

/** the actor a plan-approval receipt's `approved_by: user` names, from `works/<id>/approvals.mdcx` */
const OWNER = "../../actors.mdcx#owner";

/**
 * appends the revision's approved nodes to the stream's approvals, once
 * @param current the stream's `approvals.mdcx` source, or undefined when it has none yet
 * @param approval the approval to record
 * @returns the approvals source; the current bytes unchanged when a retry finds every node recorded
 * @throws {Error} when the current document does not decode, or holds a node of this revision naming other content or another receipt
 */
export function recordPlanApproval(
  current: string | undefined,
  approval: PlanApproval,
): string {
  const path = `works/${approval.workId}/approvals.mdcx`;
  const document = current === undefined ? undefined : decodeDocument(current, "approvals", path);

  if (document?.status === "invalid")
    throw new Error(`${path} does not decode: ${JSON.stringify(document.issues)}`);

  const base: DocumentInput<"approvals"> = document?.document ?? {
    attributes: { schema: "essential.state/v1", workId: approval.workId },
    blocks: [{ prose: "# Approvals" }],
  };
  const recorded = new Map(
    base.blocks.flatMap((block) =>
      "type" in block && block.type === "approval" ? [[block.ref, block.attributes] as const] : [],
    ),
  );
  const added = (Object.keys(NODE_NAMES) as (keyof typeof NODE_NAMES)[]).flatMap((uri) =>
    approvalNode({ path, approval, recorded, uri }),
  );

  if (current !== undefined && !added.length) return current;

  return encodeDocument("approvals", { attributes: base.attributes, blocks: [...base.blocks, ...added] });
}

/**
 * the approval node one projection needs, or none when this revision already records it
 * @param input the projection and what the document already records
 * @param input.path state-root-relative approvals path, for the error
 * @param input.approval the approval to record
 * @param input.recorded attributes of every approval node already recorded, by ref
 * @param input.uri the approved projection
 * @returns the node to append, or none
 * @throws {Error} when a node of this revision names other content or another receipt
 */
function approvalNode({ path, approval, recorded, uri }: {
  readonly path: string;
  readonly approval: PlanApproval;
  readonly recorded: ReadonlyMap<string, EntityBlockInput<"approvals", "approval">["attributes"]>;
  readonly uri: keyof typeof NODE_NAMES;
}): EntityBlockInput<"approvals", "approval">[] {
  const ref = `approval-${NODE_NAMES[uri]}-${approval.revision}`;
  const named = recorded.get(ref);

  if (named) {
    const receipt = "receipt" in named ? named.receipt : undefined;

    // a node recorded before receipt hashes were tagged binds the same digest untagged
    if (
      named.subject.uri !== uri ||
      fileDigestOf(named.subject.hash) !== approval.subjects[uri] ||
      receipt?.uri !== approval.receipt.uri ||
      fileDigestOf(receipt.hash) !== approval.receipt.hash
    )
      throw new Error(`${path}#${ref} already names other content or another receipt`);

    return [];
  }

  return [
    {
      type: "approval",
      ref,
      attributes: {
        state: "approved",
        subject: { uri, hash: fileHash(approval.subjects[uri]) },
        approver: OWNER,
        decidedAt: approval.decidedAt,
        scope: `The approved plan, publication revision ${approval.revision}`,
        exceptions: [],
        receipt: { uri: approval.receipt.uri, hash: fileHash(approval.receipt.hash) },
      },
      body: "Recorded by save-approved-plan from the user's plan approval.",
    },
  ];
}

/** what the first approved node binding a receipt records about it */
export interface ReceiptBinding {
  /** when that node was decided; the save that wrote it created the receipt at that instant */
  readonly decidedAt: string;
  /** sha256 hex digest the node binds the receipt's bytes to, tagged or not as recorded; absent when it binds none */
  readonly hash?: string;
}

/**
 * reads the first approved node binding a receipt, so a lost receipt is rebuilt and verified against it
 * @param current the stream's `approvals.mdcx` source
 * @param receiptUri the receipt's work-relative uri
 * @returns the binding, or undefined when no node binds the receipt
 * @throws {Error} when the document does not decode
 */
export function receiptBinding(current: string, receiptUri: string): ReceiptBinding | undefined {
  const decoded = decodeDocument(current, "approvals", "approvals.mdcx");

  if (decoded.status === "invalid") throw new Error(`approvals.mdcx does not decode: ${JSON.stringify(decoded.issues)}`);

  for (const block of decoded.document.blocks) {
    if (!("type" in block) || block.type !== "approval" || block.attributes.state !== "approved") continue;

    const { decidedAt, receipt } = block.attributes;

    if (receipt?.uri !== receiptUri) continue;

    const digest = fileDigestOf(receipt.hash);

    return { decidedAt, ...(digest && { hash: digest }) };
  }

  return undefined;
}

if (import.meta.main) {
  const usage =
    "usage: state-approvals.ts --work-id ID --revision N --decided-at TS --goal-hash H --plan-hash H --receipt-uri URI --receipt-hash H [--current FILE]\n       state-approvals.ts --receipt-binding URI --current FILE\n";
  const text = { type: "string" } as const;
  let values: Partial<Record<string, string | boolean>> = {};

  try {
    ({ values } = parseArgs({
      options: {
        "work-id": text,
        revision: text,
        "decided-at": text,
        "goal-hash": text,
        "plan-hash": text,
        "receipt-uri": text,
        "receipt-hash": text,
        current: text,
        "receipt-binding": text,
      },
      strict: true,
    }));
  } catch {
    process.stderr.write(usage);
    process.exit(2);
  }

  const value = (name: string): string | undefined => {
    const given = values[name];

    return typeof given === "string" ? given : undefined;
  };
  const current = value("current");
  const bound = value("receipt-binding");

  if (bound !== undefined) {
    if (current === undefined) {
      process.stderr.write(usage);
      process.exit(2);
    }

    try {
      const binding = receiptBinding(readFileSync(current, "utf8"), bound);

      process.stdout.write(binding ? JSON.stringify(binding) : "");
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }

    process.exit(0);
  }

  const workId = value("work-id");
  const revision = value("revision");
  const decidedAt = value("decided-at");
  const goalHash = value("goal-hash");
  const planHash = value("plan-hash");
  const receiptUri = value("receipt-uri");
  const receiptHash = value("receipt-hash");

  if (
    !workId || !decidedAt || !goalHash || !planHash || !receiptUri || !receiptHash ||
    !revision || !/^[1-9][0-9]*$/.test(revision)
  ) {
    process.stderr.write(usage);
    process.exit(2);
  }

  try {
    process.stdout.write(
      recordPlanApproval(current === undefined ? undefined : readFileSync(current, "utf8"), {
        workId,
        revision: Number(revision),
        decidedAt,
        subjects: { "goal.mdcx": goalHash, "plan.mdcx": planHash },
        receipt: { uri: receiptUri, hash: receiptHash },
      }),
    );
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
