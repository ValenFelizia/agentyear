const WrappedFlow = (function () {
  "use strict";

  const TIME_BANDS = [
    { id: "morning", label: "Morning", range: "05–11", hours: [5, 6, 7, 8, 9, 10, 11] },
    { id: "afternoon", label: "Afternoon", range: "12–17", hours: [12, 13, 14, 15, 16, 17] },
    { id: "evening", label: "Evening", range: "18–21", hours: [18, 19, 20, 21] },
    { id: "night", label: "Night", range: "22–04", hours: [22, 23, 0, 1, 2, 3, 4] },
  ];

  const LEGACY_FAMILY_LABELS = {
    opus: "Opus",
    sonnet: "Sonnet",
    haiku: "Haiku",
    fable: "Fable",
    gpt: "GPT",
    gemini: "Gemini",
    grok: "Grok",
    deepseek: "DeepSeek",
    kimi: "Kimi",
    glm: "GLM",
    minimax: "MiniMax",
    qwen: "Qwen",
    muse: "Muse",
    mistral: "Mistral",
    other: "Other",
  };

  const BUILD_NAMES = {
    "deepseek-v4-1-flash-1017": "deepseek-v4.1-flash",
  };
  const EXTRA_KNOWN_MODELS = ["grok-4.5", "composer-2.5"];
  const VARIANT_TAIL = /-(?:low|medium|high|xhigh|fast|thinking|free|tiered)$/;
  const DATED_TAIL = /(?:@\d{8}|-\d{8}|-\d{4}-\d{2}-\d{2})$/;
  const CATALOG_DEDUPE_TAIL = /-(?:highspeed|ultraspeed|preview|latest)$/;

  function timeOfDay(hour) {
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
    if (hour >= 5 && hour <= 11) return "morning";
    if (hour >= 12 && hour <= 17) return "afternoon";
    if (hour >= 18 && hour <= 21) return "evening";
    return "night";
  }

  function timeBand(id) {
    for (let i = 0; i < TIME_BANDS.length; i += 1) {
      if (TIME_BANDS[i].id === id) return TIME_BANDS[i];
    }
    return null;
  }

  function modelFamily(name) {
    const lower = String(name || "").trim().toLowerCase();
    if (lower.length === 0) return "other";
    if (/^(?:codex-|o\d)/.test(lower)) return "gpt";
    if (/^(?:mistral|ministral|codestral|magistral|devstral)(?:[-_\s]|$)/.test(lower)) return "mistral";
    const segments = lower.split(/[^a-z0-9]+/);
    for (let i = 0; i < segments.length; i += 1) {
      const segment = segments[i];
      if (segment === "opus") return "opus";
      if (segment === "sonnet") return "sonnet";
      if (segment === "haiku") return "haiku";
      if (segment === "fable") return "fable";
      if (segment === "gpt") return "gpt";
      if (segment === "gemini") return "gemini";
      if (segment === "grok") return "grok";
      if (segment === "deepseek") return "deepseek";
      if (segment === "kimi") return "kimi";
      if (segment === "glm") return "glm";
      if (segment === "minimax") return "minimax";
      if (/^qwen\d*$/.test(segment)) return "qwen";
      if (segment === "muse") return "muse";
      if (
        segment === "mistral" ||
        segment === "ministral" ||
        segment === "codestral" ||
        segment === "magistral" ||
        segment === "devstral"
      ) {
        return "mistral";
      }
    }
    return "other";
  }

  function buildCatalogIndex(catalog) {
    const byId = Object.create(null);
    const byLabel = Object.create(null);
    const known = Object.create(null);
    for (let i = 0; i < EXTRA_KNOWN_MODELS.length; i += 1) {
      known[EXTRA_KNOWN_MODELS[i]] = EXTRA_KNOWN_MODELS[i];
    }
    const list = Array.isArray(catalog) ? catalog : [];
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i];
      if (!entry || typeof entry.id !== "string") continue;
      const id = entry.id.trim().toLowerCase();
      if (!id) continue;
      byId[id] = entry;
      known[id] = id;
      if (typeof entry.label === "string" && entry.label.trim()) {
        byLabel[entry.label.trim().toLowerCase()] = entry;
      }
    }
    return { byId: byId, byLabel: byLabel, known: known };
  }

  function stripVariantOrDate(name) {
    let next = name;
    if (/-max$/.test(next) && !/-codex-max$/.test(next)) {
      next = next.slice(0, -4);
    } else {
      next = next.replace(VARIANT_TAIL, "");
    }
    return next.replace(DATED_TAIL, "");
  }

  function resolveKnownModel(rawLower, known) {
    let name = rawLower
      .replace(/^cursor-(?=grok-)/, "")
      .replace(/^claude-(\d+(?:\.\d+)?)-(opus|sonnet|haiku|fable)(?=-|$)/, "claude-$2-$1");
    for (;;) {
      if (BUILD_NAMES[name]) return BUILD_NAMES[name];
      const spellings = [
        name,
        name.replace(/(\d)-(?=\d)/g, "$1."),
        name.replace(/(\d)\.(?=\d)/g, "$1-"),
      ];
      for (let i = 0; i < spellings.length; i += 1) {
        if (known[spellings[i]]) return known[spellings[i]];
      }
      const shorter = stripVariantOrDate(name);
      if (shorter === name) return null;
      name = shorter;
    }
  }

  function displayModelNameLocal(raw, known) {
    const trimmed = String(raw || "").trim();
    const resolved = resolveKnownModel(trimmed.toLowerCase(), known);
    return resolved !== null ? resolved : trimmed;
  }

  function canonicalModelId(raw, catalog) {
    const index = catalog && catalog.known ? catalog : buildCatalogIndex(catalog);
    const trimmed = String(raw || "").trim();
    const byLabel = index.byLabel[trimmed.toLowerCase()];
    const base = byLabel ? byLabel.id : trimmed;
    let normalized = displayModelNameLocal(base, index.known).trim().toLowerCase();
    for (;;) {
      const shorter = normalized.replace(CATALOG_DEDUPE_TAIL, "");
      if (shorter === normalized) break;
      normalized = displayModelNameLocal(shorter, index.known).trim().toLowerCase();
    }
    return normalized;
  }

  /**
   * Two-tier grading matching `src/domain/quiz.ts`:
   * - "exact" when canonical normalized ids match
   * - "family" when both map to the same non-"other" family
   * - "miss" otherwise
   */
  function gradeModelGuess(guess, actualModel, catalog) {
    const trimmedGuess = String(guess || "").trim();
    const trimmedActual = String(actualModel || "").trim();
    if (!trimmedGuess || !trimmedActual) return "miss";
    if (trimmedGuess.toLowerCase() === "skip") return "miss";
    const index = catalog && catalog.known ? catalog : buildCatalogIndex(catalog);
    const normalizedGuess = canonicalModelId(trimmedGuess, index);
    const normalizedActual = canonicalModelId(trimmedActual, index);
    if (normalizedGuess === normalizedActual) return "exact";
    const guessFamily = modelFamily(normalizedGuess);
    const actualFamily = modelFamily(normalizedActual);
    if (guessFamily !== "other" && guessFamily === actualFamily) return "family";
    return "miss";
  }

  function modelDisplayLabel(raw, catalog) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return "";
    const index = catalog && catalog.known ? catalog : buildCatalogIndex(catalog);
    const lower = trimmed.toLowerCase();
    if (index.byLabel[lower]) return index.byLabel[lower].label;
    const canonical = canonicalModelId(trimmed, index);
    if (index.byId[canonical]) return index.byId[canonical].label;
    if (LEGACY_FAMILY_LABELS[lower]) return LEGACY_FAMILY_LABELS[lower];
    return trimmed;
  }

  function searchModelCatalog(query, catalog, quickPicks, limit) {
    const max = typeof limit === "number" && limit > 0 ? limit : 8;
    const list = Array.isArray(catalog) ? catalog : [];
    const picks = Array.isArray(quickPicks) ? quickPicks : [];
    const trimmed = String(query || "").trim().toLowerCase();
    if (!trimmed) {
      return (picks.length > 0 ? picks : list).slice(0, max);
    }
    const pickIds = Object.create(null);
    for (let i = 0; i < picks.length; i += 1) {
      if (picks[i] && picks[i].id) pickIds[picks[i].id] = true;
    }
    const tokens = trimmed.split(/[\s/_-]+/).filter(Boolean);
    const compactQuery = trimmed.replace(/[^a-z0-9.]+/g, "");
    const scored = [];
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i];
      if (!entry || !entry.id) continue;
      const id = entry.id.toLowerCase();
      const label = (entry.label || entry.id).toLowerCase();
      const provider = (entry.provider || "").toLowerCase();
      const family = (entry.family || "").toLowerCase();
      const haystack = label + " " + id + " " + provider + " " + family;
      const compactId = id.replace(/[^a-z0-9.]+/g, "");
      const compactLabel = label.replace(/[^a-z0-9.]+/g, "");

      let matched = true;
      for (let t = 0; t < tokens.length; t += 1) {
        const tok = tokens[t];
        if (haystack.indexOf(tok) === -1 && compactId.indexOf(tok) === -1 && compactLabel.indexOf(tok) === -1) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;

      let score = 0;
      if (id === trimmed || label === trimmed) score += 1000;
      else if (id.indexOf(trimmed) === 0 || label.indexOf(trimmed) === 0) score += 500;
      else if (compactId.indexOf(compactQuery) === 0 || compactLabel.indexOf(compactQuery) === 0) score += 350;
      else if (label.indexOf(trimmed) !== -1 || id.indexOf(trimmed) !== -1) score += 200;
      else score += 80;

      if (pickIds[entry.id]) score += 45;
      score -= Math.min(30, label.length * 0.3);
      scored.push({ entry: entry, score: score });
    }
    scored.sort(function (a, b) {
      return b.score - a.score || a.entry.label.localeCompare(b.entry.label);
    });
    return scored.slice(0, max).map(function (item) { return item.entry; });
  }

  function extractHourlyCounts(report) {
    if (report && report.persona && report.persona.evidence && report.persona.evidence.kind === "hours") {
      const s = report.persona.evidence.sessionsByHour;
      if (Array.isArray(s) && s.length === 24) return s.slice();
    }
    if (report && report.alternatePersona && report.alternatePersona.evidence && report.alternatePersona.evidence.kind === "hours") {
      const s = report.alternatePersona.evidence.sessionsByHour;
      if (Array.isArray(s) && s.length === 24) return s.slice();
    }
    return null;
  }

  function posNum(v) {
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
  }

  function resolveTotalTokens(report, helpers) {
    if (report && typeof report.totalTokens === "number" && Number.isFinite(report.totalTokens) && report.totalTokens > 0) {
      return report.totalTokens;
    }
    const t = (report && report.totals) || null;
    if (t && typeof t.totalTokens === "number" && Number.isFinite(t.totalTokens) && t.totalTokens > 0) {
      return t.totalTokens;
    }
    if (t) {
      const input = posNum(t.uncachedInputTokens) || posNum(t.inputTokens);
      const cacheRead = posNum(t.cachedInputTokens) || posNum(t.cacheReadTokens);
      const cacheWrite = posNum(t.cacheCreationTokens) || posNum(t.cacheWriteTokens);
      const output = posNum(t.outputTokens);
      const sum = input + cacheRead + cacheWrite + output;
      if (sum > 0) return sum;
    }
    return helpers.num(t && t.outputTokens);
  }

  function timeVoice(bandId, peakHourText) {
    switch (bandId) {
      case "night":
        return "Sleep was optional. " + peakHourText + " was your peak.";
      case "morning":
        return "Early shift. You peaked at " + peakHourText + ".";
      case "afternoon":
        return "Midday groove. Peak output hit at " + peakHourText + ".";
      case "evening":
        return "After-hours surge. You peaked at " + peakHourText + ".";
      default:
        return "Peak output hit at " + peakHourText + ".";
    }
  }

  function fmtHour(hour) {
    return Number.isInteger(hour) && hour >= 0 && hour < 24
      ? String(hour).padStart(2, "0") + ":00"
      : "";
  }

  function fmtRatioShort(v) {
    const n = typeof v === "number" && Number.isFinite(v) ? v : 0;
    return n >= 10 ? String(Math.round(n)) : String(Math.round(n * 10) / 10);
  }

  function standoutHeroFromNote(note, helpers) {
    const fmtCount = helpers.fmtCount;
    const fmtMultiple = helpers.fmtMultiple;
    switch (note.id) {
      case "multi-agent-days":
        return { kicker: "Double Booked", hero: fmtCount(note.value), unit: Math.round(note.value) === 1 ? "multi-agent day" : "multi-agent days" };
      case "peak-vs-typical":
        return { kicker: "Red Letter Day", hero: fmtRatioShort(note.value) + "×", unit: "your typical day" };
      case "concentration":
        return { kicker: "Crunch Time", hero: fmtCount(note.value), unit: Math.round(note.value) === 1 ? "day = 50% usage" : "days = 50% usage" };
      case "model-loyalty":
        return { kicker: "House Favorite", hero: Math.floor(helpers.num(note.value)) + "%", unit: "one model's share" };
      case "model-hopper":
        return { kicker: "Sampler", hero: fmtCount(note.value), unit: "models tried" };
      case "subscription-roi":
        return { kicker: "Season Pass", hero: fmtMultiple(helpers.num(note.value)), unit: "API value per dollar" };
      default:
        return { kicker: "Standout", hero: "", unit: "" };
    }
  }

  /**
   * Builds the ordered array of Wrapped beats for a report, skipping any beat whose data is absent.
   * Beat ids: "intro", "time", "model", "agent", "standout", "persona".
   */
  function buildWrappedBeats(report, options) {
    const opts = options || {};
    const hideUsd = Boolean(opts.hideUsd);
    const persona = opts.persona || report.persona;
    const helpers = opts.helpers;
    const quiz = report.studioQuiz || null;
    const questions = quiz && Array.isArray(quiz.questions) ? quiz.questions : [];
    const findQuestion = function (id) {
      for (let i = 0; i < questions.length; i += 1) {
        if (questions[i].id === id) return questions[i];
      }
      return null;
    };
    const guess = quiz && quiz.guess ? quiz.guess : null;
    const catalog = quiz && Array.isArray(quiz.catalog) ? quiz.catalog : [];
    const quickPicks = quiz && Array.isArray(quiz.quickPicks) ? quiz.quickPicks : [];
    const catalogIndex = buildCatalogIndex(catalog);

    const beats = [];

    // 1. Year Intro + Volume
    const totalTokens = resolveTotalTokens(report, helpers);
    const processedTokens = helpers.fmtTokens(totalTokens);
    beats.push({
      id: "intro",
      kind: "intro",
      title: String(report.year) + " Wrapped",
      year: report.year,
      span: helpers.fmtSpan(report.dateSpan && report.dateSpan.earliestDay, report.dateSpan && report.dateSpan.latestDay),
      totalTokens: totalTokens,
      processedTokens: processedTokens,
      outputTokens: helpers.fmtTokens(report.totals && report.totals.outputTokens),
      voice: "You pushed " + processedTokens + " tokens through your agents.",
      sessions: helpers.fmtCount(report.sessionCount),
      activeDays: helpers.fmtCount(report.activeDays),
      streakDays: helpers.num(report.longestStreakDays),
      accent: persona.accent,
    });

    // 2. Peak Hour (interactive guess -> immediate visual reveal)
    const peakHour = report.peakActivityHour;
    const peakPart = timeOfDay(peakHour);
    if (peakPart !== null) {
      const q = findQuestion("time");
      const preset = guess && guess.time && guess.time !== "skip" ? guess.time : null;
      const peakHourText = fmtHour(peakHour);
      beats.push({
        id: "time",
        kind: "guess",
        title: "Peak Hour",
        kicker: "Peak Hour",
        prompt: "When do you ship?",
        answer: peakPart,
        answerLabel: timeBand(peakPart).label,
        peakHour: peakHour,
        peakHourText: peakHourText,
        voice: timeVoice(peakPart, peakHourText),
        hourlyCounts: extractHourlyCounts(report),
        choices: TIME_BANDS.map(function (b) { return { id: b.id, label: b.label, range: b.range }; }),
        presetGuess: preset,
        detail: q ? q.detail : peakHourText,
      });
    }

    // 3. Model of the Year (interactive searchable picker -> immediate reveal)
    const topModel = report.topModel;
    if (topModel && typeof topModel.model === "string" && topModel.model.length > 0 && helpers.num(topModel.share) > 0) {
      const q = findQuestion("model");
      const answerModel = (q && q.answerModel) || topModel.model;
      const answerLabel = modelDisplayLabel(answerModel, catalogIndex);
      const shareText = helpers.fmtPct(topModel.share);
      let presetGuess = null;
      if (guess && guess.model && guess.model !== "skip") {
        if (quiz && quiz.modelGuess && typeof quiz.modelGuess.raw === "string") {
          presetGuess = quiz.modelGuess.raw;
        } else {
          presetGuess = guess.model;
        }
      }
      const topModels = (Array.isArray(report.models) ? report.models : [])
        .filter(function (m) { return m && helpers.num(m.share) > 0; })
        .slice(0, 3)
        .map(function (m) {
          return {
            model: m.model,
            label: modelDisplayLabel(m.model, catalogIndex),
            share: helpers.num(m.share),
            shareText: helpers.fmtPct(m.share),
          };
        });
      beats.push({
        id: "model",
        kind: "guess",
        title: "Model of the Year",
        kicker: "Model of the Year",
        prompt: "Your #1 model?",
        answer: answerModel,
        answerLabel: answerLabel,
        share: helpers.num(topModel.share),
        shareText: shareText,
        voice: answerLabel + " wrote " + shareText + " of your year.",
        topModels: topModels,
        catalog: catalog,
        quickPicks: quickPicks,
        catalogIndex: catalogIndex,
        presetGuess: presetGuess,
        presetGrade: guess && quiz && quiz.modelGuess ? quiz.modelGuess.grade : null,
      });
    }

    // 4. Top Agent (interactive guess -> immediate reveal; skipped if <2 agents have output)
    const activeProviders = (Array.isArray(report.providers) ? report.providers : [])
      .filter(function (p) { return p && helpers.num(p.tokens && p.tokens.outputTokens) > 0; });
    if (activeProviders.length >= 2) {
      const q = findQuestion("agent");
      const top = activeProviders[0];
      const topLabel = helpers.providerLabel(top.provider);
      const shareText = helpers.fmtPct(top.share);
      const preset = guess && guess.agent && guess.agent !== "skip" ? guess.agent : null;
      const choiceIds = q && Array.isArray(q.choices)
        ? q.choices.map(function (c) { return c.id; })
        : activeProviders.map(function (p) { return p.provider; });
      beats.push({
        id: "agent",
        kind: "guess",
        title: "Top Agent",
        kicker: "Top Agent",
        prompt: "Who carried your year?",
        answer: top.provider,
        answerLabel: topLabel,
        answerMark: helpers.providerMark(top.provider),
        share: helpers.num(top.share),
        shareText: shareText,
        voice: topLabel + " led at " + shareText + ". " + activeProviders.length + " agents split the year.",
        providers: activeProviders.map(function (p) {
          return {
            id: p.provider,
            label: helpers.providerLabel(p.provider),
            mark: helpers.providerMark(p.provider),
            share: helpers.num(p.share),
            shareText: helpers.fmtPct(p.share),
          };
        }),
        choices: choiceIds.map(function (id) {
          return {
            id: id,
            label: helpers.providerLabel(id),
            mark: helpers.providerMark(id),
          };
        }),
        presetGuess: preset,
      });
    }

    // 5. Standout Moment (strongest visible Fun Note or confirmed Subscription ROI; respects Hide USD)
    const notes = helpers.visibleNotes(report, hideUsd);
    const chosenNote = notes.find(function (n) { return n.restates !== persona.id; }) || notes[0] || null;
    const roi = !hideUsd && report.subscriptionRoi ? report.subscriptionRoi : null;
    if (chosenNote) {
      const heroInfo = standoutHeroFromNote(chosenNote, helpers);
      beats.push({
        id: "standout",
        kind: "standout",
        title: heroInfo.kicker,
        kicker: heroInfo.kicker,
        hero: heroInfo.hero,
        unit: heroInfo.unit,
        line: chosenNote.line,
        noteId: chosenNote.id,
        noteValue: helpers.num(chosenNote.value),
        roi: chosenNote.id === "subscription-roi" ? roi : null,
        accent: persona.accent,
      });
    } else if (roi) {
      const planLabels = roi.plans.map(function (p) { return p.label; })
        .filter(function (l, i, arr) { return arr.indexOf(l) === i; });
      const names = planLabels.length <= 2 ? planLabels.join(" + ") : planLabels.length + " plans";
      beats.push({
        id: "standout",
        kind: "standout",
        title: "Season Pass",
        kicker: "Season Pass",
        hero: helpers.fmtMultiple(roi.multiple),
        unit: "API value per dollar",
        line: "Paid " + (helpers.fmtUsd(roi.paidUsd) || "$0") + " for " + names + " vs " + (helpers.fmtUsd(roi.apiValueUsd) || "$0") + " at API prices.",
        noteId: "subscription-roi",
        noteValue: roi.multiple,
        roi: roi,
        accent: persona.accent,
      });
    }

    // 6. Persona Climax + Quiz Score -> Enter Studio
    beats.push({
      id: "persona",
      kind: "persona",
      title: persona.title,
      year: report.year,
      persona: persona,
      accent: persona.accent,
    });

    return beats;
  }

  function gradeBeat(beat, picked) {
    if (!beat || beat.kind !== "guess" || !picked || picked === "skip") return null;
    if (beat.id === "model") {
      // If this matches the server-computed preset guess, honor it or compute identically.
      const grade =
        beat.presetGuess && picked === beat.presetGuess && beat.presetGrade
          ? beat.presetGrade
          : gradeModelGuess(picked, beat.answer, beat.catalogIndex || beat.catalog);
      const pickedLabel = modelDisplayLabel(picked, beat.catalogIndex || beat.catalog);
      return {
        grade: grade,
        picked: picked,
        pickedLabel: pickedLabel,
        verdict: grade === "exact" ? "Nailed it" : grade === "family" ? "Close — same family" : "Plot twist",
      };
    }
    if (beat.id === "time") {
      const exact = picked === beat.answer;
      const band = timeBand(picked);
      return {
        grade: exact ? "exact" : "miss",
        picked: picked,
        pickedLabel: band ? band.label : picked,
        verdict: exact ? "Nailed it" : "Not this time",
      };
    }
    if (beat.id === "agent") {
      const exact = picked === beat.answer;
      let label = picked;
      for (let i = 0; i < beat.choices.length; i += 1) {
        if (beat.choices[i].id === picked) {
          label = beat.choices[i].label;
          break;
        }
      }
      return {
        grade: exact ? "exact" : "miss",
        picked: picked,
        pickedLabel: label,
        verdict: exact ? "Nailed it" : "Not this time",
      };
    }
    return null;
  }

  function computeQuizScore(beats, answers) {
    let right = 0;
    let close = 0;
    let total = 0;
    for (let i = 0; i < beats.length; i += 1) {
      const beat = beats[i];
      if (beat.kind !== "guess") continue;
      const picked = answers && answers[beat.id];
      if (!picked || picked === "skip") continue;
      const graded = gradeBeat(beat, picked);
      if (!graded) continue;
      total += 1;
      if (graded.grade === "exact") right += 1;
      else if (graded.grade === "family") close += 1;
    }
    return total > 0 ? { right: right, close: close, total: total } : null;
  }

  return {
    TIME_BANDS: TIME_BANDS,
    timeOfDay: timeOfDay,
    timeBand: timeBand,
    modelFamily: modelFamily,
    canonicalModelId: canonicalModelId,
    gradeModelGuess: gradeModelGuess,
    modelDisplayLabel: modelDisplayLabel,
    searchModelCatalog: searchModelCatalog,
    buildWrappedBeats: buildWrappedBeats,
    gradeBeat: gradeBeat,
    computeQuizScore: computeQuizScore,
  };
})();
