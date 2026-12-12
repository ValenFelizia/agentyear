import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Script } from "node:vm";
import { afterEach, describe, expect, expectTypeOf, it } from "vitest";
import { runCli } from "../src/cli.js";
import type {
  PeakActivityHour,
  PeakStartHour,
  RecapReport,
} from "../src/domain/types.js";
import { startStudioServer, type StudioServerHandle } from "../src/studio/server.js";
import { openStudioSession } from "./studio/session.js";

const tempDirs: string[] = [];
const handles: StudioServerHandle[] = [];

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

interface FakeElement {
  readonly tagName: string;
  readonly id: string;
  className: string;
  hidden: boolean;
  disabled: boolean;
  open: boolean;
  width: number;
  height: number;
  title: string;
  type: string;
  readonly dataset: Record<string, string>;
  readonly attributes: Map<string, string>;
  readonly children: (FakeElement | string)[];
  readonly listeners: Map<string, (() => void)[]>;
  readonly style: { setProperty(name: string, value: string): void };
  textContent: string;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  append(...nodes: (FakeElement | string)[]): void;
  addEventListener(event: string, listener: () => void): void;
  click(): void;
  focus(): void;
  showModal(): void;
  close(): void;
  querySelector(selector: string): FakeElement | null;
  getContext?(kind: string): Record<string, unknown>;
}

function collectText(node: FakeElement | string): string {
  if (typeof node === "string") return node;
  if (node.hidden) return "";
  if (node.children.length === 0) return node.textContent;
  return node.children.map(collectText).join("");
}

async function runStudioCard(report: RecapReport) {
  const handle = await startStudioServer({ report, skipQuiz: true });
  handles.push(handle);

  const studioFetch = await openStudioSession(handle.url);
  const htmlRes = await studioFetch("/");
  expect(htmlRes.status).toBe(200);
  const html = await htmlRes.text();

  const drawnCanvasStrings: string[] = [];
  const canvasCtx: Record<string, unknown> = {
    fillStyle: "",
    strokeStyle: "",
    font: "",
    letterSpacing: "0px",
    textAlign: "left",
    textBaseline: "alphabetic",
    lineWidth: 1,
    lineCap: "butt",
    fillRect: () => {},
    beginPath: () => {},
    roundRect: () => {},
    arc: () => {},
    fill: () => {},
    stroke: () => {},
    measureText: (str: string) => ({
      width: str.length * 7,
      fontBoundingBoxAscent: 12,
      fontBoundingBoxDescent: 3,
    }),
    fillText: (str: string) => {
      drawnCanvasStrings.push(String(str));
    },
  };

  const elementsById = new Map<string, FakeElement>();
  const createElement = (tagName: string, id = "", hidden = false): FakeElement => {
    let ownText = "";
    const attributes = new Map<string, string>();
    const children: (FakeElement | string)[] = [];
    const listeners = new Map<string, (() => void)[]>();
    const el: FakeElement = {
      tagName: tagName.toLowerCase(),
      id,
      className: "",
      hidden,
      disabled: false,
      open: false,
      width: 0,
      height: 0,
      title: "",
      type: "",
      dataset: {},
      attributes,
      children,
      listeners,
      style: { setProperty() {} },
      get textContent() {
        return children.length > 0 ? children.map(collectText).join("") : ownText;
      },
      set textContent(value: string) {
        children.length = 0;
        ownText = String(value);
      },
      setAttribute(name: string, value: string) {
        attributes.set(name, String(value));
      },
      getAttribute(name: string) {
        return attributes.get(name) ?? null;
      },
      append(...nodes: (FakeElement | string)[]) {
        children.push(...nodes);
      },
      addEventListener(event: string, listener: () => void) {
        const list = listeners.get(event) ?? [];
        list.push(listener);
        listeners.set(event, list);
      },
      click() {
        for (const fn of listeners.get("click") ?? []) fn();
      },
      focus() {},
      showModal() {
        el.open = true;
      },
      close() {
        el.open = false;
      },
      querySelector(selector: string) {
        const target = selector.toLowerCase();
        for (const child of children) {
          if (typeof child !== "string") {
            if (child.tagName === target) return child;
            const nested = child.querySelector(selector);
            if (nested) return nested;
          }
        }
        return null;
      },
      ...(tagName.toLowerCase() === "canvas" ? { getContext: () => canvasCtx } : {}),
    };
    if (id) elementsById.set(id, el);
    return el;
  };

  for (const match of html.matchAll(/<([a-z0-9-]+)\b([^>]*\bid="([^"]+)"[^>]*)>/gi)) {
    createElement(match[1]!, match[3]!, /\bhidden\b/.test(match[2]!));
  }

  const fetchPromises: Promise<unknown>[] = [];
  const context = {
    document: {
      title: "",
      getElementById: (id: string) => {
        const found = elementsById.get(id);
        if (!found) throw new Error(`Missing element #${id} in studio template`);
        return found;
      },
      createElement: (tag: string) => createElement(tag),
      fonts: { add: () => {} },
    },
    fetch: (input: string, init?: RequestInit) => {
      const p = studioFetch(input, init);
      fetchPromises.push(p);
      return p;
    },
    URL,
    atob: globalThis.atob,
    setTimeout,
    clearTimeout,
    navigator: {},
  };

  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(
    ([, code]) => code ?? "",
  );
  for (const code of scripts) {
    new Script(code).runInNewContext(context);
  }

  await Promise.all(fetchPromises);
  await new Promise((resolve) => setTimeout(resolve, 25));

  const readPrivacyRows = (): [string, string][] => {
    elementsById.get("btn-whats-on-card")!.click();
    const body = elementsById.get("privacy-body")!;
    return body.children
      .filter((child): child is FakeElement => typeof child !== "string" && child.className === "row")
      .map((row) => {
        const cells = row.children.filter((c): c is FakeElement => typeof c !== "string");
        return [collectText(cells[0]!), collectText(cells[1]!)];
      });
  };

  return { elementsById, drawnCanvasStrings, readPrivacyRows };
}

