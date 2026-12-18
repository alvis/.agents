/**
 * the one text channel every state tool reply travels in: a status line, then the engine's prose. Hosts may show the model only `structuredContent` when a reply carries it, so the outcome rides in the text instead. Grammar: `essential:references/state-tools.md`.
 */

/** the outcome of a call, kept inside the server and printed only as the status line */
export interface ReplyStatus {
  readonly code: string;
  readonly effect: string;
  /** the request to replay after a lost reply */
  readonly requestId?: string;
  /** each batch item's status, in order */
  readonly items?: readonly string[];
  /** each attached read's status, in order */
  readonly reads?: readonly string[];
  readonly leaseState?: string;
  /** the reply answers a replay rather than a fresh write */
  readonly replayed?: true;
  /** the reply reports an earlier transaction, not current state */
  readonly historical?: true;
  /** the code the replayed transaction first returned */
  readonly originalCode?: string;
  readonly recovery?: string;
}

/** a reply inside the server, before it is serialized */
export interface Reply {
  readonly status: ReplyStatus;
  /** the engine's prose */
  readonly text: string;
  /** true only when the whole call or batch was refused, never for one failed item of a batch */
  readonly isError?: true;
}

/** a reply as the server sends it: one text item, the status line first */
export interface ToolReply {
  readonly content: { readonly type: "text"; readonly text: string }[];
  readonly isError?: true;
}

/** the status line read back into fields */
export interface ParsedStatus {
  readonly code: string;
  readonly effect: string;
  readonly request?: string;
  readonly items?: readonly string[];
  readonly reads?: readonly string[];
  readonly lease?: string;
  readonly replayed?: true;
  readonly historical?: true;
  readonly original?: string;
  readonly recovery?: string;
}

const SEPARATOR = " · ";
const RECOVERY = `${SEPARATOR}recovery=`;
const VALUED = new Set(["request", "lease", "original"]);

/**
 * keeps a value on one line and free of the part separator
 * @param value the raw value
 * @returns the value, newlines folded to spaces and separators to dashes
 */
function clean(value: string): string {
  return value.replace(/\s*[\r\n]+\s*/g, " ").replaceAll(SEPARATOR, " - ").trim();
}

/**
 * prints a status as its line
 * @param status the outcome
 * @returns the status line, without a newline
 */
export function formatStatusLine(status: ReplyStatus): string {
  const list = (values: readonly string[] | undefined) => (values?.length ? values.map(value => clean(value).replaceAll(",", " ")).join(",") : undefined);
  const items = list(status.items);
  const reads = list(status.reads);
  const parts = [
    clean(status.code),
    clean(status.effect),
    status.requestId && `request=${clean(status.requestId)}`,
    items && `items=${items}`,
    reads && `reads=${reads}`,
    status.leaseState && `lease=${clean(status.leaseState)}`,
    status.replayed && "replayed",
    status.historical && "historical",
    status.originalCode && `original=${clean(status.originalCode)}`,
    status.recovery && `recovery=${clean(status.recovery)}`,
  ];

  return parts.filter(Boolean).join(SEPARATOR);
}

/**
 * serializes a reply into the wire shape, dropping a `<code> · ` prefix the prose repeats
 * @param reply the reply
 * @returns the tool result
 */
export function serializeReply(reply: Reply): ToolReply {
  const prefix = `${reply.status.code}${SEPARATOR}`;
  const body = reply.text.startsWith(prefix) ? reply.text.slice(prefix.length) : reply.text;
  const text = body === "" ? formatStatusLine(reply.status) : `${formatStatusLine(reply.status)}\n${body}`;

  return { content: [{ type: "text", text }], ...(reply.isError ? { isError: true as const } : {}) };
}

/**
 * reads the status line of a reply
 * @param text the reply text, or its first line
 * @returns the fields the line carries
 */
export function parseStatusLine(text: string): ParsedStatus {
  const newline = text.indexOf("\n");
  const line = newline === -1 ? text : text.slice(0, newline);
  const cut = line.indexOf(RECOVERY);
  const head = cut === -1 ? line : line.slice(0, cut);
  const [code = "", effect = "", ...rest] = head.split(SEPARATOR);
  const fields: Record<string, unknown> = { code, effect };

  for (const part of rest) {
    const equals = part.indexOf("=");
    const key = part.slice(0, equals);
    const value = part.slice(equals + 1);

    if (part === "replayed" || part === "historical") fields[part] = true;
    else if (key === "items" || key === "reads") fields[key] = value.split(",");
    else if (VALUED.has(key)) fields[key] = value;
  }

  if (cut !== -1) fields.recovery = line.slice(cut + RECOVERY.length);

  return fields as unknown as ParsedStatus;
}
