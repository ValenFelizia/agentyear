import path from "node:path";
import type { SourceId } from "../domain/types.js";
import { pathExists } from "./shared.js";

export interface AdapterCandidatePath {
  readonly path: string;
  readonly envVar?: string | undefined;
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
  ) => AdapterCandidateSet;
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

function dedupeCandidates(
  candidates: readonly AdapterCandidatePath[],
): readonly AdapterCandidatePath[] {
  const unique: AdapterCandidatePath[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = normalizeRootKey(candidate.path);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(candidate);
  }
  return unique;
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
        });
      }
      if (env["APPDATA"]) {
        rawCandidates.push({
          path: path.join(env["APPDATA"], "opencode"),
          envVar: "APPDATA",
        });
      }
      rawCandidates.push({
        path: path.join(homeDir, "Library", "Application Support", "opencode"),
      });

      return {
        primary: dedupeCandidates(rawCandidates),
        selection: "all",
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
        });
      }

      return {
        primary: dedupeCandidates(rawCandidates),
        selection: "all",
      };
    },
  },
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
  for (const candidate of candidates) {
    if (await pathExists(candidate.path)) {
      existing.push(candidate.path);
      if (selection === "first") {
        return existing;
      }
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
  const { primary, fallback, selection } = spec.resolveCandidates(env, homeDir);
  const existingPrimary = await collectExisting(primary, selection);
  if (existingPrimary.length > 0) {
    return existingPrimary;
  }
  if (fallback !== undefined && fallback.length > 0) {
    return collectExisting(fallback, selection);
  }
  return [];
}

export function listCheckedAdapterLocations(
  env: NodeJS.ProcessEnv,
  homeDir: string,
): readonly CheckedAdapterLocation[] {
  return ADAPTER_LOCATION_SPECS.map((spec) => ({
    id: spec.id,
    label: spec.label,
    envVar: spec.envVar,
    candidates: spec.resolveCandidates(env, homeDir).primary,
  }));
}
