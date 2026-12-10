#!/usr/bin/env -S bun --install=force
// checks a claim ledger against templates/claims.md in the maths plugin, which owns every
// vocabulary, rule and reason used here. it reads the ledger and the evidence files the ledger
// names and nothing else: it imports no package and needs no network.
//
// usage: bun claims-check.ts [ledger]   (default: maths/claims.yaml under the current directory)
// prints `<ledger>: <claim-id or -> <rule-id> <message>` per finding and exits 0 with no findings,
// 1 with any rule violation, or 2 with staleness warnings only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

/** a rule the validator enforces (`R…`, an error) or a staleness check it computes (`S…`, a warning) */
export type RuleId = `R${number}` | `S${number}`;

/** one line of validator output */
export interface Finding {
  /** the claim the finding concerns, or `-` for the file as a whole or a claim without an id */
  claim: string;
  /** the rule or staleness check that produced the finding */
  rule: RuleId;
  /** what is wrong, then how to fix it */
  message: string;
}

type Mapping = Record<string, unknown>;
type Kind = (typeof KINDS)[number];
type Label = "true" | "false" | "conditional" | "undetermined";
type Dimension = keyof typeof STATES;
type RefField = "assumes" | "depends_on" | "conditions" | "refutes" | "repairs" | "witness";
type Of = "statement" | "negation";

/** a claim as read from the ledger; a field that fails its own rule reads as undefined */
interface Claim {
  index: number;
  /** the id as written, for messages, or `-` */
  name: string;
  fields: Mapping;
  id?: string;
  revision?: number;
  kind?: Kind;
  label?: Label;
  /** the statement, or empty when it fails R6 */
  statement: string;
  records: Rec[];
  evidence: Evidence[];
}

/** one verification record */
interface Rec {
  dimension: Dimension;
  fields: Mapping;
  /** the record's revision, when it is an integer from 1 to the claim's revision */
  atRevision?: number;
  evidence: string[];
}

/** one claim-level evidence entry */
interface Evidence {
  key: string;
  path: string;
  sha256?: string;
}

/** a ref that names an existing claim at an existing revision */
interface Ref {
  field: RefField;
  text: string;
  target: Claim;
  pin: number;
}

/** the parsed ledger with every resolved ref */
interface Ledger {
  claims: readonly Claim[];
  refs: ReadonlyMap<Claim, readonly Ref[]>;
  /** the directory evidence paths are relative to */
  directory: string;
}

/** how one claim field is checked */
interface ClaimFieldSpec {
  /** the type the field must have, for messages */
  expected: string;
  valid: (value: unknown) => boolean;
  /** how each item of a list field is checked, so a bad item is named and the rest still count */
  item?: { expected: string; valid: (value: unknown) => boolean };
}

/** a finding with the position it sorts by: its claim's index, or -1 for the whole file */
interface Issue extends Finding {
  order: number;
}

/** how one extra record field is checked */
interface FieldSpec {
  rule: RuleId;
  /** the rule that reports the field missing, when it differs from `rule` */
  missingRule?: RuleId;
  /** the type the field must have, for messages */
  expected: string;
  valid: (value: unknown) => boolean;
  /** whether the record may omit the field */
  optional?: (record: Mapping) => boolean;
  /** the field appears exactly when another field has this value */
  onlyWhen?: { field: string; value: unknown; text: string };
}

/** the line scan's position in block scalars, quoted scalars, flow collections and mappings */
interface ScanState {
  /** a block scalar's body is every line indented deeper than this column */
  block?: number;
  /** a multi-line plain scalar continues on every line indented deeper than this column */
  plain?: number;
  /** an open quoted scalar and the column of the node that owns it */
  quote?: { mark: string; owner: number };
  /** each open flow collection, innermost last, with the keys a flow mapping has seen and their lines */
  flows: { mapping: boolean; keys: Map<string, number> }[];
  /** a quoted scalar just closed inside a flow collection, which the next colon makes a key */
  quoted?: { text: string; escaped: boolean };
  /** the next character starts a token, where a tag or quote may begin */
  tokenStart: boolean;
  scopes: { column: number; keys: Map<string, number> }[];
}

const USAGE = "usage: claims-check.ts [ledger]\n  ledger defaults to maths/claims.yaml; exit 0 clean, 1 on a rule violation, 2 on warnings only\n";
const DEFAULT_LEDGER = "maths/claims.yaml";
const UNCOMPARABLE_KEY = "a key that is an alias or empty is not allowed, because the scan cannot compare such keys; write the key out";

// a claim id is C- and at least four digits, so ids align and sort as text up to C-9999 and keep
// working past it
const ID_PATTERN = /^C-\d{4,}$/;
const REF_PATTERN = /^(C-\d{4,})@([1-9]\d*)$/;
// a SHA-256 digest is 32 bytes, written as 64 lowercase hexadecimal digits
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

const KINDS = [
  "definition",
  "assumption",
  "conjecture",
  "theorem",
  "identity",
  "approximation",
  "algorithm",
  "estimator",
  "numerical_result",
  "empirical_finding",
  "counterexample",
] as const;
const LABELS: readonly Label[] = ["true", "false", "conditional", "undetermined"];
const STATES = {
  analytic: ["sketched", "derived", "audited"],
  independent: ["agrees", "disagrees"],
  symbolic: ["passed", "failed", "inconclusive"],
  special_cases: ["passed", "failed"],
  numerical: ["supported", "contradicted", "inconclusive"],
  statistical: ["supported", "contradicted", "inconclusive"],
  counterexample_search: ["none_found", "found", "exhausted"],
  formal: ["statement_only", "proved"],
  literature: ["cited"],
} as const;
const FAMILIES: readonly string[] = [
  "pathwise",
  "generator-equation",
  "transform",
  "measure-change",
  "combinatorial",
  "algebraic",
  "series-asymptotic",
  "symbolic",
  "deterministic-numerics",
  "transform-inversion",
  "monte-carlo",
  "enumeration",
  "interval",
  "formal-proof",
  "empirical",
];
const SAMPLING_FAMILIES: ReadonlySet<unknown> = new Set(["monte-carlo", "empirical"]);
// the families whose arithmetic is exact or encloses its rounding, so their result can be certified
const CERTIFIED_FAMILIES: readonly string[] = ["interval", "enumeration", "symbolic"];
// the fields that name one evidence entry each, beside a record's evidence list
const CITING_FIELDS = ["report", "segment", "control", "alignment"] as const;
// what a vouching record names beside what it checked; each must be a file of its own
const SEPARATE_FIELDS = { report: "audit report", control: "control run's output", alignment: "alignment note" } as const;
const PRIMARY_DIMENSIONS: ReadonlySet<Dimension> = new Set(["analytic", "numerical", "statistical"]);
const LIVE_CONTRADICTIONS: ReadonlySet<unknown> = new Set(["failed", "contradicted", "disagrees"]);
// the standard axioms per formal system; route b of R19 is open only to a system listed here, because
// a proof can be judged free of extra axioms only against a known axiom report
const STANDARD_AXIOMS: ReadonlyMap<unknown, readonly string[]> = new Map([["lean4", ["propext", "Classical.choice", "Quot.sound"]]]);
const TOP_LEVEL_FIELDS: ReadonlySet<string> = new Set(["ledger", "claims"]);
const RECORD_COMMON_FIELDS: ReadonlySet<string> = new Set(["state", "at_revision", "evidence"]);

