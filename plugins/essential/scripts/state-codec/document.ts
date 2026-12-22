import {
  Mdcx,
  ParseError,
  parse,
  stringify,
  ValidationError,
} from "contextual-markdown@1.1.0";
import { STATE_DOCUMENTS, stateMdcxSchema } from "../state-model.ts";

import type { z } from "zod@4.6.7";
import type {
  DocumentAttributes,
  DocumentAttributesInput,
  DocumentKind,
  EntityAttributes,
  EntityAttributesInput,
  EntityKind,
} from "../state-model.ts";

/** category of one refusal; stable for machine consumers */
export type StateIssueCode =
  | "parse_error"
  | "schema_violation"
  | "invariant_violation"
  | "graph_violation"
  | "legacy_stream";

/** one reason a state document or graph is refused */
export interface StateIssue {
  /** category of the refusal */
  readonly code: StateIssueCode;
  /** state-root-relative path of the offending document; empty for an unsaved one */
  readonly path: string;
  /** ref of the offending entity block, when the issue sits on one */
  readonly ref?: string;
  /** human-readable explanation */
  readonly message: string;
}

/** consecutive plain-Markdown nodes between entity blocks, as Markdown source */
export interface ProseBlock {
  /** Markdown source of the prose */
  readonly prose: string;
}

/** one validated entity block with branded attributes and its prose body */
export type EntityBlock<
  Kind extends DocumentKind,
  Entity extends EntityKind<Kind> = EntityKind<Kind>,
> = Entity extends unknown
  ? {
      readonly type: Entity;
      readonly ref: string;
      readonly attributes: EntityAttributes<Kind, Entity>;
      /** Markdown source of the block's prose, empty when it has none */
      readonly body: string;
    }
  : never;

/** one entity block a writer supplies */
export type EntityBlockInput<
  Kind extends DocumentKind,
  Entity extends EntityKind<Kind> = EntityKind<Kind>,
> = Entity extends unknown
  ? {
      readonly type: Entity;
      readonly ref: string;
      readonly attributes: EntityAttributesInput<Kind, Entity>;
      readonly body?: string;
    }
  : never;

/** a validated state document; its blocks are valid {@link DocumentInput} blocks again */
export interface DecodedDocument<Kind extends DocumentKind> {
  /** document kind bound by the path and declared by the front matter */
  readonly kind: Kind;
  /** state-root-relative path */
  readonly path: string;
  /** branded front-matter attributes */
  readonly attributes: DocumentAttributes<Kind>;
  /** root children in document order */
  readonly blocks: readonly (ProseBlock | EntityBlock<Kind>)[];
}

/** a decoded document of any kind, narrowed by `kind` */
export type AnyDecodedDocument = {
  [Kind in DocumentKind]: DecodedDocument<Kind>;
}[DocumentKind];

/** the outcome of decoding one document */
export type DecodeResult<Kind extends DocumentKind> =
  | { readonly status: "decoded"; readonly document: DecodedDocument<Kind> }
  | { readonly status: "invalid"; readonly issues: readonly StateIssue[] };

/** the outcome of decoding one document whose kind is known only at run time */
export type AnyDecodeResult =
  | { readonly status: "decoded"; readonly document: AnyDecodedDocument }
  | { readonly status: "invalid"; readonly issues: readonly StateIssue[] };

/** what a writer supplies to encode one document */
export interface DocumentInput<Kind extends DocumentKind> {
  /** front-matter attributes after `kind` and `type` */
  readonly attributes: DocumentAttributesInput<Kind>;
  /** root children in document order */
  readonly blocks: readonly (ProseBlock | EntityBlockInput<Kind>)[];
}

/** loosely typed MDCX node as the parser emits it */
interface TreeNode {
  readonly type: string;
  readonly kind?: string;
  readonly ref?: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children?: readonly TreeNode[];
}

/** metadata the canonical writer emits; this set round-trips through the parser */
const ENCODE_INCLUDES: NonNullable<
  NonNullable<Parameters<typeof stringify>[1]>["includes"]
> = ["meta", "type", "reference", "attributes", "closing"];

/** a wildcard never stands for a `.` or `..` segment, so no pattern matches a path that climbs out of its directory */
const NOT_DOT_SEGMENT = "(?!\\.\\.?(?:/|$))";

