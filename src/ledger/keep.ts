import { exec } from "node:child_process";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ProviderAdapter } from "../adapters/interface.js";
import { DEFAULT_ADAPTERS } from "../adapters/registry.js";
import {
  mergeDuplicateSession,
  sessionDedupeKey,
  type TaggedSessionRecord,
} from "../domain/dedupe.js";
import { baseSessionId, compactSessionRunsForLedger } from "../domain/sessionRuns.js";
import type { RecordOrigin } from "../domain/types.js";
import {
  assertReplaceableTarget,
  atomicWriteFile,
  errorCode,
  getOrCreateHostId,
  resolveAgentyearHome,
  resolveWriteTarget,
  upsertLedgerSessions,
  type IncomingLedgerRecord,
  type UpsertLedgerResult,
  type WriteTarget,
} from "./store.js";
import { isRecord } from "../domain/parse.js";
import { readPackageVersion } from "../version.js";

/** What the preview shows instead of the absolute-path hook, which holds real paths. */
const AGENTYEAR_HOOK_DISPLAY = "<node> <agentyear>/dist/cli.js snapshot --quiet";
/** Fires once per Claude Code session (Stop fires on every assistant turn). */
type ClaudeHookEvent = "SessionEnd" | "Stop";
const CLAUDE_HOOK_EVENT: ClaudeHookEvent = "SessionEnd";
/** Event used by pre-release builds; still cleaned up on --uninstall. */
const LEGACY_CLAUDE_HOOK_EVENT: ClaudeHookEvent = "Stop";
/** Claude Code kills hooks without an explicit timeout after 1.5s on SessionEnd. */
const CLAUDE_HOOK_TIMEOUT_SECONDS = 60;
/** Builds before v0.1.4 installed `npx --yes agentyear snapshot --quiet`. */
const LEGACY_NPX_HOOK_PATTERN = /^(?:npx\s+(?:--yes|-y)\s+)?agentyear\s+snapshot\s+--quiet$/;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
/** The fallback hook: npx pinned to one published version, resolved outside the session's project. */
const PINNED_NPX_HOOK_PATTERN =
  /^(?:\$ErrorActionPreference = 'Stop'; Set-Location -LiteralPath '.+'; |cd '.+' && )?npx(?:\.cmd)? --prefer-offline --yes(?: --prefix (?:'.+'|\.))? agentyear@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? snapshot --quiet$/s;
const EXEC_HOOK_RUNTIMES = new Set(["node", "node.exe", "bun", "bun.exe"]);
const CLAUDE_TARGET_CLEANUP_DAYS = 365;
const T3_TARGET_RETENTION = "unlimited";

export interface SettingBackup {
  readonly filePath: string;
  readonly key: string;
  readonly hadKey: boolean;
  readonly previousValue?: unknown;
  readonly fileExisted: boolean;
  /** Value keep wrote; --uninstall reverts only while the file still holds it. */
  readonly appliedValue?: unknown;
  /**
   * Real path of the file keep edited; keep and --uninstall touch `filePath`
   * only while it still resolves there. Absent in configs from older builds.
   */
  readonly targetPath?: string;
}

/** A hook keep installed, one per Claude settings file (one per `CLAUDE_CONFIG_DIR`). */
export interface ClaudeHookRecord {
  readonly settingsPath: string;
  /** Event keep installed its hook under; absent in configs from older builds. */
  readonly event?: ClaudeHookEvent | undefined;
  /** The exact hook keep wrote, so replace and uninstall never touch another tool's hook. */
  readonly hook?: AgentyearHook | undefined;
  /** Real path of the file keep installed its hook in, like `targetPath`. */
  readonly targetPath?: string | undefined;
}

export interface KeepConfig {
  readonly schemaVersion: 1;
  readonly updatedAtUtc: string;
  readonly settingsBackups: readonly SettingBackup[];
  readonly claudeHooks: readonly ClaudeHookRecord[];
}

export interface PlannedFileChange {
  readonly target: "claude-settings" | "t3-settings" | "claude-hook";
  readonly filePath: string;
  readonly description: string;
  readonly before: unknown;
  readonly after: unknown;
}

/** What keep needs to choose the SessionEnd hook's command. */
export interface HookLauncher {
  /** Node or Bun executable running agentyear now. */
  readonly runtimePath: string;
  readonly platform: NodeJS.Platform;
  /** This package's exact version, which the npx fallback pins. */
  readonly version: string;
  /** npm's global package root (`npm root -g`), or null when npm is unavailable. */
  readonly globalRoot: () => Promise<string | null>;
  /** A global CLI inside this folder is ineligible for the exec hook. */
  readonly cwd: string;
  readonly tempDir: string;
}

/**
 * The user's own global root. npm hands its config to children as npm_config_*, so
 * under npx a project's .npmrc `prefix=` would otherwise choose the root.
 */
function npmGlobalRoot(env: NodeJS.ProcessEnv, homeDir: string): Promise<string | null> {
  const userEnv = Object.fromEntries(
    Object.entries(env).filter(([key]) => !/^(?:npm_.*|prefix|destdir)$/is.test(key)),
  );
  return new Promise((resolve) => {
    exec("npm root -g", { cwd: homeDir, env: userEnv, timeout: 15_000, windowsHide: true }, (error, stdout) => {
      const root = stdout.trim();
      resolve(error === null && root.length > 0 ? root : null);
    });
  });
}

export function currentHookLauncher(
  version: string,
  env: NodeJS.ProcessEnv,
  homeDir: string,
): HookLauncher {
  return {
    runtimePath: process.execPath,
    platform: process.platform,
    version,
    globalRoot: () => npmGlobalRoot(env, homeDir),
    cwd: process.cwd(),
    tempDir: os.tmpdir(),
  };
}

