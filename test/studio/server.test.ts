import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { Script } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { aggregateRecap } from "../../src/domain/aggregate.js";
import type { RecapReport } from "../../src/domain/types.js";
import {
  openBrowser,
  startStudioServer,
  type StudioServerHandle,
} from "../../src/studio/server.js";

const handles: StudioServerHandle[] = [];
const builtTemplate = new URL("../../dist/studio/template.html", import.meta.url);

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
          durationMs: 2_700_000,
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

describe("studio loopback server E2E", () => {
  it.skipIf(!existsSync(builtTemplate))("ships a self-contained studio with valid scripts and embedded fonts", async () => {
    const html = await readFile(builtTemplate, "utf8");
    expect(html).not.toMatch(/\/\*@(fonts|duration)\*\//);
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/);

    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(([, code]) => code ?? "");
    expect(scripts.length).toBeGreaterThan(0);
    scripts.forEach((code) => new Script(code));

    const fonts = /const EMBEDDED_FONTS = (\[[^\r\n]+\]);/.exec(html)?.[1];
    expect(fonts).toBeDefined();
    const fontData = [...(fonts ?? "").matchAll(/"data":"([A-Za-z0-9+/=]+)"/g)];
    expect(fontData).toHaveLength(6);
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

  it("serves studio HTML and exact RecapReport JSON on 127.0.0.1 with no-store headers, 404/405 handling, and clean shutdown", async () => {
    const report = createSampleReport();
    const customHtml = "<!doctype html><html><body>agentyear-test-studio</body></html>";
    const handle = await startStudioServer({
      report,
      templateHtml: customHtml,
    });
    handles.push(handle);

    expect(handle.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(handle.port).toBeGreaterThan(0);
    expect(handle.url).toBe(`http://127.0.0.1:${handle.port}`);

    const rootRes = await fetch(`${handle.url}/`);
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(rootRes.headers.get("cache-control")).toBe("no-store");
    expect(await rootRes.text()).toBe(customHtml);

    const indexRes = await fetch(`${handle.url}/index.html`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(indexRes.headers.get("cache-control")).toBe("no-store");
    expect(await indexRes.text()).toBe(customHtml);

    const apiRes = await fetch(`${handle.url}/api/recap.json`);
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(apiRes.headers.get("cache-control")).toBe("no-store");
    const payload = (await apiRes.json()) as RecapReport;
    expect(payload).toEqual(report);
    expect(payload.persona).toMatchObject({
      id: "loyalist",
      line: "Claude Code wrote 100% of your output.",
      evidence: { kind: "agent-models", models: [{ model: "claude-sonnet-4-5", share: 1 }] },
    });
    expect(payload.alternatePersona).toBeNull();
    expect(payload.longestSession?.durationMs).toBe(1_200_000);
    expect(payload.topTools).toEqual([
      { name: "read", calls: 5 },
      { name: "shell", calls: 3 },
      { name: "CustomProbe", calls: 1 },
    ]);

    const missingRes = await fetch(`${handle.url}/missing`);
    expect(missingRes.status).toBe(404);
    expect(missingRes.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(missingRes.headers.get("cache-control")).toBe("no-store");
    expect(await missingRes.json()).toEqual({ error: "Not Found" });

    const methodRes = await fetch(`${handle.url}/api/recap.json`, {
      method: "POST",
    });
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

    await expect(fetch(`${handle.url}/api/recap.json`)).rejects.toThrow();
  });

  it("closes automatically after idleTimeoutMs expires", async () => {
    const report = createSampleReport();
    const handle = await startStudioServer({
      report,
      idleTimeoutMs: 75,
      templateHtml: "<!doctype html><title>idle-test</title>",
    });
    handles.push(handle);

    const firstRes = await fetch(`${handle.url}/api/recap.json`);
    expect(firstRes.status).toBe(200);
    await firstRes.text();

    await new Promise((resolve) => setTimeout(resolve, 200));

    await expect(fetch(`${handle.url}/api/recap.json`)).rejects.toThrow();
  });

  it("refuses to launch non-loopback URLs in openBrowser", () => {
    expect(() => openBrowser("https://example.com")).toThrow(/127\.0\.0\.1/);
    expect(() => openBrowser("http://0.0.0.0:3000")).toThrow(/127\.0\.0\.1/);
    expect(() => openBrowser("http://127.0.0.1:3000 & calc")).toThrow(
      /Invalid studio URL/,
    );
  });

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

    const html = await getWithHost(handle.port, "/", `127.0.0.1:${handle.port}`);
    expect(html.status).toBe(200);
    expect(html.headers["x-content-type-options"]).toBe("nosniff");
    expect(html.headers["content-security-policy"]).toContain("frame-ancestors 'none'");

    const api = await getWithHost(handle.port, "/api/recap.json", `127.0.0.1:${handle.port}`);
    expect(api.status).toBe(200);
    expect(api.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("rejects studio URLs with paths, whitespace, or out-of-range ports in openBrowser", () => {
    expect(() => openBrowser("http://127.0.0.1:3000/%COMSPEC%")).toThrow(
      /Invalid studio URL/,
    );
    expect(() => openBrowser("http://127.0.0.1:3000/a b")).toThrow(
      /Invalid studio URL/,
    );
    expect(() => openBrowser("http://127.0.0.1:3000/?q=1")).toThrow(
      /Invalid studio URL/,
    );
    expect(() => openBrowser("http://127.0.0.1:0")).toThrow(/Invalid studio URL/);
    expect(() => openBrowser("http://127.0.0.1:65536")).toThrow(
      /Invalid studio URL/,
    );
  });

  it("renders token breakdown below the card preview, respects Hide USD, and never double-counts reasoning", async () => {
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

    const runStudioPage = async (report: RecapReport) => {
      const templateHtml = existsSync(builtTemplate)
        ? await readFile(builtTemplate, "utf8")
        : undefined;
      const handle = await startStudioServer({ report, templateHtml });
      handles.push(handle);

      const htmlRes = await fetch(`${handle.url}/`);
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
          ...(tagName.toLowerCase() === "canvas" ? { getContext: () => canvasCtx } : {}),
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
          const p = fetch(`${handle.url}${input}`, init);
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

      return { elementsById, drawnCanvasStrings };
    };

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
});