/** compiled location patterns, most literal first so a named file beats a wildcard sibling */
const LOCATIONS = Object.entries(STATE_DOCUMENTS)
  .flatMap(([kind, definition]) =>
    definition.paths.map((pattern) => ({
      kind,
      literal: pattern.replaceAll("*", "").length,
      expression: locationPattern(pattern),
    })),
  )
  .filter((location): location is typeof location & { kind: DocumentKind } =>
    isDocumentKind(location.kind),
  )
  .sort((left, right) => right.literal - left.literal);

/**
 * compiles one location pattern: `*` matches within one segment, a `**` segment zero or more whole segments
 * @param pattern state-root-relative path pattern
 * @returns the anchored expression
 */
function locationPattern(pattern: string): RegExp {
  const source = pattern
    .split("**/")
    .map((part) =>
      part
        .split("*")
        .map((literal) => literal.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(`${NOT_DOT_SEGMENT}[^/]+`),
    )
    .join(`(?:${NOT_DOT_SEGMENT}[^/]+/)*`);

  return new RegExp(`^${source}$`);
}

/** thrown when a writer asks to encode a document that would not decode */
export class StateValidationFailure extends Error {
  readonly issues: readonly StateIssue[];

  /**
   * creates a failure carrying every refusal reason
   * @param issues reasons in document order
   */
  constructor(issues: readonly StateIssue[]) {
    super(issues.map(describeIssue).join("\n"));
    this.name = "StateValidationFailure";
    this.issues = issues;
  }
}

/**
 * tells whether a state-root entry is filesystem metadata that every state reader skips: macOS writes an AppleDouble `._<name>` sidecar beside each file and folder it touches on a non-HFS volume (WebDAV, SMB, FAT), so a path with a `._` segment is never state, never legacy, and never residue
 * @param path entry name or state-root-relative path, `/`-separated
 * @returns true when the path or any folder above it is named `._<name>`
 */
export function isFilesystemMetadata(path: string): boolean {
  return /(?:^|\/)\._/.test(path);
}

/**
 * names the document kind a state-root location holds
 * @param path state-root-relative path
 * @returns the kind bound to the location, or undefined when no kind lives there
 */
export function kindForPath(path: string): DocumentKind | undefined {
  if (isFilesystemMetadata(path)) return undefined;

  // retirement moves a whole works/<id>/ directory into archive/<id>/ unchanged
  const live = path.replace(/^archive\//, "works/");

  return LOCATIONS.find(({ expression }) => expression.test(live))?.kind;
}

/**
 * tells whether a path is a pre-MDCX state document whose `.mdcx` successor is a state location
 * @param path state-root-relative path
 * @returns true for a legacy `.md` state document
 */
export function isLegacyStatePath(path: string): boolean {
  const successor = path.endsWith(".md") ? kindForPath(`${path}cx`) : undefined;

  // a history document has no Markdown predecessor, so no legacy file stands in its place
  return successor !== undefined && successor !== "history";
}

/**
 * builds the one `legacy_stream` issue every reader and writer raises on meeting a legacy `.md` state document: a pre-MDCX stream is read and written by hand under the state-write lease, so the tools name it and its path and stay out of it
 * @param legacy state-root-relative path of the legacy `.md` document
 * @returns the issue naming the stream, when the path sits in one, and the legacy path
 */
export function legacyStreamIssue(legacy: string): StateIssue {
  const stream = /^(?:works|archive)\/([^/]+)\//.exec(legacy)?.[1];

  return {
    code: "legacy_stream",
    path: legacy,
    message: `${stream ? `stream ${stream}: ` : ""}${legacy} is a legacy Markdown state document, handled by hand under the state-write lease`,
  };
}

/**
 * parses, validates, and brands one state document
 * @param source MDCX source text
 * @param kind kind the document's location binds
 * @param path state-root-relative path, used to locate issues
 * @returns the typed document, or every issue that refuses it
 */
export function decodeDocument<Kind extends DocumentKind>(
  source: string,
  kind: Kind,
  path: string,
): DecodeResult<Kind> {
  const checked = checkTree(() => parse(source), kind, path);

  if ("issues" in checked) {
    return { status: "invalid", issues: checked.issues };
  }

  // the content model just validated these values against the same Zod schemas, so parsing only adds brands
  const attributes = attributeSchema(kind, `state:${kind}`).parse(
    checked.tree.attributes ?? {},
  ) as DocumentAttributes<Kind>;

  return {
    status: "decoded",
    document: {
      kind,
      path,
      attributes,
      blocks: toBlocks<Kind>(kind, checked.tree.children ?? []),
    },
  };
}

/** results of {@link decodeAnyDocument} by kind, path, and source, least recently used first */
const decodedResults = new Map<string, AnyDecodeResult>();

/** the source characters `decodedResults` keeps: meant to hold a large stream between the checks of one write; a stream that outgrows it is only decoded again */
const DECODED_LIMIT = 4_000_000;

/** the source characters it holds now */
let decodedSize = 0;

/**
 * decodes a document whose kind is known only at run time, as one kind's document. Every write decodes its whole stream to check the graph, nearly all of it unchanged since the last check, so an unchanged document's result is reused; callers share it and never modify it
 * @param source MDCX source text
 * @param kind kind the document's location binds
 * @param path state-root-relative path, used to locate issues
 * @returns the document narrowed by `kind`, or every issue that refuses it
 */
export function decodeAnyDocument(
  source: string,
  kind: DocumentKind,
  path: string,
): AnyDecodeResult {
  const key = `${kind}\n${path}\n${source}`;
  const known = decodedResults.get(key);

  if (known !== undefined) {
    decodedResults.delete(key);
    decodedResults.set(key, known);

    return known;
  }

  const decoded = decodeDocument(source, kind, path);
  // TypeScript relates DecodedDocument<DocumentKind> to the per-kind union only up to 25 kinds; the state model has more
  const result: AnyDecodeResult =
    decoded.status === "decoded"
      ? { status: "decoded", document: decoded.document as AnyDecodedDocument }
      : decoded;

  decodedResults.set(key, result);
  decodedSize += key.length;

  for (const oldest of decodedResults.keys()) {
    if (decodedSize <= DECODED_LIMIT) break;

    decodedResults.delete(oldest);
    decodedSize -= oldest.length;
  }

  return result;
}

/**
 * serializes a document through the canonical writer after validating it
 * @param kind kind of the document
 * @param input front-matter attributes and blocks
 * @returns MDCX source that {@link decodeDocument} accepts
 * @throws {StateValidationFailure} when the input violates the kind's schema or the serialized source does not decode
 */
export function encodeDocument<Kind extends DocumentKind>(
  kind: Kind,
  input: DocumentInput<Kind>,
): string {
  const tree = {
    type: kind,
    kind: "state",
    form: "document",
    attributes: input.attributes,
    children: input.blocks.flatMap((block): readonly unknown[] =>
      "prose" in block
        ? proseNodes(block.prose)
        : [
            {
              type: block.type,
              kind: "state",
              form: "block",
              ref: block.ref,
              attributes: block.attributes,
              children: proseNodes(block.body ?? ""),
            },
          ],
    ),
  };
  const checked = checkTree(() => Mdcx.fromJson(tree), kind, "");

  if ("issues" in checked) {
    throw new StateValidationFailure(checked.issues);
  }

  const source = checked.document.stringify({ includes: ENCODE_INCLUDES });
  // the writer's quoting is contextual-markdown's; decoding the output is what proves it reads back
  const decoded = decodeDocument(source, kind, "");

  if (decoded.status === "invalid") {
    throw new StateValidationFailure(decoded.issues);
  }

  return source;
}

/**
 * selects the entity blocks of one type
 * @param document decoded document
 * @param type entity block type
 * @returns the blocks in document order
 */
export function entitiesOf<
  Kind extends DocumentKind,
  const Entity extends EntityKind<Kind>,
>(
  document: DecodedDocument<Kind>,
  type: Entity,
): readonly EntityBlock<Kind, Entity>[] {
  return document.blocks.filter(
    (block): block is EntityBlock<Kind, Entity> =>
      "type" in block && block.type === type,
  );
}

/**
 * formats one issue as a single line
 * @param issue issue to format
 * @returns `<code> <path>#<ref>: <message>`
 */
export function describeIssue(issue: StateIssue): string {
  return `${issue.code} ${issue.path}${issue.ref ? `#${issue.ref}` : ""}: ${issue.message}`;
}

/**
 * builds a document and checks it against the kind's content model
 * @param build parser or constructor producing the document
 * @param kind kind the document must be
 * @param path path used to locate issues
 * @returns the validated document and its tree, or the issues refusing it
 */
function checkTree(
  build: () => Mdcx<string>,
  kind: DocumentKind,
  path: string,
):
  | { readonly document: Mdcx<string>; readonly tree: TreeNode }
  | { readonly issues: readonly StateIssue[] } {
  try {
    const document = build();
    const tree: TreeNode = document.json();

    if (tree.kind !== "state" || tree.type !== kind) {
      return {
        issues: [
          {
            code: "schema_violation",
            path,
            message: `front matter declares ${tree.kind ?? "common"}:${tree.type}, but the location holds state:${kind}`,
          },
        ],
      };
    }

    document.validate(stateMdcxSchema(kind));

    return { document, tree };
  } catch (error) {
    return { issues: issuesOf(error, path) };
  }
}

/**
 * maps a parser or validator failure onto state issues
 * @param error thrown failure
 * @param path path used to locate issues
 * @returns one issue per reported violation
 * @throws {Error} the original error when it is neither a parse nor a validation failure
 */
function issuesOf(error: unknown, path: string): StateIssue[] {
  if (error instanceof ParseError) {
    return [{ code: "parse_error", path, message: error.message }];
  }

  if (error instanceof ValidationError && error.issues.length) {
    return error.issues.map((issue) => ({
      code: "schema_violation",
      path,
      ...(issue.ref && { ref: issue.ref }),
      message: `${issue.selector}${issue.attribute?.length ? ` ${issue.attribute.map(String).join(".")}` : ""}: ${issue.message}`,
    }));
  }

  if (error instanceof ValidationError) {
    return [{ code: "schema_violation", path, message: error.message }];
  }

  throw error;
}

/**
 * groups root children into prose runs and branded entity blocks
 * @param kind document kind
 * @param children validated root children
 * @returns the document's blocks
 */
function toBlocks<Kind extends DocumentKind>(
  kind: Kind,
  children: readonly TreeNode[],
): (ProseBlock | EntityBlock<Kind>)[] {
  const runs = children.reduce<(TreeNode | TreeNode[])[]>((groups, node) => {
    const last = groups.at(-1);

    if (node.kind === "state") return [...groups, node];
    if (Array.isArray(last)) return [...groups.slice(0, -1), [...last, node]];

    return [...groups, [node]];
  }, []);

  return runs.map((run) =>
    Array.isArray(run)
      ? { prose: proseSource(run) }
      : // validated above against this selector's schema, so parsing only adds brands
        ({
          type: run.type,
          ref: run.ref ?? "",
          attributes: attributeSchema(kind, `state:${run.type}`).parse(
            run.attributes ?? {},
          ),
          body: proseSource(run.children ?? []),
        } as EntityBlock<Kind>),
  );
}

/**
 * finds the attribute schema of one node rule
 * @param kind document kind
 * @param selector `state:<type>` selector of the root or an entity
 * @returns the rule's Zod schema
 */
export function attributeSchema(
  kind: DocumentKind,
  selector: string,
): z.ZodType {
  const rules: Readonly<
    Record<string, { readonly attributes: z.ZodType } | undefined>
  > = STATE_DOCUMENTS[kind].nodes;
  const rule = rules[selector];

  // the parser admits only selectors the kind declares, so a miss is a codec defect
  if (!rule) throw new Error(`${kind} declares no ${selector} rule`);

  return rule.attributes;
}

/**
 * serializes plain-Markdown nodes
 * @param nodes prose nodes
 * @returns their Markdown source without a trailing newline
 */
function proseSource(nodes: readonly TreeNode[]): string {
  return nodes.length
    ? stringify(Mdcx.fromJson({ type: "root", children: nodes })).trimEnd()
    : "";
}

/**
 * parses Markdown prose into nodes
 * @param source Markdown source
 * @returns the root children it parses to
 */
function proseNodes(source: string): readonly TreeNode[] {
  return source.trim() ? (parse(source).json().children ?? []) : [];
}

/**
 * tells whether a key names a document kind
 * @param key candidate key
 * @returns true when `STATE_DOCUMENTS` defines it
 */
function isDocumentKind(key: string): key is DocumentKind {
  return Object.hasOwn(STATE_DOCUMENTS, key);
}