/** The hook keep would write, and the path-free form the preview prints for it. */
export interface ResolvedHook {
  readonly hook: AgentyearHook;
  readonly display: string;
}

export interface PlanKeepOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly installHook: boolean;
  /** From resolveKeepHook; resolved on this machine when omitted. */
  readonly hook?: ResolvedHook | undefined;
  readonly raiseRetention: boolean;
}

export interface SnapshotOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly hostTimeZone: string;
  readonly year?: number | undefined;
  readonly now?: Date | undefined;
  readonly adapters?: readonly ProviderAdapter[] | undefined;
}

export interface SnapshotResult {
  readonly hostId: string;
  readonly agentyearHome: string;
  readonly scannedCount: number;
  readonly upsertResult: UpsertLedgerResult;
  readonly warnings: readonly string[];
}

export interface KeepOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly hostTimeZone: string;
  readonly dryRun?: boolean | undefined;
  readonly installHook: boolean;
  /** From resolveKeepHook; resolved on this machine when omitted. */
  readonly hook?: ResolvedHook | undefined;
  readonly raiseRetention: boolean;
  readonly applySettings?: boolean | undefined;
  readonly now?: Date | undefined;
  readonly adapters?: readonly ProviderAdapter[] | undefined;
}

export interface KeepResult {
  readonly dryRun: boolean;
  readonly plannedChanges: readonly PlannedFileChange[];
  readonly appliedChanges: readonly PlannedFileChange[];
  readonly snapshot: SnapshotResult | null;
}

export interface UninstallOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly dryRun?: boolean | undefined;
  readonly now?: Date | undefined;
}

export interface UninstallResult {
  readonly dryRun: boolean;
  readonly revertedChanges: readonly PlannedFileChange[];
  readonly hookRemoved: boolean;
  readonly ledgerPreserved: boolean;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

/** A missing file is unreachable, not deleted, when a link on its path dangles. */
async function reachesDanglingLink(filePath: string): Promise<boolean> {
  for (let current = path.resolve(filePath); ; ) {
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        return !(await pathExists(current));
      }
      return false;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return false;
      }
      current = parent;
    }
  }
}

function resolveClaudeSettingsPath(
  env: NodeJS.ProcessEnv,
  homeDir: string,
): string {
  const override = env["CLAUDE_CONFIG_DIR"]?.trim();
  if (override && override.length > 0) {
    return path.join(override, "settings.json");
  }
  return path.join(homeDir, ".claude", "settings.json");
}

function resolveT3UserdataDir(
  env: NodeJS.ProcessEnv,
  homeDir: string,
): string {
  const override = env["T3_HOME"]?.trim();
  if (override && override.length > 0) {
    return path.join(override, "userdata");
  }
  return path.join(homeDir, ".t3", "userdata");
}

// Parser messages can quote the input, and settings files can hold hook secrets.
function describeJsonErrorLocation(
  raw: string,
  trimmed: string,
  error: unknown,
): string {
  const match =
    error instanceof Error
      ? / in JSON at position (\d+)(?: \(line \d+ column \d+\))?$/.exec(error.message)
      : null;
  const position = match === null ? Number.NaN : Number(match[1]);
  if (!(position <= trimmed.length)) {
    return "";
  }
  const offset = raw.indexOf(trimmed) + position;
  const lines = raw.slice(0, offset).split("\n");
  const column = (lines.at(-1)?.length ?? 0) + 1;
  return ` at line ${lines.length}, column ${column}`;
}

/** Rethrows a filesystem error naming only the configured path, never a link target. */
function namingOnly(action: string, filePath: string, error: unknown): Error {
  const code = errorCode(error);
  return Object.assign(
    new Error(
      `Could not ${action} "${filePath}"${typeof code === "string" ? ` (${code})` : ""}.`,
    ),
    { code },
  );
}

async function readJsonObject(
  filePath: string,
  target: WriteTarget,
): Promise<{ readonly exists: boolean; readonly data: Record<string, unknown> }> {
  let raw: string;
  try {
    raw = await readFile(target.path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return { exists: false, data: {} };
    }
    throw namingOnly("read", filePath, error);
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { exists: true, data: {} };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    throw new Error(
      `Invalid JSON in settings file "${filePath}"${describeJsonErrorLocation(raw, trimmed, error)}.`,
    );
  }

  if (!isRecord(parsed)) {
    throw new Error(
      `Expected a JSON object in settings file "${filePath}".`,
    );
  }

  return { exists: true, data: { ...parsed } };
}

/** A Claude Code command hook; `args` makes Claude Code spawn `command` directly, with no shell. */
interface AgentyearHook {
  readonly command: string;
  readonly args?: readonly string[];
  /** Claude Code's per-hook shell for the shell form; unset means sh, or Git Bash on Windows. */
  readonly shell?: "powershell";
}

function isAgentyearHookShape(value: unknown): value is AgentyearHook {
  return (
    isRecord(value) &&
    typeof value["command"] === "string" &&
    (value["args"] === undefined ||
      (Array.isArray(value["args"]) && value["args"].every((arg) => typeof arg === "string"))) &&
    (value["shell"] === undefined || value["shell"] === "powershell")
  );
}

function isSameHook(item: unknown, hook: AgentyearHook): boolean {
  return (
    isRecord(item) &&
    item["command"] === hook.command &&
    isDeepStrictEqual(item["args"], hook.args) &&
    item["shell"] === hook.shell
  );
}

function countHooks(entries: readonly unknown[]): number {
  let count = 0;
  for (const entry of entries) {
    count +=
      isRecord(entry) && Array.isArray(entry["hooks"]) ? entry["hooks"].length : 1;
  }
  return count;
}

