import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { decodeDocument, encodeDocument, loadStateGraph } from "./state-codec.ts";
import {
  createStateTree,
  edit,
  example,
  WORK,
} from "./state-codec/test-support.ts";
import { renderStateDashboard } from "./state-dashboard-renderer.ts";

const work = `works/${WORK}`;
const HOSTILE = `<script>alert("x")</script>`;

/** renders the example graph reachable from the overview, after optional overrides */
function render(overrides: Readonly<Record<string, string>> = {}): string {
  const tree = createStateTree();

  for (const [path, content] of Object.entries(overrides))
    tree.write(path, content);

  const graph = loadStateGraph(tree.root, "overview.mdcx");

  expect(graph.issues).toEqual([]);

  return renderStateDashboard(graph, "State root");
}

/**
 * renders the charter after replacing its first success criterion's prose
 * @param prose Markdown that replaces the criterion text
 * @returns the dashboard
 */
function renderCriterion(prose: string): string {
  return render({
    [`${work}/goal.mdcx`]: edit("charter", "Every document kind validates.", prose),
  });
}

/**
 * the approvals example with one more node approving the example charter at its checksum
 * @returns the approvals source
 */
function approvingCharter(): string {
  const decoded = decodeDocument(example("approvals"), "approvals", "");

  if (decoded.status !== "decoded") throw new Error("approvals example must decode");

  return encodeDocument("approvals", {
    attributes: decoded.document.attributes,
    blocks: [
      ...decoded.document.blocks,
      {
        type: "approval",
        ref: "approval-charter-2",
        attributes: {
          state: "approved",
          subject: {
            uri: "goal.mdcx",
            hash: createHash("sha256").update(example("charter")).digest("hex"),
          },
          approver: "../../actors.mdcx#owner",
          decidedAt: "2026-12-06T08:00:00Z",
          scope: "The success criteria",
          exceptions: [],
        },
      },
    ],
  });
}

/**
 * renders the stream card of the example stream, its charter, and its approvals
 * @param approvals the approvals source
 * @returns the stream card's HTML
 */
function streamCard(approvals: string): string {
  const tree = createStateTree();
  tree.write(`${work}/approvals.mdcx`, approvals);

  const graph = loadStateGraph(tree.root, [
    `${work}/state.mdcx`,
    `${work}/goal.mdcx`,
    `${work}/approvals.mdcx`,
  ]);
  const html = renderStateDashboard(graph, WORK);

  expect(graph.issues).toEqual([]);

  return html.slice(html.indexOf('<article class="card stream"'), html.indexOf("</article>"));
}

