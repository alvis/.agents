/**
 * parity facts of the row kinds (D5): questions, revisions, traps, and
 * environment claims. The legacy side scans raw lines, never the Markdown
 * reader the converters use, so a row the converter drops or mistypes cannot
 * also vouch for itself; the converted side reads the decoded nodes.
 */

/** a decoded block as the readers see it: prose, or a node of any kind */
type Block = { readonly prose: string } | { readonly type: string; readonly ref: string; readonly attributes: unknown };

/** words of a row's leading text a fact keeps: enough to tell rows apart, few enough to survive rewrapping */
const KEY_WORDS = 6;

/** a top-level list item's marker */
const BULLET = /^(?:[-*+]|\d+[.)])\s+(.*)$/;

/** a revision number as a label states it, earliest form first: `Plan 2`, `Charter 2 revision 3`, `revision 2` */
const REVISION_NUMBER = /\b(?:plan|charter)\s+(?:revision\s*)?(\d+)|\brevision\s*(\d+)/i;

/** a fact named by a truncated {@link key}, which two rows may share, so parity counts it per row */
export const KEYED_FACT = /^(?:trap|claim):/;

/**
 * the comparable key of a row's leading text
 * @param text the row's text
 * @returns its first words, whitespace collapsed and lowercased
 */
function key(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase().split(" ").slice(0, KEY_WORDS).join(" ");
}

/**
 * the lines outside fenced code blocks
 * @param source legacy Markdown
 * @returns the lines, a fenced line as an empty string so indexes keep their places
 */
function unfenced(source: string): string[] {
  let fenced = false;

  return source.split(/\r?\n/).map((line) => {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced;

      return "";
    }

    return fenced ? "" : line;
  });
}

/**
 * the top-level list items, each with its lazy continuation lines folded in
 * @param lines unfenced lines
 * @returns each item's text and its line index
 */
function topLevelItems(lines: readonly string[]): { readonly text: string; readonly index: number }[] {
  const items: { text: string; index: number }[] = [];

  lines.forEach((line, index) => {
    const own = BULLET.exec(line)?.[1];

    if (own !== undefined) {
      items.push({ text: own, index });

      return;
    }

    const last = items.at(-1);
    const continues = last && /^\s+\S/.test(line) && !BULLET.test(line.trim()) && lines.slice(last.index + 1, index).every((between) => between.trim() !== "");

    if (continues) last.text = `${last.text} ${line.trim()}`;
  });

  return items;
}

/**
 * the cells of one raw table line as the converters' Markdown reader splits them: a pipe ends a cell only outside
 * a code span, a link label, and a `{…}` mapping, and never when backslash-escaped; an escaped pipe reads as a bare
 * pipe, and a span or label left open runs to the line's end
 * @param line a table line, its outer pipes optional
 * @returns the trimmed cells in column order
 */
export function tableCells(line: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let brackets = 0;
  // the length of the open code span's backtick run, 0 outside a span
  let ticks = 0;
  let index = 0;

  while (index < line.length) {
    const char = line[index]!;
    const mapping = !ticks && char === "{" ? mappingEnd(line, index) : undefined;

    if (!ticks && char === "\\") index += 2;
    else if (char === "`") {
      let end = index;

      while (line[end] === "`") end++;
      // only a run of the opening run's length closes a span
      ticks = ticks ? (ticks === end - index ? 0 : ticks) : end - index;
      index = end;
    } else if (ticks) index++;
    else if (mapping !== undefined) index = mapping;
    else {
      if (char === "[") brackets++;
      else if (char === "]") brackets = Math.max(0, brackets - 1);
      else if (char === "|" && !brackets) {
        parts.push(line.slice(start, index));
        start = index + 1;
      }

      index++;
    }
  }

  parts.push(line.slice(start));

  // the outer pipes are optional, so a blank first or last part is no cell
  if (!parts[0]?.trim()) parts.shift();
  if (!parts.at(-1)?.trim()) parts.pop();

  return parts.map((part) => part.replace(/\\\|/g, "|").trim());
}

/**
 * the end of a `{…}` attribute mapping a table cell holds, its nested braces and brackets matched
 * @param line a table line
 * @param open index of the opening brace
 * @returns the index after the closing brace, or undefined when the mapping never closes
 */
