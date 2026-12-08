import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import type { RecapReport } from "../../src/domain/types.js";

const distCliPath = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const PRIVATE_MODEL = "acme-internal-llm";
const PRIVATE_TOOL = "mcp__acmecorp__deploy";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function createHome(): Promise<{ home: string; env: NodeJS.ProcessEnv }> {
  const home = await mkdtemp(path.join(os.tmpdir(), "agentyear-names-"));
  tempDirs.push(home);

  const claudeDir = path.join(home, "claude");
  await mkdir(path.join(claudeDir, "projects", "ws"), { recursive: true });
  const assistant = (uuid: string, at: string, tools: readonly string[]) =>
    JSON.stringify({
      type: "assistant",
      uuid,
      sessionId: "claude-names-1",
      timestamp: at,
      requestId: `req-${uuid}`,
      message: {
        id: `msg-${uuid}`,
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: tools.map((name, i) => ({ type: "tool_use", id: `tu-${uuid}-${i}`, name, input: {} })),
        usage: { input_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 200 },
      },
    });
  await writeFile(
    path.join(claudeDir, "projects", "ws", "claude-names-1.jsonl"),
    [
      assistant("a1", "2026-06-10T10:00:00.000Z", ["Read", PRIVATE_TOOL]),
      assistant("a2", "2026-06-10T10:05:00.000Z", [PRIVATE_TOOL]),
    ].join("\n") + "\n",
    "utf8",
  );

  const opencodeDir = path.join(home, "opencode");
  const storage = path.join(opencodeDir, "storage");
  await mkdir(path.join(storage, "session", "proj_1"), { recursive: true });
  await mkdir(path.join(storage, "message", "ses_names"), { recursive: true });
  await mkdir(path.join(storage, "part", "msg_names"), { recursive: true });
  const start = Date.parse("2026-06-11T09:00:00.000Z");
  await writeFile(
    path.join(storage, "session", "proj_1", "ses_names.json"),
    JSON.stringify({ id: "ses_names", directory: "/work/x", time: { created: start, updated: start + 600_000 } }),
    "utf8",
  );
  await writeFile(
    path.join(storage, "message", "ses_names", "msg_names.json"),
    JSON.stringify({
      id: "msg_names",
      sessionID: "ses_names",
      role: "assistant",
      modelID: PRIVATE_MODEL,
      tokens: { input: 5000, output: 900, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: start, completed: start + 600_000 },
    }),
    "utf8",
  );
  await writeFile(
    path.join(storage, "part", "msg_names", "prt_names.json"),
    JSON.stringify({ id: "prt_names", messageID: "msg_names", type: "tool", tool: "bash" }),
    "utf8",
  );

  return {
    home,
    env: {
      AGENTYEAR_HOME: path.join(home, "agentyear"),
      CLAUDE_CONFIG_DIR: claudeDir,
      OPENCODE_DATA_DIR: opencodeDir,
      CODEX_HOME: path.join(home, "no-codex"),
      ANTIGRAVITY_DATA_DIR: path.join(home, "no-antigravity"),
      T3_HOME: path.join(home, "no-t3"),
    },
  };
}

async function recapJson(args: readonly string[]): Promise<string> {
  const { home, env } = await createHome();
  let stdout = "";
  const code = await runCli(["--json", "--year", "2026", ...args], {
    env,
    homeDir: home,
    stdout: (text) => {
      stdout += text;
    },
    stderr: () => {},
    isTTY: false,
    now: new Date("2026-12-06T12:00:00Z"),
    hostTimeZone: "UTC",
  });
  expect(code).toBe(0);
  return stdout;
}

function withoutLabels(report: RecapReport): unknown {
  return {
    ...report,
    generatedAtUtc: null,
    models: report.models.map((m) => ({ ...m, model: null })),
    topModel: null,
    topTools: report.topTools.map((t) => t.calls),
    topUnpricedModels: report.topUnpricedModels.length,
    longestSession: report.longestSession && { ...report.longestSession, primaryModel: null },
    longestStretch: report.longestStretch && { ...report.longestStretch, primaryModel: null },
    persona: null,
    alternatePersona: null,
  };
}

describe("--hide-private-names", () => {
  it("aliases custom model and tool names in --json and leaves every number unchanged", async () => {
    const shown = await recapJson([]);
    const hidden = await recapJson(["--hide-private-names"]);

    expect(shown).toContain(PRIVATE_MODEL);
    expect(shown).toContain(PRIVATE_TOOL);
    expect(hidden).not.toContain(PRIVATE_MODEL);
    expect(hidden).not.toContain("acmecorp");

    const shownReport = JSON.parse(shown) as RecapReport;
    const hiddenReport = JSON.parse(hidden) as RecapReport;
    expect(hiddenReport.models.map((m) => m.model).sort()).toEqual(["Custom model 1", "claude-sonnet-4-6"]);
    expect(hiddenReport.topTools).toContainEqual({ name: "Custom tool 1", calls: 2 });
    expect(hiddenReport.topTools).toContainEqual({ name: "read", calls: 1 });
    expect(hiddenReport.topTools).toContainEqual({ name: "shell", calls: 1 });
    expect(hiddenReport.topUnpricedModels).toEqual(["Custom model 1"]);
    expect(withoutLabels(hiddenReport)).toEqual(withoutLabels(shownReport));
  });

  it.skipIf(!existsSync(distCliPath))(
    "serves only aliases to Studio and tells the privacy dialog the names were hidden",
    async () => {
      const studio = async (args: readonly string[]) => {
        const { home, env } = await createHome();
        const emptyBin = path.join(home, "empty-bin");
        await mkdir(emptyBin, { recursive: true });
        const child = spawn(process.execPath, [distCliPath, "--year", "2026", ...args], {
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...env,
            HOME: home,
            USERPROFILE: home,
            TMP: home,
            TEMP: home,
            TMPDIR: home,
            ...(process.env["SystemRoot"] ? { SystemRoot: process.env["SystemRoot"] } : {}),
            PATH: emptyBin,
            BROWSER: "none",
            TZ: "UTC",
          },
        });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
        });
        await new Promise((resolve) => child.once("close", resolve));
        const url = /Studio running at (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout)?.[1];
        const pid = Number(/\bPID\s+(\d+)\b/.exec(stdout)?.[1]);
        try {
          expect(url, stdout).toBeDefined();
          const [recap, names] = await Promise.all([
            fetch(`${url}/api/recap.json`).then((r) => r.text()),
            fetch(`${url}/api/names.json`).then((r) => r.json() as Promise<unknown>),
          ]);
          return { stdout, recap, names };
        } finally {
          if (Number.isSafeInteger(pid) && pid > 0) {
            try {
              process.kill(pid);
            } catch {
              // Already exited.
            }
          }
        }
      };

      const hidden = await studio(["--hide-private-names"]);
      for (const text of [hidden.stdout, hidden.recap, JSON.stringify(hidden.names)]) {
        expect(text).not.toContain(PRIVATE_MODEL);
        expect(text).not.toContain("acmecorp");
      }
      expect(hidden.recap).toContain("Custom model 1");
      expect(hidden.names).toEqual({ hidden: true, privateNames: ["Custom model 1", "Custom tool 1"] });

      const shown = await studio([]);
      expect(shown.recap).toContain(PRIVATE_MODEL);
      expect(shown.names).toEqual({ hidden: false, privateNames: [PRIVATE_MODEL, PRIVATE_TOOL] });
    },
    20_000,
  );
});
