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

interface HomeSpec {
  readonly claude?: { readonly model: string; readonly turns: readonly (readonly string[])[] } | undefined;
  readonly opencode?: readonly { readonly model: string; readonly output: number }[] | undefined;
}

const DEFAULT_HOME: HomeSpec = {
  claude: { model: "claude-sonnet-4-6", turns: [["Read", PRIVATE_TOOL], [PRIVATE_TOOL]] },
  opencode: [{ model: PRIVATE_MODEL, output: 900 }],
};

async function createHome(spec: HomeSpec = DEFAULT_HOME): Promise<{ home: string; env: NodeJS.ProcessEnv }> {
  const home = await mkdtemp(path.join(os.tmpdir(), "agentyear-names-"));
  tempDirs.push(home);

  const claudeDir = path.join(home, "claude");
  if (spec.claude) {
    const { model, turns } = spec.claude;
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
          model,
          content: tools.map((name, i) => ({ type: "tool_use", id: `tu-${uuid}-${i}`, name, input: {} })),
          usage: { input_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 200 },
        },
      });
    await writeFile(
      path.join(claudeDir, "projects", "ws", "claude-names-1.jsonl"),
      turns
        .map((tools, i) => assistant(`a${i + 1}`, new Date(Date.parse("2026-06-10T10:00:00.000Z") + i * 300_000).toISOString(), tools))
        .join("\n") + "\n",
      "utf8",
    );
  }

  const opencodeDir = path.join(home, "opencode");
  if (spec.opencode) {
    const storage = path.join(opencodeDir, "storage");
    await mkdir(path.join(storage, "session", "proj_1"), { recursive: true });
    await mkdir(path.join(storage, "message", "ses_names"), { recursive: true });
    const start = Date.parse("2026-06-11T09:00:00.000Z");
    await writeFile(
      path.join(storage, "session", "proj_1", "ses_names.json"),
      JSON.stringify({ id: "ses_names", directory: "/work/x", time: { created: start, updated: start + 600_000 } }),
      "utf8",
    );
    for (const [i, { model, output }] of spec.opencode.entries()) {
      const id = `msg_names${i}`;
      await writeFile(
        path.join(storage, "message", "ses_names", `${id}.json`),
        JSON.stringify({
          id,
          sessionID: "ses_names",
          role: "assistant",
          modelID: model,
          tokens: { input: 5000, output, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: start + i * 60_000, completed: start + i * 60_000 + 30_000 },
        }),
        "utf8",
      );
      await mkdir(path.join(storage, "part", id), { recursive: true });
      await writeFile(
        path.join(storage, "part", id, `prt_names${i}.json`),
        JSON.stringify({ id: `prt_names${i}`, messageID: id, type: "tool", tool: "bash" }),
        "utf8",
      );
    }
  }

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

