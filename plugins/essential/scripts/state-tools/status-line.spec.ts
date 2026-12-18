import { describe, expect, it } from "vitest";

import { formatStatusLine, parseStatusLine, serializeReply } from "./status-line.ts";

import type { ParsedStatus, Reply } from "./status-line.ts";

const request = "6a7ea0d6-4015-4abe-a3fc-30bf94cdd0f7";

/** each reply shape the state tools send, with the text and parsed fields it must produce */
const examples: readonly { readonly name: string; readonly reply: Reply; readonly text: string; readonly parsed: ParsedStatus }[] = [
  {
    name: "a plain read",
    reply: { status: { code: "ok", effect: "unchanged" }, text: "overview\nState overview" },
    text: "ok · unchanged\noverview\nState overview",
    parsed: { code: "ok", effect: "unchanged" },
  },
  {
    name: "a keyed write with an attached read",
    reply: { status: { code: "ok", effect: "committed", requestId: request, reads: ["ok"] }, text: "updated · atlas-billing state r9" },
    text: `ok · committed · request=${request} · reads=ok\nupdated · atlas-billing state r9`,
    parsed: { code: "ok", effect: "committed", request, reads: ["ok"] },
  },
  {
    name: "a replayed historical receipt",
    reply: { status: { code: "already_committed", effect: "committed", requestId: request, replayed: true, historical: true, originalCode: "ok" }, text: "" },
    text: `already_committed · committed · request=${request} · replayed · historical · original=ok`,
    parsed: { code: "already_committed", effect: "committed", request, replayed: true, historical: true, original: "ok" },
  },
  {
    name: "a mixed batch",
    reply: { status: { code: "mixed", effect: "unchanged", items: ["ok", "not_found"], recovery: "Retry only failed items" }, text: "## 1 · ok\nstream · phase: working" },
    text: "mixed · unchanged · items=ok,not_found · recovery=Retry only failed items\n## 1 · ok\nstream · phase: working",
    parsed: { code: "mixed", effect: "unchanged", items: ["ok", "not_found"], recovery: "Retry only failed items" },
  },
  {
    name: "a lost lease whose prose repeats the code",
    reply: {
      status: { code: "lease_lost", effect: "unchanged", leaseState: "expired", recovery: "Check holder and expiry before retrying" },
      text: "lease_lost · message-notifications's lease names this session as owner but expired\nsecond line · kept",
      isError: true,
    },
    text: "lease_lost · unchanged · lease=expired · recovery=Check holder and expiry before retrying\nmessage-notifications's lease names this session as owner but expired\nsecond line · kept",
    parsed: { code: "lease_lost", effect: "unchanged", lease: "expired", recovery: "Check holder and expiry before retrying" },
  },
  {
    name: "an overview write past its soft limit with stale rows",
    reply: { status: { code: "ok", effect: "committed", stale: ["atlas-billing", "ledger-sync"], warning: "overview.mdcx is 17,000 bytes, over its 16,384-byte soft limit" }, text: "ok · overview r3" },
    text: "ok · committed · stale=atlas-billing,ledger-sync · warning=overview.mdcx is 17,000 bytes, over its 16,384-byte soft limit\noverview r3",
    parsed: { code: "ok", effect: "committed", stale: ["atlas-billing", "ledger-sync"], warning: "overview.mdcx is 17,000 bytes, over its 16,384-byte soft limit" },
  },
];

describe("fn:serializeReply", () => {
  it.each(examples)("should send $name as one text item led by its status line", ({ reply, text }) => {
    expect(serializeReply(reply)).toEqual({ content: [{ type: "text", text }], ...(reply.isError ? { isError: true } : {}) });
  });

  it("should strip only a leading repeat of the code from the prose", () => {
    const status = { code: "stale", effect: "unchanged" };

    expect([
      serializeReply({ status, text: "stale · field moved · stale · kept" }).content[0]?.text,
      serializeReply({ status, text: "stalemate · kept" }).content[0]?.text,
      serializeReply({ status, text: "dry run · kept" }).content[0]?.text,
    ]).toEqual(["stale · unchanged\nfield moved · stale · kept", "stale · unchanged\nstalemate · kept", "stale · unchanged\ndry run · kept"]);
  });

  it("should add no structured content or other top-level keys", () => {
    expect(Object.keys(serializeReply({ status: { code: "refused", effect: "unchanged" }, text: "refused · no", isError: true }))).toEqual(["content", "isError"]);
  });
});

describe("fn:parseStatusLine", () => {
  it.each(examples)("should read back the fields of $name", ({ reply, parsed }) => {
    const text = serializeReply(reply).content[0]?.text ?? "";

    expect([parseStatusLine(text), parseStatusLine(formatStatusLine(reply.status))]).toEqual([parsed, parsed]);
  });

  it("should keep a recovery that runs to the end of the line whole", () => {
    expect(parseStatusLine("stale · unchanged · recovery=Read current fields and revise expect\nstale · body")).toEqual({ code: "stale", effect: "unchanged", recovery: "Read current fields and revise expect" });
  });
});

describe("fn:formatStatusLine", () => {
  it("should fold newlines and separators out of every value", () => {
    const line = formatStatusLine({ code: "lease_lost", effect: "unchanged", leaseState: "a · b\nc", items: ["ok · x", "y,z"], recovery: "Wait · then\r\nretry" });

    expect([line, line.includes("\n"), parseStatusLine(line)]).toEqual([
      "lease_lost · unchanged · items=ok - x,y z · lease=a - b c · recovery=Wait - then retry",
      false,
      { code: "lease_lost", effect: "unchanged", items: ["ok - x", "y z"], lease: "a - b c", recovery: "Wait - then retry" },
    ]);
  });
});