const familySpec = (rule: RuleId): FieldSpec => ({ rule, expected: "one of the 15 method families", valid: (value) => FAMILIES.includes(value as string) });
// a review is evidenced by the reviewer's note, never asserted by a flag alone
const ALIGNMENT_SPEC: FieldSpec = {
  rule: "R14",
  expected: "the evidence key of the reviewer's note that the formal statement or program computes the statement",
  valid: isNonEmptyString,
  onlyWhen: { field: "alignment_reviewed", value: true, text: "alignment_reviewed is true" },
};
const controlSpec = (condition: FieldSpec["onlyWhen"]): Readonly<Record<string, FieldSpec>> => ({
  control: { rule: "R14", expected: "the evidence key of the control run", valid: isNonEmptyString, optional: () => true, onlyWhen: condition },
  alignment_reviewed: { rule: "R14", expected: "a boolean", valid: isBoolean, optional: () => true, onlyWhen: condition },
  alignment: ALIGNMENT_SPEC,
});
const OF_SPEC: FieldSpec = { rule: "R14", expected: "statement or negation", valid: (value) => value === "statement" || value === "negation" };
const COMPUTATION_SPECS: Readonly<Record<string, FieldSpec>> = {
  method: { rule: "R15", expected: "a non-empty string naming the scheme and its settings", valid: isNonEmptyString },
  method_family: { ...familySpec("R14"), missingRule: "R15" },
  config: { rule: "R15", expected: "a map of every setting that changes the result", valid: isMapping },
  seeds: {
    rule: "R15",
    expected: "a non-empty list of integers, required for monte-carlo",
    valid: (value) => isNonEmptyList(value) && value.every(Number.isInteger),
    optional: (record) => record.method_family !== "monte-carlo",
  },
  versions: { rule: "R15", expected: "a non-empty map of non-empty strings, from tool to quoted version", valid: isVersionMap },
  tolerance: { rule: "R15", expected: "a non-empty string stating the acceptance criterion", valid: isNonEmptyString },
  observed: { rule: "R15", expected: "a non-empty string or a finite number", valid: (value) => isNonEmptyString(value) || Number.isFinite(value) },
};
const RECORD_SPECS: Readonly<Record<Dimension, Readonly<Record<string, FieldSpec>>>> = {
  analytic: {
    method_family: familySpec("R14"),
    of: OF_SPEC,
    blind: { rule: "R14", expected: "a boolean", valid: isBoolean, onlyWhen: { field: "state", value: "audited", text: "state is audited" } },
    report: { rule: "R14", expected: "the evidence key of the audit report", valid: isNonEmptyString, onlyWhen: { field: "state", value: "audited", text: "state is audited" } },
  },
  independent: { check_family: familySpec("R14") },
  symbolic: {
    tool: { rule: "R14", expected: "a non-empty string", valid: isNonEmptyString },
    assumptions: { rule: "R14", expected: "a list of strings, possibly empty", valid: isStringList },
  },
  special_cases: { cases: { rule: "R14", expected: "a non-empty list of non-empty strings", valid: (value) => isNonEmptyList(value) && value.every(isNonEmptyString) } },
  numerical: { ...COMPUTATION_SPECS, certified: { rule: "R15", expected: "a boolean", valid: isBoolean }, ...controlSpec({ field: "certified", value: true, text: "certified is true" }) },
  statistical: {
    ...COMPUTATION_SPECS,
    uncertainty: {
      rule: "R14",
      expected: "a map of sampling (the interval or standard error and how it was computed) and bias (the discretisation and truncation bound, or \"not bounded\"), both non-empty strings",
      valid: isUncertainty,
    },
    sealed: { rule: "R14", expected: "a boolean", valid: isBoolean, optional: () => true },
    segment: { rule: "R14", expected: "the evidence key of the sealed segment", valid: isNonEmptyString, onlyWhen: { field: "sealed", value: true, text: "sealed is true" } },
  },
  counterexample_search: {
    space: { rule: "R14", expected: "a non-empty string", valid: isNonEmptyString },
    witness: { rule: "R14", expected: "a ref to the counterexample claim", valid: isString, onlyWhen: { field: "state", value: "found", text: "state is found" } },
    ...controlSpec({ field: "state", value: "exhausted", text: "state is exhausted" }),
  },
  formal: {
    system: { rule: "R14", expected: "a non-empty string", valid: isNonEmptyString },
    versions: { rule: "R14", expected: "a non-empty map of non-empty strings, from tool to quoted version", valid: isVersionMap },
    axioms: { rule: "R14", expected: "a list of strings, possibly empty", valid: isStringList },
    alignment_reviewed: { rule: "R14", expected: "a boolean", valid: isBoolean },
    alignment: ALIGNMENT_SPEC,
    of: OF_SPEC,
  },
  literature: {
    refs: { rule: "R14", expected: "a non-empty list of {ref, locator}, both non-empty strings", valid: (value) => isNonEmptyList(value) && value.every(isCitation) },
    of: OF_SPEC,
  },
};
const CLAIM_FIELD_SPECS: Readonly<Record<string, ClaimFieldSpec>> = {
  id: { expected: "", valid: () => true },
  revision: { expected: "", valid: () => true },
  kind: { expected: "", valid: () => true },
  statement: { expected: "", valid: () => true },
  domain: { expected: "a map from variable name to a non-empty constraint string", valid: (value) => isMapping(value) && Object.values(value).every(isNonEmptyString) },
  assumes: { expected: "a list of refs such as C-0002@1", valid: isStringList },
  depends_on: { expected: "a list of refs such as C-0002@1", valid: isStringList },
  conditions: { expected: "a list of refs such as C-0002@1", valid: isStringList },
  refutes: { expected: "a ref such as C-0004@1", valid: isString },
  repairs: { expected: "a ref such as C-0004@1", valid: isString },
  label: { expected: "true, false, conditional or undetermined", valid: (value) => readLabel(value) !== undefined },
  verification: { expected: "a map from dimension to record", valid: isMapping },
  evidence: {
    expected: "a list of {key, path, sha256} entries",
    valid: isList,
    item: { expected: "{key, path, sha256} with a non-empty key, a non-empty path relative to the ledger, an optional sha256 string and nothing else", valid: isEvidence },
  },
  disagreements: { expected: "a list of {with, note} entries", valid: isList, item: { expected: "{with, note} with both non-empty strings and nothing else", valid: isDisagreement } },
  open: { expected: "a list of non-empty strings", valid: isList, item: { expected: "a non-empty string", valid: isNonEmptyString } },
};
const SUPPORT_FIELDS: readonly RefField[] = ["assumes", "depends_on", "conditions"];
// the rules that read one claim against the whole ledger, from R9 to R28 in rule order
const CLAIM_RULES: readonly ((claim: Claim, ledger: Ledger) => Issue[])[] = [
  checkLabelPresence,
  checkCounterexampleLink,
  checkConditions,
  checkRepair,
  checkIndependence,
  checkPlaceholderProofs,
  checkEvidence,
  checkTrue,
  checkConditional,
  checkFalse,
  checkWitness,
  checkRefuted,
  checkContradictions,
  checkSupport,
  checkOpen,
  checkSealed,
  checkCheckedBytes,
];

/**
 * runs the validator as a command
 * @param argv command arguments: at most one ledger path, or --help
 * @returns the exit code: 0 clean, 1 on a rule violation or bad usage, 2 on warnings only
 */
export function main(argv: readonly string[]): number {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    process.stdout.write(USAGE);

    return 0;
  }
  if (argv.length > 1 || argv.some((argument) => argument.startsWith("-"))) {
    process.stderr.write(USAGE);

    return 1;
  }

  const ledger = argv[0] ?? DEFAULT_LEDGER;
  const findings = checkLedger(ledger);

  process.stdout.write(findings.map(({ claim, rule, message }) => `${ledger}: ${claim} ${rule} ${message}\n`).join(""));

  return findings.some(({ rule }) => rule.startsWith("R")) ? 1 : Math.sign(findings.length) * 2;
}

/**
 * exits with the validator's code when this module is the command bun was asked to run
 * @param entry whether this module is bun's entry point (`import.meta.main`)
 * @param argv command arguments
 */
export function exitIfCommand(entry: boolean, argv: readonly string[] = process.argv.slice(2)): void {
  if (entry) process.exit(main(argv));
}

/**
 * checks a ledger file
 * @param ledger path to the ledger, relative to the current directory
 * @returns every finding, ordered by claim and then by rule
 */
export function checkLedger(ledger: string): Finding[] {
  const path = resolve(ledger);
  const loaded = loadClaims(path);

  if ("issues" in loaded) return finish(loaded.issues);

  const read = loaded.entries.map((fields, index) => readClaim(fields, index));
  const claims = read.map(({ claim }) => claim);
  const resolved = claims.map((claim) => resolveRefs(claim, claims));
  const context: Ledger = { claims, refs: new Map(claims.map((claim, index) => [claim, resolved[index]!.refs])), directory: dirname(path) };

  return finish([
    ...loaded.extra,
    ...read.flatMap(({ issues }) => issues),
    ...checkUniqueIds(claims),
    ...resolved.flatMap(({ issues }) => issues),
    ...checkCycles(context),
    ...claims.flatMap((claim) => CLAIM_RULES.flatMap((rule) => rule(claim, context))),
    ...checkStaleness(context),
  ]);
}

/**
 * reads, scans and parses the ledger, checking R1
 * @param path absolute ledger path
 * @returns the claim mappings plus R2 issues for unknown top-level keys, or the R1 issues that stop the check
 */
function loadClaims(path: string): { entries: Mapping[]; extra: Issue[] } | { issues: Issue[] } {
  const file = (message: string): { issues: Issue[] } => ({ issues: [issue(-1, "-", "R1", message)] });
  const text = readText(path);

  if (text === undefined) return file(`cannot read the ledger at ${path}; create it from templates/claims.yaml or pass its path`);

  const banned = scanPortableSubset(text);

  if (banned.length > 0) return { issues: banned };

  const parsed = parseYaml(text);

  if (parsed instanceof Error) return file(`the ledger does not parse as YAML (${parsed.message}); fix the syntax`);
  if (!isMapping(parsed)) return file("the ledger must be one YAML document whose top level is a mapping with ledger and claims");
  if (parsed.ledger !== 1) return file("ledger must be the integer 1, the schema version");
  if (!isNonEmptyList(parsed.claims)) return file("claims must be a non-empty list of claims");

  const entries = parsed.claims;
  const strays = entries.flatMap((entry, index) => (isMapping(entry) ? [] : [index + 1]));

  if (strays.length > 0) return file(`claims item ${strays.join(", ")} is not a mapping; write each claim as a map of its fields`);

  return {
    entries: entries.filter(isMapping),
    extra: Object.keys(parsed)
      .filter((key) => !TOP_LEVEL_FIELDS.has(key))
      .map((key) => issue(-1, "-", "R2", `unknown top-level field ${key}; describe the ledger in a YAML comment instead`)),
  };
}

