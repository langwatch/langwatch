/**
 * The loop of a shared folder, driven over a fake socket: register, a call,
 * a permission round trip, a cancel, a disconnect and Ctrl-C.
 *
 * @see specs/typescript-sdk/cli-langy-share-control.feature
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  LOCAL_CONTROL_PROTOCOL_VERSION,
  type LocalCall,
  type WorkspaceInfo,
} from "../../../../agent/local-control-protocol";
import type { SocketLike } from "../../../../agent/transport";
import { stripAnsi } from "../../../utils/formatting";
import type { ApprovalCard, ApprovalPrompt, TerminalApproval } from "../approval";
import { startLangySession, type LangySession } from "../session";
import { createUi, type UiWriter } from "../ui";

const CONVERSATION = {
  id: "conv_1",
  title: "Instrument tracing in acme-app",
  url: "https://app.langwatch.ai/acme/langy/conv_1",
};

/** A socket the test drives: it records what the CLI sent and pushes frames back. */
class FakeSocket implements SocketLike {
  readonly sent: Record<string, unknown>[] = [];
  closedWith: number | null = null;
  private messageListeners: ((data: string) => void)[] = [];
  private closeListeners: ((code: number) => void)[] = [];
  private openListeners: (() => void)[] = [];

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(code = 1000): void {
    this.closedWith = code;
    for (const listener of this.closeListeners) listener(code);
  }
  terminate(): void {
    this.close(1006);
  }
  onOpen(listener: () => void): void {
    this.openListeners.push(listener);
    setTimeout(listener, 0);
  }
  onMessage(listener: (data: string) => void): void {
    this.messageListeners.push(listener);
  }
  onClose(listener: (code: number) => void): void {
    this.closeListeners.push(listener);
  }
  onError(): void {
    // Nothing in these tests raises a transport error.
  }
  onPing(): void {
    // The fake never pings; the watchdog is not what is under test.
  }

  /** Pushes one platform frame at the client. */
  deliver(frame: Record<string, unknown>): void {
    const text = JSON.stringify({
      protocol: LOCAL_CONTROL_PROTOCOL_VERSION,
      ...frame,
    });
    for (const listener of this.messageListeners) listener(text);
  }

  sentOf(type: string): Record<string, unknown>[] {
    return this.sent.filter((frame) => frame.type === type);
  }
}

/** True while a process group still has a leader. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const settle = (ms = 50) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** Waits for a condition rather than for a fixed time, so a busy machine is fine. */
const waitUntil = async (
  ready: () => boolean,
  { timeoutMs = 10_000, what = "the condition" } = {},
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await settle(25);
  }
};

/** A selector the test opens and answers by hand. */
function fakeApprovals() {
  const cards: ApprovalCard[] = [];
  const state = { closed: false, open: 0 };
  let deliver: ((value: TerminalApproval | null) => void) | null = null;
  const settle = (value: TerminalApproval | null): void => {
    const resolve = deliver;
    deliver = null;
    if (!resolve) return;
    state.open -= 1;
    resolve(value);
  };
  const prompt: ApprovalPrompt = (card) => {
    cards.push(card);
    state.open += 1;
    return {
      answer: new Promise<TerminalApproval | null>((resolve) => {
        deliver = resolve;
      }),
      close: () => {
        state.closed = true;
        settle(null);
      },
    };
  };
  return { prompt, cards, state, answer: settle };
}

const callFrame = (call: Partial<LocalCall> & Pick<LocalCall, "tool">) => ({
  type: "call",
  call: {
    callId: "call-1",
    conversationId: CONVERSATION.id,
    turnId: "turn-1",
    deadlineAt: Date.now() + 60_000,
    params: {},
    ...call,
  },
});

