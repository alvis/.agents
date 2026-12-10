import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { checkLedger, exitIfCommand, main } from "./claims-check.ts";

import type { Finding } from "./claims-check.ts";

type Fields = Readonly<Record<string, string>>;

const SCRIPT = resolve(import.meta.dirname, "claims-check.ts");

/** the proof, audit report, alignment note, control output and search program the ledgers below cite */
const NOTES: Fields = {
  "notes/audit.md": "No invalid step found.\n",
  "notes/proof.md": "Proof.\n",
  "notes/alignment.md": "The formal statement and the program say what the claim says.\n",
  "notes/control.md": "The search found the planted counterexample.\n",
  "checks/search.py": "print('search')\n",
};

/** a definition C-0001 and an assumption C-0002 that every small ledger below starts with */
const PRELUDE = `ledger: 1
claims:
  - {id: C-0001, revision: 1, kind: definition, statement: "Let f map [0, 1] to the reals."}
  - {id: C-0002, revision: 1, kind: assumption, statement: "f is bounded."}`;

const AUDIT = "{state: audited, at_revision: 1, method_family: algebraic, of: statement, blind: true, report: audit, evidence: [proof]}";
const SKETCH = "{state: sketched, at_revision: 1, method_family: algebraic, of: statement, evidence: []}";
const DERIVED = "{state: derived, at_revision: 1, method_family: algebraic, of: statement, evidence: [proof]}";
const SYMBOLIC = "{state: passed, at_revision: 1, tool: sympy, assumptions: [], evidence: []}";
const NUMERICAL =
  '{state: supported, at_revision: 1, method: "quadrature at three points", method_family: deterministic-numerics, config: {points: 3}, versions: {python: "3.13.6"}, tolerance: "relative error below 1e-10", observed: "within tolerance", certified: false, evidence: []}';
const STATISTICAL =
  '{state: supported, at_revision: 1, method: "10000 coupled paths", method_family: monte-carlo, config: {paths: 10000}, seeds: [7], versions: {python: "3.13.6"}, tolerance: "inside the 99% interval", observed: 0.25, uncertainty: {sampling: "normal 99% interval", bias: "not bounded"}, evidence: []}';
const FORMAL =
  '{state: proved, at_revision: 1, system: lean4, versions: {lean: "4.20.0"}, axioms: [propext, Classical.choice, Quot.sound], alignment_reviewed: true, alignment: alignment, of: statement, evidence: [proof]}';
/** a control run's output, cited by exhausted searches and certified numerics */
const CONTROLLED = "control: control, alignment_reviewed: true, alignment: alignment, evidence: [program]}";
const EXHAUSTED = '{state: exhausted, at_revision: 1, space: "every f on a 3-point grid", ' + CONTROLLED;
const CERTIFIED = NUMERICAL.replace("deterministic-numerics", "interval").replace("certified: false, evidence: []}", `certified: true, ${CONTROLLED}`);
const LITERATURE = '{state: cited, at_revision: 1, refs: [{ref: "a standard text", locator: "Theorem 2.1"}], of: statement, evidence: []}';
const PROOF_ENTRY = `{key: proof, path: notes/proof.md, sha256: "${sha256(NOTES["notes/proof.md"]!)}"}`;
const AUDIT_ENTRY = `{key: audit, path: notes/audit.md, sha256: "${sha256(NOTES["notes/audit.md"]!)}"}`;
const ALIGNMENT_ENTRY = `{key: alignment, path: notes/alignment.md, sha256: "${sha256(NOTES["notes/alignment.md"]!)}"}`;
const CONTROL_ENTRY = `{key: control, path: notes/control.md, sha256: "${sha256(NOTES["notes/control.md"]!)}"}`;
const PROGRAM_ENTRY = `{key: program, path: checks/search.py, sha256: "${sha256(NOTES["checks/search.py"]!)}"}`;
const EVIDENCE = `[${PROOF_ENTRY}, ${AUDIT_ENTRY}, ${ALIGNMENT_ENTRY}, ${CONTROL_ENTRY}, ${PROGRAM_ENTRY}]`;

/** C-0003, labelled true on a blind audit */
const PROVED: Fields = {
  id: "C-0003",
  revision: "1",
  kind: "theorem",
  statement: '"f is bounded by 1."',
  label: "true",
  verification: `{analytic: ${AUDIT}}`,
  evidence: EVIDENCE,
};

/** C-0003, undetermined with its gap named */
const OPEN: Fields = {
  id: "C-0003",
  revision: "1",
  kind: "conjecture",
  statement: '"f has a fixed point."',
  label: "undetermined",
  open: '["A contraction estimate would decide it."]',
};

/** C-0004 labelled false, refuted by the true counterexample C-0005 */
const REFUTED: Fields = { ...OPEN, id: "C-0004", statement: '"f is constant."', label: "false" };
const REFUTER: Fields = {
  ...PROVED,
  id: "C-0005",
  kind: "counterexample",
  statement: '"f(x) = x is bounded and not constant."',
  refutes: '"C-0004@1"',
};

/** the files the complete example cites; the scripts, the audited proofs, and the audit report are hashed into the ledger */
const EXAMPLE_FILES: Fields = {
  "notes/ou-stationary.md": "Stationary law.\n",
  "notes/ou-explicit-solution.md": "Explicit solution.\n",
  "notes/audit.md": "No invalid step found.\n",
  "notes/ito-gaussian.md": "Ito integrals.\n",
  "notes/euler-limit.md": "Euler limit.\n",
  "checks/ou_check.py": "print('ou')\n",
  "checks/euler_bias.py": "print('euler')\n",
};

