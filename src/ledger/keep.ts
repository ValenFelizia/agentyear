import { lstat, readFile, stat } from "node:fs/promises";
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

export const AGENTYEAR_HOOK_COMMAND = "npx --yes agentyear snapshot --quiet";
/** Fires once per Claude Code session (Stop fires on every assistant turn). */
type ClaudeHookEvent = "SessionEnd" | "Stop";
const CLAUDE_HOOK_EVENT: ClaudeHookEvent = "SessionEnd";
/** Event used by pre-release builds; still cleaned up on --uninstall. */
const LEGACY_CLAUDE_HOOK_EVENT: ClaudeHookEvent = "Stop";
/** Claude Code kills hooks without an explicit timeout after 1.5s on SessionEnd. */
const CLAUDE_HOOK_TIMEOUT_SECONDS = 60;
const AGENTYEAR_HOOK_COMMAND_PATTERN =
  /^(?:npx\s+(?:--yes|-y)\s+)?agentyear\s+snapshot\s+--quiet$/;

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

export interface KeepConfig {
  readonly schemaVersion: 1;
  readonly updatedAtUtc: string;
  readonly settingsBackups: readonly SettingBackup[];
  readonly claudeHookInstalled: boolean;
  /** Event keep installed its hook under; absent in configs from older builds. */
  readonly claudeHookEvent?: ClaudeHookEvent | undefined;
  /** Real path of the file keep installed its hook in, like `targetPath`. */
  readonly claudeHookTargetPath?: string | undefined;
  readonly claudeSettingsPath: string | null;
}

export interface PlannedFileChange {
  readonly target: "claude-settings" | "t3-settings" | "claude-hook";
  readonly filePath: string;
  readonly description: string;
  readonly before: unknown;
  readonly after: unknown;
}

export interface PlanKeepOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly installHook?: boolean | undefined;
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
  readonly installHook?: boolean | undefined;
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

function isAgentyearCommandHook(item: unknown): boolean {
  return (
    isRecord(item) &&
    item["type"] === "command" &&
    typeof item["command"] === "string" &&
    AGENTYEAR_HOOK_COMMAND_PATTERN.test(item["command"].trim())
  );
}

function hasAgentyearHook(entries: readonly unknown[]): boolean {
  for (const entry of entries) {
    if (isAgentyearCommandHook(entry)) {
      return true;
    }
    if (isRecord(entry) && Array.isArray(entry["hooks"])) {
      if (entry["hooks"].some((hook) => isAgentyearCommandHook(hook))) {
        return true;
      }
    }
  }
  return false;
}

function countHooks(entries: readonly unknown[]): number {
  let count = 0;
  for (const entry of entries) {
    count +=
      isRecord(entry) && Array.isArray(entry["hooks"]) ? entry["hooks"].length : 1;
  }
  return count;
}

function makeAgentyearHookEntry(): Record<string, unknown> {
  return {
    hooks: [
      {
        type: "command",
        command: AGENTYEAR_HOOK_COMMAND,
        timeout: CLAUDE_HOOK_TIMEOUT_SECONDS,
      },
    ],
  };
}

