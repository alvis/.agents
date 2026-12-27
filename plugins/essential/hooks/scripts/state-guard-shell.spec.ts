import { describe, expect, it } from "vitest";

import { readShell } from "./state-guard-shell.ts";

import type { Word } from "./state-guard-shell.ts";

/**
 * renders a word, with every expansion in angle brackets
 * @param word the word
 * @returns the rendering
 */
function render(word: Word): string {
  return word
    .map((part) => {
      switch (part.kind) {
        case "text":
          return part.text;
        case "variable":
          return `<${part.name}>`;
        case "script":
          return `<${JSON.stringify(part.commands.map(({ words }) => words.map(render)))}>`;
        case "opaque":
          return `<${part.source}>`;
      }
    })
    .join("");
}

/**
 * reads a command into each simple command's rendered words
 * @param command the command
 * @returns the words
 */
function words(command: string): readonly (readonly string[])[] {
  return readShell(command).map((read) => read.words.map(render));
}

describe("fn:readShell", () => {
  it.each([
    ["a && b; c | d", [["a"], ["b"], ["c"], ["d"]]],
    ["echo 'x; y' \"z\\\"w\"", [["echo", "x; y", 'z"w']]],
    ["cat a\\ b", [["cat", "a b"]]],
    ["echo x > f", [["echo", "x", "f"]]],
    ["a \\\n b", [["a", "b"]]],
    ["echo '' b", [["echo", "", "b"]]],
    ["a # it's a comment\nb#c", [["a"], ["b#c"]]],
    ["echo $'it\\'s'", [["echo", "it's"]]],
  ])("should split %j", (command, expected) => {
    expect(words(command)).toEqual(expected);
  });

  it.each([
    ["echo '$A' \\$A \"$A\" ${A}x", [["echo", "$A", "$A", "<A>", "<A>x"]]],
    ["echo ${A:-b} $1 $?", [["echo", "<${A:-b}>", "<$1>", "<$?>"]]],
    ['echo "$(cat "a b" | wc)"', [["echo", '<[["cat","a b"],["wc"]]>']]],
    ["echo `cat a`", [["echo", '<[["cat","a"]]>']]],
    ["echo $((1 << 2))", [["echo", "<$((1 << 2))>"]]],
    ["echo 5$ $", [["echo", "5$", "$"]]],
  ])("should tell text from expansions in %j", (command, expected) => {
    expect(words(command)).toEqual(expected);
  });

  it("should keep a here-document's body with its command", () => {
    const [first, second] = readShell("cat > f <<'EOF'\nit's $A\nEOF\nls");

    expect(first?.words.map(render)).toEqual(["cat", "f"]);
    expect(first?.documents).toEqual([{ text: "it's $A", parts: [] }]);
    expect(second?.words.map(render)).toEqual(["ls"]);
  });

  it("should read the expansions of a here-document with a bare delimiter", () => {
    const [command] = readShell("cat <<-EOF\n\tit's $A \"\n\tEOF\n");

    expect(command?.documents.map(({ parts }) => render(parts))).toEqual(["\tit's <A> \""]);
  });

  it("should read a here-document inside a substitution", () => {
    expect(words("git commit -m \"$(cat <<'EOF'\ndon't (stop\nEOF\n)\" && ls")).toEqual([["git", "commit", "-m", '<[["cat"]]>'], ["ls"]]);
  });

  it("should not take a here-string for a here-document", () => {
    expect(words("cat <<< a\nb")).toEqual([["cat", "a"], ["b"]]);
  });

  it.each(["cat 'x", 'cat "x', "cat $(x", "cat ${x", "cat `x", "cat $((x"])("should throw on the unterminated %j", (command) => {
    expect(() => readShell(command)).toThrow("unterminated");
  });
});