/** the complete valid example, keyed by claim id, with hashes of the files above */
const EXAMPLE_CLAIMS: Fields = {
  "C-0001": `  - id: C-0001
    revision: 1
    kind: definition
    statement: "X solves dX_t = -k X_t dt + s dW_t, with X_0 independent of the Brownian motion W."
    domain: {k: "real", s: "real"}
`,
  "C-0002": `  - id: C-0002
    revision: 1
    kind: assumption
    statement: "k > 0 and s > 0."
    domain: {k: "k > 0", s: "s > 0"}
`,
  "C-0003": `  - id: C-0003
    revision: 1
    kind: theorem
    statement: "Under C-0002, the process of C-0001 has exactly one stationary law, N(0, s^2/(2k))."
    domain: {k: "k > 0", s: "s > 0"}
    assumes: ["C-0002@1"]
    depends_on: ["C-0001@1"]
    label: true
    verification:
      analytic:
        state: audited
        at_revision: 1
        method_family: generator-equation
        of: statement
        blind: true
        report: audit
        evidence: [proof]
      independent:
        state: agrees
        at_revision: 1
        check_family: pathwise
        evidence: [crosscheck]
      special_cases:
        state: passed
        at_revision: 1
        cases:
          - "s = 0 gives variance 0"
          - "k -> infinity gives variance -> 0"
          - "s^2/k has the units of x^2"
        evidence: []
      statistical:
        state: supported
        at_revision: 1
        method: "Euler–Maruyama from X_0 = 0 to T = 20 at dt 0.01 and 0.005 on coupled paths; variance extrapolated by Richardson"
        method_family: monte-carlo
        config: {k: 2, s: 1, x0: 0, T: 20, dt: [0.01, 0.005], paths: 100000}
        seeds: [20261209]
        versions: {python: "3.13.6", numpy: "2.5.5"}
        tolerance: "the claimed 0.25 lies inside the 99% interval"
        observed: "V(0.01) 0.25197, V(0.005) 0.25071, extrapolated 0.24944 with 99% half-width 0.00287"
        uncertainty:
          sampling: "normal-approximation 99% interval from the per-path standard error 0.00111 of the extrapolated estimator"
          bias: "Richardson extrapolation removes the first-order step bias; the remaining second-order bias and the truncation at T = 20 are not bounded"
        evidence: [ou-check]
    evidence:
      - {key: proof, path: "notes/ou-stationary.md", sha256: "${sha256(EXAMPLE_FILES["notes/ou-stationary.md"]!)}"}
      - {key: crosscheck, path: "notes/ou-explicit-solution.md"}
      - {key: audit, path: "notes/audit.md", sha256: "${sha256(EXAMPLE_FILES["notes/audit.md"]!)}"}
      - {key: ou-check, path: "checks/ou_check.py", sha256: "${sha256(EXAMPLE_FILES["checks/ou_check.py"]!)}"}
`,
  "C-0004": `  - id: C-0004
    revision: 1
    kind: conjecture
    statement: "For every adapted H with E of the integral of H_t^2 over [0, 1] finite, the Itô integral of H dW over [0, 1] is Gaussian."
    label: false
    verification:
      counterexample_search:
        state: found
        at_revision: 1
        space: "H = W, H = sign(W), H = 1{W > 0}"
        witness: "C-0005@1"
        evidence: []
`,
  "C-0005": `  - id: C-0005
    revision: 1
    kind: counterexample
    statement: "With H = W, the Itô integral of W dW over [0, 1] equals (W_1^2 - 1)/2, which is at least -1/2 almost surely and has variance 1/2, so it is not Gaussian."
    refutes: "C-0004@1"
    label: true
    verification:
      analytic:
        state: audited
        at_revision: 1
        method_family: pathwise
        of: statement
        blind: true
        report: audit
        evidence: [proof-ce]
    evidence:
      - {key: proof-ce, path: "notes/ito-gaussian.md", sha256: "${sha256(EXAMPLE_FILES["notes/ito-gaussian.md"]!)}"}
      - {key: audit, path: "notes/audit.md", sha256: "${sha256(EXAMPLE_FILES["notes/audit.md"]!)}"}
`,
  "C-0006": `  - id: C-0006
    revision: 1
    kind: numerical_result
    statement: "For C-0001 with k = 2, s = 1 and sampling spacing 0.25, the Euler-regression drift estimator (1 - b)/0.25, where b is the lag-one least-squares slope over 4000 exact-transition steps started from the stationary law, has a mean within 0.011 of (1 - e^{-0.5})/0.25 = 1.5739 and more than 0.4 below k = 2."
    assumes: ["C-0002@1"]
    depends_on: ["C-0001@1", "C-0003@1"]
    label: undetermined
    verification:
      statistical:
        state: supported
        at_revision: 1
        method: "200 replications of 4000 exact-transition steps started from the stationary law"
        method_family: monte-carlo
        config: {k: 2, s: 1, spacing: 0.25, steps: 4000, replications: 200}
        seeds: [20261209]
        versions: {python: "3.13.6", numpy: "2.5.5"}
        tolerance: "the limit 1.5739 lies within the mean plus or minus 3 standard errors"
        observed: "Euler-regression mean 1.5753; exact-log mean 2.0032"
        uncertainty:
          sampling: "standard error of the mean across replications: 0.0036 (Euler regression), 0.0060 (exact log)"
          bias: "none from discretisation, since the transitions are exact; the finite-sample bias of the 4000-step regression is not bounded"
        evidence: [euler-check]
    evidence:
      - {key: euler-check, path: "checks/euler_bias.py", sha256: "${sha256(EXAMPLE_FILES["checks/euler_bias.py"]!)}"}
    open:
      - "Proving the limit via the ergodic theorem would allow the label true."
`,
  "C-0007": `  - id: C-0007
    revision: 1
    kind: theorem
    statement: "For deterministic measurable H with the integral of H_t^2 over [0, 1] finite, the Itô integral of H dW over [0, 1] is N(0, integral of H_t^2 over [0, 1])."
    repairs: "C-0004@1"
    label: true
    verification:
      analytic:
        state: audited
        at_revision: 1
        method_family: transform
        of: statement
        blind: true
        report: audit
        evidence: [proof-det]
    evidence:
      - {key: proof-det, path: "notes/ito-gaussian.md", sha256: "${sha256(EXAMPLE_FILES["notes/ito-gaussian.md"]!)}"}
      - {key: audit, path: "notes/audit.md", sha256: "${sha256(EXAMPLE_FILES["notes/audit.md"]!)}"}
`,
  "C-0008": `  - id: C-0008
    revision: 1
    kind: theorem
    statement: "Under C-0002 and given C-0009, the Euler-regression drift estimator converges almost surely to (1 - e^{-k d})/d."
    assumes: ["C-0002@1"]
    depends_on: ["C-0001@1"]
    conditions: ["C-0009@1"]
    label: conditional
    verification:
      analytic:
        state: audited
        at_revision: 1
        method_family: algebraic
        of: statement
        blind: true
        report: audit
        evidence: [proof-limit]
    evidence:
      - {key: proof-limit, path: "notes/euler-limit.md", sha256: "${sha256(EXAMPLE_FILES["notes/euler-limit.md"]!)}"}
      - {key: audit, path: "notes/audit.md", sha256: "${sha256(EXAMPLE_FILES["notes/audit.md"]!)}"}
`,
  "C-0009": `  - id: C-0009
    revision: 1
    kind: conjecture
    statement: "Under C-0002, the lag-one least-squares slope of the first n samples converges almost surely to e^{-k d}."
    assumes: ["C-0002@1"]
    depends_on: ["C-0001@1"]
    label: undetermined
    open:
      - "Needs an ergodic theorem for the sampled chain."
`,
};

/** the complete example with claims replaced, added, or (with an empty text) removed */
function example(changes: Fields = {}): string {
  const claims = Object.values({ ...EXAMPLE_CLAIMS, ...changes }).join("");

  return `# Ornstein–Uhlenbeck stationary law, Gaussianity of Itô integrals, and a discretisation bias.\nledger: 1\nclaims:\n${claims}`;
}

/**
 * hashes text the way the validator hashes evidence files
 * @param text file content
 * @returns lowercase hexadecimal SHA-256 digest
 */
function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * creates a work directory holding the given files, removed when the test finishes
 * @param files relative path to content
 * @returns the directory's absolute path
 */
function workspace(files: Fields): string {
  const root = mkdtempSync(join(tmpdir(), "claims-check-"));

  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }

  return root;
}

/**
 * checks a ledger saved as claims.yaml beside the given files
 * @param text ledger content
 * @param files further files, relative to the ledger
 * @returns `<claim> <rule>` for each finding, in output order
 */
function check(text: string, files: Fields = NOTES): string[] {
  const root = workspace({ ...files, "claims.yaml": text });

  return checkLedger(join(root, "claims.yaml")).map(({ claim, rule }) => `${claim} ${rule}`);
}

/**
 * renders claims after the prelude
 * @param claims each claim as field name to YAML value text
 * @returns ledger text
 */
function ledger(...claims: readonly Fields[]): string {
  const blocks = claims.map((fields) =>
    Object.entries(fields)
      .map(([key, value], index) => `${index === 0 ? "  - " : "    "}${key}: ${value}`)
      .join("\n"),
  );

  return `${[PRELUDE, ...blocks].join("\n")}\n`;
}

/**
 * renders a verification map
 * @param records dimension to record text
 * @returns flow-mapping text
 */
function records(records: Fields): string {
  return `{${Object.entries(records)
    .map(([dimension, record]) => `${dimension}: ${record}`)
    .join(", ")}}`;
}

/**
 * drops fields from a claim
 * @param fields the claim
 * @param keys fields to drop
 * @returns the claim without them
 */
function omit(fields: Fields, ...keys: readonly string[]): Fields {
  return Object.fromEntries(Object.entries(fields).filter(([key]) => !keys.includes(key)));
}

/**
 * runs main in-process with stdout and stderr captured
 * @param argv command arguments
 * @returns exit code and captured streams
 */
function run(argv: readonly string[]): { code: number; stdout: string; stderr: string } {
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const code = main(argv);

  return { code, stdout: stdout.mock.calls.map(([text]) => String(text)).join(""), stderr: stderr.mock.calls.map(([text]) => String(text)).join("") };
}

/**
 * checks a ledger saved as claims.yaml beside the given files, keeping each finding's message
 * @param text ledger content
 * @param files further files, relative to the ledger
 * @returns `<claim> <rule> <message>` for each finding, in output order
 */
function messages(text: string, files: Fields = NOTES): string[] {
  const root = workspace({ ...files, "claims.yaml": text });

  return checkLedger(join(root, "claims.yaml")).map(({ claim, rule, message }) => `${claim} ${rule} ${message}`);
}

/**
 * runs the command on a ledger at the default maths/claims.yaml inside a work directory
 * @param text ledger content
 * @param files further files, relative to the ledger
 * @returns the exit code and the printed lines, with the work directory removed from each path
 */
function report(text: string, files: Fields): { code: number; lines: string[] } {
  const root = workspace(Object.fromEntries(Object.entries({ ...files, "claims.yaml": text }).map(([path, content]) => [`maths/${path}`, content])));
  const { code, stdout } = run([join(root, "maths/claims.yaml")]);

  return { code, lines: stdout.replaceAll(`${root}/`, "").split("\n").filter((line) => line !== "") };
}

