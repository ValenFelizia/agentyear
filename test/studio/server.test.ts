import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { request } from "node:http";
import os from "node:os";
import path from "node:path";
import { Script } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { aggregateRecap } from "../../src/domain/aggregate.js";
import type { RecapReport } from "../../src/domain/types.js";
import {
  openBrowser,
  startStudioServer,
  type DetachedStudioHandle,
  type DetachedStudioOptions,
  type StudioServerHandle,
} from "../../src/studio/server.js";
import { openStudioSession } from "./session.js";

const handles: StudioServerHandle[] = [];
const builtTemplate = new URL("../../dist/studio/template.html", import.meta.url);
const builtDetached = new URL("../../dist/studio/detached.js", import.meta.url);
const builtServer = new URL("../../dist/studio/server.js", import.meta.url);
const builtAggregate = new URL("../../dist/domain/aggregate.js", import.meta.url);
const demoHistoryModule = new URL("../fixtures/demo-history.mjs", import.meta.url);

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
});

function createSampleReport(): RecapReport {
  return aggregateRecap({
    year: 2026,
    hostTimeZone: "UTC",
    generatedAtUtc: "2026-12-06T12:00:00.000Z",
    sessions: [
      {
        schemaVersion: 1,
        hostId: "host-hash-001",
        hostTimeZone: "UTC",
        provider: "claude",
        source: "claude",
        sessionId: "sess-1",
        workspaceHash: "abcd1234ef567890",
        startedAtUtc: "2026-06-15T14:00:00.000Z",
        endedAtUtc: "2026-06-15T14:45:00.000Z",
        localDay: "2026-06-15",
        primaryModel: "claude-sonnet-4-5",
        models: {
          "claude-sonnet-4-5": {
            uncachedInputTokens: 1200,
            cachedInputTokens: 8000,
            cacheCreationTokens: 500,
            outputTokens: 2400,
            reasoningTokens: 0,
          },
        },
        totals: {
          uncachedInputTokens: 1200,
          cachedInputTokens: 8000,
          cacheCreationTokens: 500,
          outputTokens: 2400,
          reasoningTokens: 0,
        },
        tokenDefinitionApplied: "anthropic-split",
        costUsd: 0.42,
        cacheSavingsUsd: 0.18,
        pricingVersion: "litellm-2026-12-06",
        activeDurationMs: 1_200_000,
        behavior: {
          toolCalls: { Read: 5, Bash: 3, CustomProbe: 1 },
          messageCount: 12,
          peakLocalHour: 14,
        },
      },
    ],
  });
}

function getWithHost(
  port: number,
  pathname: string,
  host: string,
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path: pathname, method: "GET", headers: { Host: host } },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const LAUNCH_URL_PATTERN = /^http:\/\/127\.0\.0\.1:(\d+)\/\?token=[A-Za-z0-9_-]{43}$/;

