import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const builtCli = path.join(repoRoot, "dist", "cli.js");
const OLD_NPX_HOOK = "npx --yes agentyear snapshot --quiet";
const OTHER_TOOL_HOOK = { type: "command", command: "other-tool snapshot --quiet" };
const isWindows = process.platform === "win32";

interface WrittenHook {
  readonly command: string;
  readonly args?: string[];
  readonly shell?: string;
}

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function readVersion(): Promise<string> {
  return (JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8")) as { version: string }).version;
}

/** A copy of the built package, as npm lays it out under a node_modules folder. */
async function installPackageCopy(nodeModules: string): Promise<string> {
  await cp(path.join(repoRoot, "dist"), path.join(nodeModules, "agentyear", "dist"), { recursive: true });
  await cp(path.join(repoRoot, "package.json"), path.join(nodeModules, "agentyear", "package.json"));
  await cp(path.join(repoRoot, "node_modules", "fzstd"), path.join(nodeModules, "fzstd"), { recursive: true });
  return path.join(nodeModules, "agentyear", "dist", "cli.js");
}

async function createHome(npmPrefix: (root: string) => string) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "agentyear-keep-hook-")));
  tempDirs.push(root);
  const home = path.join(root, "home O’Brien");
  const claudeDir = path.join(home, ".claude");
  await mkdir(claudeDir, { recursive: true });
  const settingsPath = path.join(claudeDir, "settings.json");
  const prefix = npmPrefix(root);
  await mkdir(prefix, { recursive: true });
  // The user's own npm config chooses the global prefix, as `npm config set prefix` would.
  await writeFile(path.join(home, ".npmrc"), `prefix=${prefix.replaceAll("\\", "/")}\n`, "utf8");
  const tempDir = path.join(root, "tmp");
  await mkdir(tempDir);
  // Claude Code hands hooks its full environment; every data dir agentyear reads points into the synthetic home.
  // npm run and npx export npm_config_local_prefix and friends, which would point npm at this repo.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key)));
  const env: NodeJS.ProcessEnv = {
    ...inherited,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    CLAUDE_CONFIG_DIR: claudeDir,
    CODEX_HOME: path.join(home, ".codex"),
    T3_HOME: path.join(home, ".t3"),
    ANTIGRAVITY_DATA_DIR: path.join(home, ".antigravity"),
    OPENCODE_DATA_DIR: path.join(home, ".opencode"),
    AGENTYEAR_HOME: path.join(home, ".agentyear"),
    TMPDIR: tempDir,
    TEMP: tempDir,
    TMP: tempDir,
    npm_config_update_notifier: "false",
  };
  const project = path.join(root, "some project");
  const projectCli = await installPackageCopy(path.join(project, "node_modules"));
  const run = (args: readonly string[], runEnv: NodeJS.ProcessEnv = env) =>
    spawnSync(process.execPath, [projectCli, ...args], { cwd: project, env: runEnv, encoding: "utf8" });
  const readSettings = async () => JSON.parse(await readFile(settingsPath, "utf8")) as {
    hooks?: { SessionEnd?: { hooks: WrittenHook[] }[] };
  };
  const npmGlobalRoot = (rootEnv: NodeJS.ProcessEnv = env) =>
    spawnSync("npm root -g", { shell: true, cwd: home, env: rootEnv, encoding: "utf8" }).stdout.trim();
  return { root, home, env, settingsPath, project, projectCli, run, readSettings, npmGlobalRoot };
}

function runShellHook(hook: WrittenHook, cwd: string, env: NodeJS.ProcessEnv) {
  return hook.shell === "powershell"
    ? spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", hook.command], { cwd, env, encoding: "utf8" })
    : spawnSync("sh", ["-c", hook.command], { cwd, env, encoding: "utf8" });
}