describe("fn:checkLedger", () => {
  describe("the complete example", () => {
    it("should accept the complete valid example", () => {
      expect(check(example(), EXAMPLE_FILES)).toEqual([]);
    });

    it("should accept a sealed confirmation whose segment matches its hash", () => {
      const sealed = `  - id: C-0010
    revision: 1
    kind: empirical_finding
    statement: "The threshold rule has positive skill on the series."
    label: undetermined
    verification:
      statistical:
        state: supported
        at_revision: 1
        sealed: true
        segment: holdout
        method: "frozen threshold rule from the trial log, run once on the final 20% of the series"
        method_family: empirical
        config: {trials: 20, criterion: "one-sided t > 1.645"}
        versions: {python: "3.13.6", numpy: "2.5.5"}
        tolerance: "one-sided t above 1.645, stated before the run"
        observed: "t = 2.1 on 1000 sealed observations"
        uncertainty: {sampling: "t from a standard error robust to serial dependence", bias: "none, since the rule is applied to the data as recorded"}
        evidence: []
    evidence:
      - {key: holdout, path: "data/sealed.csv", sha256: "${sha256("t,y\n")}"}
    open: ["A second sealed segment would make the finding more secure."]
`;

      expect(check(example({ "C-0010": sealed }), { ...EXAMPLE_FILES, "data/sealed.csv": "t,y\n" })).toEqual([]);
    });

    it("should warn, in claim order, when an assumption is revised upstream", () => {
      const revised = `  - id: C-0002
    revision: 2
    kind: assumption
    statement: "k > 0 and s >= 0."
    domain: {k: "k > 0", s: "s >= 0"}
`;

      expect(report(example({ "C-0002": revised }), EXAMPLE_FILES)).toEqual({
        code: 2,
        lines: [
          "maths/claims.yaml: C-0003 S1 assumes C-0002@1 but C-0002 is at revision 2; review C-0003 against the new revision, then update the pin",
          "maths/claims.yaml: C-0006 S1 assumes C-0002@1 but C-0002 is at revision 2; review C-0006 against the new revision, then update the pin",
          "maths/claims.yaml: C-0006 S2 depends_on C-0003, which is stale; review C-0003's warnings first",
          "maths/claims.yaml: C-0008 S1 assumes C-0002@1 but C-0002 is at revision 2; review C-0008 against the new revision, then update the pin",
          "maths/claims.yaml: C-0008 S2 conditions C-0009, which is stale; review C-0009's warnings first",
          "maths/claims.yaml: C-0009 S1 assumes C-0002@1 but C-0002 is at revision 2; review C-0009 against the new revision, then update the pin",
        ],
      });
    });

    it("should reject a true identity resting on uncertified floating point", () => {
      const identity = `  - id: C-0010
    revision: 1
    kind: identity
    statement: "For a > 0, the integral of e^{-ax} over [0, infinity) equals 1/a."
    domain: {a: "a > 0"}
    label: true
    verification:
      numerical:
        state: supported
        at_revision: 1
        method: "adaptive Gauss–Kronrod quadrature at a = 0.5, 1 and 2"
        method_family: deterministic-numerics
        config: {a: [0.5, 1, 2]}
        versions: {python: "3.13.6", scipy: "1.18.1"}
        tolerance: "relative error below 1e-10"
        observed: "within tolerance at all three points"
        certified: false
        evidence: []
`;

      expect(report(example({ "C-0010": identity }), EXAMPLE_FILES)).toEqual({
        code: 1,
        lines: [
          "maths/claims.yaml: C-0010 R19 label true needs proof-grade evidence at revision 1; add a current blind audit with its report, a formal proof in a system with listed axioms, or an exhausted search or certified computation with a control run; a formal proof, search or computation also needs a reviewer's alignment note; or relabel undetermined with open",
        ],
      });
    });

    it("should reject a cross-check from the primary record's family", () => {
      const crossChecked = EXAMPLE_CLAIMS["C-0006"]!.replace(
        "        evidence: [euler-check]\n",
        "        evidence: [euler-check]\n      independent:\n        state: agrees\n        at_revision: 1\n        check_family: monte-carlo\n        evidence: []\n",
      );

      expect(report(example({ "C-0006": crossChecked }), EXAMPLE_FILES)).toEqual({
        code: 1,
        lines: ["maths/claims.yaml: C-0006 R16 independent check_family monte-carlo matches the method_family of current statistical record; cross-check with a different family"],
      });
    });

    it("should reject a true claim that depends on an undetermined lemma", () => {
      const lemma = `  - id: C-0011
    revision: 1
    kind: conjecture
    statement: "The remainder R_n(x) satisfies |R_n(x)| <= C/n for all x in [0, 1], with C independent of n."
    label: undetermined
    open: ["A uniform bound on the third derivative would give C."]
  - id: C-0012
    revision: 1
    kind: theorem
    statement: "The scheme converges at rate 1/n uniformly on [0, 1]."
    depends_on: ["C-0011@1"]
    label: true
    verification:
      analytic: {state: audited, at_revision: 1, method_family: series-asymptotic, of: statement, blind: true, report: audit, evidence: [proof]}
    evidence:
      - {key: proof, path: "notes/rate.md", sha256: "${sha256("Rate.\n")}"}
      - {key: audit, path: "notes/audit.md", sha256: "${sha256(EXAMPLE_FILES["notes/audit.md"]!)}"}
`;

      expect(report(example({ "C-0011": lemma }), { ...EXAMPLE_FILES, "notes/rate.md": "Rate.\n" })).toEqual({
        code: 1,
        lines: [
          "maths/claims.yaml: C-0012 R25 label true but depends_on C-0011, which is labelled undetermined; move the ref to conditions and relabel C-0012 conditional, or settle C-0011 first",
        ],
      });
    });

    it("should reject a refuted statement labelled conditional with its repair written as free text", () => {
      const conditional = `  - id: C-0004
    revision: 1
    kind: conjecture
    statement: "For every adapted H with E of the integral of H_t^2 over [0, 1] finite, the Itô integral of H dW over [0, 1] is Gaussian."
    label: conditional
    conditions: ["H is deterministic"]
    verification:
      counterexample_search: {state: found, at_revision: 1, space: "H = W", witness: "C-0005@1", evidence: []}
`;

      expect(report(example({ "C-0004": conditional, "C-0007": "" }), EXAMPLE_FILES)).toEqual({
        code: 1,
        lines: [
          'maths/claims.yaml: C-0004 R7 conditions item "H is deterministic" does not match the ref pattern; write C-NNNN@revision, such as C-0002@1, or move the text into statement or open',
          "maths/claims.yaml: C-0004 R20 label conditional needs proof-grade evidence at revision 1 and at least one ref in conditions; a conditional claim has a complete proof from premises not yet settled",
          "maths/claims.yaml: C-0004 R23 refuted at its current revision by C-0005, so the label must be false; relabel it and write any correction as a new claim with repairs",
          "maths/claims.yaml: C-0004 R24 label conditional but counterexample_search is found; relabel false, because the counterexample refutes the statement as written, and write any correction as a new claim with repairs",
        ],
      });
    });
  });

  describe("R1 shape and portable subset", () => {
    it("should accept anchors, aliases, comments, quoted and block text that only look like banned constructs", () => {
      const text = `%YAML 1.2
---
# a comment naming !tag, <<: *x and key: key:
ledger: 1
claims:
  - id: C-0001
    revision: 1
    kind: definition
    statement: &shared "Let x != y and n! be given; #1: holds."
    domain:
      x: |
        any real
        x: again !not-a-tag
        <<: *not-a-merge
      y: >-
        a real
        y: folded
  - "id": C-0002
    'revision': 1
    kind: assumption
    statement: 'it''s bounded: !yes'   # trailing comment with key: key:
    domain: {x: "a, b: c", y: 'd', z: *shared}
    open: [a, 'b: !c', "c, d: e"]
  - id: C-0003
    revision: 1
    kind: definition
    statement: "a quoted statement
      continued: !here
      and again: *here"
    domain:
      x: a plain value
        continued ! here
      y: *shared
      z: &other 'single
        continued: !here'
  - id: C-0004
    revision: 1
    kind: definition
    statement: *shared
    domain: {x: real,
      y: real, z: &q real}
  -
    id: C-0005
    revision: 1
    kind: definition
    statement: x
    domain: {x: real, 'y': real, "z":real}
...
`;

      expect(check(text)).toEqual([]);
    });

    it("should accept a key repeated across the separate single-pair mappings of a flow sequence", () => {
      const numerical = NUMERICAL.replace("config: {points: 3}", "config: {grid: [h: 0.1, h: 0.05]}");

      expect(check(ledger({ ...OPEN, verification: records({ numerical }) }))).toEqual([]);
    });

    it.each([
      ["a missing file", undefined],
      ["text that does not parse", "ledger: [1\n"],
      ["an empty file", ""],
      ["a scalar document", "just text\n"],
      ["a top-level list", "- 1\n"],
      ["several documents", `${PRELUDE}\n---\nledger: 1\n`],
      ["a ledger version other than 1", PRELUDE.replace("ledger: 1", "ledger: 2")],
      ["a quoted ledger version", PRELUDE.replace("ledger: 1", 'ledger: "1"')],
      ["no claims", "ledger: 1\n"],
      ["an empty claims list", "ledger: 1\nclaims: []\n"],
      ["a claim that is not a mapping", "ledger: 1\nclaims: [C-0001]\n"],
      ["a tag on a block value", `${PRELUDE}\n  - id: C-0003\n    revision: !!int 1\n    kind: definition\n    statement: x\n`],
      ["a tag inside a flow mapping", `${PRELUDE}\n  - {id: C-0003, revision: 1, kind: definition, statement: !custom x}\n`],
      ["a tag after an anchor", `${PRELUDE}\n  - {id: C-0003, revision: 1, kind: definition, statement: &a !custom x}\n`],
      ["a merge key in a block mapping", "ledger: 1\nbase: &base {revision: 1, kind: definition}\nclaims:\n  - <<: *base\n    id: C-0001\n    statement: x\n"],
      ["a merge key in a flow mapping", "ledger: 1\nbase: &base {revision: 1, kind: definition}\nclaims:\n  - {<<: *base, id: C-0001, statement: x}\n"],
      ["a repeated key", ledger(OPEN).replace("    label: undetermined\n", "    label: true\n    label: undetermined\n")],
      ["a repeated quoted key", ledger(OPEN).replace("    label: undetermined\n", '    "label": true\n    label: undetermined\n')],
      ["a repeated nested key", `${PRELUDE}\n  - id: C-0003\n    revision: 1\n    kind: definition\n    statement: x\n    domain:\n      x: real\n      x: integer\n`],
      ["a repeated key behind an anchor", ledger(OPEN).replace("    label: undetermined\n", "    label: true\n    &a label: undetermined\n")],
      ["a repeated key in a flow mapping", `${PRELUDE}\n  - {id: C-0003, revision: 1, kind: definition, kind: definition, statement: x}\n`],
      ["a repeated quoted key in a flow mapping", `${PRELUDE}\n  - {id: C-0003, revision: 1, "kind":definition, 'kind': definition, statement: x}\n`],
      ["an escaped key in a flow mapping", `${PRELUDE}\n  - {id: C-0003, revision: 1, kind: definition, "statem\\x65nt": x}\n`],
      ["an alias as a block key", `${PRELUDE}\n  - id: C-0003\n    revision: 1\n    kind: &k definition\n    statement: x\n    domain:\n      *k : real\n`],
      ["an alias as a flow key", `${PRELUDE}\n  - id: C-0003\n    revision: 1\n    kind: &k definition\n    statement: x\n    domain: {*k : real}\n`],
      ["an explicit key", `${PRELUDE}\n  - id: C-0003\n    ? revision\n    : 1\n    kind: definition\n    statement: x\n`],
      ["an explicit key in a flow mapping", `${PRELUDE}\n  - {id: C-0003, ? revision: 1, kind: definition, statement: x}\n`],
      ["an escaped key", ledger(OPEN).replace("    label: undetermined\n", '    "lab\\x65l": undetermined\n')],
    ])("should reject %s", (_, text) => {
      const root = workspace(text === undefined ? {} : { "claims.yaml": text });

      expect(checkLedger(join(root, "claims.yaml")).map(({ claim, rule }) => `${claim} ${rule}`)).toEqual(["- R1"]);
    });

    it("should report every banned construct before stopping", () => {
      const text = `${PRELUDE}\n  - id: C-0003\n    revision: !!int 1\n    kind: definition\n    kind: definition\n    statement: x\n`;

      expect(check(text)).toEqual(["- R1", "- R1"]);
    });
  });

  describe("R2 fields and types", () => {
    it("should accept every optional field with its stated type", () => {
      const full = {
        ...OPEN,
        domain: '{x: "x in [0, 1]"}',
        assumes: '["C-0002@1"]',
        depends_on: '["C-0001@1"]',
        verification: "{}",
        evidence: "[{key: proof, path: notes/proof.md, sha256: " + `"${sha256(NOTES["notes/proof.md"]!)}"}]`,
        disagreements: '[{with: "a referee", note: "step 3"}]',
      };

      expect(check(ledger(full))).toEqual([]);
    });

    it.each([
      ["an unknown claim field", { ...OPEN, subject: "fixed points" }],
      ["a domain constraint that is not a string", { ...OPEN, domain: "{x: 1}" }],
      ["a domain that is not a map", { ...OPEN, domain: "[x]" }],
      ["assumes that is not a list", { ...OPEN, assumes: '"C-0002@1"' }],
      ["depends_on with a non-string item", { ...OPEN, depends_on: "[1]" }],
      ["repairs that is not a string", { ...OPEN, repairs: '["C-0001@1"]' }],
      ["a label outside the four values", { ...OPEN, label: "maybe" }],
      ["verification that is not a map", { ...OPEN, verification: "[analytic]" }],
      ["evidence that is not a list", { ...OPEN, evidence: "{key: proof}" }],
      ["an evidence item with an unknown field", { ...OPEN, evidence: "[{key: proof, path: notes/proof.md, note: x}]" }],
      ["an evidence item without a key", { ...OPEN, evidence: "[{path: notes/proof.md}]" }],
      ["an evidence path that is absolute", { ...OPEN, evidence: "[{key: proof, path: /notes/proof.md}]" }],
      ["an evidence sha256 that is not a string", { ...OPEN, evidence: "[{key: proof, path: notes/proof.md, sha256: 12}]" }],
      ["a disagreement without a note", { ...OPEN, disagreements: '[{with: "a referee"}]' }],
      ["a disagreement that is not a map", { ...OPEN, disagreements: '["a referee"]' }],
      ["an empty open item", { ...OPEN, open: '[""]' }],
    ])("should reject %s", (_, claim) => {
      expect(check(ledger(claim))).toEqual(["C-0003 R2"]);
    });

    it("should reject an unknown top-level key", () => {
      expect(check(`${ledger(OPEN)}subject: fixed points\n`)).toEqual(["- R2"]);
    });

    it("should name a bad evidence item and keep the other items", () => {
      const evidence = `[${PROOF_ENTRY}, ${AUDIT_ENTRY}, {key: extra, path: /notes/extra.md}]`;

      expect(messages(ledger({ ...PROVED, evidence }))).toEqual([expect.stringMatching(/^C-0003 R2 evidence item 3 \(key extra\) /)]);
    });

    it("should reject an unreadable ledger", () => {
      const root = workspace({ "claims.yaml": ledger(OPEN) });

      chmodSync(join(root, "claims.yaml"), 0o000);

      expect(run([join(root, "claims.yaml")])).toEqual({ code: 1, stdout: expect.stringMatching(/: - R1 cannot read the ledger/), stderr: "" });
    });
  });

  describe("R3 identity", () => {
    it("should accept an id with more than four digits", () => {
      expect(check(ledger({ ...OPEN, id: "C-12345" }))).toEqual([]);
    });

    it.each([
      ["a missing id", omit(OPEN, "id"), "- R3"],
      ["a short id", { ...OPEN, id: "C-12" }, "C-12 R3"],
    ])("should reject %s", (_, claim, expected) => {
      expect(check(ledger(claim))).toEqual([expected]);
    });

    it("should reject an id used twice", () => {
      expect(check(ledger(OPEN, OPEN))).toEqual(["C-0003 R3"]);
    });
  });

  describe("R4 revision", () => {
    it("should accept a revision above 1 with records made at it", () => {
      expect(check(ledger({ ...OPEN, revision: "3", verification: records({ symbolic: SYMBOLIC.replace("at_revision: 1", "at_revision: 3") }) }))).toEqual([]);
    });

    it.each([
      ["zero", "0"],
      ["a string", '"1"'],
      ["a fraction", "1.5"],
    ])("should reject a revision that is %s", (_, revision) => {
      expect(check(ledger({ ...OPEN, revision }))).toEqual(["C-0003 R4"]);
    });

    it("should reject a missing revision and count no record as current", () => {
      expect(check(ledger(omit(PROVED, "revision")))).toEqual(["C-0003 R4", "C-0003 R19"]);
    });
  });

  describe("R5 kind", () => {
    it("should accept every labelled kind", () => {
      const kinds = ["conjecture", "theorem", "identity", "approximation", "algorithm", "estimator", "numerical_result", "empirical_finding"];

      expect(check(ledger(...kinds.map((kind, index) => ({ ...OPEN, id: `C-00${10 + index}`, kind }))))).toEqual([]);
    });

    it("should reject a kind outside the eleven", () => {
      expect(check(ledger({ ...OPEN, kind: "lemma" }))).toEqual(["C-0003 R5"]);
    });
  });

  describe("R6 statement", () => {
    it("should accept a statement with surrounding space", () => {
      expect(check(ledger({ ...OPEN, statement: '"  f has a fixed point.  "' }))).toEqual([]);
    });

    it.each([
      ["blank", { ...OPEN, statement: '"   "' }],
      ["missing", omit(OPEN, "statement")],
    ])("should reject a statement that is %s", (_, claim) => {
      expect(check(ledger(claim))).toEqual(["C-0003 R6"]);
    });
  });

  describe("R7 references resolve", () => {
    it("should accept refs to existing claims at existing revisions", () => {
      expect(check(ledger({ ...OPEN, assumes: '["C-0002@1"]', depends_on: '["C-0001@1"]' }))).toEqual([]);
    });

    it.each([
      ["a ref without a pin", { ...OPEN, depends_on: '["C-0001"]' }],
      ["a ref to no claim", { ...OPEN, depends_on: '["C-0099@1"]' }],
      ["a ref to the claim itself", { ...OPEN, depends_on: '["C-0003@1"]' }],
      ["a pin beyond the current revision", { ...OPEN, depends_on: '["C-0001@2"]' }],
      ["assumes naming a definition", { ...OPEN, assumes: '["C-0001@1"]' }],
      ["a malformed witness", { ...OPEN, verification: records({ counterexample_search: '{state: found, at_revision: 1, space: "x", witness: "C-5", evidence: []}' }) }],
    ])("should reject %s", (_, claim) => {
      expect(check(ledger(claim))).toEqual(["C-0003 R7"]);
    });

    it("should reject assumes naming a claim whose kind is invalid", () => {
      expect(check(ledger({ ...OPEN, id: "C-0004", kind: "lemma" }, { ...OPEN, assumes: '["C-0004@1"]' }))).toEqual(["C-0004 R5", "C-0003 R7"]);
    });
  });

  describe("R8 acyclic", () => {
    it("should accept a chain of support", () => {
      expect(check(ledger(OPEN, { ...OPEN, id: "C-0004", depends_on: '["C-0003@1"]' }))).toEqual([]);
    });

    it("should report a two-claim cycle once", () => {
      expect(check(ledger({ ...OPEN, depends_on: '["C-0004@1"]' }, { ...OPEN, id: "C-0004", assumes: "[]", conditions: '["C-0003@1"]', label: "conditional", verification: `{analytic: ${AUDIT}}`, evidence: EVIDENCE }))).toEqual(["C-0003 R8"]);
    });

    it("should report a longer cycle once, on its first claim", () => {
      const cycle = ledger({ ...OPEN, id: "C-0005", depends_on: '["C-0003@1"]' }, { ...OPEN, depends_on: '["C-0004@1", "C-0001@1"]' }, { ...OPEN, id: "C-0004", depends_on: '["C-0005@1"]' });

      expect(check(cycle)).toEqual(["C-0005 R8"]);
    });
  });

  describe("R9 label presence", () => {
    it("should accept an assumption without a label", () => {
      expect(check(ledger({ ...omit(OPEN, "label", "open"), kind: "assumption" }))).toEqual([]);
    });

    it.each([
      ["a labelled definition", { ...OPEN, kind: "definition" }],
      ["an unlabelled theorem", omit({ ...OPEN, kind: "theorem" }, "label")],
    ])("should reject %s", (_, claim) => {
      expect(check(ledger(claim))).toEqual(["C-0003 R9"]);
    });
  });

  describe("R10 counterexample link", () => {
    it("should accept a counterexample that refutes a labelled claim", () => {
      expect(check(ledger({ ...OPEN, kind: "counterexample", refutes: '"C-0004@1"' }, { ...OPEN, id: "C-0004" }))).toEqual([]);
    });

    it.each([
      ["a counterexample without refutes", { ...OPEN, kind: "counterexample" }],
      ["refutes on another kind", { ...OPEN, refutes: '"C-0004@1"' }],
      ["a counterexample refuting a definition", { ...OPEN, kind: "counterexample", refutes: '"C-0001@1"' }],
    ])("should reject %s", (_, claim) => {
      expect(check(ledger(claim, { ...OPEN, id: "C-0004" }))).toEqual(["C-0003 R10"]);
    });
  });

  describe("R11 conditions", () => {
    it("should accept premises that are undetermined or conditional", () => {
      const premise = { ...OPEN, id: "C-0004", label: "conditional", conditions: '["C-0005@1"]', verification: `{analytic: ${AUDIT}}`, evidence: EVIDENCE };

      expect(check(ledger({ ...premise, id: "C-0003", conditions: '["C-0004@1", "C-0005@1"]' }, premise, { ...OPEN, id: "C-0005" }))).toEqual([]);
    });

    it("should reject conditions on a claim that is not conditional", () => {
      expect(check(ledger({ ...OPEN, conditions: '["C-0004@1"]' }, { ...OPEN, id: "C-0004" }))).toEqual(["C-0003 R11"]);
    });

    it("should reject a conditional claim without conditions", () => {
      expect(check(ledger({ ...PROVED, label: "conditional" }))).toEqual(["C-0003 R11", "C-0003 R20"]);
    });

    it.each([
      ["labelled true", { ...PROVED, id: "C-0004" }, "conditions C-0004 is labelled true; move it to depends_on and relabel C-0003 true if no condition remains"],
      [
        "labelled false",
        { ...PROVED, id: "C-0004", label: "false", verification: `{analytic: ${AUDIT.replace("of: statement", "of: negation")}}` },
        "conditions C-0004 is labelled false; C-0003 is vacuous on a refuted premise, so remove it and rework the claim",
      ],
      ["without a label", { ...omit(OPEN, "label", "open"), id: "C-0004", kind: "definition" }, "conditions C-0004 is unlabelled; move it to depends_on"],
    ])("should reject a premise %s with its remedy", (_, premise, message) => {
      expect(messages(ledger({ ...PROVED, label: "conditional", conditions: '["C-0004@1"]' }, premise))).toEqual([`C-0003 R11 ${message}`]);
    });

    it("should reject an assumption listed as a premise with its remedy", () => {
      expect(messages(ledger({ ...PROVED, label: "conditional", conditions: '["C-0002@1", "C-0004@1"]' }, { ...OPEN, id: "C-0004" }))).toEqual([
        "C-0003 R11 conditions C-0002 is an assumption; move it to assumes",
      ]);
    });
  });

  describe("R12 repair link", () => {
    it("should accept a repair that changes a refuted statement", () => {
      expect(check(ledger({ ...PROVED, repairs: '"C-0004@1"' }, REFUTED, REFUTER))).toEqual([]);
    });

    it.each([
      ["a repair by an unlabelled kind", { ...omit(OPEN, "label", "open"), kind: "definition", repairs: '"C-0004@1"' }, [REFUTED, REFUTER]],
      ["a repair of a claim that is not false", { ...PROVED, repairs: '"C-0004@1"' }, [{ ...OPEN, id: "C-0004" }]],
      ["a repair that keeps the statement", { ...PROVED, statement: '"f   is constant. "', repairs: '"C-0004@1"' }, [REFUTED, REFUTER]],
    ])("should reject %s", (_, claim, others) => {
      expect(check(ledger(claim, ...others))).toEqual(["C-0003 R12"]);
    });
  });

  describe("R13 records", () => {
    it("should accept a record of every dimension", () => {
      const all = records({
        analytic: SKETCH,
        independent: "{state: agrees, at_revision: 1, check_family: pathwise, evidence: []}",
        symbolic: SYMBOLIC,
        special_cases: '{state: passed, at_revision: 1, cases: ["f = 0"], evidence: []}',
        numerical: NUMERICAL,
        statistical: STATISTICAL,
        counterexample_search: '{state: none_found, at_revision: 1, space: "polynomials of degree 2", evidence: []}',
        formal: FORMAL.replace("state: proved", "state: statement_only"),
        literature: LITERATURE,
      });

      expect(check(ledger({ ...OPEN, verification: all, evidence: EVIDENCE }))).toEqual([]);
    });

    it.each([
      ["an unknown dimension", "{heuristic: {state: passed, at_revision: 1, evidence: []}}"],
      ["a record that is not a map", "{symbolic: passed}"],
      ["a state from another dimension", records({ symbolic: SYMBOLIC.replace("passed", "agrees") })],
      ["an at_revision beyond the claim's revision", records({ symbolic: SYMBOLIC.replace("at_revision: 1", "at_revision: 2") })],
      ["evidence that is not a list", records({ symbolic: SYMBOLIC.replace("evidence: []", "evidence: proof") })],
    ])("should reject %s", (_, verification) => {
      expect(check(ledger({ ...OPEN, verification }))).toEqual(["C-0003 R13"]);
    });
  });

  describe("R14 dimension fields", () => {
    it.each([
      ["an unknown record field", records({ symbolic: SYMBOLIC.replace("tool: sympy", "tool: sympy, note: x") })],
      ["a missing tool", records({ symbolic: SYMBOLIC.replace("tool: sympy, ", "") })],
      ["a family outside the list", records({ analytic: SKETCH, independent: "{state: agrees, at_revision: 1, check_family: guesswork, evidence: []}" })],
      ["an of outside statement and negation", records({ analytic: SKETCH.replace("of: statement", "of: conditioned") })],
      ["blind on a record that is not audited", records({ analytic: SKETCH.replace("evidence: []", "blind: true, evidence: []") })],
      ["an empty case list", records({ special_cases: "{state: passed, at_revision: 1, cases: [], evidence: []}" })],
      ["a segment on an unsealed record", records({ statistical: STATISTICAL.replace("evidence: []", "sealed: false, segment: proof, evidence: []") })],
      ["a witness on a search that found nothing", records({ counterexample_search: '{state: none_found, at_revision: 1, space: "x", witness: "C-0001@1", evidence: []}' })],
      ["formal versions that are empty", records({ formal: FORMAL.replace('{lean: "4.20.0"}', "{}") })],
      ["a citation without a locator", records({ literature: LITERATURE.replace('locator: "Theorem 2.1"', 'locator: ""') })],
      ["a citation with an unknown field", records({ literature: LITERATURE.replace('locator: "Theorem 2.1"', 'locator: "Theorem 2.1", page: 3') })],
      ["a citation that is not a map", records({ literature: LITERATURE.replace('[{ref: "a standard text", locator: "Theorem 2.1"}]', '["a standard text"]') })],
      ["a control on a search that is not exhausted", records({ counterexample_search: '{state: none_found, at_revision: 1, space: "x", control: proof, evidence: []}' })],
      ["an alignment review on uncertified numerics", records({ numerical: NUMERICAL.replace("evidence: []", "alignment_reviewed: false, evidence: []") })],
      ["a control that is not a key", records({ counterexample_search: EXHAUSTED.replace("control: control", "control: 3") })],
      ["an alignment review that is not a boolean", records({ counterexample_search: EXHAUSTED.replace("alignment_reviewed: true, alignment: alignment", "alignment_reviewed: yes") })],
      ["an alignment note without a review", records({ formal: FORMAL.replace("alignment_reviewed: true", "alignment_reviewed: false") })],
      ["an uncertainty without its bias bound", records({ statistical: STATISTICAL.replace(', bias: "not bounded"', "") })],
      ["an uncertainty with an empty bias bound", records({ statistical: STATISTICAL.replace('bias: "not bounded"', 'bias: ""') })],
      ["an uncertainty with an unknown field", records({ statistical: STATISTICAL.replace('bias: "not bounded"', 'bias: "not bounded", model: "normal"') })],
      ["an uncertainty given as one string", records({ statistical: STATISTICAL.replace(/uncertainty: \{[^}]*\}/, 'uncertainty: "normal 99% interval"') })],
    ])("should reject %s", (_, verification) => {
      expect(check(ledger({ ...OPEN, verification, evidence: EVIDENCE }))).toEqual(["C-0003 R14"]);
    });

    it("should reject an audit without blind and report", () => {
      expect(check(ledger({ ...OPEN, verification: records({ analytic: DERIVED.replace("derived", "audited") }), evidence: EVIDENCE }))).toEqual(["C-0003 R14", "C-0003 R14"]);
    });

    it("should reject a found search without a witness", () => {
      expect(check(ledger({ ...OPEN, verification: records({ counterexample_search: '{state: found, at_revision: 1, space: "x", evidence: []}' }) }))).toEqual(["C-0003 R14"]);
    });
  });

  describe("R15 computation record", () => {
    it("should accept a numerical record with no seeds and a statistical record with seeds", () => {
      expect(check(ledger({ ...OPEN, verification: records({ numerical: NUMERICAL, statistical: STATISTICAL }) }))).toEqual([]);
    });

    it.each([
      ["a missing method", records({ numerical: NUMERICAL.replace('method: "quadrature at three points", ', "") })],
      ["a missing method_family", records({ numerical: NUMERICAL.replace("method_family: deterministic-numerics, ", "") })],
      ["Monte Carlo without seeds", records({ statistical: STATISTICAL.replace("seeds: [7], ", "") })],
      ["seeds that are not integers", records({ statistical: STATISTICAL.replace("seeds: [7]", "seeds: [7.5]") })],
      ["a numerical record without certified", records({ numerical: NUMERICAL.replace(", certified: false", "") })],
      ["a sampling family under numerical", records({ numerical: NUMERICAL.replace("deterministic-numerics", "monte-carlo").replace("config", "seeds: [1], config") })],
      ["a sampling family under analytic", records({ analytic: SKETCH.replace("algebraic", "empirical") })],
      ["an observed value that parsed as null", records({ numerical: NUMERICAL.replace('observed: "within tolerance"', "observed: .inf") })],
      ["a version that is not a string", records({ numerical: NUMERICAL.replace('{python: "3.13.6"}', "{python: 3.13}") })],
    ])("should reject %s", (_, verification) => {
      expect(check(ledger({ ...OPEN, verification }))).toEqual(["C-0003 R15"]);
    });

    it("should reject certified numerics in floating point", () => {
      const float = CERTIFIED.replace("interval", "deterministic-numerics");

      expect(check(ledger({ ...PROVED, kind: "numerical_result", verification: records({ numerical: float }) }))).toEqual(["C-0003 R15"]);
    });
  });

  describe("R16 independence", () => {
    it("should accept a cross-check from a different family than every current primary", () => {
      expect(check(ledger({ ...OPEN, verification: records({ analytic: SKETCH, statistical: STATISTICAL, independent: "{state: agrees, at_revision: 1, check_family: pathwise, evidence: []}" }) }))).toEqual([]);
    });

    it("should reject a cross-check with no current primary record", () => {
      expect(check(ledger({ ...OPEN, revision: "2", verification: records({ analytic: SKETCH, independent: "{state: agrees, at_revision: 2, check_family: pathwise, evidence: []}" }) }))).toEqual(["C-0003 R16", "C-0003 S3"]);
    });

    it("should leave an out-of-date cross-check and its primary to S3", () => {
      const root = workspace({ "claims.yaml": ledger({ ...OPEN, revision: "2", verification: records({ analytic: SKETCH, independent: "{state: agrees, at_revision: 1, check_family: pathwise, evidence: []}" }) }) });
      const { code, stdout } = run([join(root, "claims.yaml")]);

      expect({ code, rules: stdout.split("\n").map((line) => line.split(" ").slice(1, 3).join(" ")) }).toEqual({ code: 2, rules: ["C-0003 S3", "C-0003 S3", ""] });
    });

    it("should reject a cross-check from the same family as a current primary", () => {
      expect(check(ledger({ ...OPEN, verification: records({ analytic: SKETCH, independent: "{state: agrees, at_revision: 1, check_family: algebraic, evidence: []}" }) }))).toEqual(["C-0003 R16"]);
    });
  });

  describe("R17 no placeholder proofs", () => {
    it("should accept a formal proof with no axioms", () => {
      expect(check(ledger({ ...OPEN, verification: records({ formal: FORMAL.replace(/axioms: \[[^\]]*\]/, "axioms: []") }), evidence: EVIDENCE }))).toEqual([]);
    });

    it("should reject a formal proof that lists the placeholder axiom", () => {
      expect(check(ledger({ ...OPEN, verification: records({ formal: FORMAL.replace("propext", "sorryAx") }), evidence: EVIDENCE }))).toEqual(["C-0003 R17"]);
    });
  });

  describe("R18 evidence", () => {
    it.each([
      ["a repeated evidence key", { ...PROVED, evidence: `[${PROOF_ENTRY}, {key: proof, path: notes/other.md}, ${AUDIT_ENTRY}]` }],
      ["a record citing no evidence entry", { ...PROVED, verification: `{analytic: ${AUDIT.replace("evidence: [proof]", "evidence: [sketch]")}}` }],
      ["a report naming no evidence entry", { ...PROVED, evidence: `[${PROOF_ENTRY}]` }],
      ["a malformed sha256", { ...PROVED, evidence: `[{key: proof, path: notes/proof.md, sha256: "ABC"}, ${AUDIT_ENTRY}]` }],
      ["a report also cited as evidence", { ...PROVED, verification: `{analytic: ${AUDIT.replace("evidence: [proof]", "evidence: [proof, audit]")}}` }],
      ["an audit citing no proof", { ...PROVED, verification: `{analytic: ${AUDIT.replace("evidence: [proof]", "evidence: []")}}` }],
      ["an audited proof without a sha256", { ...PROVED, evidence: `[{key: proof, path: notes/proof.md}, ${AUDIT_ENTRY}]` }],
      ["an audit report without a sha256", { ...PROVED, evidence: `[${PROOF_ENTRY}, {key: audit, path: notes/audit.md}]` }],
      ["a formal proof citing no source", { ...PROVED, verification: records({ formal: FORMAL.replace("evidence: [proof]", "evidence: []") }) }],
      ["a formal source without a sha256", { ...PROVED, verification: records({ formal: FORMAL }), evidence: `[{key: proof, path: notes/proof.md}, ${ALIGNMENT_ENTRY}]` }],
      ["a control naming no evidence entry", { ...PROVED, verification: records({ counterexample_search: EXHAUSTED }), evidence: `[${PROGRAM_ENTRY}, ${ALIGNMENT_ENTRY}]` }],
      ["a control that is the search program itself", { ...PROVED, verification: records({ counterexample_search: EXHAUSTED.replace("control: control", "control: program") }) }],
      ["a control in the same file as the program", { ...PROVED, verification: records({ counterexample_search: EXHAUSTED }), evidence: `[${PROGRAM_ENTRY}, ${PROGRAM_ENTRY.replace("key: program", "key: control")}, ${ALIGNMENT_ENTRY}]` }],
      ["an alignment note in the same file as the control", { ...PROVED, verification: records({ counterexample_search: EXHAUSTED }), evidence: `[${PROGRAM_ENTRY}, ${CONTROL_ENTRY}, ${CONTROL_ENTRY.replace("key: control", "key: alignment")}]` }],
      ["an alignment note in the same file as the formal source", { ...PROVED, verification: records({ formal: FORMAL }), evidence: `[${PROOF_ENTRY}, ${PROOF_ENTRY.replace("key: proof", "key: alignment")}]` }],
      ["a control without a sha256", { ...PROVED, verification: records({ counterexample_search: EXHAUSTED }), evidence: `[${PROGRAM_ENTRY}, {key: control, path: notes/control.md}, ${ALIGNMENT_ENTRY}]` }],
      ["a search program without a sha256", { ...PROVED, verification: records({ counterexample_search: EXHAUSTED }), evidence: `[{key: program, path: checks/search.py}, ${CONTROL_ENTRY}, ${ALIGNMENT_ENTRY}]` }],
      ["a report in the same file as the proof", { ...PROVED, evidence: `[${PROOF_ENTRY}, ${PROOF_ENTRY.replace("key: proof, path: notes", "key: audit, path: ./notes")}]` }],
          ])("should reject %s", (_, claim) => {
      expect(check(ledger(claim))).toEqual(["C-0003 R18"]);
    });

  });

  describe("R19 true needs proof-grade evidence", () => {
    it.each([
      ["a blind audit", PROVED],
      ["a blind audit listed after a record that grades nothing", { ...PROVED, verification: records({ symbolic: SYMBOLIC, analytic: AUDIT }) }],
      ["a reviewed formal proof on standard axioms", { ...PROVED, verification: records({ formal: FORMAL }) }],
      ["a controlled and reviewed exhausted search", { ...PROVED, verification: records({ counterexample_search: EXHAUSTED }) }],
      ["controlled and reviewed certified numerics on a numerical result", { ...PROVED, kind: "numerical_result", verification: records({ numerical: CERTIFIED }) }],
    ])("should accept %s", (_, claim) => {
      expect(check(ledger(claim))).toEqual([]);
    });

    it.each([
      ["an audit that is not blind", { ...PROVED, verification: `{analytic: ${AUDIT.replace("blind: true", "blind: false")}}` }],
      ["an audit of the negation", { ...PROVED, verification: `{analytic: ${AUDIT.replace("of: statement", "of: negation")}}` }],
      ["a formal proof whose alignment was not reviewed", { ...PROVED, verification: records({ formal: FORMAL.replace("alignment_reviewed: true", "alignment_reviewed: false") }) }],
      ["a formal proof on a non-standard axiom", { ...PROVED, verification: records({ formal: FORMAL.replace("propext", "funext_axiom") }) }],
      ["a formal proof in a system whose standard axioms are not listed", { ...PROVED, verification: records({ formal: FORMAL.replace("lean4", "isabelle").replace(/axioms: \[[^\]]*\]/, "axioms: []") }) }],
      ["a formal proof with no system", { ...PROVED, verification: records({ formal: FORMAL.replace("system: lean4, ", "") }) }],
      ["a citation without a derivation", { ...PROVED, verification: records({ literature: LITERATURE }) }],
      ["a citation whose derivation is not audited", { ...PROVED, verification: records({ literature: LITERATURE, analytic: DERIVED }) }],
      ["an exhausted search reviewed without a note", { ...PROVED, verification: records({ counterexample_search: EXHAUSTED.replace(", alignment: alignment", "") }) }],
      ["a formal proof reviewed without a note", { ...PROVED, verification: records({ formal: FORMAL.replace(", alignment: alignment", "") }) }],
      ["an exhausted search without a control", { ...PROVED, verification: records({ counterexample_search: EXHAUSTED.replace("control: control, ", "") }) }],
      ["an exhausted search whose program was not reviewed", { ...PROVED, verification: records({ counterexample_search: EXHAUSTED.replace("alignment_reviewed: true", "alignment_reviewed: false") }) }],
      ["certified numerics without a control", { ...PROVED, kind: "numerical_result", verification: records({ numerical: CERTIFIED.replace("control: control, ", "") }) }],
      ["certified numerics whose program was not reviewed", { ...PROVED, kind: "numerical_result", verification: records({ numerical: CERTIFIED.replace("alignment_reviewed: true, ", "") }) }],
      ["certified numerics on a theorem", { ...PROVED, verification: records({ numerical: CERTIFIED }) }],
      ["a derivation alone", { ...PROVED, verification: records({ analytic: DERIVED }) }],
    ])("should reject %s", (_, claim) => {
      expect(check(ledger(claim))).toContain("C-0003 R19");
    });

    it("should reject an audit made at an earlier revision", () => {
      expect(check(ledger({ ...PROVED, revision: "2" }))).toEqual(["C-0003 R19", "C-0003 S3"]);
    });
  });

  describe("R20 conditional is held to the same bar", () => {
    it("should reject a conditional claim without proof-grade evidence", () => {
      expect(check(ledger({ ...OPEN, label: "conditional", conditions: '["C-0004@1"]' }, { ...OPEN, id: "C-0004" }))).toEqual(["C-0003 R20"]);
    });

    it("should accept a conditional claim with a blind audit and an unsettled premise", () => {
      expect(check(ledger({ ...PROVED, label: "conditional", conditions: '["C-0004@1"]' }, { ...OPEN, id: "C-0004" }))).toEqual([]);
    });
  });

  describe("R21 false needs a refutation", () => {
    it.each([
      ["a true counterexample", [REFUTED, REFUTER]],
      ["a blind audit of the negation", [{ ...PROVED, label: "false", verification: `{analytic: ${AUDIT.replace("of: statement", "of: negation")}}` }]],
      ["a reviewed formal proof of the negation", [{ ...PROVED, label: "false", verification: records({ formal: FORMAL.replace("of: statement", "of: negation") }) }]],
    ])("should accept a false label backed by %s", (_, claims) => {
      expect(check(ledger(...claims))).toEqual([]);
    });

    it("should reject a false label without a refutation", () => {
      expect(check(ledger({ ...OPEN, label: "false" }))).toEqual(["C-0003 R21"]);
    });

    it("should reject a false label whose counterexample targets an earlier revision", () => {
      expect(check(ledger({ ...REFUTED, revision: "2" }, REFUTER))).toEqual(["C-0004 R21", "C-0005 S1"]);
    });

    it("should not count an exhausted search towards a refutation", () => {
      expect(check(ledger({ ...OPEN, label: "false", verification: records({ counterexample_search: EXHAUSTED }), evidence: EVIDENCE }))).toEqual(["C-0003 R21"]);
    });
  });

  describe("R22 witness", () => {
    const search = (witness: string): string => records({ counterexample_search: `{state: found, at_revision: 1, space: "x", witness: "${witness}", evidence: []}` });

    it("should accept a witness that refutes this claim", () => {
      expect(check(ledger({ ...REFUTED, verification: search("C-0005@1") }, REFUTER))).toEqual([]);
    });

    it.each([
      ["a witness that is not a counterexample", { ...OPEN, id: "C-0005" }],
      ["a witness that refutes another claim", { ...REFUTER, refutes: '"C-0003@1"' }],
    ])("should reject %s", (_, witness) => {
      expect(check(ledger({ ...REFUTED, verification: search("C-0005@1") }, witness, { ...OPEN, label: "false", kind: "theorem", verification: `{analytic: ${AUDIT.replace("of: statement", "of: negation")}}`, evidence: EVIDENCE }))).toContain("C-0004 R22");
    });
  });

  describe("R23 a current refutation forces false", () => {
    it("should reject a refuted claim that is not labelled false", () => {
      expect(check(ledger({ ...REFUTED, label: "undetermined" }, REFUTER))).toEqual(["C-0004 R23"]);
    });

    it("should leave a claim revised since its refutation to the stale pin", () => {
      expect(check(ledger({ ...REFUTED, label: "undetermined", revision: "2" }, REFUTER))).toEqual(["C-0005 S1"]);
    });
  });

  describe("R24 no live contradiction", () => {
    const disagrees = "{state: disagrees, at_revision: 1, check_family: pathwise, evidence: []}";
    const disagreements = '[{with: "a second derivation", note: "they diverge at step 4"}]';

    it("should accept a disagreement recorded on an undetermined claim", () => {
      expect(check(ledger({ ...OPEN, verification: records({ analytic: SKETCH, independent: disagrees }), disagreements }))).toEqual([]);
    });

    it("should accept a disagreement recorded on a definition, which takes no label", () => {
      expect(check(ledger({ ...omit(OPEN, "label", "open"), kind: "definition", verification: records({ analytic: SKETCH, independent: disagrees }), disagreements }))).toEqual([]);
    });

    it("should ask a definition with an unrecorded disagreement only for the record", () => {
      expect(messages(ledger({ ...omit(OPEN, "label", "open"), kind: "definition", verification: records({ analytic: SKETCH, independent: disagrees }) }))).toEqual([
        expect.stringMatching(/^C-0003 R24 independent is disagrees but disagreements is empty/),
      ]);
    });

    it("should tell a claim whose search found a counterexample to relabel false", () => {
      const found = "{state: found, at_revision: 1, space: x, witness: C-0004@1, evidence: []}";

      expect(messages(ledger({ ...PROVED, verification: records({ analytic: AUDIT, counterexample_search: found }) }, { ...REFUTER, id: "C-0004", refutes: '"C-0003@1"' }))).toContainEqual(
        expect.stringMatching(/^C-0003 R24 label true but counterexample_search is found; relabel false/),
      );
    });

    it.each([
      ["a failed check on a true claim", { ...PROVED, verification: records({ analytic: AUDIT, symbolic: SYMBOLIC.replace("passed", "failed") }) }, ["C-0003 R24"]],
      ["a contradicted computation on a conditional claim", { ...PROVED, label: "conditional", conditions: '["C-0004@1"]', verification: records({ analytic: AUDIT, numerical: NUMERICAL.replace("supported", "contradicted") }) }, ["C-0003 R24"]],
      ["a disagreement on a true claim", { ...PROVED, verification: records({ analytic: AUDIT, independent: disagrees }), disagreements }, ["C-0003 R24"]],
      ["a disagreement without a record of it", { ...OPEN, verification: records({ analytic: SKETCH, independent: disagrees }) }, ["C-0003 R24"]],
      ["a disagreement on a false claim", { ...PROVED, label: "false", verification: records({ analytic: AUDIT.replace("of: statement", "of: negation"), independent: disagrees }), disagreements }, ["C-0003 R24"]],
    ])("should reject %s", (_, claim, expected) => {
      expect(check(ledger(claim, { ...OPEN, id: "C-0004" }))).toEqual(expected);
    });
  });

  describe("R25 support is no stronger than what it rests on", () => {
    it("should accept a true claim resting on true claims and definitions", () => {
      expect(check(ledger({ ...PROVED, id: "C-0004", assumes: '["C-0002@1"]', depends_on: '["C-0001@1", "C-0003@1"]' }, PROVED))).toEqual([]);
    });

    it("should reject a true claim resting on a claim with no label", () => {
      expect(check(ledger({ ...PROVED, depends_on: '["C-0004@1"]' }, omit({ ...OPEN, id: "C-0004", kind: "theorem" }, "label")))).toEqual(["C-0003 R25", "C-0004 R9"]);
    });

    it("should reject a conditional claim resting on a false claim", () => {
      expect(check(ledger({ ...PROVED, label: "conditional", conditions: '["C-0006@1"]', depends_on: '["C-0004@1"]' }, REFUTED, REFUTER, { ...OPEN, id: "C-0006" }))).toEqual(["C-0003 R25"]);
    });
  });

  describe("R26 undetermined names its gap", () => {
    it.each([
      ["missing", omit(OPEN, "open")],
      ["empty", { ...OPEN, open: "[]" }],
    ])("should reject an open list that is %s", (_, claim) => {
      expect(check(ledger(claim))).toEqual(["C-0003 R26"]);
    });
  });

  describe("R27 sealed confirmation", () => {
    const data = "t,y\n1,2\n";
    const sealed = (config: string, entry: string): Fields => ({
      ...OPEN,
      kind: "empirical_finding",
      verification: records({ statistical: STATISTICAL.replace("monte-carlo", "empirical").replace("seeds: [7], ", "").replace("{paths: 10000}", config).replace("evidence: []", "sealed: true, segment: holdout, evidence: []") }),
      evidence: `[${entry}]`,
    });
    const entry = `{key: holdout, path: data/sealed.csv, sha256: "${sha256(data)}"}`;

    it("should accept a sealed record whose segment matches its hash", () => {
      expect(check(ledger(sealed("{trials: 3}", entry)), { "data/sealed.csv": data })).toEqual([]);
    });

    it.each([
      ["no trial count", "{paths: 10000}", entry, { "data/sealed.csv": data }],
      ["a trial count of zero", "{trials: 0}", entry, { "data/sealed.csv": data }],
      ["a segment without a hash", "{trials: 3}", "{key: holdout, path: data/sealed.csv}", { "data/sealed.csv": data }],
      ["a segment file that is missing", "{trials: 3}", entry, {}],
      ["a segment changed after the split", "{trials: 3}", entry, { "data/sealed.csv": `${data}3,4\n` }],
    ])("should reject %s", (_, config, evidence, files) => {
      expect(check(ledger(sealed(config, evidence)), files)).toEqual(["C-0003 R27"]);
    });

    it("should reject a segment file that cannot be read", () => {
      const root = workspace({ "claims.yaml": ledger(sealed("{trials: 3}", entry)), "data/sealed.csv": data });

      chmodSync(join(root, "data/sealed.csv"), 0o000);

      expect(checkLedger(join(root, "claims.yaml"))).toEqual([{ claim: "C-0003", rule: "R27", message: expect.stringContaining("missing or unreadable") }]);
    });

    it("should warn of a hashed evidence file that cannot be read", () => {
      const evidence = `[{key: data, path: data.csv, sha256: "${sha256(data)}"}]`;
      const root = workspace({ "claims.yaml": ledger({ ...OPEN, evidence }), "data.csv": data });

      chmodSync(join(root, "data.csv"), 0o000);

      expect(checkLedger(join(root, "claims.yaml"))).toEqual([{ claim: "C-0003", rule: "S4", message: expect.stringContaining("missing or unreadable") }]);
    });

    it.each([
      ["malformed", '{key: holdout, path: data/sealed.csv, sha256: "abc"}'],
      ["unresolved", "{key: other, path: data/sealed.csv}"],
    ])("should leave a %s segment to R18", (_, evidence) => {
      expect(check(ledger(sealed("{trials: 3}", evidence)), { "data/sealed.csv": data })).toEqual(["C-0003 R18"]);
    });
  });

  describe("R28 checked bytes", () => {
    it.each([
      ["an audited proof edited after its audit", { "notes/proof.md": "Proof.\nAn unaudited step.\n" }],
      ["an audit report rewritten after the audit", { "notes/audit.md": "Step 2 is invalid.\n" }],
    ])("should stop counting %s", (_, changes) => {
      expect(check(ledger(PROVED), { ...NOTES, ...changes })).toEqual(["C-0003 R19", "C-0003 R28"]);
    });

    it.each([
      ["a search program edited after its review", "checks/search.py"],
      ["a control output edited after its review", "notes/control.md"],
      ["an alignment note edited after its review", "notes/alignment.md"],
    ])("should stop counting %s", (_, path) => {
      const files = { ...NOTES, [path]: "changed\n" };

      expect(check(ledger({ ...PROVED, verification: records({ counterexample_search: EXHAUSTED }) }), files)).toEqual(["C-0003 R19", "C-0003 R28"]);
    });

    it("should stop counting a formal proof whose source changed", () => {
      expect(check(ledger({ ...PROVED, verification: records({ formal: FORMAL }) }), { ...NOTES, "notes/proof.md": "sorry\n" })).toEqual(["C-0003 R19", "C-0003 R28"]);
    });

    it("should report a hashed control file that was never written", () => {
      const files = Object.fromEntries(Object.entries(NOTES).filter(([path]) => path !== "notes/control.md"));

      expect(messages(ledger({ ...PROVED, verification: records({ counterexample_search: EXHAUSTED }) }), files)).toEqual([
        "C-0003 R19 label true needs proof-grade evidence at revision 1; add a current blind audit with its report, a formal proof in a system with listed axioms, or an exhausted search or certified computation with a control run; a formal proof, search or computation also needs a reviewer's alignment note; or relabel undetermined with open",
        "C-0003 R28 counterexample_search control control file notes/control.md is missing or unreadable, so the record no longer counts; restore the file or request a new audit; never record a new hash without one",
      ]);
    });
  });

  describe("S1 to S4 staleness", () => {
    it("should accept pins at the current revision", () => {
      expect(check(ledger({ ...OPEN, revision: "2" }, { ...OPEN, id: "C-0004", depends_on: '["C-0003@2"]' }))).toEqual([]);
    });

    it("should warn of an older pin and spread staleness through every dependant", () => {
      const chain = ledger({ ...OPEN, revision: "2" }, { ...OPEN, id: "C-0004", depends_on: '["C-0003@1"]' }, { ...OPEN, id: "C-0005", conditions: "[]", depends_on: '["C-0004@1"]' }, { ...OPEN, id: "C-0006", depends_on: '["C-0005@1"]' });

      expect(check(chain)).toEqual(["C-0004 S1", "C-0005 R11", "C-0005 S2", "C-0006 S2"]);
    });

    it("should mark every error line of a stale claim", () => {
      const findings = checkLedger(join(workspace({ ...NOTES, "claims.yaml": ledger({ ...OPEN, revision: "2" }, { ...omit(OPEN, "open"), id: "C-0004", depends_on: '["C-0003@1"]' }) }), "claims.yaml"));

      expect(findings.map(({ rule, message }) => [rule, message.endsWith(" (stale)")])).toEqual([
        ["R26", true],
        ["S1", false],
      ]);
    });

    it("should warn of a record made at an earlier revision", () => {
      expect(check(ledger({ ...OPEN, revision: "2", verification: records({ symbolic: SYMBOLIC }) }))).toEqual(["C-0003 S3"]);
    });

    it.each([
      ["missing", {}],
      ["changed", { "checks/run.py": "print(2)\n" }],
    ])("should warn of a hashed evidence file that is %s", (_, files) => {
      const claim = { ...OPEN, evidence: `[{key: run, path: checks/run.py, sha256: "${sha256("print(1)\n")}"}]` };

      expect(check(ledger(claim), files)).toEqual(["C-0003 S4"]);
    });

    it("should accept a hashed evidence file that is unchanged", () => {
      expect(check(ledger({ ...OPEN, evidence: `[{key: run, path: checks/run.py, sha256: "${sha256("print(1)\n")}"}]` }), { "checks/run.py": "print(1)\n" })).toEqual([]);
    });
  });
});