describe("studio loopback server E2E", () => {
  it.skipIf(!existsSync(builtTemplate))("ships a self-contained studio with valid scripts and embedded fonts", async () => {
    const html = await readFile(builtTemplate, "utf8");
    expect(html).not.toMatch(/\/\*@(fonts|duration|providers|card-renderer|wrapped|reel)\*\//);
    const externalUrls = [...html.matchAll(/https?:\/\/[^\s"'<>]+/gi)].map(([url]) => url);
    expect(externalUrls.sort()).toEqual([
      "https://github.com/ValenFelizia/agentyear",
      "https://x.com/intent/post",
    ]);
    expect(html).not.toMatch(/\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/);

    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(([, code]) => code ?? "");
    expect(scripts.length).toBeGreaterThan(0);
    scripts.forEach((code) => new Script(code));

    const fonts = /const EMBEDDED_FONTS = (\[[^\r\n]+\]);/.exec(html)?.[1];
    expect(fonts).toBeDefined();
    const fontData = [...(fonts ?? "").matchAll(/"data":"([A-Za-z0-9+/=]+)"/g)];
    const families = new Set([...(fonts ?? "").matchAll(/"family":"([^"]+)"/g)].map(([, family]) => family));
    expect(families).toEqual(new Set(["Schibsted Grotesk", "Martian Mono", "Big Shoulders Display", "Geist", "Geist Mono", "Instrument Serif"]));
    expect(fontData).toHaveLength(13);
    for (const [, base64] of fontData) {
      const bytes = Buffer.from(base64 ?? "", "base64");
      expect(bytes.subarray(0, 4).toString("ascii")).toBe("wOF2");
      expect(bytes.length).toBeGreaterThan(48);
    }

    const formatter = scripts.find((code) => code.includes("function formatActiveDuration("));
    expect(formatter).toBeDefined();
    const result: unknown = new Script(`${formatter}\n[formatActiveDuration(21_599_999), formatActiveDuration(21_600_000)]`)
      .runInNewContext();
    expect(result).toEqual(["5h 59m", "6h"]);
  });

  it("builds a cost-free X share intent from the served studio template and recap payload", async () => {
    const report = createSampleReport();
    expect(report.costUsd).toBeGreaterThan(0);

    const handle = await startStudioServer({ report });
    handles.push(handle);

    const studioFetch = await openStudioSession(handle.url);
    const [htmlRes, apiRes] = await Promise.all([
      studioFetch("/"),
      studioFetch("/api/recap.json"),
    ]);
    expect(htmlRes.status).toBe(200);
    expect(apiRes.status).toBe(200);

    const html = await htmlRes.text();
    const payload = (await apiRes.json()) as RecapReport;
    expect(html).toContain(">Share on X</button>");

    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(([, code]) => code ?? "");
    const shareScript = scripts.find((code) => code.includes("function buildXShareUrl("));
    expect(shareScript).toBeDefined();

    const rawUrl = new Script(`${shareScript}\nbuildXShareUrl(report, report.persona)`)
      .runInNewContext({ URL, report: payload }) as string;
    const shareUrl = new URL(rawUrl);
    expect(`${shareUrl.origin}${shareUrl.pathname}`).toBe("https://x.com/intent/post");
    expect(shareUrl.searchParams.get("url")).toBe("https://github.com/ValenFelizia/agentyear");

    const text = shareUrl.searchParams.get("text") ?? "";
    expect(text).toContain(String(payload.year));
    expect(text).toContain(payload.persona.title);
    expect(text).toContain("2.4K output tokens");
    expect(text).toContain("npx agentyear");
    expect(text).not.toContain("$");
    expect(text).not.toContain("abcd1234ef567890");
    expect(text).not.toContain("sess-1");

    const altUrl = new URL(
      new Script(`${shareScript}\nbuildXShareUrl(report, persona)`).runInNewContext({
        URL,
        report: {
          ...payload,
          totals: { ...payload.totals, outputTokens: 1_200_000_000 },
        },
        persona: { ...payload.persona, title: "Multi-Agent Conductor" },
      }) as string,
    );
    const altText = altUrl.searchParams.get("text") ?? "";
    expect(altText).toContain("Multi-Agent Conductor");
    expect(altText).toContain("1.20B output tokens");
    expect(altText).toContain("npx agentyear");
    expect(altText).not.toContain("$");
  });

  it("serves studio HTML and RecapReport JSON on 127.0.0.1 with no-store headers, 404/405 handling, and clean shutdown", async () => {
    const report = createSampleReport();
    const customHtml = "<!doctype html><html><body>agentyear-test-studio</body></html>";
    const handle = await startStudioServer({
      report,
      templateHtml: customHtml,
    });
    handles.push(handle);

    expect(handle.url).toMatch(LAUNCH_URL_PATTERN);
    expect(handle.port).toBeGreaterThan(0);
    expect(LAUNCH_URL_PATTERN.exec(handle.url)?.[1]).toBe(String(handle.port));
    const studioFetch = await openStudioSession(handle.url);

    const rootRes = await studioFetch("/");
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(rootRes.headers.get("cache-control")).toBe("no-store");
    expect(await rootRes.text()).toBe(customHtml);

    const indexRes = await studioFetch("/index.html");
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(indexRes.headers.get("cache-control")).toBe("no-store");
    expect(await indexRes.text()).toBe(customHtml);

    const apiRes = await studioFetch("/api/recap.json");
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(apiRes.headers.get("cache-control")).toBe("no-store");
    const payload = (await apiRes.json()) as RecapReport;
    expect(payload).toMatchObject(report);
    expect(payload.persona).toMatchObject({
      id: "loyalist",
      line: "claude-sonnet-4-5 wrote 100% of your output.",
      evidence: { kind: "agent-models", models: [{ model: "claude-sonnet-4-5", share: 1 }] },
    });
    expect(payload.alternatePersona).toBeNull();
    expect(payload.longestSession?.durationMs).toBe(1_200_000);
    expect(payload.topTools).toEqual([
      { name: "read", calls: 5 },
      { name: "shell", calls: 3 },
      { name: "CustomProbe", calls: 1 },
    ]);

    const missingRes = await studioFetch("/missing");
    expect(missingRes.status).toBe(404);
    expect(missingRes.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(missingRes.headers.get("cache-control")).toBe("no-store");
    expect(await missingRes.json()).toEqual({ error: "Not Found" });

    const methodRes = await studioFetch("/api/recap.json", { method: "POST" });
    expect(methodRes.status).toBe(405);
    expect(methodRes.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(methodRes.headers.get("cache-control")).toBe("no-store");
    expect(methodRes.headers.get("allow")).toBe("GET");
    expect(await methodRes.json()).toEqual({ error: "Method Not Allowed" });

    await handle.close();
    // Subsequent close calls remain idempotent.
    await handle.close();

    await expect(studioFetch("/api/recap.json")).rejects.toThrow();
  });

  it("does not let requests without the session cookie keep an idle Studio alive", async () => {
    const handle = await startStudioServer({
      report: createSampleReport(),
      idleTimeoutMs: 150,
      templateHtml: "<!doctype html><title>idle-auth-test</title>",
    });
    handles.push(handle);
    const studioFetch = await openStudioSession(handle.url);
    const origin = new URL(handle.url).origin;

    for (let i = 0; i < 8; i += 1) {
      await fetch(`${origin}/api/recap.json`).then((res) => res.text()).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    await expect(studioFetch("/api/recap.json")).rejects.toThrow();
  });

  it("closes automatically after idleTimeoutMs expires", async () => {
    const report = createSampleReport();
    const handle = await startStudioServer({
      report,
      idleTimeoutMs: 75,
      templateHtml: "<!doctype html><title>idle-test</title>",
    });
    handles.push(handle);

    const studioFetch = await openStudioSession(handle.url);
    const firstRes = await studioFetch("/api/recap.json");
    expect(firstRes.status).toBe(200);
    await firstRes.text();

    await new Promise((resolve) => setTimeout(resolve, 200));

    await expect(studioFetch("/api/recap.json")).rejects.toThrow();
  });

  it.skipIf(!existsSync(builtDetached) || !existsSync(builtServer))(
    "serves in a detached background process and exits after idleTimeoutMs expires",
    async () => {
      const distServer = (await import(builtServer.href)) as {
        startDetachedStudioServer: (
          options: DetachedStudioOptions,
        ) => Promise<DetachedStudioHandle>;
      };
      const report = createSampleReport();
      const handle = await distServer.startDetachedStudioServer({
        report,
        idleTimeoutMs: 400,
        templateHtml: "<!doctype html><title>detached-idle-test</title>",
        guess: { time: "morning", model: "opus", agent: "skip" },
      });

      try {
        expect(handle.url).toMatch(LAUNCH_URL_PATTERN);
        expect(handle.pid).toBeGreaterThan(0);

        const studioFetch = await openStudioSession(handle.url);
        const res = await studioFetch("/api/recap.json");
        expect(res.status).toBe(200);
        const payload = (await res.json()) as RecapReport & {
          studioQuiz: {
            guess: { time: string; model: string; agent: string };
            questions: { id: string; answer: string }[];
          };
        };
        expect(payload).toMatchObject(report);
        expect(payload.studioQuiz).toMatchObject({
          guess: { time: "morning", model: "opus", agent: "skip" },
          questions: [
            { id: "time", answer: "afternoon" },
            { id: "model", answer: "sonnet" },
          ],
        });

        const deadline = Date.now() + 5_000;
        let stopped = false;
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          try {
            process.kill(handle.pid, 0);
          } catch {
            stopped = true;
            break;
          }
        }
        expect(stopped).toBe(true);
        await expect(studioFetch("/api/recap.json")).rejects.toThrow();
      } finally {
        try {
          process.kill(handle.pid);
        } catch {
          // Process already exited after idle timeout.
        }
      }
    },
    10_000,
  );

  it("rejects requests whose Host header is not the exact bound loopback origin", async () => {
    const handle = await startStudioServer({
      report: createSampleReport(),
      templateHtml: "<!doctype html><title>host-test</title>",
    });
    handles.push(handle);

    for (const pathname of ["/", "/api/recap.json"]) {
      const rebound = await getWithHost(handle.port, pathname, `evil.example:${handle.port}`);
      expect(rebound.status).toBe(403);
      expect(JSON.parse(rebound.body)).toEqual({ error: "Forbidden" });

      const localhostAlias = await getWithHost(handle.port, pathname, `localhost:${handle.port}`);
      expect(localhostAlias.status).toBe(403);
    }

    const studioFetch = await openStudioSession(handle.url);
    const html = await studioFetch("/");
    expect(html.status).toBe(200);
    expect(html.headers.get("x-content-type-options")).toBe("nosniff");
    expect(html.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");

    const api = await studioFetch("/api/recap.json");
    expect(api.status).toBe(200);
    expect(api.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("serves no page or recap to a request without the launch secret", async () => {
    const report = createSampleReport();
    const handle = await startStudioServer({
      report,
      templateHtml: "<!doctype html><title>secret-test</title>",
    });
    handles.push(handle);
    const origin = `http://127.0.0.1:${handle.port}`;
    const wrongToken = "A".repeat(43);
    const cookieName = `agentyear_studio_${handle.port}`;

    const denied: Response[] = await Promise.all([
      fetch(`${origin}/`),
      fetch(`${origin}/index.html`),
      fetch(`${origin}/api/recap.json`),
      fetch(`${origin}/?token=${wrongToken}`, { redirect: "manual" }),
      fetch(`${origin}/?token=`, { redirect: "manual" }),
      fetch(`${origin}/api/recap.json`, { headers: { Cookie: `${cookieName}=${wrongToken}` } }),
      fetch(`${origin}/api/recap.json?token=${new URL(handle.url).searchParams.get("token")}`),
    ]);
    for (const res of denied) {
      expect(res.status).toBe(404);
      expect(res.headers.get("set-cookie")).toBeNull();
      const body = await res.text();
      expect(JSON.parse(body)).toEqual({ error: "Not Found" });
      expect(body).not.toContain(report.topTools[0]!.name);
    }

    const studioFetch = await openStudioSession(handle.url);
    const granted = await studioFetch("/api/recap.json");
    expect(granted.status).toBe(200);
    expect((await granted.json()) as RecapReport).toEqual({ ...report, studioNames: expect.any(Object), studioApiCost: expect.any(Object), studioPlans: expect.any(Object) });
  });

  it("redeems the launch link once for a separate session cookie", async () => {
    const report = createSampleReport();
    const handle = await startStudioServer({
      report,
      templateHtml: "<!doctype html><title>single-use-test</title>",
    });
    handles.push(handle);
    const token = new URL(handle.url).searchParams.get("token")!;

    const launch = await fetch(handle.url, { redirect: "manual" });
    expect(launch.status).toBe(303);
    expect(launch.headers.get("set-cookie")).toMatch(/; HttpOnly; SameSite=Lax; Path=\/$/);
    const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(cookie.slice(cookie.indexOf("=") + 1)).not.toBe(token);

    const replay = await fetch(handle.url, { redirect: "manual" });
    expect(replay.status).toBe(404);
    expect(replay.headers.get("set-cookie")).toBeNull();
    expect(await replay.text()).not.toContain(report.topTools[0]!.name);

    const reopened = await fetch(handle.url, { headers: { Cookie: cookie } });
    expect(reopened.status).toBe(200);
    expect(await reopened.text()).toContain("single-use-test");

    const api = await fetch(`${new URL(handle.url).origin}/api/recap.json`, {
      headers: { Cookie: cookie },
    });
    expect(api.status).toBe(200);
    expect((await api.json()) as RecapReport).toEqual({ ...report, studioNames: expect.any(Object), studioApiCost: expect.any(Object), studioPlans: expect.any(Object) });
  });

  it("writes a private launch file that redirects to the link and is deleted once redeemed", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "agentyear-launch-"));
    try {
      const launchDir = path.join(home, "studio");
      const handle = await startStudioServer({
        report: createSampleReport(),
        templateHtml: "<!doctype html><title>launch-file-test</title>",
        launchDir,
      });
      handles.push(handle);

      const launchFile = handle.launchFile!;
      expect(path.dirname(launchFile)).toBe(launchDir);
      const page = await readFile(launchFile, "utf8");
      expect(page).toContain(`location.replace(${JSON.stringify(handle.url)})`);
      expect(page).toContain(`<meta http-equiv="refresh" content="0;url=${handle.url}">`);
      // Windows has no POSIX modes; the file inherits the user profile's ACLs instead.
      if (process.platform !== "win32") {
        expect((await stat(launchDir)).mode & 0o777).toBe(0o700);
        expect((await stat(launchFile)).mode & 0o777).toBe(0o600);
      }

      await openStudioSession(handle.url);
      expect(existsSync(launchFile)).toBe(false);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("opens only a launch file, never the secret link itself", () => {
    const launchUrl = `http://127.0.0.1:3000/?token=${"A".repeat(43)}`;
    expect(() => openBrowser(launchUrl)).toThrow(/Invalid studio launch file/);
    expect(() => openBrowser(`file://${launchUrl}`)).toThrow(/Invalid studio launch file/);
    for (const url of ["https://example.com/x.html", "http://127.0.0.1:3000 & calc.html"]) {
      expect(() => openBrowser(url)).toThrow(/Invalid studio launch file/);
    }
    expect(() => openBrowser("launch-abc.html")).toThrow(/Invalid studio launch file/);
    expect(() => openBrowser(path.resolve("launch-abc.exe"))).toThrow(
      /Invalid studio launch file/,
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
    value: string;
    readonly dataset: Record<string, string>;
    readonly attributes: Map<string, string>;
    readonly styleProps: Map<string, string>;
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

  const collectText = (node: FakeElement | string): string => {
    if (typeof node === "string") return node;
    if (node.hidden) return "";
    if (node.children.length === 0) return node.textContent;
    return node.children.map(collectText).join("");
  };

  const runStudioPage = async (report: RecapReport, plansFile?: string) => {
    const templateHtml = existsSync(builtTemplate)
      ? await readFile(builtTemplate, "utf8")
      : undefined;
    const handle = await startStudioServer({ report, templateHtml, plansFile });
    handles.push(handle);

    const studioFetch = await openStudioSession(handle.url);
    const htmlRes = await studioFetch("/");
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();

    const drawnCanvasStrings: string[] = [];
    const drawnTexts: { text: string; font: string }[] = [];
    const drawnRoundRects: { x: number; y: number; w: number; h: number; fillStyle: string }[] = [];
    const drawnFillRects: { x: number; w: number; h: number; fillStyle: string }[] = [];
    // Filled paths with the horizontal extent of their points, and strokes drawn with a dash.
    const drawnPaths: { minX: number; maxX: number; points: number; fillStyle: string }[] = [];
    const drawnStrokes: { strokeStyle: string; dashed: boolean }[] = [];
    let pathXs: number[] = [];
    let lineDash: number[] = [];
    const savedDashes: number[][] = [];
    const openedUrls: string[] = [];
    const canvasCtx: Record<string, unknown> = {
      fillStyle: "",
      strokeStyle: "",
      font: "",
      letterSpacing: "0px",
      textAlign: "left",
      textBaseline: "alphabetic",
      lineWidth: 1,
      lineCap: "butt",
      createLinearGradient: () => {
        const colors = new Set<string>();
        return {
          addColorStop: (_offset: number, color: string) => colors.add(color),
          toString: () => [...colors].join(" "),
        };
      },
      createRadialGradient: () => {
        const colors = new Set<string>();
        return {
          addColorStop: (_offset: number, color: string) => colors.add(color),
          toString: () => [...colors].join(" "),
        };
      },
      fillRect: (x: number, _y: number, w: number, h: number) => {
        drawnFillRects.push({ x, w, h, fillStyle: String(canvasCtx.fillStyle) });
      },
      beginPath: () => {
        pathXs = [];
      },
      roundRect: (x: number, y: number, w: number, h: number) => {
        drawnRoundRects.push({ x, y, w, h, fillStyle: String(canvasCtx.fillStyle) });
      },
      arc: () => {},
      fill: () => {
        if (pathXs.length > 0) {
          drawnPaths.push({
            minX: Math.min(...pathXs),
            maxX: Math.max(...pathXs),
            points: new Set(pathXs).size,
            fillStyle: String(canvasCtx.fillStyle),
          });
        }
      },
      stroke: () => {
        drawnStrokes.push({ strokeStyle: String(canvasCtx.strokeStyle), dashed: lineDash.length > 0 });
      },
      setLineDash: (dash: number[]) => {
        lineDash = dash;
      },
      clip: () => {},
      moveTo: (x: number) => pathXs.push(x),
      lineTo: (x: number) => pathXs.push(x),
      bezierCurveTo: (_c1x: number, _c1y: number, _c2x: number, _c2y: number, x: number) => pathXs.push(x),
      closePath: () => {},
      save: () => {
        savedDashes.push(lineDash);
      },
      restore: () => {
        lineDash = savedDashes.pop() ?? [];
      },
      translate: () => {},
      rotate: () => {},
      measureText: (str: string) => ({
        width: str.length * 7,
        fontBoundingBoxAscent: 12,
        fontBoundingBoxDescent: 3,
      }),
      fillText: (str: string) => {
        drawnCanvasStrings.push(String(str));
        drawnTexts.push({ text: String(str), font: String(canvasCtx.font) });
      },
    };

    const elementsById = new Map<string, FakeElement>();
    const createElement = (tagName: string, id = "", hidden = false): FakeElement => {
      let ownText = "";
      const styleProps = new Map<string, string>();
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
        value: "",
        dataset: {},
        attributes,
        styleProps,
        children,
        listeners,
        style: {
          setProperty(name: string, value: string) {
            styleProps.set(name, value);
          },
        },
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
        ...(tagName.toLowerCase() === "canvas" ? { getContext: () => canvasCtx, toBlob: () => {} } : {}),
      };
      if (id) elementsById.set(id, el);
      return el;
    };

    for (const match of html.matchAll(/<([a-z0-9-]+)\b([^>]*\bid="([^"]+)"[^>]*)>/gi)) {
      const tag = match[1]!;
      const attrs = match[2]!;
      const id = match[3]!;
      createElement(tag, id, /\bhidden\b/.test(attrs));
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
      window: {
        open: (url: string) => {
          openedUrls.push(url);
        },
      },
    };

    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(
      ([, code]) => code ?? "",
    );
    for (const code of scripts) {
      new Script(code).runInNewContext(context);
    }

    await Promise.all(fetchPromises);
    await new Promise((resolve) => setTimeout(resolve, 25));

    const picker = elementsById.get("theme-picker")!;
    const themeOptions = () =>
      elementsById.get("theme-picker-field")!.hidden
        ? []
        : picker.children.flatMap((option) => (typeof option === "string" ? [] : [option.value]));
    const pickTheme = (id: string) => {
      picker.value = id;
      for (const fn of picker.listeners.get("change") ?? []) fn();
    };

    return { html, elementsById, drawnCanvasStrings, drawnTexts, drawnRoundRects, drawnFillRects, drawnPaths, drawnStrokes, openedUrls, picker, themeOptions, pickTheme };
  };

  it("draws the longest stretch duration on the card", async () => {
    const report = createSampleReport();
    if (report.longestStretch === null) throw new Error("Expected a stretch in the sample report");
    const { drawnCanvasStrings } = await runStudioPage({
      ...report,
      longestStretch: { ...report.longestStretch, durationMs: 7 * 60_000 },
    });
    expect(drawnCanvasStrings.join("\n")).toContain("Longest stretch\n7m");
  });

  it("lists every qualifying note on What's on this card and marks the one the card shows", async () => {
    const base = createSampleReport();
    const restated = `You used 2 or more agents on 40 days. Quite the ensemble.`;
    const shown = "Jun 12, your busiest day, ran 4× a typical one. What happened there?";
    const page = await runStudioPage({
      ...base,
      notes: [
        { id: "multi-agent-days", line: restated, value: 40, strength: 0.9, restates: base.persona.id },
        { id: "peak-vs-typical", line: shown, value: 4, strength: 0.3 },
      ],
    });
    expect(page.drawnCanvasStrings).toContain(shown);
    expect(page.drawnCanvasStrings).not.toContain(restated);

    page.elementsById.get("btn-whats-on-card")!.click();
    const body = page.elementsById.get("privacy-body")!;
    const rows = body.children.flatMap((row) =>
      typeof row !== "string" && row.className === "row" ? [row.children.map(collectText)] : [],
    );
    expect(rows).toContainEqual(["Note", restated]);
    expect(rows).toContainEqual(["Note · on this card", shown]);
  });

  it("drops a note that cites USD under Hide USD and shows the next qualifying note instead", async () => {
    const base = createSampleReport();
    // June's usage is worth $0.42 at API prices against a five-cent plan: 8.4× over.
    const home = await mkdtemp(path.join(os.tmpdir(), "agentyear-roi-note-"));
    const plansFile = path.join(home, "plans.json");
    await writeFile(plansFile, JSON.stringify({ version: 1, plans: [{ planId: "claude-pro", months: ["2026-06"], monthlyUsd: 0.05 }] }));
    const roi = "Claude Pro gave you 8.4× what it cost, at API prices.";
    const peak = "Jun 12, your busiest day, ran 4× a typical one. What happened there?";
    const page = await runStudioPage({
      ...base,
      notes: [{ id: "peak-vs-typical", line: peak, value: 4, strength: 0.3 }],
    }, plansFile).finally(() => rm(home, { recursive: true, force: true }));
    const privacyRows = () =>
      page.elementsById.get("privacy-body")!.children.flatMap((row) =>
        typeof row !== "string" && row.className === "row" ? [row.children.map(collectText)] : [],
      );
    expect(page.drawnCanvasStrings).toContain(roi);
    page.elementsById.get("btn-whats-on-card")!.click();
    expect(privacyRows()).toContainEqual(["Note · on this card", roi]);

    page.drawnCanvasStrings.length = 0;
    page.elementsById.get("btn-hide-usd")!.click();
    expect(page.drawnCanvasStrings).toContain(peak);
    expect(page.drawnCanvasStrings).not.toContain(roi);
    page.elementsById.get("btn-whats-on-card")!.click();
    expect(privacyRows()).toContainEqual(["Note · on this card", peak]);
    expect(privacyRows().flat()).not.toContain(roi);
  });

  it("renders token breakdown below the card preview, respects Hide USD, and never double-counts reasoning", async () => {

    const base = createSampleReport();
    const report: RecapReport = {
      ...base,
      totals: {
        uncachedInputTokens: 1_200,
        cachedInputTokens: 8_000,
        cacheCreationTokens: 500,
        outputTokens: 2_400,
        reasoningTokens: 600,
      },
      // 1,200 + 8,000 + 500 + 2,400 = 12,100 (reasoningTokens is a subset of outputTokens).
      totalTokens: 12_100,
      cacheSavingsUsd: 0.18,
    };

    const { elementsById, drawnCanvasStrings } = await runStudioPage(report);

    const breakdown = elementsById.get("token-breakdown")!;
    const bar = elementsById.get("breakdown-bar")!;
    const stats = elementsById.get("breakdown-stats")!;
    const savings = elementsById.get("breakdown-savings")!;
    const hideUsdBtn = elementsById.get("btn-hide-usd")!;

    expect(breakdown.hidden).toBe(false);

    const statsText = collectText(stats);
    expect(statsText).toContain("Processed12.1K");
    expect(statsText).not.toContain("12.7K");
    expect(statsText).toContain("Uncached input1.2K");
    expect(statsText).toContain("Cache read8.0K");
    expect(statsText).toContain("Cache write500");
    expect(statsText).toContain("Output2.4K (incl. 600 reasoning)");

    // Segmented bar has 4 mutually exclusive segments (never a separate reasoning segment) summing to 1.
    const segs = bar.children.filter((c): c is FakeElement => typeof c !== "string");
    expect(segs.map((s) => s.getAttribute("data-bucket"))).toEqual([
      "uncached-input",
      "cache-read",
      "cache-write",
      "output",
    ]);
    const shareSum = segs.reduce(
      (acc, s) => acc + Number(s.getAttribute("data-share")),
      0,
    );
    expect(shareSum).toBeCloseTo(1, 5);

    // Cache savings shown in USD when Hide USD is off.
    expect(savings.hidden).toBe(false);
    expect(collectText(savings)).toBe("Cache savings $0.18");

    // Toggling Hide USD hides cache savings and removes every USD amount from the breakdown.
    hideUsdBtn.click();
    expect(savings.hidden).toBe(true);
    expect(collectText(breakdown)).not.toContain("$");

    // Toggling Hide USD back off restores cache savings.
    hideUsdBtn.click();
    expect(savings.hidden).toBe(false);
    expect(collectText(savings)).toBe("Cache savings $0.18");

    // The breakdown stays in studio chrome and is never drawn onto the card canvas / PNG.
    const canvasText = drawnCanvasStrings.join("\n");
    expect(canvasText).not.toContain("Token breakdown");
    expect(canvasText).not.toContain("Uncached input");
    expect(canvasText).not.toContain("Cache read");
    expect(canvasText).not.toContain("Cache write");

    // When cache savings are unavailable (null), show "—" while Hide USD is off and hide when on;
    // zero-token buckets show 0 in stats and are omitted from the segmented bar.
    const unpriced = await runStudioPage({
      ...report,
      totals: {
        ...report.totals,
        cacheCreationTokens: 0,
        reasoningTokens: 0,
      },
      totalTokens: 11_600,
      cacheSavingsUsd: null,
    });
    const unpricedSavings = unpriced.elementsById.get("breakdown-savings")!;
    const unpricedStatsText = collectText(unpriced.elementsById.get("breakdown-stats")!);
    const unpricedSegs = unpriced.elementsById
      .get("breakdown-bar")!
      .children.filter((c): c is FakeElement => typeof c !== "string");
    expect(unpricedStatsText).toContain("Processed11.6K");
    expect(unpricedStatsText).toContain("Cache write0");
    expect(unpricedStatsText).toContain("Output2.4K (incl. reasoning)");
    expect(unpricedSegs.map((s) => s.getAttribute("data-bucket"))).toEqual([
      "uncached-input",
      "cache-read",
      "output",
    ]);
    expect(unpricedSavings.hidden).toBe(false);
    expect(collectText(unpricedSavings)).toBe("Cache savings —");
    unpriced.elementsById.get("btn-hide-usd")!.click();
    expect(unpricedSavings.hidden).toBe(true);
  });

  it("says how close the next two qualifying personas came, below the card only", async () => {
    // 60 straight nights: Night Owl scores 1, Conductor 0.5 (codex every other day), Relentless Shipper 1/3.
    const totals = {
      uncachedInputTokens: 1_000,
      cachedInputTokens: 5_000,
      cacheCreationTokens: 0,
      outputTokens: 2_000,
      reasoningTokens: 0,
    };
    const sessions = Array.from({ length: 60 }, (_, dayIdx) => {
      const localDay = new Date(Date.UTC(2026, 0, 1) + dayIdx * 86_400_000).toISOString().slice(0, 10);
      const providers = dayIdx % 2 === 0 ? (["claude", "codex"] as const) : (["claude"] as const);
      return providers.map((provider, i) => ({
        schemaVersion: 1 as const,
        hostId: "host-1",
        hostTimeZone: "UTC",
        provider,
        source: provider,
        sessionId: `n-${dayIdx}-${i}`,
        workspaceHash: null,
        startedAtUtc: `${localDay}T23:00:00.000Z`,
        endedAtUtc: `${localDay}T23:30:00.000Z`,
        localDay,
        primaryModel: `${provider}-model`,
        models: { [`${provider}-model`]: totals },
        totals,
        tokenDefinitionApplied: "anthropic-split" as const,
        costUsd: 0.5,
        cacheSavingsUsd: 0.1,
        pricingVersion: "test",
        behavior: null,
      }));
    }).flat();
    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      generatedAtUtc: "2026-03-10T12:00:00.000Z",
      asOfLocalDay: "2026-03-10",
      sessions,
    });
    expect(report.persona.id).toBe("night-owl");

    const { elementsById, drawnCanvasStrings } = await runStudioPage(report);
    const alt = elementsById.get("alt")!;
    expect(alt.textContent).toBe(
      "You were almost a Multi-Agent Conductor, 50% of the way, and a Relentless Shipper, 33%.",
    );
    expect(drawnCanvasStrings.join(" ")).not.toContain("almost");
    expect(drawnCanvasStrings.join(" ")).not.toContain("of the way");

    // The first runner-up is the link that swaps the card, and the link swaps it back.
    alt.querySelector("button")!.click();
    expect(drawnCanvasStrings).toContain("Multi-Agent Conductor".toUpperCase());
    expect(alt.textContent).toBe("You're also a Night Owl");
    alt.querySelector("button")!.click();
    expect(alt.textContent).toContain("You were almost a Multi-Agent Conductor");

    // A recap where nothing else qualifies shows no line at all.
    const lone = await runStudioPage(createSampleReport());
    expect(lone.elementsById.get("alt")!.textContent).toBe("");

    // Personas beginning with "The " omit the indefinite article.
    const withThe = await runStudioPage({
      ...createSampleReport(),
      alternatePersona: {
        id: "the-encore",
        title: "The Encore",
        line: "You logged 6 returns after a week or more between active days.",
        accent: "#df8db3",
        evidence: { kind: "return-grid", year: 2026, dailyOutputTokens: [], lastDayIndex: 364, returnDayIndices: [10] },
      },
      runnersUp: [
        { id: "the-encore", title: "The Encore", accent: "#df8db3", closenessPercent: 80 },
        { id: "the-dispatcher", title: "The Dispatcher", accent: "#72b8d8", closenessPercent: 55 },
      ],
    });
    const theAlt = withThe.elementsById.get("alt")!;
    expect(theAlt.textContent).toBe("You were almost The Encore, 80% of the way, and The Dispatcher, 55%.");
    expect(theAlt.querySelector("button")!.title).toBe("Show The Encore card");
    theAlt.querySelector("button")!.click();
    expect(theAlt.textContent).toBe("You're also a Loyalist");
  });

  it("renders Multi-Agent Conductor evidence as a multi-agent day grid in Horizontal and Story formats", async () => {
    // 10 active days through day index 40: 6 days with 2 agents, 4 days with 1 agent => 60%.
    const activeOffsets = [2, 5, 8, 12, 15, 18, 22, 25, 28, 32];
    const totals = {
      uncachedInputTokens: 1_000,
      cachedInputTokens: 5_000,
      cacheCreationTokens: 0,
      outputTokens: 2_000,
      reasoningTokens: 0,
    };
    const sessions = activeOffsets.flatMap((offset, dayIdx) => {
      const localDay = new Date(Date.UTC(2026, 0, 1) + offset * 86_400_000).toISOString().slice(0, 10);
      const providers = dayIdx < 6 ? (["claude", "codex"] as const) : (["claude", "claude"] as const);
      return providers.map((provider, i) => ({
        schemaVersion: 1 as const,
        hostId: "host-1",
        hostTimeZone: "UTC",
        provider,
        source: provider,
        sessionId: `s-${dayIdx}-${i}`,
        workspaceHash: null,
        startedAtUtc: `${localDay}T14:00:00.000Z`,
        endedAtUtc: `${localDay}T14:30:00.000Z`,
        activeDurationMs: 1_800_000,
        localDay,
        primaryModel: `${provider}-model`,
        models: { [`${provider}-model`]: totals },
        totals,
        tokenDefinitionApplied: "anthropic-split" as const,
        costUsd: 0.5,
        cacheSavingsUsd: 0.1,
        pricingVersion: "test",
        behavior: null,
      }));
    });

    const report = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      generatedAtUtc: "2026-02-10T12:00:00.000Z",
      asOfLocalDay: "2026-02-10", // day index 40 => 41 cells drawn (0..40)
      sessions,
    });
    expect(report.persona.id).toBe("multi-agent-conductor");
    expect(report.persona.evidence.kind).toBe("multi-agent-days");

    const { elementsById, drawnCanvasStrings, drawnRoundRects } = await runStudioPage(report);

    // Horizontal pass: 41 grid cells (6 accent, 4 single-agent, 31 idle) + 2 legend squares (1 accent, 1 single-agent).
    expect(drawnCanvasStrings).toContain("DAYS WITH 2+ AGENTS · 60%");
    expect(drawnCanvasStrings).toContain("2+ AGENTS");
    expect(drawnCanvasStrings).toContain("1 AGENT");
    expect(drawnCanvasStrings).toContain(" Claude Code ");
    expect(drawnCanvasStrings).toContain(" Codex ");
    expect(drawnCanvasStrings).not.toContain("AGENT MIX BY MONTH");
    expect(drawnRoundRects).toHaveLength(43);
    expect(drawnRoundRects.filter((r) => r.fillStyle === report.persona.accent)).toHaveLength(7);
    expect(drawnRoundRects.filter((r) => r.fillStyle === "#1a1a1d")).toHaveLength(31);
    const singleAgentRects = drawnRoundRects.filter(
      (r) => r.fillStyle !== report.persona.accent && r.fillStyle !== "#1a1a1d",
    );
    expect(singleAgentRects).toHaveLength(5);
    const singleAgentRgb = /^rgb\((\d+),(\d+),(\d+)\)$/.exec(singleAgentRects[0]!.fillStyle);
    expect(singleAgentRgb).not.toBeNull();
    // Clearly lighter than idle (#1a1a1d => 26) while staying well below text (#ecebe6 => 236).
    expect(Number(singleAgentRgb![1])).toBeGreaterThanOrEqual(85);
    expect(Number(singleAgentRgb![1])).toBeLessThanOrEqual(120);
    expect(new Set(singleAgentRects.map((r) => r.fillStyle)).size).toBe(1);

    // Switch to Story format and verify the same grid counts, legend, and agent names draw there too.
    drawnCanvasStrings.length = 0;
    drawnRoundRects.length = 0;
    elementsById.get("btn-story")!.click();
    expect(drawnCanvasStrings).toContain("DAYS WITH 2+ AGENTS · 60%");
    expect(drawnCanvasStrings).toContain("2+ AGENTS");
    expect(drawnCanvasStrings).toContain("1 AGENT");
    expect(drawnCanvasStrings).toContain(" Claude Code ");
    expect(drawnCanvasStrings).toContain(" Codex ");
    expect(drawnRoundRects).toHaveLength(43);
    expect(drawnRoundRects.filter((r) => r.fillStyle === report.persona.accent)).toHaveLength(7);
    expect(drawnRoundRects.filter((r) => r.fillStyle === "#1a1a1d")).toHaveLength(31);
    expect(
      drawnRoundRects.filter(
        (r) => r.fillStyle !== report.persona.accent && r.fillStyle !== "#1a1a1d",
      ),
    ).toHaveLength(5);

    // "What's on this card" dialog reflects the new evidence chart title.
    elementsById.get("btn-whats-on-card")!.click();
    expect(collectText(elementsById.get("privacy-body")!)).toContain("Days with 2+ agents · 60%");
  });

  it.skipIf(!existsSync(builtAggregate))(
    "draws a dotted baseline, not outlines, under Numbers chart periods with missing agent history",
    async () => {
      const { createDemoReport } = (await import(demoHistoryModule.href)) as {
        createDemoReport: (options?: { claudeHistoryFrom?: string }) => RecapReport;
      };
      const { elementsById, drawnCanvasStrings, drawnStrokes } = await runStudioPage(
        createDemoReport({ claudeHistoryFrom: "2026-03-04" }),
      );
      for (const [button, label] of [
        ["btn-view-numbers", "Horizontal weekly"],
        ["btn-period-month", "Horizontal monthly"],
        ["btn-story", "Story monthly"],
        ["btn-period-week", "Story weekly"],
      ] as const) {
        drawnCanvasStrings.length = 0;
        drawnStrokes.length = 0;
        elementsById.get(button)!.click();
        expect(drawnCanvasStrings, label).toContain("NO FULL HISTORY BEFORE MAR 4");
        // No outline stands in for a period: the one stroke is the dotted baseline.
        expect(drawnStrokes, label).toEqual([{ strokeStyle: "#77746e", dashed: true }]);
        if (label === "Horizontal weekly") {
          expect(drawnCanvasStrings).toContain("Highest observed day: 7.7M tokens on Apr 9, 1.4× your typical day.");
        }
      }
    },
  );

  it.skipIf(!existsSync(builtAggregate))(
    "renders the Numbers card in Horizontal and Story formats, respects Hide USD, and omits zero cache-write legends",
    async () => {
      const { createDemoReport } = (await import(demoHistoryModule.href)) as {
        createDemoReport: () => RecapReport;
      };
      const report = createDemoReport();

      const { html, elementsById, drawnCanvasStrings, drawnPaths, openedUrls } = await runStudioPage(report);
      for (const period of ["week", "month"]) {
        expect(html).toMatch(new RegExp(`<button id="btn-period-${period}"[^>]*\\bdisabled\\b`));
        expect(elementsById.get(`btn-period-${period}`)!.disabled).toBe(true);
      }
      const numbersBtn = elementsById.get("btn-view-numbers")!;
      const storyBtn = elementsById.get("btn-story")!;
      const hideUsdBtn = elementsById.get("btn-hide-usd")!;
      const privacyBtn = elementsById.get("btn-whats-on-card")!;
      const privacyBody = elementsById.get("privacy-body")!;
      const agentColors = { "Claude Code": "#d97757", Codex: "#7875f0", Antigravity: "#00b95c", OpenCode: "#a8a8a8" };

      const assertNumbersCardDrawn = (strings: readonly string[], format: "horizontal" | "story") => {
        const joined = strings.join(" ");
        expect(strings).toContain("YOUR 2026 IN NUMBERS");
        expect(strings).toContain("1.35B");
        expect(joined).toContain("96% of what your agents read came from cache.");
        expect(joined).toContain("OpenCode handled 12% of the tokens for 3% of the bill.");
        for (const label of Object.keys(agentColors)) {
          expect(strings).toContain(label);
        }
        expect(strings).toContain("WEEKLY PROCESSED TOKENS");
        expect(strings).toContain("EST. USD");
        expect(strings).toContain("npx agentyear");
        expect(joined).not.toContain("Coverage:");
        // Story keeps a primary and a secondary sentence; the rest stays in Horizontal.
        const horizontalOnly = ["Read 35 tokens for every one written.", "7.7M tokens on Apr 9, 1.4× your typical day.", "TOKENS BY TYPE"];
        for (const text of horizontalOnly) {
          if (format === "horizontal") expect(joined).toContain(text);
          else expect(joined).not.toContain(text);
        }
      };
      // Horizontal stacks one smooth band per agent across the whole chart, one point per period.
      const assertAgentBands = (periods: number) => {
        for (const color of Object.values(agentColors)) {
          const bands = drawnPaths.filter((p) => p.fillStyle === color);
          expect(bands, color).toHaveLength(1);
          expect(bands[0]!.minX).toBeLessThan(70);
          expect(bands[0]!.maxX).toBeGreaterThan(720);
          expect(bands[0]!.points).toBe(periods);
        }
      };

      drawnCanvasStrings.length = 0;
      drawnPaths.length = 0;
      numbersBtn.click();
      expect(elementsById.get("token-breakdown")!.hidden).toBe(true);
      expect(elementsById.get("alt")!.textContent).toBe("");
      assertNumbersCardDrawn(drawnCanvasStrings, "horizontal");
      assertAgentBands(report.byWeek.length);

      drawnCanvasStrings.length = 0;
      drawnPaths.length = 0;
      elementsById.get("btn-period-month")!.click();
      expect(drawnCanvasStrings).toContain("MONTHLY PROCESSED TOKENS");
      assertAgentBands(12);
      elementsById.get("btn-period-week")!.click();

      privacyBtn.click();
      const privacyWithUsd = collectText(privacyBody);
      expect(privacyWithUsd).toContain("Processed tokens1.35B");
      expect(privacyWithUsd).toContain("96% of what your agents read came from cache.");
      expect(privacyWithUsd).toContain("OpenCode handled 12% of the tokens for 3% of the bill.");
      expect(privacyWithUsd).toMatch(/OpenCode 158M \(12%, [\d,]+ sessions\)/);
      expect(privacyWithUsd).toContain("Weekly processed tokens");
      expect(privacyWithUsd).toContain("Daily peak7.7M tokens on Apr 9, 1.4× your typical day.");
      expect(privacyWithUsd).toContain("Read 35 tokens for every one written.");

      elementsById.get("btn-share-x")!.click();
      expect(new URL(openedUrls.at(-1)!).searchParams.get("text")).toBe(
        "My 2026 with AI coding agents: 1.35B tokens processed, 96% read from cache. Get yours: npx agentyear",
      );

      drawnCanvasStrings.length = 0;
      storyBtn.click();
      assertNumbersCardDrawn(drawnCanvasStrings, "story");
      const privacyStory = collectText(privacyBody);
      expect(privacyStory).toContain("OpenCode handled 12% of the tokens for 3% of the bill.");
      expect(privacyStory).not.toContain("Read 35 tokens for every one written.");
      expect(privacyStory).not.toContain("Tokens by type");
      expect(privacyStory).not.toContain("Daily peak");

      drawnCanvasStrings.length = 0;
      hideUsdBtn.click();
      const hiddenUsdJoined = drawnCanvasStrings.join(" ");
      expect(hiddenUsdJoined).not.toContain("$");
      expect(drawnCanvasStrings).not.toContain("EST. USD");
      expect(hiddenUsdJoined).not.toContain("of the bill.");
      expect(hiddenUsdJoined).toContain("96% of what your agents read came from cache.");
      // Without the cost sentence, the daily peak becomes the secondary one.
      expect(hiddenUsdJoined).toContain("7.7M tokens on Apr 9, 1.4× your typical day.");
      expect(hiddenUsdJoined).not.toContain("Read 35 tokens for every one written.");
      expect(collectText(privacyBody)).not.toContain("$");
      expect(collectText(privacyBody)).not.toContain("of the bill.");

      // An agent with unpriced sessions would look cheaper than it is, so it is never credited.
      const partlyUnpriced = await runStudioPage({
        ...report,
        providers: report.providers.map((p) =>
          p.provider === "opencode" ? { ...p, unpricedSessionCount: 3 } : p,
        ),
      });
      partlyUnpriced.drawnCanvasStrings.length = 0;
      partlyUnpriced.elementsById.get("btn-view-numbers")!.click();
      expect(partlyUnpriced.drawnCanvasStrings.join(" ")).not.toContain("OpenCode handled");

      // Sparse data shows the peak on its own; no dated usage shows no peak.
      const sparse = await runStudioPage({
        ...report,
        dailyPeak: { ...report.dailyPeak!, typicalDayTokens: null, ratio: null, comparableDays: 3 },
      });
      sparse.elementsById.get("btn-view-numbers")!.click();
      expect(sparse.drawnCanvasStrings).toContain("Busiest day: 7.7M tokens on Apr 9.");
      const undated = await runStudioPage({ ...report, dailyPeak: null });
      undated.drawnCanvasStrings.length = 0;
      undated.elementsById.get("btn-view-numbers")!.click();
      expect(undated.drawnCanvasStrings.join(" ")).not.toContain("tokens on");

      // Output above input never reads as "Read 0 tokens".
      const outputHeavy = await runStudioPage({
        ...report,
        totalTokens: 25_010,
        totals: {
          uncachedInputTokens: 10,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 25_000,
          reasoningTokens: 0,
        },
      });
      outputHeavy.elementsById.get("btn-view-numbers")!.click();
      expect(outputHeavy.drawnCanvasStrings.join(" ")).not.toContain("for every one written");
      outputHeavy.elementsById.get("btn-share-x")!.click();
      expect(new URL(outputHeavy.openedUrls.at(-1)!).searchParams.get("text")).toBe(
        "My 2026 with AI coding agents: 25.0K tokens processed, 0% read from cache. Get yours: npx agentyear",
      );

      // A report where no agent reports cache write must not draw a "Cache write" legend.
      const noCacheWriteReport: RecapReport = {
        ...report,
        totals: {
          ...report.totals,
          cacheCreationTokens: 0,
        },
        totalTokens: report.totalTokens - report.totals.cacheCreationTokens,
      };
      const noCacheWrite = await runStudioPage(noCacheWriteReport);
      noCacheWrite.drawnCanvasStrings.length = 0;
      noCacheWrite.elementsById.get("btn-view-numbers")!.click();
      expect(noCacheWrite.drawnCanvasStrings.join(" ")).not.toContain("Cache write");
      expect(noCacheWrite.drawnCanvasStrings.join(" ")).toContain("Cache read");
    },
  );

  it("switches the persona card between its themes", async () => {
    const report = createSampleReport();
    const page = await runStudioPage(report);
    const title = report.persona.title;
    const titleFont = () => page.drawnTexts.find((d) => d.text.toLowerCase() === title.toLowerCase())?.font ?? "";
    expect(page.themeOptions()).toEqual(["poster", "receipt", "trading-card", "terminal", "boring-v0"]);
    expect(page.picker.value).toBe("poster");
    expect(page.drawnCanvasStrings).toContain(title.toUpperCase());
    expect(titleFont()).toContain("Big Shoulders Display");

    page.drawnTexts.length = 0;
    page.drawnCanvasStrings.length = 0;
    page.pickTheme("boring-v0");
    expect(page.picker.value).toBe("boring-v0");
    expect(page.drawnCanvasStrings).toContain(title);
    expect(titleFont()).toContain("Instrument Serif");
    expect(page.drawnTexts.some((d) => d.font.includes("Big Shoulders"))).toBe(false);

    page.drawnTexts.length = 0;
    page.pickTheme("receipt");
    expect(page.picker.value).toBe("receipt");
    expect(page.drawnTexts.some((d) => d.font.includes("Instrument Serif"))).toBe(false);

    page.pickTheme("boring-v0");
    page.drawnTexts.length = 0;
    page.elementsById.get("btn-view-numbers")!.click();
    expect(page.themeOptions()).toEqual([]);
    expect(page.picker.value).toBe("poster");
    expect(page.drawnTexts.some((d) => d.font.includes("Geist") || d.font.includes("Instrument Serif"))).toBe(false);

    page.elementsById.get("btn-view-persona")!.click();
    expect(page.themeOptions()).toEqual(["poster", "receipt", "trading-card", "terminal", "boring-v0"]);
    expect(page.picker.value).toBe("boring-v0");
  });

  it("draws the Terminal / CRT theme in Studio with monospace type and Hide USD respected", async () => {
    const report = createSampleReport();
    const page = await runStudioPage(report);
    page.drawnCanvasStrings.length = 0;
    page.drawnTexts.length = 0;
    page.pickTheme("terminal");
    expect(page.picker.value).toBe("terminal");
    expect(page.drawnCanvasStrings).toContain("agentyear --year " + report.year);
    expect(page.drawnCanvasStrings).toContain("> AGENT MIX");
    expect(page.drawnTexts.some((d) => d.font.includes("Geist Mono"))).toBe(true);
    expect(page.drawnTexts.some((d) => d.font.includes("Big Shoulders") || d.font.includes("Instrument Serif"))).toBe(false);

    page.elementsById.get("btn-hide-usd")!.click();
    page.drawnCanvasStrings.length = 0;
    expect(page.picker.value).toBe("terminal");
    expect(page.drawnCanvasStrings.filter((s) => /\$\s?\d/.test(s))).toEqual([]);
    expect(page.drawnCanvasStrings).not.toContain("Est. API value");

    page.elementsById.get("btn-whats-on-card")!.click();
    const privacy = collectText(page.elementsById.get("privacy-body")!);
    expect(privacy).toContain("Agent mix");
    expect(privacy).not.toMatch(/\$\s?\d/);
  });

  it("prints the Receipt theme for every evidence kind in both formats, and Hide USD drops every price line", async () => {
    const base = createSampleReport();
    const days = <T,>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
    const evidences: RecapReport["persona"]["evidence"][] = [
      { kind: "multi-agent-days", year: 2026, dailyAgentCounts: days(365, (i) => i % 3), lastDayIndex: 364 },
      { kind: "hours", sessionsByHour: days(24, (h) => h), highlightHours: [22, 23] },
      { kind: "streak-grid", year: 2026, dailyOutputTokens: days(365, (i) => (i % 2 ? 10 : null)), lastDayIndex: 364, streakStartIndex: 10, streakEndIndex: 40 },
      { kind: "weekdays", activeDaysByWeekday: [1, 2, 3, 4, 5, 6, 7] },
      { kind: "longest-sessions", durationsMs: [9e6, 5e6, 1e6], highlightAboveMs: 4e6 },
      { kind: "sessions-per-day", activeDaysBySessionCount: [5, 4, 3, 2, 1, 1, 1, 9], highlightFrom: 8 },
      { kind: "agent-models", provider: "claude", models: [{ model: "claude-sonnet-4-5", share: 1 }] },
      { kind: "tool-calls-per-session", buckets: [{ label: "0", sessions: 2 }, { label: "1–4", sessions: 3 }, { label: "5–9", sessions: 4 }, { label: "10–19", sessions: 5 }, { label: "20–49", sessions: 9 }, { label: "50–99", sessions: 6 }, { label: "100+", sessions: 3 }], highlightFromIndex: 4, measuredSessions: 32 },
      { kind: "return-grid", year: 2026, dailyOutputTokens: days(365, (i) => (i % 10 === 0 ? 10 : null)), lastDayIndex: 364, returnDayIndices: [10, 20, 30, 40] },
      { kind: "child-runs-per-session", buckets: [{ label: "0", sessions: 6 }, { label: "1", sessions: 4 }, { label: "2–4", sessions: 12 }, { label: "5+", sessions: 5 }], highlightFromIndex: 2, measuredSessions: 27 },
      { kind: "day-grid", year: 2026, dailyOutputTokens: days(365, (i) => (i % 5 ? 10 : null)), lastDayIndex: 364 },
    ];
    const titles: Record<(typeof evidences)[number]["kind"], string> = {
      "multi-agent-days": "DAYS WITH 2+ AGENTS · 50%",
      hours: "SESSIONS BY HOUR OF DAY",
      "streak-grid": "EVERY DAY OF 2026 · LONGEST STREAK HIGHLIGHTED",
      weekdays: "ACTIVE DAYS BY WEEKDAY",
      "longest-sessions": "YOUR LONGEST SESSIONS",
      "sessions-per-day": "ACTIVE DAYS BY SESSIONS PER DAY",
      "agent-models": "MODELS INSIDE CLAUDE CODE",
      "tool-calls-per-session": "TOOL CALLS PER SESSION · 32 MEASURED",
      "return-grid": "EVERY DAY OF 2026 · RETURNS HIGHLIGHTED",
      "child-runs-per-session": "SUBAGENTS PER CODEX SESSION · 27 MEASURED",
      "day-grid": "EVERY DAY OF 2026",
    };
    const barCounts: Record<string, number> = {
      "multi-agent-days": 53, hours: 24, "streak-grid": 53, weekdays: 7, "longest-sessions": 3, "sessions-per-day": 8,
      "tool-calls-per-session": 7, "return-grid": 53, "child-runs-per-session": 4, "day-grid": 53,
    };
    for (const evidence of evidences) {
      const page = await runStudioPage({ ...base, persona: { ...base.persona, evidence } });
      for (const format of ["btn-horizontal", "btn-story"]) {
        page.elementsById.get(format)!.click();
        page.drawnCanvasStrings.length = 0;
        page.drawnFillRects.length = 0;
        page.pickTheme("receipt");
        expect(page.picker.value).toBe("receipt");
        expect(page.drawnCanvasStrings).toEqual(expect.arrayContaining(["AGENTYEAR", "CLAUDE CODE", "SUBTOTAL", "TOTAL", "SERVED BY"]));
        expect(page.drawnCanvasStrings.some((s) => s.startsWith("$"))).toBe(true);
        expect(page.drawnCanvasStrings).toContain(titles[evidence.kind]);
        if (evidence.kind === "agent-models") expect(page.drawnCanvasStrings).toContain("claude-sonnet-4-5");
        else if (format === "btn-story") {
          expect(page.drawnFillRects.filter((r) => r.fillStyle === "#cdc7b9")).toHaveLength(barCounts[evidence.kind]!);
        }
      }
    }

    const sixAgents = (["claude", "codex", "opencode", "antigravity", "grok-build", "grok-bot"] as const).map((provider, i) => ({
      ...base.providers[0]!,
      provider,
      totalTokens: 9e8 / (i + 1),
      costUsd: 1234.567 / (i + 1),
      cacheSavingsUsd: 345.678 / (i + 1),
    }));
    const six = await runStudioPage({
      ...base,
      providers: sixAgents,
      costUsd: sixAgents.reduce((sum, p) => sum + p.costUsd, 0),
      cacheSavingsUsd: sixAgents.reduce((sum, p) => sum + p.cacheSavingsUsd, 0),
    });
    six.drawnCanvasStrings.length = 0;
    six.pickTheme("receipt");
    const cents = (str: string) => Math.round(Number(str.replace(/[$,]/g, "")) * 100);
    const printed = six.drawnCanvasStrings;
    expect(printed).toEqual(expect.arrayContaining(["CLAUDE CODE", "CODEX", "OPENCODE", "ANTIGRAVITY", "GROK BUILD", "GROK BOT"]));
    const prices = printed.filter((str) => /^\$[\d,]+\.\d\d$/.test(str)).map(cents);
    const [subtotal, discount, total] = [prices[6]!, -cents(printed.find((str) => str.startsWith("-$"))!.slice(1)), prices[7]!];
    expect(prices.slice(0, 6).reduce((a, b) => a + b, 0)).toBe(subtotal);
    expect(subtotal + discount).toBe(total);
    expect(total).toBe(Math.round(sixAgents.reduce((sum, p) => sum + p.costUsd, 0) * 100));

    const halfCent = await runStudioPage({
      ...base,
      providers: [
        { ...base.providers[0]!, provider: "claude", totalTokens: 2000, costUsd: 0.145, cacheSavingsUsd: 1.035 },
        { ...base.providers[0]!, provider: "codex", totalTokens: 1000, costUsd: 0, cacheSavingsUsd: 0 },
      ],
      costUsd: 0.145,
      cacheSavingsUsd: 1.035,
    });
    halfCent.drawnCanvasStrings.length = 0;
    halfCent.pickTheme("receipt");
    const hc = halfCent.drawnCanvasStrings;
    const [claudeLine, codexLine, hcSubtotal, hcTotal] = hc.filter((str) => /^\$\d+\.\d\d$/.test(str)).map(cents);
    expect(codexLine).toBe(0);
    expect(hcTotal).toBe(15);
    expect(hc).toContain("-$1.03");
    expect(claudeLine! + codexLine!).toBe(hcSubtotal);
    expect(hcSubtotal! - cents(hc.find((str) => str.startsWith("-$"))!.slice(1))).toBe(hcTotal);

    const page = await runStudioPage(base);
    page.pickTheme("receipt");
    page.elementsById.get("btn-story")!.click();
    page.drawnCanvasStrings.length = 0;
    page.elementsById.get("btn-hide-usd")!.click();
    expect(page.drawnCanvasStrings).toContain("TOTAL TOKENS");
    expect(page.drawnCanvasStrings).not.toContain("SUBTOTAL");
    expect(page.drawnCanvasStrings).not.toContain("USD");
    expect(page.drawnCanvasStrings.filter((s) => s.includes("$"))).toEqual([]);

    page.elementsById.get("btn-whats-on-card")!.click();
    const privacy = collectText(page.elementsById.get("privacy-body")!);
    expect(privacy).toContain("Line items");
    expect(privacy).not.toContain("$");

    page.elementsById.get("btn-view-numbers")!.click();
    expect(page.themeOptions()).toEqual([]);
  });

  it("never leaves a lone word on the last line of the Receipt persona line, in either format", async () => {
    const base = createSampleReport();
    const lines = {
      "btn-story": "You ran 2+ agents on 98% of your active days, and on most of those you kept three or more busy at once.",
      "btn-horizontal": "You ran 2+ agents on 98% of your active days across nearly every week.",
    };
    for (const [format, line] of Object.entries(lines)) {
      const page = await runStudioPage({ ...base, persona: { ...base.persona, line } });
      page.elementsById.get(format)!.click();
      page.drawnCanvasStrings.length = 0;
      page.pickTheme("receipt");
      const printed = page.drawnCanvasStrings;
      const start = printed.findIndex((s) => s.length > 0 && line.startsWith(s));
      const wrapped: string[] = [];
      for (let i = start; i >= 0 && wrapped.join(" ").length < line.length; i++) wrapped.push(printed[i]!);
      expect(wrapped.join(" ")).toBe(line);
      expect(wrapped).toHaveLength(2);
      expect(wrapped.at(-1)).toContain(" ");
    }
  });

  it("folds agents past the fourth into one row so the agent mix always adds up to 100%", async () => {
    const providers = ["grok-build", "claude", "codex", "grok-bot", "antigravity", "opencode"] as const;
    const outputs = [39, 16, 14, 12, 10, 9];
    const sessions = providers.map((provider, i) => {
      const tokens = { uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: outputs[i]! * 1_000, reasoningTokens: 0 };
      const localDay = `2026-09-${String(10 + i).padStart(2, "0")}`;
      return {
        schemaVersion: 1 as const,
        hostId: "host-1",
        hostTimeZone: "UTC",
        provider,
        source: provider === "grok-build" || provider === "grok-bot" ? ("t3-cache" as const) : provider,
        sessionId: `mix-${i}`,
        workspaceHash: null,
        startedAtUtc: `${localDay}T10:00:00.000Z`,
        endedAtUtc: `${localDay}T10:05:00.000Z`,
        localDay,
        primaryModel: `${provider}-model`,
        models: { [`${provider}-model`]: tokens },
        totals: tokens,
        tokenDefinitionApplied: "anthropic-split" as const,
        costUsd: null,
        cacheSavingsUsd: null,
        pricingVersion: "test",
        behavior: null,
      };
    });
    const report = aggregateRecap({ year: 2026, hostTimeZone: "UTC", generatedAtUtc: "2026-12-06T12:00:00.000Z", sessions });
    const page = await runStudioPage(report);

    page.elementsById.get("btn-whats-on-card")!.click();
    const mixRow = collectText(page.elementsById.get("privacy-body")!);
    expect(mixRow).toContain("Grok Build 39%, Claude Code 16%, Codex 14%, 3 others 31%");
    expect(page.drawnCanvasStrings).toContain("6");
  });

  it("renders Grok Build as a black band and Grok Bot as a white band, both rimmed, in Numbers", async () => {
    const grokReport = aggregateRecap({
      year: 2026,
      hostTimeZone: "UTC",
      generatedAtUtc: "2026-12-06T12:00:00.000Z",
      sessions: [
        {
          schemaVersion: 1,
          hostId: "host-1",
          hostTimeZone: "UTC",
          provider: "grok-build",
          source: "t3-cache",
          sessionId: "grok-build-1",
          workspaceHash: null,
          startedAtUtc: "2026-09-10T10:00:00.000Z",
          endedAtUtc: "2026-09-10T10:05:00.000Z",
          activeDurationMs: 300_000,
          localDay: "2026-09-10",
          primaryModel: "grok-4.7",
          models: {
            "grok-4.7": {
              uncachedInputTokens: 100_000,
              cachedInputTokens: 50_000,
              cacheCreationTokens: 0,
              outputTokens: 20_000,
              reasoningTokens: 0,
            },
          },
          totals: {
            uncachedInputTokens: 100_000,
            cachedInputTokens: 50_000,
            cacheCreationTokens: 0,
            outputTokens: 20_000,
            reasoningTokens: 0,
          },
          tokenDefinitionApplied: "anthropic-split",
          costUsd: 1.25,
          cacheSavingsUsd: null,
          pricingVersion: "reported",
          behavior: null,
        },
        {
          schemaVersion: 1,
          hostId: "host-1",
          hostTimeZone: "UTC",
          provider: "grok-bot",
          source: "t3-cache",
          sessionId: "grok-bot-1",
          workspaceHash: null,
          startedAtUtc: "2026-09-11T10:00:00.000Z",
          endedAtUtc: "2026-09-11T10:05:00.000Z",
          activeDurationMs: 300_000,
          localDay: "2026-09-11",
          primaryModel: "grok-bot-default",
          models: {
            "grok-bot-default": {
              uncachedInputTokens: 20_000,
              cachedInputTokens: 10_000,
              cacheCreationTokens: 0,
              outputTokens: 5_000,
              reasoningTokens: 0,
            },
          },
          totals: {
            uncachedInputTokens: 20_000,
            cachedInputTokens: 10_000,
            cacheCreationTokens: 0,
            outputTokens: 5_000,
            reasoningTokens: 0,
          },
          tokenDefinitionApplied: "anthropic-split",
          costUsd: 0.4,
          cacheSavingsUsd: null,
          pricingVersion: "reported",
          behavior: null,
        },
      ],
    });

    const page = await runStudioPage(grokReport);
    page.drawnCanvasStrings.length = 0;
    page.drawnPaths.length = 0;
    page.drawnStrokes.length = 0;
    page.elementsById.get("btn-view-numbers")!.click();

    expect(page.drawnCanvasStrings).toContain("Grok Build");
    expect(page.drawnCanvasStrings).toContain("Grok Bot");
    const bands = page.drawnPaths.filter((p) => p.maxX - p.minX > 600).map((p) => p.fillStyle);
    expect(bands).toEqual(["#000000", "#ffffff"]);
    expect(page.drawnStrokes.filter((s) => s.strokeStyle === "#8c8c8c" && !s.dashed)).toHaveLength(2);
  });

  it("draws the API Cost card in both formats, lists it on What's on this card, and shares the estimate", async () => {
    const base = createSampleReport();
    const page = await runStudioPage({
      ...base,
      costUsd: 1234.4,
      cacheSavingsUsd: 3332.9,
      unpricedSessionCount: 2,
      coverage: base.coverage.map((c) => ({ ...c, partial: true })),
    });
    page.elementsById.get("btn-view-api-cost")!.click();
    expect(page.themeOptions()).toEqual([]);

    for (const format of ["btn-horizontal", "btn-story"]) {
      page.drawnCanvasStrings.length = 0;
      page.elementsById.get(format)!.click();
      expect(page.drawnCanvasStrings).toEqual(
        expect.arrayContaining([
          "ESTIMATED API COST",
          "$1,234",
          "Estimated API cost",
          "If cache reads were billed as regular input",
          "$4,567",
          "Cheaper cache reads cut the estimate by $3,333.",
          "* Estimates at API list prices · partial history",
          "npx agentyear",
        ]),
      );
      // The estimate's caveats and the coverage live below the card, not on it.
      const drawn = page.drawnCanvasStrings.join(" ");
      expect(drawn).not.toContain("Coverage:");
      expect(drawn).not.toContain("Leaves out");
      const context = collectText(page.elementsById.get("card-context")!);
      expect(context).toContain("Both amounts are estimates at public API list prices.");
      expect(context).toContain("Leaves out 2 sessions on models without known pricing.");
      expect(context).toContain("Logs are incomplete for Claude Code.");
      expect(context).toContain("Jun 15");
    }

    page.elementsById.get("btn-whats-on-card")!.click();
    const privacy = collectText(page.elementsById.get("privacy-body")!);
    expect(privacy).toContain("Estimated API cost$1,234");
    expect(privacy).toContain("If cache reads were billed as regular input$4,567");
    expect(privacy).toContain("Difference$3,333");
    expect(privacy).toContain("Footer* Estimates at API list prices · partial history · npx agentyear");
    expect(privacy).not.toContain("Leaves out");
    expect(privacy).toContain("This card shows no model names.");

    page.elementsById.get("btn-share-x")!.click();
    const text = new URL(page.openedUrls.at(-1)!).searchParams.get("text") ?? "";
    expect(text).toContain("an estimated $1,234 in API cost, or $4,567 if cache reads were billed as regular input");
  });

  it("keeps API Cost unavailable while USD is hidden and returns to the last non-cost view", async () => {
    const page = await runStudioPage(createSampleReport());
    const canvas = page.elementsById.get("card")!;
    const apiCost = page.elementsById.get("btn-view-api-cost")!;
    const hideUsd = page.elementsById.get("btn-hide-usd")!;

    for (const view of ["numbers", "persona"]) {
      page.elementsById.get(`btn-view-${view}`)!.click();
      apiCost.click();
      expect(canvas.dataset["view"]).toBe("api-cost");
      page.drawnCanvasStrings.length = 0;
      hideUsd.click();
      expect(canvas.dataset["view"]).toBe(view);
      expect(apiCost.disabled).toBe(true);
      expect(page.drawnCanvasStrings.filter((str) => str.includes("$"))).toEqual([]);

      apiCost.click();
      expect(canvas.dataset["view"]).toBe(view);
      page.elementsById.get("btn-share-x")!.click();
      expect(new URL(page.openedUrls.at(-1)!).searchParams.get("text")).not.toContain("$");
      hideUsd.click();
      expect(apiCost.disabled).toBe(false);
    }
  });

  it("prints a genuine zero and says when the estimate or the comparison is unavailable", async () => {
    const base = createSampleReport();
    const cases = [
      { costUsd: 0, cacheSavingsUsd: 0, hero: "$0.00", amounts: ["$0.00", "$0.00"], callout: "No difference" },
      { costUsd: null, cacheSavingsUsd: null, hero: "Unavailable", amounts: ["Unavailable", "Unavailable"], callout: "so there is no estimate" },
      { costUsd: 5, cacheSavingsUsd: null, hero: "$5.00", amounts: ["$5.00", "Unavailable"], callout: "The cache comparison is unavailable" },
    ];
    for (const c of cases) {
      const page = await runStudioPage({ ...base, costUsd: c.costUsd, cacheSavingsUsd: c.cacheSavingsUsd });
      for (const format of ["btn-horizontal", "btn-story"]) {
        page.elementsById.get(format)!.click();
        page.drawnCanvasStrings.length = 0;
        page.elementsById.get("btn-view-api-cost")!.click();
        const printed = page.drawnCanvasStrings;
        const hero = printed.indexOf("ESTIMATED API COST") + 1;
        expect(printed[hero]).toBe(c.hero);
        expect(printed.filter((str) => str === c.amounts[0] || str === c.amounts[1]).length).toBeGreaterThanOrEqual(2);
        expect(printed.join(" ")).toContain(c.callout);
        page.elementsById.get("btn-view-persona")!.click();
      }
    }
  });
});
