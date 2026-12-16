import { execSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { antigravityAdapter } from "../../src/adapters/antigravity.js";
import { claudeAdapter } from "../../src/adapters/claude.js";
import { codexAdapter } from "../../src/adapters/codex.js";
import type { ProviderAdapter } from "../../src/adapters/interface.js";
import { opencodeAdapter } from "../../src/adapters/opencode.js";
import { piAdapter } from "../../src/adapters/pi.js";
import { t3CacheAdapter } from "../../src/adapters/t3Cache.js";

const ADAPTERS: readonly ProviderAdapter[] = [
  claudeAdapter,
  codexAdapter,
  opencodeAdapter,
  antigravityAdapter,
  piAdapter,
  t3CacheAdapter,
];

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agentyear-platform-"));
  tempDirs.push(dir);
  return dir;
}

async function makeDirs(base: string, relDirs: readonly string[]): Promise<void> {
  for (const relDir of relDirs) {
    await mkdir(path.join(base, ...relDir.split("/")), { recursive: true });
  }
}

/** Detected roots per adapter, relative to `base` with `/` separators. */
async function detectRelativeRoots(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  base: string,
): Promise<Record<string, readonly string[]>> {
  const result: Record<string, readonly string[]> = {};
  for (const adapter of ADAPTERS) {
    const roots = await adapter.detectRoots(env, homeDir);
    result[adapter.id] = roots.map((root) =>
      path.relative(base, root).split(path.sep).join("/"),
    );
  }
  return result;
}

interface OsLayout {
  readonly name: string;
  readonly dirs: readonly string[];
  readonly env: (home: string) => NodeJS.ProcessEnv;
  readonly expected: Record<string, readonly string[]>;
}

const OS_LAYOUTS: readonly OsLayout[] = [
  {
    name: "Linux (XDG_DATA_HOME pointing at ~/.local/share/)",
    dirs: [
      ".claude/projects",
      ".codex/sessions",
      ".codex/archived_sessions",
      ".local/share/opencode",
      ".gemini/antigravity/brain",
      ".pi/agent/sessions",
      ".t3/userdata",
    ],
    env: (home) => ({ XDG_DATA_HOME: `${path.join(home, ".local", "share")}${path.sep}` }),
    expected: {
      claude: [".claude/projects"],
      codex: [".codex/sessions", ".codex/archived_sessions"],
      opencode: [".local/share/opencode"],
      antigravity: [".gemini/antigravity/brain"],
      pi: [".pi/agent/sessions"],
      "t3-cache": [".t3/userdata"],
    },
  },
  {
    name: "macOS (~/Library/Application Support)",
    dirs: [
      ".claude/projects",
      ".codex/sessions",
      "Library/Application Support/opencode",
      ".gemini/antigravity/brain",
      ".pi/agent/sessions",
      ".t3/userdata",
    ],
    env: () => ({}),
    expected: {
      claude: [".claude/projects"],
      codex: [".codex/sessions"],
      opencode: ["Library/Application Support/opencode"],
      antigravity: [".gemini/antigravity/brain"],
      pi: [".pi/agent/sessions"],
      "t3-cache": [".t3/userdata"],
    },
  },
  {
    name: "Windows (LOCALAPPDATA and APPDATA under %USERPROFILE%\\AppData)",
    dirs: [
      ".claude/projects",
      ".codex/sessions",
      "AppData/Local/opencode",
      "AppData/Roaming/opencode",
      "AppData/Roaming/antigravity",
      ".gemini/antigravity/brain",
      ".pi/agent/sessions",
      ".t3/userdata/providers/antigravity",
    ],
    env: (home) => ({
      LOCALAPPDATA: path.join(home, "AppData", "Local"),
      APPDATA: path.join(home, "AppData", "Roaming"),
    }),
    expected: {
      claude: [".claude/projects"],
      codex: [".codex/sessions"],
      opencode: ["AppData/Local/opencode", "AppData/Roaming/opencode"],
      antigravity: [
        ".gemini/antigravity/brain",
        ".t3/userdata/providers/antigravity",
        "AppData/Roaming/antigravity",
      ],
      pi: [".pi/agent/sessions"],
      "t3-cache": [".t3/userdata"],
    },
  },
];