describe("fn:renderStateDashboard", () => {
  it("should show a stream's charter as approved where an approval node names its checksum", () => {
    expect(streamCard(approvingCharter())).toContain("<dt>Charter</dt><dd>approved</dd>");
  });

  it("should show a stream's charter as not approved where no node names its checksum or migrated source", () => {
    const decoded = decodeDocument(example("approvals"), "approvals", `${work}/approvals.mdcx`);

    if (decoded.status !== "decoded") throw new Error("approvals example must decode");

    const withoutCharter = encodeDocument("approvals", {
      attributes: decoded.document.attributes,
      blocks: decoded.document.blocks.filter((block) => !("ref" in block) || block.ref !== "approval-charter-1"),
    });

    expect(streamCard(withoutCharter)).toContain("<dt>Charter</dt><dd>not approved</dd>");
  });

  it("should leave a stream's approval out where its charter is not in the graph", () => {
    const tree = createStateTree();
    tree.write(
      `${work}/state.mdcx`,
      edit("stream", "acceptance: [goal.mdcx#sc-1]", "acceptance: []"),
    );

    const graph = loadStateGraph(tree.root, `${work}/state.mdcx`);

    expect(graph.issues).toEqual([]);
    expect(renderStateDashboard(graph, WORK)).not.toContain("<dt>Charter</dt>");
  });

  it("should render byte-identical HTML for the same graph under different roots", () => {
    expect(render()).toBe(render());
  });

  it("should link task dependencies and document links to their anchors", () => {
    const html = render();

    expect(html).toContain(`href="#doc-works-${WORK}-state-mdcx--task-LFE"`);
    expect(html).toContain(`id="doc-works-${WORK}-state-unresolved-mdcx--q-1"`);
    expect(html).toContain(
      `href="#doc-works-${WORK}-state-unresolved-mdcx--q-1"`,
    );
  });

  it("should render nested attributes named kind or type, dropping only the root schema", () => {
    const html = render();
    const charter = html.slice(html.indexOf(`id="doc-works-${WORK}-goal-mdcx"`));

    expect(charter).toContain("<dt>kind</dt><dd>jj</dd>");
    expect(charter).toContain("<dt>workId</dt>");
    expect(charter.slice(0, charter.indexOf("</dl>"))).not.toContain(
      "<dt>schema</dt>",
    );
  });

  it("should link a child stream's dependency on a root task to the root registry", () => {
    const tree = createStateTree();

    tree.write(
      `${work}/state/child.mdcx`,
      [
        "---",
        "kind: state",
        "type: stream",
        "schema: essential.state/v1",
        `workId: ${WORK}`,
        "role: child",
        "parentTask: task-LFE",
        "stateRevision: 1",
        "updated: 2026-12-06T09:00:00Z",
        "---",
        "# Child",
        "",
        ":: state:task {status: planned, summary: Follow up, targets: [], dependsOn: [task-LFE], required: true, acceptance: [], owner: {role: Tech lead}} #task-LFE01",
        "",
      ].join("\n"),
    );

    const graph = loadStateGraph(tree.root, [
      `${work}/state.mdcx`,
      `${work}/state/child.mdcx`,
    ]);
    const html = renderStateDashboard(graph, work);
    const child = html.slice(
      html.indexOf(`id="doc-works-${WORK}-state-child-mdcx-stream"`),
    );

    expect(graph.issues).toEqual([]);
    expect(child.slice(0, child.indexOf("</article>"))).toContain(
      `<a href="#doc-works-${WORK}-state-mdcx--task-LFE">task-LFE</a>`,
    );
  });

  it("should give documents whose paths slug alike distinct anchors", () => {
    const tree = createStateTree();

    tree.write("works/x/state/plan.mdcx", example("plan-detail"));
    tree.write("works/x-state/plan.mdcx", example("plan"));

    const graph = loadStateGraph(tree.root, [
      "works/x/state/plan.mdcx",
      "works/x-state/plan.mdcx",
    ]);
    const html = renderStateDashboard(graph, "x");
    const ids = [...html.matchAll(/<section class="document" id="([^"]+)"/gu)].map(
      ([, id]) => id,
    );

    expect(graph.issues).toEqual([]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it("should escape hostile attribute values and prose", () => {
    const html = render({
      [`${work}/state/unresolved.mdcx`]: edit(
        "unresolved",
        "text: Should HTML comments be legal prose?",
        `text: ${JSON.stringify(HOSTILE)}`,
      ),
      [`${work}/goal.mdcx`]: edit(
        "charter",
        "Every document kind validates.",
        `Every <img src=x onerror=alert(1)> kind [validates](javascript:alert(1)).`,
      ),
    });

    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain(
      "<p>Every &lt;img src=x onerror=alert(1)&gt; kind validates.</p>",
    );
  });

  it.each([
    ["a padded destination", "[run](< javascript:alert(1)>)"],
    ["an entity-encoded leading space", "[run](&#32;javascript:alert(1))"],
    ["a hex-encoded leading space", "[run](&#x20;javascript:alert(1))"],
    ["an entity-encoded scheme", "[run](&#106;avascript:alert(1))"],
    ["a padded image", "![run](< javascript:alert(1)>)"],
  ])("should refuse a link with %s", (_, markdown) => {
    const html = renderCriterion(`Every kind ${markdown} validates.`);

    expect(html).not.toMatch(/href="[^"]*javascript/iu);
    expect(html).toContain("<p>Every kind run validates.</p>");
  });

  it("should keep a safe link with a query string", () => {
    const html = renderCriterion(
      "Every kind [validates](https://example.com/a?b=1&c=2).",
    );

    expect(html).toContain(
      '<a href="https://example.com/a?b=1&amp;c=2" rel="noreferrer">validates</a>',
    );
  });

  it("should render a prose table as a table and an image as its linked alt text", () => {
    // continuation lines keep the criterion body's two-space indent
    const html = renderCriterion(
      [
        "| Kind | Count |",
        "| --- | --- |",
        "| charter | 1 |",
        "",
        "![diagram](https://example.com/d.png)",
      ].join("\n  "),
    );

    expect(html).toContain(
      '<table><thead><tr><th scope="col">Kind</th><th scope="col">Count</th></tr></thead><tbody><tr><td>charter</td><td>1</td></tr></tbody></table>',
    );
    expect(html).toContain(
      '<a href="https://example.com/d.png" rel="noreferrer">diagram</a>',
    );
    expect(html).not.toContain("<img");
  });
});
