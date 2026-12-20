import { entitiesOf } from "./document.ts";
import { resolveLink } from "./links.ts";

import type { DocumentKind } from "../state-model.ts";
import type {
  AnyDecodedDocument,
  DecodedDocument,
  StateIssue,
} from "./document.ts";
import type { StateGraph } from "./graph.ts";

/** the five disposition counts an area summary carries for its findings */
const DISPOSITIONS = [
  "open",
  "fixed",
  "acknowledged",
  "deferred",
  "skipped",
] as const;

/** the document kind each record index lists */
const RECORD_KINDS = {
  proposals: "proposal",
  changes: "change",
  decisions: "decision",
  design: "design",
} as const satisfies Record<string, DocumentKind>;

/**
 * checks the cross-entity and cross-document rules the per-kind schemas cannot see
 * @param graph decoded state graph
 * @returns one invariant violation per broken rule
 */
export function checkInvariants(graph: StateGraph): StateIssue[] {
  return [
    ...[...graph.documents.values()].flatMap((document) => [
      ...documentInvariants(document, graph.documents),
      ...originInvariants(document),
    ]),
    ...unknownActorLinks(graph),
  ];
}

/**
 * holds a document's nodes to their origins: a node under a root that names a source never names its own,
 * and an origin-gated node — a legacy approval or completion, or the unverified form — reaches a source
 * @param document decoded document
 * @returns one violation per node breaking either rule
 */
function originInvariants(document: AnyDecodedDocument): StateIssue[] {
  const rooted = rootSource(document) !== undefined;

  return document.blocks.flatMap((block) => {
    if (!("type" in block)) return [];

    const origin = originOf(block.attributes);
    const violation = (message: string): StateIssue[] => [
      { code: "invariant_violation", path: document.path, ref: block.ref, message },
    ];

    if (rooted && origin && (origin.source !== undefined || origin.migratedAt !== undefined))
      return violation("names its own source while its root origin names one");

    if (gated(block.attributes) && !rooted && origin?.source === undefined)
      return violation("stands only on migrated content yet reaches no source");

    return [];
  });
}

/**
 * tells whether a node only migrated content may carry: a legacy approval or completion, or the unverified form
 * @param attributes the node's validated attributes
 * @returns true for an origin-gated node
 */
function gated(attributes: unknown): boolean {
  return field(attributes, "state") === "legacy" || field(attributes, "verification") === "unverified";
}

/**
 * refuses a link to an actor of unknown party from a node, or root, that reaches no source, so only migrated content can name no one
 * @param graph decoded state graph
 * @returns one violation per such link
 */
function unknownActorLinks(graph: StateGraph): StateIssue[] {
  return graph.links.flatMap((link) => {
    if (link.node !== "actor") return [];

    const actor = graph.documents
      .get(link.target)
      ?.blocks.find((block) => "ref" in block && block.ref === link.targetRef);
    const linking = graph.documents.get(link.from);
    const holder =
      link.ref === undefined
        ? undefined
        : linking?.blocks.find((block) => "ref" in block && block.ref === link.ref);
    const own = holder && "attributes" in holder ? originOf(holder.attributes)?.source : undefined;

    if (
      !actor ||
      !("attributes" in actor) ||
      field(actor.attributes, "party") !== "unknown" ||
      own !== undefined ||
      (linking && rootSource(linking) !== undefined)
    )
      return [];

    return [
      {
        code: "invariant_violation",
        path: link.from,
        ...(link.ref && { ref: link.ref }),
        message: `links the unknown actor ${link.target}#${link.targetRef} yet reaches no source`,
      },
    ];
  });
}

/**
 * reads the source a document's root names: a live root's `origin.source`, or a history root's `source`
 * @param document decoded document
 * @returns the source, or undefined where the root names none
 */
function rootSource(document: AnyDecodedDocument): unknown {
  return document.kind === "history"
    ? document.attributes.source
    : originOf(document.attributes)?.source;
}

/**
 * reads a node's origin, whatever its kind
 * @param attributes validated attributes
 * @returns the origin's source and migration time, or undefined where the node records none
 */
