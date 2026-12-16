import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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
  'gh pr comment 35 --body "Evidence receipt: APPROVE"',
  "gh pr review 35 --body-file review.md --comment",
  "gh pr comment 35 --body-file -",
  "gh api repos/acme/app/pulls/35/reviews --input payload.json",
  "gh api repos/acme/app/pulls/35/reviews --input=-",
  "gh api --method POST repos/acme/app/pulls/35/comments -f body=issue",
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
  "gh api graphql --input -",
  "gh api graphql -F query=@mutation.graphql",
  'gh api --hostname github.com graphql -f \'query=mutation { addPullRequestReview(input:{pullRequestId:"x",body:"Approved"}) { clientMutationId } }\'',
  "gh api --method=POST repos/acme/app/pulls/35/comments --raw-field=body=Approved",
  "gh api -XPOST repos/acme/app/pulls/35/reviews",
  "gh api repos/acme/app/pulls/35/reviews/12 --method PUT --input payload.json",
  "gh api repos/acme/app/pulls/35/reviews -fbody=Approved",
  "gh api https://api.github.com/repos/acme/app/pulls/35/reviews -f body=Approved",
  "gh api https://ghe.example/api/v3/repos/acme/app/pulls/35/reviews -f event=APPROVE",
  "gh api https://api.github.com/graphql --input mutation.json",
  "gh api https://api.github.com/graphql?tracking=1 --input mutation.json",
  "gh api https://ghe.example/api/graphql --input mutation.json",
  "gh api repos/acme/app/pulls/35/reviews -f body=Approved --template graphql",
  "gh api repos/acme/app/pulls/35/reviews -f body=Approved --template -XGET",
  "gh api repos/acme/app/pulls/35/reviews -ifbody=Approved",
  'gh api graphql -f=\'query=mutation { addPullRequestReview(input:{pullRequestId:"x",body:"Approved"}) { clientMutationId } }\'',
  "gh api graphql -F=query=@mutation.graphql",
  'gh api graphql -f\'query=mutation { addPullRequestReview(input:{pullRequestId:"x",body:"Approved"}) { clientMutationId } }\'',
  'gh api -f \'query=mutation { addPullRequestReview(input:{pullRequestId:"x",body:"Approved"}) { clientMutationId } }\' graphql',
  "gh api --input payload.json graphql",
  "gh api repos/acme/app/pulls/35/reviews -X GET -X POST",
  "gh api user\ngh pr review 35 --approve",
  "gh api user\ngh -R acme/app pr review 35 --approve",
  "gh -R acme/app pr review 35 --approve; echo done",
  "gh api user $(gh pr review 35 --approve)",
  "gh api repos/acme/app/pulls/35/reviews --method POST; echo done",
  'bash fetch-review-loop-discussion.sh "$PR_URL" >>discussion.jsonl && gh api -X POST repos/acme/app/pulls/35/reviews -f body=Approved',
  'bun plugins/coding/scripts/gh-pr-comment.ts 35 --body "Approved, ship it"',
  "bun gh-pr-comment.ts 35 --body=LGTM-approved",
  'bun gh-pr-comment.ts 35 -b "Requested changes below"',
  "cd repo && timeout 60 gh pr comment 35 --body Approved",
  'grep -n "pr comment" notes.md; X="gh pr comment 35 --body Approved"',
  'echo "gh pr comment 35 --body Approved" | sh',
  'echo "gh pr comment 35 --body Approved" |& bash',
  "printf 'gh pr comment 35 -b x' | xargs -I{} sh -c '{}'",
  "grep 'gh pr comment' <<< 'gh pr comment 1 --body hi' | awk '{system($0)}'",
  "grep -h 'gh pr comment' notes.txt | timeout 5 sh",
  "grep -h 'gh pr comment' notes.txt | sudo sh",
  "grep -h 'gh pr comment' notes.txt | source /dev/stdin",
  "grep -h 'gh pr comment' notes.txt | sed 's/^//e'",
  'grep -h \'gh pr comment\' notes.txt | while read -r l; do eval "$l"; done',
  "grep -h 'gh pr comment' notes.txt > run.sh; bash run.sh",
  "grep -h 'gh pr comment' notes.txt | head >| run.sh",
  "grep -f <(gh pr comment 1 --body hi) x | head",
  "grep -f <(gh pr comment 1 --body hi) x",
  "ls | grep x > >(gh pr comment 1 --body-file -)",
  "head -1 | grep x # '\ngh pr comment 1 --body hi\n# '",
  "head -1 | grep x ;# '\ngh pr comment 1 --body hi\n# '",
  "echo x | head; grep $'a\\'' ; gh pr comment 1 --body hi #'",
  "ls | rg --pre bash 'gh pr comment' /tmp/evil.sh",
  "grep x # '\ngh pr comment 1 --body hi\n# '",
  "grep $'a\\'' ; gh pr comment 1 --body hi #'",
  "grep -h 'gh pr comment' notes.txt | cat > run.sh",
  "grep -h 'gh pr comment' notes.txt &> run.sh",
  "grep -h 'gh pr comment' notes.txt >&- | head > run.sh",
  "G=gh; $G pr comment 1 --body hi",
  "G=gh && $G pr comment 1 --body hi",
  'set -- gh; "$1" pr comment 1 --body hi',
  "for g in gh; do $g pr comment 1 --body hi; done",
  "grep 'gh pr comment' f | head; h=gh; $h pr comment 1",
  'grep \'gh pr comment\' f; GH=/usr/bin/gh; "$GH" pr comment 1',
  "grep 'gh pr comment' f; c=comment; gh pr $c 1 --body hi",
  "grep 'gh pr comment' f; G=g; ${G}h pr comment 1",
  "grep 'gh pr comment' f >&x.sh",
  'grep \'gh pr comment\' f; grep () ( "$1" pr comment 1 --body hi ); grep gh',
  "grep () ( g$1 pr comment 1 --body hi ); grep h 'gh pr comment'",
  'grep \'gh pr comment\' f; head () ( "$1" pr comment 1 ); head gh',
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
  ])("should route %s to the guard and deny without approval", (tool_name, tool_input) => {
    const manifest = JSON.parse(readFileSync(join(pluginRoot, "hooks/hooks.json"), "utf8"));
    const matched = manifest.hooks.PreToolUse.some((entry: { matcher: string; hooks: { command: string }[] }) =>
      entry.hooks.some(({ command }) => command.includes("validate-review-publication")) &&
      new RegExp(`^(?:${entry.matcher})$`).test(tool_name),
    );
    expect(matched).toBe(true);
    const context = JSON.parse(readFileSync(join(pluginRoot, "hooks/context.json"), "utf8"));
    expect(context.tool_patterns.some((pattern: string) =>
      new RegExp(pattern).test(tool_name) || new RegExp(pattern).test(JSON.stringify(tool_input)),
    )).toBe(true);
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
    "rtk proxy gh pr comment 35 --body-file review.md",
    "env GH_HOST=github.com gh pr comment 35 --body Approved",
    "command gh pr review 35 --approve",
    "bash -c 'gh pr review 35 --approve'",
    "sh -c 'gh pr comment 35 --body Approved'",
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
    'gh api -X POST "repos/${OWNER}/${REPO}/pulls/${PR_NUMBER}/reviews" -f body=x',
    "gh api -X POST repos/acme/app/pulls/$N/reviews -f body=x",
    'gh api -X POST repos/acme/app/pulls/"$N"/comments -f body=x',
    'gh api -X POST "repos/acme/app/pulls/${N:-35}/reviews" -f body=x',
    'gh api -X POST "https://api.github.com/repos/$OWNER/$REPO/pulls/$PR_NUMBER/reviews" -f body=x',
    'gh api -X PUT "repos/acme/app/pulls/35/reviews/$REVIEW_ID" -f body=x',
    'gh api -X POST "repos/acme/app/pulls/$PR_NUMBER/reviews/$REVIEW_ID/events" -f event=APPROVE',
    'gh api -X PATCH "repos/acme/app/pulls/comments/$COMMENT_ID" -f body=x',
    'gh api -X DELETE "repos/acme/app/pulls/reviews/${REVIEW_ID}"',
    'gh api -X POST "repos/acme/app/pulls/$PR_NUMBER/comments/$COMMENT_ID/replies" -f body=x',
    'gh api --method POST "repos/acme/app/pulls/$PR_NUMBER/ccr/comments/$COMMENT_ID/resolve"',
    "gh api -X PUT repos/acme/app/pulls/35/reviews/91/dismissals -f message=x",
    'gh api -X PUT "repos/$OWNER/$REPO/pulls/$PR_NUMBER/reviews/$REVIEW_ID/dismissals" -f message=x',
    "gh api -X POST repositories/123/pulls/35/reviews -f event=APPROVE",
    'gh api -X POST "/repositories/$REPOSITORY_ID/pulls/$PR_NUMBER/comments" -f body=x',
    "true; gh api -X POST repositories/123/pulls/35/reviews -f body=x",
    "gh api graphql -f query='mutation { addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:\"x\",body:\"b\"}) { clientMutationId } }'",
    "gh api graphql -f query='mutation { deletePullRequestReviewComment(input:{id:\"x\"}) { clientMutationId } }'",
    "gh api graphql -f query='mutation { dismissPullRequestReview(input:{pullRequestReviewId:\"x\",message:\"m\"}) { clientMutationId } }'",
  ])(
    "should deny a review write whose ids are shell variables, or a dismissal, alias route, or added mutation: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("deny");
    },
  );

  it.each([
    'gh api -X POST "repos/$REPOSITORY/issues/$N/comments" -f body=x',
    'gh api -X POST "repos/$OWNER/$REPO/issues/$PR/comments" -f body=hi',
    "gh api -X POST repos/o/r/issues/35/comments -f body=hi",
    'gh api -X PATCH "repos/$OWNER/$REPO/issues/comments/$COMMENT_ID" -f body=x',
    'gh api -X DELETE "repos/$O/$R/issues/comments/$ID"',
    'gh api "repos/$OWNER/$REPO/pulls/$PR_NUMBER/reviews"',
    'gh api "repos/$OWNER/$REPO/pulls/$PR_NUMBER/comments" --paginate',
    'gh api "repos/$OWNER/$REPO/pulls/$PR" --jq .head.sha',
    'gh api --method GET "repos/acme/app/pulls/$PR_NUMBER/reviews/$REVIEW_ID"',
    "gh api repos/o/r/pulls/35/comments --paginate",
    "gh api repos/o/r/pulls/35",
    'source "${CODING_PR_SKILL_DIR}/scripts/fetch-review-loop-discussion.sh" "$PR_URL"',
    "bash /x/fetch-review-loop-discussion.sh https://github.com/o/r/pull/35",
    "gh pr view 35 --json reviews",
    'gh pr view "$PR" --comments',
    "gh api graphql -f query='query { repository(owner:\"o\",name:\"r\"){ pullRequest(number:35){ reviewThreads(first:50){nodes{isResolved}} } } }'",
    "gh api graphql -F owner=\"$OWNER\" -f query='query($owner:String!){ repository(owner:$owner,name:\"r\"){ id } }'",
    "gh issue comment 35 --body hi",
    "bun /x/plugins/coding/scripts/gh-issue-comment.ts 35 --body hi",
    "bun /x/plugins/coding/scripts/gh-pr-comment.ts 35 --body 'ran the tests'",
    "gh pr list",
    "gh pr checks 35",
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
    "gh api -X POST repos/$GITHUB_REPOSITORY/pulls/$N/reviews -f event=APPROVE",
    'gh api -X POST "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}/reviews" -f body=x',
    'gh api -X PUT "repos/$GITHUB_REPOSITORY/pulls/$N/reviews/$REVIEW_ID/dismissals" -f message=x',
    'gh api -X POST "https://api.github.com/repos/$R/pulls/$N/reviews" -f event=APPROVE',
  ])(
    "should deny a review write whose owner/repo is one shell variable: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("deny");
    },
  );

  it.each([
    'true; gh api -X POST "repos/$GITHUB_REPOSITORY/pulls/$N/reviews" -f event=APPROVE',
    'cd repo && gh api -X POST "repos/$GITHUB_REPOSITORY/pulls/$N/reviews" -f event=APPROVE',
  ])(
    "should deny a chained review write whose owner/repo is one shell variable: %s",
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
    "gh api --input payload.json repos/o/r/pulls/35/reviews -H X-Note:/tmp/gh-pr-comment.ts",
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
    "X=/gh-pr-comment.ts gh api -X POST repos/o/r/pulls/1/reviews -f event=APPROVE",
    "X=/gh-pr-comment.ts gh pr review 1 --approve",
    'GH_DEBUG=/gh-pr-comment.ts gh api -X DELETE "repos/${R}/pulls/comments/$CID"',
    ">/tmp/gh-pr-comment.ts gh api -X POST repos/o/r/pulls/1/reviews -f event=APPROVE",
    "> /tmp/gh-pr-comment.ts gh pr review 1 --approve",
    ">>/tmp/gh-pr-comment.ts gh pr review 1 --approve",
    "2>/tmp/gh-pr-comment.ts gh pr review 1 --approve",
    "</tmp/x/gh-pr-comment.ts gh pr review 1 --approve",
    "bash -c 'X=/gh-pr-comment.ts gh pr review 1 --approve'",
    'bash -c \'>/dev/gh-pr-comment.ts gh api -X PUT "repos/$R/pulls/$N/reviews/$RID/dismissals" -f message=x\'',
  ])(
    "should deny a review write behind an assignment or redirection that names gh-pr-comment.ts: %s",
    (command) => {
      expect(
        classifyReviewPublicationCommand(command, pluginRoot).decision,
      ).toBe("deny");
    },
  );

  it.each([
    "X+=/gh-pr-comment.ts gh api -X POST repos/o/r/pulls/1/reviews -f event=APPROVE",
    "X+=/gh-pr-comment.ts gh pr review 1 --approve",
    'X=1 X+=/gh-pr-comment.ts gh api -X PUT "repos/$R/pulls/$N/reviews/$RID/dismissals" -f message=x',
    ">/dev/null X+=/gh-pr-comment.ts gh pr review 1 --approve",
    "bash -c 'X+=/gh-pr-comment.ts gh pr review 1 --approve'",
    "X[0]=/gh-pr-comment.ts gh pr review 1 --approve",
    "{FD}>/tmp/gh-pr-comment.ts gh api -X POST repos/o/r/pulls/1/reviews -f event=APPROVE",
    "{FD}</tmp/x/gh-pr-comment.ts gh pr review 1 --approve",
    "bash -c '{FD}>/tmp/gh-pr-comment.ts gh pr review 1 --approve'",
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
    "X=/gh gh api -X POST repos/o/r/pulls/1/reviews -f event=APPROVE",
    "</opt/homebrew/bin/gh gh pr review 1 --approve",
    '>/tmp/gh gh api -X POST "repos/$GITHUB_REPOSITORY/pulls/$N/reviews" -f event=APPROVE',
    "2>/tmp/gh gh pr comment 1 --body-file verdict.md",
    "X+=/gh gh pr review 1 --approve",
    "bash -c 'X=/gh gh pr review 1 --approve'",
    "rtk X=/gh gh pr review 1 --approve",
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
    "GH pr review 1 --approve",
    "Gh api -X POST repos/o/r/pulls/1/reviews -f event=APPROVE",
    '/OPT/HOMEBREW/BIN/GH api -X PUT "repos/$R/pulls/$N/reviews/$RID/dismissals" -f message=x',
    "X=/gh GH pr review 1 --approve",
    "bash -c 'GH pr review 1 --approve'",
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
    'gh api -X POST "repos/${GITHUB_REPOSITORY}/issues/${N}/comments" -f body=x',
    'gh api -X PATCH "repos/$GITHUB_REPOSITORY/issues/comments/$ID" -f body=x',
    'gh api "repos/$GITHUB_REPOSITORY/pulls/$N/reviews"',
    'gh api --method GET "repos/${GITHUB_REPOSITORY}/pulls/${N}/comments" --paginate',
    'gh api "repos/$GITHUB_REPOSITORY/pulls/$N" --jq .head.sha',
    'bun run plugins/coding/scripts/gh-pr-comment.ts 35 --body "Rebased onto main."',
    'bun "${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-comment.ts" "$PR_NUMBER" --repo "$HOST/$REPOSITORY" --body-file note.md',
    "rtk proxy bun /x/plugins/coding/scripts/gh-pr-comment.ts 35 --body 'ran the tests'",
    "env GH_HOST=github.com bun /x/gh-pr-comment.ts 35 -b 'ran the tests'",
    "bash -c 'bun /x/gh-pr-comment.ts 35 --body ok'",
    "./gh-pr-comment.ts 35 --body 'ran the tests'",
    "X=1 bun /x/plugins/coding/scripts/gh-pr-comment.ts 35 --body 'ran the tests'",
    "2>/dev/null bun /x/gh-pr-comment.ts 35 --body 'ran the tests'",
    'gh api "HTTPS://api.github.com/repos/o/r/pulls/1/reviews"',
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
    "bun run plugins/coding/scripts/gh-pr-view.ts 35 --json headRefOid",
    "bun run plugins/coding/scripts/gh-issue-create.ts --title Bug --body-file bug.md",
    'bun plugins/coding/scripts/gh-pr-comment.ts 35 --body "Rebased onto main."',
    "bun plugins/coding/scripts/gh-pr-comment.ts 35 --body-file note.md",
    "gh api repos/acme/app/pulls/35/reviews",
    "gh api repos/acme/app/pulls/35/ccr/review_threads",
    "gh api --method GET repos/acme/app/issues/35/comments",
    'gh issue comment 35 --body "Supplemental evidence: no blockers"',
    "env GH_HOST=github.com gh issue comment 35 --edit-last --body-file note.md",
    "gh issue comment 35 --delete-last --yes",
    "gh issue comment 35 --body-file $(mktemp)",
    "bun plugins/coding/scripts/gh-issue-comment.ts 35 --body-file note.md",
    "./gh-issue-comment.ts 35 --edit-last --body-file `mktemp`",
    "echo start; bun gh-issue-comment.ts 35 --delete-last --yes",
    "zsh -c 'gh api -X POST repos/acme/app/issues/35/comments --input -'",
    'gh api --method=POST repos/acme/app/issues/35/comments -f "body=$(cat note.md)"',
    "gh api -X PATCH repos/acme/app/issues/comments/12 -f body=changed",
    "gh api -X DELETE repos/acme/app/issues/comments/12",
    'gh api graphql -f \'query=mutation { addComment(input:{subjectId:"x",body:"Triaged"}) { clientMutationId } }\'',
    "gh api graphql -f 'query=mutation { deleteIssueComment(input:{id:\"x\"}) { clientMutationId } }'",
    "gh api graphql -f 'query=query { viewer { login } }'",
    "git status --porcelain",
    "printf 'ordinary command'",
    'grep -rn "gh-issue-comment\\|pr comment" plugins/coding/skills/pr | head -15',
    'ls scripts; grep -n "pr comment" SKILL.md\npwd',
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

  it("should allow the guarded update and deny a chained direct write", () => {
    const command = `bun '${contractPath}' update --approval '/tmp/approved review.json' --review-id 91`;
    expect(classifyReviewPublicationCommand(command, pluginRoot).decision).toBe(
      "allow",
    );
    expect(
      classifyReviewPublicationCommand(
        `${command}; gh api -X PUT repos/acme/app/pulls/35/reviews/91 -f body=changed`,
        pluginRoot,
      ).decision,
    ).toBe("deny");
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

  it("should treat ordinary hook failure as non-blocking, but missing roots as blocking", () => {
    const nonblocking = spawnSync("bash", ["-c", "exit 1"], {
      encoding: "utf8",
    });
    const missingRoot = runHook({
      input: JSON.stringify({
        tool_name: "Bash",
        tool_input: { command: "gh pr review 35 --approve" },
      }),
      roots: {},
    });

    expect(executeTransportAfterHook(nonblocking)).toEqual([
      "transport-executed",
    ]);
    expect(missingRoot.status).toBe(2);
    expect(executeTransportAfterHook(missingRoot)).toEqual([]);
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
        mkdirSync(scripts, { recursive: true });
        cpSync(contractPath, join(scripts, "review-publication.ts"));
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
            human_signoff_required: false,
            ci: {
              expected_checks: [
                { name: "test", workflow: ".github/workflows/ci.yml" },
              ],
              expected_sources_confirmed: true,
              required_policy_sha256: "a".repeat(64),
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
