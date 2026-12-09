import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { formatLocalDay } from "../domain/normalize.js";
import type { PlanSignals } from "../domain/plans.js";

const MAX_CONFIG_BYTES = 32 * 1024 * 1024;

/** The only keys parsing keeps; ids, emails and org names never reach an object. */
const KEPT_KEYS = new Set(["oauthAccount", "billingType", "subscriptionCreatedAt"]);

function claudeConfigFile(env: NodeJS.ProcessEnv, homeDir: string): string {
  const configDir = env["CLAUDE_CONFIG_DIR"]?.trim();
  return path.join(configDir ? configDir : homeDir, ".claude.json");
}

/**
 * Reads whether the Claude Code account bills a subscription, and the month it
 * started, from `~/.claude.json`. Credentials (`.credentials.json`, the
 * keychain) are never read, so the tier stays unknown.
 */
export async function readClaudeSubscription(
  env: NodeJS.ProcessEnv,
  homeDir: string,
  hostTimeZone: string,
): Promise<PlanSignals["claudeSubscription"]> {
  const file = claudeConfigFile(env, homeDir);
  let parsed: unknown;
  try {
    if ((await stat(file)).size > MAX_CONFIG_BYTES) return undefined;
    parsed = JSON.parse(await readFile(file, "utf8"), (key, value: unknown) =>
      key === "" || KEPT_KEYS.has(key) ? value : undefined,
    );
  } catch {
    return undefined;
  }
  const account =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { oauthAccount?: unknown }).oauthAccount
      : undefined;
  if (typeof account !== "object" || account === null) return undefined;
  const { billingType, subscriptionCreatedAt } = account as Record<string, unknown>;
  if (typeof billingType !== "string" || !/subscription/i.test(billingType)) return undefined;
  const startMs = typeof subscriptionCreatedAt === "string" ? Date.parse(subscriptionCreatedAt) : NaN;
  return {
    startMonth: Number.isFinite(startMs)
      ? formatLocalDay(new Date(startMs), hostTimeZone).slice(0, 7)
      : null,
  };
}