async function writeDivergentPeakHourFixtures(): Promise<{
  homeDir: string;
  claudeDir: string;
}> {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "agentyear-peak-hours-"));
  tempDirs.push(homeDir);
  const claudeDir = path.join(homeDir, "claude");
  const projectDir = path.join(claudeDir, "projects", "fixture");
  await mkdir(projectDir, { recursive: true });

  // 12 sessions across 6 days: every session starts at 23:00 UTC (Night Owl start peak = 23)
  // while 3 of its 4 messages happen at 01:xx UTC the next morning (activity peak = 1).
  let sessionIndex = 0;
  for (let day = 1; day <= 6; day += 1) {
    const startDay = `2026-06-${String(day).padStart(2, "0")}`;
    const nextDay = `2026-06-${String(day + 1).padStart(2, "0")}`;
    for (let slot = 0; slot < 2; slot += 1) {
      const sessionId = `night-session-${String(sessionIndex).padStart(2, "0")}`;
      const startMinute = String(slot * 10).padStart(2, "0");
      const timestamps = [
        `${startDay}T23:${startMinute}:00.000Z`,
        `${nextDay}T01:${String(slot * 20 + 5).padStart(2, "0")}:00.000Z`,
        `${nextDay}T01:${String(slot * 20 + 10).padStart(2, "0")}:00.000Z`,
        `${nextDay}T01:${String(slot * 20 + 15).padStart(2, "0")}:00.000Z`,
      ];
      const lines = timestamps.map((timestamp, msgIndex) =>
        JSON.stringify({
          type: "assistant",
          sessionId,
          timestamp,
          message: {
            id: `${sessionId}-msg-${msgIndex}`,
            model: "claude-sonnet-4-6",
            usage: { input_tokens: 100, output_tokens: 100 },
          },
        }),
      );
      await writeFile(path.join(projectDir, `${sessionId}.jsonl`), lines.join("\n"));
      sessionIndex += 1;
    }
  }

  return { homeDir, claudeDir };
}

