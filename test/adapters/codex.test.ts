import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  codexAdapter,
  findCodexRollouts,
  mergeCodexRolloutScans,
  scanCodexRollouts,
} from "../../src/adapters/codex.js";
import { hashWorkspacePath } from "../../src/domain/normalize.js";

const FIXTURE_ROOT = fileURLToPath(
  new URL("../fixtures/codex", import.meta.url),
);
const HOST_ID = "test-host-codex";
const TIME_ZONE = "America/Argentina/Buenos_Aires";
const BUILT_CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agentyear-codex-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("codexAdapter", () => {
  describe("detectRoots", () => {
    it("discovers sessions and archived_sessions under CODEX_HOME", async () => {
      const roots = await codexAdapter.detectRoots(
        { CODEX_HOME: FIXTURE_ROOT },
        "/nonexistent-home",
      );
      expect(roots).toEqual([
        path.join(FIXTURE_ROOT, "sessions"),
        path.join(FIXTURE_ROOT, "archived_sessions"),
      ]);
    });

    it("falls back to base dir if neither subdir exists, and uses <homeDir>/.codex by default", async () => {
      const flatBase = await makeTempDir();
      expect(
        await codexAdapter.detectRoots(
          { CODEX_HOME: flatBase },
          "/nonexistent-home",
        ),
      ).toEqual([flatBase]);

      const fakeHome = await makeTempDir();
      const defaultSessions = path.join(fakeHome, ".codex", "sessions");
      await mkdir(defaultSessions, { recursive: true });
      expect(await codexAdapter.detectRoots({}, fakeHome)).toEqual([
        defaultSessions,
      ]);

      const emptyHome = await makeTempDir();
      expect(await codexAdapter.detectRoots({}, emptyHome)).toEqual([]);
    });
  });

  describe("scan", () => {
    it("deduplicates consecutive token_count events, normalizes openai-inclusive tokens across model switches, hashes cwd, and extracts behavioral signals", async () => {
      const roots = await codexAdapter.detectRoots(
        { CODEX_HOME: FIXTURE_ROOT },
        "/nonexistent-home",
      );

      const result = await codexAdapter.scan({
        roots,
        sinceUtcMs: Date.parse("2026-01-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2026-12-31T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: TIME_ZONE,
      });

      expect(result.sessions).toHaveLength(1);
      const session = result.sessions[0]!;

      expect(session.provider).toBe("codex");
      expect(session.source).toBe("codex");
      expect(session.sessionId).toBe("codex-sess-001");
      expect(session.tokenDefinitionApplied).toBe("openai-inclusive");
      expect(session.primaryModel).toBe("gpt-5.3-codex");
      expect(session.localDay).toBe("2026-06-18");
      expect(session.startedAtUtc).toBe("2026-06-18T21:00:00.000Z");
      expect(session.endedAtUtc).toBe("2026-06-18T22:30:00.000Z");

      // OpenAI-inclusive subtracts cached_input_tokens from input_tokens.
      // Turn 1 uses last_token_usage under gpt-5.3-codex; Turn 2 computes delta from total_token_usage under gpt-5-mini.
      expect(session.models).toEqual({
        "gpt-5.3-codex": {
          uncachedInputTokens: 2500,
          cachedInputTokens: 7500,
          cacheCreationTokens: 200,
          outputTokens: 600,
          reasoningTokens: 250,
        },
        "gpt-5-mini": {
          uncachedInputTokens: 1000,
          cachedInputTokens: 3000,
          cacheCreationTokens: 0,
          outputTokens: 300,
          reasoningTokens: 100,
        },
      });

      expect(session.totals).toEqual({
        uncachedInputTokens: 3500,
        cachedInputTokens: 10500,
        cacheCreationTokens: 200,
        outputTokens: 900,
        reasoningTokens: 350,
      });

      expect(session.costUsd).not.toBeNull();
      expect(session.cacheSavingsUsd).not.toBeNull();

      expect(session.activeDurationMs).toBe(1_019_000);
      expect(session.behavior).toEqual({
        toolCalls: {
          exec_command: 2,
          apply_patch: 1,
        },
        messageCount: 6,
        peakLocalHour: 19,
      });

      // Workspace path hashing & privacy invariant
      expect(session.workspaceHash).toBe(
        hashWorkspacePath("C:\\Users\\dev\\repos\\secret-codex-project"),
      );
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("secret-codex-project");
      expect(serialized).not.toContain("archived-project");
      expect(serialized).not.toContain("C:\\Users\\dev");

      expect(result.coverage).toEqual([
        {
          provider: "codex",
          sources: ["codex"],
          sessionCount: 1,
          earliestDay: "2026-06-18",
          latestDay: "2026-06-18",
          partial: true,
          partialReason: "Skipped malformed transcript data",
        },
      ]);
      expect(result.warnings.some((w) => w.includes("malformed JSON"))).toBe(
        true,
      );
    });

    it.each([
      ["one zstd frame", 1, false],
      ["two zstd frames", 2, false],
      ["a leading skippable frame", 1, true],
    ])("reads a rollout with %s like plain JSONL", async (_layout, frameCount, skippable) => {
      const sourceFixture = path.join(
        FIXTURE_ROOT,
        "sessions",
        "2026",
        "06",
        "rollout-2026-06-18-codex-001.jsonl",
      );
      const rawFrame = await readFile(sourceFixture);
      const compressedFrame = await readFile(new URL(
        "../fixtures/codex-rollout.jsonl.zst",
        import.meta.url,
      ));
      const rawBytes = Buffer.concat(Array.from({ length: frameCount }, () => rawFrame));
      const skippableFrame = Buffer.from([0x50, 0x2a, 0x4d, 0x18, 4, 0, 0, 0, 1, 2, 3, 4]);
      const compressedBytes = Buffer.concat([
        ...(skippable ? [skippableFrame] : []),
        ...Array.from({ length: frameCount }, () => compressedFrame),
      ]);

      const plainDir = await makeTempDir();
      const zstDir = await makeTempDir();
      await writeFile(
        path.join(plainDir, "rollout-2026-06-18-codex-001.jsonl"),
        rawBytes,
      );
      await writeFile(
        path.join(zstDir, "rollout-2026-06-18-codex-001.jsonl.zst"),
        compressedBytes,
      );

      const scanParams = {
        sinceUtcMs: Date.parse("2026-01-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2026-12-31T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: TIME_ZONE,
      };

      const plainResult = await codexAdapter.scan({
        ...scanParams,
        roots: [plainDir],
      });
      const zstResult = await codexAdapter.scan({
        ...scanParams,
        roots: [zstDir],
      });

      expect(plainResult.warnings).toEqual([]);
      expect(zstResult.warnings).toEqual([]);
      expect(zstResult.sessions).toEqual(plainResult.sessions);
      expect(zstResult.coverage).toEqual(plainResult.coverage);
    });

    it.each([
      ["built-in", 1],
      ["JS fallback", 2],
    ])("skips an archive that decodes past the output limit with the %s decoder", async (_decoder, frameCount) => {
      const frame = await readFile(new URL("../fixtures/codex-rollout-bomb.jsonl.zst", import.meta.url));
      const root = await makeTempDir();
      await writeFile(
        path.join(root, "rollout-2026-06-18-bomb.jsonl.zst"),
        Buffer.concat(Array.from({ length: frameCount }, () => frame)),
      );
      await writeFile(
        path.join(root, "rollout-2026-06-18-codex-001.jsonl"),
        await readFile(path.join(FIXTURE_ROOT, "sessions", "2026", "06", "rollout-2026-06-18-codex-001.jsonl")),
      );
      const options = {
        roots: [root],
        sinceUtcMs: Date.parse("2026-01-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2026-12-31T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: TIME_ZONE,
      };
      const scan = async (maxDecodedBytes: number) => mergeCodexRolloutScans([
        await scanCodexRollouts(options, await findCodexRollouts(options), {
          maxCompressedBytes: 1024 * 1024,
          maxDecodedBytes,
          maxRecordBytes: 64 * 1024,
        }),
      ]);

      const unbounded = await scan(16 * 1024 * 1024);
      expect(unbounded.warnings).toEqual([]);
      expect(unbounded.sessions.map((s) => s.sessionId).sort()).toEqual(["codex-bomb", "codex-sess-001"].sort());

      const bounded = await scan(1024 * 1024);
      expect(bounded.warnings).toEqual([
        "codex: skipped rollout-2026-06-18-bomb.jsonl.zst: decoded rollout over 1 MiB limit",
      ]);
      expect(bounded.sessions.map((s) => s.sessionId)).toEqual(["codex-sess-001"]);
    });

    const scanWithLimits = async (root: string, sinceUtcMs: number, untilUtcMs: number) => {
      const options = { roots: [root], sinceUtcMs, untilUtcMs, hostId: HOST_ID, hostTimeZone: TIME_ZONE };
      return mergeCodexRolloutScans([
        await scanCodexRollouts(options, await findCodexRollouts(options), {
          maxCompressedBytes: 1024,
          maxDecodedBytes: 1024 * 1024,
          maxRecordBytes: 1024,
        }),
      ]);
    };

    it("warns about over-limit rollouts that only their header is read from", async () => {
      const root = await makeTempDir();
      const sinceUtcMs = Date.now() + 3 * 86_400_000;
      const current = path.join(root, "rollout-current.jsonl");
      await writeFile(path.join(root, "rollout-old-archive.jsonl.zst"), Buffer.alloc(2048));
      await writeFile(path.join(root, "rollout-old-plain.jsonl"), JSON.stringify({
        timestamp: new Date(sinceUtcMs - 86_400_000).toISOString(),
        type: "session_meta",
        payload: { id: "old-plain", parent_thread_id: "root", note: "x".repeat(4096) },
      }));
      await writeFile(current, JSON.stringify({
        timestamp: new Date(sinceUtcMs + 1000).toISOString(),
        type: "event_msg",
        payload: { type: "token_count", info: { last_token_usage: { output_tokens: 1 } } },
      }));
      await utimes(current, new Date(sinceUtcMs + 1000), new Date(sinceUtcMs + 1000));

      const result = await scanWithLimits(root, sinceUtcMs, sinceUtcMs + 86_400_000);
      expect([...result.warnings].sort()).toEqual([
        "codex: skipped rollout-old-archive.jsonl.zst: archive over 1024 bytes limit",
        "codex: skipped rollout-old-plain.jsonl: first line over 1024 bytes limit",
      ]);
      expect(result.sessions.map((s) => s.sessionId)).toEqual(["rollout-current"]);
    });

    it.skipIf(typeof zlib.zstdCompressSync !== "function")(
      "reads only the first line of a compressed rollout that only its header is read from",
      async () => {
        const root = await makeTempDir();
        const sinceUtcMs = Date.now() + 3 * 86_400_000;
        const timestamp = new Date(sinceUtcMs - 86_400_000).toISOString();
        const line = (payload: unknown) => JSON.stringify({ timestamp, type: "session_meta", payload });
        await writeFile(
          path.join(root, "rollout-old-long-header.jsonl.zst"),
          zlib.zstdCompressSync(line({ id: "old-long", parent_thread_id: "root", note: "x".repeat(4096) })),
        );
        await writeFile(
          path.join(root, "rollout-old-large-body.jsonl.zst"),
          zlib.zstdCompressSync(`${line({ id: "old-zst", parent_thread_id: "root" })}\n${"y".repeat(4 * 1024 * 1024)}\n`, {
            params: { [zlib.constants.ZSTD_c_windowLog]: 17 },
          }),
        );
        const child = path.join(root, "rollout-child.jsonl");
        await writeFile(child, [
          JSON.stringify({ timestamp: new Date(sinceUtcMs + 1000).toISOString(), type: "session_meta", payload: { id: "child", parent_thread_id: "old-zst" } }),
          JSON.stringify({
            timestamp: new Date(sinceUtcMs + 1000).toISOString(),
            type: "event_msg",
            payload: { type: "token_count", info: { last_token_usage: { output_tokens: 1 } } },
          }),
        ].join("\n"));
        await utimes(child, new Date(sinceUtcMs + 1000), new Date(sinceUtcMs + 1000));

        const result = await scanWithLimits(root, sinceUtcMs, sinceUtcMs + 86_400_000);
        expect(result.warnings).toEqual([
          "codex: skipped rollout-old-long-header.jsonl.zst: first line over 1024 bytes limit",
        ]);
        expect(result.sessionRuns?.map((run) => [run.sessionId, run.run?.ancestorIds])).toEqual([
          ["child", ["old-zst", "root"]],
        ]);
      },
    );

    it("keeps no ancestry from a parent rollout skipped for a late oversized record", async () => {
      const root = await makeTempDir();
      const timestamp = "2026-06-18T00:00:00.000Z";
      const line = (type: string, payload: unknown) => JSON.stringify({ timestamp, type, payload });
      const usage = { type: "token_count", info: { last_token_usage: { output_tokens: 1 } } };
      await writeFile(path.join(root, "rollout-2026-06-18-parent.jsonl"), [
        line("session_meta", { id: "parent", parent_thread_id: "grandparent" }),
        line("event_msg", usage),
        line("event_msg", { type: "agent_message", message: "x".repeat(4096) }),
      ].join("\n"));
      await writeFile(path.join(root, "rollout-2026-06-18-child.jsonl"), [
        line("session_meta", { id: "child", parent_thread_id: "parent" }),
        line("event_msg", usage),
      ].join("\n"));

      const result = await scanWithLimits(
        root,
        Date.parse("2026-01-01T00:00:00.000Z"),
        Date.parse("2026-12-31T23:59:59.999Z"),
      );
      expect(result.warnings).toEqual([
        "codex: skipped rollout-2026-06-18-parent.jsonl: line 3 over 1024 bytes limit",
      ]);
      expect(result.sessionRuns?.map((run) => [run.sessionId, run.run?.ancestorIds])).toEqual([
        ["child", ["parent"]],
      ]);
    });

    it("skips an old rollout and keeps behavior and activity across the cutoff", async () => {
      const root = await makeTempDir();
      const sinceMs = Date.now() + 3 * 86_400_000;
      const since = new Date(sinceMs).toISOString();
      const old = new Date(sinceMs - 300_000).toISOString();
      const stale = new Date(sinceMs - 2 * 86_400_000);
      const afterUntil = new Date(sinceMs + 300_001).toISOString();
      const end = new Date(sinceMs + 300_000).toISOString();
      const longText = 'escaped quote: " and slash: \\ and newline: \n dólar 🚀'.repeat(180);
      const oldPath = path.join(root, "rollout-2026-06-16-old.jsonl.zst");
      const crossingPath = path.join(root, "rollout-2026-06-17-crossing.jsonl");
      const atUntilPath = path.join(root, "rollout-2026-06-18-until.jsonl");
      const entry = (timestamp: string, type: string, payload: unknown) =>
        JSON.stringify({ timestamp, ordinal: 0, type, payload });
      const call = { type: "custom_tool_call", name: "edición", call_id: "call-1", input: longText };
      const usage = { type: "token_count", info: { last_token_usage: { output_tokens: 1 } } };
      await writeFile(oldPath, "unreadable compressed frame");
      await utimes(oldPath, stale, stale);
      await writeFile(atUntilPath, entry(afterUntil, "event_msg", usage));
      await utimes(atUntilPath, new Date(end), new Date(end));
      await writeFile(crossingPath, [
        entry(old, "response_item", call),
        entry(since, "event_msg", usage),
        entry(since, "response_item", call),
        entry(since, "response_item", { type: "message", role: "user", content: [{ text: longText }] }),
        JSON.stringify({ payload: { content: longText, role: "assistant", type: "message" }, timestamp: since, type: "response_item" }),
        entry(since, "response_item", { type: "message", role: "tool", content: longText }),
        entry(end, "response_item", { type: "custom_tool_call_output", call_id: "call-1", output: [{ text: longText }] }),
        entry(new Date(sinceMs + 540_000).toISOString(), "event_msg", { type: "item_completed", item: longText }).slice(0, -1),
      ].join("\r\n"));
      await utimes(crossingPath, new Date(end), new Date(end));

      const result = await codexAdapter.scan({
        roots: [root],
        sinceUtcMs: sinceMs,
        untilUtcMs: Date.parse(end),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });
      expect(result.warnings).toEqual([
        "codex: skipped malformed JSON line 8 in rollout-2026-06-17-crossing.jsonl",
      ]);
      expect(result.sessions).toHaveLength(1);
      expect(result.sessions[0]).toMatchObject({
        startedAtUtc: old,
        endedAtUtc: end,
        activeDurationMs: 600_000,
        behavior: {
          toolCalls: { edición: 1 },
          messageCount: 2,
          peakLocalHour: new Date(sinceMs).getUTCHours(),
        },
      });
    });

    it("filters sessions by time window across archived_sessions", async () => {
      const roots = await codexAdapter.detectRoots(
        { CODEX_HOME: FIXTURE_ROOT },
        "/nonexistent-home",
      );

      const result2025 = await codexAdapter.scan({
        roots,
        sinceUtcMs: Date.parse("2025-01-01T00:00:00.000Z"),
        untilUtcMs: Date.parse("2025-12-31T23:59:59.999Z"),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });

      expect(result2025.sessions).toHaveLength(1);
      const archived = result2025.sessions[0]!;
      expect(archived.sessionId).toBe("codex-archived-2025");
      expect(archived.localDay).toBe("2025-12-10");
      expect(archived.totals).toEqual({
        uncachedInputTokens: 2000,
        cachedInputTokens: 1000,
        cacheCreationTokens: 0,
        outputTokens: 200,
        reasoningTokens: 50,
      });
    });

    it("reads an imported rollout whose preserved mtime predates the cutoff", async () => {
      const root = await makeTempDir();
      const sinceUtcMs = Date.now() - 86_400_000;
      const transcript = path.join(root, "rollout-imported.jsonl");
      await writeFile(transcript, JSON.stringify({
        timestamp: new Date(sinceUtcMs + 1000).toISOString(),
        type: "event_msg",
        payload: { type: "token_count", info: { last_token_usage: { output_tokens: 1 } } },
      }));
      const oldMtime = new Date(sinceUtcMs - 1000);
      await utimes(transcript, oldMtime, oldMtime);
      const result = await codexAdapter.scan({
        roots: [root],
        sinceUtcMs,
        untilUtcMs: Date.now(),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });
      expect(result.sessions.map((session) => session.sessionId)).toEqual(["rollout-imported"]);
    });

    it.skipIf(!existsSync(BUILT_CLI))("keeps duplicate precedence across large CLI rollouts", async () => {
      const home = await makeTempDir();
      const timestamp = "2026-06-18T00:00:00.000Z";
      const output = "x".repeat(9 * 1024 * 1024);
      const entry = (type: string, payload: unknown) => JSON.stringify({ timestamp, type, payload });
      for (const [index, name] of ["first_tool", "second_tool"].entries()) {
        const transcript = [
          entry("session_meta", { id: "same-session", model: "gpt-5-mini" }),
          entry("response_item", { type: "function_call", name }),
          entry("response_item", { type: "function_call_output", output }),
          entry("event_msg", { type: "token_count", info: { last_token_usage: { output_tokens: 10 } } }),
          ...(index === 1 ? ["{malformed"] : []),
        ].join("\n");
        await writeFile(path.join(home, `rollout-${index}.jsonl`), transcript);
      }
      const report = JSON.parse(execFileSync(process.execPath, [BUILT_CLI, "--json", "--year", "2026"], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          AGENTYEAR_HOME: home,
          CODEX_HOME: home,
          CLAUDE_CONFIG_DIR: path.join(home, "missing-claude"),
          OPENCODE_DATA_DIR: path.join(home, "missing-opencode"),
          ANTIGRAVITY_DATA_DIR: path.join(home, "missing-antigravity"),
          T3_HOME: path.join(home, "missing-t3"),
        },
      }));
      expect(report.sessionCount).toBe(1);
      expect(report.totals.outputTokens).toBe(10);
      expect(report.topTools).toEqual([{ name: "first_tool", calls: 1 }]);
      expect(report.coverage).toMatchObject([{ provider: "codex", partial: true }]);
    });

    it("handles corrupt .jsonl.zst and malformed .jsonl files gracefully via warnings", async () => {
      const tempDir = await makeTempDir();
      await writeFile(
        path.join(tempDir, "corrupt-frame.jsonl.zst"),
        Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0xff, 0x00, 0xde, 0xad]),
      );
      await writeFile(
        path.join(tempDir, "bad-lines.jsonl"),
        "{not-json\n",
        "utf8",
      );

      const result = await codexAdapter.scan({
        roots: [tempDir],
        sinceUtcMs: 0,
        untilUtcMs: Date.parse("2030-01-01T00:00:00.000Z"),
        hostId: HOST_ID,
        hostTimeZone: "UTC",
      });

      expect(result.sessions).toEqual([]);
      expect(result.warnings).toHaveLength(2);
      expect(result.warnings.some((w) => w.includes("decompress"))).toBe(true);
      expect(result.warnings.some((w) => w.includes("malformed JSON"))).toBe(
        true,
      );
      expect(result.coverage[0]?.sessionCount).toBe(0);
    });
  });
});