function mappingEnd(line: string, open: number): number | undefined {
  const stack: string[] = [];

  for (let index = open; index < line.length; index++) {
    const char = line[index]!;

    if (char === "{" || char === "[") stack.push(char === "{" ? "}" : "]");
    else if (char === "}" || char === "]") {
      if (stack.pop() !== char) return undefined;
      if (stack.length === 0) return index + 1;
    }
  }

  return undefined;
}

/**
 * the tables of a source, by raw pipe lines
 * @param lines unfenced lines
 * @returns each table's header cells and body rows' cells
 */
function tables(lines: readonly string[]): { readonly header: string[]; readonly rows: string[][] }[] {
  const found: { header: string[]; rows: string[][] }[] = [];
  let current: { header: string[]; rows: string[][] } | undefined;

  lines.forEach((line, index) => {
    if (!line.trim().startsWith("|")) {
      current = undefined;

      return;
    }

    if (!current) {
      const next = lines[index + 1]?.trim() ?? "";

      if (/^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/.test(next)) found.push((current = { header: tableCells(line), rows: [] }));

      return;
    }

    if (!/^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/.test(line.trim())) current.rows.push(tableCells(line));
  });

  return found;
}

/**
 * the revision number a label names
 * @param label legacy label
 * @param bare whether a bare number counts, as it does in a revision column
 * @returns the number, or undefined
 */
function revisionNumber(label: string, bare = false): string | undefined {
  const match = REVISION_NUMBER.exec(label);

  return match ? (match[1] ?? match[2]) : bare ? /^\s*(\d+)\s*$/.exec(label)?.[1] : undefined;
}

/**
 * `question:<n>` for each row of a question table whose ID names a number
 * @param source legacy Markdown
 * @returns the facts
 */
export function legacyQuestionIds(source: string): string[] {
  return tables(unfenced(source)).flatMap(({ header, rows }) => {
    const id = header.findIndex((cell) => /^id$/i.test(cell));

    if (id < 0 || !header.some((cell) => /question/i.test(cell))) return [];

    return rows.flatMap((cells) => {
      const number = /\d+/.exec(cells[id] ?? "")?.[0];

      return number ? [`question:${number}`] : [];
    });
  });
}

/**
 * `revision:<n>` for each revision a heading, a revision-column row, or a top-level bullet names
 * @param source legacy Markdown
 * @returns the facts
 */
export function legacyRevisionIds(source: string): string[] {
  const lines = unfenced(source);
  const facts: string[] = [];
  // a revision section's own bullets describe it, never another revision
  const insideRevision = new Set<number>();
  let open: number | undefined;

  lines.forEach((line, index) => {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);

    if (heading) {
      const level = heading[1]!.length;
      const number = level > 1 && /revision/i.test(heading[2]!) ? revisionNumber(heading[2]!) : undefined;

      if (open !== undefined && level <= open) open = undefined;
      if (number) {
        facts.push(`revision:${number}`);
        open = level;
      }

      return;
    }

    if (open !== undefined) insideRevision.add(index);
  });

  for (const { header, rows } of tables(lines)) {
    const column = header.findIndex((cell) => /^revision$/i.test(cell));

    if (column >= 0) for (const cells of rows) {
      const number = revisionNumber(cells[column] ?? "", true);

      if (number) facts.push(`revision:${number}`);
    }
  }

  for (const { text, index } of topLevelItems(lines)) {
    const number = !insideRevision.has(index) && /revision\s*\d+/i.test(text) ? revisionNumber(text) : undefined;

    if (number) facts.push(`revision:${number}`);
  }

  return facts;
}

/**
 * `trap:<symptom>` for each top-level `symptom → cause → action` bullet
 * @param source legacy Markdown
 * @returns the facts
 */
export function legacyTrapIds(source: string): string[] {
  return topLevelItems(unfenced(source)).flatMap(({ text }) => {
    const [symptom, ...rest] = text.split(/\s+→\s+/);

    return rest.length ? [`trap:${key(symptom!)}`] : [];
  });
}

/**
 * `claim:<statement>` for each top-level bullet of an environment file
 * @param source legacy Markdown
 * @returns the facts
 */