/**
 * reads a file as text
 * @param path absolute path
 * @returns the text, or undefined when there is no readable file
 */
function readText(path: string): string | undefined {
  return readBytes(path)?.toString("utf8");
}

/**
 * parses YAML with Bun's parser
 * @param text YAML text
 * @returns the parsed value, or the parser's error
 */
function parseYaml(text: string): unknown {
  try {
    return Bun.YAML.parse(text);
  } catch (exception) {
    return exception as Error;
  }
}

/**
 * finds the tags, merge keys and repeated mapping keys that Bun's parser applies silently (R1),
 * skipping comments, quoted spans and block scalar bodies
 * @param text ledger text
 * @returns one issue per banned construct
 */
function scanPortableSubset(text: string): Issue[] {
  const state: ScanState = { flows: [], tokenStart: true, scopes: [] };

  return text.split("\n").flatMap((line, index) => scanLine(line.replace(/\r$/, ""), index + 1, state));
}

/**
 * scans one line, advancing the scan state
 * @param line the line without its line break
 * @param number 1-based line number
 * @param state the scan state, updated in place
 * @returns issues found on the line
 */
function scanLine(line: string, number: number, state: ScanState): Issue[] {
  const indent = line.length - line.trimStart().length;

  if (indent === line.length) return [];
  if (state.block !== undefined && indent > state.block) return [];
  state.block = undefined;
  if (state.quote !== undefined) {
    const end = closeQuote(line, indent, state.quote.mark);

    if (end < 0) return [];
    const { owner } = state.quote;

    state.quote = undefined;
    state.tokenStart = false;

    return scanValue(line, end, owner, number, state);
  }
  if (state.flows.length > 0) return scanValue(line, indent, indent, number, state);
  if (state.plain !== undefined && indent > state.plain) return [];
  state.plain = undefined;
  if (line[indent] === "#" || line.startsWith("%")) return [];
  state.tokenStart = true;
  if (/^(?:---|\.\.\.)(?:\s|$)/.test(line)) {
    state.scopes = [];

    return scanValue(line, 3, -1, number, state);
  }

  return scanNode(line, indent, number, state);
}

/**
 * scans a block line's sequence indicators, key and value
 * @param line the line
 * @param indent its indentation
 * @param number 1-based line number
 * @param state the scan state
 * @returns issues found on the line
 */
function scanNode(line: string, indent: number, number: number, state: ScanState): Issue[] {
  let column = indent;
  let owner = indent;
  let item = false;

  while (line[column] === "-" && /^\s?$/.test(line.charAt(column + 1))) {
    const dash = column;

    state.scopes = state.scopes.filter((scope) => scope.column <= dash);
    owner = dash;
    item = true;
    column = line.length - line.slice(column + 1).trimStart().length;
  }

  const start = afterAnchor(line, column);
  const key = readKey(line, start);

  if (/^\*\S+\s+:(?=\s|$)/.test(line.slice(start))) {
    return [issue(-1, "-", "R1", `line ${number}: ${UNCOMPARABLE_KEY}`)];
  }
  if (key === undefined) return scanValue(line, column, owner, number, state);

  state.scopes = state.scopes.filter((scope) => (item ? scope.column < column : scope.column <= column));
  const top = state.scopes.at(-1);
  const scope = top?.column === column ? top : { column, keys: new Map<string, number>() };

  if (scope !== top) state.scopes.push(scope);
  const first = scope.keys.get(key.text);
  const found =
    key.text === "<<"
      ? [issue(-1, "-", "R1", `line ${number}: merge key << is not allowed; write the merged fields out in full`)]
      : key.escaped
        ? [issue(-1, "-", "R1", `line ${number}: key "${key.text}" uses an escape sequence, which hides what key it is; write the key without escapes`)]
        : first !== undefined
        ? [issue(-1, "-", "R1", `line ${number}: key ${key.text} repeats the key on line ${first} in the same block mapping; keep one`)]
        : [];

  scope.keys.set(key.text, first ?? number);

  return [...found, ...scanValue(line, key.end, column, number, state)];
}

/**
 * skips an anchor written before a block-mapping key, whose key Bun applies like any other
 * @param line the line
 * @param column where the node starts
 * @returns where the key would start
 */
function afterAnchor(line: string, column: number): number {
  if (line[column] !== "&") return column;
  const end = column + line.slice(column).search(/\s|$/);

  return end + line.slice(end).search(/\S|$/);
}

/**
 * reads a plain or quoted block-mapping key at a position
 * @param line the line
 * @param column where the key would start
 * @returns the key text, the position after its colon and whether a double-quoted key holds an escape, or undefined when no key starts there
 */