function isAgentyearCliPath(entry: string): boolean {
  return entry.endsWith("/agentyear/dist/cli.js") || entry.endsWith("\\agentyear\\dist\\cli.js");
}

/** The exec form keep writes for a global install, recognized even when config.json lost its record. */
function isExecFormHook(command: string, args: unknown): boolean {
  if (!Array.isArray(args) || args.length !== 3) return false;
  const [entry, snapshot, quiet] = args as unknown[];
  const runtime = command.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  return (
    typeof entry === "string" &&
    (path.posix.isAbsolute(entry) || path.win32.isAbsolute(entry)) &&
    isAgentyearCliPath(entry) &&
    snapshot === "snapshot" &&
    quiet === "--quiet" &&
    EXEC_HOOK_RUNTIMES.has(runtime)
  );
}

/** Only hooks agentyear wrote: an exact known hook, its exec form, or one of its path-free npx forms. */
function isAgentyearCommandHook(
  item: unknown,
  known: readonly AgentyearHook[],
  includeShell = true,
): boolean {
  if (!isRecord(item) || item["type"] !== "command" || typeof item["command"] !== "string") {
    return false;
  }
  if (known.some((hook) => isSameHook(item, hook))) return true;
  if (item["args"] !== undefined) return isExecFormHook(item["command"], item["args"]);
  if (!includeShell) return false;
  const command = item["command"].trim();
  return LEGACY_NPX_HOOK_PATTERN.test(command) || PINNED_NPX_HOOK_PATTERN.test(command);
}

