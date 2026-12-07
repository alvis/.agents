/**
 * semantic parity (design D5): every fact the legacy text carries must reach
 * the converted document or be accounted for by a residue entry; the
 * converted document may add facts of its own.
 */

import { KEYED_FACT } from "./kinds/row-facts.ts";

import type { DecodedDocument } from "../../../../scripts/state-codec.ts";
import type { DocumentKind } from "../../../../scripts/state-model.ts";
import type { ApprovalOutput, KindMigration, ParityFacts, ParityOutputs, Residue } from "./contract.ts";

/** one family of parity facts */
export type FactFamily = keyof ParityFacts;

/** legacy facts nothing accounts for, by family */
export type MissingFacts = { readonly [Family in FactFamily]: readonly string[] };

/** every fact family, in report order */
export const FACT_FAMILIES = [
  "ids",
  "statuses",
  "edges",
  "evidence",
  "links",
] as const satisfies readonly FactFamily[];

/**
 * finds the legacy facts that neither the converted document nor the residue accounts for
 * @param legacy facts scanned from the legacy text
 * @param converted facts read back from the decoded document
 * @param residue the conversion's residue; its `facts` explain their loss
 * @returns missing facts per family, each once, in legacy order
 */
export function compareFacts(
  legacy: ParityFacts,
  converted: ParityFacts,
  residue: readonly Residue[],
): MissingFacts {
  const reasons = residue.flatMap((entry) => entry.facts ?? []);
  const explained = new Set(reasons);
  const missing = (family: FactFamily): readonly string[] => {
    const kept = new Set(converted[family]);
    // a keyed fact stands for each row sharing its key, so every legacy copy needs its own account
    const accounts = count([...converted[family], ...reasons].filter((fact) => KEYED_FACT.test(fact)));
    const needed = count(legacy[family].filter((fact) => KEYED_FACT.test(fact)));

    return [
      ...new Set(
        legacy[family].filter((fact) =>
          KEYED_FACT.test(fact) ? needed.get(fact)! > (accounts.get(fact) ?? 0) : !kept.has(fact) && !explained.has(fact),
        ),
      ),
    ];
  };

  return {
    ids: missing("ids"),
    statuses: missing("statuses"),
    edges: missing("edges"),
    evidence: missing("evidence"),
    links: missing("links"),
  };
}

/**
 * counts each fact
 * @param facts facts, repeats included
 * @returns fact to occurrences
 */
function count(facts: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();

  for (const fact of facts) counts.set(fact, (counts.get(fact) ?? 0) + 1);

  return counts;
}

/**
 * lists unexplained facts flat, for the plan report and its scope verdict
 * @param legacy facts scanned from the legacy text
 * @param converted facts read back from the decoded document
 * @param residue the conversion's residue
 * @returns `<family> <fact>` for each missing fact; empty when parity holds
 */
export function unexplainedFacts(
  legacy: ParityFacts,
  converted: ParityFacts,
  residue: readonly Residue[],
): readonly string[] {
  const missing = compareFacts(legacy, converted, residue);

  return FACT_FAMILIES.flatMap((family) =>
    missing[family].map((fact) => `${family} ${fact}`),
  );
}

/**
 * the facts the decoded outputs hold: the live document's, and those of the
 * nodes its history document holds, read by the kind's own reader as if live,
 * so no fact comes from the converter's own scan
 * @param migration the kind migration
 * @param live the decoded live document
 * @param history the decoded history document, when the file yields one
 * @param outputs the scope's other decoded outputs the document links into
 * @returns every converted fact per family
 */
export function placedFacts(
  migration: KindMigration,
  live: DecodedDocument<DocumentKind>,
  history: DecodedDocument<"history"> | undefined,
  outputs: ParityOutputs = {},
): ParityFacts {
  const own = migration.convertedFacts(live, outputs);
  let placed: ParityFacts | undefined;

  try {
    // the history keeps the kind's node types; an unverified node's refused value may be text the reader cannot read, which then counts for nothing
    placed = history && migration.convertedFacts({ ...live, blocks: history.blocks } as unknown as DecodedDocument<DocumentKind>, outputs);
  } catch {
    placed = undefined;
  }

  if (!placed) return own;

  const facts = placed;

  return {
    ids: [...own.ids, ...facts.ids],
    statuses: [...own.statuses, ...facts.statuses],
    edges: [...own.edges, ...facts.edges],
    evidence: [...own.evidence, ...facts.evidence],
    links: [...own.links, ...facts.links],
  };
}

/**
 * the residue whose facts may explain a loss: content kept only in the retained
 * legacy file, or placed in a node the outputs actually hold
 * @param residue the conversion's residue
 * @param history the history document's path and decoded nodes
 * @param approvals the approval nodes the conversion yields
 * @param approvalsPath state-root-relative `approvals.mdcx` that holds them
 * @returns the residue entries that count
 */
export function placedResidue(
  residue: readonly Residue[],
  history: { readonly path: string; readonly decoded: DecodedDocument<"history"> } | undefined,
  approvals: readonly ApprovalOutput[],
  approvalsPath: string,
): Residue[] {
  const nodes = new Set([
    ...(history ? history.decoded.blocks.flatMap((block) => ("type" in block ? [`${history.path}#${block.ref}`] : [])) : []),
    ...approvals.map(({ ref }) => `${approvalsPath}#${ref}`),
  ]);

  return residue.filter(({ placement }) => !placement || nodes.has(`${placement.path}#${placement.ref}`));
}

/**
 * reads the evidence nodes of a decoded stream root
 * @param root the decoded stream root, when the scope converted one
 * @returns each evidence node's ref and summary
 */
export function rootEvidenceOf(root: DecodedDocument<DocumentKind> | undefined): ReadonlyMap<string, string> {
  const blocks = (root?.blocks ?? []) as readonly { readonly type?: string; readonly ref?: string; readonly attributes?: { readonly summary?: unknown } }[];

  return new Map(
    blocks.flatMap((block) => (block.type === "evidence" && block.ref ? [[block.ref, String(block.attributes?.summary ?? "")] as const] : [])),
  );
}
