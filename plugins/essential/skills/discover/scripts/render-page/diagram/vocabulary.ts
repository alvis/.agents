import type { EdgeKind, NodeRole } from "./shape.ts";

/** every role, in the order the legend lists them. */
export const NODE_ROLES = [
  "client",
  "edge",
  "domain",
  "engine",
  "source",
  "derived",
  "ephemeral",
] as const;

/** every edge kind, in the order the legend lists them. */
export const EDGE_KINDS = ["flow", "fanout", "derive"] as const;

/** every direction a diagram may flow, the default first. */
export const DIAGRAM_FLOWS = ["down", "across"] as const;

/**
 * the tag drawn inside each node.
 *
 * plain words rather than the role's own name, because a board is also read by
 * people who have to approve a system without building one.
 *
 * This mapping is injective, which is what makes the role recoverable under
 * `filter: grayscale(1)` without reading any other channel.
 */
export const ROLE_TAG: Record<NodeRole, string> = {
  client: "Outside",
  edge: "Entry",
  domain: "Logic",
  engine: "Process",
  source: "Record",
  derived: "Copy",
  ephemeral: "Temporary",
};

/** what each role means, for the legend and the text list. */
export const ROLE_NOTE: Record<NodeRole, string> = {
  client: "not part of this system",
  edge: "lets requests in, keeps nothing",
  domain: "decides what happens",
  engine: "does the heavy work",
  source: "what everything else relies on",
  derived: "can be rebuilt from a record",
  ephemeral: "can be lost at any time",
};

/** what each edge kind means, used whenever an edge declares no label. */
export const KIND_NOTE: Record<EdgeKind, string> = {
  flow: "goes to",
  fanout: "goes to many",
  derive: "is copied into",
};