describe("cross-platform root detection", () => {
  it.each(OS_LAYOUTS)("detects every adapter's default roots on $name", async (layout) => {
    const home = await makeTempDir();
    await makeDirs(home, layout.dirs);

    expect(await detectRelativeRoots(layout.env(home), home, home)).toEqual(
      layout.expected,
    );
  });

  it("trims padded overrides (e.g. `set VAR=value ` in cmd.exe) and ignores whitespace-only ones", async () => {
    const base = await makeTempDir();
    const home = path.join(base, "home");
    await makeDirs(base, [
      "custom/claude/projects",
      "custom/codex/sessions",
      "custom/opencode",
      "custom/antigravity",
      "custom/pi-sessions",
      "custom/t3/userdata",
      "home/.claude/projects",
      "home/.codex/sessions",
      "home/.local/share/opencode",
      "home/.gemini/antigravity/brain",
      "home/.pi/agent/sessions",
      "home/.t3/userdata",
    ]);

    const pad = (rel: string): string => `  ${path.join(base, "custom", rel)} \t`;
    const paddedEnv: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: pad("claude"),
      CODEX_HOME: pad("codex"),
      OPENCODE_DATA_DIR: pad("opencode"),
      ANTIGRAVITY_DATA_DIR: pad("antigravity"),
      PI_CODING_AGENT_SESSION_DIR: pad("pi-sessions"),
      T3_HOME: pad("t3"),
    };
    expect(await detectRelativeRoots(paddedEnv, home, base)).toEqual({
      claude: ["custom/claude/projects"],
      codex: ["custom/codex/sessions"],
      opencode: ["custom/opencode"],
      antigravity: ["custom/antigravity"],
      pi: ["custom/pi-sessions"],
      "t3-cache": ["custom/t3/userdata"],
    });

    const blankEnv: NodeJS.ProcessEnv = Object.fromEntries(
      Object.keys(paddedEnv).map((key) => [key, "   "]),
    );
    expect(await detectRelativeRoots(blankEnv, home, base)).toEqual({
      claude: ["home/.claude/projects"],
      codex: ["home/.codex/sessions"],
      opencode: ["home/.local/share/opencode"],
      antigravity: ["home/.gemini/antigravity/brain"],
      pi: ["home/.pi/agent/sessions"],
      "t3-cache": ["home/.t3/userdata"],
    });
  });

  it.runIf(process.platform === "win32")(
    "collapses drive-letter case and slash variants of one Windows directory into a single root",
    async () => {
      const home = await makeTempDir();
      await makeDirs(home, [".local/share/opencode"]);

      const shareDir = path.join(home, ".local", "share");
      const drive = shareDir.charAt(0);
      const flippedDrive =
        drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase();
      const env: NodeJS.ProcessEnv = {
        XDG_DATA_HOME: `${flippedDrive}${shareDir.slice(1)}`.replaceAll("\\", "/"),
        APPDATA: shareDir.toUpperCase(),
      };

      const roots = await opencodeAdapter.detectRoots(env, home);
      expect(roots).toEqual([path.join(shareDir, "opencode")]);
    },
  );
});

