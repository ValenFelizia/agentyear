import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { formatLocalDay } from "../domain/normalize.js";
import type { PlanSignals } from "../domain/plans.js";

const MAX_CONFIG_BYTES = 32 * 1024 * 1024;

export interface ClaudeAccountFields {
  readonly billingType?: string;
  readonly subscriptionCreatedAt?: string;
}

/** The only keys parsing keeps below the root; ids, emails and org names never reach an object. */
const KEPT_KEYS = new Set(["oauthAccount", "billingType", "subscriptionCreatedAt"]);

function projectAccount(value: unknown): ClaudeAccountFields {
  const account =
    typeof value === "object" && value !== null ? (value as { oauthAccount?: unknown }).oauthAccount : undefined;
  if (typeof account !== "object" || account === null) return {};
  const { billingType, subscriptionCreatedAt } = account as Record<string, unknown>;
  return {
    ...(typeof billingType === "string" ? { billingType } : {}),
    ...(typeof subscriptionCreatedAt === "string" ? { subscriptionCreatedAt } : {}),
  };
}

/**
 * Parses `~/.claude.json` to exactly `oauthAccount.billingType` and
 * `oauthAccount.subscriptionCreatedAt`. Values under other keys are dropped
 * as they are parsed, and the root (key "", like any property named "") is
 * replaced by that projection, so nothing else survives the parse.
 */
export function parseClaudeAccount(text: string): ClaudeAccountFields {
  return JSON.parse(text, (key, value: unknown) =>
    key === "" ? projectAccount(value) : KEPT_KEYS.has(key) ? value : undefined,
  ) as ClaudeAccountFields;
}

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
  let account: ClaudeAccountFields;
  try {
    if ((await stat(file)).size > MAX_CONFIG_BYTES) return undefined;
    account = parseClaudeAccount(await readFile(file, "utf8"));
  } catch {
    return undefined;
  }
  const { billingType, subscriptionCreatedAt } = account;
  if (billingType === undefined || !/subscription/i.test(billingType)) return undefined;
  const startMs = typeof subscriptionCreatedAt === "string" ? Date.parse(subscriptionCreatedAt) : NaN;
  return {
    startMonth: Number.isFinite(startMs)
      ? formatLocalDay(new Date(startMs), hostTimeZone).slice(0, 7)
      : null,
  };
}
