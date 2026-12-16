import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Script } from "node:vm";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aggregateRecap } from "../../src/domain/aggregate.js";
import type { NormalizedSessionRecord, ProviderId, RecapReport } from "../../src/domain/types.js";
import { saveConfirmedPlans } from "../../src/ledger/plans.js";
import { startStudioServer } from "../../src/studio/server.js";

declare const CardRenderer: any;
declare const ReelExporter: any;
declare const document: any;
declare const window: any;
declare const Image: any;

const builtTemplate = new URL("../../dist/studio/template.html", import.meta.url);
const reelScriptUrl = new URL("../../src/studio/reel-exporter.js", import.meta.url);

const browser: Browser | null = await chromium
  .launch({ channel: "chrome", headless: true })
  .catch(() => null);
afterAll(() => browser?.close());

interface Mp4Box {
  type: string;
  offset: number;
  size: number;
  payloadOffset: number;
  payloadSize: number;
}

function parseMp4Boxes(bytes: Uint8Array, start = 0, end = bytes.byteLength): Mp4Box[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxes: Mp4Box[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    const size = view.getUint32(pos, false);
    const type = String.fromCharCode(
      bytes[pos + 4]!,
      bytes[pos + 5]!,
      bytes[pos + 6]!,
      bytes[pos + 7]!,
    );
    expect(size).toBeGreaterThanOrEqual(8);
    expect(pos + size).toBeLessThanOrEqual(end);
    boxes.push({
      type,
      offset: pos,
      size,
      payloadOffset: pos + 8,
      payloadSize: size - 8,
    });
    pos += size;
  }
  expect(pos).toBe(end);
  return boxes;
}

function findBox(bytes: Uint8Array, path: readonly string[]): Mp4Box | null {
  let start = 0;
  let end = bytes.byteLength;
  let current: Mp4Box | null = null;
  for (let i = 0; i < path.length; i += 1) {
    const boxes = parseMp4Boxes(bytes, start, end);
    current = boxes.find((b) => b.type === path[i]) ?? null;
    if (!current) return null;
    // FullBox container header offsets for stsd (4-byte fullbox + 4-byte entry count)
    if (current.type === "stsd") {
      start = current.payloadOffset + 8;
    } else if (current.type === "avc1") {
      start = current.payloadOffset + 78;
    } else {
      start = current.payloadOffset;
    }
    end = current.offset + current.size;
  }
  return current;
}

function countGifFrames(bytes: Uint8Array): number {
  expect(String.fromCharCode(...bytes.subarray(0, 6))).toBe("GIF89a");
  expect(bytes[bytes.byteLength - 1]).toBe(0x3b);
  const packed = bytes[10]!;
  const hasGct = (packed & 0x80) !== 0;
  const gctSize = hasGct ? 3 * (1 << ((packed & 0x07) + 1)) : 0;
  let pos = 13 + gctSize;
  let frameCount = 0;
  while (pos < bytes.byteLength) {
    const intro = bytes[pos++]!;
    if (intro === 0x3b) break;
    if (intro === 0x21) {
      pos += 1; // extension label
      while (pos < bytes.byteLength) {
        const subLen = bytes[pos++]!;
        if (subLen === 0) break;
        pos += subLen;
      }
      continue;
    }
    if (intro === 0x2c) {
      frameCount += 1;
      const imgPacked = bytes[pos + 8]!;
      pos += 9;
      if ((imgPacked & 0x80) !== 0) {
        pos += 3 * (1 << ((imgPacked & 0x07) + 1));
      }
      pos += 1; // LZW min code size
      while (pos < bytes.byteLength) {
        const subLen = bytes[pos++]!;
        if (subLen === 0) break;
        pos += subLen;
      }
      continue;
    }
    throw new Error(`Unexpected GIF block introducer 0x${intro.toString(16)} at offset ${pos - 1}`);
  }
  return frameCount;
}