export function legacyClaimIds(source: string): string[] {
  return topLevelItems(unfenced(source)).map(({ text }) => `claim:${key(text)}`);
}

/**
 * the row facts of decoded nodes, live or in a history document
 * @param document decoded document
 * @returns `question:<n>`, `revision:<n>`, `trap:<symptom>`, and `claim:<statement>` facts
 */
export function convertedRowIds(document: { readonly blocks: readonly Block[] }): string[] {
  return document.blocks.flatMap((block) => {
    if (!("type" in block)) return [];

    const attributes = block.attributes as Readonly<Record<string, unknown>>;
    const text = (name: string): string | undefined => (typeof attributes[name] === "string" ? (attributes[name] as string) : undefined);

    switch (block.type) {
      case "question": {
        const number = /^q-(\d+)/.exec(block.ref)?.[1];

        return number ? [`question:${number}`] : [];
      }
      case "revision": {
        const number = /^(?:plan|charter)-(\d+)/.exec(block.ref)?.[1];

        return number ? [`revision:${number}`] : [];
      }
      case "trap":
        return text("symptom") === undefined ? [] : [`trap:${key(text("symptom")!)}`];
      case "claim":
        return text("statement") === undefined ? [] : [`claim:${key(text("statement")!)}`];
      default:
        return [];
    }
  });
}

/** a table's id and status facts: which column names a row, which states it, and how a row's id reads */
interface TableFacts {
  /** the fact prefix, `<prefix>:<id>` */
  readonly prefix: string;
  /** the header cell of the column naming the row */
  readonly id: RegExp;
  /** the header cell of the column stating the row's status */
  readonly status?: RegExp;
  /** the id a cell of the naming column states */
  readonly read: (cell: string) => string | undefined;
}

/**
 * the text of a cell without Markdown link targets, code marks, or emphasis
 * @param cell a table cell
 * @returns the visible text
 */
function visible(cell: string): string {
  return cell.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_]/g, "").trim();
}

/**
 * the first word of a status cell
 * @param cell a table cell
 * @returns the lowercased word, or undefined for an empty cell
 */
function statusWord(cell: string): string | undefined {
  return /[a-z][\w-]*/i.exec(visible(cell))?.[0]?.toLowerCase();
}

/**
 * the id and status facts of every row of the tables a source holds
 * @param lines the lines to read
 * @param shape the table's columns and fact prefix
 * @returns ids then statuses, in row order
 */
function tableFacts(lines: readonly string[], shape: TableFacts): { ids: string[]; statuses: string[] } {
  const ids: string[] = [];
  const statuses: string[] = [];

  for (const { header, rows } of tables(lines)) {
    const id = header.findIndex((cell) => shape.id.test(visible(cell)));
    const status = shape.status ? header.findIndex((cell) => shape.status!.test(visible(cell))) : -1;

    if (id < 0) continue;

    for (const cells of rows) {
      const name = shape.read(cells[id] ?? "");
      const word = status < 0 ? undefined : statusWord(cells[status] ?? "");

      if (!name) continue;

      ids.push(`${shape.prefix}:${name}`);
      if (word) statuses.push(`${shape.prefix}:${name}=${word}`);
    }
  }

  return { ids, statuses };
}

/**
 * the prose of decoded blocks as lines, Markdown escapes undone so a cell reads as written
 * @param document decoded document
 * @returns the lines of every prose block, in order
 */
function proseLines(document: { readonly blocks: readonly Block[] }): string[] {
  return document.blocks.flatMap((block) => ("prose" in block ? [...block.prose.replace(/\\([^\w\s])/g, "$1").split(/\r?\n/), ""] : []));
}

/** a stream's Work ID as an overview cell names it */
const workId = (cell: string): string | undefined => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.exec(visible(cell))?.[0];

