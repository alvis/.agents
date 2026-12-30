import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CONTRACT_VERSION,
  classifyReviewPublicationCommand,
  createReviewPublicationReceipt,
} from "../../skills/pr/scripts/review-publication.ts";

import type { SpawnSyncReturns } from "node:child_process";

interface HookResult {
  readonly decision?: string;
  readonly hookSpecificOutput?: {
    readonly hookEventName: string;
    readonly permissionDecision: string;
    readonly permissionDecisionReason: string;
  };
  readonly reason?: string;
}

interface HarnessCase {
  readonly field: string;
  readonly harness: string;
  readonly roots: Readonly<Record<string, string>>;
  readonly tool: string;
}

const pluginRoot = resolve(import.meta.dirname, "../..");
const hookPath = join(pluginRoot, "hooks/scripts/validate-review-publication");
const contractPath = join(
  pluginRoot,
  "skills/pr/scripts/review-publication.ts",
);
const harnessCases: readonly HarnessCase[] = [
  {
    harness: "claude",
    tool: "Bash",
    field: "command",
    roots: { CLAUDE_PLUGIN_ROOT: pluginRoot },
  },
  {
    harness: "codex",
    tool: "exec_command",
    field: "cmd",
    roots: {
      PLUGIN_ROOT: pluginRoot,
      GROK_PLUGIN_ROOT: "/stale-grok",
      CLAUDE_PLUGIN_ROOT: "/stale-claude",
    },
  },
  {
    harness: "grok",
    tool: "shell_command",
    field: "command",
    roots: {
      GROK_PLUGIN_ROOT: pluginRoot,
      CLAUDE_PLUGIN_ROOT: "/stale-claude",
    },
  },
];
const protectedCommands = [
  'gh pr review 35 --approve --body "Looks good"',
  'gh -R acme/app pr review 35 --approve --body "Looks good"',
  'gh --repo=acme/app pr comment 35 --body "Evidence receipt"',
  "gh --hostname github.com api -X POST repos/acme/app/pulls/35/reviews",
  "gh api repos/acme/app/pulls/35/reviews --input=-",
  "gh api -X PATCH repos/acme/app/pulls/comments/12 -f body=changed",
  "gh api -X PUT repos/acme/app/pulls/35/reviews/91 -f body=changed",
  "gh api -X POST repos/acme/app/pulls/35/comments/12/replies -f body=reply",
  "gh api -X POST repos/acme/app/pulls/35/reviews/12/events -f event=APPROVE",
  "gh api --method POST repos/acme/app/pulls/35/ccr/comments/12/resolve",
  "gh api -X POST repos/acme/app/pulls/35/ccr/comments/12/unresolve",
  'gh api graphql -f \'query=mutation { alias: addPullRequestReview(input:{pullRequestId:"x",body:"Approved"}) { clientMutationId } }\'',
  "gh api graphql -f 'query=mutation { submitPullRequestReview(input:{pullRequestReviewId:\"x\",event:APPROVE}) { clientMutationId } }'",
  "gh api graphql -f 'query=mutation { resolveReviewThread(input:{threadId:\"x\"}) { clientMutationId } }'",
  "gh api graphql --input mutation.json",
  "gh api graphql -F query=@mutation.graphql",
  'gh api --hostname github.com graphql -f \'query=mutation { addPullRequestReview(input:{pullRequestId:"x",body:"Approved"}) { clientMutationId } }\'',
  "gh api --method=POST repos/acme/app/pulls/35/comments --raw-field=body=Approved",
  "gh api -XPOST repos/acme/app/pulls/35/reviews",
  "gh api repos/acme/app/pulls/35/reviews -fbody=Approved",
  "gh api https://api.github.com/repos/acme/app/pulls/35/reviews -f body=Approved",
  "gh api https://ghe.example/api/v3/repos/acme/app/pulls/35/reviews -f event=APPROVE",
  "gh api https://api.github.com/graphql?tracking=1 --input mutation.json",
  "gh api https://ghe.example/api/graphql --input mutation.json",
  "gh api repos/acme/app/pulls/35/reviews -f body=Approved --template graphql",
  "gh api repos/acme/app/pulls/35/reviews -f body=Approved --template -XGET",
  "gh api repos/acme/app/pulls/35/reviews -ifbody=Approved",
  'gh api graphql -f=\'query=mutation { addPullRequestReview(input:{pullRequestId:"x",body:"Approved"}) { clientMutationId } }\'',
  'gh api graphql -f\'query=mutation { addPullRequestReview(input:{pullRequestId:"x",body:"Approved"}) { clientMutationId } }\'',
  'gh api -f \'query=mutation { addPullRequestReview(input:{pullRequestId:"x",body:"Approved"}) { clientMutationId } }\' graphql',
  "gh api --input payload.json graphql",
  "gh api repos/acme/app/pulls/35/reviews -X GET -X POST",
  "gh api user\ngh pr review 35 --approve",
  "gh -R acme/app pr review 35 --approve; echo done",
  "gh api user $(gh pr review 35 --approve)",
  'bun gh-pr-comment.ts 35 -b "Requested changes below"',
  "cd repo && timeout 60 gh pr comment 35 --body Approved",
  'grep -n "pr comment" notes.md; X="gh pr comment 35 --body Approved"',
  'echo "gh pr comment 35 --body Approved" | sh',
  'echo "gh pr comment 35 --body Approved" |& bash',
  "grep 'gh pr comment' <<< 'gh pr comment 1 --body hi' | awk '{system($0)}'",
  "grep -h 'gh pr comment' notes.txt | sed 's/^//e'",
  "grep -h 'gh pr comment' notes.txt > run.sh; bash run.sh",
  "grep -h 'gh pr comment' notes.txt | head >| run.sh",
  "grep -f <(gh pr comment 1 --body hi) x",
  "ls | grep x > >(gh pr comment 1 --body-file -)",
  "ls | rg --pre bash 'gh pr comment' /tmp/evil.sh",
  "grep x # '\ngh pr comment 1 --body hi\n# '",
  "grep $'a\\'' ; gh pr comment 1 --body hi #'",
  "grep -h 'gh pr comment' notes.txt &> run.sh",
  "G=gh; $G pr comment 1 --body hi",
  'set -- gh; "$1" pr comment 1 --body hi',
  "grep 'gh pr comment' f; c=comment; gh pr $c 1 --body hi",
  "grep 'gh pr comment' f; G=g; ${G}h pr comment 1",
  "grep 'gh pr comment' f >&x.sh",
  "grep () ( g$1 pr comment 1 --body hi ); grep h 'gh pr comment'",
  'grep \'gh pr comment\' f; ls () ( "$1" pr comment 1 ); ls gh',
  "grep 'gh pr comment' f; ./grep x",
  "ls; env RIPGREP_CONFIG_PATH=cfg rg 'gh pr comment' x",
  "ls; RIPGREP_CONFIG_PATH=cfg rg 'gh pr comment' x",
  "grep 'gh pr comment' f; g\\\nh pr comment 1",
];

