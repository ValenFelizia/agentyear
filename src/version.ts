import { readFile } from "node:fs/promises";

const PACKAGE_JSON_URL = new URL("../package.json", import.meta.url);

export async function readPackageVersion(): Promise<string> {
  const raw = await readFile(PACKAGE_JSON_URL, "utf8");
  const pkg = JSON.parse(raw) as { readonly version?: unknown };
  if (typeof pkg.version !== "string" || pkg.version.trim().length === 0) {
    throw new Error("Invalid or missing version in package.json.");
  }
  return pkg.version.trim();
}
