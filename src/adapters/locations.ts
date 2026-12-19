import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SourceId } from "../domain/types.js";
import { pathExists } from "./shared.js";

export interface AdapterCandidatePath {
  readonly path: string;
  readonly envVar?: string | undefined;
  readonly platform?: "win32" | "darwin" | undefined;
}

export interface AdapterCandidateSet {
  readonly primary: readonly AdapterCandidatePath[];
  readonly fallback?: readonly AdapterCandidatePath[] | undefined;
  readonly selection: "first" | "all";
}

export interface AdapterLocationSpec {
  readonly id: SourceId;
  readonly label: string;
  readonly envVar: string;
  readonly resolveCandidates: (
    env: NodeJS.ProcessEnv,
    homeDir: string,
  ) => AdapterCandidateSet | Promise<AdapterCandidateSet>;
}

export interface CheckedAdapterLocation {
  readonly id: SourceId;
  readonly label: string;
  readonly envVar: string;
  readonly candidates: readonly AdapterCandidatePath[];
}

function readNonEmptyEnv(
  env: NodeJS.ProcessEnv,
  name: string,
): string | null {
  const value = env[name];
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeRootKey(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function expandTilde(rawPath: string, homeDir: string): string {
  if (rawPath === "~") {
    return homeDir;
  }
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(homeDir, rawPath.slice(2));
  }
  return rawPath;
}

async function readPiSettingsSessionDir(
  agentDir: string,
  homeDir: string,
): Promise<string | null> {
  try {
    const raw = await readFile(path.join(agentDir, "settings.json"), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const rawSessionDir = (parsed as Record<string, unknown>)["sessionDir"];
    if (typeof rawSessionDir !== "string") {
      return null;
    }
    const trimmed = rawSessionDir.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const expanded = expandTilde(trimmed, homeDir);
    return path.isAbsolute(expanded) ? expanded : null;
  } catch {
    return null;
  }
}

function homeLocation(
  id: SourceId,
  label: string,
  envVar: string,
  fallback: (env: NodeJS.ProcessEnv, homeDir: string) => string,
): AdapterLocationSpec {
  return {
    id, label, envVar,
    resolveCandidates(env, homeDir) {
      const root = readNonEmptyEnv(env, envVar);
      return {
        primary: root === null ? [{ path: fallback(env, homeDir) }] : [{ path: root, envVar }],
        selection: "first",
      };
    },
  };
}

export const ADAPTER_LOCATION_SPECS: readonly AdapterLocationSpec[] = [
  {
    id: "claude",
    label: "Claude Code",
    envVar: "CLAUDE_CONFIG_DIR",
    resolveCandidates(env, homeDir) {
      const configDir = readNonEmptyEnv(env, "CLAUDE_CONFIG_DIR");
      if (configDir !== null) {
        return {
          primary: [
            { path: path.join(configDir, "projects"), envVar: "CLAUDE_CONFIG_DIR" },
          ],
          fallback: [{ path: configDir, envVar: "CLAUDE_CONFIG_DIR" }],
          selection: "first",
        };
      }
      return {
        primary: [{ path: path.join(homeDir, ".claude", "projects") }],
        selection: "first",
      };
    },
  },
  {
    id: "codex",
    label: "Codex",
    envVar: "CODEX_HOME",
    resolveCandidates(env, homeDir) {
      const configuredHome = readNonEmptyEnv(env, "CODEX_HOME");
      const baseDir = configuredHome ?? path.join(homeDir, ".codex");
      const envVar = configuredHome !== null ? "CODEX_HOME" : undefined;
      return {
        primary: [
          { path: path.join(baseDir, "sessions"), envVar },
          { path: path.join(baseDir, "archived_sessions"), envVar },
        ],
        fallback: [{ path: baseDir, envVar }],
        selection: "all",
      };
    },
  },
  {
    id: "opencode",
    label: "OpenCode",
    envVar: "OPENCODE_DATA_DIR",
    resolveCandidates(env, homeDir) {
      const override = readNonEmptyEnv(env, "OPENCODE_DATA_DIR");
      if (override !== null) {
        return {
          primary: [{ path: override, envVar: "OPENCODE_DATA_DIR" }],
          selection: "all",
        };
      }

      const rawCandidates: AdapterCandidatePath[] = [
        { path: path.join(homeDir, ".local", "share", "opencode") },
      ];
      if (env["XDG_DATA_HOME"]) {
        rawCandidates.push({
          path: path.join(env["XDG_DATA_HOME"], "opencode"),
          envVar: "XDG_DATA_HOME",
        });
      }
      if (env["LOCALAPPDATA"]) {
        rawCandidates.push({
          path: path.join(env["LOCALAPPDATA"], "opencode"),
          envVar: "LOCALAPPDATA",
          platform: "win32",
        });
      }
      if (env["APPDATA"]) {
        rawCandidates.push({
          path: path.join(env["APPDATA"], "opencode"),
          envVar: "APPDATA",
          platform: "win32",
        });
      }
      rawCandidates.push({
        path: path.join(homeDir, "Library", "Application Support", "opencode"),
        platform: "darwin",
      });

      return {
        primary: rawCandidates,
        selection: "all",
      };
    },
  },
  {
    id: "pi",
    label: "Pi",
    envVar: "PI_CODING_AGENT_SESSION_DIR",
    async resolveCandidates(env, homeDir) {
      const sessionDirOverride = readNonEmptyEnv(
        env,
        "PI_CODING_AGENT_SESSION_DIR",
      );
      if (sessionDirOverride !== null) {
        return {
          primary: [
            {
              path: expandTilde(sessionDirOverride, homeDir),
              envVar: "PI_CODING_AGENT_SESSION_DIR",
            },
          ],
          selection: "first",
        };
      }

      const configuredAgentDir = readNonEmptyEnv(env, "PI_CODING_AGENT_DIR");
      const agentDir =
        configuredAgentDir !== null
          ? expandTilde(configuredAgentDir, homeDir)
          : path.join(homeDir, ".pi", "agent");
      const agentDirEnvVar =
        configuredAgentDir !== null ? "PI_CODING_AGENT_DIR" : undefined;

      const defaultSessions: AdapterCandidatePath = {
        path: path.join(agentDir, "sessions"),
        envVar: agentDirEnvVar,
      };
      const configuredSessionDir = await readPiSettingsSessionDir(
        agentDir,
        homeDir,
      );
      if (configuredSessionDir !== null) {
        return {
          primary: [{ path: configuredSessionDir, envVar: agentDirEnvVar }],
          fallback: [defaultSessions],
          selection: "first",
        };
      }
      return {
        primary: [defaultSessions],
        selection: "first",
      };
    },
  },
  {
    id: "antigravity",
    label: "Antigravity",
    envVar: "ANTIGRAVITY_DATA_DIR",
    resolveCandidates(env, homeDir) {
      const override = readNonEmptyEnv(env, "ANTIGRAVITY_DATA_DIR");
      if (override !== null) {
        return {
          primary: [{ path: override, envVar: "ANTIGRAVITY_DATA_DIR" }],
          selection: "all",
        };
      }

      const t3Home = readNonEmptyEnv(env, "T3_HOME");
      const rawCandidates: AdapterCandidatePath[] = [
        { path: path.join(homeDir, ".gemini", "antigravity", "brain") },
        t3Home !== null
          ? {
              path: path.join(t3Home, "userdata", "providers", "antigravity"),
              envVar: "T3_HOME",
            }
          : {
              path: path.join(
                homeDir,
                ".t3",
                "userdata",
                "providers",
                "antigravity",
              ),
            },
      ];
      if (env["APPDATA"]) {
        rawCandidates.push({
          path: path.join(env["APPDATA"], "antigravity"),
          envVar: "APPDATA",
          platform: "win32",
        });
      }

      return {
        primary: rawCandidates,
        selection: "all",
      };
    },
  },
  homeLocation("copilot", "GitHub Copilot CLI", "COPILOT_HOME", (_env, homeDir) => path.join(homeDir, ...[".copilot"])),
  homeLocation("droid", "Factory Droid", "FACTORY_HOME", (_env, homeDir) => path.join(homeDir, ...[".factory"])),
  homeLocation("hermes", "Hermes", "HERMES_HOME", (_env, homeDir) => path.join(homeDir, ...[".hermes"])),
  homeLocation("cursor", "Cursor", "CURSOR_HOME", (_env, homeDir) => path.join(homeDir, ...[".cursor"])),
  homeLocation("muse", "Muse", "MUSE_DATA_DIR", (env, homeDir) => path.resolve(homeDir, ...[env.XDG_DATA_HOME || path.join(homeDir, ".local", "share"), "muse"])),
  homeLocation("devin", "Devin", "DEVIN_CLI_HOME", (env, homeDir) => path.resolve(homeDir, ...[env.XDG_DATA_HOME || path.join(homeDir, ".local", "share"), "devin", "cli"])),
  {
    id: "t3-cache",
    label: "T3 Code scan cache",
    envVar: "T3_HOME",
    resolveCandidates(env, homeDir) {
      const configuredHome = readNonEmptyEnv(env, "T3_HOME");
      if (configuredHome !== null) {
        return {
          primary: [
            { path: path.join(configuredHome, "userdata"), envVar: "T3_HOME" },
          ],
          fallback: [{ path: configuredHome, envVar: "T3_HOME" }],
          selection: "first",
        };
      }
      return {
        primary: [{ path: path.join(homeDir, ".t3", "userdata") }],
        selection: "first",
      };
    },
  },
];

const SPEC_BY_ID: ReadonlyMap<SourceId, AdapterLocationSpec> = new Map(
  ADAPTER_LOCATION_SPECS.map((spec) => [spec.id, spec]),
);

async function collectExisting(
  candidates: readonly AdapterCandidatePath[],
  selection: "first" | "all",
): Promise<readonly string[]> {
  const existing: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = normalizeRootKey(candidate.path);
    if (seen.has(key)) {
      continue;
    }
    if (await pathExists(candidate.path)) {
      existing.push(candidate.path);
      if (selection === "first") {
        return existing;
      }
      seen.add(key);
    }
  }
  return existing;
}

export async function detectAdapterRoots(
  id: SourceId,
  env: NodeJS.ProcessEnv,
  homeDir: string,
): Promise<readonly string[]> {
  const spec = SPEC_BY_ID.get(id);
  if (spec === undefined) {
    return [];
  }
  const { primary, fallback, selection } = await spec.resolveCandidates(env, homeDir);
  const existingPrimary = await collectExisting(primary, selection);
  if (existingPrimary.length > 0) {
    return existingPrimary;
  }
  if (fallback !== undefined && fallback.length > 0) {
    return collectExisting(fallback, selection);
  }
  return [];
}

export async function listCheckedAdapterLocations(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  platform: NodeJS.Platform = process.platform,
): Promise<readonly CheckedAdapterLocation[]> {
  // Detection also accepts legacy locations from other platforms.
  return Promise.all(
    ADAPTER_LOCATION_SPECS.map(async (spec) => {
      const { primary, fallback, selection } = await spec.resolveCandidates(env, homeDir);
      const checked = fallback && (await collectExisting(primary, selection)).length === 0
        ? [...primary, ...fallback]
        : primary;

      return {
        id: spec.id,
        label: spec.label,
        envVar: spec.envVar,
        candidates: checked.filter(
          (candidate) => candidate.platform === undefined || candidate.platform === platform,
        ),
      };
    }),
  );
}