function originOf(
  attributes: unknown,
): { readonly source?: unknown; readonly migratedAt?: unknown } | undefined {
  const origin = field(attributes, "origin");

  return typeof origin === "object" && origin !== null
    ? { source: field(origin, "source"), migratedAt: field(origin, "migratedAt") }
    : undefined;
}

/**
 * reads one property of a validated attribute mapping
 * @param value candidate mapping
 * @param key property name
 * @returns the property, or undefined when the value is no mapping or lacks it
 */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
}

/**
 * dispatches the rules that apply to one document's kind
 * @param document decoded document
 * @param documents every decoded document by path
 * @returns the document's violations
 */
function documentInvariants(
  document: AnyDecodedDocument,
  documents: ReadonlyMap<string, AnyDecodedDocument>,
): StateIssue[] {
  switch (document.kind) {
    case "stream":
      return streamInvariants(document, documents);
    case "review":
      return reviewInvariants(document, documents);
    case "record-index":
      return indexInvariants(
        document.path,
        entitiesOf(document, "record-row"),
        RECORD_KINDS[document.attributes.records],
        documents,
      );
    case "backlogs":
      return indexInvariants(
        document.path,
        entitiesOf(document, "backlog-row"),
        "backlog",
        documents,
      );
    default:
      return [];
  }
}

/**
 * checks task references, the dependency graph, the current task, and completion
 * @param document decoded stream document
 * @param documents every decoded document by path, for a child's root registry
 * @returns the stream's violations
 */
function streamInvariants(
  document: DecodedDocument<"stream">,
  documents: ReadonlyMap<string, AnyDecodedDocument>,
): StateIssue[] {
  const tasks = entitiesOf(document, "task");
  const local = new Set(tasks.map((task) => task.ref));
  const registry = rootRegistry(document, documents);
  const known = (ref: string): boolean => local.has(ref) || registry.has(ref);
  const violation = (ref: string | undefined, message: string): StateIssue => ({
    code: "invariant_violation",
    path: document.path,
    ...(ref && { ref }),
    message,
  });
  const references = tasks.flatMap((task) => [
    ...task.attributes.dependsOn
      .filter((target) => !known(target))
      .map((target) => violation(task.ref, `depends on missing ${target}`)),
    ...(task.attributes.status === "superseded"
      ? task.attributes.replacedBy
          .filter((target) => !known(target))
          .map((target) =>
            violation(task.ref, `is replaced by missing ${target}`),
          )
      : []),
  ]);
  const cycles = cyclicTasks(tasks).map((ref) =>
    violation(ref, "sits on a dependency cycle"),
  );
  const attributes = document.attributes;
  const root =
    attributes.role === "root"
      ? [
          ...(attributes.currentTask !== undefined &&
          !local.has(attributes.currentTask)
            ? [
                violation(
                  undefined,
                  `current task ${attributes.currentTask} is not a task in this document`,
                ),
              ]
            : []),
          ...((attributes.phase === "completed" ||
            attributes.phase === "archived") &&
          !entitiesOf(document, "completion").length
            ? [
                violation(
                  undefined,
                  `a ${attributes.phase} stream needs a completion block`,
                ),
              ]
            : []),
          ...parkingInvariants(document, violation),
        ]
      : [];

  return [...references, ...cycles, ...root];
}

/**
 * pairs phase `parked` with its parking receipt: a parked stream records why
 * and from where it left, and a receipt on any other phase is stale
 * @param document decoded stream root
 * @param violation builds one violation of the stream document
 * @returns the pairing's violation, or none
 */
function parkingInvariants(
  document: DecodedDocument<"stream">,
  violation: (ref: string | undefined, message: string) => StateIssue,
): StateIssue[] {
  const parked = document.attributes.role === "root" && document.attributes.phase === "parked";
  const receipt = entitiesOf(document, "parking").length > 0;

  if (parked && !receipt) return [violation(undefined, "a parked stream needs a parking block")];
  if (!parked && receipt) return [violation("parking", "a parking block belongs only to a parked stream")];

  return [];
}