describe("fn:main", () => {
  it("should print usage and succeed on --help", () => {
    const { code, stdout } = run(["--help"]);

    expect({ code, usage: stdout.startsWith("usage:") }).toEqual({ code: 0, usage: true });
  });

  it.each([
    ["two ledgers", ["a.yaml", "b.yaml"]],
    ["an unknown option", ["--strict"]],
  ])("should fail with usage on %s", (_, argv) => {
    const { code, stdout, stderr } = run(argv);

    expect({ code, stdout, usage: stderr.startsWith("usage:") }).toEqual({ code: 1, stdout: "", usage: true });
  });

  it("should default to maths/claims.yaml under the current directory", () => {
    const { code, stdout } = run([]);

    expect({ code, line: stdout.startsWith("maths/claims.yaml: - R1 ") }).toEqual({ code: 1, line: true });
  });

  it.each([
    ["no findings", ledger(OPEN), 0],
    ["an error", ledger(omit(OPEN, "open")), 1],
    ["warnings only", ledger({ ...OPEN, revision: "2", verification: records({ symbolic: SYMBOLIC }) }), 2],
  ])("should print one line per finding and exit by severity on %s", (_, text, expected) => {
    const path = join(workspace({ "claims.yaml": text }), "claims.yaml");
    const { code, stdout } = run([path]);

    expect({ code, lines: stdout.split("\n").filter(Boolean).every((line) => /^\S+: C-0003 [RS]\d+ \S/.test(line) && line.startsWith(`${path}: `)) }).toEqual({ code: expected, lines: true });
  });
});

describe("fn:exitIfCommand", () => {
  it("should leave the process running when the module is imported", () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

    exitIfCommand(false, ["--help"]);

    expect(exit.mock.calls).toEqual([]);
  });

  it("should exit with the validator's code when run as the command", () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    exitIfCommand(true, ["--help"]);

    expect(exit.mock.calls).toEqual([[0]]);
  });
});

describe("cmd:claims-check", () => {
  it.each([
    ["no findings", ledger(OPEN), 0],
    ["an error", ledger(omit(OPEN, "open")), 1],
    ["warnings only", ledger({ ...OPEN, revision: "2", verification: records({ symbolic: SYMBOLIC }) }), 2],
  ])("should exit by severity when run with %s", (_, text, expected) => {
    const root = workspace({ "maths/claims.yaml": text });
    const result = spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: "utf8" });

    expect(result.status).toBe(expected);
  });
});
