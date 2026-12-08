import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseTimestampMs } from "../../src/domain/parse.js";

const ISO = "2026-03-01T12:00:00.000Z";
const ISO_MS = Date.parse(ISO);

describe("parseTimestampMs", () => {
  it("milliseconds: passes every finite number through unchanged, even small or fractional ones", () => {
    expect(parseTimestampMs(1_700_000_000, "milliseconds")).toBe(1_700_000_000);
    expect(parseTimestampMs(99_999_999_999.5, "milliseconds")).toBe(99_999_999_999.5);
    expect(parseTimestampMs(0, "milliseconds")).toBe(0);
    expect(parseTimestampMs(-5, "milliseconds")).toBe(-5);
    expect(parseTimestampMs(Number.NaN, "milliseconds")).toBeNull();
    expect(parseTimestampMs(Number.POSITIVE_INFINITY, "milliseconds")).toBeNull();
  });

  it("milliseconds: parses ISO strings and rejects bigint and blank strings", () => {
    expect(parseTimestampMs(ISO, "milliseconds")).toBe(ISO_MS);
    expect(parseTimestampMs("   ", "milliseconds")).toBeNull();
    expect(parseTimestampMs("not a date", "milliseconds")).toBeNull();
    expect(parseTimestampMs(1_700_000_000_000n, "milliseconds")).toBeNull();
  });

  it("secondsOrMilliseconds: numbers below 1e11 are seconds, from 1e11 up are milliseconds", () => {
    expect(parseTimestampMs(99_999_999_999, "secondsOrMilliseconds")).toBe(99_999_999_999_000);
    expect(parseTimestampMs(100_000_000_000, "secondsOrMilliseconds")).toBe(100_000_000_000);
    expect(parseTimestampMs(1_700_000_000.9, "secondsOrMilliseconds")).toBe(1_700_000_000_900);
    expect(parseTimestampMs(1_700_000_000_000.7, "secondsOrMilliseconds")).toBe(1_700_000_000_000);
    expect(parseTimestampMs(0, "secondsOrMilliseconds")).toBeNull();
    expect(parseTimestampMs(-1, "secondsOrMilliseconds")).toBeNull();
    expect(parseTimestampMs(Number.NaN, "secondsOrMilliseconds")).toBeNull();
  });

  it("secondsOrMilliseconds: hands strings to Date.parse, so a bare seconds count is not a date, and rejects bigint", () => {
    expect(parseTimestampMs(ISO, "secondsOrMilliseconds")).toBe(ISO_MS);
    expect(parseTimestampMs("1970-01-01T00:00:00.000Z", "secondsOrMilliseconds")).toBeNull();
    expect(parseTimestampMs("", "secondsOrMilliseconds")).toBeNull();
    expect(parseTimestampMs(1_700_000_000n, "secondsOrMilliseconds")).toBeNull();
    expect(parseTimestampMs("1700000000", "secondsOrMilliseconds")).toBeNull();
    expect(parseTimestampMs(" 2026 ", "secondsOrMilliseconds")).toBe(Date.parse("2026"));
  });

  it("secondsOrMillisecondsLoose: applies the 1e11 cutoff to numeric strings and bigint too", () => {
    expect(parseTimestampMs(" 1700000000 ", "secondsOrMillisecondsLoose")).toBe(1_700_000_000_000);
    expect(parseTimestampMs("1700000000.5", "secondsOrMillisecondsLoose")).toBe(1_700_000_000_500);
    expect(parseTimestampMs("100000000000", "secondsOrMillisecondsLoose")).toBe(100_000_000_000);
    expect(parseTimestampMs(1_700_000_000n, "secondsOrMillisecondsLoose")).toBe(1_700_000_000_000);
    expect(parseTimestampMs(1_700_000_000_000n, "secondsOrMillisecondsLoose")).toBe(1_700_000_000_000);
    expect(parseTimestampMs(0n, "secondsOrMillisecondsLoose")).toBeNull();
    expect(parseTimestampMs("0", "secondsOrMillisecondsLoose")).toBeNull();
    expect(parseTimestampMs("12abc", "secondsOrMillisecondsLoose")).toBeNull();
    expect(parseTimestampMs(ISO, "secondsOrMillisecondsLoose")).toBe(ISO_MS);
    expect(parseTimestampMs({}, "secondsOrMillisecondsLoose")).toBeNull();
  });
});

describe("shared parse helpers", () => {
  it("are defined only in src/domain/parse.ts", () => {
    const srcRoot = fileURLToPath(new URL("../../src", import.meta.url));
    const sharedModule = path.join(srcRoot, "domain", "parse.ts");
    const reserved = new Set(["parseTimestampMs", "isRecord", "isJsonRecord", "compareStrings", "extractFileStem", "fileStem"]);
    const definesReserved = (file: string) => {
      const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
      let found = false;
      const visit = (node: ts.Node): void => {
        if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
          node.name !== undefined && ts.isIdentifier(node.name) && reserved.has(node.name.text)) {
          found = true;
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      return found;
    };
    const offenders = (readdirSync(srcRoot, { recursive: true }) as string[])
      .filter((entry) => entry.endsWith(".ts"))
      .map((entry) => path.join(srcRoot, entry))
      .filter((file) => file !== sharedModule && definesReserved(file))
      .map((file) => path.relative(srcRoot, file).replaceAll("\\", "/"));
    expect(
      offenders,
      "Import parseTimestampMs, isRecord, compareStrings and fileStem from src/domain/parse.ts instead of defining them locally",
    ).toEqual([]);
  });
});