describe("native review publication guard", () => {
  it.each([
    ["pull_request_review", { verdict: "approve" }],
    ["mcp__t3_code__pull_request_review", { verdict: "comment", comments: [{ body: "Fix this" }] }],
    ["mcp__t3_code__pull_request_respond", { body: "Looks good" }],
    ["mcp__other__pull_request_respond", { reviewThreadId: "thread", resolved: true }],
    ["mcp__codex_apps__github_add_review_to_pr", { body: "Looks good" }],
    ["mcp__codex_apps__github_reply_to_review_comment", { body: "Fixed" }],
    ["mcp__codex_apps__github_dismiss_pull_request_review", { review_id: "PRR_123", message: "Obsolete" }],
    ["functions.exec", "await tools.mcp__codex_apps__github_dismiss_pull_request_review(args)"],
    ["functions.exec", "tools?.mcp__t3_code__pull_request_review(args)"],
    ["functions.exec", 'tools?.["mcp__t3_code__pull_request_respond"]?.(args)'],
    ["functions.exec", "tools[`mcp__codex_apps__github_dismiss_pull_request_review`](args)"],
    ["functions.exec", "tools /* comment */ .pull_request_review(args)"],
    ["functions.exec", "`result: ${tools.mcp__t3_code__pull_request_review(args)}`"],
    ["functions.exec", { input: 'await tools["mcp__t3_code__pull_request_respond"](reply)' }],
    ["functions__exec", "await tools.mcp__t3_code__pull_request_review({})"],
  ])("should deny %s without approval", (tool_name, tool_input) => {
    const hook = runHook({
      input: JSON.stringify({ tool_name, tool_input }), roots: { PLUGIN_ROOT: pluginRoot },
    });
    expect(hook.status).toBe(0);
    expect(JSON.parse(hook.stdout).hookSpecificOutput).toMatchObject({
      permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("t3 --approval"),
    });
  });

  it.each([
    'text("tools.mcp__t3_code__pull_request_review")',
    '// tools.pull_request_review(args)\ntext("read")',
    'text(`tools.pull_request_respond(args)`)',
    'text(/tools.pull_request_review/.test(name))',
    'await tools.mcp__t3_code__pull_request_read({ number: 35 })',
  ])("should ignore unrelated wrapper source %s", (code) => {
    const hook = runHook({
      input: JSON.stringify({ tool_name: "functions.exec", tool_input: { code } }),
      roots: { PLUGIN_ROOT: pluginRoot },
    });
    expect(hook.status).toBe(0);
    expect(hook.stdout).toBe("");
  });

  const add = "mcp__codex_apps__github_add_comment_to_issue";
  const edit = "mcp__codex_apps__github_update_issue_comment";

  it.each([
    [add, { pr_number: 35, comment: "## Source review · PASS" }],
    [edit, { comment_id: 123, comment: "PR review: REQUEST_CHANGES" }],
    [add, { pr_number: 35, comment: "**Independent verdict** · PASS" }],
    [edit, { comment_id: 123, comment: "**Independent verdict** · REQUEST_CHANGES" }],
    ["functions.exec", `await tools.${add}({comment: "**Source review** · PASS"})`],
    ["functions.exec", { code: "const result = await tools." + add + "({pr_number:35, comment:`## Source review · PASS\nReviewed ${sha}`}); text(result)" }],
    ["functions__exec", `await tools["${edit}"]?.({"comment":"### 🧾 Verdict"})`],
  ])("should refuse a review verdict in an issue comment through %s", (tool_name, tool_input) => {
    const hook = runHook({
      input: JSON.stringify({ tool_name, tool_input }), roots: { PLUGIN_ROOT: pluginRoot },
    });

    expect(hook.status).toBe(0);
    expect(JSON.parse(hook.stdout).hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining("review-publication.ts publish"),
    });
  });

  it.each([
    [add, { pr_number: 35, comment: "The deployment was approved." }],
    [edit, { comment_id: 123, comment: "Tests passed." }],
    ["functions.exec", `text("Source review · PASS"); await tools.${add}({comment: "Reproduced."})`],
  ])("should preserve issue triage through %s", (tool_name, tool_input) => {
    const hook = runHook({
      input: JSON.stringify({ tool_name, tool_input }), roots: { PLUGIN_ROOT: pluginRoot },
    });

    expect(hook.status).toBe(0);
    expect(hook.stdout).toBe("");
  });

  it("should ignore unrelated native reads", () => {
    const hook = runHook({
      input: JSON.stringify({ tool_name: "mcp__t3_code__pull_request_read", tool_input: { number: 35 } }),
      roots: { PLUGIN_ROOT: pluginRoot },
    });
    expect(hook.status).toBe(0);
    expect(hook.stdout).toBe("");
  });
});