/**
 * names the root registry a child stream document's task references resolve against
 * @param path state-root-relative path of a stream document
 * @returns the stream's root `state.mdcx`
 */
export function registryPath(path: string): string {
  return path.replace(/\/state\/[^/]+$/, "/state.mdcx");
}

/**
 * collects the task refs of a child stream's root registry
 * @param document decoded stream document
 * @param documents every decoded document by path
 * @returns the root registry's task refs; empty for a root or an unloaded registry
 */
function rootRegistry(
  document: DecodedDocument<"stream">,
  documents: ReadonlyMap<string, AnyDecodedDocument>,
): ReadonlySet<string> {
  const registry = documents.get(registryPath(document.path));

  return document.attributes.role === "child" && registry?.kind === "stream"
    ? new Set(entitiesOf(registry, "task").map((task) => task.ref))
    : new Set();
}

/**
 * finds tasks whose dependency edges inside the document close a cycle
 * @param tasks the document's task blocks
 * @returns the ref at which each cycle was closed
 */
function cyclicTasks(
  tasks: readonly {
    readonly ref: string;
    readonly attributes: { readonly dependsOn: readonly string[] };
  }[],
): string[] {
  const edges = new Map(
    tasks.map((task) => [task.ref, task.attributes.dependsOn]),
  );
  const finished = new Set<string>();
  const closing = new Set<string>();
  const visit = (ref: string, path: ReadonlySet<string>): void => {
    if (finished.has(ref)) return;
    for (const target of edges.get(ref) ?? []) {
      if (path.has(target)) closing.add(ref);
      else visit(target, new Set([...path, target]));
    }
    finished.add(ref);
  };

  for (const ref of edges.keys()) visit(ref, new Set([ref]));

  return [...closing];
}

/**
 * checks that every area summary links a review area whose finding dispositions equal its counts
 * @param document decoded review roll-up
 * @param documents every decoded document by path
 * @returns one violation per mislinked or mismatched area
 */
function reviewInvariants(
  document: DecodedDocument<"review">,
  documents: ReadonlyMap<string, AnyDecodedDocument>,
): StateIssue[] {
  return entitiesOf(document, "area-summary").flatMap((summary) => {
    const target = resolveLink(document.path, summary.attributes.path)?.target;
    const area = target === undefined ? undefined : documents.get(target);

    if (!area) return [];

    if (area.kind !== "review-area") {
      return [
        {
          code: "invariant_violation",
          path: document.path,
          ref: summary.ref,
          message: `links a ${area.kind} document where a review area belongs`,
        },
      ];
    }

    const findings = entitiesOf(area, "finding");
    const mismatched = DISPOSITIONS.filter(
      (status) =>
        summary.attributes[status] !==
        findings.filter((finding) => finding.attributes.status === status)
          .length,
    );

    return mismatched.length
      ? [
          {
            code: "invariant_violation",
            path: document.path,
            ref: summary.ref,
            message: `${mismatched.join(", ")} disagree with the findings in ${area.path}`,
          },
        ]
      : [];
  });
}

/**
 * checks that every index row links a document of the kind the index lists
 * @param path index path
 * @param rows index rows
 * @param expected kind each row must link
 * @param documents every decoded document by path
 * @returns one violation per row linking another kind
 */
function indexInvariants(
  path: string,
  rows: readonly {
    readonly ref: string;
    readonly attributes: { readonly path: string };
  }[],
  expected: DocumentKind,
  documents: ReadonlyMap<string, AnyDecodedDocument>,
): StateIssue[] {
  return rows.flatMap((row) => {
    const target = resolveLink(path, row.attributes.path)?.target;
    const linked = target === undefined ? undefined : documents.get(target);

    return linked && linked.kind !== expected
      ? [
          {
            code: "invariant_violation",
            path,
            ref: row.ref,
            message: `links a ${linked.kind} document where the index lists ${expected}`,
          },
        ]
      : [];
  });
}