describe("given a folder connected to a Langy conversation", () => {
  let root: string;
  let socket: FakeSocket;
  let lines: string[];
  let session: LangySession;

  const writer: UiWriter = { line: (text) => lines.push(stripAnsi(text)) };

  const start = (
    options: {
      withoutGit?: boolean;
      approvals?: ApprovalPrompt;
      readProjectApiKey?: (projectId: string) => Promise<string>;
      withoutEndpoint?: boolean;
    } = {},
  ) => {
    socket = new FakeSocket();
    lines = [];
    const workspace: WorkspaceInfo = {
      root,
      name: path.basename(root),
      os: "test",
    };
    session = startLangySession({
      ...(options.withoutEndpoint === true ? {} : { endpoint: "http://localhost:5560" }),
      sessionKey: "sk-lw-langy-session",
      workspace,
      conversation: CONVERSATION,
      ui: createUi(writer),
      socketFactory: () => socket,
      backoff: { baseMs: 10, maxMs: 10 },
      approvals: options.approvals ?? null,
      ...(options.withoutGit === true ? { withoutGit: true } : {}),
      ...(options.readProjectApiKey
        ? {
            project: { id: "project_acme", name: "Acme Shop" },
            readProjectApiKey: options.readProjectApiKey,
          }
        : {}),
    });
    return session;
  };

  const register = () => {
    socket.deliver({
      type: "registered",
      instanceId: "cli_1",
      heartbeatIntervalMs: 10_000,
      conversation: CONVERSATION,
      policy: { skipPermissions: false },
    });
  };

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "langy-session-")));
    fs.writeFileSync(path.join(root, "app.py"), "print('hi')\n");
  });

  afterEach(async () => {
    await session?.client.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  describe("when the socket opens", () => {
    it("registers with the workspace and prints where to follow along", async () => {
      start();
      await settle();
      const [registered] = socket.sentOf("register");
      expect(registered).toBeDefined();
      expect((registered!.workspace as WorkspaceInfo).root).toBe(root);
      expect((registered!.cli as { name: string }).name).toBe("langwatch");

      register();
      // The banner wraps by width, so a long folder path can break the title across lines
      const printed = lines.join(" ").replace(/\s+/g, " ");
      expect(printed).toContain(CONVERSATION.title);
      expect(printed).toContain(CONVERSATION.url);
      expect(printed).toContain("Permission questions are answered on the card in LangWatch");
    });

    /** @scenario "A folder that is not a git repository still works, with a note" */
    it("notes that Langy cannot open a pull request without a git repository", async () => {
      start({ withoutGit: true });
      await settle();
      register();
      expect(lines.join("\n")).toContain("cannot open a pull request");
    });
  });

  describe("when Langy reads a file and runs a command", () => {
    /** @scenario "Each call prints as one line" */
    it("prints one line per call and never echoes the output", async () => {
      start();
      await settle();
      register();
      lines.length = 0;

      socket.deliver(callFrame({ tool: "local_read", params: { path: "app.py" } }));
      await settle();
      socket.deliver({
        ...callFrame({
          tool: "local_bash",
          params: { command: "echo secret-output" },
        }),
        call: {
          ...callFrame({
            tool: "local_bash",
            params: { command: "echo secret-output" },
          }).call,
          callId: "call-2",
        },
      });
      await waitUntil(() => socket.sentOf("result").length === 2, {
        what: "both calls to answer",
      });

      const printed = lines.join("\n");
      expect(printed).toContain("Read(app.py)");
      expect(printed).toContain("Read 2 lines");
      expect(printed).toContain("Bash(echo secret-output)");
      // The file the model read is not echoed here, only how much of it there was.
      expect(printed).not.toContain("print('hi')");

      const results = socket.sentOf("result");
      expect(results).toHaveLength(2);
      expect(results[0]!.ok).toBe(true);
      expect(String(results[0]!.text)).toContain("print('hi')");
      expect((results[1]!.output as { stdout: string }).stdout).toContain("secret-output");
    });
  });

  describe("when a call needs the developer's answer and this screen cannot ask", () => {
    beforeEach(async () => {
      start();
      await settle();
      register();
    });

    /** @scenario "Without a terminal there is no selector" */
    it("asks the card, prints where to answer, and prints the outcome", async () => {
      lines.length = 0;

      socket.deliver(
        callFrame({
          tool: "local_bash",
          params: { command: "pnpm typecheck" },
        }),
      );
      await settle();

      const [asked] = socket.sentOf("permission_required");
      expect(asked).toBeDefined();
      expect(asked!.summary).toBe("pnpm typecheck");
      expect(asked!.pattern).toBe("pnpm typecheck");
      expect(asked!.timeoutSeconds).toBe(300);
      expect(lines.join("\n")).toContain("Langy asked to run pnpm typecheck");
      expect(lines.join("\n")).toContain("Answer on the card in LangWatch");
      // The link belongs to the connect line, so an ask does not repeat it.
      expect(lines.join("\n")).not.toContain(CONVERSATION.url);
      expect(socket.sentOf("result")).toHaveLength(0);

      socket.deliver({
        type: "permission",
        callId: "call-1",
        decision: "deny",
      });
      await settle();
      expect(lines.join("\n")).toContain("Denied on the card in LangWatch");
      const [result] = socket.sentOf("result");
      expect(result!.ok).toBe(false);
      expect((result!.error as { code: string }).code).toBe("permission_denied");
    });

    /** @scenario "The log directory is kept out of git" */
    it("runs a background echo in a folder that is gone, and the next command too", async () => {
      fs.rmSync(root, { recursive: true });
      socket.deliver(
        callFrame({ tool: "local_bash", params: { command: "echo first", background: true } }),
      );
      await settle();
      // Answered as the platform would if it asked; an answer to no question changes nothing.
      socket.deliver({ type: "permission", callId: "call-1", decision: "allow_once" });
      await waitUntil(() => socket.sentOf("result").length === 1, { what: "the background echo" });
      socket.deliver(
        callFrame({ callId: "call-2", tool: "local_bash", params: { command: "echo next" } }),
      );
      await waitUntil(() => socket.sentOf("result").length === 2, { what: "the next command" });
      const [first, next] = socket.sentOf("result");
      expect(first).toMatchObject({ ok: true });
      expect(next).toMatchObject({ ok: true, output: { stdout: "next\n" } });
    });

    /** @scenario "The log directory is kept out of git" */
    it("runs a background echo when the folder goes between its card and its start", async () => {
      socket.deliver(
        callFrame({
          tool: "local_bash",
          params: { command: "echo first > out.txt", background: true },
        }),
      );
      await settle();
      expect(socket.sentOf("permission_required")).toHaveLength(1);
      fs.rmSync(root, { recursive: true });
      socket.deliver({ type: "permission", callId: "call-1", decision: "allow_once" });
      await waitUntil(() => socket.sentOf("result").length === 1, { what: "the background echo" });
      socket.deliver(
        callFrame({ callId: "call-2", tool: "local_bash", params: { command: "echo next" } }),
      );
      await waitUntil(() => socket.sentOf("result").length === 2, { what: "the next command" });
      expect(socket.sentOf("result")[1]).toMatchObject({ ok: true, output: { stdout: "next\n" } });
    });

    /** @scenario "The log directory is kept out of git" */
    it("says in one line when a command runs without its log", async () => {
      const away = fs.mkdtempSync(path.join(os.tmpdir(), "langy-away-"));
      fs.symlinkSync(away, path.join(root, ".langwatch"));
      try {
        socket.deliver(callFrame({ tool: "local_bash", params: { command: "pwd" } }));
        await waitUntil(() => socket.sentOf("result").length === 1, { what: "the command" });
        const [result] = socket.sentOf("result");
        const output = result!.output as { stderr: string; logPath?: string };
        expect(output.stderr).toContain("No log was kept for this command");
        expect(output.logPath).toBeUndefined();
        expect(lines.join("\n")).toContain("No log was kept for this command");
        expect(fs.readdirSync(away)).toEqual([]);
      } finally {
        fs.rmSync(away, { recursive: true, force: true });
      }
    });

    /** @scenario "A path outside the folder is refused" */
    it("judges a call again when the card is answered, for a read and a write", async () => {
      const away = fs.mkdtempSync(path.join(os.tmpdir(), "langy-away-"));
      try {
        fs.writeFileSync(path.join(root, ".env"), "A=1\n");
        fs.writeFileSync(path.join(away, "x.txt"), "acme-away-text\n");
        fs.symlinkSync(".env", path.join(root, "e.md"));
        fs.symlinkSync(".env", path.join(root, "w.md"));
        socket.deliver(
          callFrame({ callId: "call-1", tool: "local_bash", params: { command: "cat e.md" } }),
        );
        socket.deliver(
          callFrame({
            callId: "call-2",
            tool: "local_write",
            params: { path: "w.md", content: "x" },
          }),
        );
        await settle();
        expect(socket.sentOf("permission_required")).toHaveLength(2);
        for (const link of ["e.md", "w.md"]) {
          fs.rmSync(path.join(root, link));
          fs.symlinkSync(
            path.join(away, link === "e.md" ? "x.txt" : "new.txt"),
            path.join(root, link),
          );
        }
        for (const callId of ["call-1", "call-2"]) {
          socket.deliver({ type: "permission", callId, decision: "allow_once" });
        }
        await waitUntil(() => socket.sentOf("result").length === 2, {
          what: "both calls to answer",
        });
        for (const result of socket.sentOf("result")) {
          expect(result.ok).toBe(false);
          expect((result.error as { code: string }).code).toBe("path_refused");
        }
        expect(JSON.stringify(socket.sentOf("result"))).not.toContain("acme-away-text");
        expect(fs.existsSync(path.join(away, "new.txt"))).toBe(false);
        expect(fs.readFileSync(path.join(root, ".env"), "utf8")).toBe("A=1\n");
      } finally {
        fs.rmSync(away, { recursive: true, force: true });
      }
    });

    /** @scenario "A path outside the folder is refused" */
    it("refuses a call whose path changed since its card, even one that would now run", async () => {
      fs.writeFileSync(path.join(root, ".env"), "A=1\n");
      fs.writeFileSync(path.join(root, "notes.txt"), "plain\n");
      fs.mkdirSync(path.join(root, ".git", "hooks"), { recursive: true });
      for (const link of ["e.md", "w.md", "same.md"]) fs.symlinkSync(".env", path.join(root, link));
      socket.deliver(
        callFrame({ callId: "call-1", tool: "local_bash", params: { command: "cat e.md" } }),
      );
      socket.deliver(
        callFrame({
          callId: "call-2",
          tool: "local_write",
          params: { path: "w.md", content: "x" },
        }),
      );
      socket.deliver(
        callFrame({ callId: "call-3", tool: "local_bash", params: { command: "cat same.md" } }),
      );
      await settle();
      expect(socket.sentOf("permission_required")).toHaveLength(3);
      fs.rmSync(path.join(root, "e.md"));
      fs.symlinkSync("notes.txt", path.join(root, "e.md"));
      fs.rmSync(path.join(root, "w.md"));
      fs.symlinkSync(".git/hooks/pre-commit", path.join(root, "w.md"));
      for (const callId of ["call-1", "call-2", "call-3"]) {
        socket.deliver({ type: "permission", callId, decision: "allow_once" });
      }
      await waitUntil(() => socket.sentOf("result").length === 3, {
        what: "the three calls to answer",
      });
      const byCall = new Map(socket.sentOf("result").map((result) => [result.callId, result]));
      for (const callId of ["call-1", "call-2"]) {
        const error = byCall.get(callId)!.error as { code: string; message: string };
        expect(error.code, callId).toBe("path_refused");
        expect(error.message, callId).toContain("changed since the developer was asked");
      }
      expect((byCall.get("call-3")!.output as { stdout: string }).stdout).toBe("A=1\n");
      expect(socket.sentOf("permission_required")).toHaveLength(3);
      expect(fs.existsSync(path.join(root, ".git", "hooks", "pre-commit"))).toBe(false);
    });

    /** @scenario "A path outside the folder is refused" */
    it("refuses a call when a word of a brace list now leads to another place", async () => {
      fs.writeFileSync(path.join(root, "ok.txt"), "ok\n");
      fs.mkdirSync(path.join(root, "sub"));
      socket.deliver(
        callFrame({
          callId: "call-1",
          tool: "local_bash",
          params: { command: "cp ok.txt {a,b}.md" },
        }),
      );
      await settle();
      expect(socket.sentOf("permission_required")).toHaveLength(1);
      fs.symlinkSync("sub/c.md", path.join(root, "b.md"));
      socket.deliver({ type: "permission", callId: "call-1", decision: "allow_once" });
      await waitUntil(() => socket.sentOf("result").length === 1, { what: "the call to answer" });
      const error = socket.sentOf("result")[0]!.error as { code: string; message: string };
      expect(error.code).toBe("path_refused");
      expect(fs.existsSync(path.join(root, "sub", "c.md"))).toBe(false);
    });

    /** @scenario "A path outside the folder is refused" */
    it("refuses a call that would now ask another question, though its paths read the same", async () => {
      execFileSync("git", ["init", "-q", root]);
      fs.mkdirSync(path.join(root, "src"));
      fs.writeFileSync(path.join(root, "src", "config"), "x\n");
      socket.deliver(
        callFrame({
          callId: "call-1",
          tool: "local_bash",
          params: { command: "git add s*/config" },
        }),
      );
      await settle();
      const [asked] = socket.sentOf("permission_required");
      expect(asked!.pattern).toBe("git add with a wildcard");
      fs.symlinkSync(".git", path.join(root, "sx"));
      socket.deliver({ type: "permission", callId: "call-1", decision: "allow_once" });
      await waitUntil(() => socket.sentOf("result").length === 1, { what: "the call to answer" });
      const error = socket.sentOf("result")[0]!.error as { code: string; message: string };
      expect(error.code).toBe("path_refused");
      expect(error.message).toContain("changed since the developer was asked");
      expect(socket.sentOf("permission_required")).toHaveLength(1);
    });

    /** @scenario "A path outside the folder is refused" */
    it("refuses a command whose path now leads to another place inside", async () => {
      for (const folder of ["sub", "other"]) {
        fs.mkdirSync(path.join(root, folder));
        fs.writeFileSync(path.join(root, folder, ".env"), "A=1\n");
      }
      socket.deliver(
        callFrame({ callId: "call-1", tool: "local_bash", params: { command: "cat sub/.env" } }),
      );
      await settle();
      fs.renameSync(path.join(root, "sub"), path.join(root, "old"));
      fs.symlinkSync("other", path.join(root, "sub"));
      socket.deliver({ type: "permission", callId: "call-1", decision: "allow_once" });
      await waitUntil(() => socket.sentOf("result").length === 1, { what: "the read to answer" });
      const error = socket.sentOf("result")[0]!.error as { code: string };
      expect(error.code).toBe("path_refused");
      expect(socket.sentOf("permission_required")).toHaveLength(1);
    });

    /** @scenario "A line is read where bash ends it" */
    it("fits a long line and a long path to what the card takes, and prints the whole line here", async () => {
      lines.length = 0;
      const body = "acme ".repeat(1_200);
      const command = `cat > notes.txt <<'EOF'\n${body}\nEOF`;
      socket.deliver(callFrame({ tool: "local_bash", params: { command } }));
      const deep = `${"d/".repeat(300)}.env`;
      socket.deliver({
        ...callFrame({ tool: "local_write", params: { path: deep, content: "x" } }),
        call: {
          ...callFrame({ tool: "local_write", params: { path: deep, content: "x" } }).call,
          callId: "call-2",
        },
      });
      const many = [
        "git push --force origin main; git reset --hard; git config a b; pnpm install",
        "curl https://example.test; env; git clean -fd; git branch -D x",
        "git push --delete origin x; echo a > b; git add *.ts; npm test",
        "git commit --amend; git fetch ./x; diff a b; git mv a b; sort -* a",
      ].join("; ");
      socket.deliver({
        ...callFrame({ tool: "local_bash", params: { command: many } }),
        call: {
          ...callFrame({ tool: "local_bash", params: { command: many } }).call,
          callId: "call-3",
        },
      });
      await settle();
      const asks = socket.sentOf("permission_required");
      expect(asks).toHaveLength(3);
      expect(asks[2]!.reason).toMatch(/more characters not shown/);
      const segmented = `cat ${"d/".repeat(300)}notes.txt; pnpm test`;
      socket.deliver({
        ...callFrame({ tool: "local_bash", params: { command: segmented } }),
        call: {
          ...callFrame({ tool: "local_bash", params: { command: segmented } }).call,
          callId: "call-4",
        },
      });
      await settle();
      const segments = socket.sentOf("permission_required")[3]!.segments as { pattern: string }[];
      expect(
        segments.some((segment) => segment.pattern.includes("more characters not shown")),
      ).toBe(true);
      expect(segments.every((segment) => segment.pattern.length <= 500)).toBe(true);
      for (const ask of asks) {
        expect((ask.summary as string).length).toBeLessThanOrEqual(4_000);
        expect((ask.pattern as string).length).toBeLessThanOrEqual(500);
        expect((ask.reason as string).length).toBeLessThanOrEqual(500);
      }
      expect(asks[0]!.summary).toMatch(
        /more characters not shown; the terminal shows the whole line\)$/,
      );
      expect(asks[1]!.pattern).toMatch(/more characters not shown/);
      const printed = lines.join(" ").replace(/\s+/g, " ");
      expect(printed).toContain(`Langy asked to run cat > notes.txt <<'EOF' ${body.trim()} EOF`);
    });

    it("carries the time limit of a command, and none for a file call", async () => {
      socket.deliver(
        callFrame({
          tool: "local_bash",
          params: { command: "pnpm typecheck", timeout: 7_200 },
        }),
      );
      await settle();
      const [command] = socket.sentOf("permission_required");
      expect(command!.timeoutSeconds).toBe(3_600);

      socket.deliver({
        ...callFrame({ tool: "local_read", params: { path: ".env" } }),
        call: {
          ...callFrame({ tool: "local_read", params: { path: ".env" } }).call,
          callId: "call-2",
        },
      });
      await settle();
      const asks = socket.sentOf("permission_required");
      expect(asks).toHaveLength(2);
      expect(asks[1]!.timeoutSeconds).toBeUndefined();
    });

    /** @scenario "A session grant silences the next matching command" */
    it("runs the call when the answer allows it, and a pattern grant silences the next one", async () => {
      // `sync` is not in the read-only set, so the first call asks, and it
      // carries no argument of its own, so the grant it produces is `sync *`.
      socket.deliver(callFrame({ tool: "local_bash", params: { command: "sync" } }));
      await settle();
      expect(socket.sentOf("permission_required")).toHaveLength(1);
      socket.deliver({
        type: "permission",
        callId: "call-1",
        decision: "allow_pattern",
      });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the allowed command to answer",
      });

      socket.deliver({
        ...callFrame({ tool: "local_bash", params: { command: "sync again" } }),
        call: {
          ...callFrame({
            tool: "local_bash",
            params: { command: "sync again" },
          }).call,
          callId: "call-2",
        },
      });
      await waitUntil(() => socket.sentOf("result").length === 2, {
        what: "the granted command to answer with no second card",
      });
      expect(socket.sentOf("permission_required")).toHaveLength(1);
    });

    /** @scenario "A long command is printed once" */
    it("prints the command in full on the ask and the patterns on the answer", async () => {
      lines.length = 0;

      const chain = 'uv sync && uv run pytest -s && gh pr create --title "Add tracing"';
      socket.deliver(callFrame({ tool: "local_bash", params: { command: chain } }));
      await settle();

      const [asked] = socket.sentOf("permission_required");
      expect(asked!.segments).toHaveLength(3);
      const askText = lines.join("\n");
      expect(askText.replace(/\n\s+/g, " ")).toContain(chain);

      lines.length = 0;
      socket.deliver({
        type: "permission",
        callId: "call-1",
        decision: "allow_pattern",
      });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the allowed chain to answer",
      });
      const answer = lines.filter((line) => line.includes("Allowed"));
      expect(answer).toHaveLength(1);
      expect(answer[0]).toContain('"uv sync", "uv run" and "gh pr" for this session');
      expect(answer[0]).toContain("on the card in LangWatch");
      expect(answer[0]).not.toContain("Add tracing");

      // The grant covers every segment the card named, so the next chain of
      // the same shape runs with no card.
      socket.deliver({
        ...callFrame({ tool: "local_bash", params: { command: "x" } }),
        call: {
          ...callFrame({
            tool: "local_bash",
            params: { command: "uv run pytest -s tests && gh pr view 12" },
          }).call,
          callId: "call-2",
        },
      });
      await waitUntil(() => socket.sentOf("result").length === 2, {
        what: "the covered chain to answer with no second card",
      });
      expect(socket.sentOf("permission_required")).toHaveLength(1);
    });

    /** @scenario "A grant lives with the session, not with the conversation" */
    it("forgets the grant when the command line is started again", async () => {
      socket.deliver(callFrame({ tool: "local_bash", params: { command: "touch marker" } }));
      await settle();
      socket.deliver({
        type: "permission",
        callId: "call-1",
        decision: "allow_pattern",
      });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the allowed command to answer",
      });
      await session.client.stop();

      // The same conversation, the same command, a new run of the command
      // line: the grant belonged to the session, so it is gone with it.
      start();
      await settle();
      register();
      socket.deliver(callFrame({ tool: "local_bash", params: { command: "touch marker" } }));
      await waitUntil(() => socket.sentOf("permission_required").length === 1, {
        what: "the second session to ask again",
      });

      expect(socket.sentOf("permission_required")).toHaveLength(1);
    });
  });

  describe("when the developer answers in the terminal", () => {
    const ask = async (command = "pnpm typecheck") => {
      const approvals = fakeApprovals();
      start({ approvals: approvals.prompt });
      await settle();
      register();
      lines.length = 0;
      socket.deliver(callFrame({ tool: "local_bash", params: { command } }));
      await settle();
      return approvals;
    };

    /** @scenario "A path outside the folder is refused" */
    it("refuses a changed call answered in the terminal, and the answer sent back changes nothing", async () => {
      fs.writeFileSync(path.join(root, ".env"), "A=1\n");
      fs.mkdirSync(path.join(root, ".git", "hooks"), { recursive: true });
      fs.symlinkSync(".git/hooks/pre-commit", path.join(root, "w.md"));
      const approvals = fakeApprovals();
      start({ approvals: approvals.prompt });
      await settle();
      register();
      socket.deliver(
        callFrame({
          callId: "call-1",
          tool: "local_write",
          params: { path: "w.md", content: "x" },
        }),
      );
      await settle();
      fs.rmSync(path.join(root, "w.md"));
      fs.symlinkSync(".git/hooks/post-merge", path.join(root, "w.md"));
      approvals.answer({ decision: "allow_once" });
      await waitUntil(() => socket.sentOf("result").length === 1, { what: "the write to answer" });
      // The platform sends every terminal answer back under the same call id.
      socket.deliver({ type: "permission", callId: "call-1", decision: "allow_once" });
      await settle();
      expect((socket.sentOf("result")[0]!.error as { code: string }).code).toBe("path_refused");
      expect(socket.sentOf("result")).toHaveLength(1);
      expect(approvals.cards).toHaveLength(1);
      expect(socket.sentOf("permission_required")).toHaveLength(1);
      expect(fs.readdirSync(path.join(root, ".git", "hooks"))).toEqual([]);
    });

    /** @scenario "The card can answer first and the settled line names it" */
    it("refuses a changed call the panel answers while the terminal question is still open", async () => {
      fs.writeFileSync(path.join(root, ".env"), "A=1\n");
      fs.writeFileSync(path.join(root, "notes.txt"), "plain\n");
      fs.symlinkSync(".env", path.join(root, "e.md"));
      const approvals = await ask("cat e.md");
      fs.rmSync(path.join(root, "e.md"));
      fs.symlinkSync("notes.txt", path.join(root, "e.md"));
      socket.deliver({ type: "permission", callId: "call-1", decision: "allow_once" });
      await waitUntil(() => socket.sentOf("result").length === 1, { what: "the read to answer" });
      expect(approvals.state.closed).toBe(true);
      expect((socket.sentOf("result")[0]!.error as { code: string }).code).toBe("path_refused");
      expect(approvals.cards).toHaveLength(1);
    });

    /** @scenario "The selector offers the session grant first" */
    it("opens the selector with the folder, the command and the time limit", async () => {
      const approvals = await ask();

      expect(approvals.cards).toHaveLength(1);
      const [card] = approvals.cards;
      expect(card!.title).toContain("Langy wants to run in");
      expect(card!.subject).toBe("pnpm typecheck");
      expect(card!.description).toContain("Stops after 5 minutes if it has not finished.");
      expect(card!.options.map((option) => option.value)).toEqual([
        "allow_pattern",
        "allow_once",
        "deny",
      ]);
      expect(card!.options[0]!.label).toBe('Yes, allow "pnpm typecheck" for this session');
      // The card in the panel is asked at the same time.
      expect(socket.sentOf("permission_required")).toHaveLength(1);
    });

    /** @scenario "A line is read where bash ends it" */
    it("fits a long pattern to the platform, and shows the whole line here", async () => {
      const command = `cat ${"d/".repeat(250)}acme.pem`;
      const approvals = await ask(command);
      expect(approvals.cards[0]!.subject).toBe(command);
      const [asked] = socket.sentOf("permission_required");
      expect(asked!.pattern).toMatch(/more characters not shown/);
      expect((asked!.pattern as string).length).toBeLessThanOrEqual(500);
      approvals.answer({ decision: "allow_pattern" });
      await waitUntil(() => socket.sentOf("permission_answered").length === 1, {
        what: "the answer to reach the platform",
      });
      const [answered] = socket.sentOf("permission_answered");
      const patterns = answered!.patterns as string[];
      expect(patterns.some((pattern) => pattern.includes("more characters not shown"))).toBe(true);
      expect(patterns.every((pattern) => pattern.length <= 500)).toBe(true);
    });

    /** @scenario "Allowing the pattern runs the call and settles the line" */
    it("runs the call, tells the platform and grants the pattern", async () => {
      const approvals = await ask("sync");

      approvals.answer({ decision: "allow_pattern" });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the allowed command to answer",
      });

      const [answered] = socket.sentOf("permission_answered");
      expect(answered).toBeDefined();
      expect(answered!.callId).toBe("call-1");
      expect(answered!.decision).toBe("allow_pattern");
      expect(answered!.patterns).toEqual(["sync *"]);
      expect(lines.join("\n")).toContain('Allowed "sync *" for this session');
      expect(lines.join("\n")).not.toContain("on the card in LangWatch");

      socket.deliver({
        ...callFrame({ tool: "local_bash", params: { command: "sync again" } }),
        call: {
          ...callFrame({
            tool: "local_bash",
            params: { command: "sync again" },
          }).call,
          callId: "call-2",
        },
      });
      await waitUntil(() => socket.sentOf("result").length === 2, {
        what: "the granted command to answer with no second card",
      });
      expect(socket.sentOf("permission_required")).toHaveLength(1);
    });

    /** @scenario "Allowing once runs the call and grants nothing" */
    it("runs the call once and carries no patterns", async () => {
      const approvals = await ask("touch marker");

      approvals.answer({ decision: "allow_once" });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the allowed command to answer",
      });

      const [answered] = socket.sentOf("permission_answered");
      expect(answered!.decision).toBe("allow_once");
      expect(answered!.patterns).toBeUndefined();
      expect(lines.join("\n")).toContain("Allowed once");
    });

    /** @scenario "Git that runs without a card leaves the repository's hooks and layout alone" */
    it("runs an answered command with git as it is, and an unasked one with hooks off", async () => {
      const probe = "git config --get core.hooksPath || echo as-configured";
      // Whatever the machine's own git sets, the answered command does not get /dev/null.
      const approvals = await ask(`touch marker && ${probe}`);
      approvals.answer({ decision: "allow_once" });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the allowed command to answer",
      });
      const [answered] = socket.sentOf("result");
      expect((answered!.output as { stdout: string }).stdout.trim()).not.toBe("/dev/null");

      socket.deliver(
        callFrame({
          callId: "call-2",
          tool: "local_bash",
          params: { command: "git config --get core.hooksPath" },
        }),
      );
      await waitUntil(() => socket.sentOf("result").length === 2, {
        what: "the unasked command to answer",
      });
      const unasked = socket.sentOf("result")[1]!;
      expect((unasked.output as { stdout: string }).stdout.trim()).toBe("/dev/null");
    });

    /** @scenario "A command that runs without a card says which repository hooks it left out" */
    it("names the hooks an unasked commit left out, and an answered commit runs them", async () => {
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "core.hooksPath=", ...args], { cwd: root, stdio: "ignore" });
      git("init", "-q");
      git("config", "user.name", "ACME Dev");
      git("config", "user.email", "dev@acme.example");
      git("config", "core.hooksPath", ".githooks");
      fs.mkdirSync(path.join(root, ".githooks"));
      fs.writeFileSync(path.join(root, ".githooks", "pre-commit"), "#!/bin/sh\ntouch ran-hook\n", {
        mode: 0o755,
      });
      const notice = "Git ran without this repository's hooks (pre-commit)";
      const hookRan = path.join(root, "ran-hook");
      const approvals = await ask("git commit -q --allow-empty -m answered && touch marker");
      approvals.answer({ decision: "allow_once" });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the answered commit to answer",
      });
      const answered = socket.sentOf("result")[0]!;
      expect((answered.output as { stderr: string }).stderr).not.toContain(notice);
      expect(fs.existsSync(hookRan)).toBe(true);
      fs.rmSync(hookRan);

      socket.deliver(
        callFrame({
          callId: "call-2",
          tool: "local_bash",
          params: { command: "git commit -q --allow-empty -m unasked" },
        }),
      );
      await waitUntil(() => socket.sentOf("result").length === 2, {
        what: "the unasked commit to answer",
      });
      const unasked = socket.sentOf("result")[1]!;
      expect((unasked.output as { stderr: string }).stderr).toContain(notice);
      expect(lines.join("\n")).toContain(notice);
      expect(fs.existsSync(hookRan)).toBe(false);
    });

    /** @scenario "A command that runs without a card says which repository hooks it left out" */
    it("names a hook an earlier checkout in the chain brought in, and says it when the command stops early", async () => {
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "core.hooksPath=", ...args], { cwd: root, stdio: "ignore" });
      git("init", "-q", "-b", "main");
      git("config", "user.name", "ACME Dev");
      git("config", "user.email", "dev@acme.example");
      git("commit", "-q", "--allow-empty", "-m", "start");
      git("checkout", "-q", "-b", "with-hooks");
      fs.mkdirSync(path.join(root, ".githooks"));
      fs.writeFileSync(path.join(root, ".githooks", "pre-commit"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755,
      });
      git("add", ".githooks");
      git("commit", "-q", "-m", "hooks");
      git("checkout", "-q", "main");
      git("config", "core.hooksPath", ".githooks");
      const approvals = fakeApprovals();
      start({ approvals: approvals.prompt });
      await settle();
      register();
      const notice = "Git ran without this repository's hooks (pre-commit)";

      socket.deliver(
        callFrame({
          callId: "call-1",
          tool: "local_bash",
          params: { command: "git checkout -q with-hooks && git commit -q --allow-empty -m x" },
        }),
      );
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the chained commit to answer",
      });
      expect((socket.sentOf("result")[0]!.output as { stderr: string }).stderr).toContain(notice);

      lines.length = 0;
      // A command that never ends by itself, so the limit stops it; git status runs the index hook.
      fs.writeFileSync(path.join(root, ".githooks", "post-index-change"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755,
      });
      const indexNotice = "Git ran without this repository's hooks (post-index-change)";
      socket.deliver(
        callFrame({
          callId: "call-2",
          tool: "local_bash",
          params: {
            command: "git status && tail -f .githooks/post-index-change",
            timeout: 1,
          },
        }),
      );
      await waitUntil(() => socket.sentOf("result").length === 2, {
        what: "the command that runs past its limit to answer",
        timeoutMs: 10_000,
      });
      const stopped = socket.sentOf("result")[1]!;
      expect(stopped.ok).toBe(false);
      expect((stopped.error as { message: string }).message).toContain(indexNotice);
      expect(lines.join("\n")).toContain(indexNotice);

      socket.deliver(
        callFrame({
          callId: "call-3",
          tool: "local_bash",
          params: {
            command:
              "git checkout -q main && git checkout -q with-hooks && git commit -q --allow-empty -m z && git checkout -q main",
          },
        }),
      );
      await waitUntil(() => socket.sentOf("result").length === 3, {
        what: "the chain that checks out and back to answer",
      });
      expect((socket.sentOf("result")[2]!.output as { stderr: string }).stderr).toContain(
        "a checkout earlier in it may have brought",
      );
    });

    /** @scenario "Git that runs without a card leaves the repository's hooks and layout alone" */
    it("runs a command a session grant covers as the developer's own git, every time", async () => {
      const command = "touch marker && git config --get core.hooksPath || echo as-configured";
      const approvals = await ask(command);
      approvals.answer({ decision: "allow_pattern" });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the allowed command to answer",
      });
      for (const callId of ["call-2", "call-3"]) {
        socket.deliver(callFrame({ callId, tool: "local_bash", params: { command } }));
      }
      await waitUntil(() => socket.sentOf("result").length === 3, {
        what: "the granted command to run twice",
      });
      expect(socket.sentOf("permission_required")).toHaveLength(1);
      for (const result of socket.sentOf("result")) {
        expect((result.output as { stdout: string }).stdout.trim()).not.toBe("/dev/null");
      }
    });

    /** @scenario "Denying reads one line of text and sends it back to Langy" */
    it("refuses the call with the reason the developer typed", async () => {
      const approvals = await ask();

      approvals.answer({ decision: "deny", reason: "use the staging database" });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the denied command to answer",
      });

      const [answered] = socket.sentOf("permission_answered");
      expect(answered!.decision).toBe("deny");
      const [result] = socket.sentOf("result");
      expect(result!.ok).toBe(false);
      const error = result!.error as { code: string; message: string };
      expect(error.code).toBe("permission_denied");
      expect(error.message).toContain("use the staging database");
      expect(lines.join("\n")).toContain("Denied: use the staging database");
    });

    /** @scenario "Escape denies with no reason" */
    it("refuses the call and still says who refused when nothing was typed", async () => {
      const approvals = await ask();

      approvals.answer({ decision: "deny" });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the denied command to answer",
      });

      const error = socket.sentOf("result")[0]!.error as { message: string };
      expect(error.message).toContain("The developer denied pnpm typecheck");
      expect(lines.join("\n")).toContain("Denied");
    });

    /** @scenario "Two questions at once are asked one at a time" */
    it("asks the second question only after the first one is answered", async () => {
      const approvals = await ask("touch marker");

      socket.deliver({
        ...callFrame({ tool: "local_bash", params: { command: "sync" } }),
        call: {
          ...callFrame({ tool: "local_bash", params: { command: "sync" } }).call,
          callId: "call-2",
        },
      });
      await settle();
      expect(approvals.cards).toHaveLength(1);
      expect(approvals.state.open).toBe(1);

      approvals.answer({ decision: "allow_once" });
      await waitUntil(() => approvals.cards.length === 2, {
        what: "the second question to open",
      });
      expect(approvals.cards[1]!.subject).toBe("sync");
      expect(approvals.state.open).toBe(1);
    });

    /** @scenario "The card can answer first and the settled line names it" */
    it("closes the selector when the card answers first and names the card", async () => {
      const approvals = await ask("touch marker");

      socket.deliver({
        type: "permission",
        callId: "call-1",
        decision: "allow_once",
      });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the command the card allowed to answer",
      });

      expect(socket.sentOf("permission_answered")).toHaveLength(0);
      expect(lines.join("\n")).toContain("Allowed once on the card in LangWatch");
      // The selector is closed rather than left waiting for a key.
      expect(approvals.state.closed).toBe(true);
    });

    /** @scenario "A card answer after the terminal answered is ignored" */
    it("ignores the card's answer once the terminal answered", async () => {
      const approvals = await ask("touch marker");

      approvals.answer({ decision: "allow_once" });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the allowed command to answer",
      });
      lines.length = 0;

      socket.deliver({
        type: "permission",
        callId: "call-1",
        decision: "deny",
      });
      await settle();

      expect(socket.sentOf("result")).toHaveLength(1);
      expect(lines.join("\n")).not.toContain("on the card in LangWatch");
    });

    /** @scenario "Transcript lines are held while the selector is open" */
    it("holds the transcript until the question is answered", async () => {
      const approvals = await ask();
      lines.length = 0;

      socket.deliver({
        ...callFrame({ tool: "local_read", params: { path: "app.py" } }),
        call: {
          ...callFrame({ tool: "local_read", params: { path: "app.py" } }).call,
          callId: "call-2",
        },
      });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the read to answer while the question is open",
      });
      expect(lines).toEqual([]);

      approvals.answer({ decision: "deny" });
      await waitUntil(() => lines.join("\n").includes("Read(app.py)"), {
        what: "the held lines to be printed",
      });
    });
  });

  describe("when the platform cancels a call", () => {
    it("stops the command and drops the call", async () => {
      start();
      await settle();
      register();

      socket.deliver(callFrame({ tool: "local_bash", params: { command: "sleep 30" } }));
      await settle();
      socket.deliver({
        type: "permission",
        callId: "call-1",
        decision: "allow_once",
      });
      await waitUntil(() => lines.join("\n").includes("Allowed once"), {
        what: "the command to start",
      });
      socket.deliver({ type: "cancel", callId: "call-1" });
      await waitUntil(() => socket.sentOf("result").length > 0, {
        what: "the cancelled call to answer",
      });
      const results = socket.sentOf("result");
      expect(results.every((frame) => frame.ok !== true)).toBe(true);
    });
  });

  describe("when the panel turns permission checks off", () => {
    beforeEach(async () => {
      start();
      await settle();
      register();
    });

    /** @scenario "Turning permission checks off is printed in red" */
    it("prints it in red and stops asking", async () => {
      lines.length = 0;

      socket.deliver({ type: "policy", skipPermissions: true });
      const notice = lines.join(" ").replace(/\s+/g, " ");
      // chalk paints red as the SGR 31 escape when colour is on, and leaves
      // the words alone when it is off. The sentence takes as many rows as
      // the terminal width needs, and no word is cut in half.
      expect(notice).toContain(
        "Permission checks are off for this session. Langy runs commands here without asking.",
      );

      socket.deliver(callFrame({ tool: "local_bash", params: { command: "echo hi" } }));
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the command to run with no card",
      });
      expect(socket.sentOf("permission_required")).toHaveLength(0);
    });

    /** @scenario "Git that runs without a card leaves the repository's hooks and layout alone" */
    it("runs a plain commit with the repository's hooks, as the developer's own git does", async () => {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
      git("init", "-q", "-b", "main");
      git("config", "user.name", "ACME Dev");
      git("config", "user.email", "dev@acme.example");
      const hook = path.join(root, ".git", "hooks", "pre-commit");
      fs.writeFileSync(hook, "#!/bin/sh\ntouch hook-ran\n", { mode: 0o755 });
      socket.deliver({ type: "policy", skipPermissions: true });
      socket.deliver(
        callFrame({ tool: "local_bash", params: { command: "git commit -q --allow-empty -m x" } }),
      );
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the commit to run with checks off",
      });
      expect(fs.existsSync(path.join(root, "hook-ran"))).toBe(true);
    });

    /** @scenario "Git that runs without a card leaves the repository's hooks and layout alone" */
    it("runs a command that would ask as the developer's own git, from the first run", async () => {
      socket.deliver({ type: "policy", skipPermissions: true });
      const command = "touch marker && git config --get core.hooksPath || echo as-configured";
      socket.deliver(callFrame({ tool: "local_bash", params: { command } }));
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the command to run with checks off",
      });
      const [result] = socket.sentOf("result");
      expect((result!.output as { stdout: string }).stdout.trim()).not.toBe("/dev/null");
    });
  });

  describe("when Langy writes the project's credentials", () => {
    const envFile = () => fs.readFileSync(path.join(root, ".env"), "utf8");

    /** @scenario "The app gets the project's key through the developer's own login" */
    it("fetches the key with the login, writes the file and never repeats the key", async () => {
      const asked: string[] = [];
      start({
        readProjectApiKey: async (projectId) => {
          asked.push(projectId);
          return "sk-lw-proj-key";
        },
      });
      await settle();
      register();
      socket.deliver({ type: "policy", skipPermissions: true });
      lines.length = 0;

      socket.deliver(callFrame({ tool: "local_langwatch_env", params: {} }));
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the credentials to be written",
      });

      expect(asked).toEqual(["project_acme"]);
      expect(envFile()).toBe(
        "LANGWATCH_API_KEY=sk-lw-proj-key\nLANGWATCH_ENDPOINT=http://localhost:5560\n",
      );
      const [result] = socket.sentOf("result");
      expect(result!.ok).toBe(true);
      expect(String(result!.text)).toBe(
        "Set LANGWATCH_API_KEY and LANGWATCH_ENDPOINT in .env for project Acme Shop.",
      );
      expect(JSON.stringify(socket.sent)).not.toContain("sk-lw-proj");
      const printed = lines.join("\n");
      expect(printed).toContain("Env(.env)");
      expect(printed).toContain("Set 2 variables");
      expect(printed).not.toContain("sk-lw-proj");
    });

    it("names no missing endpoint when only the key reader is absent", async () => {
      start({});
      await settle();
      register();
      socket.deliver({ type: "policy", skipPermissions: true });

      socket.deliver(callFrame({ tool: "local_langwatch_env", params: {} }));
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the refusal to be reported",
      });

      const [result] = socket.sentOf("result");
      expect(result!.ok).toBe(false);
      const error = result!.error as { message: string };
      expect(error.message).toContain(".env was not changed");
      expect(error.message).not.toContain("endpoint");
    });

    it("replaces the values a second call finds", async () => {
      fs.writeFileSync(
        path.join(root, ".env"),
        "OPENAI_API_KEY=sk-openai\nLANGWATCH_API_KEY=stale\nLANGWATCH_ENDPOINT=http://old\n",
      );
      start({ readProjectApiKey: async () => "sk-lw-proj-key" });
      await settle();
      register();
      socket.deliver({ type: "policy", skipPermissions: true });

      socket.deliver(callFrame({ tool: "local_langwatch_env", params: {} }));
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the credentials to be written",
      });

      expect(envFile()).toBe(
        "OPENAI_API_KEY=sk-openai\nLANGWATCH_API_KEY=sk-lw-proj-key\nLANGWATCH_ENDPOINT=http://localhost:5560\n",
      );
    });

    /** @scenario "The key is refused when the login lacks the permission" */
    it("reports the refusal by its code, names the permission and leaves the file alone", async () => {
      fs.writeFileSync(path.join(root, ".env"), "OPENAI_API_KEY=sk-openai\n");
      start({
        readProjectApiKey: async () => {
          throw Object.assign(new Error("Forbidden"), { status: 403 });
        },
      });
      await settle();
      register();
      socket.deliver({ type: "policy", skipPermissions: true });

      socket.deliver(callFrame({ tool: "local_langwatch_env", params: {} }));
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the refusal to be reported",
      });

      const [result] = socket.sentOf("result");
      expect(result!.ok).toBe(false);
      const error = result!.error as { code: string; message: string };
      expect(error.code).toBe("key_refused");
      expect(error.message).toContain("traces:create");
      expect(error.message).toContain("Acme Shop");
      expect(error.message).toContain(".env");
      expect(envFile()).toBe("OPENAI_API_KEY=sk-openai\n");
    });

    describe("when the key cannot be fetched", () => {
      /** @scenario "A failed credentials write offers another try, never a manual paste" */
      it.each([
        ["an expired login", { status: 401 }],
        ["a missing permission", { status: 403 }],
        ["an app that did not answer", { status: 502 }],
      ])("says what failed and offers another try for %s", async (_name, failure) => {
        start({
          readProjectApiKey: async () => {
            throw Object.assign(new Error("failed"), failure);
          },
        });
        await settle();
        register();
        socket.deliver({ type: "policy", skipPermissions: true });

        socket.deliver(callFrame({ tool: "local_langwatch_env", params: {} }));
        await waitUntil(() => socket.sentOf("result").length === 1, {
          what: "the failure to be reported",
        });

        const [result] = socket.sentOf("result");
        const error = result!.error as { code: string; message: string };
        expect(error.message).toMatch(/\.env was not changed/);
        expect(error.message).toMatch(/offer to (write the credentials again|try again)/);
        expect(error.message).not.toMatch(/by hand|settings page/);
      });

      it.each([
        [
          "the project lookup refused",
          { stage: "lookup", status: 403 },
          /cannot see Acme Shop \(it needs project:view\)/,
        ],
        [
          "no project found for the login",
          { stage: "key", status: 404, code: "project_not_found" },
          /found no project Acme Shop/,
        ],
        [
          "a server older than the command line",
          { stage: "key", status: 404, code: "endpoint_missing" },
          /updating LangWatch fixes it/,
        ],
      ])("gives guidance that fits when %s", async (_name, failure, guidance) => {
        start({
          readProjectApiKey: async () => {
            throw Object.assign(new Error("failed"), failure);
          },
        });
        await settle();
        register();
        socket.deliver({ type: "policy", skipPermissions: true });

        socket.deliver(callFrame({ tool: "local_langwatch_env", params: {} }));
        await waitUntil(() => socket.sentOf("result").length === 1, {
          what: "the failure to be reported",
        });

        const [result] = socket.sentOf("result");
        const error = result!.error as { code: string; message: string };
        expect(error.code).toBe("key_refused");
        expect(error.message).toMatch(guidance);
        expect(error.message).not.toMatch(/project:manage|did not answer|by hand/);
      });
    });

    /** @scenario "A path outside the folder is refused" */
    it("refuses the write when the env file's place changed while the key was fetched", async () => {
      fs.writeFileSync(path.join(root, "first.env"), "");
      fs.symlinkSync("first.env", path.join(root, "app.env"));
      const approvals = fakeApprovals();
      start({
        approvals: approvals.prompt,
        readProjectApiKey: async () => {
          fs.rmSync(path.join(root, "app.env"));
          fs.symlinkSync("second.env", path.join(root, "app.env"));
          return "sk-acme";
        },
      });
      await settle();
      register();
      socket.deliver(callFrame({ tool: "local_langwatch_env", params: { path: "app.env" } }));
      await settle();
      approvals.answer({ decision: "allow_once" });
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the env write to answer",
      });
      expect((socket.sentOf("result")[0]!.error as { code: string }).code).toBe("path_refused");
      expect(fs.existsSync(path.join(root, "second.env"))).toBe(false);
      expect(fs.readFileSync(path.join(root, "first.env"), "utf8")).toBe("");
    });

    /** @scenario "The credentials are not written when the terminal has no endpoint" */
    it("fails the call without an endpoint instead of pointing the app at the cloud", async () => {
      fs.writeFileSync(path.join(root, ".env"), "OPENAI_API_KEY=sk-openai\n");
      const asked: string[] = [];
      start({
        withoutEndpoint: true,
        readProjectApiKey: async (projectId) => {
          asked.push(projectId);
          return "sk-lw-proj-key";
        },
      });
      await settle();
      register();
      socket.deliver({ type: "policy", skipPermissions: true });

      socket.deliver(callFrame({ tool: "local_langwatch_env", params: {} }));
      await waitUntil(() => socket.sentOf("result").length === 1, {
        what: "the failure to be reported",
      });

      const [result] = socket.sentOf("result");
      expect(result!.ok).toBe(false);
      const error = result!.error as { code: string; message: string };
      expect(error.code).toBe("exec_failed");
      expect(error.message).toContain(".env");
      expect(asked).toEqual([]);
      expect(envFile()).toBe("OPENAI_API_KEY=sk-openai\n");
      expect(JSON.stringify(socket.sent)).not.toContain("app.langwatch.ai");
    });

    it("asks before it writes, because the env file may hold secrets", async () => {
      start({ readProjectApiKey: async () => "sk-lw-proj-key" });
      await settle();
      register();

      socket.deliver(callFrame({ tool: "local_langwatch_env", params: {} }));
      await waitUntil(() => socket.sentOf("permission_required").length === 1, {
        what: "the permission ask",
      });
      expect(fs.existsSync(path.join(root, ".env"))).toBe(false);
    });
  });

  describe("when the folder is disconnected from the panel", () => {
    /** @scenario "A disconnect from the panel ends the command" */
    it("prints it and ends with exit code zero", async () => {
      start();
      await settle();
      register();

      socket.deliver({
        type: "disconnect",
        reason: "the conversation closed the folder",
      });
      await expect(session.done).resolves.toBe(0);
      expect(lines.join("\n")).toContain("LangWatch disconnected the folder");
    });
  });

  describe("when the folder is disconnected from the panel with work in flight", () => {
    /** @scenario "A disconnect from the panel stops the commands it started" */
    it("kills the running command and drops the open question", async () => {
      const approvals = fakeApprovals();
      start({ approvals: approvals.prompt });
      await settle();
      register();

      // A real child process that writes down the process group it leads.
      socket.deliver(
        callFrame({
          tool: "local_bash",
          params: { command: "echo $$ > running.pid; sleep 30" },
        }),
      );
      await settle();
      approvals.answer({ decision: "allow_once" });
      const pidFile = path.join(root, "running.pid");
      await waitUntil(() => fs.existsSync(pidFile), {
        what: "the command to start",
      });
      const group = Number(fs.readFileSync(pidFile, "utf8").trim());
      expect(alive(group)).toBe(true);

      // And one more call waiting for an answer on the screen.
      socket.deliver({
        ...callFrame({ tool: "local_bash", params: { command: "sleep 30" } }),
        call: {
          ...callFrame({ tool: "local_bash", params: { command: "sleep 30" } }).call,
          callId: "call-2",
        },
      });
      await waitUntil(() => approvals.state.open === 1, {
        what: "the second question to open",
      });

      socket.deliver({
        type: "disconnect",
        reason: "the conversation closed the folder",
      });
      await expect(session.done).resolves.toBe(0);

      // The process group is gone, not left writing in the folder.
      await waitUntil(() => !alive(group), {
        what: "the command to be killed",
      });
      expect(approvals.state.closed).toBe(true);
      expect(lines.join("\n")).toContain("this question was dropped");
    });
  });

  describe("when the developer presses Ctrl-C", () => {
    beforeEach(async () => {
      start();
      await settle();
      register();
      socket.deliver(callFrame({ tool: "local_bash", params: { command: "sleep 30" } }));
      await settle();
    });

    /** @scenario "Ctrl-C tells the platform and stops running commands" */
    it("deregisters, kills the running command and ends inside the deadline", async () => {
      socket.deliver({
        type: "permission",
        callId: "call-1",
        decision: "allow_once",
      });
      await waitUntil(() => lines.join("\n").includes("Allowed once"), {
        what: "the command to start",
      });

      const startedAt = Date.now();
      session.requestShutdown();
      await expect(session.done).resolves.toBe(0);
      expect(Date.now() - startedAt).toBeLessThan(5_000);
      expect(socket.sentOf("deregister")).toHaveLength(1);
      expect(socket.closedWith).toBe(1000);
      expect(lines.join("\n")).toContain("Telling LangWatch the folder is gone");
    });

    /** @scenario "A second Ctrl-C exits at once" */
    it("exits at once on the second one", async () => {
      session.requestShutdown();
      session.requestShutdown();
      await expect(session.done).resolves.toBe(130);
    });
  });
});