describe("workspace hashing through a real adapter scan", () => {
  it("hashes Windows drive-letter variants identically, keeps POSIX paths distinct, and never leaks raw paths", async () => {
    const root = await makeTempDir();
    const sessionsDir = path.join(root, "sessions", "2026", "03");
    await mkdir(sessionsDir, { recursive: true });

    const workspaces = {
      upper: "C:\\work\\app\\",
      lower: "c:/work/app///",
      posix: "/work/app",
    } as const;

    let minute = 0;
    for (const [id, cwd] of Object.entries(workspaces)) {
      const start = new Date(Date.UTC(2026, 2, 1, 12, minute)).toISOString();
      const end = new Date(Date.UTC(2026, 2, 1, 12, minute + 5)).toISOString();
      minute += 10;
      const usage = {
        input_tokens: 1000,
        cached_input_tokens: 0,
        output_tokens: 100,
        reasoning_output_tokens: 0,
      };
      const lines = [
        { timestamp: start, type: "session_meta", payload: { id, cwd, timestamp: start } },
        { timestamp: start, type: "turn_context", payload: { model: "gpt-5.3-codex", cwd } },
        {
          timestamp: end,
          type: "event_msg",
          payload: {
            type: "token_count",
            info: { total_token_usage: usage, last_token_usage: usage },
          },
        },
      ];
      await writeFile(
        path.join(sessionsDir, `rollout-2026-03-01-${id}.jsonl`),
        `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
        "utf8",
      );
    }

    const result = await codexAdapter.scan({
      roots: [path.join(root, "sessions")],
      sinceUtcMs: Date.UTC(2026, 0, 1),
      untilUtcMs: Date.UTC(2027, 0, 1),
      hostId: "host-test",
      hostTimeZone: "UTC",
    });

    const hashById = Object.fromEntries(
      result.sessions.map((session) => [session.sessionId, session.workspaceHash]),
    );
    expect(Object.keys(hashById).sort()).toEqual(["lower", "posix", "upper"]);
    expect(hashById["upper"]).toMatch(/^[0-9a-f]{16}$/);
    expect(hashById["lower"]).toBe(hashById["upper"]);
    expect(hashById["posix"]).toMatch(/^[0-9a-f]{16}$/);
    expect(hashById["posix"]).not.toBe(hashById["upper"]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toMatch(/work[\\/]+app/);
  });
});

describe("npm package contents", () => {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
    readonly main: string;
    readonly bin: Record<string, string>;
    readonly exports: Record<string, string>;
    readonly scripts: Record<string, string>;
    readonly gypfile?: boolean;
  };

  let packed: readonly string[] | undefined;
  function packedFiles(): readonly string[] {
    if (packed === undefined) {
      const raw = execSync("npm pack --dry-run --json --ignore-scripts", {
        cwd: repoRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const [summary] = JSON.parse(raw) as [{ files: { path: string }[] }];
      packed = summary.files.map((file) => file.path);
    }
    return packed;
  }

  it("never ships sources, tests, docs, or install-time native builds", () => {
    const files = packedFiles();

    const fontLicenses = [
      "licenses/fonts/Geist-OFL.txt",
      "licenses/fonts/GeistMono-OFL.txt",
      "licenses/fonts/InstrumentSerif-OFL.txt",
    ];
    expect(files).toEqual(expect.arrayContaining(["package.json", "README.md", "LICENSE", ...fontLicenses]));
    for (const file of files) {
      if (fontLicenses.includes(file)) continue;
      expect(file).toMatch(/^(dist\/|package\.json$|README\.md$|LICENSE$)/);
      expect(file).not.toMatch(/\.node$|binding\.gyp$/);
    }

    expect(pkg.gypfile).toBeUndefined();
    for (const hook of ["preinstall", "install", "postinstall"]) {
      expect(pkg.scripts[hook]).toBeUndefined();
    }
    const lock = JSON.parse(
      readFileSync(path.join(repoRoot, "package-lock.json"), "utf8"),
    ) as { packages: Record<string, { dev?: boolean; hasInstallScript?: boolean }> };
    const runtimeInstallScripts = Object.entries(lock.packages)
      .filter(([key, entry]) => key !== "" && entry.dev !== true && entry.hasInstallScript)
      .map(([key]) => key);
    expect(runtimeInstallScripts).toEqual([]);
  }, 20_000);

  it.skipIf(!existsSync(path.join(repoRoot, "dist", "cli.js")))(
    "ships the built CLI, library entry, and runtime assets (requires `npm run build`)",
    () => {
      const entryPoints = [pkg.main, ...Object.values(pkg.exports), ...Object.values(pkg.bin)].map(
        (entry) => entry.replace(/^\.\//, ""),
      );

      expect(packedFiles()).toEqual(
        expect.arrayContaining([
          ...entryPoints,
          "dist/adapters/codexWorker.js",
          "dist/pricing/rates.snapshot.json",
          "dist/studio/detached.js",
          "dist/studio/template.html",
        ]),
      );

      const cliPath = path.join(repoRoot, "dist", "cli.js");
      expect(readFileSync(cliPath, "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
      if (process.platform !== "win32") {
        expect(statSync(cliPath).mode & 0o111).not.toBe(0);
      }
    },
  );
});