describe("review publication shell guard", () => {
  it.each(protectedCommands)("should deny before execution: %s", (command) => {
    expect(classifyReviewPublicationCommand(command, pluginRoot).decision).toBe(
      "deny",
    );
  });

  it.each([
    "rtk gh pr review 35 --approve",
    "zsh -c 'gh api -X POST repos/acme/app/pulls/35/reviews --input -'",
    "env GH_HOST=github.com rtk proxy bash -c 'command gh pr review 35 --approve'",
    "bash -c 'gh pr review 35 --approve' extra-argument",
  ])("should preserve denial through supported wrappers: %s", (command) => {
    expect(classifyReviewPublicationCommand(command, pluginRoot).decision).toBe(
      "deny",
    );
  });

  it.each([
    'gh api -X POST "repos/$OWNER/$REPO/pulls/$PR_NUMBER/reviews" -f body=x',
    'gh api -X POST "repos/acme/app/pulls/${N:-35}/reviews" -f body=x',
    'gh api -X PATCH "repos/acme/app/pulls/comments/$COMMENT_ID" -f body=x',
    'gh api -X DELETE "repos/acme/app/pulls/reviews/${REVIEW_ID}"',
    'gh api -X POST "repos/acme/app/pulls/$PR_NUMBER/comments/$COMMENT_ID/replies" -f body=x',
    'gh api --method POST "repos/acme/app/pulls/$PR_NUMBER/ccr/comments/$COMMENT_ID/resolve"',
    "gh api -X PUT repos/acme/app/pulls/35/reviews/91/dismissals -f message=x",
    "gh api -X POST repositories/123/pulls/35/reviews -f event=APPROVE",
    'gh api -X POST "/repositories/$REPOSITORY_ID/pulls/$PR_NUMBER/comments" -f body=x',
    "true; gh api -X POST repositories/123/pulls/35/reviews -f body=x",
    "gh api graphql -f query='mutation { addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:\"x\",body:\"b\"}) { clientMutationId } }'",
    "gh api graphql -f query='mutation { deletePullRequestReviewComment(input:{id:\"x\"}) { clientMutationId } }'",
  ])(
    "should deny a review write whose ids are shell variables, or a dismissal, alias route, or added mutation: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("deny");
    },
  );

  it.each([
    'gh api -X POST "repos/$OWNER/$REPO/issues/$PR/comments" -f body=hi',
    'gh api -X DELETE "repos/$O/$R/issues/comments/$ID"',
    'gh api "repos/$OWNER/$REPO/pulls/$PR_NUMBER/reviews"',
    'gh api --method GET "repos/acme/app/pulls/$PR_NUMBER/reviews/$REVIEW_ID"',
    'source "${CODING_PR_SKILL_DIR}/scripts/fetch-review-loop-discussion.sh" "$PR_URL"',
    "gh pr view 35 --json reviews",
    "gh api graphql -F owner=\"$OWNER\" -f query='query($owner:String!){ repository(owner:$owner,name:\"r\"){ id } }'",
  ])(
    "should leave issue writes, variable reads, and the discussion helper unguarded: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("ignore");
    },
  );

  it.each([
    'gh api -X POST "repos/$GITHUB_REPOSITORY/pulls/$N/reviews" -f event=APPROVE',
    'gh api -X POST "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}/reviews" -f body=x',
    'gh api -X POST "https://api.github.com/repos/$R/pulls/$N/reviews" -f event=APPROVE',
  ])(
    "should deny a review write whose owner/repo is one shell variable: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("deny");
    },
  );

  it("should name a chained single-variable repository write as a protected endpoint", () => {
    const { reason } = classifyReviewPublicationCommand(
      'grep -n x notes.md; gh api -X POST "repos/$GITHUB_REPOSITORY/pulls/$N/reviews" -f event=APPROVE',
      pluginRoot,
    );

    expect(reason).toContain(
      "raw gh api POST targets a protected PR review/comment endpoint",
    );
  });

  it.each([
    "gh api -X POST repos/o/r/pulls/35/reviews -f event=APPROVE -f note=x/gh-pr-comment.ts",
    "gh pr review 35 --approve --body gh-pr-comment.ts",
  ])(
    "should deny a review write that merely mentions gh-pr-comment.ts: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("deny");
    },
  );

  it.each([
    "X=/gh-pr-comment.ts gh pr review 1 --approve",
    ">/tmp/gh-pr-comment.ts gh api -X POST repos/o/r/pulls/1/reviews -f event=APPROVE",
    "> /tmp/gh-pr-comment.ts gh pr review 1 --approve",
    "bash -c 'X=/gh-pr-comment.ts gh pr review 1 --approve'",
  ])(
    "should deny a review write behind an assignment or redirection that names gh-pr-comment.ts: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("deny");
    },
  );

  it.each([
    "X+=/gh-pr-comment.ts gh pr review 1 --approve",
    "X[0]=/gh-pr-comment.ts gh pr review 1 --approve",
    "{FD}>/tmp/gh-pr-comment.ts gh api -X POST repos/o/r/pulls/1/reviews -f event=APPROVE",
  ])(
    "should still classify the gh write when a prefix the drop-in check does not parse names gh-pr-comment.ts: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("deny");
    },
  );

  it.each([
    "X=/gh gh pr review 1 --approve",
    '>/tmp/gh gh api -X POST "repos/$GITHUB_REPOSITORY/pulls/$N/reviews" -f event=APPROVE',
    "X=/gh gh api graphql -f query='mutation{dismissPullRequestReview(input:{pullRequestReviewId:\"x\",message:\"m\"}){clientMutationId}}'",
  ])(
    "should classify every word named gh, so a prefix word named gh cannot mask the real write: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("deny");
    },
  );

  it.each([
    "Gh api -X POST repos/o/r/pulls/1/reviews -f event=APPROVE",
    '/OPT/HOMEBREW/BIN/GH api -X PUT "repos/$R/pulls/$N/reviews/$RID/dismissals" -f message=x',
    "true; GH pr review 1 --approve",
    "cd repo && Gh api -X POST repos/o/r/pulls/1/reviews -f event=APPROVE",
  ])(
    "should deny a review write whose gh command name differs only in letter case: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("deny");
    },
  );

  it.each([
    'gh pr view 1 --json title && echo "PR Review done"',
    'git commit -m "GH-42: address PR review feedback" && git push',
  ])(
    "should leave a command alone when only the gh name, not the subcommand, differs in letter case: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("ignore");
    },
  );

  it("should deny a command with more words named gh than it classifies", () => {
    const command = `gh ${"-R gh ".repeat(160_000)}x; gh pr review 1 --approve`;

    const result = classifyReviewPublicationCommand(command, pluginRoot);

    expect(result.decision).toBe("deny");
  });

  it.each([
    `gh api -X POST repos/o/r/pulls/1/reviews -f event=APPROVE --jq '${".gh,".repeat(120_000)}.id'`,
    `gh api --jq '${".repos/".repeat(70_000)}' -X POST repos/o/r/pulls/1/reviews -f event=APPROVE`,
  ])(
    "should deny a review write padded inside one long word: %#",
    (command) => {
      const result = classifyReviewPublicationCommand(command, pluginRoot);

      expect(result.decision).toBe("deny");
    },
  );

  it("should deny a command with more than eight words named gh", () => {
    const command = `echo ${"gh ".repeat(9)}`;

    const result = classifyReviewPublicationCommand(command, pluginRoot);

    expect(result).toEqual(
      expect.objectContaining({
        decision: "deny",
        reason: expect.stringContaining("too many words named gh"),
      }),
    );
  });

  it.each([
    'gh api -X POST "HTTPS://api.github.com/repos/o/r/pulls/1/reviews" -f event=APPROVE',
    'gh api -X POST "Https://api.github.com/repos/$R/pulls/$N/reviews" -f event=APPROVE',
  ])(
    "should deny a review write whose URL scheme is not lower case: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("deny");
    },
  );

  it.each([
    "bun run gh-pr-comment.ts 35 --body=LGTM-approved",
    "X=1 bun /x/plugins/coding/scripts/gh-pr-comment.ts 35 --body Approved",
    'rtk bun /x/gh-pr-comment.ts 35 -b "Requested changes below"',
    "command bun /x/gh-pr-comment.ts 35 --body Approved",
    "sh -c 'bun /x/gh-pr-comment.ts 35 --body Approved'",
    "./gh-pr-comment.ts 35 --body Approved",
  ])(
    "should keep denying an inline verdict body sent through the drop-in: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("deny");
    },
  );

  it.each([
    'gh api -X POST "repos/$GITHUB_REPOSITORY/issues/$N/comments" -f body=x',
    'gh api --method GET "repos/${GITHUB_REPOSITORY}/pulls/${N}/comments" --paginate',
    'bun run plugins/coding/scripts/gh-pr-comment.ts 35 --body "Rebased onto main."',
    'bun "${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-comment.ts" "$PR_NUMBER" --repo "$HOST/$REPOSITORY" --body-file note.md',
    "X=1 bun /x/plugins/coding/scripts/gh-pr-comment.ts 35 --body 'ran the tests'",
    'gh api -X POST "HTTPS://api.github.com/repos/o/r/issues/1/comments" -f body=x',
  ])(
    "should leave single-variable repository issue writes and reads, and plain drop-in comments, unguarded: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("ignore");
    },
  );

  it.each([
    "gh pr view 35 --json headRefOid",
    "bun plugins/coding/scripts/gh-pr-comment.ts 35 --body-file note.md",
    'gh issue comment 35 --body "Supplemental evidence: no blockers"',
    "gh issue comment 35 --body-file $(mktemp)",
    'gh api --method=POST repos/acme/app/issues/35/comments -f "body=$(cat note.md)"',
    "bun plugins/coding/scripts/gh-issue-comment.ts 35 --body-file note.md",
    "gh api graphql -f 'query=mutation { deleteIssueComment(input:{id:\"x\"}) { clientMutationId } }'",
    "gh api graphql -f 'query=mutation { addComment(input:{subjectId:\"x\",body:\"Triaged\"}) { clientMutationId } }'",
    "gh api graphql -f 'query=mutation { updateIssueComment(input:{id:\"x\",body:\"Triaged\"}) { clientMutationId } }'",
    "git status --porcelain",
    'grep -rn "gh-issue-comment\\|pr comment" plugins/coding/skills/pr | head -15',
    "rg 'gh pr review' docs | wc -l",
    "grep -rn 'gh pr comment' . 2>&1 | head",
    "grep -h 'gh pr comment' notes.txt | cat -n",
    "cd plugins/coding && grep -rn 'gh pr comment' skills | head -5",
    "grep -rn 'gh pr comment' . 2>/dev/null | head",
    'bash "${CODING_PR_SKILL_DIR}/scripts/fetch-review-loop-discussion.sh" "$PR_URL" \\\n  >>"$REVIEW_DISCUSSION" || exit $?',
  ])("should preserve unrelated and read-only commands: %s", (command) => {
    expect(classifyReviewPublicationCommand(command, pluginRoot).decision).toBe(
      "ignore",
    );
  });

  it.each([
    "R=repos/acme/app/pulls/1; gh api -X POST $R/reviews -f event=APPROVE",
    'K=reviews; gh api -X POST "repos/acme/app/pulls/1/$K" -f event=APPROVE',
    'cd x; gh api -X POST "repos/acme/app/pulls/1/$KIND" -f body=x',
    "M=POST; for n in 1 2; do gh api -X $M repos/acme/app/pulls/$n/comments -f body=x; done",
    'args=(-X POST -f event=APPROVE); gh api repos/acme/app/pulls/1/reviews "${args[@]}"',
    "echo 'gh pr comment 1 --body hi' > x.sh; bash x.sh",
    "cat > x.sh <<'E'\ngh pr comment 1 --body hi\nE\nbash x.sh",
    "cat > x.sh <<'E'\nk=reviews\ngh api -X POST repos/acme/app/pulls/1/$k -f event=APPROVE\nE\nbash x.sh",
    "bash <<'E'\nfor n in 1 2; do gh pr review $n --approve; done\nE",
    "tee x <<'E'\ngh pr comment 1 --body hi\nE\nsh x",
    "Q=$(cat <<'E'\nmutation{resolveReviewThread(input:{threadId:\"x\"}){thread{id}}}\nE\n); gh api graphql -f query=\"$Q\"",
    "read -r -d '' Q <<'E'\nmutation{resolveReviewThread(input:{threadId:\"x\"}){thread{id}}}\nE\ngh api graphql -f query=\"$Q\"",
    "echo 'mutation{resolveReviewThread(input:{threadId:\"x\"}){thread{id}}}' > q; gh api graphql -F query=@q",
    "echo 'mutation{resolveReviewThread(input:{threadId:\"x\"}){thread{id}}}' > q; gh api graphql -f query=\"$(cat q)\"",
    "echo repos/acme/app/pulls/1/reviews | xargs gh api -X POST -f event=APPROVE",
    'echo "repos/acme/app/pulls/1/reviews -X POST -f event=APPROVE" | xargs gh api',
    "echo 1 2 | xargs -n1 -I{} gh api -X POST repos/acme/app/pulls/{}/reviews -f event=APPROVE",
    "echo 1 | xargs -I{} sh -c 'gh pr comment {} --body hi'",
    'curl -X POST -H "Authorization: Bearer $(gh auth token)" https://api.github.com/repos/acme/app/pulls/1/reviews -d "{}"',
    'curl -H "Authorization: Bearer $(gh auth token)" https://api.github.com/repos/acme/app/pulls/1/reviews -d @b.json',
    "python3 - <<'E'\nimport subprocess\nsubprocess.run(['gh','api','-X','POST',\n  f'repos/acme/app/pulls/{n}/comments','-f','body=x'])\nE",
    "node -e 'execSync(\"gh pr review 1 --approve\")'",
    "alias c='gh pr comment'; c 1 --body hi",
    "gh alias set c 'pr comment'; gh c 1 --body hi",
    'f() { gh pr "$@"; }; f comment 1 --body hi; gh pr comment',
    'run() { "$@"; }; run gh pr comment 1 --body hi',
    'x="gh pr comment 1 --body hi"; eval "$x"',
    'x="gh pr comment 1 --body hi"; bash -c "$x"',
    "if true; then gh pr review 1 --approve; fi",
    "(cd x && gh pr comment 1 --body hi)",
    "echo $(( $(gh pr comment 1 --body hi) + 1 ))",
    "x=${Y:-$(gh pr comment 1 --body hi)}",
    '[ -n "`gh pr comment 1 --body hi`" ] && echo ok',
    "gh api repos/acme/app/pulls/1/../1/reviews -X POST -f event=APPROVE; ls",
    "gh api $'repos/acme/app/pulls/1/reviews' $'-X' POST -f event=APPROVE; ls",
    "cat b.json | gh api repos/acme/app/pulls/1/reviews --input -",
    "gh api repos/acme/app/pulls/1/reviews --input - <<'E'\n{\"event\":\"APPROVE\"}\nE",
    "case $x in a) gh pr comment 1 --body hi;; esac",
    'while read -r n b; do gh api repos/acme/app/pulls/1/comments/$n/replies -f body="$b"; done < f.tsv',
    'gh api -X "$M" repos/acme/app/pulls/1/reviews; ls',
    "gh pr comment 1 --body 'see --help'; ls",
    "gh pr comment 1 --body --help; ls",
    "gh pr view 1 && gh pr review 1 --approve",
    "P=pr; gh $P comment 1 --body hi; gh pr review",
    "echo a; $CMD pr comment 1 --body hi; which gh; $CMD gh pr comment",
    'G=gh; X="pr comment"; $G $X 1 --body hi',
    "gh api -X POST repos/acme/app/pulls/1/requested_reviewers/../reviews -f event=APPROVE; ls",
    "gh api 'repos/acme/app/pulls/1/comments' -f body=x 'unterminated",
    "for n in {1..3}; do gh api -X POST repos/acme/app/pulls/$n/reviews -f event=APPROVE; done",
    "for n in {1..3}; do gh api -X POST repos/acme/app/pulls/$n/comments -f body=x; done",
    "gh api -X POST repos/acme/app/pulls/{1,'2'}/reviews -f event=APPROVE; ls",
    "for id in 34{1,2}; do gh api -X DELETE repos/acme/app/pulls/comments/$id; done",
    'for row in "1 123" "2 456"; do read -r pr id <<< "$row"; gh api "repos/acme/app/pulls/$pr/comments/$id/replies" -f body=Fixed; done',
    'read -ra ids <<< "1 2"; gh api "repos/acme/app/pulls/$ids/comments" -f body=x',
    'read -r n <<< " 1"; gh api "repos/acme/app/pulls/$n/comments" -f body=x',
    "IFS=,; ids=1,2; for n in $ids; do gh api repos/acme/app/pulls/$n/comments -f body=x; done",
    "declare -i n=1+1; gh api repos/acme/app/pulls/$n/comments -f body=x",
    'git commit -m "gh pr comment 1 --body hi"; git log -1 --format=%B | bash',
    "git grep --open-files-in-pager='gh pr comment 1 --body hi' x",
    "git -c alias.x='!gh pr comment 1 --body hi' x",
    "sed -n '1e gh pr comment 1 --body hi' x",
    "echo 'gh pr comment 1 --body hi' | sh",
    'declare -A ID=([guard]=123 [form]=456); for k in guard form; do gh api "repos/acme/app/pulls/5/comments/${ID[$k]}/replies" -f body=Fixed; done',
    'ids=(123 456); for i in 1 2; do gh api "repos/acme/app/pulls/5/comments/$ids[$i]/replies" -f body=Fixed; done',
    'ids=123,456; for id in ${(s:,:)ids}; do gh api "repos/acme/app/pulls/5/comments/$id/replies" -f body=Fixed; done',
    'read -r -d , n <<< "1,2"; gh api "repos/acme/app/pulls/$n/comments" -f body=x',
    'f=x/12; gh api "repos/acme/app/pulls/$f:t/comments" -f body=x',
    'u=$(gh api repos/acme/app/pulls/5 --jq .url); gh api "$u/reviews" -f event=APPROVE',
    'u=$(gh api repos/acme/app/pulls/5 --jq .base.repo.url); gh api -X DELETE "$u/pulls/comments/9"',
    'u=$(gh api repos/acme/app/pulls/5 --jq .url); gh api "$u/$KIND" -f event=APPROVE',
    'gh api "$GITHUB_API_URL/repos/acme/app/pulls/5/comments" -f body=x && echo ok',
    "python3 - <<'E'\nimport subprocess\nfor id, text in {1: 'a'}.items():\n  subprocess.run(['gh', 'api', f'repos/acme/app/pulls/5/comments/{id}/replies', '-f', f'body={text}'])\nE",
    "python3 - <<'E'\nimport subprocess\nfor id, text in {1: 'a'}.items():\n  subprocess.run(['gh', 'api', f'repos/acme/app/pulls/5/comments/{id}/replies', '-f', 'body=' + text])\nE",
    "GIT_EDITOR='gh pr comment 1 --body hi' git commit; ls",
    "git log -1 --format='gh pr comment 1 --body hi' --output=x.sh && ls",
    "git grep -nO'gh pr comment 1 --body hi' x && ls",
  ])("should deny a write that a script assembles or hides: %s", (command) => {
    expect(classifyReviewPublicationCommand(command, pluginRoot).decision).toBe(
      "deny",
    );
  });

  it.each([
    'for n in 1 2 3; do gh api "repos/acme/app/pulls/$n/comments" --jq ".[].id"; done',
    "PR=7; gh api repos/acme/app/pulls/$PR/reviews | jq '.[].state' | sort",
    "gh api repos/acme/app/pulls/1/reviews > reviews.json; jq length reviews.json",
    "gh api graphql -f query='query{repository(owner:\"acme\",name:\"app\"){pullRequest(number:1){reviewThreads(first:9){nodes{id isResolved}}}}}' 2>/dev/null",
    "Q=$(cat <<'E'\nquery($n:Int!){repository(owner:\"acme\",name:\"app\"){pullRequest(number:$n){reviewThreads(first:9){nodes{id}}}}}\nE\n)\nfor n in 1 2; do gh api graphql -f query=\"$Q\" -F n=$n; done; gh api repos/acme/app/pulls/1/comments",
    'x=$(gh api repos/acme/app/pulls/1/comments --jq length); echo "$x"',
    "diff <(gh api repos/acme/app/pulls/1/files --jq '.[].filename') <(gh api repos/acme/app/pulls/2/files --jq '.[].filename')",
    "gh api -X GET repos/acme/app/pulls/1/comments -f per_page=100 | jq length",
    "gh api -X PATCH repos/acme/app/pulls/1 -F body=@body.md --jq .id; gh api repos/acme/app/pulls/1/reviews --jq length",
    'count() { gh api "repos/acme/app/pulls/$1/comments" --jq length; }; count 1; count 2',
    "echo 1 2 | xargs -n1 -I{} gh api repos/acme/app/pulls/{}/comments --jq length",
    'if [ "$(gh api repos/acme/app/pulls/1/reviews --jq length)" -gt 0 ]; then echo reviewed; fi',
    "python3 - <<'E'\nimport json,subprocess\nprint(len(json.loads(subprocess.check_output(['gh','api','repos/acme/app/pulls/1/comments']))))\nE",
    "gh pr comment --help | head -5",
    "gh api repos/acme/app/pulls/1/comments --jq '.[] | select(.body | test(\"mutation|POST\"))'; date",
    "cat > query.sh <<'E'\nfor n in 1 2; do gh api repos/acme/app/pulls/$n/reviews; done\nE\nbash query.sh",
    "gh api repos/acme/app/issues/1/labels -f 'labels[]=x'; gh api repos/acme/app/pulls/1/reviews",
    "for n in {1..3}; do gh api repos/acme/app/pulls/$n/reviews --jq '.[].state'; done",
    'while IFS=, read -r n name; do gh api "repos/acme/app/pulls/$n/comments" --jq length; done < f.csv',
    'git commit -m "docs: explain why gh pr comment is refused"',
    'cd x && git add -A && git commit -m "docs: explain gh pr review" && git push',
    'git log --grep "gh pr comment"',
    'git -C x grep -n "gh pr comment" | head',
    'jj describe -m "docs: explain gh pr comment"',
    "sed -n '/gh pr comment/p' file",
    'echo "do not run gh pr comment"',
    'rtk git commit -m "docs: explain gh pr comment"',
    'rtk grep -rn "gh pr comment" plugins',
    'git --no-pager log --grep "gh pr comment"',
    'jj squash -m "docs: explain gh pr comment"',
    'u=repos/acme/app; gh api "$BASE/issues/5/comments" -f body=x; gh api $u/pulls/5/reviews',
    "gh api -X DELETE repos/acme/app/git/refs/heads/feat/a.b-c; gh api repos/acme/app/pulls/5/reviews",
  ])("should release a script that writes no review: %s", (command) => {
    expect(classifyReviewPublicationCommand(command, pluginRoot).decision).toBe(
      "ignore",
    );
  });

  it("should classify a script whose value doubles at every step", () => {
    const command = `gh api repos/acme/app/pulls/1/reviews; ${"a=$a$a; ".repeat(3000)}echo $a`;

    expect(classifyReviewPublicationCommand(command, pluginRoot).decision).toBe(
      "ignore",
    );
  });

  it("should allow only the canonical publisher invocation to bypass raw-write denial", () => {
    const publisher = `bun '${contractPath}' publish --approval '/tmp/approved review.json'`;

    expect(
      classifyReviewPublicationCommand(publisher, pluginRoot).decision,
    ).toBe("allow");
    expect(
      classifyReviewPublicationCommand(`rtk proxy ${publisher}`, pluginRoot)
        .decision,
    ).toBe("allow");
    expect(
      classifyReviewPublicationCommand(
        `bun ${contractPath} update --approval /tmp/a.json --review-id 91`,
        pluginRoot,
      ).decision,
    ).toBe("allow");
    expect(
      classifyReviewPublicationCommand("gh pr review 35 --approve").decision,
    ).toBe("deny");
    expect(
      classifyReviewPublicationCommand(
        `${publisher}; gh pr comment 35 --body Approved`,
        pluginRoot,
      ).decision,
    ).toBe("deny");
    expect(
      classifyReviewPublicationCommand(
        "bun /tmp/review-publication.ts publish --approval receipt.json",
        pluginRoot,
      ).decision,
    ).not.toBe("allow");
  });

  it("should recognize its own publisher when no plugin root is given", () => {
    const publisher = `bun '${contractPath}' publish --approval '/tmp/approved review.json'`;

    expect(classifyReviewPublicationCommand(publisher).decision).toBe("allow");
  });

  it.each(harnessCases)(
    "should emit a $harness denial before a shell transport can write",
    ({ harness, tool, field, roots }) => {
      const input = JSON.stringify({
        tool_name: tool,
        tool_input: {
          [field]: 'gh pr comment 35 --body "evidence receipt: APPROVE"',
        },
      });
      const result = runHook({ input, roots });
      const output = JSON.parse(result.stdout) as HookResult;

      expect(result.status).toBe(0);
      expect(output).toEqual(
        harness === "grok"
          ? { decision: "deny", reason: expect.any(String) }
          : {
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "deny",
                permissionDecisionReason: expect.any(String),
              },
            },
      );
      expect(executeTransportAfterHook(result)).toEqual([]);
    },
  );

  it("should let read-only shell traffic reach the transport", () => {
    const result = runHook({
      input: JSON.stringify({
        tool_name: "exec_command",
        tool_input: { cmd: "gh pr view 35" },
      }),
      roots: { PLUGIN_ROOT: pluginRoot },
    });

    expect({
      status: result.status,
      stdout: result.stdout,
      traffic: executeTransportAfterHook(result),
    }).toEqual({ status: 0, stdout: "", traffic: ["transport-executed"] });
  });

  it.each(["{", "{}", '{"tool_input":{}}'])(
    "should fail safely on malformed hook input: %s",
    (input) => {
      expect(
        executeTransportAfterHook(
          runHook({ input, roots: { PLUGIN_ROOT: pluginRoot } }),
        ),
      ).toEqual([]);
    },
  );

  it("should deny execution when the installed review contract is unavailable", () => {
    const result = runHook({
      input: JSON.stringify({
        tool_name: "Bash",
        tool_input: { command: "gh pr review 35 --approve" },
      }),
      roots: { PLUGIN_ROOT: "/missing-coding-plugin" },
    });

    expect(result.status).toBe(2);
    expect(executeTransportAfterHook(result)).toEqual([]);
  });

  it("should block the transport when no plugin root is set", () => {
    const result = runHook({
      input: JSON.stringify({
        tool_name: "Bash",
        tool_input: { command: "gh pr review 35 --approve" },
      }),
      roots: {},
    });

    expect(result.status).toBe(2);
    expect(executeTransportAfterHook(result)).toEqual([]);
  });

  it("should block when the native manifest points to an unavailable hook", () => {
    const missingRoot = mkdtempSync(join(tmpdir(), "review-hook-missing-"));
    try {
      const manifest = JSON.parse(
        readFileSync(join(pluginRoot, "hooks/hooks.json"), "utf8"),
      ) as {
        hooks: {
          PreToolUse: Array<{ hooks: Array<{ command: string }> }>;
        };
      };
      const command = manifest.hooks.PreToolUse[0]?.hooks[0]?.command;
      if (command === undefined) throw new Error("missing native hook command");
      const result = spawnSync("bash", ["-c", command], {
        encoding: "utf8",
        env: { ...process.env, PLUGIN_ROOT: missingRoot },
        input: JSON.stringify({
          tool_name: "Bash",
          tool_input: { command: "gh pr review 35 --approve" },
        }),
      });

      expect(result.status).toBe(2);
      expect(executeTransportAfterHook(result)).toEqual([]);
    } finally {
      rmSync(missingRoot, { recursive: true, force: true });
    }
  });

  it.each(["missing", "changed"] as const)(
    "should stop guarded publication before transport when its installed template is %s",
    (state) => {
      const directory = mkdtempSync(join(tmpdir(), "review-guard-publisher-"));
      try {
        const scripts = join(directory, "skills/pr/scripts");
        const templates = join(directory, "skills/pr/templates");
        cpSync(dirname(contractPath), scripts, { recursive: true });
        cpSync(join(pluginRoot, "scripts/gh"), join(directory, "scripts/gh"), {
          recursive: true,
        });
        cpSync(join(pluginRoot, "skills/pr/templates"), templates, {
          recursive: true,
        });
        const identity = {
          agent_id: "reviewer-session",
          capability: "independent-code-review",
          login: "reviewer",
        };
        const receipt = createReviewPublicationReceipt({
          contract_version: CONTRACT_VERSION,
          kind: "review",
          publisher: {
            agent_id: "publisher-session",
            capability: "publication-agent",
            login: "publisher",
          },
          reviewer: identity,
          semantic_approval: {
            approved: true,
            evidence_sha256: "a".repeat(64),
            reviewer_agent_id: identity.agent_id,
            reviewer_capability: identity.capability,
            reviewer_login: identity.login,
          },
          target: {
            base_oid: "2".repeat(40),
            base_ref: "main",
            head_oid: "1".repeat(40),
            host: "github.com",
            owner: "example",
            repo: "project",
            pr_author_login: "author",
            pull_number: 35,
          },
          review_context: {
            ci: {
              expected_checks: [
                { name: "test", workflow: ".github/workflows/ci.yml" },
              ],
              expected_sources_confirmed: true,
            },
            review_evidence_sha256: "a".repeat(64),
            zone: "green",
          },
          assessment: {
            alerts: {
              must_change: null,
              worth_considering: null,
              unanchored: null,
            },
            statistics: { files_changed: 1, additions: 1, deletions: 0 },
            previous_reports: [],
            verdict_sentence: "The boundary correction is ready.",
            findings: [],
            goal_alignment: "Meets the requested input boundary.",
            requirements_alignment: "Empty input remains supported.",
            intent_behavior: "The guard precedes indexing.",
            limitations: { entries: [], review_complete: true },
            minimality: {
              contract: "Task requirement: support empty input.",
              scope: { result: "within_scope", evidence: "Only the requested boundary changes." },
              implementation: { result: "minimal", evidence: "One guard is sufficient." },
              units: [{ location: "src/sequence.ts", purpose: "Handle empty input.", basis: "Task requirement: support empty input.", removal_impact: "Empty input would throw." }],
            },
            reuse: "Uses the existing parser.",
            standards: [
              {
                standard: "universal",
                scans: ["coding:standards/universal/scan.md"],
                rules: [{ id: "GEN-SAFE-04", result: "passes", evidence: null }],
                result: "passes",
                evidence: "The entrypoint checks empty input.",
              },
            ],
            substantive_verdict: "PASS",
            summary: "The guard fixes the empty-input boundary.",
            tests: {
              confidence: "convincing",
              execution: {
                status: "executed",
                evidence: "The empty-input test passed.",
              },
              sensitivity:
                "Removing the guard makes the empty-input test throw.",
            },
            trust_caps: [],
          },
        });
        const approvalPath = join(directory, "approval.json");
        const installedContract = join(scripts, "review-publication.ts");
        const templatePath = join(templates, "inline-review.md");
        const transportPath = join(directory, "transport.log");
        const executable = join(directory, "gh");
        writeFileSync(approvalPath, JSON.stringify(receipt));
        writeFileSync(
          executable,
          `#!/bin/sh\nprintf invoked > '${transportPath}'\nexit 1\n`,
          { mode: 0o755 },
        );
        if (state === "missing") rmSync(templatePath);
        else
          writeFileSync(
            templatePath,
            readFileSync(templatePath, "utf8").replace(
              "<!--",
              "<!-- Changed guidance.\n",
            ),
          );
        const hook = runHook({
          input: JSON.stringify({
            tool_name: "exec_command",
            tool_input: {
              cmd: `bun '${installedContract}' publish --approval '${approvalPath}'`,
            },
          }),
          roots: { PLUGIN_ROOT: directory },
        });

        expect(hook.status).toBe(0);
        expect(JSON.parse(hook.stdout)).toMatchObject({
          hookSpecificOutput: { permissionDecision: "allow" },
        });
        const publication = spawnSync(
          "bun",
          [installedContract, "publish", "--approval", approvalPath],
          {
            encoding: "utf8",
            env: { ...process.env, REVIEW_PUBLICATION_GH_BIN: executable },
          },
        );
        expect(publication.status).not.toBe(0);
        expect(existsSync(transportPath)).toBe(false);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
});

function runHook(params: {
  readonly input: string;
  readonly roots: Readonly<Record<string, string>>;
}): SpawnSyncReturns<string> {
  return spawnSync("bash", [hookPath], {
    encoding: "utf8",
    env: {
      ...process.env,
      CLAUDE_PLUGIN_ROOT: "",
      GROK_PLUGIN_ROOT: "",
      PLUGIN_ROOT: "",
      ...params.roots,
    },
    input: params.input,
  });
}

function executeTransportAfterHook(
  result: SpawnSyncReturns<string>,
): readonly string[] {
  if (result.status === 2) return [];
  const output =
    result.stdout.trim() === ""
      ? {}
      : (JSON.parse(result.stdout) as HookResult);
  if (
    output.decision === "deny" ||
    output.hookSpecificOutput?.permissionDecision === "deny"
  )
    return [];
  const transport = spawnSync(
    process.execPath,
    ["-e", 'process.stdout.write("transport-executed")'],
    { encoding: "utf8" },
  );
  if (transport.status !== 0) throw new Error(transport.stderr);
  return [transport.stdout];
}