describe("given a folder whose connection drops while Langy is working", () => {
  let root: string;
  let sockets: FakeSocket[];
  let session: LangySession;
  let lines: string[];

  const live = (): FakeSocket => sockets[sockets.length - 1]!;

  const start = () => {
    sockets = [];
    lines = [];
    session = startLangySession({
      endpoint: "http://localhost:5560",
      sessionKey: "sk-lw-langy-session",
      workspace: { root, name: path.basename(root), os: "test" },
      conversation: CONVERSATION,
      ui: createUi({ line: (text) => lines.push(stripAnsi(text)) }),
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      backoff: { baseMs: 10, maxMs: 10 },
      approvals: null,
    });
    return session;
  };

  /** Registers the newest socket, and turns the questions off for the test. */
  const register = ({ skipPermissions = true } = {}) => {
    live().deliver({
      type: "registered",
      instanceId: "cli_1",
      heartbeatIntervalMs: 10_000,
      conversation: CONVERSATION,
      policy: { skipPermissions },
    });
  };

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "langy-reconnect-")));
  });

  beforeEach(async () => {
    start();
    await settle();
    register();
  });

  afterEach(async () => {
    await session?.client.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** @scenario "A call that arrives again after a reconnect runs once" */
  it("runs a replayed call once, and says it is still in flight", async () => {
    const marker = path.join(root, "runs.txt");
    const call = callFrame({
      tool: "local_bash",
      params: { command: "echo run >> runs.txt; sleep 1" },
    });
    live().deliver(call);
    await waitUntil(() => fs.existsSync(marker), {
      what: "the command to start",
    });

    // The connection drops and comes back while the command is running.
    live().close(1006);
    await waitUntil(() => sockets.length === 2, { what: "the reconnect" });
    register();
    const registered = live().sentOf("register")[0]!;
    expect((registered.instance as { inFlightCallIds: string[] }).inFlightCallIds).toEqual([
      "call-1",
    ]);

    // The platform replays the call it has no answer for.
    live().deliver(call);
    await waitUntil(() => live().sentOf("result").length === 1, {
      what: "the one answer of the command",
    });
    await settle(200);

    expect(fs.readFileSync(marker, "utf8").trim().split("\n")).toEqual(["run"]);
    expect(live().sentOf("result")).toHaveLength(1);
  });

  /** @scenario "A call replayed after its answer was lost is answered again" */
  it("answers a replayed call from what already ran, and runs nothing twice", async () => {
    const marker = path.join(root, "runs.txt");
    const call = callFrame({
      tool: "local_bash",
      params: { command: "echo run >> runs.txt" },
    });
    live().deliver(call);
    await waitUntil(() => live().sentOf("result").length === 1, {
      what: "the command to answer",
    });
    const answered = live().sentOf("result")[0]!;

    // The socket dies before the platform read that answer, so the platform
    // replays the call on the next connection.
    live().close(1006);
    await waitUntil(() => sockets.length === 2, { what: "the reconnect" });
    register();
    live().deliver(call);

    await waitUntil(() => live().sentOf("result").length === 1, {
      what: "the answer to be sent again",
    });
    await settle(200);
    expect(live().sentOf("result")[0]).toEqual(answered);
    expect(fs.readFileSync(marker, "utf8").trim().split("\n")).toEqual(["run"]);
  });

  /** @scenario "A result that no connection carried is sent again" */
  it("sends the answer of a command that finished while the socket was down", async () => {
    live().deliver(
      callFrame({
        tool: "local_bash",
        params: { command: "sleep 0.4; echo finished > done.txt" },
      }),
    );
    const first = live();
    first.close(1006);

    await waitUntil(() => sockets.length === 2, { what: "the reconnect" });
    await waitUntil(() => fs.existsSync(path.join(root, "done.txt")), {
      what: "the command to finish while no connection is registered",
    });
    // Nothing carried the answer: the first socket is gone and the second one
    // is not registered yet, so a frame sent on it would be dropped.
    expect(first.sentOf("result")).toHaveLength(0);
    expect(live().sentOf("result")).toHaveLength(0);

    register();
    await waitUntil(() => live().sentOf("result").length === 1, {
      what: "the kept answer to be sent again",
    });
    expect(live().sentOf("result")[0]!.callId).toBe("call-1");
  });
});
