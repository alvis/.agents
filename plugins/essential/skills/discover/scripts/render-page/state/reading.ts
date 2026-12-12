import type { Block, Section } from "../types.ts";
import type { Tree } from "./read.ts";

/**
 * draws how the board read the tree it was built from.
 *
 * this section is the board's own provenance: a state file can name a work id
 * other than its directory, a drawn stream's record can carry codec issues
 * beyond its root, legacy Markdown state can remain at the state root, and a
 * stream can be set aside — because its root did not decode, because it is a
 * legacy Markdown stream handled by hand, or because it finished
 * long ago. Every one of those is a fact
 * about the record rather than about the work, and a board that quietly
 * dropped them would be a board nobody could use to go and fix the record.
 * @param tree everything the tree had to say
 * @returns the section
 */
export function readingSection(tree: Tree): Section {
  const blocks: Block[] = [
    streamsTable(tree),
    ...misnamedBlocks(tree),
    ...flaggedBlocks(tree),
    ...legacyBlocks(tree),
    ...excludedBlocks(tree),
  ];

  return {
    id: "reading",
    label: "Reading",
    eyebrow: "Provenance",
    title: "How this board read the record",
    blocks,
  };
}

/**
 * tabulates every drawn stream
 * @param tree everything the tree had to say
 * @returns the streams table
 */
function streamsTable(tree: Tree): Block {
  return {
    type: "table",
    columns: ["Stream", "Phase", "Updated", "Tasks"],
    rows: tree.streams.map((stream) => ({
      cells: [
        { text: [{ kind: "code" as const, text: stream.id }] },
        { text: stream.phase },
        { text: stream.updated },
        { text: `${stream.tasks.length}` },
      ],
    })),
  };
}

/**
 * calls out state files that record a work id other than their directory's
 * @param tree everything the tree had to say
 * @returns the callout, or nothing when every stream is named by its directory
 */
function misnamedBlocks(tree: Tree): Block[] {
  const misnamed = tree.streams.filter((stream) => stream.claimed);

  if (!misnamed.length) return [];

  return [
    {
      type: "callout",
      tone: "bad",
      title: "A state file records a work id that is not its own",
      lead: `${misnamed.length} stream${misnamed.length === 1 ? "" : "s"}`,
      text: `${misnamed
        .map((stream) => `${stream.id} records ${stream.claimed}`)
        .join(". ")}. The directory name is what this board reads a stream by, because it is what a stream is addressed by and a filesystem cannot hold two of one name. A file claiming another name is drawn here rather than obeyed: obeying it lets one stream take another's place above, or take the name of one this board set aside.`,
    },
  ];
}

/**
 * lists drawn streams whose record beyond the root carries codec issues
 * @param tree everything the tree had to say
 * @returns the callout and its table, or nothing when no stream is flagged
 */
function flaggedBlocks(tree: Tree): Block[] {
  if (!tree.flagged.length) return [];

  return [
    {
      type: "callout",
      tone: "bad",
      title: "Streams drawn from a record with issues",
      lead: `${tree.flagged.length} flagged`,
      text: "Each stream's root registry decoded, so its tasks are drawn above; the rest of its record did not pass the codec, and each issue is listed so the record can be repaired.",
    },
    {
      type: "table",
      columns: ["Flagged", "Issues"],
      rows: tree.flagged.map(({ id, reason }) => ({
        cells: [
          { text: [{ kind: "code" as const, text: id }] },
          { text: reason, verdict: "bad" as const },
        ],
      })),
    },
  ];
}

/**
 * lists legacy Markdown state left at the state root, which is handled by hand and not drawn
 * @param tree everything the tree had to say
 * @returns the callout, or nothing when no legacy file remains
 */
function legacyBlocks(tree: Tree): Block[] {
  if (!tree.legacy.length) return [];

  return [
    {
      type: "callout",
      tone: "neutral",
      title: "Legacy Markdown state at the state root",
      lead: `${tree.legacy.length} file${tree.legacy.length === 1 ? "" : "s"}`,
      text: `${tree.legacy.map(({ path }) => path).join(", ")} are handled by hand, so this board does not read them.`,
    },
  ];
}

/**
 * lists the streams this board set aside, with each reason
 * @param tree everything the tree had to say
 * @returns the callout and its table, or nothing when no stream was set aside
 */
function excludedBlocks(tree: Tree): Block[] {
  if (!tree.excluded.length) return [];

  const legacy = tree.excluded.filter(({ issues }) =>
    issues.some(({ code }) => code === "legacy_stream"),
  ).length;

  return [
    {
      type: "callout",
      tone: "neutral",
      title: "Streams this board set aside",
      lead: `${tree.excluded.length} excluded`,
      text: legacy
        ? `${legacy} ${legacy === 1 ? "is a" : "are"} legacy Markdown ${legacy === 1 ? "stream" : "streams"}, handled by hand, so this board does not read ${legacy === 1 ? "it" : "them"}. Each set-aside stream is listed with its reason.`
        : "Each set-aside stream is listed with its reason.",
    },
    {
      type: "table",
      columns: ["Set aside", "Why"],
      rows: tree.excluded.map(({ id, reason, issues }) => ({
        cells: [
          { text: [{ kind: "code" as const, text: id }] },
          issues.some(({ code }) => code !== "legacy_stream")
            ? { text: reason, verdict: "bad" as const }
            : { text: reason },
        ],
      })),
    },
  ];
}
