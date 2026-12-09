import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { getOrCreateHostId } from "../ledger/store.js";

/**
 * Per-machine state that must never sync between machines, unlike
 * `AGENTYEAR_HOME`, which people may keep in a synced folder.
 */
export function machineStateDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, homeDir: string): string {
  if (platform === "win32") {
    return path.join(env["LOCALAPPDATA"]?.trim() || path.join(homeDir, "AppData", "Local"), "agentyear");
  }
  if (platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support", "agentyear");
  }
  return path.join(env["XDG_STATE_HOME"]?.trim() || path.join(homeDir, ".local", "state"), "agentyear");
}

function osUser(env: NodeJS.ProcessEnv): string {
  try {
    return os.userInfo().username;
  } catch {
    return env["USER"] ?? env["USERNAME"] ?? "";
  }
}

export interface MachineIdentity {
  /** A random id kept in machine-local state, created atomically and owner-only. */
  readonly hostId: string;
  /** A salted hash of the hostname and OS user: tells apart two machines that share a copied `hostId`. */
  readonly machine: string;
}

export async function getMachineIdentity(env: NodeJS.ProcessEnv, homeDir: string): Promise<MachineIdentity> {
  const hostId = await getOrCreateHostId(machineStateDir(env, process.platform, homeDir));
  const machine = createHash("sha256")
    .update(`agentyear-machine\0${hostId}\0${os.hostname()}\0${osUser(env)}`, "utf8")
    .digest("hex")
    .slice(0, 16);
  return { hostId, machine };
}