async function recapJson(args: readonly string[], spec?: HomeSpec): Promise<string> {
  const { home, env } = await createHome(spec);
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

  it("aliases a custom ID that only prices like a known model and folds dated tails onto that model", async () => {
    const report = JSON.parse(
      await recapJson(["--hide-private-names"], {
        claude: { model: "claude-sonnet-4-5-20250929", turns: [["Read"]] },
        opencode: [
          { model: "gpt-5_preview", output: 900 },
          { model: "gpt-5-2025-08-07", output: 800 },
        ],
      }),
    ) as RecapReport;

    expect(report.models.map((m) => m.model).sort()).toEqual([
      "Custom model 1",
      "claude-sonnet-4-5",
      "gpt-5",
    ]);
  });

  it("shows a known variant as that model and still hides a private name that only looks similar", async () => {
    const report = JSON.parse(
      await recapJson(["--hide-private-names"], {
        opencode: [
          { model: "grok-4.7-high", output: 400 },
          { model: "grok-4.7-xhigh-fast", output: 400 },
          { model: "cursor-grok-4.5-high", output: 200 },
          { model: "acme-internal-fast", output: 50 },
          { model: "grok-4.7-acmecorp-high", output: 50 },
          { model: "gpt-5-4821", output: 50 },
        ],
      }),
    ) as RecapReport;

    expect(report.models.map((m) => m.model).sort()).toEqual([
      "Custom model 1",
      "Custom model 2",
      "Custom model 3",
      "grok-4.5",
      "grok-4.7",
    ]);
    expect(report.models.find((m) => m.model === "grok-4.7")?.sessionCount).toBe(1);
    expect(JSON.stringify(report)).not.toContain("acme-internal-fast");
    expect(JSON.stringify(report)).not.toContain("acmecorp");
    expect(JSON.stringify(report)).not.toContain("gpt-5-4821");
  });

  it("rewrites only the model in a single-provider Loyalist line and in the loyalty note", async () => {
    const report = JSON.parse(
      await recapJson(["--hide-private-names"], {
        opencode: [
          { model: PRIVATE_MODEL, output: 9000 },
          { model: "model", output: 1000 },
        ],
      }),
    ) as RecapReport;

    expect(report.persona.id).toBe("loyalist");
    expect(report.persona.line).toBe("Custom model 1 wrote 90% of your output.");
    expect(report.notes.map((n) => n.line)).toContain("90% of your output came from Custom model 1. You know what you like.");
    expect(JSON.stringify(report)).not.toContain(PRIVATE_MODEL);
    expect(report.persona.evidence).toMatchObject({
      kind: "agent-models",
      models: [{ model: "Custom model 1" }, { model: "Custom model 2" }],
    });
  });

  it.each([
    ["Codex, OpenCode and Antigravity", ["shell_command", "wait", "wait_agent", "close_agent", "list_mcp_resources", "subagent", "task_boundary", "notify_user"]],
    ["Claude Code", ["Monitor", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "SendMessage", "ListMcpResourcesTool"]],
  ])("keeps %s built-in tool names readable", async (_agent, builtIns) => {
    const report = JSON.parse(
      await recapJson(["--hide-private-names"], {
        claude: { model: "claude-sonnet-4-6", turns: [builtIns] },
      }),
    ) as RecapReport;

    expect(report.topTools.map((t) => t.name).sort()).toEqual([...builtIns].sort());
  });

  it.skipIf(!existsSync(distCliPath))(
    "serves only aliases to Studio and lists the custom models next to the report, with no separate names route",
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
        const launchUrl = /Studio running at (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/.exec(stdout)?.[1];
        const url = launchUrl === undefined ? undefined : new URL(launchUrl).origin;
        const pid = Number(/\bPID\s+(\d+)\b/.exec(stdout)?.[1]);
        try {
          expect(url, stdout).toBeDefined();
          // Redeem the single-use launch link for the session cookie Studio requires.
          const launch = await fetch(launchUrl!, { redirect: "manual" });
          const headers = { Cookie: (launch.headers.get("set-cookie") ?? "").split(";")[0]! };
          const [recap, namesRoute] = await Promise.all([
            fetch(`${url}/api/recap.json`, { headers }).then((r) => r.text()),
            fetch(`${url}/api/names.json`, { headers }).then((r) => r.status),
          ]);
          return { stdout, recap, namesRoute };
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
      for (const text of [hidden.stdout, hidden.recap]) {
        expect(text).not.toContain(PRIVATE_MODEL);
        expect(text).not.toContain("acmecorp");
      }
      expect(hidden.namesRoute).toBe(404);
      expect(JSON.parse(hidden.recap)).toMatchObject({
        studioNames: { hidden: true, privateModels: ["Custom model 1"] },
      });

      const shown = await studio([]);
      expect(shown.namesRoute).toBe(404);
      expect(JSON.parse(shown.recap)).toMatchObject({
        models: expect.arrayContaining([expect.objectContaining({ model: PRIVATE_MODEL })]),
        studioNames: { hidden: false, privateModels: [PRIVATE_MODEL] },
      });
    },
    20_000,
  );
});