function assertPeakHourTypeSeparation(report: RecapReport): void {
  expectTypeOf(report.peakActivityHour).toEqualTypeOf<PeakActivityHour | null>();
  expectTypeOf(report.peakStartHour).toEqualTypeOf<PeakStartHour | null>();
  expectTypeOf<"peakLocalHour" extends keyof RecapReport ? true : false>().toEqualTypeOf<false>();

  // @ts-expect-error RecapReport must not expose the ambiguous peakLocalHour field.
  void report.peakLocalHour;

  const acceptActivity = (_hour: PeakActivityHour): void => {};
  const acceptStart = (_hour: PeakStartHour): void => {};

  if (report.peakActivityHour !== null && report.peakStartHour !== null) {
    acceptActivity(report.peakActivityHour);
    acceptStart(report.peakStartHour);
    // @ts-expect-error PeakStartHour must not be assignable to PeakActivityHour.
    acceptActivity(report.peakStartHour);
    // @ts-expect-error PeakActivityHour must not be assignable to PeakStartHour.
    acceptStart(report.peakActivityHour);
    // @ts-expect-error Plain numbers must not be assignable to PeakActivityHour.
    acceptActivity(1);
    // @ts-expect-error Plain numbers must not be assignable to PeakStartHour.
    acceptStart(23);
  }
}

describe("peakActivityHour vs peakStartHour separation", () => {
  it("reports distinct activity and start peak hours consistently across JSON, terminal, and studio personas", async () => {
    const { homeDir, claudeDir } = await writeDivergentPeakHourFixtures();
    const env: NodeJS.ProcessEnv = {
      AGENTYEAR_HOME: path.join(homeDir, "agentyear"),
      CLAUDE_CONFIG_DIR: claudeDir,
    };

    let jsonOut = "";
    const jsonExit = await runCli(["--json", "--year", "2026"], {
      env,
      homeDir,
      stdout: (text) => {
        jsonOut += text;
      },
      stderr: () => {},
      isTTY: false,
      now: new Date("2026-12-06T12:00:00.000Z"),
      hostTimeZone: "UTC",
    });
    expect(jsonExit).toBe(0);

    const report = JSON.parse(jsonOut) as RecapReport;
    expect(report.peakActivityHour).toBe(1);
    expect(report.peakStartHour).toBe(23);
    expect("peakLocalHour" in report).toBe(false);
    expect(report.persona.id).toBe("night-owl");
    expect(report.persona.evidence.kind).toBe("hours");
    expect(report.alternatePersona?.id).toBe("loyalist");

    let terminalOut = "";
    const terminalExit = await runCli(["--no-open", "--year", "2026"], {
      env,
      homeDir,
      stdout: (text) => {
        terminalOut += text;
      },
      stderr: () => {},
      isTTY: false,
      now: new Date("2026-12-06T12:00:00.000Z"),
      hostTimeZone: "UTC",
    });
    expect(terminalExit).toBe(0);
    expect(terminalOut).toContain("Peak activity hour: 01:00");
    expect(terminalOut).toContain("Peak start hour: 23:00");
    expect(terminalOut).not.toContain("Peak hour:");

    const studio = await runStudioCard(report);
    const primaryRows = studio.readPrivacyRows();
    expect(primaryRows).toContainEqual(["Peak activity hour", "01:00"]);
    expect(primaryRows.some(([label]) => label === "Peak hour" || label === "Peak start hour")).toBe(
      false,
    );
    expect(studio.drawnCanvasStrings).toContain("Peak activity hour");
    expect(studio.drawnCanvasStrings).toContain("01:00");
    expect(studio.drawnCanvasStrings).not.toContain("Peak start hour");
    expect(studio.drawnCanvasStrings).not.toContain("Peak hour");

    // Switching from Night Owl (hours evidence) to Loyalist (non-hours evidence) keeps the same stat slot.
    studio.drawnCanvasStrings.length = 0;
    const altButton = studio.elementsById.get("alt")!.querySelector("button");
    expect(altButton).not.toBeNull();
    altButton!.click();

    const alternateRows = studio.readPrivacyRows();
    expect(alternateRows).toContainEqual(["Peak activity hour", "01:00"]);
    expect(alternateRows.some(([label]) => label === "Peak hour" || label === "Peak start hour")).toBe(
      false,
    );
    expect(studio.drawnCanvasStrings).toContain("Peak activity hour");
    expect(studio.drawnCanvasStrings).toContain("01:00");
    expect(studio.drawnCanvasStrings).not.toContain("Peak hour");
  });

  it("enforces compile-time separation between PeakActivityHour and PeakStartHour", () => {
    expect(assertPeakHourTypeSeparation).toBeTypeOf("function");
  });
});
