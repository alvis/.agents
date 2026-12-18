/**
 * the one text channel every state tool reply travels in: a status line, then the engine's prose. Hosts may show the model only `structuredContent` when a reply carries it, so the outcome rides in the text instead. Grammar: `essential:references/state-tools.md`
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
  /** work IDs whose overview row shows no progress for longer than the stale span, so an update may have been forgotten */
  readonly stale?: readonly string[];
  /** a condition the call passed but should not stay in, such as an overview over its soft limit */
  readonly warning?: string;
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
  readonly stale?: readonly string[];
  readonly warning?: string;
  readonly recovery?: string;
}

const SEPARATOR = " · ";
const RECOVERY = `${SEPARATOR}recovery=`;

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
 * prints a status as its line
 * @param status the outcome
 * @returns the status line, without a newline
 */
export function formatStatusLine(status: ReplyStatus): string {
  const list = (values: readonly string[] | undefined) => (values?.length ? values.map(value => clean(value).replaceAll(",", " ")).join(",") : undefined);
  const items = list(status.items);
  const reads = list(status.reads);
  const stale = list(status.stale);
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
    stale && `stale=${stale}`,
    status.warning && `warning=${clean(status.warning)}`,
    status.recovery && `recovery=${clean(status.recovery)}`,
  ];

  return parts.filter(Boolean).join(SEPARATOR);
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
  const fields: { -readonly [K in keyof ParsedStatus]: ParsedStatus[K] } = { code, effect };

  for (const part of rest) {
    const equals = part.indexOf("=");
    const value = part.slice(equals + 1);

    switch (equals === -1 ? part : part.slice(0, equals + 1)) {
      case "replayed":
        fields.replayed = true;
        break;
      case "historical":
        fields.historical = true;
        break;
      case "items=":
        fields.items = value.split(",");
        break;
      case "reads=":
        fields.reads = value.split(",");
        break;
      case "request=":
        fields.request = value;
        break;
      case "lease=":
        fields.lease = value;
        break;
      case "original=":
        fields.original = value;
        break;
      case "stale=":
        fields.stale = value.split(",");
        break;
      case "warning=":
        fields.warning = value;
        break;
    }
  }

  if (cut !== -1) fields.recovery = line.slice(cut + RECOVERY.length);

  return fields;
}

/**
 * keeps a value on one line and free of the part separator
 * @param value the raw value
 * @returns the value, newlines folded to spaces and separators to dashes
 */
function clean(value: string): string {
  return value.replace(/\s*[\r\n]+\s*/g, " ").replaceAll(SEPARATOR, " - ").trim();
}