async function loadReelExporterInVm(): Promise<{
  muxMp4Avc: (opts: Record<string, unknown>) => Uint8Array;
  encodeGifFrames: (
    frames: readonly (Uint8Array | { rgba: Uint8Array; delayCs?: number })[],
    width: number,
    height: number,
    opts?: Record<string, unknown>,
  ) => Uint8Array;
}> {
  const source = await readFile(reelScriptUrl, "utf8");
  const result = new Script(`${source}\nReelExporter;`).runInNewContext({
    setTimeout,
    clearTimeout,
  }) as {
    muxMp4Avc: (opts: Record<string, unknown>) => Uint8Array;
    encodeGifFrames: (
      frames: readonly (Uint8Array | { rgba: Uint8Array; delayCs?: number })[],
      width: number,
      height: number,
      opts?: Record<string, unknown>,
    ) => Uint8Array;
  };
  return result;
}

function makeRichReport(): RecapReport {
  const agents: readonly [ProviderId, string, number][] = [
    ["claude", "claude-opus-5-5", 180_000],
    ["codex", "gpt-6.2-sol", 120_000],
    ["antigravity", "gemini-4-neon", 85_000],
    ["pi", "claude-sonnet-5-5", 65_000],
    ["opencode", "deepseek-v4.1-flash", 35_000],
  ];
  const sessions: NormalizedSessionRecord[] = [];
  for (let day = 0; day < 220; day += 1) {
    const localDay = new Date(Date.UTC(2026, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
    for (let i = 0; i < agents.length; i += 1) {
      if (day % (i + 1) !== 0 && i > 1) continue;
      const [provider, model, baseOut] = agents[i]!;
      const out = baseOut;
      const totals = {
        uncachedInputTokens: 45_000,
        cachedInputTokens: 1_200_000,
        cacheCreationTokens: 12_000,
        outputTokens: out,
        reasoningTokens: Math.round(out * 0.25),
      };
      sessions.push({
        schemaVersion: 1,
        hostId: "host",
        hostTimeZone: "UTC",
        provider,
        source: provider,
        sessionId: `${provider}-${day}`,
        workspaceHash: null,
        startedAtUtc: `${localDay}T15:00:00.000Z`,
        endedAtUtc: `${localDay}T15:40:00.000Z`,
        activeDurationMs: 2_400_000,
        localDay,
        dailyTokens: { [localDay]: 1_257_000 + out },
        primaryModel: model,
        models: { [model]: totals },
        totals,
        tokenDefinitionApplied: "anthropic-split",
        costUsd: i === 0 ? 12 : 6,
        cacheSavingsUsd: 1.8,
        pricingVersion: "test",
        behavior: null,
      });
    }
  }
  return aggregateRecap({
    year: 2026,
    hostTimeZone: "UTC",
    generatedAtUtc: "2026-12-31T23:59:59Z",
    sessions,
    coverage: agents.map(([provider]) => ({
      provider,
      sources: [provider],
      sessionCount: 0,
      earliestDay: null,
      latestDay: null,
      partial: false,
      partialReason: null,
    })),
  });
}

describe("pure-JS reel encoders", () => {
  it("muxes valid fast-start ISO-BMFF MP4 (ftyp/moov/mdat) from both AVCC and Annex-B H.264 samples", async () => {
    const { muxMp4Avc } = await loadReelExporterInVm();

    // 1. AVCC input with explicit avcC
    const sps = new Uint8Array([0x67, 0x42, 0xe0, 0x28, 0xda, 0x05, 0x82, 0x59]);
    const pps = new Uint8Array([0x68, 0xce, 0x3c, 0x80]);
    const explicitAvcC = new Uint8Array([
      0x01, 0x42, 0xe0, 0x28, 0xff, 0xe1,
      0x00, sps.length, ...sps,
      0x01, 0x00, pps.length, ...pps,
    ]);
    const avccSample1 = new Uint8Array([0x00, 0x00, 0x00, 0x04, 0x65, 0x88, 0x84, 0x21]);
    const avccSample2 = new Uint8Array([0x00, 0x00, 0x00, 0x03, 0x41, 0x9a, 0x22]);

    const mp4 = muxMp4Avc({
      width: 1200,
      height: 676,
      fps: 30,
      avcC: explicitAvcC,
      samples: [
        { data: avccSample1, isKey: true },
        { data: avccSample2, isKey: false },
      ],
    });

    const topBoxes = parseMp4Boxes(mp4);
    expect(topBoxes.map((b) => b.type)).toEqual(["ftyp", "moov", "mdat"]);
    const mdat = topBoxes[2]!;
    expect(mdat.payloadSize).toBe(avccSample1.byteLength + avccSample2.byteLength);

    const avcCBox = findBox(mp4, ["moov", "trak", "mdia", "minf", "stbl", "stsd", "avc1", "avcC"]);
    expect(avcCBox).not.toBeNull();
    expect(Array.from(mp4.subarray(avcCBox!.payloadOffset, avcCBox!.offset + avcCBox!.size))).toEqual(
      Array.from(explicitAvcC),
    );

    const stcoBox = findBox(mp4, ["moov", "trak", "mdia", "minf", "stbl", "stco"]);
    expect(stcoBox).not.toBeNull();
    const stcoView = new DataView(mp4.buffer, mp4.byteOffset + stcoBox!.payloadOffset, stcoBox!.payloadSize);
    expect(stcoView.getUint32(4, false)).toBe(1);
    expect(stcoView.getUint32(8, false)).toBe(mdat.payloadOffset);

    // 2. Annex-B input without explicit avcC: SPS/PPS should be extracted into avcC & stripped from mdat
    const annexKey = new Uint8Array([
      0x00, 0x00, 0x00, 0x01, ...sps,
      0x00, 0x00, 0x00, 0x01, ...pps,
      0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x21,
    ]);
    const annexDelta = new Uint8Array([0x00, 0x00, 0x01, 0x41, 0x9a, 0x22]);
    const annexMp4 = muxMp4Avc({
      width: 1080,
      height: 1920,
      fps: 30,
      avcFormat: "annexb",
      samples: [
        { data: annexKey, isKey: true },
        { data: annexDelta, isKey: false },
      ],
    });
    const annexTop = parseMp4Boxes(annexMp4);
    expect(annexTop.map((b) => b.type)).toEqual(["ftyp", "moov", "mdat"]);
    const annexAvcC = findBox(annexMp4, ["moov", "trak", "mdia", "minf", "stbl", "stsd", "avc1", "avcC"]);
    expect(annexAvcC).not.toBeNull();
    expect(Array.from(annexMp4.subarray(annexAvcC!.payloadOffset, annexAvcC!.offset + annexAvcC!.size))).toEqual(
      Array.from(explicitAvcC),
    );
    expect(annexTop[2]!.payloadSize).toBe(8 + 7);
  });

  it("encodes valid multi-frame GIF89a with adaptive palette, loop extension, and 0x3B trailer", async () => {
    const { encodeGifFrames } = await loadReelExporterInVm();
    const w = 48;
    const h = 32;
    const makeFrame = (r: number, g: number, b: number, accentR: number, accentG: number, accentB: number) => {
      const rgba = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const i = (y * w + x) * 4;
          const stripe = (x + y) % 9 < 3;
          rgba[i] = stripe ? accentR : r;
          rgba[i + 1] = stripe ? accentG : g;
          rgba[i + 2] = stripe ? accentB : b;
          rgba[i + 3] = 255;
        }
      }
      return rgba;
    };
    const gif = encodeGifFrames(
      [
        { rgba: makeFrame(11, 11, 12, 227, 178, 90), delayCs: 8 },
        { rgba: makeFrame(11, 11, 12, 34, 184, 207), delayCs: 8 },
        { rgba: makeFrame(11, 11, 12, 217, 119, 87), delayCs: 40 },
      ],
      w,
      h,
      { loop: true },
    );

    expect(countGifFrames(gif)).toBe(3);
    const view = new DataView(gif.buffer, gif.byteOffset, gif.byteLength);
    expect(view.getUint16(6, true)).toBe(w);
    expect(view.getUint16(8, true)).toBe(h);
    expect(Buffer.from(gif).includes(Buffer.from("NETSCAPE2.0"))).toBe(true);
  });
});

