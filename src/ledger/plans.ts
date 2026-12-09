import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parsePlanEntries, planYear } from "../domain/plans.js";
import type { PlanEntry } from "../domain/types.js";
import { atomicWriteFile, errorCode, withFileLock } from "./store.js";

/** Confirmed plans live in agentyear's own config, never in the ledger. */
export function plansConfigFile(agentyearHome: string): string {
  return path.join(agentyearHome, "plans.json");
}

const MAX_CONFIG_BYTES = 64 * 1024;

/** Null when the user never saved plans; a corrupt file reads as never saved. */
export async function readConfirmedPlans(file: string): Promise<PlanEntry[] | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  if (text.length > MAX_CONFIG_BYTES) return null;
  try {
    const raw = JSON.parse(text) as unknown;
    if (typeof raw !== "object" || raw === null || (raw as { version?: unknown }).version !== 1) {
      return null;
    }
    return parsePlanEntries((raw as { plans?: unknown }).plans);
  } catch {
    return null;
  }
}

/** Replaces one year's plans and keeps the rest, owner-only like the rest of agentyear's state. */
export async function saveConfirmedPlans(
  file: string,
  year: number,
  plans: readonly PlanEntry[],
): Promise<PlanEntry[]> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(`${file}.lock`, async () => {
    const kept = ((await readConfirmedPlans(file)) ?? []).filter((plan) => planYear(plan) !== year);
    const next = [...kept, ...plans];
    await atomicWriteFile(file, `${JSON.stringify({ version: 1, plans: next }, null, 2)}\n`, {
      ownerOnly: true,
    });
    return next;
  });
}
