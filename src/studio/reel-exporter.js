const ReelExporter = (function () {
  "use strict";

  const DURATION_MS = 6000;
  const MP4_FPS = 30;
  const GIF_FPS = 12;
  const TIMESCALE = 90000;

  const BEAT_TIMINGS = {
    volume: { start: 0, end: 1300 },
    modelMix: { start: 1300, end: 2600 },
    standout: { start: 2600, end: 3900 },
    reveal: { start: 3900, transitionEnd: 4550, end: 6000 },
  };

  const PALETTE = {
    bg: "#141417",
    bone: "#ece5d5",
    boneLight: "#f4eee2",
    ink: "#141417",
    navy: "#141722",
    vermilion: "#b84532",
    vermilionHot: "#c84b31",
    rust: "#b84a32",
    rustBand: "#c85a3a",
    prussian: "#1b3252",
    gold: "#e3b25a",
    text: "#efe9dc",
    muted: "#9a978f",
    faint: "#64625d",
    dimBar: "rgba(239, 233, 220, 0.16)",
  };

  const PRESS_AGENT_TONES = {
    claude: { bg: "#cf7a5a", fg: "#141417", dark: false },
    codex: { bg: "#6c72b8", fg: "#f4efe4", dark: true },
    pi: { bg: "#4e9fa8", fg: "#141417", dark: false },
    opencode: { bg: "#27272c", fg: "#efe9dc", dark: true },
    antigravity: { bg: "#3d8c65", fg: "#f4efe4", dark: true },
    "grok-build": { bg: "#23242a", fg: "#efe9dc", dark: true },
    "grok-bot": { bg: "#3c3d46", fg: "#f4efe4", dark: true },
  };

  const FONTS = {
    display: '"Big Shoulders Display", Impact, sans-serif',
    sans: '"Schibsted Grotesk", system-ui, sans-serif',
    mono: '"Martian Mono", ui-monospace, monospace',
  };

  // ---------- math & easing ----------

  function clamp01(v) {
    return v <= 0 ? 0 : v >= 1 ? 1 : v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function easeOutCubic(t) {
    const u = 1 - clamp01(t);
    return 1 - u * u * u;
  }

  function easeOutExpo(t) {
    const x = clamp01(t);
    return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
  }

  function easeOutBack(t) {
    const x = clamp01(t);
    const c1 = 1.45;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }

  function easeInOutCubic(t) {
    const x = clamp01(t);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }

  function subProgress(t, start, end) {
    if (end <= start) return t >= end ? 1 : 0;
    return clamp01((t - start) / (end - start));
  }

  function hexToRgba(hex, alpha) {
    const clean = String(hex || "").trim();
    if (/^#[0-9a-f]{6}$/i.test(clean)) {
      const n = parseInt(clean.slice(1), 16);
      return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + alpha + ")";
    }
    return "rgba(227,178,90," + alpha + ")";
  }

  function hexLuminance(hex) {
    const clean = String(hex || "").trim();
    if (!/^#[0-9a-f]{6}$/i.test(clean)) return 0.2;
    const n = parseInt(clean.slice(1), 16);
    const toLin = function (c) {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * toLin((n >> 16) & 255) + 0.7152 * toLin((n >> 8) & 255) + 0.0722 * toLin(n & 255);
  }

  function pressAgentTone(id, mark) {
    if (id && PRESS_AGENT_TONES[id]) return PRESS_AGENT_TONES[id];
    const raw = mark && mark.color ? String(mark.color).trim() : "#5b6578";
    const bg = raw.toLowerCase() === "#000000" ? "#27272c" : raw;
    const dark = hexLuminance(bg) < 0.34;
    return { bg: bg, fg: dark ? "#f4eee2" : "#141417", dark: dark };
  }

  function readableAccent(mark, fallback) {
    if (!mark || !mark.color) return fallback || PALETTE.gold;
    if (String(mark.color).toLowerCase() === "#000000") return PALETTE.text;
    return mark.color;
  }

  function createCanvas(width, height) {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    return c;
  }

  function nextTick() {
    if (typeof MessageChannel === "function") {
      return new Promise(function (resolve) {
        const ch = new MessageChannel();
        ch.port1.onmessage = function () {
          ch.port1.onmessage = null;
          ch.port1.close();
          ch.port2.close();
          resolve();
        };
        ch.port2.postMessage(0);
      });
    }
    return new Promise(function (resolve) {
      setTimeout(resolve, 0);
    });
  }

  // ---------- CardRenderer / WrappedFlow bridge ----------

  function rendererHelpers() {
    const CR = typeof CardRenderer !== "undefined" ? CardRenderer : null;
    if (!CR) throw new Error("CardRenderer is required to render reel frames");
    return CR;
  }

  function wrappedHelpersFor(CR) {
    return {
      num: CR.num,
      fmtCount: CR.fmtCount,
      fmtSpan: CR.fmtSpan,
      fmtTokens: CR.fmtTokens,
      fmtUsd: CR.fmtUsd,
      fmtPct: CR.fmtPct,
      fmtMultiple: CR.fmtMultiple,
      providerLabel: CR.providerLabel,
      providerMark: CR.providerMark,
      visibleNotes: CR.visibleNotes,
    };
  }

  function resolveState(state) {
    const CR = rendererHelpers();
    const report = state && state.report ? state.report : state;
    if (!report || typeof report.year !== "number" || !report.persona) {
      throw new Error("Invalid report state for reel export");
    }
    const format = state && state.format === "story" ? "story" : "horizontal";
    const hideUsd = Boolean(state && state.hideUsd);
    let view = state && state.view && CR.VIEWS[state.view] ? state.view : "persona";
    if (CR.VIEWS[view] && CR.VIEWS[view].needsUsd && hideUsd) {
      view = "numbers";
    }
    const allowedThemes = CR.themesFor(view);
    const requestedTheme = state && state.theme;
    const theme = requestedTheme && allowedThemes.indexOf(requestedTheme) !== -1
      ? requestedTheme
      : allowedThemes[0];
    const period = state && state.period === "month" ? "month" : "week";
    const persona = (state && state.persona) || report.persona;
    const quizScore = (state && state.quizScore) || null;
    return {
      report: report,
      persona: persona,
      view: view,
      theme: theme,
      format: format,
      period: period,
      hideUsd: hideUsd,
      quizScore: quizScore,
    };
  }

  function buildActiveCard(resolved) {
    const CR = rendererHelpers();
    if (resolved.view === "numbers") {
      return CR.buildNumbersCard(resolved.report, resolved.persona, resolved.hideUsd, resolved.period, resolved.format);
    }
    if (resolved.view === "api-cost") {
      return CR.buildApiCostCard(resolved.report, resolved.persona);
    }
    return CR.buildCard(resolved.report, resolved.persona, resolved.hideUsd, resolved.format, resolved.quizScore);
  }

  function buildReelData(rawState) {
    const CR = rendererHelpers();
    const resolved = resolveState(rawState);
    const report = resolved.report;
    const persona = resolved.persona;
    const hideUsd = resolved.hideUsd;
    const helpers = wrappedHelpersFor(CR);
    const beats = typeof WrappedFlow !== "undefined" && typeof WrappedFlow.buildWrappedBeats === "function"
      ? WrappedFlow.buildWrappedBeats(report, { hideUsd: hideUsd, persona: persona, helpers: helpers })
      : [];

    const findBeat = function (id) {
      for (let i = 0; i < beats.length; i += 1) {
        if (beats[i] && beats[i].id === id) return beats[i];
      }
      return null;
    };

    const introBeat = findBeat("intro");
    const timeBeat = findBeat("time");
    const modelBeat = findBeat("model");
    const agentBeat = findBeat("agent");
    const standoutBeat = findBeat("standout");

    const activeProviders = (Array.isArray(report.providers) ? report.providers : [])
      .filter(function (p) { return p && CR.num(p.tokens && p.tokens.outputTokens) > 0; });
    const providersForMix = agentBeat && Array.isArray(agentBeat.providers) && agentBeat.providers.length > 0
      ? agentBeat.providers
      : activeProviders.map(function (p) {
          return {
            id: p.provider,
            label: CR.providerLabel(p.provider),
            mark: CR.providerMark(p.provider),
            share: CR.num(p.share),
            shareText: CR.fmtPct(p.share),
          };
        });

    const totalShare = providersForMix.reduce(function (s, p) { return s + CR.num(p.share); }, 0);
    const normalizedMix = providersForMix.map(function (p) {
      const share = totalShare > 0 ? CR.num(p.share) / totalShare : (providersForMix.length > 0 ? 1 / providersForMix.length : 0);
      return {
        id: p.id,
        label: p.label,
        mark: p.mark || CR.providerMark(p.id),
        share: share,
        shareText: p.shareText || CR.fmtPct(share),
      };
    });

    const topProvider = normalizedMix[0] || null;
    const topModelLabel = modelBeat
      ? (modelBeat.answerLabel || modelBeat.answer)
      : (report.topModel && report.topModel.model
          ? (typeof WrappedFlow !== "undefined" && typeof WrappedFlow.modelDisplayLabel === "function"
              ? WrappedFlow.modelDisplayLabel(report.topModel.model, [])
              : report.topModel.model)
          : (topProvider ? topProvider.label : persona.title));
    const topModelShare = modelBeat
      ? CR.num(modelBeat.share)
      : (report.topModel ? CR.num(report.topModel.share) : (topProvider ? topProvider.share : 0));

    const outputTokens = CR.num(report.totals && report.totals.outputTokens);
    const totalTokens = introBeat && typeof introBeat.totalTokens === "number" && introBeat.totalTokens > 0
      ? introBeat.totalTokens
      : (typeof report.totalTokens === "number" && Number.isFinite(report.totalTokens) && report.totalTokens > 0
          ? report.totalTokens
          : outputTokens);
    const processedTokensText = (introBeat && introBeat.processedTokens) || CR.fmtTokens(totalTokens);
    const sessionCount = CR.num(report.sessionCount);
    const activeDays = CR.num(report.activeDays);
    const streakDays = CR.num(report.longestStreakDays);
    const span = (introBeat && introBeat.span) || CR.fmtSpan(
      report.dateSpan && report.dateSpan.earliestDay,
      report.dateSpan && report.dateSpan.latestDay,
    );

    // Strictly respect Hide USD on standout beat.
    let standout = null;
    if (standoutBeat) {
      const isRoi = standoutBeat.noteId === "subscription-roi";
      if (!(hideUsd && isRoi)) {
        standout = {
          kicker: standoutBeat.kicker || "Standout",
          hero: standoutBeat.hero || "",
          unit: standoutBeat.unit || "",
          line: standoutBeat.line || "",
          noteId: standoutBeat.noteId || "",
          noteValue: CR.num(standoutBeat.noteValue),
          roi: !hideUsd ? (standoutBeat.roi || null) : null,
        };
      }
    }

    const time = timeBeat
      ? {
          peakHour: timeBeat.peakHour,
          peakHourText: timeBeat.peakHourText,
          answer: timeBeat.answer,
          answerLabel: timeBeat.answerLabel,
          voice: timeBeat.voice || ("You were busiest at " + timeBeat.peakHourText + "."),
          hourlyCounts: Array.isArray(timeBeat.hourlyCounts) ? timeBeat.hourlyCounts.slice() : null,
        }
      : null;

    return {
      resolved: resolved,
      year: report.year,
      span: span,
      accent: persona.accent || PALETTE.gold,
      persona: persona,
      volume: {
        totalTokens: totalTokens,
        processedTokens: processedTokensText,
        outputTokens: outputTokens,
        voice: (introBeat && introBeat.voice) || ("You pushed " + processedTokensText + " tokens through your agents."),
        sessions: sessionCount,
        activeDays: activeDays,
        streakDays: streakDays,
        agentCount: normalizedMix.length,
      },
      time: time,
      modelMix: {
        hasModel: Boolean(modelBeat || (report.topModel && report.topModel.model)),
        headline: topModelLabel,
        share: clamp01(topModelShare),
        shareText: CR.fmtPct(clamp01(topModelShare)),
        voice: (modelBeat && modelBeat.voice) || (topModelLabel + " wrote " + CR.fmtPct(clamp01(topModelShare)) + " of your year."),
        topModels: modelBeat && Array.isArray(modelBeat.topModels) ? modelBeat.topModels.slice(0, 3) : [],
        accent: readableAccent(topProvider && topProvider.mark, persona.accent || PALETTE.gold),
        providers: normalizedMix,
      },
      standout: standout,
      card: buildActiveCard(resolved),
    };
  }

  // ---------- canvas drawing primitives ----------

  function setFont(ctx, opts) {
    ctx.font = (opts.weight || 400) + " " + opts.size + "px " + FONTS[opts.family || "sans"];
    if ("letterSpacing" in ctx) {
      ctx.letterSpacing = (opts.spacing || 0) + "px";
    }
  }

  function measureW(ctx, str, opts) {
    setFont(ctx, opts);
    return ctx.measureText(str).width;
  }

  function fitText(ctx, text, opts, maxWidth, minSize) {
    const str = String(text || "");
    let size = opts.size;
    while (size > minSize && measureW(ctx, str, Object.assign({}, opts, { size: size })) > maxWidth) {
      size -= 2;
    }
    const fitted = Object.assign({}, opts, { size: Math.max(minSize, size) });
    setFont(ctx, fitted);
    let out = str;
    if (ctx.measureText(out).width > maxWidth) {
      while (out.length > 1 && ctx.measureText(out + "…").width > maxWidth) {
        out = out.slice(0, -1);
      }
      out = out.trimEnd() + "…";
    }
    return { text: out, opts: fitted };
  }

  function wrapLines(ctx, text, opts, maxWidth, maxLines) {
    const str = String(text || "").trim();
    if (!str) return [];
    setFont(ctx, opts);
    if (ctx.measureText(str).width <= maxWidth) return [str];
    const words = str.split(/\s+/);
    const lines = [];
    let current = "";
    for (let i = 0; i < words.length; i += 1) {
      const next = current ? current + " " + words[i] : words[i];
      if (current && ctx.measureText(next).width > maxWidth) {
        lines.push(current);
        current = words[i];
        if (lines.length === maxLines - 1) {
          current = words.slice(i).join(" ");
          break;
        }
      } else {
        current = next;
      }
    }
    if (current) lines.push(current);
    return lines.slice(0, maxLines);
  }

  function fitWrappedDisplay(ctx, text, baseOpts, maxWidth, maxLines, minSize) {
    const upper = String(text || "").toUpperCase();
    for (let size = baseOpts.size; size >= minSize; size -= 2) {
      const opts = Object.assign({}, baseOpts, { size: size });
      const lines = wrapLines(ctx, upper, opts, maxWidth, maxLines);
      let ok = lines.length <= maxLines;
      if (ok) {
        for (let i = 0; i < lines.length; i += 1) {
          if (measureW(ctx, lines[i], opts) > maxWidth) {
            ok = false;
            break;
          }
        }
      }
      if (ok) return { lines: lines, opts: opts };
    }
    const minOpts = Object.assign({}, baseOpts, { size: minSize });
    const lines = wrapLines(ctx, upper, minOpts, maxWidth, maxLines).map(function (line) {
      return fitText(ctx, line, minOpts, maxWidth, minSize).text;
    });
    return { lines: lines, opts: minOpts };
  }

  function drawCenteredText(ctx, text, cx, cy, opts) {
    setFont(ctx, opts);
    ctx.fillStyle = opts.color || PALETTE.text;
    ctx.textAlign = opts.align || "center";
    ctx.textBaseline = opts.baseline || "middle";
    ctx.fillText(text, cx, cy);
  }

  function fillRoundRect(ctx, x, y, w, h, r, fillStyle) {
    if (w <= 0 || h <= 0) return;
    ctx.fillStyle = fillStyle;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
    ctx.fill();
  }

  function strokeRoundRect(ctx, x, y, w, h, r, strokeStyle, lineWidth) {
    if (w <= 0 || h <= 0) return;
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth || 1;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
    ctx.stroke();
  }

  // ---------- Press Ink Risograph primitives ----------

  function getHalftonePattern(ctx, color, step, cache) {
    const key = color + ":" + step;
    if (cache && cache.halftones && cache.halftones[key]) {
      return cache.halftones[key];
    }
    const tile = createCanvas(step, step);
    const tctx = tile.getContext("2d");
    tctx.fillStyle = color;
    tctx.beginPath();
    tctx.arc(step / 2, step / 2, Math.max(0.8, step * 0.16), 0, Math.PI * 2);
    tctx.fill();
    const pattern = ctx.createPattern(tile, "repeat");
    if (cache) {
      if (!cache.halftones) cache.halftones = {};
      cache.halftones[key] = pattern;
    }
    return pattern;
  }

  function drawPaperStock(ctx, w, h, bgColor, dotColor, isStory, cache) {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, w, h);
    const step = isStory ? 10 : 7;
    const pat = getHalftonePattern(ctx, dotColor, step, cache);
    if (pat) {
      ctx.save();
      ctx.globalAlpha = 0.085;
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
  }

  function drawOffsetText(ctx, text, x, y, opts, shadowColor, dx, dy) {
    drawCenteredText(ctx, text, x + dx, y + dy, Object.assign({}, opts, { color: shadowColor }));
    drawCenteredText(ctx, text, x, y, opts);
  }

  function drawTickerBar(ctx, x, y, w, leftText, rightText, color, isStory) {
    const lineH = isStory ? 3 : 2;
    const barH = isStory ? 60 : 38;
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, lineH);
    ctx.fillRect(x, y + barH - lineH, w, lineH);
    const opts = {
      family: "mono",
      weight: 700,
      size: isStory ? 22 : 14,
      spacing: isStory ? 2.4 : 1.6,
      color: color,
    };
    const leftFit = fitText(ctx, String(leftText || "").toUpperCase(), opts, w * 0.62, isStory ? 14 : 10);
    const rightFit = fitText(ctx, String(rightText || "").toUpperCase(), opts, w * 0.36, isStory ? 14 : 10);
    drawCenteredText(ctx, leftFit.text, x, y + barH / 2 + 1, Object.assign({}, leftFit.opts, { align: "left" }));
    drawCenteredText(ctx, rightFit.text, x + w, y + barH / 2 + 1, Object.assign({}, rightFit.opts, { align: "right" }));
    return y + barH;
  }

  function drawSticker(ctx, x, y, text, style, isStory) {
    const opts = {
      family: "mono",
      weight: 700,
      size: style.fontSize || (isStory ? 22 : 14),
      spacing: isStory ? 1.4 : 1.0,
      color: style.fg || PALETTE.bone,
    };
    const maxW = style.maxW || (isStory ? 900 : 880);
    const fit = fitText(ctx, String(text || "").toUpperCase(), opts, maxW - (isStory ? 44 : 30), isStory ? 14 : 10);
    const padX = isStory ? 24 : 16;
    const padY = isStory ? 15 : 10;
    const tw = measureW(ctx, fit.text, fit.opts);
    const boxW = tw + padX * 2;
    const boxH = fit.opts.size + padY * 2;
    const radius = isStory ? 10 : 7;
    const off = isStory ? 6 : 4;
    const borderW = isStory ? 3 : 2;
    const rot = ((style.deg || 0) * Math.PI) / 180;

    ctx.save();
    ctx.translate(x + boxW / 2, y + boxH / 2);
    ctx.rotate(rot);
    // Hard Press Ink offset shadow
    fillRoundRect(ctx, -boxW / 2 + off, -boxH / 2 + off, boxW, boxH, radius, "rgba(20, 20, 23, 0.88)");
    fillRoundRect(ctx, -boxW / 2, -boxH / 2, boxW, boxH, radius, style.bg || PALETTE.ink);
    strokeRoundRect(ctx, -boxW / 2, -boxH / 2, boxW, boxH, radius, style.border || PALETTE.ink, borderW);
    drawCenteredText(ctx, fit.text, 0, 1, fit.opts);
    ctx.restore();
    return { width: boxW, height: boxH };
  }

  function drawStoryProgressBar(ctx, w, isStory, activeBeatIndex, beatProgress, isLightPaper, alpha) {
    if (alpha <= 0.005) return;
    const padX = isStory ? 64 : 56;
    const y = isStory ? 54 : 24;
    const barH = isStory ? 8 : 5;
    const gap = isStory ? 12 : 8;
    const count = 4;
    const segW = (w - padX * 2 - gap * (count - 1)) / count;
    const trackColor = isLightPaper ? "rgba(20, 20, 23, 0.18)" : "rgba(239, 233, 220, 0.2)";
    const doneColor = isLightPaper ? "rgba(20, 20, 23, 0.72)" : "rgba(239, 233, 220, 0.74)";
    const activeColor = isLightPaper ? PALETTE.vermilionHot : PALETTE.gold;

    ctx.save();
    ctx.globalAlpha = alpha;
    for (let i = 0; i < count; i += 1) {
      const sx = padX + i * (segW + gap);
      fillRoundRect(ctx, sx, y, segW, barH, barH / 2, trackColor);
      if (i < activeBeatIndex) {
        fillRoundRect(ctx, sx, y, segW, barH, barH / 2, doneColor);
      } else if (i === activeBeatIndex) {
        const fw = Math.max(barH, segW * clamp01(beatProgress));
        fillRoundRect(ctx, sx, y, fw, barH, barH / 2, activeColor);
      }
    }
    ctx.restore();
  }

  // ---------- Beat 1: Volume (Press Ink Archival Bone) ----------

  function drawBeatVolume(ctx, w, h, isStory, data, localT, cache) {
    const CR = rendererHelpers();
    const enter = easeOutCubic(subProgress(localT, 0, 0.24));
    const exit = subProgress(localT, 0.88, 1);
    const beatAlpha = 1 - easeInOutCubic(exit) * 0.85;
    const countU = easeOutExpo(subProgress(localT, 0.04, 0.68));
    const padX = isStory ? 64 : 60;
    const innerW = w - padX * 2;

    drawPaperStock(ctx, w, h, PALETTE.bone, PALETTE.ink, isStory, cache);

    ctx.save();
    ctx.globalAlpha = beatAlpha;
    const shiftY = lerp(isStory ? 34 : 20, 0, enter);
    ctx.translate(0, shiftY);

    drawTickerBar(
      ctx,
      padX,
      isStory ? 110 : 54,
      innerW,
      data.year + " WRAPPED",
      data.span || "LOCAL ONLY",
      PALETTE.ink,
      isStory,
    );

    const shownTotal = data.volume.totalTokens > 0
      ? (countU >= 0.995 ? data.volume.processedTokens : CR.fmtTokens(Math.max(1, Math.round(data.volume.totalTokens * countU))))
      : "0";
    const outputLabel = CR.fmtTokens(data.volume.outputTokens) + " WRITTEN BY AGENTS";
    const secondLabel = CR.fmtCount(data.volume.sessions) + " SESSIONS · " + (
      data.volume.streakDays >= 2
        ? CR.fmtCount(data.volume.streakDays) + "D STREAK"
        : CR.fmtCount(data.volume.activeDays) + " ACTIVE DAYS"
    );

    const off = isStory ? 10 : 6;
    if (isStory) {
      const tokFit = fitText(ctx, shownTotal, {
        family: "display",
        weight: 900,
        size: 320,
        color: PALETTE.ink,
        align: "left",
      }, innerW - off, 140);
      drawOffsetText(ctx, tokFit.text, padX, 740, tokFit.opts, PALETTE.vermilionHot, off, off);

      const voiceOpts = {
        family: "sans",
        weight: 700,
        size: 46,
        color: PALETTE.ink,
        align: "left",
      };
      const voiceLines = wrapLines(ctx, data.volume.voice, voiceOpts, innerW, 2);
      for (let i = 0; i < voiceLines.length; i += 1) {
        drawCenteredText(ctx, voiceLines[i], padX, 956 + i * 58, voiceOpts);
      }

      const st1U = easeOutCubic(subProgress(localT, 0.12, 0.42));
      const st2U = easeOutCubic(subProgress(localT, 0.2, 0.5));
      ctx.save();
      ctx.globalAlpha = beatAlpha * st1U;
      drawSticker(ctx, padX, 1480 + lerp(28, 0, st1U), outputLabel, {
        bg: PALETTE.ink,
        fg: PALETTE.bone,
        deg: -1.4,
        fontSize: 26,
        maxW: innerW,
      }, true);
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = beatAlpha * st2U;
      drawSticker(ctx, padX, 1590 + lerp(28, 0, st2U), secondLabel, {
        bg: PALETTE.vermilionHot,
        fg: "#f5f0e4",
        deg: 1.1,
        fontSize: 26,
        maxW: innerW,
      }, true);
      ctx.restore();
    } else {
      const tokFit = fitText(ctx, shownTotal, {
        family: "display",
        weight: 900,
        size: 218,
        color: PALETTE.ink,
        align: "left",
      }, innerW - off, 112);
      drawOffsetText(ctx, tokFit.text, padX, 246, tokFit.opts, PALETTE.vermilionHot, off, off);

      const voiceOpts = {
        family: "sans",
        weight: 700,
        size: 29,
        color: PALETTE.ink,
        align: "left",
      };
      const voiceLines = wrapLines(ctx, data.volume.voice, voiceOpts, innerW, 2);
      for (let i = 0; i < voiceLines.length; i += 1) {
        drawCenteredText(ctx, voiceLines[i], padX, 386 + i * 38, voiceOpts);
      }

      const st1U = easeOutCubic(subProgress(localT, 0.12, 0.42));
      const st2U = easeOutCubic(subProgress(localT, 0.2, 0.5));
      ctx.save();
      ctx.globalAlpha = beatAlpha * st1U;
      const m1 = drawSticker(ctx, padX, 526 + lerp(18, 0, st1U), outputLabel, {
        bg: PALETTE.ink,
        fg: PALETTE.bone,
        deg: -1.4,
        fontSize: 16,
        maxW: innerW * 0.52,
      }, false);
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = beatAlpha * st2U;
      drawSticker(ctx, padX + m1.width + 24, 528 + lerp(18, 0, st2U), secondLabel, {
        bg: PALETTE.vermilionHot,
        fg: "#f5f0e4",
        deg: 1.1,
        fontSize: 16,
        maxW: innerW - m1.width - 28,
      }, false);
      ctx.restore();
    }

    ctx.restore();
    drawStoryProgressBar(ctx, w, isStory, 0, localT, true, 1);
  }

  // ---------- Beat 2: Agents A-style Color Bands + Top Model ----------

  function collapseBandProviders(providers, maxBands) {
    if (providers.length <= maxBands) return providers;
    const head = providers.slice(0, maxBands - 1);
    const tail = providers.slice(maxBands - 1);
    const restShare = tail.reduce(function (sum, p) { return sum + p.share; }, 0);
    const CR = rendererHelpers();
    return head.concat([{
      id: "others",
      label: "+" + tail.length + " others",
      mark: { color: "#4d4e58" },
      share: restShare,
      shareText: CR.fmtPct(restShare),
    }]);
  }

  function drawBeatModelMix(ctx, w, h, isStory, data, localT, cache) {
    const mm = data.modelMix;
    const providers = mm.providers;
    const enter = easeOutCubic(subProgress(localT, 0, 0.24));
    const exit = subProgress(localT, 0.88, 1);
    const beatAlpha = 1 - easeInOutCubic(exit) * 0.85;

    // Multi-agent year (>=2 providers): Full-bleed A-style proportional horizontal color bands adapted to Press Ink!
    if (providers.length >= 2) {
      const bands = collapseBandProviders(providers, isStory ? 6 : 5);
      const padX = isStory ? 64 : 56;
      const headH = isStory ? 210 : 122;
      const footH = isStory ? 236 : 118;
      const bandsTop = headH;
      const bandsH = h - headH - footH;
      const dividerH = isStory ? 4 : 3;

      // Ink header background
      ctx.fillStyle = PALETTE.ink;
      ctx.fillRect(0, 0, w, h);

      ctx.save();
      ctx.globalAlpha = beatAlpha;

      // Header bar with rotated THE CREW sticker
      drawSticker(
        ctx,
        padX,
        isStory ? 104 : 54,
        "THE CREW · " + providers.length + " AGENTS",
        {
          bg: PALETTE.ink,
          fg: PALETTE.bone,
          border: PALETTE.bone,
          deg: -1.2,
          fontSize: isStory ? 22 : 14,
          maxW: w * 0.65,
        },
        isStory,
      );

      // Compute guaranteed legible heights proportional to share
      const minBandH = isStory ? 132 : 66;
      const totalDividers = Math.max(0, bands.length - 1) * dividerH;
      const usableH = Math.max(minBandH * bands.length, bandsH - totalDividers);
      const rawHeights = bands.map(function (b) { return Math.max(minBandH, usableH * b.share); });
      const sumRaw = rawHeights.reduce(function (s, v) { return s + v; }, 0);
      const scaleH = sumRaw > 0 ? (bandsH - totalDividers) / sumRaw : 1;

      let cursorY = bandsTop;
      const step = isStory ? 10 : 7;
      for (let i = 0; i < bands.length; i += 1) {
        const p = bands[i];
        const isLast = i === bands.length - 1;
        const bh = isLast ? Math.max(20, bandsTop + bandsH - cursorY) : Math.round(rawHeights[i] * scaleH);
        const tone = pressAgentTone(p.id, p.mark);
        const slideU = easeOutCubic(subProgress(localT, 0.04 + i * 0.06, 0.34 + i * 0.06));
        const slideX = lerp(isStory ? -80 : -56, 0, slideU);

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, cursorY, w, bh);
        ctx.clip();

        ctx.fillStyle = tone.bg;
        ctx.fillRect(0, cursorY, w, bh);

        const pat = getHalftonePattern(ctx, tone.fg, step, cache);
        if (pat) {
          ctx.save();
          ctx.globalAlpha = beatAlpha * 0.08;
          ctx.fillStyle = pat;
          ctx.fillRect(0, cursorY, w, bh);
          ctx.restore();
        }

        ctx.globalAlpha = beatAlpha * slideU;
        const nameSize = Math.min(isStory ? 104 : 62, Math.max(isStory ? 54 : 36, Math.round(bh * 0.52)));
        const nameFit = fitText(ctx, String(p.label).toUpperCase(), {
          family: "display",
          weight: 900,
          size: nameSize,
          color: tone.fg,
          align: "left",
        }, w - padX * 2 - (isStory ? 180 : 120), isStory ? 40 : 28);
        drawOffsetText(
          ctx,
          nameFit.text,
          padX + slideX,
          cursorY + bh / 2 + (isStory ? 4 : 2),
          nameFit.opts,
          "rgba(20, 20, 23, 0.24)",
          isStory ? 4 : 2.5,
          isStory ? 4 : 2.5,
        );

        // Percentage pill on the right
        const pctOpts = {
          family: "mono",
          weight: 700,
          size: isStory ? 30 : 18,
          color: tone.fg,
        };
        const pctW = measureW(ctx, p.shareText, pctOpts) + (isStory ? 34 : 22);
        const pctH = isStory ? 54 : 34;
        const pctX = w - padX - pctW + slideX * 0.4;
        const pctY = cursorY + (bh - pctH) / 2;
        fillRoundRect(
          ctx,
          pctX,
          pctY,
          pctW,
          pctH,
          isStory ? 10 : 6,
          tone.dark ? "rgba(245, 240, 230, 0.18)" : "rgba(20, 20, 23, 0.16)",
        );
        drawCenteredText(ctx, p.shareText, pctX + pctW / 2, pctY + pctH / 2 + 1, pctOpts);
        ctx.restore();

        cursorY += bh;
        if (!isLast) {
          ctx.fillStyle = PALETTE.ink;
          ctx.fillRect(0, cursorY, w, dividerH);
          cursorY += dividerH;
        }
      }

      // Archival bone footer bar highlighting #1 Model + share
      const footY = h - footH;
      ctx.fillStyle = PALETTE.bone;
      ctx.fillRect(0, footY, w, footH);
      const footPat = getHalftonePattern(ctx, PALETTE.ink, step, cache);
      if (footPat) {
        ctx.save();
        ctx.globalAlpha = beatAlpha * 0.08;
        ctx.fillStyle = footPat;
        ctx.fillRect(0, footY, w, footH);
        ctx.restore();
      }
      ctx.fillStyle = PALETTE.ink;
      ctx.fillRect(0, footY, w, dividerH);

      const footInnerW = w - padX * 2;
      if (isStory) {
        drawCenteredText(ctx, "#1 MODEL OF THE YEAR", padX, footY + 62, {
          family: "mono",
          weight: 700,
          size: 22,
          spacing: 2.2,
          color: PALETTE.vermilionHot,
          align: "left",
        });
        const modFit = fitText(ctx, String(mm.headline).toUpperCase() + " · " + mm.shareText, {
          family: "display",
          weight: 900,
          size: 74,
          color: PALETTE.ink,
          align: "left",
        }, footInnerW, 38);
        drawCenteredText(ctx, modFit.text, padX, footY + 132, modFit.opts);
        const voiceFit = fitText(ctx, mm.voice, {
          family: "sans",
          weight: 700,
          size: 28,
          color: PALETTE.ink,
          align: "left",
        }, footInnerW, 18);
        drawCenteredText(ctx, voiceFit.text, padX, footY + 194, voiceFit.opts);
      } else {
        drawCenteredText(ctx, "#1 MODEL · " + mm.shareText + " SHARE", padX, footY + 34, {
          family: "mono",
          weight: 700,
          size: 13,
          spacing: 1.8,
          color: PALETTE.vermilionHot,
          align: "left",
        });
        const modFit = fitText(ctx, String(mm.headline).toUpperCase(), {
          family: "display",
          weight: 900,
          size: 52,
          color: PALETTE.ink,
          align: "left",
        }, footInnerW * 0.56, 30);
        drawCenteredText(ctx, modFit.text, padX, footY + 78, modFit.opts);
        const voiceFit = fitText(ctx, mm.voice, {
          family: "sans",
          weight: 700,
          size: 19,
          color: PALETTE.ink,
          align: "right",
        }, footInnerW * 0.42, 13);
        drawCenteredText(ctx, voiceFit.text, w - padX, footY + 78, voiceFit.opts);
      }

      ctx.restore();
      drawStoryProgressBar(ctx, w, isStory, 1, localT, false, 1);
      return;
    }

    // Single-agent year (<2 providers): Muted vermilion #b84532 Top Model Press Ink poster
    const padX = isStory ? 64 : 60;
    const innerW = w - padX * 2;
    drawPaperStock(ctx, w, h, PALETTE.vermilion, PALETTE.boneLight, isStory, cache);

    ctx.save();
    ctx.globalAlpha = beatAlpha;
    ctx.translate(0, lerp(isStory ? 30 : 18, 0, enter));

    drawTickerBar(
      ctx,
      padX,
      isStory ? 110 : 54,
      innerW,
      "MODEL OF THE YEAR",
      mm.shareText + " SHARE",
      PALETTE.boneLight,
      isStory,
    );

    const off = isStory ? 9 : 6;
    if (isStory) {
      const head = fitWrappedDisplay(ctx, mm.headline, {
        family: "display",
        weight: 900,
        size: 184,
        color: PALETTE.boneLight,
        align: "left",
      }, innerW - off, 2, 76);
      const lineH = head.opts.size * 0.88;
      for (let i = 0; i < head.lines.length; i += 1) {
        drawOffsetText(ctx, head.lines[i], padX, 720 + i * lineH, head.opts, PALETTE.ink, off, off);
      }
      const voiceOpts = { family: "sans", weight: 700, size: 44, color: PALETTE.boneLight, align: "left" };
      const vLines = wrapLines(ctx, mm.voice, voiceOpts, innerW, 2);
      const vBase = 720 + head.lines.length * lineH + 54;
      for (let i = 0; i < vLines.length; i += 1) {
        const fitted = fitText(ctx, vLines[i], voiceOpts, innerW, 24);
        drawCenteredText(ctx, fitted.text, padX, vBase + i * 56, fitted.opts);
      }
      if (providers[0]) {
        drawSticker(ctx, padX, 1540, providers[0].label + " · 100%", {
          bg: PALETTE.ink,
          fg: PALETTE.boneLight,
          deg: -1.4,
          fontSize: 26,
          maxW: innerW,
        }, true);
      }
    } else {
      const head = fitWrappedDisplay(ctx, mm.headline, {
        family: "display",
        weight: 900,
        size: 136,
        color: PALETTE.boneLight,
        align: "left",
      }, innerW - off, 2, 58);
      const lineH = head.opts.size * 0.88;
      for (let i = 0; i < head.lines.length; i += 1) {
        drawOffsetText(ctx, head.lines[i], padX, 232 + i * lineH, head.opts, PALETTE.ink, off, off);
      }
      const voiceFit = fitText(ctx, mm.voice, {
        family: "sans",
        weight: 700,
        size: 27,
        color: PALETTE.boneLight,
        align: "left",
      }, innerW, 15);
      drawCenteredText(ctx, voiceFit.text, padX, 232 + head.lines.length * lineH + 34, voiceFit.opts);
      if (providers[0]) {
        drawSticker(ctx, padX, 526, providers[0].label + " · 100%", {
          bg: PALETTE.ink,
          fg: PALETTE.boneLight,
          deg: -1.4,
          fontSize: 16,
          maxW: innerW,
        }, false);
      }
    }

    ctx.restore();
    drawStoryProgressBar(ctx, w, isStory, 1, localT, false, 1);
  }

  // ---------- Beat 3: Standout (Prussian Slate) or Peak Hour (Charcoal-Navy) ----------

  function formatAnimatedStandoutHero(standout, u) {
    const CR = rendererHelpers();
    const val = standout.noteValue;
    if (!(val > 0)) return standout.hero;
    const cur = val * u;
    switch (standout.noteId) {
      case "subscription-roi":
        return CR.fmtMultiple(Math.max(0.1, cur));
      case "peak-vs-typical": {
        const rounded = cur >= 10 ? Math.round(cur) : Math.round(cur * 10) / 10;
        return String(Math.max(0.1, rounded)) + "×";
      }
      case "model-loyalty":
        return Math.floor(cur) + "%";
      case "multi-agent-days":
      case "concentration":
      case "model-hopper":
        return CR.fmtCount(Math.max(1, Math.round(cur)));
      default:
        return standout.hero;
    }
  }

  function getEmblemCanvas(persona, year, cache) {
    const CR = rendererHelpers();
    if (cache && cache.emblemCanvas) return cache.emblemCanvas;
    const c = createCanvas(360, 360);
    try {
      CR.renderPersonaEmblem(c, persona, year);
    } catch (_err) {
      // Fallback gracefully if emblem rendering fails in a mocked canvas.
    }
    if (cache) cache.emblemCanvas = c;
    return c;
  }

  function drawStandoutVisualMark(ctx, standout, x, y, w, h, animU, isStory) {
    const CR = rendererHelpers();

    // Case 1: Ink-framed Subscription ROI comparison bars (only present when !hideUsd)
    if (standout.roi) {
      const paid = CR.num(standout.roi.paidUsd);
      const api = CR.num(standout.roi.apiValueUsd);
      const maxVal = Math.max(paid, api, 1);
      const rows = [
        { label: "PAID FOR PLANS", amount: CR.fmtUsd(paid) || "$0", pct: paid / maxVal, color: PALETTE.boneLight },
        { label: "API LIST VALUE", amount: CR.fmtUsd(api) || "$0", pct: api / maxVal, color: PALETTE.gold },
      ];
      const rad = isStory ? 16 : 12;
      const off = isStory ? 8 : 5;
      fillRoundRect(ctx, x + off, y + off, w, h, rad, PALETTE.ink);
      fillRoundRect(ctx, x, y, w, h, rad, PALETTE.navy);
      strokeRoundRect(ctx, x, y, w, h, rad, PALETTE.ink, isStory ? 4 : 3);
      const padX = isStory ? 34 : 24;
      const padY = isStory ? 34 : 20;
      const innerW = w - padX * 2;
      const rowStep = (h - padY * 2) / 2;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        const ry = y + padY + i * rowStep;
        drawCenteredText(ctx, r.label, x + padX, ry + (isStory ? 18 : 10), {
          family: "mono",
          weight: 700,
          size: isStory ? 20 : 12,
          spacing: isStory ? 2.0 : 1.4,
          color: "#c8c2b4",
          align: "left",
        });
        drawCenteredText(ctx, r.amount, x + w - padX, ry + (isStory ? 18 : 10), {
          family: "mono",
          weight: 700,
          size: isStory ? 24 : 15,
          color: i === 1 ? PALETTE.gold : PALETTE.boneLight,
          align: "right",
        });
        const trackY = ry + (isStory ? 50 : 28);
        const trackH = isStory ? 24 : 15;
        fillRoundRect(ctx, x + padX, trackY, innerW, trackH, 4, "rgba(242, 236, 224, 0.14)");
        strokeRoundRect(ctx, x + padX, trackY, innerW, trackH, 4, PALETTE.ink, 2);
        const fw = Math.max(trackH, innerW * Math.max(0.04, r.pct * animU));
        fillRoundRect(ctx, x + padX, trackY, fw, trackH, 4, r.color);
      }
      return true;
    }

    // Case 2: Model loyalty press gauge bar
    if (standout.noteId === "model-loyalty") {
      const share = clamp01(standout.noteValue / 100);
      const trackH = isStory ? 44 : 28;
      const ty = y + (h - trackH) / 2;
      const off = isStory ? 6 : 4;
      fillRoundRect(ctx, x + off, ty + off, w, trackH, 6, PALETTE.ink);
      fillRoundRect(ctx, x, ty, w, trackH, 6, PALETTE.navy);
      const fw = Math.max(trackH, w * Math.max(0.05, share * animU));
      fillRoundRect(ctx, x, ty, fw, trackH, 6, PALETTE.gold);
      strokeRoundRect(ctx, x, ty, w, trackH, 6, PALETTE.ink, isStory ? 3 : 2);
      return true;
    }

    // Case 3: Peak-vs-typical honest 2-bar ratio comparison (1× vs peak×)
    if (standout.noteId === "peak-vs-typical" && standout.noteValue > 1) {
      const ratio = standout.noteValue;
      const rows = [
        { label: "TYPICAL DAY", amount: "1×", pct: 1 / ratio, color: PALETTE.boneLight },
        { label: "PEAK DAY", amount: standout.hero || (String(Math.round(ratio * 10) / 10) + "×"), pct: 1, color: PALETTE.gold },
      ];
      const rad = isStory ? 16 : 12;
      const off = isStory ? 8 : 5;
      fillRoundRect(ctx, x + off, y + off, w, h, rad, PALETTE.ink);
      fillRoundRect(ctx, x, y, w, h, rad, PALETTE.navy);
      strokeRoundRect(ctx, x, y, w, h, rad, PALETTE.ink, isStory ? 4 : 3);
      const padX = isStory ? 34 : 24;
      const padY = isStory ? 34 : 20;
      const innerW = w - padX * 2;
      const rowStep = (h - padY * 2) / 2;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        const ry = y + padY + i * rowStep;
        drawCenteredText(ctx, r.label, x + padX, ry + (isStory ? 18 : 10), {
          family: "mono",
          weight: 700,
          size: isStory ? 20 : 12,
          spacing: isStory ? 2.0 : 1.4,
          color: "#c8c2b4",
          align: "left",
        });
        drawCenteredText(ctx, r.amount, x + w - padX, ry + (isStory ? 18 : 10), {
          family: "mono",
          weight: 700,
          size: isStory ? 24 : 15,
          color: i === 1 ? PALETTE.gold : PALETTE.boneLight,
          align: "right",
        });
        const trackY = ry + (isStory ? 50 : 28);
        const trackH = isStory ? 24 : 15;
        fillRoundRect(ctx, x + padX, trackY, innerW, trackH, 4, "rgba(242, 236, 224, 0.14)");
        strokeRoundRect(ctx, x + padX, trackY, innerW, trackH, 4, PALETTE.ink, 2);
        const fw = Math.max(trackH, innerW * Math.max(0.06, r.pct * animU));
        fillRoundRect(ctx, x + padX, trackY, fw, trackH, 4, r.color);
      }
      return true;
    }

    // Count-based standouts have no secondary bar distribution to fabricate.
    return false;
  }

  function drawBeatPeakHour(ctx, w, h, isStory, data, localT, cache) {
    const t = data.time;
    const enter = easeOutCubic(subProgress(localT, 0, 0.24));
    const exit = subProgress(localT, 0.88, 1);
    const beatAlpha = 1 - easeInOutCubic(exit) * 0.85;
    const padX = isStory ? 64 : 60;
    const innerW = w - padX * 2;

    drawPaperStock(ctx, w, h, PALETTE.navy, PALETTE.text, isStory, cache);

    ctx.save();
    ctx.globalAlpha = beatAlpha;
    ctx.translate(0, lerp(isStory ? 30 : 18, 0, enter));

    drawSticker(ctx, padX, isStory ? 114 : 56, String(t.answerLabel || "PEAK").toUpperCase() + " PEAK", {
      bg: PALETTE.gold,
      fg: PALETTE.ink,
      deg: -1.6,
      fontSize: isStory ? 24 : 15,
      maxW: innerW,
    }, isStory);

    const off = isStory ? 10 : 6;
    if (isStory) {
      drawOffsetText(ctx, t.peakHourText, padX, 700, {
        family: "display",
        weight: 900,
        size: 310,
        color: PALETTE.gold,
        align: "left",
      }, PALETTE.rust, off, off);

      const vOpts = { family: "sans", weight: 700, size: 46, color: PALETTE.text, align: "left" };
      const vLines = wrapLines(ctx, t.voice, vOpts, innerW, 2);
      for (let i = 0; i < vLines.length; i += 1) {
        drawCenteredText(ctx, vLines[i], padX, 920 + i * 58, vOpts);
      }
    } else {
      drawOffsetText(ctx, t.peakHourText, padX, 232, {
        family: "display",
        weight: 900,
        size: 204,
        color: PALETTE.gold,
        align: "left",
      }, PALETTE.rust, off, off);

      drawCenteredText(ctx, t.voice, padX, 368, {
        family: "sans",
        weight: 700,
        size: 28,
        color: PALETTE.text,
        align: "left",
      });
    }

    // Animated 24-hour wave bars (only when real hourly counts exist)
    const counts = t.hourlyCounts;
    const maxCount = counts ? counts.reduce(function (m, v) { return Math.max(m, Number(v) || 0); }, 0) : 0;
    const band = typeof WrappedFlow !== "undefined" && typeof WrappedFlow.timeBand === "function"
      ? WrappedFlow.timeBand(t.answer)
      : null;

    if (counts && maxCount > 0) {
      const barGap = isStory ? 8 : 6;
      const barW = (innerW - barGap * 23) / 24;
      const chartBottom = isStory ? 1740 : 604;
      const chartH = isStory ? 340 : 158;

      for (let hour = 0; hour < 24; hour += 1) {
        const inBand = band && band.hours.indexOf(hour) !== -1;
        let ratio = Math.max(0.1, (Number(counts[hour]) || 0) / maxCount);
        if (hour === t.peakHour) ratio = Math.max(ratio, 0.96);
        const barU = easeOutCubic(subProgress(localT, 0.08 + hour * 0.014, 0.42 + hour * 0.014));
        const bh = Math.max(isStory ? 14 : 8, chartH * ratio * barU);
        const bx = padX + hour * (barW + barGap);
        const by = chartBottom - bh;
        const color = hour === t.peakHour ? PALETTE.gold : inBand ? PALETTE.rustBand : PALETTE.dimBar;
        fillRoundRect(ctx, bx, by, barW, bh, 3, color);
      }

      // Axis ticks
      ctx.fillStyle = "rgba(239, 233, 220, 0.22)";
      ctx.fillRect(padX, chartBottom + (isStory ? 10 : 6), innerW, isStory ? 2 : 1.5);
      const ticks = ["00:00", "06:00", "12:00", "18:00", "23:00"];
      for (let i = 0; i < ticks.length; i += 1) {
        const tx = padX + (innerW * i) / (ticks.length - 1);
        drawCenteredText(ctx, ticks[i], tx, chartBottom + (isStory ? 36 : 24), {
          family: "mono",
          weight: 500,
          size: isStory ? 20 : 12,
          color: "rgba(239, 233, 220, 0.64)",
          align: i === 0 ? "left" : i === ticks.length - 1 ? "right" : "center",
        });
      }
    } else if (band && band.range) {
      drawSticker(ctx, padX, isStory ? 1520 : 520, String(t.answerLabel || "PEAK").toUpperCase() + " WINDOW · " + band.range, {
        bg: PALETTE.vermilionHot,
        fg: PALETTE.boneLight,
        deg: 1.1,
        fontSize: isStory ? 26 : 16,
        maxW: innerW,
      }, isStory);
    }

    ctx.restore();
    drawStoryProgressBar(ctx, w, isStory, 2, localT, false, 1);
  }

  function drawBeatStandout(ctx, w, h, isStory, data, localT, cache) {
    if (!data.standout && data.time) {
      drawBeatPeakHour(ctx, w, h, isStory, data, localT, cache);
      return;
    }

    const enter = easeOutCubic(subProgress(localT, 0, 0.24));
    const exit = subProgress(localT, 0.88, 1);
    const beatAlpha = 1 - easeInOutCubic(exit) * 0.85;
    const countU = easeOutExpo(subProgress(localT, 0.06, 0.7));
    const markU = easeOutCubic(subProgress(localT, 0.16, 0.78));
    const padX = isStory ? 64 : 60;
    const innerW = w - padX * 2;

    if (data.standout) {
      const st = data.standout;
      const heroStr = formatAnimatedStandoutHero(st, countU);

      drawPaperStock(ctx, w, h, PALETTE.prussian, "#f2ece0", isStory, cache);

      ctx.save();
      ctx.globalAlpha = beatAlpha;
      ctx.translate(0, lerp(isStory ? 30 : 18, 0, enter));

      drawTickerBar(ctx, padX, isStory ? 110 : 54, innerW, st.kicker || "STANDOUT", "STANDOUT", "#f2ece0", isStory);

      const off = isStory ? 10 : 6;
      if (isStory) {
        const heroFit = fitText(ctx, heroStr, {
          family: "display",
          weight: 900,
          size: 310,
          color: PALETTE.gold,
          align: "left",
        }, innerW - off, 140);
        drawOffsetText(ctx, heroFit.text, padX, 520, heroFit.opts, PALETTE.ink, off, off);

        if (st.unit) {
          drawCenteredText(ctx, st.unit.toUpperCase(), padX, 706, {
            family: "mono",
            weight: 700,
            size: 26,
            spacing: 3.2,
            color: "#f2ece0",
            align: "left",
          });
        }

        if (st.line) {
          const lineOpts = { family: "sans", weight: 700, size: 40, color: "#f2ece0", align: "left" };
          const lLines = wrapLines(ctx, st.line, lineOpts, innerW, 2);
          for (let i = 0; i < lLines.length; i += 1) {
            drawCenteredText(ctx, lLines[i], padX, 800 + i * 52, lineOpts);
          }
        }

        drawStandoutVisualMark(ctx, st, padX, 1020, innerW, 310, markU, true);

        // Press Ink Persona badge at bottom
        const teaseU = easeOutBack(subProgress(localT, 0.42, 0.78));
        if (teaseU > 0.01) {
          const emb = getEmblemCanvas(data.persona, data.year, cache);
          const boxS = 140 * clamp01(teaseU);
          ctx.save();
          ctx.globalAlpha = beatAlpha * clamp01(teaseU);
          const bx = padX;
          const by = 1520;
          fillRoundRect(ctx, bx + 8, by + 8, boxS + 16, boxS + 16, 18, PALETTE.vermilionHot);
          fillRoundRect(ctx, bx, by, boxS + 16, boxS + 16, 18, PALETTE.navy);
          strokeRoundRect(ctx, bx, by, boxS + 16, boxS + 16, 18, PALETTE.ink, 4);
          ctx.drawImage(emb, bx + 8, by + 8, boxS, boxS);
          const teaseFit = fitText(ctx, String(data.persona.title).toUpperCase(), {
            family: "display",
            weight: 900,
            size: 76,
            color: "#f2ece0",
            align: "left",
          }, innerW - boxS - 48, 42);
          drawOffsetText(ctx, teaseFit.text, bx + boxS + 44, by + boxS / 2 + 8, teaseFit.opts, PALETTE.ink, 5, 5);
          ctx.restore();
        }
      } else {
        const heroFit = fitText(ctx, heroStr, {
          family: "display",
          weight: 900,
          size: 204,
          color: PALETTE.gold,
          align: "left",
        }, innerW - off, 104);
        drawOffsetText(ctx, heroFit.text, padX, 224, heroFit.opts, PALETTE.ink, off, off);

        if (st.unit) {
          drawCenteredText(ctx, st.unit.toUpperCase(), padX, 342, {
            family: "mono",
            weight: 700,
            size: 16,
            spacing: 2.4,
            color: "#f2ece0",
            align: "left",
          });
        }
        if (st.line) {
          const lineFit = fitText(ctx, st.line, {
            family: "sans",
            weight: 700,
            size: 23,
            color: "#f2ece0",
            align: "left",
          }, innerW, 15);
          drawCenteredText(ctx, lineFit.text, padX, 388, lineFit.opts);
        }

        const drewMark = drawStandoutVisualMark(ctx, st, padX, 434, innerW, 174, markU, false);
        if (!drewMark) {
          const teaseU = easeOutBack(subProgress(localT, 0.34, 0.72));
          if (teaseU > 0.01) {
            const emb = getEmblemCanvas(data.persona, data.year, cache);
            const boxS = 104 * clamp01(teaseU);
            ctx.save();
            ctx.globalAlpha = beatAlpha * clamp01(teaseU);
            const bx = padX;
            const by = 468;
            fillRoundRect(ctx, bx + 6, by + 6, boxS + 14, boxS + 14, 14, PALETTE.vermilionHot);
            fillRoundRect(ctx, bx, by, boxS + 14, boxS + 14, 14, PALETTE.navy);
            strokeRoundRect(ctx, bx, by, boxS + 14, boxS + 14, 14, PALETTE.ink, 3);
            ctx.drawImage(emb, bx + 7, by + 7, boxS, boxS);
            const teaseFit = fitText(ctx, String(data.persona.title).toUpperCase(), {
              family: "display",
              weight: 900,
              size: 62,
              color: "#f2ece0",
              align: "left",
            }, innerW - boxS - 44, 34);
            drawOffsetText(ctx, teaseFit.text, bx + boxS + 36, by + boxS / 2 + 6, teaseFit.opts, PALETTE.ink, 4, 4);
            ctx.restore();
          }
        }
      }

      ctx.restore();
      drawStoryProgressBar(ctx, w, isStory, 2, localT, false, 1);
      return;
    }

    // Persona Press Ink bone stock fallback if neither standout nor peak hour exists
    drawPaperStock(ctx, w, h, PALETTE.bone, PALETTE.ink, isStory, cache);
    ctx.save();
    ctx.globalAlpha = beatAlpha;
    drawTickerBar(ctx, padX, isStory ? 110 : 54, innerW, data.year + " PERSONA", "ARCHETYPE", PALETTE.ink, isStory);
    const popU = easeOutBack(subProgress(localT, 0.04, 0.45));
    const emb = getEmblemCanvas(data.persona, data.year, cache);
    const size = (isStory ? 260 : 156) * Math.max(0.01, clamp01(popU));
    const bx = padX;
    const by = isStory ? 440 : 152;
    const off = isStory ? 10 : 6;
    fillRoundRect(ctx, bx + off, by + off, size + 20, size + 20, 18, PALETTE.vermilionHot);
    fillRoundRect(ctx, bx, by, size + 20, size + 20, 18, PALETTE.navy);
    strokeRoundRect(ctx, bx, by, size + 20, size + 20, 18, PALETTE.ink, 4);
    ctx.drawImage(emb, bx + 10, by + 10, size, size);

    const title = fitWrappedDisplay(ctx, data.persona.title, {
      family: "display",
      weight: 900,
      size: isStory ? 168 : 112,
      color: PALETTE.ink,
      align: "left",
    }, innerW - off, 2, isStory ? 72 : 52);
    const titleY = isStory ? 840 : 390;
    for (let i = 0; i < title.lines.length; i += 1) {
      drawOffsetText(ctx, title.lines[i], padX, titleY + i * (title.opts.size * 0.88), title.opts, PALETTE.gold, off, off);
    }
    ctx.restore();
    drawStoryProgressBar(ctx, w, isStory, 2, localT, true, 1);
  }

  // ---------- Beat 4: Final Card Reveal & Hold ----------

  function ensureFinalCardCanvas(data, cache) {
    const CR = rendererHelpers();
    const f = CR.FORMATS[data.resolved.format];
    if (cache && cache.finalCardCanvas) return cache.finalCardCanvas;
    const cardCanvas = createCanvas(f.width, f.height);
    CR.renderCard(cardCanvas, data.card, data.resolved.view, data.resolved.format, data.resolved.theme);
    if (cache) cache.finalCardCanvas = cardCanvas;
    return cardCanvas;
  }

  function drawCropMarks(ctx, w, h, isStory, alpha) {
    if (alpha <= 0.01) return;
    const m = isStory ? 38 : 22;
    const len = isStory ? 28 : 18;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = PALETTE.gold;
    ctx.lineWidth = isStory ? 3 : 2;
    ctx.beginPath();
    // Top-left
    ctx.moveTo(m, m + len); ctx.lineTo(m, m); ctx.lineTo(m + len, m);
    // Top-right
    ctx.moveTo(w - m - len, m); ctx.lineTo(w - m, m); ctx.lineTo(w - m, m + len);
    // Bottom-left
    ctx.moveTo(m, h - m - len); ctx.lineTo(m, h - m); ctx.lineTo(m + len, h - m);
    // Bottom-right
    ctx.moveTo(w - m - len, h - m); ctx.lineTo(w - m, h - m); ctx.lineTo(w - m, h - m - len);
    ctx.stroke();
    ctx.restore();
  }

  function drawBeatReveal(ctx, canvas, w, h, isStory, data, timeMs, cache) {
    const CR = rendererHelpers();
    const revealStart = BEAT_TIMINGS.reveal.start;
    const transitionEnd = BEAT_TIMINGS.reveal.transitionEnd;

    // Hold phase (and exact final frame): pixel-identical to static PNG export!
    if (timeMs >= transitionEnd) {
      if (cache && cache.finalCardCanvas && cache.finalCardCanvas.width === w && cache.finalCardCanvas.height === h) {
        ctx.globalAlpha = 1;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(cache.finalCardCanvas, 0, 0);
      } else {
        CR.renderCard(canvas, data.card, data.resolved.view, data.resolved.format, data.resolved.theme);
      }
      return;
    }

    const u = subProgress(timeMs, revealStart, transitionEnd);
    const eased = easeOutCubic(u);
    const cardCanvas = ensureFinalCardCanvas(data, cache);

    // Warm archival charcoal #141417 framing + subtle halftone + print registration crop marks
    drawPaperStock(ctx, w, h, PALETTE.ink, PALETTE.bone, isStory, cache);
    drawCropMarks(ctx, w, h, isStory, (1 - eased) * 0.85);

    const scale = lerp(0.90, 1.0, eased);
    const offsetY = lerp(isStory ? 38 : 22, 0, eased);
    ctx.save();
    ctx.globalAlpha = clamp01(u * 1.85);
    ctx.translate(w / 2, h / 2 + offsetY);
    ctx.scale(scale, scale);
    ctx.drawImage(cardCanvas, -w / 2, -h / 2, w, h);

    // Crisp gold print registration border that dissolves cleanly as card locks flush
    const ringAlpha = (1 - eased) * 0.72;
    if (ringAlpha > 0.01) {
      strokeRoundRect(ctx, -w / 2 + 2, -h / 2 + 2, w - 4, h - 4, 8, hexToRgba(PALETTE.gold, ringAlpha), isStory ? 6 : 4);
    }
    ctx.restore();

    // Gold corner stamp during reveal snap
    const stampAlpha = Math.max(0, 1 - u * 1.9);
    if (stampAlpha > 0.02) {
      ctx.save();
      ctx.globalAlpha = stampAlpha;
      drawSticker(ctx, isStory ? 56 : 36, h - (isStory ? 112 : 68), data.year + " EDITION", {
        bg: PALETTE.gold,
        fg: PALETTE.ink,
        deg: -1.4,
        fontSize: isStory ? 20 : 12,
      }, isStory);
      ctx.restore();
    }

    // Fade out story progress bar smoothly during reveal entry
    const barAlpha = Math.max(0, 1 - u * 2.2);
    drawStoryProgressBar(ctx, w, isStory, 3, u, false, barAlpha);
  }

  // ---------- Deterministic Frame Renderer ----------

  /**
   * Renders any timestamp deterministically onto `canvas`.
   * `progressOrTimeMs`: normalized progress in [0, 1] (<= 1), or time in ms in (1, durationMs].
   * At progress === 1 (or timeMs >= durationMs), draws the exact static card frame.
   */
  function renderReelFrame(canvas, state, progressOrTimeMs, options) {
    const CR = rendererHelpers();
    const opts = options || {};
    const durationMs = typeof opts.durationMs === "number" && opts.durationMs > 0 ? opts.durationMs : DURATION_MS;
    const data = opts._data || buildReelData(state);
    const cache = opts._cache || null;
    const format = data.resolved.format;
    const f = CR.FORMATS[format];
    const isStory = format === "story";

    if (canvas.width !== f.width || canvas.height !== f.height) {
      canvas.width = f.width;
      canvas.height = f.height;
    }

    const raw = typeof progressOrTimeMs === "number" && Number.isFinite(progressOrTimeMs) ? progressOrTimeMs : 0;
    const timeMs = raw <= 1 ? clamp01(raw) * durationMs : Math.max(0, Math.min(durationMs, raw));

    // Exact static card on final frame (and hold phase)
    if (timeMs >= BEAT_TIMINGS.reveal.transitionEnd) {
      const ctx = canvas.getContext("2d");
      drawBeatReveal(ctx, canvas, f.width, f.height, isStory, data, timeMs, cache);
      return;
    }

    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;

    if (timeMs < BEAT_TIMINGS.volume.end) {
      const localT = subProgress(timeMs, BEAT_TIMINGS.volume.start, BEAT_TIMINGS.volume.end);
      drawBeatVolume(ctx, f.width, f.height, isStory, data, localT, cache);
    } else if (timeMs < BEAT_TIMINGS.modelMix.end) {
      const localT = subProgress(timeMs, BEAT_TIMINGS.modelMix.start, BEAT_TIMINGS.modelMix.end);
      drawBeatModelMix(ctx, f.width, f.height, isStory, data, localT, cache);
    } else if (timeMs < BEAT_TIMINGS.standout.end) {
      const localT = subProgress(timeMs, BEAT_TIMINGS.standout.start, BEAT_TIMINGS.standout.end);
      drawBeatStandout(ctx, f.width, f.height, isStory, data, localT, cache);
    } else {
      drawBeatReveal(ctx, canvas, f.width, f.height, isStory, data, timeMs, cache);
    }
    ctx.restore();
  }

  // ---------- Pure-JS ISO-BMFF (MP4) Single-Track AVC1 Muxer ----------

  function concatUint8(arrays) {
    let total = 0;
    for (let i = 0; i < arrays.length; i += 1) total += arrays[i].byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < arrays.length; i += 1) {
      out.set(arrays[i], offset);
      offset += arrays[i].byteLength;
    }
    return out;
  }

  function asciiBytes(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i += 1) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }

  function u32be(v) {
    return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
  }

  function u16be(v) {
    return new Uint8Array([(v >>> 8) & 0xff, v & 0xff]);
  }

  function writeU32be(buf, offset, v) {
    buf[offset] = (v >>> 24) & 0xff;
    buf[offset + 1] = (v >>> 16) & 0xff;
    buf[offset + 2] = (v >>> 8) & 0xff;
    buf[offset + 3] = v & 0xff;
  }

  function box(type, parts) {
    const body = Array.isArray(parts) ? concatUint8(parts) : parts;
    const out = new Uint8Array(8 + body.byteLength);
    writeU32be(out, 0, out.byteLength);
    out.set(asciiBytes(type), 4);
    out.set(body, 8);
    return out;
  }

  function fullBox(type, version, flags, parts) {
    const header = new Uint8Array([
      version & 0xff,
      (flags >>> 16) & 0xff,
      (flags >>> 8) & 0xff,
      flags & 0xff,
    ]);
    const list = Array.isArray(parts) ? [header].concat(parts) : [header, parts];
    return box(type, list);
  }

  function isValidAvccSample(bytes) {
    if (!bytes || bytes.byteLength < 5) return false;
    let offset = 0;
    let count = 0;
    while (offset + 4 <= bytes.byteLength) {
      const len =
        ((bytes[offset] << 24) |
          (bytes[offset + 1] << 16) |
          (bytes[offset + 2] << 8) |
          bytes[offset + 3]) >>> 0;
      if (len === 0 || offset + 4 + len > bytes.byteLength) return false;
      offset += 4 + len;
      count += 1;
    }
    return offset === bytes.byteLength && count > 0;
  }

  function splitAnnexBNalus(bytes) {
    const nalus = [];
    const len = bytes.byteLength;
    let i = 0;
    let start = -1;
    while (i < len) {
      let scLen = 0;
      if (i + 3 < len && bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 0 && bytes[i + 3] === 1) {
        scLen = 4;
      } else if (i + 2 < len && bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) {
        scLen = 3;
      }
      if (scLen > 0) {
        if (start >= 0 && i > start) {
          nalus.push(bytes.subarray(start, i));
        }
        i += scLen;
        start = i;
      } else {
        i += 1;
      }
    }
    if (start >= 0 && start < len) {
      nalus.push(bytes.subarray(start, len));
    }
    return nalus;
  }

  function startsWithAnnexB(bytes) {
    if (!bytes || bytes.byteLength < 4) return false;
    if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 1) return true;
    if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1) return true;
    return false;
  }

  function buildAvcCFromSpsPps(spsList, ppsList) {
    if (!spsList || spsList.length === 0 || !ppsList || ppsList.length === 0) {
      throw new Error("Missing SPS/PPS to construct avcC box");
    }
    const sps0 = spsList[0];
    const profileIdc = sps0.byteLength > 1 ? sps0[1] : 0x42;
    const profileCompat = sps0.byteLength > 2 ? sps0[2] : 0xe0;
    const levelIdc = sps0.byteLength > 3 ? sps0[3] : 0x28;

    const parts = [
      new Uint8Array([1, profileIdc, profileCompat, levelIdc, 0xff, 0xe0 | (spsList.length & 0x1f)]),
    ];
    for (let i = 0; i < spsList.length; i += 1) {
      parts.push(u16be(spsList[i].byteLength), spsList[i]);
    }
    parts.push(new Uint8Array([ppsList.length & 0xff]));
    for (let i = 0; i < ppsList.length; i += 1) {
      parts.push(u16be(ppsList[i].byteLength), ppsList[i]);
    }
    // ISO/IEC 14496-15 extended profile fields for High/High10/High422/High444
    if (profileIdc === 100 || profileIdc === 110 || profileIdc === 122 || profileIdc === 244) {
      parts.push(new Uint8Array([0xfd, 0xf8, 0xf8, 0x00]));
    }
    return concatUint8(parts);
  }

  function normalizeSampleToAvcc(sampleBytes, spsList, ppsList, forceAnnexB) {
    const treatAsAnnexB = forceAnnexB || (startsWithAnnexB(sampleBytes) && !isValidAvccSample(sampleBytes));
    if (!treatAsAnnexB) {
      return sampleBytes;
    }
    const nalus = splitAnnexBNalus(sampleBytes);
    const outParts = [];
    for (let i = 0; i < nalus.length; i += 1) {
      const nalu = nalus[i];
      if (nalu.byteLength === 0) continue;
      const nalType = nalu[0] & 0x1f;
      if (nalType === 7) {
        if (spsList.length === 0) spsList.push(nalu);
        continue;
      }
      if (nalType === 8) {
        if (ppsList.length === 0) ppsList.push(nalu);
        continue;
      }
      outParts.push(u32be(nalu.byteLength), nalu);
    }
    if (outParts.length === 0) {
      // Fallback: keep all NALUs length-prefixed if sample only contained parameter sets.
      for (let i = 0; i < nalus.length; i += 1) {
        outParts.push(u32be(nalus[i].byteLength), nalus[i]);
      }
    }
    return concatUint8(outParts);
  }

  /**
   * Pure-JS ISO-BMFF (MP4) single-track H.264/AVC muxer (fast-start ftyp + moov + mdat).
   * `options`: { width, height, fps?, timescale?, avcC?, avcFormat?, samples: [{ data: Uint8Array, isKey: boolean, durationTicks?: number }] }
   */
  function muxMp4Avc(options) {
    const width = options.width;
    const height = options.height;
    const fps = options.fps || MP4_FPS;
    const timescale = options.timescale || TIMESCALE;
    const defaultDelta = Math.max(1, Math.round(timescale / fps));
    const rawSamples = Array.isArray(options.samples) ? options.samples : [];
    if (rawSamples.length === 0) {
      throw new Error("muxMp4Avc requires at least one encoded video sample");
    }

    const spsList = [];
    const ppsList = [];
    const forceAnnexB = options.avcFormat === "annexb";
    const samples = [];
    let totalDurationTicks = 0;
    const syncSampleNumbers = [];

    for (let i = 0; i < rawSamples.length; i += 1) {
      const s = rawSamples[i];
      const rawData = s.data instanceof Uint8Array ? s.data : new Uint8Array(s.data);
      const avccData = normalizeSampleToAvcc(rawData, spsList, ppsList, forceAnnexB);
      const delta = typeof s.durationTicks === "number" && s.durationTicks > 0
        ? Math.round(s.durationTicks)
        : defaultDelta;
      samples.push({ data: avccData, delta: delta });
      totalDurationTicks += delta;
      if (s.isKey || i === 0) {
        syncSampleNumbers.push(i + 1);
      }
    }

    let avcCBytes = null;
    if (options.avcC) {
      avcCBytes = options.avcC instanceof Uint8Array
        ? options.avcC
        : new Uint8Array(options.avcC);
    } else if (spsList.length > 0 && ppsList.length > 0) {
      avcCBytes = buildAvcCFromSpsPps(spsList, ppsList);
    } else {
      throw new Error("muxMp4Avc requires avcC decoder configuration or Annex-B SPS/PPS NALUs");
    }

    const ftyp = box("ftyp", [
      asciiBytes("isom"),
      u32be(0x00000200),
      asciiBytes("isom"),
      asciiBytes("iso2"),
      asciiBytes("avc1"),
      asciiBytes("mp41"),
    ]);

    const unityMatrix = concatUint8([
      u32be(0x00010000), u32be(0), u32be(0),
      u32be(0), u32be(0x00010000), u32be(0),
      u32be(0), u32be(0), u32be(0x40000000),
    ]);

    const mvhd = fullBox("mvhd", 0, 0, [
      u32be(0),
      u32be(0),
      u32be(timescale),
      u32be(totalDurationTicks),
      u32be(0x00010000),
      u16be(0x0100),
      new Uint8Array(10),
      unityMatrix,
      new Uint8Array(24),
      u32be(2),
    ]);

    const tkhd = fullBox("tkhd", 0, 0x000003, [
      u32be(0),
      u32be(0),
      u32be(1),
      u32be(0),
      u32be(totalDurationTicks),
      new Uint8Array(8),
      u16be(0),
      u16be(0),
      u16be(0),
      u16be(0),
      unityMatrix,
      u32be((width << 16) >>> 0),
      u32be((height << 16) >>> 0),
    ]);

    const mdhd = fullBox("mdhd", 0, 0, [
      u32be(0),
      u32be(0),
      u32be(timescale),
      u32be(totalDurationTicks),
      u16be(0x55c4),
      u16be(0),
    ]);

    const hdlr = fullBox("hdlr", 0, 0, [
      u32be(0),
      asciiBytes("vide"),
      new Uint8Array(12),
      asciiBytes("VideoHandler\0"),
    ]);

    const vmhd = fullBox("vmhd", 0, 1, [new Uint8Array(8)]);
    const urlBox = fullBox("url ", 0, 1, [new Uint8Array(0)]);
    const dref = fullBox("dref", 0, 0, [u32be(1), urlBox]);
    const dinf = box("dinf", [dref]);

    const avcCBox = box("avcC", [avcCBytes]);
    const paspBox = box("pasp", [u32be(1), u32be(1)]);
    const avc1 = box("avc1", [
      new Uint8Array(6),
      u16be(1),
      new Uint8Array(16),
      u16be(width),
      u16be(height),
      u32be(0x00480000),
      u32be(0x00480000),
      u32be(0),
      u16be(1),
      new Uint8Array(32),
      u16be(0x0018),
      u16be(0xffff),
      avcCBox,
      paspBox,
    ]);
    const stsd = fullBox("stsd", 0, 0, [u32be(1), avc1]);

    // Run-length encode stts entries
    const sttsRuns = [];
    for (let i = 0; i < samples.length; i += 1) {
      const d = samples[i].delta;
      if (sttsRuns.length > 0 && sttsRuns[sttsRuns.length - 1].delta === d) {
        sttsRuns[sttsRuns.length - 1].count += 1;
      } else {
        sttsRuns.push({ count: 1, delta: d });
      }
    }
    const sttsParts = [u32be(sttsRuns.length)];
    for (let i = 0; i < sttsRuns.length; i += 1) {
      sttsParts.push(u32be(sttsRuns[i].count), u32be(sttsRuns[i].delta));
    }
    const stts = fullBox("stts", 0, 0, sttsParts);

    const stssParts = [u32be(syncSampleNumbers.length)];
    for (let i = 0; i < syncSampleNumbers.length; i += 1) {
      stssParts.push(u32be(syncSampleNumbers[i]));
    }
    const stss = fullBox("stss", 0, 0, stssParts);

    const stsc = fullBox("stsc", 0, 0, [
      u32be(1),
      u32be(1),
      u32be(samples.length),
      u32be(1),
    ]);

    const stszBuf = new Uint8Array(8 + samples.length * 4);
    writeU32be(stszBuf, 0, 0);
    writeU32be(stszBuf, 4, samples.length);
    for (let i = 0; i < samples.length; i += 1) {
      writeU32be(stszBuf, 8 + i * 4, samples[i].data.byteLength);
    }
    const stsz = fullBox("stsz", 0, 0, [stszBuf]);

    const buildMoov = function (chunkOffset) {
      const stco = fullBox("stco", 0, 0, [u32be(1), u32be(chunkOffset)]);
      const stbl = box("stbl", [stsd, stts, stss, stsc, stsz, stco]);
      const minf = box("minf", [vmhd, dinf, stbl]);
      const mdia = box("mdia", [mdhd, hdlr, minf]);
      const trak = box("trak", [tkhd, mdia]);
      return box("moov", [mvhd, trak]);
    };

    const probeMoov = buildMoov(0);
    const mdatPayloadOffset = ftyp.byteLength + probeMoov.byteLength + 8;
    const moov = buildMoov(mdatPayloadOffset);

    let mdatPayloadBytes = 0;
    for (let i = 0; i < samples.length; i += 1) mdatPayloadBytes += samples[i].data.byteLength;
    const mdatHeader = new Uint8Array(8);
    writeU32be(mdatHeader, 0, 8 + mdatPayloadBytes);
    mdatHeader.set(asciiBytes("mdat"), 4);

    const out = new Uint8Array(ftyp.byteLength + moov.byteLength + 8 + mdatPayloadBytes);
    let pos = 0;
    out.set(ftyp, pos); pos += ftyp.byteLength;
    out.set(moov, pos); pos += moov.byteLength;
    out.set(mdatHeader, pos); pos += 8;
    for (let i = 0; i < samples.length; i += 1) {
      out.set(samples[i].data, pos);
      pos += samples[i].data.byteLength;
    }
    return out;
  }

  // ---------- WebCodecs H.264 Support & Encoding ----------

  const H264_CODEC_CANDIDATES = [
    "avc1.640028", // High Profile L4.0 (handles both 1200x676 and 1080x1920)
    "avc1.4D0028", // Main Profile L4.0
    "avc1.42E028", // Constrained Baseline L4.0
    "avc1.420028", // Baseline L4.0
    "avc1.64002A", // High Profile L4.2
    "avc1.42E01F", // Constrained Baseline L3.1
    "avc1.42001F", // Baseline L3.1
  ];

  function evenDim(n) {
    return n + (n % 2);
  }

  async function findSupportedH264Config(width, height, fps, preferSoftware) {
    if (typeof VideoEncoder !== "function" || typeof VideoFrame !== "function" || typeof VideoEncoder.isConfigSupported !== "function") {
      return null;
    }
    const encW = evenDim(width);
    const encH = evenDim(height);
    const bitrate = encW * encH > 1_200_000 ? 6_000_000 : 4_500_000;
    const avcFormats = ["avc", "annexb"];
    const accelModes = preferSoftware ? ["prefer-software"] : ["no-preference", "prefer-software"];

    for (let a = 0; a < accelModes.length; a += 1) {
      for (let f = 0; f < avcFormats.length; f += 1) {
        for (let i = 0; i < H264_CODEC_CANDIDATES.length; i += 1) {
          const config = {
            codec: H264_CODEC_CANDIDATES[i],
            width: encW,
            height: encH,
            bitrate: bitrate,
            framerate: fps,
            hardwareAcceleration: accelModes[a],
            avc: { format: avcFormats[f] },
          };
          try {
            const support = await VideoEncoder.isConfigSupported(config);
            if (support && support.supported) {
              return { config: config, avcFormat: avcFormats[f], width: encW, height: encH };
            }
          } catch (_err) {
            // Try next candidate
          }
        }
      }
    }
    return null;
  }

  async function supportsMp4WebCodecs(width, height) {
    const w = typeof width === "number" && width > 0 ? width : 1200;
    const h = typeof height === "number" && height > 0 ? height : 675;
    const found = await findSupportedH264Config(w, h, MP4_FPS, false);
    return found !== null;
  }

  async function encodeMp4Reel(data, options, preferSoftware) {
    const CR = rendererHelpers();
    const f = CR.FORMATS[data.resolved.format];
    const fps = (options && options.fps) || MP4_FPS;
    const durationMs = (options && options.durationMs) || DURATION_MS;
    const onProgress = options && typeof options.onProgress === "function" ? options.onProgress : null;
    const supported = await findSupportedH264Config(f.width, f.height, fps, Boolean(preferSoftware));
    if (!supported) return null;

    const totalFrames = Math.max(2, Math.round((durationMs / 1000) * fps));
    const frameDurationUs = Math.round(1_000_000 / fps);
    const frameTicks = Math.round(TIMESCALE / fps);

    const renderCanvas = createCanvas(f.width, f.height);
    const needsPad = supported.width !== f.width || supported.height !== f.height;
    const encCanvas = needsPad ? createCanvas(supported.width, supported.height) : renderCanvas;
    const encCtx = needsPad ? encCanvas.getContext("2d") : null;
    const cache = {};

    const samples = [];
    let avcC = null;
    let encodeError = null;

    const encoder = new VideoEncoder({
      output: function (chunk, metadata) {
        if (metadata && metadata.decoderConfig && metadata.decoderConfig.description && !avcC) {
          const desc = metadata.decoderConfig.description;
          avcC = desc instanceof Uint8Array
            ? new Uint8Array(desc)
            : new Uint8Array(ArrayBuffer.isView(desc) ? desc.buffer.slice(desc.byteOffset, desc.byteOffset + desc.byteLength) : desc.slice(0));
        }
        const buf = new Uint8Array(chunk.byteLength);
        chunk.copyTo(buf);
        samples.push({
          data: buf,
          isKey: chunk.type === "key",
          durationTicks: frameTicks,
        });
      },
      error: function (err) {
        encodeError = err || new Error("VideoEncoder error");
      },
    });

    try {
      encoder.configure(supported.config);
      for (let i = 0; i < totalFrames; i += 1) {
        if (encodeError) throw encodeError;
        const progress = i / (totalFrames - 1);
        renderReelFrame(renderCanvas, data.resolved, progress, {
          durationMs: durationMs,
          _data: data,
          _cache: cache,
        });

        if (needsPad && encCtx) {
          encCtx.fillStyle = PALETTE.bg;
          encCtx.fillRect(0, 0, supported.width, supported.height);
          encCtx.drawImage(renderCanvas, 0, 0);
          // Duplicate bottom edge pixel row if height was padded by 1px for H.264 alignment.
          if (supported.height > f.height) {
            encCtx.drawImage(renderCanvas, 0, f.height - 1, f.width, 1, 0, f.height, f.width, supported.height - f.height);
          }
        }

        const frame = new VideoFrame(encCanvas, {
          timestamp: i * frameDurationUs,
          duration: frameDurationUs,
        });
        const isKey = i === 0 || i % fps === 0 || i === totalFrames - 1;
        try {
          encoder.encode(frame, { keyFrame: isKey });
        } finally {
          frame.close();
        }

        if (onProgress && (i % 4 === 0 || i === totalFrames - 1)) {
          onProgress({
            phase: "rendering",
            progress: Math.min(0.92, (i + 1) / totalFrames * 0.92),
            frame: i + 1,
            totalFrames: totalFrames,
          });
          await nextTick();
        }
        while (encoder.encodeQueueSize > 8 && !encodeError) {
          await new Promise(function (resolve) {
            let done = false;
            const finish = function () {
              if (done) return;
              done = true;
              encoder.ondequeue = null;
              clearTimeout(timer);
              resolve();
            };
            encoder.ondequeue = finish;
            const timer = setTimeout(finish, 8);
          });
        }
      }
      if (encodeError) throw encodeError;
      await encoder.flush();
      if (encodeError) throw encodeError;
    } finally {
      try {
        if (encoder.state !== "closed") encoder.close();
      } catch (_err) {
        // Ignore close errors
      }
    }

    if (onProgress) {
      onProgress({ phase: "muxing", progress: 0.96, frame: totalFrames, totalFrames: totalFrames });
    }

    const bytes = muxMp4Avc({
      width: supported.width,
      height: supported.height,
      fps: fps,
      timescale: TIMESCALE,
      avcC: avcC,
      avcFormat: supported.avcFormat,
      samples: samples,
    });

    return {
      bytes: bytes,
      width: supported.width,
      height: supported.height,
      fps: fps,
      frameCount: samples.length,
    };
  }

  // ---------- Pure-JS Adaptive 256-Color GIF89a Encoder ----------

  function createByteWriter(initialCapacity) {
    let buf = new Uint8Array(initialCapacity || 65536);
    let len = 0;

    function ensure(extra) {
      if (len + extra <= buf.length) return;
      let nextSize = buf.length * 2;
      while (nextSize < len + extra) nextSize *= 2;
      const next = new Uint8Array(nextSize);
      next.set(buf.subarray(0, len));
      buf = next;
    }

    return {
      writeByte: function (b) {
        ensure(1);
        buf[len++] = b & 0xff;
      },
      writeU16LE: function (v) {
        ensure(2);
        buf[len++] = v & 0xff;
        buf[len++] = (v >>> 8) & 0xff;
      },
      writeBytes: function (arr) {
        ensure(arr.length);
        buf.set(arr, len);
        len += arr.length;
      },
      writeAscii: function (str) {
        ensure(str.length);
        for (let i = 0; i < str.length; i += 1) {
          buf[len++] = str.charCodeAt(i) & 0xff;
        }
      },
      toUint8Array: function () {
        return buf.slice(0, len);
      },
    };
  }

  /**
   * Median-cut quantization over a 5-bit RGB histogram (32x32x32 bins) with exact 8-bit color averages.
   * Returns { palette: Uint8Array(768), lut: Uint8Array(32768) }.
   */
  function buildAdaptivePalette(frames) {
    const BINS = 32768;
    const counts = new Uint32Array(BINS);
    const rSum = new Float64Array(BINS);
    const gSum = new Float64Array(BINS);
    const bSum = new Float64Array(BINS);

    for (let f = 0; f < frames.length; f += 1) {
      const rgba = frames[f].rgba || frames[f];
      const stride = rgba.length > 250000 ? 16 : 4;
      for (let i = 0; i < rgba.length; i += stride) {
        const r = rgba[i];
        const g = rgba[i + 1];
        const b = rgba[i + 2];
        const idx = ((r >>> 3) << 10) | ((g >>> 3) << 5) | (b >>> 3);
        counts[idx] += 1;
        rSum[idx] += r;
        gSum[idx] += g;
        bSum[idx] += b;
      }
    }

    const active = [];
    for (let idx = 0; idx < BINS; idx += 1) {
      if (counts[idx] > 0) active.push(idx);
    }

    const palette = new Uint8Array(256 * 3);
    const lut = new Uint8Array(BINS);

    if (active.length === 0) {
      return { palette: palette, lut: lut };
    }

    function makeBox(indices) {
      let rMin = 31, rMax = 0, gMin = 31, gMax = 0, bMin = 31, bMax = 0;
      let total = 0;
      for (let i = 0; i < indices.length; i += 1) {
        const idx = indices[i];
        const r = (idx >>> 10) & 31;
        const g = (idx >>> 5) & 31;
        const b = idx & 31;
        if (r < rMin) rMin = r;
        if (r > rMax) rMax = r;
        if (g < gMin) gMin = g;
        if (g > gMax) gMax = g;
        if (b < bMin) bMin = b;
        if (b > bMax) bMax = b;
        total += counts[idx];
      }
      const rSpan = rMax - rMin;
      const gSpan = gMax - gMin;
      const bSpan = bMax - bMin;
      const maxSpan = Math.max(rSpan, gSpan, bSpan);
      return {
        indices: indices,
        total: total,
        rSpan: rSpan,
        gSpan: gSpan,
        bSpan: bSpan,
        score: indices.length > 1 ? maxSpan * Math.sqrt(total) : 0,
      };
    }

    const boxes = [makeBox(active)];
    while (boxes.length < 256) {
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < boxes.length; i += 1) {
        if (boxes[i].score > bestScore) {
          bestScore = boxes[i].score;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;
      const target = boxes[bestIdx];
      const axis = target.rSpan >= target.gSpan && target.rSpan >= target.bSpan
        ? 0
        : target.gSpan >= target.bSpan ? 1 : 2;
      target.indices.sort(function (a, b) {
        const ca = axis === 0 ? ((a >>> 10) & 31) : axis === 1 ? ((a >>> 5) & 31) : (a & 31);
        const cb = axis === 0 ? ((b >>> 10) & 31) : axis === 1 ? ((b >>> 5) & 31) : (b & 31);
        return ca - cb;
      });
      const half = target.total / 2;
      let acc = 0;
      let splitAt = 1;
      for (let i = 0; i < target.indices.length - 1; i += 1) {
        acc += counts[target.indices[i]];
        splitAt = i + 1;
        if (acc >= half) break;
      }
      const left = target.indices.slice(0, splitAt);
      const right = target.indices.slice(splitAt);
      boxes.splice(bestIdx, 1, makeBox(left), makeBox(right));
    }

    const colorCount = boxes.length;
    const palR = new Int32Array(colorCount);
    const palG = new Int32Array(colorCount);
    const palB = new Int32Array(colorCount);
    const assigned = new Uint8Array(BINS);

    for (let i = 0; i < colorCount; i += 1) {
      const idxs = boxes[i].indices;
      let tr = 0, tg = 0, tb = 0, tc = 0;
      for (let j = 0; j < idxs.length; j += 1) {
        const bin = idxs[j];
        tr += rSum[bin];
        tg += gSum[bin];
        tb += bSum[bin];
        tc += counts[bin];
        lut[bin] = i;
        assigned[bin] = 1;
      }
      const r = tc > 0 ? Math.round(tr / tc) : 0;
      const g = tc > 0 ? Math.round(tg / tc) : 0;
      const b = tc > 0 ? Math.round(tb / tc) : 0;
      palette[i * 3] = r;
      palette[i * 3 + 1] = g;
      palette[i * 3 + 2] = b;
      palR[i] = r;
      palG[i] = g;
      palB[i] = b;
    }

    // Fill unassigned bins lazily only if encountered during pixel mapping.
    function mapPixelBin(bin) {
      if (assigned[bin]) return lut[bin];
      const r = ((bin >>> 10) & 31) * 8 + 4;
      const g = ((bin >>> 5) & 31) * 8 + 4;
      const b = (bin & 31) * 8 + 4;
      let best = 0;
      let bestDist = 0x7fffffff;
      for (let i = 0; i < colorCount; i += 1) {
        const dr = r - palR[i];
        const dg = g - palG[i];
        const db = b - palB[i];
        const d = dr * dr + dg * dg + db * db;
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      }
      lut[bin] = best;
      assigned[bin] = 1;
      return best;
    }

    return { palette: palette, lut: lut, mapPixelBin: mapPixelBin };
  }

  function writeLzwImageData(writer, indices) {
    const MIN_CODE_SIZE = 8;
    const CLEAR_CODE = 256;
    const EOI_CODE = 257;
    const HASH_SIZE = 16381;

    writer.writeByte(MIN_CODE_SIZE);

    const hashKeys = new Int32Array(HASH_SIZE);
    const hashVals = new Int32Array(HASH_SIZE);
    hashKeys.fill(-1);

    const subBlock = new Uint8Array(255);
    let subLen = 0;
    let bitBuf = 0;
    let bitCount = 0;

    function flushSubBlock() {
      if (subLen > 0) {
        writer.writeByte(subLen);
        writer.writeBytes(subBlock.subarray(0, subLen));
        subLen = 0;
      }
    }

    function pushByte(b) {
      subBlock[subLen++] = b & 0xff;
      if (subLen === 255) flushSubBlock();
    }

    function emit(code, bits) {
      bitBuf |= (code << bitCount);
      bitCount += bits;
      while (bitCount >= 8) {
        pushByte(bitBuf & 0xff);
        bitBuf >>>= 8;
        bitCount -= 8;
      }
    }

    let codeSize = 9;
    let nextCode = 258;
    emit(CLEAR_CODE, codeSize);

    if (indices.length > 0) {
      let prefix = indices[0];
      for (let i = 1; i < indices.length; i += 1) {
        const k = indices[i];
        const key = (prefix << 8) | k;
        let slot = ((prefix << 5) ^ (k * 2654435761)) >>> 0;
        slot %= HASH_SIZE;

        let found = -1;
        while (hashKeys[slot] !== -1) {
          if (hashKeys[slot] === key) {
            found = hashVals[slot];
            break;
          }
          slot += 1;
          if (slot === HASH_SIZE) slot = 0;
        }

        if (found !== -1) {
          prefix = found;
        } else {
          emit(prefix, codeSize);
          if (nextCode < 4096) {
            hashKeys[slot] = key;
            hashVals[slot] = nextCode;
            if (nextCode >= (1 << codeSize) && codeSize < 12) {
              codeSize += 1;
            }
            nextCode += 1;
          } else {
            emit(CLEAR_CODE, codeSize);
            hashKeys.fill(-1);
            codeSize = 9;
            nextCode = 258;
          }
          prefix = k;
        }
      }
      emit(prefix, codeSize);
    }

    emit(EOI_CODE, codeSize);
    if (bitCount > 0) {
      pushByte(bitBuf & 0xff);
    }
    flushSubBlock();
    writer.writeByte(0);
  }

  /**
   * Pure-JS GIF89a encoder with adaptive 256-color median-cut palette + LZW compression.
   * `frames`: array of Uint8ClampedArray/Uint8Array (RGBA) or `{ rgba, delayCs? }`.
   */
  function encodeGifFrames(frames, width, height, options) {
    const opts = options || {};
    const defaultDelayCs = typeof opts.delayCs === "number" && opts.delayCs > 0 ? Math.round(opts.delayCs) : 8;
    const loop = opts.loop !== false;
    if (!Array.isArray(frames) || frames.length === 0) {
      throw new Error("encodeGifFrames requires at least one frame");
    }

    const quant = buildAdaptivePalette(frames);
    const writer = createByteWriter(Math.max(65536, width * height * 2));

    // GIF89a Header
    writer.writeAscii("GIF89a");

    // Logical Screen Descriptor
    writer.writeU16LE(width);
    writer.writeU16LE(height);
    writer.writeByte(0xf7); // GCT flag=1, color res=7, sort=0, size=7 (256 colors)
    writer.writeByte(0);
    writer.writeByte(0);

    // Global Color Table (256 * 3 = 768 bytes)
    writer.writeBytes(quant.palette);

    // NETSCAPE2.0 Infinite Loop Application Extension
    if (loop) {
      writer.writeBytes([0x21, 0xff, 0x0b]);
      writer.writeAscii("NETSCAPE2.0");
      writer.writeBytes([0x03, 0x01, 0x00, 0x00, 0x00]);
    }

    const pixelCount = width * height;
    const indexed = new Uint8Array(pixelCount);

    for (let f = 0; f < frames.length; f += 1) {
      const entry = frames[f];
      const rgba = entry && entry.rgba ? entry.rgba : entry;
      const delayCs = entry && typeof entry.delayCs === "number" && entry.delayCs > 0
        ? Math.round(entry.delayCs)
        : defaultDelayCs;

      for (let p = 0, j = 0; p < pixelCount; p += 1, j += 4) {
        const bin = ((rgba[j] >>> 3) << 10) | ((rgba[j + 1] >>> 3) << 5) | (rgba[j + 2] >>> 3);
        indexed[p] = quant.mapPixelBin(bin);
      }

      // Graphic Control Extension
      writer.writeBytes([0x21, 0xf9, 0x04, 0x00]);
      writer.writeU16LE(delayCs);
      writer.writeBytes([0x00, 0x00]);

      // Image Descriptor
      writer.writeByte(0x2c);
      writer.writeU16LE(0);
      writer.writeU16LE(0);
      writer.writeU16LE(width);
      writer.writeU16LE(height);
      writer.writeByte(0x00);

      // LZW compressed pixel indices
      writeLzwImageData(writer, indexed);
    }

    // GIF Trailer
    writer.writeByte(0x3b);
    return writer.toUint8Array();
  }

  async function encodeGifReel(data, options) {
    const CR = rendererHelpers();
    const format = data.resolved.format;
    const f = CR.FORMATS[format];
    const gifWidth = format === "story" ? 540 : 600;
    const gifHeight = format === "story" ? 960 : 338;
    const fps = (options && options.gifFps) || GIF_FPS;
    const durationMs = (options && options.durationMs) || DURATION_MS;
    const onProgress = options && typeof options.onProgress === "function" ? options.onProgress : null;

    const fullCanvas = createCanvas(f.width, f.height);
    const scaledCanvas = createCanvas(gifWidth, gifHeight);
    const scaledCtx = scaledCanvas.getContext("2d", { willReadFrequently: true });
    const cache = {};

    const stepMs = 1000 / fps;
    const delayCs = Math.max(2, Math.round(stepMs / 10));
    const transitionEnd = BEAT_TIMINGS.reveal.transitionEnd;
    const animatedFrameCount = Math.max(2, Math.ceil(transitionEnd / stepMs));
    const holdCs = Math.max(delayCs, Math.round(durationMs / 10) - animatedFrameCount * delayCs);
    const frames = [];

    for (let i = 0; i < animatedFrameCount; i += 1) {
      const timeMs = Math.min(transitionEnd, i * stepMs);
      renderReelFrame(fullCanvas, data.resolved, timeMs / durationMs, {
        durationMs: durationMs,
        _data: data,
        _cache: cache,
      });
      scaledCtx.clearRect(0, 0, gifWidth, gifHeight);
      scaledCtx.drawImage(fullCanvas, 0, 0, gifWidth, gifHeight);
      frames.push({
        rgba: new Uint8Array(scaledCtx.getImageData(0, 0, gifWidth, gifHeight).data),
        delayCs: delayCs,
      });
      if (onProgress && (i % 4 === 0 || i === animatedFrameCount - 1)) {
        onProgress({
          phase: "rendering",
          progress: ((i + 1) / (animatedFrameCount + 1)) * 0.65,
          frame: i + 1,
          totalFrames: animatedFrameCount + 1,
        });
        await nextTick();
      }
    }

    // Final static card hold frame (exact t === durationMs)
    renderReelFrame(fullCanvas, data.resolved, 1, {
      durationMs: durationMs,
      _data: data,
      _cache: cache,
    });
    scaledCtx.clearRect(0, 0, gifWidth, gifHeight);
    scaledCtx.drawImage(fullCanvas, 0, 0, gifWidth, gifHeight);
    frames.push({
      rgba: new Uint8Array(scaledCtx.getImageData(0, 0, gifWidth, gifHeight).data),
      delayCs: holdCs,
    });

    if (onProgress) {
      onProgress({ phase: "encoding", progress: 0.72, frame: frames.length, totalFrames: frames.length });
      await nextTick();
    }

    const bytes = encodeGifFrames(frames, gifWidth, gifHeight, { delayCs: delayCs, loop: true });

    if (onProgress) {
      onProgress({ phase: "encoding", progress: 0.98, frame: frames.length, totalFrames: frames.length });
    }

    return {
      bytes: bytes,
      width: gifWidth,
      height: gifHeight,
      fps: fps,
      frameCount: frames.length,
    };
  }

  // ---------- High-level Export Orchestrator ----------

  function reelFilename(resolved, ext) {
    const CR = rendererHelpers();
    return (
      "agentyear-" +
      (resolved.report && resolved.report.demo === true ? "demo-" : "") +
      resolved.report.year +
      CR.VIEWS[resolved.view].file(resolved.period) +
      CR.THEMES[resolved.theme].file +
      CR.FORMATS[resolved.format].file +
      "-reel." +
      ext
    );
  }

  async function exportReel(state, options) {
    const opts = options || {};
    const data = buildReelData(state);
    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
    const forceGif = Boolean(opts.forceGif);

    if (onProgress) {
      onProgress({ phase: "preparing", progress: 0.02, frame: 0, totalFrames: 0 });
    }

    let result = null;
    let format = "mp4";

    if (!forceGif) {
      try {
        result = await encodeMp4Reel(data, opts, false);
      } catch (err) {
        try {
          result = await encodeMp4Reel(data, opts, true);
        } catch (err2) {
          if (typeof console !== "undefined" && typeof console.warn === "function") {
            console.warn("ReelExporter: MP4 WebCodecs encode failed, falling back to GIF.", err, err2);
          }
          result = null;
        }
      }
    }

    if (!result) {
      format = "gif";
      result = await encodeGifReel(data, opts);
    }

    const mimeType = format === "mp4" ? "video/mp4" : "image/gif";
    const filename = reelFilename(data.resolved, format);
    const blob = typeof Blob === "function" ? new Blob([result.bytes], { type: mimeType }) : null;

    if (onProgress) {
      onProgress({ phase: "done", progress: 1, frame: result.frameCount, totalFrames: result.frameCount });
    }

    return {
      blob: blob,
      bytes: result.bytes,
      format: format,
      mimeType: mimeType,
      extension: format,
      filename: filename,
      width: result.width,
      height: result.height,
      fps: result.fps,
      durationMs: opts.durationMs || DURATION_MS,
      frameCount: result.frameCount,
    };
  }

  return {
    DURATION_MS: DURATION_MS,
    BEAT_TIMINGS: BEAT_TIMINGS,
    buildReelData: buildReelData,
    renderReelFrame: renderReelFrame,
    supportsMp4WebCodecs: supportsMp4WebCodecs,
    muxMp4Avc: muxMp4Avc,
    encodeGifFrames: encodeGifFrames,
    exportReel: exportReel,
  };
})();