function agentyearCommandHooks(entries: readonly unknown[], known: readonly AgentyearHook[]): unknown[] {
  return entries.flatMap((entry) => {
    if (isAgentyearCommandHook(entry, known)) return [entry];
    if (isRecord(entry) && Array.isArray(entry["hooks"])) {
      return entry["hooks"].filter((hook) => isAgentyearCommandHook(hook, known));
    }
    return [];
  });
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return !(rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}

function isTemporary(target: string, tempDir: string): boolean {
  return isInside(tempDir, target) || target.split(/[\\/]/).some((segment) => segment.toLowerCase() === "_npx");
}

/**
 * A global install runs by absolute path in exec form, so no shell quotes the paths.
 * Otherwise npx runs one pinned, immutable version, with --prefix keeping npm from
 * resolving a copy inside the project the session ran in.
 */
export async function resolveKeepHook(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  launcher: HookLauncher,
): Promise<ResolvedHook> {
  const realOrRaw = (target: string) => realpath(target).catch(() => target);
  const [runtime, cwd, tempDir, realHome] = await Promise.all([
    realOrRaw(launcher.runtimePath),
    realOrRaw(launcher.cwd),
    realOrRaw(launcher.tempDir),
    realOrRaw(homeDir),
  ]);
  // A project folder can hold a planted copy. Home and its ancestors are not
  // projects, and nvm or ~/.npm-global keep the user's own install under home.
  const inProject = (target: string) => isInside(cwd, target) && !isInside(cwd, realHome);
  const root = await launcher.globalRoot();
  const globalCli =
    root === null
      ? null
      : await realpath(path.join(root, "agentyear", "dist", "cli.js")).catch(() => null);
  if (
    globalCli !== null &&
    // Uninstall recognizes an unrecorded exec hook by this suffix, so a linked
    // checkout under another folder name takes the npx form instead.
    isAgentyearCliPath(globalCli) &&
    !inProject(globalCli) &&
    !isTemporary(globalCli, tempDir) &&
    !isTemporary(runtime, tempDir)
  ) {
    return { hook: { command: runtime, args: [globalCli, "snapshot", "--quiet"] }, display: AGENTYEAR_HOOK_DISPLAY };
  }

  if (!EXACT_VERSION.test(launcher.version)) {
    throw new Error("keep could not read agentyear's own version to pin the hook. Pass --no-hook to skip the hook.");
  }
  const pinned = `agentyear@${launcher.version} snapshot --quiet`;
  const display = `npx … ${pinned}`;
  const agentyearHome = resolveAgentyearHome(env, homeDir);
  if (launcher.platform === "win32") {
    // Git Bash is optional on Windows and PowerShell always ships, so pin the shell.
    // PowerShell reads all four of these as single quotes; doubling escapes each.
    const home = `'${agentyearHome.replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&")}'`;
    // npx.cmd, not npx: PowerShell would pick npx.ps1, which a Restricted execution policy blocks.
    // cmd.exe re-parses npx.cmd's arguments, so the home path reaches npm only as the working folder.
    return {
      hook: {
        command: `$ErrorActionPreference = 'Stop'; Set-Location -LiteralPath ${home}; npx.cmd --prefer-offline --yes --prefix . ${pinned}`,
        shell: "powershell",
      },
      display,
    };
  }
  const home = `'${agentyearHome.replaceAll("'", "'\\''")}'`;
  // npm puts the working folder's node_modules/.bin on PATH, where a project could
  // plant the `node` that the CLI's shebang picks, so run from agentyear's home.
  return { hook: { command: `cd ${home} && npx --prefer-offline --yes --prefix . ${pinned}` }, display };
}

function makeAgentyearHookEntry(hook: AgentyearHook): Record<string, unknown> {
  return {
    hooks: [
      {
        type: "command",
        command: hook.command,
        ...(hook.args !== undefined ? { args: hook.args } : {}),
        ...(hook.shell !== undefined ? { shell: hook.shell } : {}),
        timeout: CLAUDE_HOOK_TIMEOUT_SECONDS,
      },
    ],
  };
}

function removeAgentyearHook(
  entries: readonly unknown[],
  known: readonly AgentyearHook[],
  includeShell = true,
): {
  readonly removed: boolean;
  readonly remaining: unknown[];
} {
  let removed = false;
  const remaining: unknown[] = [];

  for (const entry of entries) {
    if (isAgentyearCommandHook(entry, known, includeShell)) {
      removed = true;
      continue;
    }

    if (isRecord(entry) && Array.isArray(entry["hooks"])) {
      const innerHooks = entry["hooks"];
      const filteredInner = innerHooks.filter(
        (hook) => !isAgentyearCommandHook(hook, known, includeShell),
      );
      if (filteredInner.length !== innerHooks.length) {
        removed = true;
        if (filteredInner.length > 0) {
          remaining.push({ ...entry, hooks: filteredInner });
        }
        continue;
      }
    }

    remaining.push(entry);
  }

  return { removed, remaining };
}

function isSettingBackup(value: unknown): value is SettingBackup {
  return (
    isRecord(value) &&
    typeof value["filePath"] === "string" &&
    typeof value["key"] === "string" &&
    typeof value["hadKey"] === "boolean" &&
    typeof value["fileExisted"] === "boolean" &&
    (value["targetPath"] === undefined || typeof value["targetPath"] === "string")
  );
}

function isClaudeHookEvent(value: unknown): value is ClaudeHookEvent {
  return value === CLAUDE_HOOK_EVENT || value === LEGACY_CLAUDE_HOOK_EVENT;
}

function parseHookRecord(
  settingsPath: unknown,
  event: unknown,
  hook: unknown,
  targetPath: unknown,
): ClaudeHookRecord | null {
  if (typeof settingsPath !== "string") {
    return null;
  }
  return {
    settingsPath,
    event: isClaudeHookEvent(event) ? event : undefined,
    hook: isAgentyearHookShape(hook) ? hook : undefined,
    targetPath: typeof targetPath === "string" ? targetPath : undefined,
  };
}

/** Configs from older builds record one hook in top-level `claudeHook*` fields. */
function parseHookRecords(parsed: Record<string, unknown>): ClaudeHookRecord[] | null {
  const list = parsed["claudeHooks"];
  if (Array.isArray(list)) {
    return list.flatMap((entry) => {
      const record = isRecord(entry)
        ? parseHookRecord(entry["settingsPath"], entry["event"], entry["hook"], entry["targetPath"])
        : null;
      return record === null ? [] : [record];
    });
  }
  const legacyPath = parsed["claudeSettingsPath"];
  if (
    typeof parsed["claudeHookInstalled"] !== "boolean" ||
    (legacyPath !== null && typeof legacyPath !== "string")
  ) {
    return null;
  }
  const legacy = parsed["claudeHookInstalled"]
    ? parseHookRecord(
        legacyPath,
        parsed["claudeHookEvent"],
        parsed["claudeHook"],
        parsed["claudeHookTargetPath"],
      )
    : null;
  return legacy === null ? [] : [legacy];
}

async function readKeepConfig(
  agentyearHome: string,
): Promise<KeepConfig | null> {
  const configPath = path.join(agentyearHome, "config.json");
  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch (error) {
    const isNotFound =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT";
    if (isNotFound) {
      return null;
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (
    !isRecord(parsed) ||
    parsed["schemaVersion"] !== 1 ||
    typeof parsed["updatedAtUtc"] !== "string" ||
    !Array.isArray(parsed["settingsBackups"])
  ) {
    return null;
  }
  const claudeHooks = parseHookRecords(parsed);
  if (claudeHooks === null) {
    return null;
  }

  const settingsBackups: SettingBackup[] = [];
  for (const entry of parsed["settingsBackups"]) {
    if (isSettingBackup(entry)) {
      settingsBackups.push(entry);
    }
  }

  return {
    schemaVersion: 1,
    updatedAtUtc: parsed["updatedAtUtc"],
    settingsBackups,
    claudeHooks,
  };
}

async function writeSettings(
  filePath: string,
  target: WriteTarget,
  doc: Record<string, unknown>,
): Promise<void> {
  try {
    await atomicWriteFile(target.path, `${JSON.stringify(doc, null, 2)}\n`);
  } catch (error) {
    throw namingOnly("write", filePath, error);
  }
}

function throughLink(target: WriteTarget): string {
  return target.viaLink ? " (through a symbolic link)" : "";
}

async function writeKeepConfig(
  agentyearHome: string,
  config: KeepConfig,
): Promise<void> {
  const configPath = path.join(agentyearHome, "config.json");
  // Builds before claudeHooks ignore a config without these fields, and would
  // then never restore settingsBackups after a downgrade.
  const latest = config.claudeHooks.at(-1);
  const legacy = {
    claudeHookInstalled: latest !== undefined,
    claudeSettingsPath: latest?.settingsPath ?? null,
    claudeHookEvent: latest?.event,
    claudeHook: latest?.hook,
    claudeHookTargetPath: latest?.targetPath,
  };
  await atomicWriteFile(configPath, `${JSON.stringify({ ...config, ...legacy }, null, 2)}\n`, {
    ownerOnly: true,
  });
}

function backupKey(filePath: string, key: string): string {
  return `${path.resolve(filePath)}\0${key}`;
}

/** True when an earlier keep edited a different file through `filePath`. */
function targetMoved(
  config: KeepConfig | null,
  filePath: string,
  target: WriteTarget,
): boolean {
  if (config === null) {
    return false;
  }
  const resolved = path.resolve(filePath);
  const recorded = [
    ...config.settingsBackups
      .filter((backup) => path.resolve(backup.filePath) === resolved)
      .map((backup) => backup.targetPath),
    ...config.claudeHooks
      .filter((record) => path.resolve(record.settingsPath) === resolved)
      .map((record) => record.targetPath),
  ];
  return recorded.some(
    (targetPath) => targetPath !== undefined && targetPath !== target.realPath,
  );
}

function assertSameTarget(
  config: KeepConfig | null,
  filePath: string,
  target: WriteTarget,
): void {
  if (targetMoved(config, filePath, target)) {
    throw new Error(
      `Refusing to edit "${filePath}": it no longer leads to the file keep edited before. Point the link back, or remove it, then run \`agentyear keep --uninstall\` first.`,
    );
  }
}

/** Hooks recorded for this file only, so one profile's record never matches another profile's user hook. */
function recordedHooks(config: KeepConfig | null, filePath: string, realPath: string): AgentyearHook[] {
  return (config?.claudeHooks ?? []).flatMap((record) =>
    record.hook !== undefined &&
    (record.targetPath !== undefined
      ? record.targetPath === realPath
      : path.resolve(record.settingsPath) === path.resolve(filePath))
      ? [record.hook]
      : [],
  );
}

export async function planKeepChanges(
  options: PlanKeepOptions,
): Promise<readonly PlannedFileChange[]> {
  return (await planKeep(options)).changes;
}

async function planKeep(options: PlanKeepOptions): Promise<{
  readonly changes: readonly PlannedFileChange[];
  readonly hook: AgentyearHook | null;
  readonly knownHooks: readonly AgentyearHook[];
}> {
  // The package ships no type declarations, so JavaScript callers reach here unchecked.
  for (const name of ["installHook", "raiseRetention"] as const) {
    if (typeof options[name] !== "boolean") {
      throw new TypeError(`agentyear keep: ${name} must be true or false`);
    }
  }
  const planned: PlannedFileChange[] = [];
  const agentyearHome = resolveAgentyearHome(options.env, options.homeDir);
  const existingConfig = await readKeepConfig(agentyearHome);
  const resolved =
    options.installHook
      ? (options.hook ??
        (await resolveKeepHook(
          options.env,
          options.homeDir,
          currentHookLauncher(await readPackageVersion(), options.env, options.homeDir),
        )))
      : null;
  const hook = resolved?.hook ?? null;

  const claudeSettingsPath = resolveClaudeSettingsPath(
    options.env,
    options.homeDir,
  );
  const claudeTarget = await resolveWriteTarget(claudeSettingsPath);
  const knownHooks = [
    ...recordedHooks(existingConfig, claudeSettingsPath, claudeTarget.realPath),
    hook,
  ].filter((known) => known != null);
  const claudeSettings = await readJsonObject(claudeSettingsPath, claudeTarget);
  const raiseRetention = options.raiseRetention;

  const existingCleanup = claudeSettings.data["cleanupPeriodDays"];
  const hasSufficientCleanup =
    typeof existingCleanup === "number" &&
    Number.isFinite(existingCleanup) &&
    existingCleanup >= CLAUDE_TARGET_CLEANUP_DAYS;

  if (raiseRetention && !hasSufficientCleanup) {
    planned.push({
      target: "claude-settings",
      filePath: claudeSettingsPath,
      description: `Set Claude Code cleanupPeriodDays to ${CLAUDE_TARGET_CLEANUP_DAYS}${throughLink(claudeTarget)}`,
      before: existingCleanup,
      after: CLAUDE_TARGET_CLEANUP_DAYS,
    });
  }

  if (resolved !== null && hook !== null) {
    const existingHooks = claudeSettings.data["hooks"];
    if (existingHooks !== undefined && !isRecord(existingHooks)) {
      throw new Error(
        `Expected "hooks" to be an object in "${claudeSettingsPath}".`,
      );
    }
    const existingList =
      existingHooks !== undefined ? existingHooks[CLAUDE_HOOK_EVENT] : undefined;
    if (existingList !== undefined && !Array.isArray(existingList)) {
      throw new Error(
        `Expected "hooks.${CLAUDE_HOOK_EVENT}" to be an array in "${claudeSettingsPath}".`,
      );
    }

    const currentList = existingList ?? [];
    const installed = agentyearCommandHooks(currentList, knownHooks);
    const upToDate =
      installed.length === 1 && isSameHook(installed[0], hook);
    if (!upToDate) {
      planned.push({
        target: "claude-hook",
        filePath: claudeSettingsPath,
        description:
          installed.length === 0
            ? `Install Claude Code ${CLAUDE_HOOK_EVENT} hook "${resolved.display}"${throughLink(claudeTarget)}`
            : `Replace the existing agentyear ${CLAUDE_HOOK_EVENT} hook with "${resolved.display}"${throughLink(claudeTarget)}`,
        // Counts only: other hooks can carry secrets, and agentyear's own may carry paths.
        before: { existingHooks: countHooks(currentList) },
        after: {
          existingHooks: countHooks(removeAgentyearHook(currentList, knownHooks).remaining),
          added: resolved.display,
        },
      });
    }
  }

  const t3UserdataDir = resolveT3UserdataDir(options.env, options.homeDir);
  const t3SettingsPath = path.join(t3UserdataDir, "settings.json");
  const t3Present =
    raiseRetention &&
    ((await pathExists(t3UserdataDir)) || (await pathExists(t3SettingsPath)));

  if (planned.length > 0) {
    assertSameTarget(existingConfig, claudeSettingsPath, claudeTarget);
    await assertReplaceableTarget(claudeSettingsPath, claudeTarget);
  }

  if (t3Present) {
    const t3Target = await resolveWriteTarget(t3SettingsPath);
    const t3Settings = await readJsonObject(t3SettingsPath, t3Target);
    const existingRetention = t3Settings.data["usageHistoryRetentionDays"];
    if (existingRetention !== T3_TARGET_RETENTION) {
      planned.push({
        target: "t3-settings",
        filePath: t3SettingsPath,
        description: `Set T3 Code usageHistoryRetentionDays to "${T3_TARGET_RETENTION}"${throughLink(t3Target)}`,
        before: existingRetention,
        after: T3_TARGET_RETENTION,
      });
      assertSameTarget(existingConfig, t3SettingsPath, t3Target);
      await assertReplaceableTarget(t3SettingsPath, t3Target);
    }
  }

  return { changes: planned, hook, knownHooks };
}

export async function runSnapshot(
  options: SnapshotOptions,
): Promise<SnapshotResult> {
  const agentyearHome = resolveAgentyearHome(options.env, options.homeDir);
  const hostId = await getOrCreateHostId(agentyearHome);
  const now = options.now ?? new Date();

  let sinceUtcMs: number;
  let untilUtcMs: number;
  if (options.year !== undefined) {
    sinceUtcMs = Date.UTC(options.year - 1, 11, 30);
    untilUtcMs = Date.UTC(options.year + 1, 0, 2);
  } else {
    const currentYear = now.getUTCFullYear();
    sinceUtcMs = Date.UTC(currentYear - 1, 0, 1);
    untilUtcMs = Date.UTC(currentYear + 1, 0, 2);
  }

  const adapters = options.adapters ?? DEFAULT_ADAPTERS;
  const warnings: string[] = [];

  const scanResults = await Promise.all(
    adapters.map(async (adapter) => {
      const roots = await adapter.detectRoots(options.env, options.homeDir);
      if (roots.length === 0) {
        return { adapter, result: null };
      }
      const result = await adapter.scan({
        roots,
        sinceUtcMs,
        untilUtcMs,
        hostId,
        hostTimeZone: options.hostTimeZone,
      });
      return { adapter, result };
    }),
  );

  const mergedIncoming = new Map<string, TaggedSessionRecord>();
  const yearPrefix =
    options.year !== undefined ? `${options.year}-` : undefined;

  const sessionKey = (record: { provider: string; sessionId: string }) =>
    JSON.stringify([record.provider, baseSessionId(record.sessionId)]);
  // A year-limited snapshot keeps every yearly piece of a session it touches: the
  // start-year piece can replace a pre-split archive only alongside the later pieces.
  const touchedSessions = new Set<string>();
  if (yearPrefix !== undefined) {
    for (const { result } of scanResults) {
      for (const record of result?.sessionRuns ?? result?.sessions ?? []) {
        if (record.localDay.startsWith(yearPrefix)) touchedSessions.add(sessionKey(record));
      }
    }
  }

  for (const { adapter, result } of scanResults) {
    if (result === null) {
      continue;
    }
    warnings.push(...result.warnings);
    const origin: RecordOrigin =
      adapter.id === "t3-cache" ? "t3-cache" : "native";

    for (const record of result.sessionRuns ?? result.sessions) {
      if (yearPrefix !== undefined && !touchedSessions.has(sessionKey(record))) {
        continue;
      }
      const key = sessionDedupeKey(record);
      const candidate: TaggedSessionRecord = { origin, record };
      const existing = mergedIncoming.get(key);
      mergedIncoming.set(key, mergeDuplicateSession(existing, candidate));
    }
  }

  const compacted = compactSessionRunsForLedger(Array.from(mergedIncoming.values(), ({ record }) => record));
  const incoming: IncomingLedgerRecord[] = compacted.map((record) => ({
    record, origin: record.source === "t3-cache" ? "t3-cache" : "native",
  }));
  const upsertResult = await upsertLedgerSessions(agentyearHome, incoming);

  return {
    hostId,
    agentyearHome,
    scannedCount: incoming.length,
    upsertResult,
    warnings,
  };
}

export async function runKeep(options: KeepOptions): Promise<KeepResult> {
  const { changes: plannedChanges, hook, knownHooks } = await planKeep({
    env: options.env,
    homeDir: options.homeDir,
    installHook: options.installHook,
    hook: options.hook,
    raiseRetention: options.raiseRetention,
  });

  if (options.dryRun === true) {
    return {
      dryRun: true,
      plannedChanges,
      appliedChanges: [],
      snapshot: null,
    };
  }

  const agentyearHome = resolveAgentyearHome(options.env, options.homeDir);
  const now = options.now ?? new Date();
  const appliedChanges: PlannedFileChange[] = [];

  // With nothing planned there is nothing to confirm, but an unrecorded hook
  // may still need its ownership record (below).
  if (options.applySettings !== false || plannedChanges.length === 0) {
    const existingConfig = await readKeepConfig(agentyearHome);
    const backupsByKey = new Map<string, SettingBackup>();
    if (existingConfig !== null) {
      for (const backup of existingConfig.settingsBackups) {
        const key = backupKey(backup.filePath, backup.key);
        if (!backupsByKey.has(key)) {
          backupsByKey.set(key, backup);
        }
      }
    }

    const hooksByFile = new Map<string, ClaudeHookRecord>();
    for (const record of existingConfig?.claudeHooks ?? []) {
      hooksByFile.set(path.resolve(record.settingsPath), record);
    }

    const changesByFile = new Map<string, PlannedFileChange[]>();
    for (const change of plannedChanges) {
      const list = changesByFile.get(change.filePath);
      if (list === undefined) {
        changesByFile.set(change.filePath, [change]);
      } else {
        list.push(change);
      }
    }

    const persistConfig = async (): Promise<void> => {
      await writeKeepConfig(agentyearHome, {
        schemaVersion: 1,
        updatedAtUtc: now.toISOString(),
        settingsBackups: Array.from(backupsByKey.values()),
        claudeHooks: Array.from(hooksByFile.values()),
      });
    };

    for (const [filePath, fileChanges] of changesByFile.entries()) {
      // Resolved once so the read and the write hit the same file. A same-user
      // process repointing the link between them is an accepted race.
      const target = await resolveWriteTarget(filePath);
      const loaded = await readJsonObject(filePath, target);
      const doc = loaded.data;

      const applySetting = (key: string, value: unknown): void => {
        const bKey = backupKey(filePath, key);
        const prior = backupsByKey.get(bKey);
        const hadKey = Object.prototype.hasOwnProperty.call(doc, key);
        const targetPath = target.realPath;
        const original: SettingBackup =
          prior ??
          (hadKey
            ? { filePath, key, hadKey: true, previousValue: doc[key], fileExisted: loaded.exists, targetPath }
            : { filePath, key, hadKey: false, fileExisted: loaded.exists, targetPath });
        backupsByKey.set(bKey, { ...original, appliedValue: value });
        doc[key] = value;
      };

      for (const change of fileChanges) {
        if (change.target === "claude-settings") {
          applySetting("cleanupPeriodDays", CLAUDE_TARGET_CLEANUP_DAYS);
          appliedChanges.push(change);
        } else if (change.target === "t3-settings") {
          applySetting("usageHistoryRetentionDays", T3_TARGET_RETENTION);
          appliedChanges.push(change);
        } else if (change.target === "claude-hook" && hook !== null) {
          const rawHooks = doc["hooks"];
          if (rawHooks !== undefined && !isRecord(rawHooks)) {
            throw new Error(
              `Expected "hooks" to be an object in "${filePath}".`,
            );
          }
          const hooksObj: Record<string, unknown> =
            rawHooks !== undefined ? { ...rawHooks } : {};
          const rawList = hooksObj[CLAUDE_HOOK_EVENT];
          if (rawList !== undefined && !Array.isArray(rawList)) {
            throw new Error(
              `Expected "hooks.${CLAUDE_HOOK_EVENT}" to be an array in "${filePath}".`,
            );
          }
          const hookList = removeAgentyearHook(rawList ?? [], knownHooks).remaining;
          hookList.push(makeAgentyearHookEntry(hook));
          // Re-inserted so the most recent install is last, which the legacy fields mirror.
          hooksByFile.delete(path.resolve(filePath));
          hooksByFile.set(path.resolve(filePath), {
            settingsPath: filePath,
            event: CLAUDE_HOOK_EVENT,
            hook,
            targetPath: target.realPath,
          });
          hooksObj[CLAUDE_HOOK_EVENT] = hookList;
          doc["hooks"] = hooksObj;
          appliedChanges.push(change);
        }
      }

      // Record the rollback data before touching the external file, so a
      // failure mid-way is always recoverable with --uninstall.
      await persistConfig();
      await writeSettings(filePath, target, doc);
    }

    // planKeep found the exact hook already in place, so nothing was written. A
    // build that recorded one profile only may have left it unrecorded; record
    // it now so uninstall from any profile still reaches it.
    let recordedOnly = false;
    if (hook !== null && !plannedChanges.some((change) => change.target === "claude-hook")) {
      const settingsPath = resolveClaudeSettingsPath(options.env, options.homeDir);
      if (!hooksByFile.has(path.resolve(settingsPath))) {
        const target = await resolveWriteTarget(settingsPath);
        hooksByFile.set(path.resolve(settingsPath), {
          settingsPath,
          event: CLAUDE_HOOK_EVENT,
          hook,
          targetPath: target.realPath,
        });
        recordedOnly = true;
      }
    }

    if (
      recordedOnly ||
      (options.applySettings !== false && (appliedChanges.length > 0 || existingConfig === null))
    ) {
      await persistConfig();
    }
  }

  const snapshot = await runSnapshot({
    env: options.env,
    homeDir: options.homeDir,
    hostTimeZone: options.hostTimeZone,
    now,
    adapters: options.adapters,
  });

  return {
    dryRun: false,
    plannedChanges,
    appliedChanges,
    snapshot,
  };
}

export async function runKeepUninstall(
  options: UninstallOptions,
): Promise<UninstallResult> {
  const dryRun = options.dryRun === true;
  const now = options.now ?? new Date();
  const agentyearHome = resolveAgentyearHome(options.env, options.homeDir);
  const existingConfig = await readKeepConfig(agentyearHome);

  const revertedChanges: PlannedFileChange[] = [];
  let hookRemoved = false;

  const backupsByFile = new Map<string, SettingBackup[]>();
  if (existingConfig !== null) {
    for (const backup of existingConfig.settingsBackups) {
      const resolved = path.resolve(backup.filePath);
      const list = backupsByFile.get(resolved);
      if (list === undefined) {
        backupsByFile.set(resolved, [backup]);
      } else {
        list.push(backup);
      }
    }
  }

  const filesToInspect = new Map<string, string>();
  for (const [resolved, list] of backupsByFile.entries()) {
    const first = list[0];
    if (first !== undefined) {
      filesToInspect.set(resolved, first.filePath);
    }
  }
  const hookRecords = existingConfig?.claudeHooks ?? [];
  const hooksByFile = new Map<string, ClaudeHookRecord>();
  for (const record of hookRecords) {
    const resolved = path.resolve(record.settingsPath);
    hooksByFile.set(resolved, record);
    if (!filesToInspect.has(resolved)) {
      filesToInspect.set(resolved, record.settingsPath);
    }
  }
  // Without an install record for the current profile's settings, recover only
  // the distinctive exec form in its SessionEnd.
  const currentSettingsPath = resolveClaudeSettingsPath(options.env, options.homeDir);
  const unrecordedPath = hooksByFile.has(path.resolve(currentSettingsPath))
    ? null
    : path.resolve(currentSettingsPath);
  if (unrecordedPath !== null && !filesToInspect.has(unrecordedPath)) {
    filesToInspect.set(unrecordedPath, currentSettingsPath);
  }

  // Files left untouched because their link no longer leads to what keep
  // edited, or that could not be read or written; their backups and hook
  // records survive for a rerun.
  const failures: string[] = [];
  const keptBackups: SettingBackup[] = [];
  const keptHooks: ClaudeHookRecord[] = [];

  for (const [resolvedPath, filePath] of filesToInspect.entries()) {
    const fileBackups = backupsByFile.get(resolvedPath) ?? [];
    const fileHook = hooksByFile.get(resolvedPath);
    const keep = (message: string): void => {
      failures.push(message);
      keptBackups.push(...fileBackups);
      if (fileHook !== undefined) {
        keptHooks.push(fileHook);
      }
    };
    const block = (): void =>
      keep(
        `Left "${filePath}" untouched: its symbolic link is dangling, unsafe to edit, or no longer points to the file keep edited. Fix or remove the link, then rerun \`agentyear keep --uninstall\`.`,
      );

    let target: WriteTarget;
    try {
      target = await resolveWriteTarget(filePath);
      await assertReplaceableTarget(filePath, target);
    } catch {
      block();
      continue;
    }
    // Before the missing-file check: a repointed link to a folder without the
    // file is a move, not a deletion.
    if (targetMoved(existingConfig, filePath, target)) {
      block();
      continue;
    }
    if (!(await pathExists(target.path))) {
      if (await reachesDanglingLink(filePath)) {
        block();
      }
      continue;
    }

    let doc: Record<string, unknown>;
    try {
      doc = (await readJsonObject(filePath, target)).data;
    } catch (error) {
      keep(`${error instanceof Error ? error.message : String(error)} Left it untouched; fix it, then rerun \`agentyear keep --uninstall\`.`);
      continue;
    }
    const knownHooks = recordedHooks(existingConfig, filePath, target.realPath);
    let fileDirty = false;

    if (fileHook !== undefined || resolvedPath === unrecordedPath) {
      const recordedInstall = fileHook !== undefined;
      const hookEvents: readonly ClaudeHookEvent[] =
        fileHook === undefined
          ? [CLAUDE_HOOK_EVENT]
          : fileHook.event !== undefined
            ? [fileHook.event]
            : [CLAUDE_HOOK_EVENT, LEGACY_CLAUDE_HOOK_EVENT];
      for (const event of hookEvents) {
        const rawHooks = doc["hooks"];
        if (!isRecord(rawHooks) || !Array.isArray(rawHooks[event])) {
          continue;
        }
        const beforeList = rawHooks[event];
        const { removed, remaining } = removeAgentyearHook(beforeList, knownHooks, recordedInstall);
        if (!removed) {
          continue;
        }
        hookRemoved = true;
        fileDirty = true;
        const nextHooks: Record<string, unknown> = { ...rawHooks };
        if (remaining.length === 0) {
          delete nextHooks[event];
        } else {
          nextHooks[event] = remaining;
        }

        if (Object.keys(nextHooks).length === 0) {
          delete doc["hooks"];
        } else {
          doc["hooks"] = nextHooks;
        }

        revertedChanges.push({
          target: "claude-hook",
          filePath,
          description: `Remove the agentyear Claude Code ${event} hook`,
          before: { existingHooks: countHooks(beforeList) },
          after: { existingHooks: countHooks(remaining) },
        });
      }
    }

    for (const backup of fileBackups) {
      const currentHasKey = Object.prototype.hasOwnProperty.call(
        doc,
        backup.key,
      );
      const currentValue = currentHasKey ? doc[backup.key] : undefined;
      const target: PlannedFileChange["target"] =
        backup.key === "usageHistoryRetentionDays"
          ? "t3-settings"
          : "claude-settings";
      const appliedValue =
        "appliedValue" in backup
          ? backup.appliedValue
          : backup.key === "usageHistoryRetentionDays"
            ? T3_TARGET_RETENTION
            : CLAUDE_TARGET_CLEANUP_DAYS;

      // The user changed the value after keep ran; their edit wins.
      if (!currentHasKey || !isDeepStrictEqual(currentValue, appliedValue)) {
        continue;
      }

      if (backup.hadKey) {
        if (!isDeepStrictEqual(currentValue, backup.previousValue)) {
          doc[backup.key] = backup.previousValue;
          fileDirty = true;
          revertedChanges.push({
            target,
            filePath,
            description: `Restore ${backup.key} to ${JSON.stringify(backup.previousValue)}`,
            before: currentValue,
            after: backup.previousValue,
          });
        }
      } else {
        delete doc[backup.key];
        fileDirty = true;
        revertedChanges.push({
          target,
          filePath,
          description: `Remove ${backup.key}`,
          before: currentValue,
          after: undefined,
        });
      }
    }

    if (fileDirty && !dryRun) {
      try {
        await writeSettings(filePath, target, doc);
      } catch (error) {
        keep(`${error instanceof Error ? error.message : String(error)} Rerun \`agentyear keep --uninstall\`.`);
      }
    }
  }

  if (!dryRun && existingConfig !== null) {
    const clearedConfig: KeepConfig = {
      schemaVersion: 1,
      updatedAtUtc: now.toISOString(),
      settingsBackups: keptBackups,
      claudeHooks: keptHooks,
    };
    await writeKeepConfig(agentyearHome, clearedConfig);
  }

  if (failures.length > 0) {
    throw new Error(failures.join("\n"));
  }

  return {
    dryRun,
    revertedChanges,
    hookRemoved,
    ledgerPreserved: true,
  };
}