function removeAgentyearHook(entries: readonly unknown[]): {
  readonly removed: boolean;
  readonly remaining: unknown[];
} {
  let removed = false;
  const remaining: unknown[] = [];

  for (const entry of entries) {
    if (isAgentyearCommandHook(entry)) {
      removed = true;
      continue;
    }

    if (isRecord(entry) && Array.isArray(entry["hooks"])) {
      const innerHooks = entry["hooks"];
      const filteredInner = innerHooks.filter(
        (hook) => !isAgentyearCommandHook(hook),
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
    !Array.isArray(parsed["settingsBackups"]) ||
    typeof parsed["claudeHookInstalled"] !== "boolean" ||
    (parsed["claudeSettingsPath"] !== null &&
      typeof parsed["claudeSettingsPath"] !== "string")
  ) {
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
    claudeHookInstalled: parsed["claudeHookInstalled"],
    claudeHookEvent: isClaudeHookEvent(parsed["claudeHookEvent"])
      ? parsed["claudeHookEvent"]
      : undefined,
    claudeHookTargetPath:
      typeof parsed["claudeHookTargetPath"] === "string"
        ? parsed["claudeHookTargetPath"]
        : undefined,
    claudeSettingsPath: parsed["claudeSettingsPath"],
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
  await atomicWriteFile(configPath, `${JSON.stringify(config, null, 2)}\n`, {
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
  const recorded = config.settingsBackups
    .filter((backup) => path.resolve(backup.filePath) === resolved)
    .map((backup) => backup.targetPath);
  if (
    config.claudeHookInstalled &&
    config.claudeSettingsPath !== null &&
    path.resolve(config.claudeSettingsPath) === resolved
  ) {
    recorded.push(config.claudeHookTargetPath);
  }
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

export async function planKeepChanges(
  options: PlanKeepOptions,
): Promise<readonly PlannedFileChange[]> {
  const planned: PlannedFileChange[] = [];
  const existingConfig = await readKeepConfig(
    resolveAgentyearHome(options.env, options.homeDir),
  );

  const claudeSettingsPath = resolveClaudeSettingsPath(
    options.env,
    options.homeDir,
  );
  const claudeTarget = await resolveWriteTarget(claudeSettingsPath);
  const claudeSettings = await readJsonObject(claudeSettingsPath, claudeTarget);

  const existingCleanup = claudeSettings.data["cleanupPeriodDays"];
  const hasSufficientCleanup =
    typeof existingCleanup === "number" &&
    Number.isFinite(existingCleanup) &&
    existingCleanup >= CLAUDE_TARGET_CLEANUP_DAYS;

  if (!hasSufficientCleanup) {
    planned.push({
      target: "claude-settings",
      filePath: claudeSettingsPath,
      description: `Set Claude Code cleanupPeriodDays to ${CLAUDE_TARGET_CLEANUP_DAYS}${throughLink(claudeTarget)}`,
      before: existingCleanup,
      after: CLAUDE_TARGET_CLEANUP_DAYS,
    });
  }

  if (options.installHook === true) {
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
    if (!hasAgentyearHook(currentList)) {
      planned.push({
        target: "claude-hook",
        filePath: claudeSettingsPath,
        description: `Install Claude Code ${CLAUDE_HOOK_EVENT} hook "${AGENTYEAR_HOOK_COMMAND}"${throughLink(claudeTarget)}`,
        before: { existingHooks: countHooks(currentList) },
        after: {
          existingHooks: countHooks(currentList),
          added: makeAgentyearHookEntry(),
        },
      });
    }
  }

  const t3UserdataDir = resolveT3UserdataDir(options.env, options.homeDir);
  const t3SettingsPath = path.join(t3UserdataDir, "settings.json");
  const t3Present =
    (await pathExists(t3UserdataDir)) || (await pathExists(t3SettingsPath));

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

  return planned;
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
  const plannedChanges = await planKeepChanges({
    env: options.env,
    homeDir: options.homeDir,
    installHook: options.installHook,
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

  if (options.applySettings !== false) {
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

    let claudeHookInstalled = existingConfig?.claudeHookInstalled ?? false;
    let claudeHookEvent = existingConfig?.claudeHookEvent;
    let claudeHookTargetPath = existingConfig?.claudeHookTargetPath;
    let claudeSettingsPath = existingConfig?.claudeSettingsPath ?? null;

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
        claudeHookInstalled,
        claudeHookEvent,
        claudeHookTargetPath,
        claudeSettingsPath,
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
        } else if (change.target === "claude-hook") {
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
          const hookList: unknown[] = rawList !== undefined ? [...rawList] : [];
          if (!hasAgentyearHook(hookList)) {
            hookList.push(makeAgentyearHookEntry());
            claudeHookInstalled = true;
            claudeHookEvent = CLAUDE_HOOK_EVENT;
            claudeHookTargetPath = target.realPath;
            claudeSettingsPath = filePath;
          }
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

    if (appliedChanges.length > 0 || existingConfig === null) {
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

  const claudeSettingsPath =
    existingConfig?.claudeSettingsPath ??
    resolveClaudeSettingsPath(options.env, options.homeDir);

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
  // Only remove a hook keep itself installed; a user-added one stays.
  const removeHook = existingConfig?.claudeHookInstalled === true;
  // Only touch the event keep recorded, so a user's own Stop hook survives.
  // Configs from older builds lack the record and fall back to both events.
  const hookEvents: readonly ClaudeHookEvent[] =
    existingConfig?.claudeHookEvent !== undefined
      ? [existingConfig.claudeHookEvent]
      : [CLAUDE_HOOK_EVENT, LEGACY_CLAUDE_HOOK_EVENT];
  const resolvedClaudeSettingsPath = path.resolve(claudeSettingsPath);
  if (removeHook) {
    if (!filesToInspect.has(resolvedClaudeSettingsPath)) {
      filesToInspect.set(resolvedClaudeSettingsPath, claudeSettingsPath);
    }
  }

  // Files left untouched because their link no longer leads to what keep
  // edited; their backups (and the hook record) survive for a rerun.
  const blockedPaths: string[] = [];
  const keptBackups: SettingBackup[] = [];
  let hookBlocked = false;

  for (const [resolvedPath, filePath] of filesToInspect.entries()) {
    const fileBackups = backupsByFile.get(resolvedPath) ?? [];
    const block = (): void => {
      blockedPaths.push(filePath);
      keptBackups.push(...fileBackups);
      if (removeHook && resolvedPath === resolvedClaudeSettingsPath) {
        hookBlocked = true;
      }
    };

    let target: WriteTarget;
    try {
      target = await resolveWriteTarget(filePath);
      await assertReplaceableTarget(filePath, target);
    } catch {
      block();
      continue;
    }
    if (!(await pathExists(target.path))) {
      if (await reachesDanglingLink(filePath)) {
        block();
      }
      continue;
    }
    if (targetMoved(existingConfig, filePath, target)) {
      block();
      continue;
    }

    const loaded = await readJsonObject(filePath, target);
    const doc = loaded.data;
    let fileDirty = false;

    if (removeHook && resolvedPath === resolvedClaudeSettingsPath) {
      for (const event of hookEvents) {
        const rawHooks = doc["hooks"];
        if (!isRecord(rawHooks) || !Array.isArray(rawHooks[event])) {
          continue;
        }
        const beforeList = rawHooks[event];
        const { removed, remaining } = removeAgentyearHook(beforeList);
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
          description: `Remove Claude Code ${event} hook "${AGENTYEAR_HOOK_COMMAND}"`,
          before: {
            existingHooks: countHooks(remaining),
            removed: AGENTYEAR_HOOK_COMMAND,
          },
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
      await writeSettings(filePath, target, doc);
    }
  }

  if (!dryRun && existingConfig !== null) {
    const clearedConfig: KeepConfig = {
      schemaVersion: 1,
      updatedAtUtc: now.toISOString(),
      settingsBackups: keptBackups,
      claudeHookInstalled: hookBlocked,
      ...(hookBlocked
        ? {
            claudeHookEvent: existingConfig.claudeHookEvent,
            claudeHookTargetPath: existingConfig.claudeHookTargetPath,
          }
        : {}),
      claudeSettingsPath: hookBlocked ? existingConfig.claudeSettingsPath : null,
    };
    await writeKeepConfig(agentyearHome, clearedConfig);
  }

  if (blockedPaths.length > 0) {
    throw new Error(
      blockedPaths
        .map(
          (filePath) =>
            `Left "${filePath}" untouched: its symbolic link is dangling, unsafe to edit, or no longer points to the file keep edited. Fix or remove the link, then rerun \`agentyear keep --uninstall\`.`,
        )
        .join("\n"),
    );
  }

  return {
    dryRun,
    revertedChanges,
    hookRemoved,
    ledgerPreserved: true,
  };
}
