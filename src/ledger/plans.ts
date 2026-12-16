import { mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parsePlanEntries, planYear } from "../domain/plans.js";
import type { PlanEntry } from "../domain/types.js";
import { atomicWriteFile, errorCode, withFileLock } from "./store.js";

/** Confirmed plans live in agentyear's own config, never in the ledger. */
export function plansConfigFile(agentyearHome: string): string {
  return path.join(agentyearHome, "plans.json");
}

const MAX_CONFIG_BYTES = 64 * 1024;

/** Null when the file is missing; throws when it exists but isn't a valid plans file. */
async function loadPlansFile(file: string): Promise<PlanEntry[] | null> {
  let text: string;
  try {
    if ((await stat(file)).size > MAX_CONFIG_BYTES) throw new Error("plans.json is too large");
    text = await readFile(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  const raw = JSON.parse(text) as unknown;
  const plans =
    typeof raw === "object" && raw !== null && (raw as { version?: unknown }).version === 1
      ? parsePlanEntries((raw as { plans?: unknown }).plans)
      : null;
  if (plans === null) throw new Error("plans.json is not a valid plans file");
  return plans;
}

/** Null when the user never saved plans; a corrupt file reads as never saved. */
export async function readConfirmedPlans(file: string): Promise<PlanEntry[] | null> {
  try {
    return await loadPlansFile(file);
  } catch {
    return null;
  }
}

/**
 * Replaces one year's plans and keeps the rest, owner-only like the rest of
 * agentyear's state. Throws without writing when the existing file can't be
 * read as plans, so a save never replaces history it couldn't keep.
 */
export async function saveConfirmedPlans(
  file: string,
  year: number,
  plans: readonly PlanEntry[],
): Promise<PlanEntry[]> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(`${file}.lock`, async () => {
    const kept = ((await loadPlansFile(file)) ?? []).filter((plan) => planYear(plan) !== year);
    const next = parsePlanEntries([...kept, ...plans]);
    if (next === null) throw new Error("The merged plans are not a valid plans file");
    const text = `${JSON.stringify({ version: 1, plans: next }, null, 2)}\n`;
    if (Buffer.byteLength(text, "utf8") > MAX_CONFIG_BYTES) throw new Error("plans.json would be too large");
    await atomicWriteFile(file, text, { ownerOnly: true });
    return next;
  });
}
