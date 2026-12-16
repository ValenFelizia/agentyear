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
    bg: "#0b0b0c",
    panel: "#141418",
    panelBorder: "rgba(236, 235, 230, 0.12)",
    text: "#ecebe6",
    muted: "#9a978f",
    faint: "#64625d",
    gold: "#e3b25a",
    cyan: "#58c4dc",
    track: "rgba(236, 235, 230, 0.1)",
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
          noteId: standoutBeat.noteId || "",
          noteValue: CR.num(standoutBeat.noteValue),
          roi: !hideUsd ? (standoutBeat.roi || null) : null,
        };
      }
    }

    return {
      resolved: resolved,
      year: report.year,
      span: span,
      accent: persona.accent || PALETTE.gold,
      persona: persona,
      volume: {
        outputTokens: outputTokens,
        sessions: sessionCount,
        activeDays: activeDays,
        streakDays: streakDays,
        agentCount: normalizedMix.length,
      },
      modelMix: {
        hasModel: Boolean(modelBeat || (report.topModel && report.topModel.model)),
        headline: topModelLabel,
        share: clamp01(topModelShare),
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

  function drawBackdrop(ctx, w, h, accent, energy) {
    ctx.fillStyle = PALETTE.bg;
    ctx.fillRect(0, 0, w, h);

    // Primary spotlight bloom
    const cx = w * 0.5;
    const cy = h * 0.28;
    const rad = Math.max(w, h) * 0.68;
    const g1 = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g1.addColorStop(0, hexToRgba(accent, 0.28 * energy));
    g1.addColorStop(0.5, hexToRgba(accent, 0.08 * energy));
    g1.addColorStop(1, "rgba(11, 11, 12, 0)");
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, w, h);

    // Lower counter-glow
    const g2 = ctx.createRadialGradient(cx, h * 0.96, 0, cx, h * 0.96, Math.max(w, h) * 0.52);
    g2.addColorStop(0, hexToRgba(accent, 0.16 * energy));
    g2.addColorStop(1, "rgba(11, 11, 12, 0)");
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, w, h);
  }

  function drawAccentSweep(ctx, w, h, accent, localT) {
    // Diagonal kinetic light ribbon sweeping cleanly across the frame on beat entrance.
    const u = subProgress(localT, 0, 0.42);
    if (u <= 0 || u >= 1) return;
    const alpha = Math.sin(u * Math.PI) * 0.22;
    const sweepX = lerp(-w * 0.35, w * 1.35, easeInOutCubic(u));
    const bandW = w * 0.24;
    ctx.save();
    ctx.translate(sweepX, h * 0.5);
    ctx.rotate(-0.28);
    const grad = ctx.createLinearGradient(-bandW, 0, bandW, 0);
    grad.addColorStop(0, "rgba(255,255,255,0)");
    grad.addColorStop(0.5, hexToRgba(accent, alpha));
    grad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(-bandW, -h * 1.2, bandW * 2, h * 2.4);
    ctx.restore();
  }

  function drawStoryProgressBar(ctx, w, isStory, activeBeatIndex, beatProgress, accent, alpha) {
    if (alpha <= 0.005) return;
    const padX = isStory ? 64 : 52;
    const y = isStory ? 64 : 24;
    const barH = isStory ? 7 : 5;
    const gap = isStory ? 12 : 8;
    const count = 4;
    const segW = (w - padX * 2 - gap * (count - 1)) / count;

    ctx.save();
    ctx.globalAlpha = alpha;
    for (let i = 0; i < count; i += 1) {
      const sx = padX + i * (segW + gap);
      fillRoundRect(ctx, sx, y, segW, barH, barH / 2, "rgba(236, 235, 230, 0.16)");
      if (i < activeBeatIndex) {
        fillRoundRect(ctx, sx, y, segW, barH, barH / 2, "rgba(236, 235, 230, 0.72)");
      } else if (i === activeBeatIndex) {
        const fw = Math.max(barH, segW * clamp01(beatProgress));
        fillRoundRect(ctx, sx, y, fw, barH, barH / 2, accent);
      }
    }
    ctx.restore();
  }

  function drawProviderBlock(ctx, mark, x, y, w, h, radius) {
    if (w <= 0 || h <= 0) return;
    const m = mark || { color: PALETTE.muted };
    if (m.edge) {
      const inset = Math.min(2, w / 5, h / 5);
      fillRoundRect(ctx, x, y, w, h, radius, m.edge);
      x += inset;
      y += inset;
      w -= inset * 2;
      h -= inset * 2;
      radius = Math.max(1, radius - inset);
    }
    if (m.split) {
      const grad = ctx.createLinearGradient(x, y, x + w, y);
      grad.addColorStop(0, m.split);
      grad.addColorStop(0.5, m.split);
      grad.addColorStop(0.5, m.color);
      grad.addColorStop(1, m.color);
      fillRoundRect(ctx, x, y, w, h, radius, grad);
    } else {
      fillRoundRect(ctx, x, y, w, h, radius, m.color);
    }
  }

  function drawFooterWordmark(ctx, w, h, isStory, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha * 0.55;
    drawCenteredText(ctx, "AGENTYEAR", w / 2, h - (isStory ? 96 : 36), {
      family: "mono",
      weight: 500,
      size: isStory ? 20 : 12,
      spacing: isStory ? 4 : 2.6,
      color: PALETTE.faint,
    });
    ctx.restore();
  }

  // ---------- Beat 1: Volume Impact ----------

  function drawBeatVolume(ctx, w, h, isStory, data, localT) {
    const CR = rendererHelpers();
    const accent = PALETTE.gold;
    const enter = easeOutCubic(subProgress(localT, 0, 0.24));
    const exit = subProgress(localT, 0.88, 1);
    const beatAlpha = 1 - easeInOutCubic(exit) * 0.85;
    const countU = easeOutExpo(subProgress(localT, 0.04, 0.72));

    drawBackdrop(ctx, w, h, accent, 0.75 + 0.35 * enter);
    drawAccentSweep(ctx, w, h, accent, localT);

    // Monumental background year watermark
    ctx.save();
    const wmScale = lerp(1.09, 1.0, enter);
    ctx.translate(w / 2, isStory ? h * 0.37 : h * 0.42);
    ctx.scale(wmScale, wmScale);
    ctx.globalAlpha = 0.055 * enter * beatAlpha;
    drawCenteredText(ctx, String(data.year), 0, 0, {
      family: "display",
      weight: 900,
      size: isStory ? 560 : 410,
      color: accent,
    });
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = beatAlpha;
    const shiftY = lerp(isStory ? 40 : 24, 0, enter) - easeInOutCubic(exit) * (isStory ? 30 : 16);
    ctx.translate(0, shiftY);

    // Top pill badge
    const pillText = (data.year + " WRAPPED" + (data.span ? " · " + data.span : "")).toUpperCase();
    const pillOpts = {
      family: "mono",
      weight: 500,
      size: isStory ? 21 : 13,
      spacing: isStory ? 2.4 : 1.8,
      color: accent,
    };
    const pillFit = fitText(ctx, pillText, pillOpts, w - (isStory ? 160 : 200), isStory ? 15 : 10);
    const pillPadX = isStory ? 34 : 22;
    const pillH = isStory ? 54 : 34;
    const pillW = measureW(ctx, pillFit.text, pillFit.opts) + pillPadX * 2;
    const pillY = isStory ? 168 : 66;
    fillRoundRect(ctx, (w - pillW) / 2, pillY, pillW, pillH, pillH / 2, hexToRgba(accent, 0.12));
    strokeRoundRect(ctx, (w - pillW) / 2, pillY, pillW, pillH, pillH / 2, hexToRgba(accent, 0.45), isStory ? 2 : 1.2);
    drawCenteredText(ctx, pillFit.text, w / 2, pillY + pillH / 2 + 1, pillFit.opts);

    // Counting numbers
    const shownTokens = data.volume.outputTokens > 0
      ? CR.fmtTokens(Math.max(1, Math.round(data.volume.outputTokens * countU)))
      : "0";
    const shownSessions = CR.fmtCount(Math.round(data.volume.sessions * countU));
    const shownDays = CR.fmtCount(Math.round(data.volume.activeDays * countU));
    const thirdIsStreak = data.volume.streakDays > 0;
    const shownThird = thirdIsStreak
      ? CR.fmtCount(Math.round(data.volume.streakDays * countU)) + "D"
      : CR.fmtCount(Math.round(data.volume.agentCount * countU));
    const thirdLabel = thirdIsStreak ? "BEST STREAK" : "AGENTS";

    if (isStory) {
      // Giant year headline
      drawCenteredText(ctx, String(data.year), w / 2, 390, {
        family: "display",
        weight: 900,
        size: 250,
        color: PALETTE.text,
      });

      // Sweeping gold rule
      const ruleW = 720 * easeOutCubic(subProgress(localT, 0.08, 0.44));
      fillRoundRect(ctx, (w - ruleW) / 2, 548, ruleW, 5, 3, accent);

      // Output tokens monumental hero
      const tokFit = fitText(ctx, shownTokens, {
        family: "display",
        weight: 900,
        size: 278,
        color: accent,
      }, w - 120, 140);
      ctx.save();
      ctx.shadowColor = hexToRgba(accent, 0.36);
      ctx.shadowBlur = 36;
      drawCenteredText(ctx, tokFit.text, w / 2, 745, tokFit.opts);
      ctx.restore();

      drawCenteredText(ctx, "OUTPUT TOKENS", w / 2, 920, {
        family: "mono",
        weight: 500,
        size: 26,
        spacing: 5,
        color: PALETTE.muted,
      });

      // 3 Stat Tiles
      const tiles = [
        { val: shownSessions, lbl: "SESSIONS" },
        { val: shownDays, lbl: "ACTIVE DAYS" },
        { val: shownThird, lbl: thirdLabel },
      ];
      const gap = 24;
      const sidePad = 68;
      const tileW = (w - sidePad * 2 - gap * 2) / 3;
      const tileH = 264;
      const tileY = 1090;
      for (let i = 0; i < tiles.length; i += 1) {
        const tileU = easeOutCubic(subProgress(localT, 0.14 + i * 0.08, 0.48 + i * 0.08));
        const tx = sidePad + i * (tileW + gap);
        const ty = tileY + lerp(36, 0, tileU);
        ctx.save();
        ctx.globalAlpha = beatAlpha * tileU;
        fillRoundRect(ctx, tx, ty, tileW, tileH, 24, "rgba(255, 255, 255, 0.035)");
        strokeRoundRect(ctx, tx, ty, tileW, tileH, 24, "rgba(255, 255, 255, 0.11)", 1.5);
        const valFit = fitText(ctx, tiles[i].val, {
          family: "display",
          weight: 800,
          size: 112,
          color: PALETTE.text,
        }, tileW - 28, 56);
        drawCenteredText(ctx, valFit.text, tx + tileW / 2, ty + 114, valFit.opts);
        drawCenteredText(ctx, tiles[i].lbl, tx + tileW / 2, ty + 206, {
          family: "mono",
          weight: 500,
          size: 18,
          spacing: 2.2,
          color: PALETTE.muted,
        });
        ctx.restore();
      }
    } else {
      // Horizontal (1200x675)
      const tokFit = fitText(ctx, shownTokens, {
        family: "display",
        weight: 900,
        size: 196,
        color: accent,
      }, w - 160, 110);
      ctx.save();
      ctx.shadowColor = hexToRgba(accent, 0.34);
      ctx.shadowBlur = 28;
      drawCenteredText(ctx, tokFit.text, w / 2, 204, tokFit.opts);
      ctx.restore();

      drawCenteredText(ctx, "OUTPUT TOKENS", w / 2, 308, {
        family: "mono",
        weight: 500,
        size: 16,
        spacing: 3.4,
        color: PALETTE.muted,
      });

      const ruleW = 640 * easeOutCubic(subProgress(localT, 0.08, 0.44));
      fillRoundRect(ctx, (w - ruleW) / 2, 344, ruleW, 3, 2, accent);

      const tiles = [
        { val: shownSessions, lbl: "SESSIONS" },
        { val: shownDays, lbl: "ACTIVE DAYS" },
        { val: shownThird, lbl: thirdLabel },
      ];
      const gap = 24;
      const tileW = 264;
      const tileH = 148;
      const startX = (w - (tileW * 3 + gap * 2)) / 2;
      const tileY = 390;
      for (let i = 0; i < tiles.length; i += 1) {
        const tileU = easeOutCubic(subProgress(localT, 0.14 + i * 0.08, 0.48 + i * 0.08));
        const tx = startX + i * (tileW + gap);
        const ty = tileY + lerp(24, 0, tileU);
        ctx.save();
        ctx.globalAlpha = beatAlpha * tileU;
        fillRoundRect(ctx, tx, ty, tileW, tileH, 18, "rgba(255, 255, 255, 0.035)");
        strokeRoundRect(ctx, tx, ty, tileW, tileH, 18, "rgba(255, 255, 255, 0.11)", 1.2);
        const valFit = fitText(ctx, tiles[i].val, {
          family: "display",
          weight: 800,
          size: 78,
          color: PALETTE.text,
        }, tileW - 28, 42);
        drawCenteredText(ctx, valFit.text, tx + tileW / 2, ty + 62, valFit.opts);
        drawCenteredText(ctx, tiles[i].lbl, tx + tileW / 2, ty + 118, {
          family: "mono",
          weight: 500,
          size: 12,
          spacing: 1.8,
          color: PALETTE.muted,
        });
        ctx.restore();
      }
    }

    ctx.restore();
    drawFooterWordmark(ctx, w, h, isStory, beatAlpha);
    drawStoryProgressBar(ctx, w, isStory, 0, localT, accent, 1);
  }

  // ---------- Beat 2: Top Model & Agent Mix ----------

  function collapseLegendProviders(providers, maxItems) {
    if (providers.length <= maxItems) return providers;
    const head = providers.slice(0, maxItems - 1);
    const tail = providers.slice(maxItems - 1);
    const restShare = tail.reduce(function (sum, p) { return sum + p.share; }, 0);
    const CR = rendererHelpers();
    return head.concat([{
      id: "others",
      label: "+" + tail.length + " others",
      mark: { color: PALETTE.muted },
      share: restShare,
      shareText: CR.fmtPct(restShare),
    }]);
  }

  function drawBeatModelMix(ctx, w, h, isStory, data, localT) {
    const CR = rendererHelpers();
    const mm = data.modelMix;
    const accent = mm.accent || PALETTE.gold;
    const enter = easeOutCubic(subProgress(localT, 0, 0.24));
    const exit = subProgress(localT, 0.88, 1);
    const beatAlpha = 1 - easeInOutCubic(exit) * 0.85;
    const barU = easeOutExpo(subProgress(localT, 0.12, 0.72));
    const mixU = easeOutCubic(subProgress(localT, 0.24, 0.78));

    drawBackdrop(ctx, w, h, accent, 0.78 + 0.3 * enter);
    drawAccentSweep(ctx, w, h, accent, localT);

    ctx.save();
    ctx.globalAlpha = beatAlpha;
    const shiftY = lerp(isStory ? 38 : 22, 0, enter) - easeInOutCubic(exit) * (isStory ? 28 : 16);
    ctx.translate(0, shiftY);

    const kicker = mm.hasModel ? "#1 MODEL" : "TOP AGENT";
    const pctDisplay = CR.fmtPct(mm.share * barU);
    const providers = mm.providers;

    if (isStory) {
      // Kicker
      drawCenteredText(ctx, kicker, w / 2, 228, {
        family: "mono",
        weight: 500,
        size: 26,
        spacing: 5,
        color: accent,
      });

      // Monumental model headline (1-2 lines fitted cleanly)
      const head = fitWrappedDisplay(ctx, mm.headline, {
        family: "display",
        weight: 900,
        size: 160,
        color: PALETTE.text,
      }, w - 130, 2, 74);
      const lineH = head.opts.size * 0.9;
      const headCenterY = head.lines.length === 1 ? 378 : 386;
      const startY = headCenterY - ((head.lines.length - 1) * lineH) / 2;
      for (let i = 0; i < head.lines.length; i += 1) {
        drawCenteredText(ctx, head.lines[i], w / 2, startY + i * lineH, head.opts);
      }

      // Animated output share percentage + bar
      const shareY = 590;
      drawCenteredText(ctx, pctDisplay, w / 2, shareY, {
        family: "display",
        weight: 900,
        size: 148,
        color: accent,
      });
      drawCenteredText(ctx, "OF OUTPUT", w / 2, shareY + 96, {
        family: "mono",
        weight: 500,
        size: 22,
        spacing: 4,
        color: PALETTE.muted,
      });

      const trackX = 80;
      const trackW = w - 160;
      const trackY = 742;
      const trackH = 38;
      fillRoundRect(ctx, trackX, trackY, trackW, trackH, trackH / 2, PALETTE.track);
      const fillW = Math.max(trackH, trackW * Math.max(0.03, mm.share * barU));
      ctx.save();
      ctx.shadowColor = hexToRgba(accent, 0.5);
      ctx.shadowBlur = 22;
      fillRoundRect(ctx, trackX + 4, trackY + 4, Math.max(trackH - 8, fillW - 8), trackH - 8, (trackH - 8) / 2, accent);
      ctx.restore();

      // Divider + Agent Mix
      fillRoundRect(ctx, 80, 882, w - 160, 2, 1, "rgba(236, 235, 230, 0.1)");
      drawCenteredText(ctx, "AGENT MIX", w / 2, 954, {
        family: "mono",
        weight: 500,
        size: 24,
        spacing: 4.5,
        color: PALETTE.muted,
      });

      // Multi-agent color-block mix bar
      const mixX = 80;
      const mixW = w - 160;
      const mixY = 1018;
      const mixH = 82;
      fillRoundRect(ctx, mixX, mixY, mixW, mixH, 22, "rgba(255, 255, 255, 0.045)");
      strokeRoundRect(ctx, mixX, mixY, mixW, mixH, 22, "rgba(255, 255, 255, 0.1)", 1.5);

      const innerPad = 8;
      const segGap = 6;
      const innerW = mixW - innerPad * 2;
      const totalDrawW = innerW * mixU;
      let cursorX = mixX + innerPad;
      const totalGaps = Math.max(0, providers.length - 1) * segGap;
      const usableW = Math.max(0, totalDrawW - totalGaps);
      for (let i = 0; i < providers.length; i += 1) {
        const p = providers[i];
        const sw = Math.max(i === providers.length - 1 ? 0 : 12, usableW * p.share);
        const clampedW = Math.min(sw, mixX + innerPad + totalDrawW - cursorX);
        if (clampedW > 2) {
          drawProviderBlock(ctx, p.mark, cursorX, mixY + innerPad, clampedW, mixH - innerPad * 2, 14);
        }
        cursorX += clampedW + segGap;
      }

      // Legend cards (up to 5 crisp rows)
      const legendItems = collapseLegendProviders(providers, 5);
      const rowStartY = 1152;
      const rowH = 92;
      const rowGap = 16;
      for (let i = 0; i < legendItems.length; i += 1) {
        const p = legendItems[i];
        const rowU = easeOutCubic(subProgress(localT, 0.34 + i * 0.06, 0.66 + i * 0.06));
        const ry = rowStartY + i * (rowH + rowGap) + lerp(24, 0, rowU);
        ctx.save();
        ctx.globalAlpha = beatAlpha * rowU;
        fillRoundRect(ctx, mixX, ry, mixW, rowH, 18, "rgba(255, 255, 255, 0.035)");
        strokeRoundRect(ctx, mixX, ry, mixW, rowH, 18, "rgba(255, 255, 255, 0.08)", 1.2);
        drawProviderBlock(ctx, p.mark, mixX + 26, ry + (rowH - 26) / 2, 26, 26, 13);
        const lblFit = fitText(ctx, p.label, {
          family: "sans",
          weight: 600,
          size: 32,
          color: PALETTE.text,
        }, mixW - 220, 22);
        drawCenteredText(ctx, lblFit.text, mixX + 72, ry + rowH / 2 + 1, Object.assign({}, lblFit.opts, { align: "left" }));
        drawCenteredText(ctx, p.shareText, mixX + mixW - 28, ry + rowH / 2 + 1, {
          family: "display",
          weight: 800,
          size: 50,
          color: readableAccent(p.mark, PALETTE.text),
          align: "right",
        });
        ctx.restore();
      }
    } else {
      // Horizontal (1200x675)
      drawCenteredText(ctx, kicker, w / 2, 78, {
        family: "mono",
        weight: 500,
        size: 14,
        spacing: 3.2,
        color: accent,
      });

      const headFit = fitText(ctx, String(mm.headline || "").toUpperCase(), {
        family: "display",
        weight: 900,
        size: 112,
        color: PALETTE.text,
      }, w - 140, 48);
      drawCenteredText(ctx, headFit.text, w / 2, 158, headFit.opts);

      // Share track + percentage readout side-by-side
      const barX = 110;
      const barW = 790;
      const barY = 236;
      const barH = 30;
      fillRoundRect(ctx, barX, barY, barW, barH, barH / 2, PALETTE.track);
      const fillW = Math.max(barH, barW * Math.max(0.03, mm.share * barU));
      ctx.save();
      ctx.shadowColor = hexToRgba(accent, 0.45);
      ctx.shadowBlur = 18;
      fillRoundRect(ctx, barX + 3, barY + 3, Math.max(barH - 6, fillW - 6), barH - 6, (barH - 6) / 2, accent);
      ctx.restore();

      const pctNumOpts = {
        family: "display",
        weight: 900,
        size: 62,
        color: accent,
        align: "left",
      };
      const pctX = barX + barW + 24;
      drawCenteredText(ctx, pctDisplay, pctX, barY + barH / 2 + 2, pctNumOpts);
      const pctW = measureW(ctx, pctDisplay, pctNumOpts);
      drawCenteredText(ctx, "OUTPUT", pctX + pctW + 12, barY + barH / 2 + 2, {
        family: "mono",
        weight: 500,
        size: 12,
        spacing: 2,
        color: PALETTE.muted,
        align: "left",
      });

      // Divider + Agent Mix
      fillRoundRect(ctx, 110, 314, w - 220, 1, 0.5, "rgba(236, 235, 230, 0.1)");
      drawCenteredText(ctx, "AGENT MIX", w / 2, 352, {
        family: "mono",
        weight: 500,
        size: 13,
        spacing: 3,
        color: PALETTE.muted,
      });

      const mixX = 110;
      const mixW = w - 220;
      const mixY = 384;
      const mixH = 54;
      fillRoundRect(ctx, mixX, mixY, mixW, mixH, 16, "rgba(255, 255, 255, 0.045)");
      strokeRoundRect(ctx, mixX, mixY, mixW, mixH, 16, "rgba(255, 255, 255, 0.1)", 1.2);

      const innerPad = 6;
      const segGap = 5;
      const innerW = mixW - innerPad * 2;
      const totalDrawW = innerW * mixU;
      let cursorX = mixX + innerPad;
      const totalGaps = Math.max(0, providers.length - 1) * segGap;
      const usableW = Math.max(0, totalDrawW - totalGaps);
      for (let i = 0; i < providers.length; i += 1) {
        const p = providers[i];
        const sw = Math.max(i === providers.length - 1 ? 0 : 10, usableW * p.share);
        const clampedW = Math.min(sw, mixX + innerPad + totalDrawW - cursorX);
        if (clampedW > 2) {
          drawProviderBlock(ctx, p.mark, cursorX, mixY + innerPad, clampedW, mixH - innerPad * 2, 10);
        }
        cursorX += clampedW + segGap;
      }

      // Legend pills centered in up to 2 clean rows
      const legendItems = collapseLegendProviders(providers, 6);
      const pillOpts = { family: "sans", weight: 600, size: 16, color: PALETTE.text };
      const pctOpts = { family: "mono", weight: 500, size: 14, color: PALETTE.muted };
      const pillMetrics = legendItems.map(function (p) {
        const wText = measureW(ctx, p.label, pillOpts) + 10 + measureW(ctx, p.shareText, pctOpts);
        return { p: p, w: 16 + 14 + 10 + wText + 18 };
      });
      const maxRowW = mixW;
      const rows = [[]];
      let rowW = 0;
      for (let i = 0; i < pillMetrics.length; i += 1) {
        const item = pillMetrics[i];
        const nextW = rowW === 0 ? item.w : rowW + 12 + item.w;
        if (rowW > 0 && nextW > maxRowW && rows.length < 2) {
          rows.push([item]);
          rowW = item.w;
        } else {
          rows[rows.length - 1].push(item);
          rowW = nextW;
        }
      }
      const pillH = 38;
      const startRowY = rows.length === 1 ? 482 : 464;
      for (let r = 0; r < rows.length; r += 1) {
        const row = rows[r];
        const totalRowW = row.reduce(function (s, it, idx) { return s + it.w + (idx > 0 ? 12 : 0); }, 0);
        let px = (w - totalRowW) / 2;
        const py = startRowY + r * (pillH + 12);
        for (let c = 0; c < row.length; c += 1) {
          const item = row[c];
          const p = item.p;
          const chipU = easeOutCubic(subProgress(localT, 0.34 + (r * 3 + c) * 0.05, 0.64 + (r * 3 + c) * 0.05));
          ctx.save();
          ctx.globalAlpha = beatAlpha * chipU;
          const cy = py + lerp(14, 0, chipU);
          fillRoundRect(ctx, px, cy, item.w, pillH, pillH / 2, "rgba(255, 255, 255, 0.04)");
          strokeRoundRect(ctx, px, cy, item.w, pillH, pillH / 2, "rgba(255, 255, 255, 0.1)", 1);
          drawProviderBlock(ctx, p.mark, px + 14, cy + (pillH - 13) / 2, 13, 13, 6.5);
          drawCenteredText(ctx, p.label, px + 36, cy + pillH / 2 + 0.5, Object.assign({}, pillOpts, { align: "left" }));
          const lblW = measureW(ctx, p.label, pillOpts);
          drawCenteredText(ctx, p.shareText, px + 36 + lblW + 10, cy + pillH / 2 + 0.5, Object.assign({}, pctOpts, { align: "left" }));
          ctx.restore();
          px += item.w + 12;
        }
      }
    }

    ctx.restore();
    drawFooterWordmark(ctx, w, h, isStory, beatAlpha);
    drawStoryProgressBar(ctx, w, isStory, 1, localT, accent, 1);
  }

  // ---------- Beat 3: Standout Moment / Persona Emblem Flash ----------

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

  function drawStandoutVisualMark(ctx, standout, x, y, w, h, accent, animU, isStory) {
    const CR = rendererHelpers();

    // Case 1: Subscription ROI comparison bars (only present when !hideUsd)
    if (standout.roi) {
      const paid = CR.num(standout.roi.paidUsd);
      const api = CR.num(standout.roi.apiValueUsd);
      const maxVal = Math.max(paid, api, 1);
      const rows = [
        { label: "PAID FOR PLANS", amount: CR.fmtUsd(paid) || "$0", pct: paid / maxVal, color: PALETTE.text },
        { label: "API LIST VALUE", amount: CR.fmtUsd(api) || "$0", pct: api / maxVal, color: accent },
      ];
      fillRoundRect(ctx, x, y, w, h, isStory ? 24 : 18, "rgba(255, 255, 255, 0.035)");
      strokeRoundRect(ctx, x, y, w, h, isStory ? 24 : 18, "rgba(255, 255, 255, 0.1)", isStory ? 1.5 : 1.2);
      const padX = isStory ? 34 : 24;
      const padY = isStory ? 32 : 20;
      const innerW = w - padX * 2;
      const rowStep = (h - padY * 2) / 2;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        const ry = y + padY + i * rowStep;
        drawCenteredText(ctx, r.label, x + padX, ry + (isStory ? 18 : 10), {
          family: "mono",
          weight: 500,
          size: isStory ? 20 : 12,
          spacing: isStory ? 2.4 : 1.6,
          color: PALETTE.muted,
          align: "left",
        });
        drawCenteredText(ctx, r.amount, x + w - padX, ry + (isStory ? 18 : 10), {
          family: "mono",
          weight: 600,
          size: isStory ? 24 : 14,
          color: i === 1 ? accent : PALETTE.text,
          align: "right",
        });
        const trackY = ry + (isStory ? 48 : 28);
        const trackH = isStory ? 22 : 14;
        fillRoundRect(ctx, x + padX, trackY, innerW, trackH, trackH / 2, PALETTE.track);
        const fw = Math.max(trackH, innerW * Math.max(0.03, r.pct * animU));
        fillRoundRect(ctx, x + padX, trackY, fw, trackH, trackH / 2, r.color);
      }
      return;
    }

    // Case 2: Model loyalty gauge bar
    if (standout.noteId === "model-loyalty") {
      const share = clamp01(standout.noteValue / 100);
      const trackH = isStory ? 36 : 22;
      const ty = y + (h - trackH) / 2;
      fillRoundRect(ctx, x, ty, w, trackH, trackH / 2, PALETTE.track);
      const fw = Math.max(trackH, w * Math.max(0.04, share * animU));
      ctx.save();
      ctx.shadowColor = hexToRgba(accent, 0.5);
      ctx.shadowBlur = 18;
      fillRoundRect(ctx, x, ty, fw, trackH, trackH / 2, accent);
      ctx.restore();
      return;
    }

    // Case 3: Peak-vs-typical spike bars
    if (standout.noteId === "peak-vs-typical") {
      const count = 15;
      const peakIdx = 10;
      const gap = isStory ? 14 : 10;
      const bw = (w - gap * (count - 1)) / count;
      const baseRatio = Math.max(0.12, Math.min(0.28, 1 / Math.max(2, Math.sqrt(standout.noteValue || 4))));
      for (let i = 0; i < count; i += 1) {
        const isPeak = i === peakIdx;
        const targetH = isPeak
          ? h * 0.96
          : h * (baseRatio * (0.65 + 0.55 * Math.abs(Math.sin(i * 1.9 + 0.7))));
        const bh = Math.max(isStory ? 12 : 8, targetH * animU);
        const bx = x + i * (bw + gap);
        const by = y + h - bh;
        ctx.save();
        if (isPeak) {
          ctx.shadowColor = hexToRgba(accent, 0.55);
          ctx.shadowBlur = 20;
        }
        fillRoundRect(ctx, bx, by, bw, bh, bw / 2, isPeak ? accent : "rgba(236, 235, 230, 0.16)");
        ctx.restore();
      }
      return;
    }

    // Case 4: Multi-agent days / concentration / model-hopper kinetic pulse matrix
    const cols = 12;
    const gap = isStory ? 14 : 10;
    const bw = (w - gap * (cols - 1)) / cols;
    const activeCount = Math.max(2, Math.min(cols, Math.round(
      standout.noteId === "concentration"
        ? Math.max(2, Math.min(6, Math.round((standout.noteValue || 5) / 4)))
        : Math.min(cols, Math.max(3, Math.round(Math.sqrt(standout.noteValue || 9)))),
    )));
    for (let i = 0; i < cols; i += 1) {
      const lit = i < activeCount;
      const wave = 0.42 + 0.52 * Math.abs(Math.sin(i * 0.9 + 0.5));
      const bh = Math.max(isStory ? 18 : 12, h * (lit ? (0.55 + 0.4 * wave) : 0.25) * animU);
      const bx = x + i * (bw + gap);
      const by = y + h - bh;
      fillRoundRect(ctx, bx, by, bw, bh, bw / 2, lit ? accent : "rgba(236, 235, 230, 0.14)");
    }
  }

  function drawBeatStandout(ctx, w, h, isStory, data, localT, cache) {
    const accent = data.accent || PALETTE.gold;
    const enter = easeOutCubic(subProgress(localT, 0, 0.24));
    const exit = subProgress(localT, 0.88, 1);
    const beatAlpha = 1 - easeInOutCubic(exit) * 0.85;
    const countU = easeOutExpo(subProgress(localT, 0.06, 0.72));
    const markU = easeOutCubic(subProgress(localT, 0.16, 0.78));

    drawBackdrop(ctx, w, h, accent, 0.85 + 0.35 * enter);
    drawAccentSweep(ctx, w, h, accent, localT);

    ctx.save();
    ctx.globalAlpha = beatAlpha;
    const shiftY = lerp(isStory ? 38 : 22, 0, enter) - easeInOutCubic(exit) * (isStory ? 28 : 16);
    ctx.translate(0, shiftY);

    if (data.standout) {
      const st = data.standout;
      const heroStr = formatAnimatedStandoutHero(st, countU);

      if (isStory) {
        drawCenteredText(ctx, String(st.kicker || "STANDOUT").toUpperCase(), w / 2, 270, {
          family: "mono",
          weight: 500,
          size: 28,
          spacing: 5.5,
          color: accent,
        });

        const heroFit = fitText(ctx, heroStr, {
          family: "display",
          weight: 900,
          size: 320,
          color: accent,
        }, w - 120, 140);
        ctx.save();
        ctx.shadowColor = hexToRgba(accent, 0.4);
        ctx.shadowBlur = 42;
        drawCenteredText(ctx, heroFit.text, w / 2, 530, heroFit.opts);
        ctx.restore();

        if (st.unit) {
          drawCenteredText(ctx, st.unit.toUpperCase(), w / 2, 745, {
            family: "mono",
            weight: 500,
            size: 28,
            spacing: 4.5,
            color: PALETTE.text,
          });
        }

        drawStandoutVisualMark(ctx, st, 90, 880, w - 180, 290, accent, markU, true);

        // Persona tease badge at bottom
        const teaseU = easeOutBack(subProgress(localT, 0.42, 0.78));
        if (teaseU > 0.01) {
          const badgeY = 1360;
          const badgeS = 148 * teaseU;
          const emb = getEmblemCanvas(data.persona, data.year, cache);
          ctx.save();
          ctx.globalAlpha = beatAlpha * clamp01(teaseU);
          ctx.shadowColor = hexToRgba(accent, 0.4);
          ctx.shadowBlur = 32;
          fillRoundRect(ctx, (w - badgeS - 14) / 2, badgeY - (badgeS + 14) / 2, badgeS + 14, badgeS + 14, 30, accent);
          ctx.shadowBlur = 0;
          ctx.drawImage(emb, (w - badgeS) / 2, badgeY - badgeS / 2, badgeS, badgeS);
          const teaseFit = fitText(ctx, String(data.persona.title).toUpperCase(), {
            family: "display",
            weight: 800,
            size: 72,
            color: PALETTE.text,
          }, w - 120, 44);
          drawCenteredText(ctx, teaseFit.text, w / 2, badgeY + badgeS / 2 + 68, teaseFit.opts);
          ctx.restore();
        }
      } else {
        // Horizontal (1200x675)
        drawCenteredText(ctx, String(st.kicker || "STANDOUT").toUpperCase(), w / 2, 86, {
          family: "mono",
          weight: 500,
          size: 16,
          spacing: 3.6,
          color: accent,
        });

        const heroFit = fitText(ctx, heroStr, {
          family: "display",
          weight: 900,
          size: 214,
          color: accent,
        }, w - 160, 108);
        ctx.save();
        ctx.shadowColor = hexToRgba(accent, 0.4);
        ctx.shadowBlur = 32;
        drawCenteredText(ctx, heroFit.text, w / 2, 224, heroFit.opts);
        ctx.restore();

        if (st.unit) {
          drawCenteredText(ctx, st.unit.toUpperCase(), w / 2, 344, {
            family: "mono",
            weight: 500,
            size: 17,
            spacing: 3.2,
            color: PALETTE.text,
          });
        }

        drawStandoutVisualMark(ctx, st, 220, 396, w - 440, 168, accent, markU, false);
      }
    } else {
      // Persona Emblem Flash fallback when no standout note qualifies (or hidden by Hide USD)
      const popU = easeOutBack(subProgress(localT, 0.04, 0.45));
      const emb = getEmblemCanvas(data.persona, data.year, cache);

      if (isStory) {
        const size = 430 * Math.max(0.01, popU);
        const framePad = 14;
        const cx = w / 2;
        const cy = 620;
        ctx.save();
        ctx.shadowColor = hexToRgba(accent, 0.45);
        ctx.shadowBlur = 50;
        fillRoundRect(ctx, cx - (size + framePad * 2) / 2, cy - (size + framePad * 2) / 2, size + framePad * 2, size + framePad * 2, 68, accent);
        ctx.shadowBlur = 0;
        ctx.drawImage(emb, cx - size / 2, cy - size / 2, size, size);
        ctx.restore();

        drawCenteredText(ctx, "YOUR " + data.year + " PERSONA", w / 2, 940, {
          family: "mono",
          weight: 500,
          size: 26,
          spacing: 5,
          color: accent,
        });

        const title = fitWrappedDisplay(ctx, data.persona.title, {
          family: "display",
          weight: 900,
          size: 172,
          color: PALETTE.text,
        }, w - 120, 2, 86);
        const lh = title.opts.size * 0.92;
        const baseY = title.lines.length === 1 ? 1110 : 1192;
        const startY = baseY - ((title.lines.length - 1) * lh) / 2;
        for (let i = 0; i < title.lines.length; i += 1) {
          drawCenteredText(ctx, title.lines[i], w / 2, startY + i * lh, title.opts);
        }
      } else {
        const size = 244 * Math.max(0.01, popU);
        const framePad = 10;
        const cx = w / 2;
        const cy = 214;
        ctx.save();
        ctx.shadowColor = hexToRgba(accent, 0.42);
        ctx.shadowBlur = 38;
        fillRoundRect(ctx, cx - (size + framePad * 2) / 2, cy - (size + framePad * 2) / 2, size + framePad * 2, size + framePad * 2, 42, accent);
        ctx.shadowBlur = 0;
        ctx.drawImage(emb, cx - size / 2, cy - size / 2, size, size);
        ctx.restore();

        drawCenteredText(ctx, "YOUR " + data.year + " PERSONA", w / 2, 396, {
          family: "mono",
          weight: 500,
          size: 16,
          spacing: 3.6,
          color: accent,
        });

        const titleFit = fitText(ctx, String(data.persona.title).toUpperCase(), {
          family: "display",
          weight: 900,
          size: 124,
          color: PALETTE.text,
        }, w - 140, 56);
        drawCenteredText(ctx, titleFit.text, w / 2, 502, titleFit.opts);
      }
    }

    ctx.restore();
    drawFooterWordmark(ctx, w, h, isStory, beatAlpha);
    drawStoryProgressBar(ctx, w, isStory, 2, localT, accent, 1);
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
    const accent = data.accent || PALETTE.gold;

    // Accent bloom fading behind the entering static card
    drawBackdrop(ctx, w, h, accent, (1 - eased) * 1.1);

    const scale = lerp(0.92, 1.0, eased);
    const offsetY = lerp(isStory ? 44 : 26, 0, eased);
    ctx.save();
    ctx.globalAlpha = clamp01(u * 1.65);
    ctx.translate(w / 2, h / 2 + offsetY);
    ctx.scale(scale, scale);
    ctx.drawImage(cardCanvas, -w / 2, -h / 2, w, h);

    // Subtle luminous reveal edge sheen that vanishes by u = 1
    const ringAlpha = (1 - eased) * 0.5;
    if (ringAlpha > 0.01) {
      strokeRoundRect(ctx, -w / 2 + 2, -h / 2 + 2, w - 4, h - 4, 8, hexToRgba(accent, ringAlpha), isStory ? 6 : 4);
    }
    ctx.restore();

    // Fade out story progress bar smoothly during reveal entry
    const barAlpha = Math.max(0, 1 - u * 2.2);
    drawStoryProgressBar(ctx, w, isStory, 3, u, accent, barAlpha);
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
      drawBeatVolume(ctx, f.width, f.height, isStory, data, localT);
    } else if (timeMs < BEAT_TIMINGS.modelMix.end) {
      const localT = subProgress(timeMs, BEAT_TIMINGS.modelMix.start, BEAT_TIMINGS.modelMix.end);
      drawBeatModelMix(ctx, f.width, f.height, isStory, data, localT);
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