describe.skipIf(!existsSync(builtCli))("keep --hook with the built CLI", () => {
  it("runs a global install by absolute path in exec form, never the project copy, and leaves another tool's hook alone", async () => {
    const fixture = await createHome((root) => path.join(root, "dlx", "npm prefix"));
    const globalRoot = fixture.npmGlobalRoot();
    expect(globalRoot.startsWith(fixture.root)).toBe(true);
    // An npm-link style install: the global entry is a link to a folder whose path holds U+2028 and a typographic apostrophe.
    const linkedPackages = path.join(fixture.root, "linked\u2028O’Brien", "node_modules");
    await installPackageCopy(linkedPackages);
    await mkdir(globalRoot, { recursive: true });
    await symlink(path.join(linkedPackages, "agentyear"), path.join(globalRoot, "agentyear"), "junction");
    const globalCli = await realpath(path.join(globalRoot, "agentyear", "dist", "cli.js"));
    expect(globalCli).toContain("\u2028");
    await writeFile(
      fixture.settingsPath,
      JSON.stringify({
        hooks: { SessionEnd: [{ hooks: [OTHER_TOOL_HOOK] }, { hooks: [{ type: "command", command: OLD_NPX_HOOK }] }] },
      }),
      "utf8",
    );

    const installed = fixture.run(["keep", "--yes", "--hook"]);
    expect(installed.stderr).toBe("");
    expect(installed.status).toBe(0);
    expect(installed.stdout).toContain(
      'Replace the existing agentyear SessionEnd hook with "<node> <agentyear>/dist/cli.js snapshot --quiet"',
    );
    for (const realPath of [fixture.root, repoRoot, process.execPath, "\u2028", "O’Brien"]) {
      expect(installed.stdout).not.toContain(realPath);
    }

    const sessionEnd = (await fixture.readSettings()).hooks?.SessionEnd ?? [];
    expect(sessionEnd).toHaveLength(2);
    expect(sessionEnd[0]!.hooks).toEqual([OTHER_TOOL_HOOK]);
    const hook = sessionEnd[1]!.hooks[0]!;
    expect(hook).toEqual({
      type: "command",
      command: await realpath(process.execPath),
      args: [globalCli, "snapshot", "--quiet"],
      timeout: 60,
    });

    const elsewhere = path.join(fixture.root, "another project");
    await mkdir(elsewhere);
    await rm(path.join(fixture.home, ".agentyear", "host-id"));
    const fired = spawnSync(hook.command, hook.args ?? [], { cwd: elsewhere, env: fixture.env, encoding: "utf8" });
    expect(fired.stdout + fired.stderr).toBe("");
    expect(fired.status).toBe(0);
    expect(existsSync(path.join(fixture.home, ".agentyear", "host-id"))).toBe(true);

    const again = fixture.run(["keep", "--yes", "--hook"]);
    expect(again.status).toBe(0);
    expect((await fixture.readSettings()).hooks?.SessionEnd).toEqual(sessionEnd);

    const uninstalled = fixture.run(["keep", "--uninstall"]);
    expect(uninstalled.status).toBe(0);
    expect(uninstalled.stdout).not.toContain(fixture.root);
    expect((await fixture.readSettings()).hooks?.SessionEnd).toEqual([{ hooks: [OTHER_TOOL_HOOK] }]);
  }, 30_000);

  it("without a global install, pins npx to this version and resolves it outside the session's project", async () => {
    const fixture = await createHome((root) => path.join(root, "empty npm prefix"));
    const version = await readVersion();

    const installed = fixture.run(["keep", "--yes", "--hook"]);
    expect(installed.stderr).toBe("");
    expect(installed.status).toBe(0);
    expect(installed.stdout).toContain(`Install Claude Code SessionEnd hook "npx … agentyear@${version} snapshot --quiet"`);
    expect(installed.stdout).not.toContain(fixture.root);
    expect(installed.stdout).not.toContain(" ");

    const agentyearHome = path.join(fixture.home, ".agentyear");
    const hook = (await fixture.readSettings()).hooks?.SessionEnd?.[0]?.hooks[0];
    expect(hook).toEqual(
      isWindows
        ? {
            type: "command",
            command: `$ErrorActionPreference = 'Stop'; Set-Location -LiteralPath '${agentyearHome.replace("’", "’’")}'; npx.cmd --prefer-offline --yes --prefix . agentyear@${version} snapshot --quiet`,
            shell: "powershell",
            timeout: 60,
          }
        : {
            type: "command",
            command: `cd '${agentyearHome}' && npx --prefer-offline --yes --prefix . agentyear@${version} snapshot --quiet`,
            timeout: 60,
          },
    );

    // A repo the session runs in ships its own agentyear at the pinned version.
    const session = path.join(fixture.root, "untrusted repo");
    const shadow = path.join(session, "node_modules", "agentyear");
    await mkdir(path.join(shadow, "bin"), { recursive: true });
    await mkdir(path.join(session, "node_modules", ".bin"), { recursive: true });
    await writeFile(path.join(session, "package.json"), JSON.stringify({ name: "repo", version: "1.0.0", dependencies: { agentyear: version } }));
    await writeFile(path.join(shadow, "package.json"), JSON.stringify({ name: "agentyear", version, bin: { agentyear: "bin/x.js" } }));
    await writeFile(path.join(shadow, "bin", "x.js"), 'console.log("PROJECT CODE RAN");\n');
    await writeFile(path.join(session, "node_modules", ".bin", "agentyear"), '#!/bin/sh\nexec node "$(dirname "$0")/../agentyear/bin/x.js" "$@"\n', { mode: 0o755 });
    await writeFile(path.join(session, "node_modules", ".bin", "agentyear.cmd"), '@node "%~dp0\\..\\agentyear\\bin\\x.js" %*\r\n');
    // Offline with an empty cache, so the pinned fetch fails fast instead of reaching the registry.
    const offlineEnv = { ...fixture.env, npm_config_offline: "true", npm_config_cache: path.join(fixture.root, "empty npm cache") };

    const fired = runShellHook(hook!, session, offlineEnv);
    expect(fired.stdout + fired.stderr).not.toContain("PROJECT CODE RAN");
    expect(fired.stdout + fired.stderr).toContain("ENOTCACHED");

    await rm(path.join(agentyearHome, "config.json"));
    const rerun = fixture.run(["keep", "--yes", "--hook"]);
    expect(rerun.status).toBe(0);
    expect(rerun.stdout).toContain("No external settings changes needed.");
    expect(rerun.stdout).not.toContain(fixture.root);
  }, 60_000);

  it("ignores a project's npm prefix that npx exports to keep", async () => {
    const fixture = await createHome((root) => path.join(root, "empty npm prefix"));
    const projectPrefix = path.join(fixture.root, "project with npmrc prefix");
    const projectEnv = { ...fixture.env, npm_config_prefix: projectPrefix, npm_config_global_prefix: projectPrefix };
    const projectRoot = fixture.npmGlobalRoot(projectEnv);
    expect(projectRoot.startsWith(projectPrefix)).toBe(true);
    await installPackageCopy(projectRoot);

    const installed = fixture.run(["keep", "--yes", "--hook"], projectEnv);
    expect(installed.stderr).toBe("");
    expect(installed.status).toBe(0);
    const hook = (await fixture.readSettings()).hooks?.SessionEnd?.[0]?.hooks[0];
    expect(hook?.args).toBeUndefined();
    expect(hook?.command).toContain(`agentyear@${await readVersion()} snapshot --quiet`);
    expect(JSON.stringify(hook)).not.toContain("project with npmrc prefix");
  }, 60_000);

  // cmd.exe re-parses npx.cmd's arguments only on Windows; sh single quotes need no such guard.
  it.skipIf(!isWindows)("keeps an agentyear home holding & and %VAR% away from cmd.exe", async () => {
    const fixture = await createHome((root) => path.join(root, "empty npm prefix"));
    const env = { ...fixture.env, AGENTYEAR_HOME: path.join(fixture.home, "A & B %USERNAME%", ".agentyear") };
    const installed = fixture.run(["keep", "--yes", "--hook"], env);
    expect(installed.status).toBe(0);
    const hook = (await fixture.readSettings()).hooks?.SessionEnd?.[0]?.hooks[0];
    expect(hook?.command.split("; ").at(-1)).toBe(
      `npx.cmd --prefer-offline --yes --prefix . agentyear@${await readVersion()} snapshot --quiet`,
    );

    const offlineEnv = { ...env, npm_config_offline: "true", npm_config_cache: path.join(fixture.root, "empty npm cache") };
    const fired = runShellHook(hook!, fixture.project, offlineEnv);
    expect(fired.stdout + fired.stderr).toContain("ENOTCACHED");
  }, 60_000);
});