function readKey(line: string, column: number): { text: string; end: number; escaped: boolean } | undefined {
  const mark = line.charAt(column);

  if (mark === '"' || mark === "'") {
    const end = closeQuote(line, column + 1, mark);
    const colon = line.slice(end).search(/\S/) + end;

    if (end < 0 || line[colon] !== ":" || !/^\s?$/.test(line.charAt(colon + 1))) return undefined;

    const text = line.slice(column + 1, end - 1);

    return { text: text.replaceAll(`${mark}${mark}`, mark), end: colon + 1, escaped: mark === '"' && text.includes("\\") };
  }

  const plain = /^([^\s#!&*[\]{}|>%@`'",?][^#]*?)\s*:(?=\s|$)/.exec(line.slice(column));

  return plain ? { text: plain[1]!, end: column + plain[0].length, escaped: false } : undefined;
}

/**
 * scans a value from a position to the end of the line
 * @param line the line
 * @param start where the value starts
 * @param owner the column of the key or sequence entry that owns the value
 * @param number 1-based line number
 * @param state the scan state
 * @returns issues found in the value
 */
function scanValue(line: string, start: number, owner: number, number: number, state: ScanState): Issue[] {
  const found: Issue[] = [];
  let position = start;
  let token = -1;

  while (position < line.length) {
    const character = line.charAt(position);

    if (/\s/.test(character)) {
      position += 1;
      continue;
    }
    if (character === "#" && /\s/.test(line.charAt(position - 1))) return found;
    if (state.tokenStart && character === "?" && /^\s?$/.test(line.charAt(position + 1))) {
      return [...found, issue(-1, "-", "R1", `line ${number}: explicit key ? is not allowed, because the scan cannot compare such keys; write the entry as key: value`)];
    }
    if (state.tokenStart && character === "!") {
      return [...found, issue(-1, "-", "R1", `line ${number}: tag ${/^\S*?(?=[\s,[\]{}]|$)/.exec(line.slice(position))![0]} is not allowed; write the value without a tag`)];
    }
    if (state.tokenStart && (character === "&" || character === "*")) {
      position += line.slice(position).search(/[\s,[\]{}]|$/);
      state.tokenStart = character === "&";
      continue;
    }
    if (state.tokenStart && (character === '"' || character === "'")) {
      const end = closeQuote(line, position + 1, character);

      if (end < 0) {
        state.quote = { mark: character, owner };

        return found;
      }
      if (state.flows.length > 0) {
        const text = line.slice(position + 1, end - 1);

        state.quoted = { text: text.replaceAll(`${character}${character}`, character), escaped: character === '"' && text.includes("\\") };
      }
      position = end;
      state.tokenStart = false;
      token = -1;
      continue;
    }
    if (state.tokenStart && (character === "[" || character === "{")) {
      state.flows.push({ mapping: character === "{", keys: new Map<string, number>() });
      position += 1;
      continue;
    }
    if (state.flows.length === 0) {
      if (state.tokenStart && (character === "|" || character === ">")) state.block = owner;
      else state.plain = owner;

      return found;
    }
    token = scanFlowCharacter(line, position, token, number, state, (message) => found.push(issue(-1, "-", "R1", `line ${number}: ${message}`)));
    position += 1;
  }

  return found;
}

/**
 * advances the scan over one character of a flow collection that is not whitespace, a comment, or the start of a tag, anchor, alias, quote or nested collection
 * @param line the line
 * @param position the character's position
 * @param token where the current plain token started, or -1 outside one
 * @param number 1-based line number
 * @param state the scan state
 * @param report reports a banned construct that ends at this character
 * @returns where the current plain token started after the character, or -1 outside one
 */
function scanFlowCharacter(line: string, position: number, token: number, number: number, state: ScanState, report: (message: string) => void): number {
  const character = line.charAt(position);
  const quoted = state.quoted;

  state.quoted = undefined;
  if (character === ":" && (quoted !== undefined || /^[\s,[\]{}]?$/.test(line.charAt(position + 1)))) {
    const key = quoted ?? (token >= 0 ? { text: line.slice(token, position).trim(), escaped: false } : undefined);

    if (key === undefined) report(UNCOMPARABLE_KEY);
    else checkFlowKey(key, number, state, report);
    state.tokenStart = true;

    return -1;
  }
  if (character === ",") {
    state.tokenStart = true;

    return -1;
  }
  if (character === "]" || character === "}") {
    state.flows.pop();
    state.tokenStart = false;

    return token;
  }
  if (!state.tokenStart) return token;
  state.tokenStart = false;

  return position;
}

/**
 * checks one key of a flow collection for a merge key, an escape or a repeat within its flow mapping
 * @param key the key text and whether a double-quoted key holds an escape
 * @param number 1-based line number
 * @param state the scan state
 * @param report reports a banned construct
 */
function checkFlowKey(key: { text: string; escaped: boolean }, number: number, state: ScanState, report: (message: string) => void): void {
  const mapping = state.flows.at(-1)!;
  const first = mapping.keys.get(key.text);

  if (key.text === "<<") report("merge key << is not allowed; write the merged fields out in full");
  else if (key.escaped) report(`key "${key.text}" uses an escape sequence, which hides what key it is; write the key without escapes`);
  else if (mapping.mapping && first !== undefined) report(`key ${key.text} repeats the key on line ${first} in the same flow mapping; keep one`);
  if (mapping.mapping) mapping.keys.set(key.text, first ?? number);
}

/**
 * finds the end of a quoted scalar
 * @param line the line
 * @param start the position after the opening quote, or the start of a continuation line
 * @param mark the quote character
 * @returns the position after the closing quote, or -1 when the scalar continues past the line
 */
function closeQuote(line: string, start: number, mark: string): number {
  const body = mark === '"' ? /^(?:[^"\\]|\\.)*"/ : /^(?:[^']|'')*'/;
  const match = body.exec(line.slice(start));

  return match ? start + match[0].length : -1;
}

/**
 * reads one claim's fields, checking those whose rules need no other claim (R2 to R6, R13 to R15)
 * @param fields the claim mapping
 * @param index the claim's position in the file
 * @returns the claim and its issues
 */
function readClaim(fields: Mapping, index: number): { claim: Claim; issues: Issue[] } {
  const name = isNonEmptyString(fields.id) ? fields.id : "-";
  const at = (rule: RuleId, message: string): Issue => issue(index, name, rule, message);
  const revision = isPositiveInteger(fields.revision) ? fields.revision : undefined;
  const records = isMapping(fields.verification) ? Object.entries(fields.verification).map(([dimension, record]) => readRecord(dimension, record, revision, at)) : [];
  const claim: Claim = {
    index,
    name,
    fields,
    id: ID_PATTERN.test(name) ? name : undefined,
    revision,
    kind: KINDS.find((kind) => kind === fields.kind),
    label: readLabel(fields.label),
    statement: isNonEmptyString(fields.statement) ? fields.statement : "",
    records: records.flatMap(({ record }) => (record ? [record] : [])),
    evidence: isList(fields.evidence) ? fields.evidence.filter(isEvidence) : [],
  };

  return {
    claim,
    issues: [
      ...Object.entries(fields).flatMap(([field, value]) => checkClaimField(field, value, at)),
      ...(claim.id ? [] : [at("R3", `claims item ${index + 1} needs an id matching C- and at least four digits, unique in the file, such as C-${String(index + 1).padStart(4, "0")}`)]),
      ...(revision ? [] : [at("R4", "revision must be an integer of at least 1; start at 1 and raise it whenever the statement or its inputs change")]),
      ...(claim.kind ? [] : [at("R5", `kind must be one of ${KINDS.join(", ")}`)]),
      ...(claim.statement ? [] : [at("R6", "statement must be non-empty; write the exact claim with every quantifier explicit")]),
      ...records.flatMap(({ issues }) => issues),
    ],
  };
}

/**
 * checks one claim field's name and type, and each item of a list field (R2)
 * @param field the field name
 * @param value the field's value
 * @param at builds an issue on the claim
 * @returns the field's issues
 */
function checkClaimField(field: string, value: unknown, at: (rule: RuleId, message: string) => Issue): Issue[] {
  const spec = CLAIM_FIELD_SPECS[field];

  if (spec === undefined) return [at("R2", `unknown field ${field}; remove it or correct its spelling`)];
  if (!spec.valid(value)) return [at("R2", `${field} must be ${spec.expected}`)];

  const { item } = spec;

  return item === undefined
    ? []
    : (value as unknown[]).flatMap((entry, index) => {
        const key = isMapping(entry) && isNonEmptyString(entry.key) ? ` (key ${entry.key})` : "";

        return item.valid(entry) ? [] : [at("R2", `${field} item ${index + 1}${key} must be ${item.expected}`)];
      });
}

/**
 * reads one verification record (R13 to R15)
 * @param dimension the verification key
 * @param value the record
 * @param revision the claim's revision, when valid
 * @param at builds an issue on the claim
 * @returns the record, when its dimension is known and it is a mapping, and its issues
 */
function readRecord(dimension: string, value: unknown, revision: number | undefined, at: (rule: RuleId, message: string) => Issue): { record?: Rec; issues: Issue[] } {
  if (!Object.hasOwn(STATES, dimension)) return { issues: [at("R13", `verification ${dimension} is not a dimension; use one of ${Object.keys(STATES).join(", ")}`)] };
  if (!isMapping(value)) return { issues: [at("R13", `verification ${dimension} must be a record with state, at_revision and evidence`)] };

  const known = dimension as Dimension;
  const states: readonly string[] = STATES[known];
  const specs = RECORD_SPECS[known];
  const atRevision = isPositiveInteger(value.at_revision) && value.at_revision <= (revision ?? Infinity) ? value.at_revision : undefined;
  const evidence = isStringList(value.evidence) ? value.evidence : undefined;

  return {
    record: { dimension: known, fields: value, atRevision, evidence: evidence ?? [] },
    issues: [
      ...(states.includes(value.state as string) ? [] : [at("R13", `${dimension} state must be one of ${states.join(", ")}`)]),
      ...(atRevision ? [] : [at("R13", `${dimension} at_revision must be an integer from 1 to the claim's revision`)]),
      ...(evidence ? [] : [at("R13", `${dimension} evidence must be a list of evidence keys, possibly empty`)]),
      ...Object.keys(value)
        .filter((field) => !RECORD_COMMON_FIELDS.has(field) && !Object.hasOwn(specs, field))
        .map((field) => at("R14", `${dimension} has unknown field ${field}; remove it or correct its spelling`)),
      ...Object.entries(specs).flatMap(([field, spec]) => checkRecordField(dimension, field, spec, value, at)),
      ...((known === "analytic" || known === "numerical") && SAMPLING_FAMILIES.has(value.method_family)
        ? [at("R15", `${dimension} method_family ${String(value.method_family)} belongs under statistical, because a sampling error is not a certificate`)]
        : []),
      ...(known === "numerical" && value.certified === true && !CERTIFIED_FAMILIES.includes(value.method_family as string)
        ? [at("R15", `numerical certified needs method_family ${CERTIFIED_FAMILIES.join(", ")}, because floating point without enclosures certifies nothing`)]
        : []),
    ],
  };
}

/**
 * checks one extra field of a record against its spec
 * @param dimension the record's dimension
 * @param field the field name
 * @param spec how the field is checked
 * @param record the record
 * @param at builds an issue on the claim
 * @returns the field's issues
 */
function checkRecordField(dimension: string, field: string, spec: FieldSpec, record: Mapping, at: (rule: RuleId, message: string) => Issue): Issue[] {
  const present = Object.hasOwn(record, field);
  const condition = spec.onlyWhen;

  if (condition && record[condition.field] !== condition.value) {
    return present ? [at(spec.rule, `${dimension} ${field} belongs only on a record whose ${condition.text}; remove it`)] : [];
  }
  if (!present) return spec.optional?.(record) ? [] : [at(spec.missingRule ?? spec.rule, `${dimension} needs ${field}: ${spec.expected}`)];

  return spec.valid(record[field]) ? [] : [at(spec.rule, `${dimension} ${field} must be ${spec.expected}`)];
}

/**
 * reports every id used by an earlier claim (R3)
 * @param claims all claims
 * @returns one issue per repeated id
 */
function checkUniqueIds(claims: readonly Claim[]): Issue[] {
  return claims.flatMap((claim) => {
    const first = claims.find((other) => other.id === claim.id)!;

    return claim.id && first !== claim ? [issue(claim.index, claim.name, "R3", `id ${claim.id} is already used by claims item ${first.index + 1}; give each claim a unique id`)] : [];
  });
}

/**
 * resolves a claim's refs (R7)
 * @param claim the claim
 * @param claims all claims
 * @returns the refs that resolve and an issue for each that does not
 */
function resolveRefs(claim: Claim, claims: readonly Claim[]): { refs: Ref[]; issues: Issue[] } {
  const at = (rule: RuleId, message: string): Issue[] => [issue(claim.index, claim.name, rule, message)];
  const written = refTexts(claim);
  const checked = written.map(({ field, text }): { ref?: Ref; issues: Issue[] } => {
    const match = REF_PATTERN.exec(text);
    const where = SUPPORT_FIELDS.includes(field) ? `${field} item` : field;

    if (!match) return { issues: at("R7", `${where} "${text}" does not match the ref pattern; write C-NNNN@revision, such as C-0002@1, or move the text into statement or open`) };

    const id = match[1]!;
    const pin = Number(match[2]);
    const target = claims.find((other) => other.id === id);

    if (!target) return { issues: at("R7", `${where} ${text} names no claim; add claim ${id} or correct the ref`) };
    if (target === claim) return { issues: at("R7", `${where} ${text} names this claim itself; a claim cannot rest on or refute itself`) };
    if (pin > Number(target.revision)) return { issues: at("R7", `${where} ${text} pins revision ${pin}, but ${id} is at revision ${target.revision}; pin a revision that exists`) };

    const ref: Ref = { field, text, target, pin };

    return field === "assumes" && target.kind !== "assumption"
      ? { ref, issues: at("R7", `assumes ${text} names a ${target.kind ?? "claim with no valid kind"}; list only assumption claims in assumes and settled claims in depends_on`) }
      : { ref, issues: [] };
  });

  return { refs: checked.flatMap(({ ref }) => (ref ? [ref] : [])), issues: checked.flatMap(({ issues }) => issues) };
}

/**
 * lists the ref strings a claim writes, in field order
 * @param claim the claim
 * @returns each ref string with its field
 */
function refTexts(claim: Claim): { field: RefField; text: string }[] {
  const { fields } = claim;
  const lists = SUPPORT_FIELDS.flatMap((field) => {
    const value = fields[field];

    return isList(value) ? value.filter(isString).map((text) => ({ field, text })) : [];
  });
  const singles = (["refutes", "repairs"] as const).flatMap((field) => {
    const value = fields[field];

    return isString(value) ? [{ field, text: value }] : [];
  });
  const witnesses = claim.records.flatMap(({ dimension, fields: record }) => (dimension === "counterexample_search" && isString(record.witness) ? [{ field: "witness" as const, text: record.witness }] : []));

  return [...lists, ...singles, ...witnesses];
}

/**
 * reports each cycle in assumes, depends_on and conditions once, on its first claim (R8)
 * @param ledger the ledger
 * @returns one issue per cycle
 */
function checkCycles(ledger: Ledger): Issue[] {
  const seen = new Set<string>();

  return ledger.claims.flatMap((claim) => {
    const cycle = cycleThrough(claim, ledger);

    if (cycle === undefined) return [];
    const members = cycle.toSorted((left, right) => left.index - right.index);
    const key = members.map(({ index }) => index).join();

    if (seen.has(key)) return [];
    seen.add(key);

    return [issue(members[0]!.index, members[0]!.name, "R8", `assumes, depends_on and conditions form the cycle ${[...cycle, claim].map(({ name }) => name).join(" -> ")}; circular support proves nothing, so remove one of these refs`)];
  });
}

/**
 * finds the shortest support path from a claim back to itself
 * @param start the claim
 * @param ledger the ledger
 * @returns the claims on the cycle, starting with `start`, or undefined when there is none
 */
function cycleThrough(start: Claim, ledger: Ledger): Claim[] | undefined {
  const previous = new Map<Claim, Claim>();
  const queue = [start];

  for (const claim of queue) {
    for (const next of supportOf(claim, ledger)) {
      if (next === start) {
        const path = [claim];

        while (path[0] !== start) path.unshift(previous.get(path[0]!)!);

        return path;
      }
      if (!previous.has(next)) {
        previous.set(next, claim);
        queue.push(next);
      }
    }
  }

  return undefined;
}

/**
 * checks R9: definitions and assumptions carry no label, and every other kind carries one
 * @param claim the claim
 * @returns the claim's R9 issues
 */
function checkLabelPresence(claim: Claim): Issue[] {
  const labelled = Object.hasOwn(claim.fields, "label");

  if (claim.kind === undefined || labelled !== isUnlabelledKind(claim.kind)) return [];

  return [
    issue(
      claim.index,
      claim.name,
      "R9",
      labelled ? `a ${claim.kind} takes no label, because a stipulation is not a truth claim; remove label` : `a ${claim.kind} needs a label: true, false, conditional or undetermined`,
    ),
  ];
}

/**
 * checks R10: refutes appears exactly on counterexamples and names a labelled claim
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's R10 issues
 */
function checkCounterexampleLink(claim: Claim, ledger: Ledger): Issue[] {
  const written = Object.hasOwn(claim.fields, "refutes");
  const counterexample = claim.kind === "counterexample";
  const presence =
    written === counterexample ? [] : [counterexample ? "a counterexample needs refutes, the ref of the claim it refutes" : "refutes belongs only on a counterexample; remove it or change the kind"];
  const targets = refsOf(claim, ledger, "refutes")
    .filter(({ target }) => isUnlabelledKind(target.kind))
    .map(({ text, target }) => `refutes ${text} names a ${target.kind}, which takes no label; only a labelled claim can be refuted`);

  return [...presence, ...targets].map((message) => issue(claim.index, claim.name, "R10", message));
}

/**
 * checks R11: conditions appear exactly on conditional claims and name only unsettled premises
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's R11 issues
 */
function checkConditions(claim: Claim, ledger: Ledger): Issue[] {
  const written = isNonEmptyList(claim.fields.conditions);
  const conditional = claim.label === "conditional";
  const presence =
    conditional && !written
      ? ["label conditional needs a non-empty conditions list naming each unsettled premise"]
      : !conditional && Object.hasOwn(claim.fields, "conditions")
        ? [`conditions belongs only on a conditional claim, and this one is ${describeLabel(claim)}; move settled premises to depends_on`]
        : [];
  const premises = refsOf(claim, ledger, "conditions").flatMap(({ target }) => {
    const remedy =
      target.label === "true"
        ? `move it to depends_on and relabel ${claim.name} true if no condition remains`
        : target.label === "false"
          ? `${claim.name} is vacuous on a refuted premise, so remove it and rework the claim`
          : target.kind === "assumption"
            ? "move it to assumes"
            : target.label === undefined
              ? "move it to depends_on"
              : undefined;

    return remedy ? [`conditions ${target.name} is ${describeLabel(target)}; ${remedy}`] : [];
  });

  return [...presence, ...premises].map((message) => issue(claim.index, claim.name, "R11", message));
}

/**
 * checks R12: a repair is a labelled claim that changes the statement of a false claim
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's R12 issues
 */
function checkRepair(claim: Claim, ledger: Ledger): Issue[] {
  const kind = Object.hasOwn(claim.fields, "repairs") && isUnlabelledKind(claim.kind) ? [`a ${claim.kind} cannot repair a claim; only a labelled claim can`] : [];
  const targets = refsOf(claim, ledger, "repairs").flatMap(({ text, target }) => [
    ...(target.label === "false" ? [] : [`repairs ${text}, which is ${describeLabel(target)}, not false; repair only a refuted claim`]),
    ...(normalize(target.statement) === normalize(claim.statement) ? [`statement is unchanged from ${target.name}; write the corrected statement`] : []),
  ]);

  return [...kind, ...targets].map((message) => issue(claim.index, claim.name, "R12", message));
}

/**
 * checks R16: each cross-check has a current primary record and a different family from all of them
 * @param claim the claim
 * @returns the claim's R16 issues
 */
function checkIndependence(claim: Claim): Issue[] {
  const primaries = currentRecords(claim).filter(({ dimension }) => PRIMARY_DIMENSIONS.has(dimension));

  return currentRecords(claim)
    .filter(({ dimension }) => dimension === "independent")
    .flatMap(({ fields }) =>
      primaries.length === 0
        ? ["independent needs a current analytic, numerical or statistical record on this claim to check"]
        : primaries
            .filter((primary) => primary.fields.method_family === fields.check_family)
            .map(({ dimension }) => `independent check_family ${String(fields.check_family)} matches the method_family of current ${dimension} record; cross-check with a different family`),
    )
    .map((message) => issue(claim.index, claim.name, "R16", message));
}

/**
 * checks R17: a proved formal record does not rest on the placeholder axiom
 * @param claim the claim
 * @returns the claim's R17 issues
 */
function checkPlaceholderProofs(claim: Claim): Issue[] {
  return claim.records
    .filter(({ dimension, fields }) => dimension === "formal" && fields.state === "proved" && isStringList(fields.axioms) && fields.axioms.includes("sorryAx"))
    .map(() => issue(claim.index, claim.name, "R17", "formal axioms lists sorryAx, a placeholder for a missing proof; finish the proof or set state statement_only"));
}

/**
 * checks R18: evidence keys are unique and resolve, hashes are well formed, a vouching record is
 * bound to the hashed bytes it checked, and its report, control and alignment note are files of
 * their own
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's R18 issues
 */
function checkEvidence(claim: Claim, ledger: Ledger): Issue[] {
  const keys = claim.evidence.map(({ key }) => key);
  const entry = (key: unknown): Evidence | undefined => claim.evidence.find((evidence) => evidence.key === key);
  const repeated = keys.filter((key, index) => keys.indexOf(key) !== index).map((key) => `evidence key ${key} repeats; give each entry its own key`);
  const hashes = claim.evidence
    .filter(({ sha256 }) => sha256 !== undefined && !SHA256_PATTERN.test(sha256))
    .map(({ key }) => `evidence ${key} sha256 must be 64 lowercase hexadecimal digits`);
  const cited = claim.records.flatMap(({ dimension, fields, evidence }) => [
    ...evidence.map((key) => ({ dimension, role: "evidence", key })),
    ...CITING_FIELDS.flatMap((role) => (isString(fields[role]) ? [{ dimension, role, key: fields[role] }] : [])),
  ]);
  const unresolved = cited
    .filter(({ key }) => entry(key) === undefined)
    .map(({ dimension, role, key }) => `${dimension} ${role} ${key} names no claim-level evidence entry; add {key: ${key}, path: ...} under evidence`);

  return [...repeated, ...hashes, ...unresolved, ...claim.records.flatMap((record) => [...separationProblems(record, entry, ledger), ...bindingProblems(record, entry)])].map((message) =>
    issue(claim.index, claim.name, "R18", message),
  );
}

/**
 * finds a report, control or alignment note that is also cited as evidence, or shares a file with
 * the evidence or with another of them, since each must be a record of its own work
 * @param record the record
 * @param entry finds a claim-level evidence entry by key
 * @param ledger the ledger
 * @returns one message per problem
 */
function separationProblems({ dimension, fields, evidence }: Rec, entry: (key: unknown) => Evidence | undefined, ledger: Ledger): string[] {
  const path = (key: unknown): string | undefined => {
    const found = entry(key);

    return found && resolve(ledger.directory, found.path);
  };
  const separate = Object.keys(SEPARATE_FIELDS) as (keyof typeof SEPARATE_FIELDS)[];

  return separate.flatMap((field, index) => {
    const own = entry(fields[field]);

    if (own === undefined) return [];
    const others = [...evidence.filter((key) => key !== own.key).map((key) => ({ other: "evidence", key })), ...separate.slice(0, index).map((other) => ({ other, key: fields[other] }))];

    return [
      ...(evidence.includes(own.key) ? [`${dimension} ${field} ${own.key} also appears in its evidence list; cite it only through ${field}`] : []),
      ...others.filter(({ key }) => path(key) === path(own.key)).map(({ other, key }) => `${dimension} ${field} ${own.key} is the same file as ${other} ${String(key)}; write the ${SEPARATE_FIELDS[field]} to its own file`),
    ];
  });
}

/**
 * finds what stops a vouching record from going stale when the files it checked change: it must
 * cite what it checked, and every file it cites must carry a sha256
 * @param record the record
 * @param entry finds a claim-level evidence entry by key
 * @returns one message per problem
 */
function bindingProblems(record: Rec, entry: (key: unknown) => Evidence | undefined): string[] {
  const role = vouchedRole(record);

  if (role === undefined) return [];
  // an unresolved key is already reported
  const unhashed = citationsOf(record).filter(({ key }) => {
    const found = entry(key);

    return found !== undefined && found.sha256 === undefined;
  });

  return [
    ...(record.evidence.length > 0 ? [] : [`${record.dimension} ${String(record.fields.state)} needs the ${role} it checked in its evidence list, so the record is tied to those bytes`]),
    ...unhashed.map(({ field, key }) => `${record.dimension} ${field} ${key} needs a sha256 in its evidence entry, so a change to the file stops the record counting`),
  ];
}

/**
 * checks R19: a true claim has a current proof-grade record
 * @param claim the claim
 * @returns the claim's R19 issues
 */
function checkTrue(claim: Claim, ledger: Ledger): Issue[] {
  return claim.label === "true" && !hasProofGrade(claim, "statement", ledger)
    ? [
        issue(
          claim.index,
          claim.name,
          "R19",
          `label true needs proof-grade evidence at ${describeRevision(claim)}; add a current blind audit with its report, a formal proof in a system with listed axioms, or an exhausted search or certified computation with a control run; a formal proof, search or computation also needs a reviewer's alignment note; or relabel undetermined with open`,
        ),
      ]
    : [];
}

/**
 * checks R20: a conditional claim meets R19 and has at least one premise ref
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's R20 issues
 */
function checkConditional(claim: Claim, ledger: Ledger): Issue[] {
  if (claim.label !== "conditional") return [];

  const needs = [
    ...(hasProofGrade(claim, "statement", ledger) ? [] : [`proof-grade evidence at ${describeRevision(claim)}`]),
    ...(refsOf(claim, ledger, "conditions").length > 0 ? [] : ["at least one ref in conditions"]),
  ];

  return needs.length > 0
    ? [issue(claim.index, claim.name, "R20", `label conditional needs ${needs.join(" and ")}; a conditional claim has a complete proof from premises not yet settled`)]
    : [];
}

/**
 * checks R21: a false claim is refuted by a current counterexample or a proof of its negation
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's R21 issues
 */
function checkFalse(claim: Claim, ledger: Ledger): Issue[] {
  return claim.label === "false" && refutersOf(claim, ledger).length === 0 && !hasProofGrade(claim, "negation", ledger)
    ? [
        issue(
          claim.index,
          claim.name,
          "R21",
          `label false needs a refutation at ${describeRevision(claim)}: a true counterexample that refutes this revision, or a proof-grade record with of: negation`,
        ),
      ]
    : [];
}

/**
 * checks R22: the witness of a found search is a counterexample that refutes this claim
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's R22 issues
 */
function checkWitness(claim: Claim, ledger: Ledger): Issue[] {
  const found = claim.records.some(({ dimension, fields }) => dimension === "counterexample_search" && fields.state === "found");

  return refsOf(claim, ledger, "witness")
    .filter(() => found)
    .flatMap(({ text, target }) =>
      target.kind !== "counterexample"
        ? [`counterexample_search witness ${text} is a ${target.kind}, not a counterexample; name the counterexample claim`]
        : refsOf(target, ledger, "refutes").some((ref) => ref.target === claim)
          ? []
          : [`counterexample_search witness ${text} does not refute ${claim.name}; name a counterexample whose refutes is ${claim.name}`],
    )
    .map((message) => issue(claim.index, claim.name, "R22", message));
}

/**
 * checks R23: a claim refuted at its current revision is labelled false
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's R23 issues
 */
function checkRefuted(claim: Claim, ledger: Ledger): Issue[] {
  if (claim.label === "false" || isUnlabelledKind(claim.kind)) return [];

  return refutersOf(claim, ledger).map(({ name }) =>
    issue(claim.index, claim.name, "R23", `refuted at its current revision by ${name}, so the label must be false; relabel it and write any correction as a new claim with repairs`),
  );
}

/**
 * checks R24: no true or conditional claim has a live contradiction, and a disagreement leaves the
 * claim undetermined with the disagreement recorded
 * @param claim the claim
 * @returns the claim's R24 issues
 */
function checkContradictions(claim: Claim): Issue[] {
  const current = currentRecords(claim);
  const asserted = claim.label === "true" || claim.label === "conditional";
  const live = current
    .filter(({ dimension, fields }) => asserted && (LIVE_CONTRADICTIONS.has(fields.state) || (dimension === "counterexample_search" && fields.state === "found")))
    .map(({ dimension, fields }) =>
      fields.state === "found"
        ? `label ${claim.label} but ${dimension} is found; relabel false, because the counterexample refutes the statement as written, and write any correction as a new claim with repairs`
        : `label ${claim.label} but ${dimension} is ${String(fields.state)}; find the first step where the derivations diverge, then fix the record or relabel undetermined`,
    );
  const disagreeing = current.some(({ dimension, fields }) => dimension === "independent" && fields.state === "disagrees");
  const relabel = disagreeing && !asserted && claim.label !== "undetermined" && !isUnlabelledKind(claim.kind) ? [`independent is disagrees, so the label must be undetermined, not ${describeLabel(claim)}`] : [];
  const record = disagreeing && !isNonEmptyList(claim.fields.disagreements) ? ["independent is disagrees but disagreements is empty; add {with, note} naming the other party and the step in dispute"] : [];

  return [...live, ...relabel, ...record].map((message) => issue(claim.index, claim.name, "R24", message));
}

/**
 * checks R25: a true or conditional claim assumes and depends only on unlabelled or true claims
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's R25 issues
 */
function checkSupport(claim: Claim, ledger: Ledger): Issue[] {
  if (claim.label !== "true" && claim.label !== "conditional") return [];

  return refsOf(claim, ledger, "assumes", "depends_on")
    .filter(({ target }) => target.label !== "true" && !(target.label === undefined && isUnlabelledKind(target.kind)))
    .map(({ field, target }) =>
      issue(
        claim.index,
        claim.name,
        "R25",
        `label ${claim.label} but ${field} ${target.name}, which is ${describeLabel(target)}; move the ref to conditions and relabel ${claim.name} conditional, or settle ${target.name} first`,
      ),
    );
}

/**
 * checks R26: an undetermined claim says what would decide it
 * @param claim the claim
 * @returns the claim's R26 issues
 */
function checkOpen(claim: Claim): Issue[] {
  return claim.label === "undetermined" && !isNonEmptyList(claim.fields.open)
    ? [issue(claim.index, claim.name, "R26", "label undetermined needs a non-empty open list; say what would decide the claim")]
    : [];
}

/**
 * checks R27: a sealed result records its trial count and a segment file that still matches its hash
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's R27 issues
 */
function checkSealed(claim: Claim, ledger: Ledger): Issue[] {
  return claim.records
    .filter(({ dimension, fields }) => dimension === "statistical" && fields.sealed === true)
    .flatMap(({ fields }) => {
      const trials = isMapping(fields.config) && isPositiveInteger(fields.config.trials);
      const segment = claim.evidence.find(({ key }) => key === fields.segment);
      const sealed = segment === undefined ? [] : sealProblems(segment, ledger);

      return [...(trials ? [] : ["statistical sealed needs config.trials, an integer of at least 1 counting what was tried before the pipeline was frozen"]), ...sealed];
    })
    .map((message) => issue(claim.index, claim.name, "R27", message));
}

/**
 * finds what stops a segment entry from proving the segment is unchanged since the split
 * @param segment the segment's evidence entry
 * @param ledger the ledger
 * @returns one message per problem
 */
function sealProblems(segment: Evidence, ledger: Ledger): string[] {
  if (segment.sha256 === undefined) return [`statistical segment ${segment.key} needs a sha256 recorded when the segment was split off`];
  if (!SHA256_PATTERN.test(segment.sha256)) return [];

  const actual = hashFile(resolve(ledger.directory, segment.path));

  if (actual === undefined) return [`statistical segment ${segment.key} file ${segment.path} is missing or unreadable; restore the sealed segment`];

  return actual === segment.sha256 ? [] : [`statistical segment ${segment.key} file ${segment.path} does not match its sha256; a changed segment is no longer sealed, so seal a fresh one`];
}

/**
 * checks R28: every file a vouching record checked, and its report, control and alignment note,
 * still match their sha256; a record that fails stops counting towards any label
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's R28 issues
 */
function checkCheckedBytes(claim: Claim, ledger: Ledger): Issue[] {
  return claim.records.flatMap((record) => changedBytes(record, claim, ledger)).map((message) => issue(claim.index, claim.name, "R28", message));
}

/**
 * finds the hashed files a vouching record cites that are missing or changed
 * @param record the record
 * @param claim the claim
 * @param ledger the ledger
 * @returns one message per changed file
 */
function changedBytes(record: Rec, claim: Claim, ledger: Ledger): string[] {
  if (vouchedRole(record) === undefined) return [];

  return citationsOf(record).flatMap(({ field, key }) => {
    const found = claim.evidence.find((evidence) => evidence.key === key);

    // an unresolved, unhashed or malformed entry is an R18 error instead
    if (found === undefined || !SHA256_PATTERN.test(String(found.sha256))) return [];
    const actual = hashFile(resolve(ledger.directory, found.path));

    if (actual === found.sha256) return [];

    return [
      `${record.dimension} ${field} ${key} file ${found.path} ${actual === undefined ? "is missing or unreadable" : "no longer matches its sha256"}, so the record no longer counts; restore the file or request a new audit; never record a new hash without one`,
    ];
  });
}

/**
 * names what a record checked, when the record vouches for a result: an audit, a formal proof, an
 * exhausted search, or a certified computation
 * @param record the record
 * @returns the role of its evidence, or undefined when the record vouches for nothing
 */
function vouchedRole({ dimension, fields }: Rec): string | undefined {
  switch (dimension) {
    case "analytic":
      return fields.state === "audited" ? "proof" : undefined;
    case "formal":
      return fields.state === "proved" ? "source" : undefined;
    case "counterexample_search":
      return fields.state === "exhausted" ? "program" : undefined;
    case "numerical":
      return fields.certified === true ? "program" : undefined;
    default:
      return undefined;
  }
}

/**
 * lists the evidence keys a record cites, through its evidence list and its report, control and
 * alignment note
 * @param record the record
 * @returns each key with the field that cites it
 */
function citationsOf({ fields, evidence }: Rec): { field: string; key: unknown }[] {
  return [...evidence.map((key) => ({ field: "evidence", key })), ...Object.keys(SEPARATE_FIELDS).flatMap((field) => (isString(fields[field]) ? [{ field, key: fields[field] }] : []))];
}

/**
 * computes staleness warnings: older pins (S1), stale support (S2), older records (S3) and changed
 * hashed evidence (S4); then marks each stale claim's error lines
 * @param ledger the ledger
 * @returns the warnings
 */
function checkStaleness(ledger: Ledger): Issue[] {
  const direct = ledger.claims.flatMap((claim) => [...checkPins(claim, ledger), ...checkRecordRevisions(claim), ...checkHashes(claim, ledger)]);
  const stale = spreadStaleness(new Set(ledger.claims.filter(({ index }) => direct.some(({ order }) => order === index))), ledger);
  const spread = ledger.claims.flatMap((claim) =>
    refsOf(claim, ledger, ...SUPPORT_FIELDS)
      .filter(({ target }) => stale.has(target))
      .map(({ field, target }) => issue(claim.index, claim.name, "S2", `${field} ${target.name}, which is stale; review ${target.name}'s warnings first`)),
  );

  return [...direct, ...spread];
}

/**
 * adds every claim whose support is stale, until nothing changes
 * @param stale claims known to be stale
 * @param ledger the ledger
 * @returns every stale claim
 */
function spreadStaleness(stale: ReadonlySet<Claim>, ledger: Ledger): ReadonlySet<Claim> {
  const next = new Set([...stale, ...ledger.claims.filter((claim) => supportOf(claim, ledger).some((target) => stale.has(target)))]);

  return next.size === stale.size ? stale : spreadStaleness(next, ledger);
}

/**
 * checks S1: every ref pins its target's current revision
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's S1 warnings
 */
function checkPins(claim: Claim, ledger: Ledger): Issue[] {
  return ledger.refs
    .get(claim)!
    .filter(({ pin, target }) => pin < Number(target.revision))
    .map(({ field, text, target }) =>
      issue(claim.index, claim.name, "S1", `${field} ${text} but ${target.name} is at revision ${target.revision}; review ${claim.name} against the new revision, then update the pin`),
    );
}

/**
 * checks S3: every record was made at the claim's current revision
 * @param claim the claim
 * @returns the claim's S3 warnings
 */
function checkRecordRevisions(claim: Claim): Issue[] {
  return claim.records
    .filter(({ atRevision }) => Number(atRevision) < Number(claim.revision))
    .map(({ dimension, atRevision }) => issue(claim.index, claim.name, "S3", `${dimension} at_revision ${atRevision} but the claim is at revision ${claim.revision}; recheck ${dimension} for the current statement`));
}

/**
 * checks S4: every hashed evidence file exists and matches its hash, except a sealed segment (R27) and
 * a file a vouching record cites (R28)
 * @param claim the claim
 * @param ledger the ledger
 * @returns the claim's S4 warnings
 */
function checkHashes(claim: Claim, ledger: Ledger): Issue[] {
  const segments = claim.records.filter(({ dimension, fields }) => dimension === "statistical" && fields.sealed === true).map(({ fields }) => fields.segment);
  const vouched = claim.records.filter((record) => vouchedRole(record) !== undefined).flatMap((record) => citationsOf(record).map(({ key }) => key));
  const elsewhere = new Set([...segments, ...vouched]);

  return claim.evidence
    .filter(({ key, sha256 }) => SHA256_PATTERN.test(String(sha256)) && !elsewhere.has(key))
    .flatMap(({ key, path, sha256 }) => {
      const actual = hashFile(resolve(ledger.directory, path));

      if (actual === sha256) return [];

      return [
        issue(
          claim.index,
          claim.name,
          "S4",
          actual === undefined ? `evidence ${key} file ${path} is missing or unreadable; restore it or update the entry` : `evidence ${key} file ${path} no longer matches its sha256; review the change, then record the new hash`,
        ),
      ];
    });
}

/**
 * orders issues by claim and rule and marks the error lines of stale claims
 * @param issues every issue
 * @returns the findings
 */
function finish(issues: readonly Issue[]): Finding[] {
  const stale = new Set(issues.filter(({ rule }) => rule.startsWith("S")).map(({ order }) => order));
  const rank = (rule: RuleId): number => Number(rule.slice(1)) + (rule.startsWith("S") ? 100 : 0);

  return issues
    .toSorted((left, right) => left.order - right.order || rank(left.rule) - rank(right.rule))
    .map(({ claim, rule, message, order }) => ({ claim, rule, message: rule.startsWith("R") && stale.has(order) ? `${message} (stale)` : message }));
}

/**
 * decides whether a claim has a current proof-grade record (the R19 routes)
 * @param claim the claim
 * @param of what the record must establish: the statement, or its negation for a false label
 * @param ledger the ledger
 * @returns whether such a record exists
 */
function hasProofGrade(claim: Claim, of: Of, ledger: Ledger): boolean {
  // a record whose checked bytes changed vouches for nothing until it is checked again (R28)
  const current = currentRecords(claim).filter((record) => changedBytes(record, claim, ledger).length === 0);
  // a citation adds no route of its own: the proof that applies the cited theorem needs the same
  // blind audit, of whether the theorem's hypotheses hold, as any other proof
  // an exhausted search and certified numerics have no of field, so they establish only the statement
  const statement = of === "statement";
  // a review counts only with the reviewer's note
  const reviewed = (fields: Mapping): boolean => fields.alignment_reviewed === true && isNonEmptyString(fields.alignment);
  // a program proves nothing until a control shows it can find what it looks for and a reviewer
  // confirms it computes the statement
  const checked = (fields: Mapping): boolean => isNonEmptyString(fields.control) && reviewed(fields);

  return current.some(({ dimension, fields }) => {
    switch (dimension) {
      case "analytic":
        return fields.state === "audited" && fields.blind === true && fields.of === of;
      case "formal":
        return fields.state === "proved" && reviewed(fields) && fields.of === of && usesStandardAxioms(fields);
      case "counterexample_search":
        return statement && fields.state === "exhausted" && checked(fields);
      case "numerical":
        return statement && (claim.kind === "counterexample" || claim.kind === "numerical_result") && fields.state === "supported" && fields.certified === true && checked(fields);
      default:
        return false;
    }
  });
}

/**
 * decides whether a formal record lists only its system's standard axioms
 * @param fields the formal record
 * @returns whether the system's standard axioms are known and every listed axiom is one of them
 */
function usesStandardAxioms(fields: Mapping): boolean {
  const standard = STANDARD_AXIOMS.get(fields.system);

  return standard !== undefined && isStringList(fields.axioms) && fields.axioms.every((axiom) => standard.includes(axiom));
}

/**
 * lists the true counterexamples that refute a claim at its current revision
 * @param target the claim
 * @param ledger the ledger
 * @returns the refuting claims
 */
function refutersOf(target: Claim, ledger: Ledger): Claim[] {
  return ledger.claims.filter(
    (claim) => claim.kind === "counterexample" && claim.label === "true" && refsOf(claim, ledger, "refutes").some((ref) => ref.target === target && ref.pin === target.revision),
  );
}

/**
 * lists a claim's resolved refs in the given fields
 * @param claim the claim
 * @param ledger the ledger
 * @param fields the fields to include
 * @returns the refs
 */
function refsOf(claim: Claim, ledger: Ledger, ...fields: readonly RefField[]): Ref[] {
  return ledger.refs.get(claim)!.filter(({ field }) => fields.includes(field));
}

/**
 * lists the claims a claim rests on through assumes, depends_on and conditions
 * @param claim the claim
 * @param ledger the ledger
 * @returns the supporting claims
 */
function supportOf(claim: Claim, ledger: Ledger): Claim[] {
  return refsOf(claim, ledger, ...SUPPORT_FIELDS).map(({ target }) => target);
}

/**
 * lists a claim's records made at its current revision
 * @param claim the claim
 * @returns the current records
 */
function currentRecords(claim: Claim): Rec[] {
  return claim.records.filter(({ atRevision }) => atRevision !== undefined && atRevision === claim.revision);
}

/**
 * describes a claim's label for messages
 * @param claim the claim
 * @returns `labelled <label>` or a note that it has none
 */
function describeLabel(claim: Claim): string {
  if (claim.label !== undefined) return `labelled ${claim.label}`;

  return claim.kind === "assumption" ? "an assumption" : "unlabelled";
}

/**
 * names a claim's revision for messages
 * @param claim the claim
 * @returns `revision <n>`, or a phrase when the revision is invalid
 */
function describeRevision(claim: Claim): string {
  return claim.revision === undefined ? "the current revision" : `revision ${claim.revision}`;
}

/**
 * builds an issue
 * @param order the claim's index, or -1 for the whole file
 * @param claim the claim id for output
 * @param rule the rule
 * @param message what is wrong and how to fix it
 * @returns the issue
 */
function issue(order: number, claim: string, rule: RuleId, message: string): Issue {
  return { order, claim, rule, message };
}

/**
 * reads a label, accepting the booleans that unquoted true and false parse as
 * @param value the label as parsed
 * @returns the label, or undefined when it is not one of the four
 */
function readLabel(value: unknown): Label | undefined {
  return LABELS.find((label) => label === String(value) && (typeof value === "string" || typeof value === "boolean"));
}

/**
 * hashes a file
 * @param path absolute path
 * @returns the lowercase hexadecimal SHA-256 digest, or undefined when there is no file
 */
function hashFile(path: string): string | undefined {
  const bytes = readBytes(path);

  return bytes && createHash("sha256").update(bytes).digest("hex");
}

/**
 * reads a file's bytes
 * @param path absolute path
 * @returns the bytes, or undefined when the path is missing, unreadable or not a file
 */
function readBytes(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

/**
 * normalizes a statement for comparison by trimming it and collapsing runs of whitespace
 * @param statement the statement
 * @returns the normalized statement
 */
function normalize(statement: string): string {
  return statement.trim().replace(/\s+/g, " ");
}

/**
 * tells whether a kind takes no label
 * @param kind the kind
 * @returns whether it is a definition or an assumption
 */
function isUnlabelledKind(kind: Kind | undefined): boolean {
  return kind === "definition" || kind === "assumption";
}

/**
 * tells whether a value is a YAML mapping
 * @param value the value
 * @returns whether it is a plain object
 */
function isMapping(value: unknown): value is Mapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * tells whether a value is a list
 * @param value the value
 * @returns whether it is an array
 */
function isList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/**
 * tells whether a value is a non-empty list
 * @param value the value
 * @returns whether it is an array with at least one item
 */
function isNonEmptyList(value: unknown): value is unknown[] {
  return isList(value) && value.length > 0;
}

/**
 * tells whether a value is a list of strings
 * @param value the value
 * @returns whether every item is a string
 */
function isStringList(value: unknown): value is string[] {
  return isList(value) && value.every(isString);
}

/**
 * tells whether a value is a string
 * @param value the value
 * @returns whether it is
 */
function isString(value: unknown): value is string {
  return typeof value === "string";
}

/**
 * tells whether a value is a string with a non-space character
 * @param value the value
 * @returns whether it is
 */
function isNonEmptyString(value: unknown): value is string {
  return isString(value) && value.trim() !== "";
}

/**
 * tells whether a value is a boolean
 * @param value the value
 * @returns whether it is
 */
function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

/**
 * tells whether a value is an integer of at least 1
 * @param value the value
 * @returns whether it is
 */
function isPositiveInteger(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1;
}

/**
 * tells whether a value maps each tool to a version string; a number would lose digits such as the 0 in 3.10
 * @param value the value
 * @returns whether it is a non-empty map of non-empty strings
 */
function isVersionMap(value: unknown): boolean {
  return isMapping(value) && Object.keys(value).length > 0 && Object.values(value).every(isNonEmptyString);
}

/**
 * tells whether a value is a claim-level evidence entry
 * @param value the value
 * @returns whether it has a non-empty key, a relative path, an optional string sha256 and nothing else
 */
function isEvidence(value: unknown): value is Evidence {
  return (
    isMapping(value) &&
    Object.keys(value).every((key) => key === "key" || key === "path" || key === "sha256") &&
    isNonEmptyString(value.key) &&
    isNonEmptyString(value.path) &&
    !isAbsolute(value.path) &&
    (value.sha256 === undefined || isString(value.sha256))
  );
}

/**
 * tells whether a value is a statistical uncertainty
 * @param value the value
 * @returns whether it has exactly a non-empty `sampling` and `bias`
 */
function isUncertainty(value: unknown): boolean {
  return isMapping(value) && Object.keys(value).length === 2 && isNonEmptyString(value.sampling) && isNonEmptyString(value.bias);
}

/**
 * tells whether a value is a disagreement entry
 * @param value the value
 * @returns whether it has exactly a non-empty `with` and `note`
 */
function isDisagreement(value: unknown): boolean {
  return isMapping(value) && Object.keys(value).length === 2 && isNonEmptyString(value.with) && isNonEmptyString(value.note);
}

/**
 * tells whether a value is a literature citation
 * @param value the value
 * @returns whether it has exactly a non-empty `ref` and `locator`
 */
function isCitation(value: unknown): boolean {
  return isMapping(value) && Object.keys(value).length === 2 && isNonEmptyString(value.ref) && isNonEmptyString(value.locator);
}

exitIfCommand(import.meta.main);