describe.skipIf(!browser)("Studio Export Reel E2E in Chrome", () => {
  let tmpDir: string;
  let plansFile: string;
  let report: RecapReport;
  let templateHtml: string | undefined;

  beforeAll(async () => {
    report = makeRichReport();
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "agentyear-reel-"));
    plansFile = path.join(tmpDir, "plans.json");
    await saveConfirmedPlans(plansFile, 2026, [
      {
        planId: "claude-pro",
        monthlyUsd: 20,
        months: ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"],
      },
    ]);
    templateHtml = existsSync(builtTemplate) ? await readFile(builtTemplate, "utf8") : undefined;
  });

  afterAll(async () => {
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  });

  it("renders pixel-identical final frames, strictly respects Hide USD, and exports valid horizontal reel", async () => {
    const studio = await startStudioServer({ report, plansFile, templateHtml });
    const context = await browser!.newContext({ acceptDownloads: true });
    const page = await context.newPage();

    try {
      await page.goto(studio.url);
      await page.waitForFunction(() => {
        const btn = document.getElementById("btn-export-reel");
        return Boolean(btn && !btn.disabled);
      });

      // 1. Final frame pixel identity for horizontal + story (and non-default Trading Card theme)
      const identity = await page.evaluate(async () => {
        const res = await fetch("/api/recap.json");
        const rep = (await res.json()) as RecapReport;
        const cases = [
          { format: "horizontal", view: "persona", theme: "poster", hideUsd: false },
          { format: "story", view: "persona", theme: "trading-card", hideUsd: false },
          { format: "horizontal", view: "numbers", theme: "poster", hideUsd: true },
        ];
        const diffs: Record<string, number> = {};
        for (const c of cases) {
          const staticCanvas = document.createElement("canvas");
          const reelCanvas = document.createElement("canvas");
          const card = c.view === "numbers"
            ? CardRenderer.buildNumbersCard(rep, rep.persona, c.hideUsd, "week", c.format)
            : CardRenderer.buildCard(rep, rep.persona, c.hideUsd, c.format, { right: 2, total: 3 });
          CardRenderer.renderCard(staticCanvas, card, c.view, c.format, c.theme);
          const state = { report: rep, persona: rep.persona, view: c.view, theme: c.theme, format: c.format, period: "week", hideUsd: c.hideUsd, quizScore: { right: 2, total: 3 } };
          const renderOpts = { _cache: {} };
          // Render a transition frame first so the final frame exercises the cached drawImage path used by real exports.
          ReelExporter.renderReelFrame(reelCanvas, state, 4200, renderOpts);
          ReelExporter.renderReelFrame(reelCanvas, state, ReelExporter.DURATION_MS, renderOpts);
          const a = staticCanvas.getContext("2d")!.getImageData(0, 0, staticCanvas.width, staticCanvas.height).data;
          const b = reelCanvas.getContext("2d")!.getImageData(0, 0, reelCanvas.width, reelCanvas.height).data;
          let bad = a.length !== b.length ? -1 : 0;
          if (bad === 0) {
            for (let i = 0; i < a.length; i += 1) {
              if (a[i] !== b[i]) bad += 1;
            }
          }
          diffs[`${c.format}-${c.view}-${c.theme}`] = bad;
        }
        return diffs;
      });
      expect(identity).toEqual({
        "horizontal-persona-poster": 0,
        "story-persona-trading-card": 0,
        "horizontal-numbers-poster": 0,
      });

      // 2. Hide USD strictly removes Subscription ROI & any USD strings from Beat 3
      const privacyCheck = await page.evaluate(async () => {
        const res = await fetch("/api/recap.json");
        const rep = await res.json();
        const shown = ReelExporter.buildReelData({ report: rep, hideUsd: false });
        const hidden = ReelExporter.buildReelData({ report: rep, hideUsd: true });

        // Also capture all text drawn on Beat 3 when hideUsd is true
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d")!;
        const drawn: string[] = [];
        const origFillText = ctx.fillText.bind(ctx);
        ctx.fillText = function (text: string, x: number, y: number, maxW?: number) {
          drawn.push(String(text));
          return origFillText(text, x, y, maxW);
        };
        ReelExporter.renderReelFrame(canvas, { report: rep, hideUsd: true }, 3300);

        return {
          shownStandoutId: shown.standout?.noteId ?? null,
          shownHasRoi: Boolean(shown.standout?.roi),
          hiddenStandoutId: hidden.standout?.noteId ?? null,
          hiddenHasRoi: Boolean(hidden.standout?.roi),
          hiddenBeat3Texts: drawn,
        };
      });
      expect(privacyCheck.shownStandoutId).toBe("subscription-roi");
      expect(privacyCheck.shownHasRoi).toBe(true);
      expect(privacyCheck.hiddenStandoutId).not.toBe("subscription-roi");
      expect(privacyCheck.hiddenHasRoi).toBe(false);
      expect(privacyCheck.hiddenBeat3Texts.join(" ")).not.toMatch(/\$|PAID FOR PLANS|API LIST VALUE|SEASON PASS/i);

      const mp4Supported = await page.evaluate(() => ReelExporter.supportsMp4WebCodecs(1200, 675));

      // 3. Click Export Reel in Horizontal mode (must produce MP4 whenever WebCodecs H.264 is supported)
      const [hDownload] = await Promise.all([
        page.waitForEvent("download", { timeout: 60_000 }),
        page.click("#btn-export-reel"),
      ]);
      await page.waitForFunction(
        () => {
          const btn = document.getElementById("btn-export-reel");
          return Boolean(btn && !btn.disabled && btn.textContent === "Export Reel");
        },
        undefined,
        { timeout: 60_000 },
      );
      const hName = hDownload.suggestedFilename();
      expect(hName).toBe(mp4Supported ? "agentyear-2026-reel.mp4" : "agentyear-2026-reel.gif");
      const hToast = await page.locator("#toast").textContent();
      expect(hToast).toContain(hName);
      const hPath = await hDownload.path();
      expect(hPath).toBeTruthy();
      const hBytes = new Uint8Array(await readFile(hPath!));
      expect(hBytes.byteLength).toBeGreaterThan(2048);
      if (hName.endsWith(".mp4")) {
        expect(parseMp4Boxes(hBytes).map((b) => b.type)).toEqual(["ftyp", "moov", "mdat"]);
        // Verify Chrome's own <video> decoder loads metadata & decodes frames for our muxed MP4!
        const playerPage = await context.newPage();
        try {
          const meta = await playerPage.evaluate(async (arr: number[]) => {
            const blob = new Blob([new Uint8Array(arr)], { type: "video/mp4" });
            const url = URL.createObjectURL(blob);
            try {
              const v = document.createElement("video");
              v.muted = true;
              v.preload = "auto";
              v.src = url;
              await new Promise<void>((resolve, reject) => {
                v.onloadeddata = () => resolve();
                v.onerror = () => reject(new Error(`video decode error code=${v.error?.code} msg=${v.error?.message}`));
              });
              return { width: v.videoWidth, height: v.videoHeight, duration: v.duration };
            } finally {
              URL.revokeObjectURL(url);
            }
          }, Array.from(hBytes));
          expect(meta.width).toBe(1200);
          expect(meta.height).toBe(676);
          expect(meta.duration).toBeGreaterThan(5.5);
          expect(meta.duration).toBeLessThan(6.5);
        } finally {
          await playerPage.close();
        }
      } else {
        expect(countGifFrames(hBytes)).toBeGreaterThan(10);
      }
    } finally {
      await context.close();
      await studio.close();
    }
  }, 90_000);

  it("exports valid story reel with Hide USD and falls back automatically to pure-JS GIF when WebCodecs is unavailable", async () => {
    const studio = await startStudioServer({ report, plansFile, templateHtml });
    const context = await browser!.newContext({ acceptDownloads: true });
    const page = await context.newPage();

    try {
      await page.goto(studio.url);
      await page.waitForFunction(() => {
        const btn = document.getElementById("btn-export-reel");
        return Boolean(btn && !btn.disabled);
      });

      const storyMp4Supported = await page.evaluate(() => ReelExporter.supportsMp4WebCodecs(1080, 1920));

      // 4. Switch to Story + Hide USD, click Export Reel
      await page.click("#btn-story");
      await page.click("#btn-hide-usd");
      const [sDownload] = await Promise.all([
        page.waitForEvent("download", { timeout: 60_000 }),
        page.click("#btn-export-reel"),
      ]);
      await page.waitForFunction(
        () => {
          const btn = document.getElementById("btn-export-reel");
          return Boolean(btn && !btn.disabled && btn.textContent === "Export Reel");
        },
        undefined,
        { timeout: 60_000 },
      );
      const sName = sDownload.suggestedFilename();
      expect(sName).toBe(storyMp4Supported ? "agentyear-2026-story-reel.mp4" : "agentyear-2026-story-reel.gif");
      const sPath = await sDownload.path();
      const sBytes = new Uint8Array(await readFile(sPath!));
      expect(sBytes.byteLength).toBeGreaterThan(2048);
      if (sName.endsWith(".mp4")) {
        expect(parseMp4Boxes(sBytes).map((b) => b.type)).toEqual(["ftyp", "moov", "mdat"]);
        const playerPage = await context.newPage();
        try {
          const meta = await playerPage.evaluate(async (arr: number[]) => {
            const blob = new Blob([new Uint8Array(arr)], { type: "video/mp4" });
            const url = URL.createObjectURL(blob);
            try {
              const v = document.createElement("video");
              v.muted = true;
              v.preload = "auto";
              v.src = url;
              await new Promise<void>((resolve, reject) => {
                v.onloadeddata = () => resolve();
                v.onerror = () => reject(new Error(`video decode error code=${v.error?.code} msg=${v.error?.message}`));
              });
              return { width: v.videoWidth, height: v.videoHeight, duration: v.duration };
            } finally {
              URL.revokeObjectURL(url);
            }
          }, Array.from(sBytes));
          expect(meta.width).toBe(1080);
          expect(meta.height).toBe(1920);
          expect(meta.duration).toBeGreaterThan(5.5);
          expect(meta.duration).toBeLessThan(6.5);
        } finally {
          await playerPage.close();
        }
      } else {
        expect(countGifFrames(sBytes)).toBeGreaterThan(10);
      }

      // 5. Forced automatic GIF fallback when WebCodecs VideoEncoder is unavailable
      await page.click("#btn-horizontal");
      await page.evaluate(() => {
        (window as any).__origVideoEncoder = (window as any).VideoEncoder;
        (window as any).VideoEncoder = undefined;
      });
      const [gifDownload] = await Promise.all([
        page.waitForEvent("download", { timeout: 60_000 }),
        page.click("#btn-export-reel"),
      ]);
      const gifName = gifDownload.suggestedFilename();
      expect(gifName).toBe("agentyear-2026-reel.gif");
      const gifPath = await gifDownload.path();
      const gifBytes = new Uint8Array(await readFile(gifPath!));
      expect(gifBytes.byteLength).toBeGreaterThan(4096);
      expect(countGifFrames(gifBytes)).toBeGreaterThan(20);

      // Verify Chrome's native GIF decoder loads our pure-JS GIF cleanly!
      const gifDecoded = await page.evaluate(async (arr: number[]) => {
        const blob = new Blob([new Uint8Array(arr)], { type: "image/gif" });
        const url = URL.createObjectURL(blob);
        try {
          const img = new Image();
          img.src = url;
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error("GIF decode error"));
          });
          return { width: img.naturalWidth, height: img.naturalHeight };
        } finally {
          URL.revokeObjectURL(url);
        }
      }, Array.from(gifBytes));
      expect(gifDecoded).toEqual({ width: 600, height: 338 });
    } finally {
      await context.close();
      await studio.close();
    }
  }, 90_000);
});