/** a record or backlog file's name, without extension, as the cell links it */
const linkedName = (cell: string): string | undefined => /\(([^)]*?)([^/)]+?)\.md(?:cx)?(?:#[^)]*)?\)/.exec(cell)?.[2];

/** an upper-case task ID as a plan's task table names it */
const taskId = (cell: string): string | undefined => /^[A-Z][A-Z0-9]*$/.exec(visible(cell))?.[0];

/** the overview's stream table */
const OVERVIEW_ROWS: TableFacts = { prefix: "overview-row", id: /^work id$/i, status: /^phase$/i, read: workId };

/** a record index's table, whose rows link the records */
const RECORD_INDEX_ROWS: TableFacts = { prefix: "record", id: /^path$/i, status: /^status$/i, read: linkedName };

/** a plan's task presentation table */
const PLAN_TASK_ROWS: TableFacts = { prefix: "task", id: /^id$/i, status: /^status$/i, read: taskId };

/** the backlogs index's table */
const BACKLOG_ROWS: TableFacts = { prefix: "backlog", id: /^id$/i, status: /^status$/i, read: (cell) => /backlog-(\d+)/.exec(visible(cell))?.[1] };

/** the table facts each generic kind holds */
export const TABLE_ROWS = {
  overview: OVERVIEW_ROWS,
  "record-index": RECORD_INDEX_ROWS,
  plan: PLAN_TASK_ROWS,
  backlogs: BACKLOG_ROWS,
} as const;

/**
 * the legacy facts of a table-holding kind, read from raw lines
 * @param source legacy Markdown
 * @param shape the kind's table
 * @returns ids and statuses
 */
export function legacyTableFacts(source: string, shape: TableFacts): { ids: string[]; statuses: string[] } {
  return tableFacts(unfenced(source), shape);
}

/**
 * the converted facts of a table-holding kind: its typed rows, and the rows its decoded prose still holds as a table
 * @param document decoded document
 * @param shape the kind's table
 * @returns ids and statuses
 */
export function convertedTableFacts(document: { readonly blocks: readonly Block[] }, shape: TableFacts): { ids: string[]; statuses: string[] } {
  const prose = tableFacts(proseLines(document), shape);
  const typed = document.blocks.flatMap((block) => {
    if (!("type" in block)) return [];

    const attributes = block.attributes as Readonly<Record<string, unknown>>;
    const name =
      block.type === "stream-row" ? block.ref : block.type === "record-row" || block.type === "backlog-row" ? linkedName(`(${String(attributes.path ?? "")})`) : undefined;
    const status = typeof attributes.phase === "string" ? attributes.phase : undefined;

    return name ? [{ id: `${shape.prefix}:${name}`, status: status && `${shape.prefix}:${name}=${status}` }] : [];
  });

  return {
    ids: [...prose.ids, ...typed.map(({ id }) => id)],
    statuses: [...prose.statuses, ...typed.flatMap(({ status }) => (status ? [status] : []))],
  };
}

/**
 * a record's legacy facts: its name, and the status its header states
 * @param path the record's state-root-relative path
 * @param source legacy Markdown
 * @returns `record:<name>` and `record:<name>=<status>`
 */
export function legacyRecordFacts(path: string, source: string): { ids: string[]; statuses: string[] } {
  const name = /([^/]+)\.md$/.exec(path)?.[1];
  const lines = unfenced(source);
  const end = lines.findIndex((line) => /^##\s/.test(line));
  const header = (end < 0 ? lines : lines.slice(0, end)).map((line) => /^[-*]\s+\**status\**\s*:\s*\**\s*(.*)$/i.exec(line)?.[1]).find((value) => value !== undefined);
  const word = header === undefined ? undefined : statusWord(header);

  return name ? { ids: [`record:${name}`], statuses: word ? [`record:${name}=${word}`] : [] } : { ids: [], statuses: [] };
}

/**
 * a record's converted facts: its name, and the status its decoded root holds
 * @param document the decoded record
 * @param document.path its state-root-relative path
 * @param document.attributes its root attributes
 * @returns `record:<name>` and `record:<name>=<status>`
 */
export function convertedRecordFacts(document: { readonly path: string; readonly attributes: unknown }): { ids: string[]; statuses: string[] } {
  const name = /([^/]+)\.mdcx$/.exec(document.path)?.[1];
  const status = (document.attributes as { readonly status?: unknown }).status;

  return name ? { ids: [`record:${name}`], statuses: typeof status === "string" ? [`record:${name}=${status}`] : [] } : { ids: [], statuses: [] };
}
