const CardRenderer = (function () {
  "use strict";

      const FORMATS = {
        horizontal: { width: 1200, height: 675, file: "" },
        story: { width: 1080, height: 1920, file: "-story" },
      };
      const C = {
        bg: "#0b0b0c",
        text: "#ecebe6",
        muted: "#9a978f",
        label: "#7d7a74",
        statKey: "#8a877f",
        axis: "#77746e",
        foot: "#837f77",
        rule: "#26252a",
        footRule: "#1d1c20",
        bar: "#2e2e33",
        cellIdle: "#1a1a1d",
        cellBase: "#17171a",
      };
      // Type themes: fonts and the type specs for persona titles, hero numbers and prose lines.
      // "poster" backs the Poster and Receipt themes; "boring-v0" is the launch look (Geist + Instrument Serif).
      const TYPE_THEMES = {
        poster: {
          families: {
            sans: '"Schibsted Grotesk", system-ui, sans-serif',
            mono: '"Martian Mono", ui-monospace, monospace',
            display: '"Big Shoulders Display", Impact, sans-serif',
          },
          upperTitles: true,
          eyebrowGap: 10,
          titleH: { max: 96, min: 60, weight: 800, family: "display", spacingEm: 0, lineHeightEm: 0.92 },
          titleS: { size: 150, weight: 800, family: "display", lineHeight: 150 * 0.9 },
          heroH: { size: 140, weight: 900, family: "display", lineHeight: 140 * 0.82 },
          heroS: { size: 260, weight: 900, family: "display", lineHeight: 260 * 0.8 },
          heroTechH: { size: 136, weight: 900, family: "display", lineHeight: 136 * 0.82 },
          heroTechS: { size: 250, weight: 900, family: "display", lineHeight: 250 * 0.8 },
          prose: { family: "sans", weight: 500 },
        },
        "boring-v0": {
          families: {
            sans: '"Geist", system-ui, sans-serif',
            mono: '"Geist Mono", ui-monospace, monospace',
            display: '"Instrument Serif", Georgia, serif',
          },
          upperTitles: false,
          eyebrowGap: 0,
          titleH: { max: 74, min: 52, weight: 400, family: "display", spacingEm: -0.01, lineHeightEm: 0.95 },
          titleS: { size: 124, weight: 400, family: "display", spacing: -1.24, lineHeight: 124 * 0.92 },
          heroH: { size: 116, weight: 600, spacing: -116 * 0.05, lineHeight: 116 * 0.9 },
          heroS: { size: 212, weight: 600, spacing: -212 * 0.055, lineHeight: 212 * 0.85 },
          heroTechH: { size: 112, weight: 600, spacing: -112 * 0.05, lineHeight: 112 * 0.9 },
          heroTechS: { size: 204, weight: 600, spacing: -204 * 0.055, lineHeight: 204 * 0.88 },
          prose: { family: "display", weight: 400 },
        },
        terminal: {
          families: {
            sans: '"Geist Mono", ui-monospace, monospace',
            mono: '"Geist Mono", ui-monospace, monospace',
            display: '"Geist Mono", ui-monospace, monospace',
          },
          upperTitles: true,
          eyebrowGap: 8,
          titleH: { max: 44, min: 28, weight: 500, family: "mono", spacingEm: 0, lineHeightEm: 1.1 },
          titleS: { size: 72, weight: 500, family: "mono", lineHeight: 72 * 1.1 },
          heroH: { size: 92, weight: 500, family: "mono", lineHeight: 92 * 1.12 },
          heroS: { size: 156, weight: 500, family: "mono", lineHeight: 156 * 1.14 },
          heroTechH: { size: 92, weight: 500, family: "mono", lineHeight: 92 * 1.12 },
          heroTechS: { size: 156, weight: 500, family: "mono", lineHeight: 156 * 1.14 },
          prose: { family: "mono", weight: 400 },
        },
      };
      // Swapped by renderCard for the active theme; the draw functions read these.
      let TYPE = TYPE_THEMES.poster;
      let FAMILY = TYPE.families;
      const PROVIDERS = /*@providers*/;
      const TOKEN_BUCKETS = [
        { key: "cache-read", field: "cachedInputTokens", label: "Cache read", color: "#6d8f7b" },
        { key: "uncached-input", field: "uncachedInputTokens", label: "Uncached input", color: "#86a9b8" },
        { key: "cache-write", field: "cacheCreationTokens", label: "Cache write", color: "#c29b73" },
        { key: "output", field: "outputTokens", label: "Output", color: C.text },
      ];
      const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

      // ---------- formatting ----------

      function fmtTokens(n) {
        const v = typeof n === "number" && Number.isFinite(n) ? n : 0;
        if (v >= 1e9) return (v / 1e9).toFixed(2) + "B";
        if (v >= 1e6) return (v / 1e6).toFixed(v >= 100e6 ? 0 : 1) + "M";
        if (v >= 1e3) return (v / 1e3).toFixed(v >= 100e3 ? 0 : 1) + "K";
        return Math.round(v).toLocaleString("en-US");
      }
      function num(n) {
        return typeof n === "number" && Number.isFinite(n) ? n : 0;
      }
      function fmtCount(n) {
        return Math.round(num(n)).toLocaleString("en-US");
      }
      function fmtUsd(n) {
        if (typeof n !== "number" || !Number.isFinite(n)) return null;
        if (n >= 100) return "$" + Math.round(n).toLocaleString("en-US");
        return "$" + n.toFixed(2);
      }
      function fmtPct(ratio) {
        const v = num(ratio);
        if (v > 0 && v < 0.005) return "<1%";
        return Math.round(v * 100) + "%";
      }
      function fmtHour(hour) {
        return Number.isInteger(hour) && hour >= 0 && hour < 24 ? String(hour).padStart(2, "0") + ":00" : null;
      }
      function fmtDay(isoDay) {
        const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(isoDay || "");
        return m ? MONTHS[Number(m[1]) - 1] + " " + Number(m[2]) : "";
      }
      function fmtSpan(earliest, latest) {
        const a = fmtDay(earliest);
        const b = fmtDay(latest);
        if (!a && !b) return "";
        return !b || a === b ? a || b : a + " to " + b;
      }
      function providerLabel(id) {
        return PROVIDERS[id] ? PROVIDERS[id].label : String(id);
      }
      function providerMark(id) {
        return PROVIDERS[id] || { color: C.muted };
      }
      function fmtMultiple(ratio) {
        return (ratio >= 10 ? String(Math.round(ratio)) : ratio.toFixed(1)) + "×";
      }
      // "2026-07","2026-08","2026-09","2026-11" -> "Jul–Sep, Nov"
      function fmtMonths(months) {
        const idx = months.map(function (m) { return Number(m.slice(5, 7)) - 1; }).sort(function (a, b) { return a - b; });
        const runs = [];
        idx.forEach(function (i) {
          const last = runs[runs.length - 1];
          if (last && last[1] === i - 1) last[1] = i;
          else runs.push([i, i]);
        });
        return runs.map(function (r) {
          return r[0] === r[1] ? MONTHS[r[0]] : MONTHS[r[0]] + "–" + MONTHS[r[1]];
        }).join(", ");
      }
      function planCatalog(report) {
        const plans = report && report.studioPlans;
        return plans && plans.catalog ? plans.catalog : { asOfLabel: "", plans: [] };
      }
      function article(title) {
        return /^[aeiou]/i.test(title) ? "an" : "a";
      }

      // ---------- card model: every string and series the card draws ----------

      function buildCoverage(report) {
        const coverage = (Array.isArray(report.coverage) ? report.coverage : []).map(function (c) {
          return providerLabel(c.provider) + " " + (fmtSpan(c.earliestDay, c.latestDay) || "none") + (c.partial ? " (partial)" : "");
        });
        return coverage.length > 0 ? "Coverage: " + coverage.join(" · ") : "Coverage: no agent history found";
      }
      function hasPartialHistory(report) {
        return (Array.isArray(report.coverage) ? report.coverage : []).some(function (c) { return c.partial; });
      }
      // The one small line of context a card may carry; the full coverage and notes sit below the card in the studio.
      function cardFootnote(report, view) {
        const partial = hasPartialHistory(report);
        if (view === "api-cost") return "* Estimates at API list prices" + (partial ? " · partial history" : "");
        return partial ? "* Partial history" : null;
      }

      function fmtCents(cents) {
        return (cents < 0 ? "-$" : "$") + (Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
      // Snaps float noise first, so $0.145 is 14.5 cents and rounds up instead of to 14.499999.
      function exactCents(usd) {
        return Math.round(usd * 1e8) / 1e6;
      }
      function finiteOrNull(n) {
        return typeof n === "number" && Number.isFinite(n) ? n : null;
      }

      // Lines are priced before cache and rounded by largest remainder, so on paper they add up to the
      // subtotal to the cent, and subtotal minus the cache discount is exactly the total.
      function buildReceiptMoney(report, hideUsd) {
        const rows = (Array.isArray(report.providers) ? report.providers : [])
          .filter(function (p) { return num(p.totalTokens) > 0; })
          .slice()
          .sort(function (a, b) { return num(b.totalTokens) - num(a.totalTokens); });
        const exact = rows.map(function (p) {
          const cost = finiteOrNull(p.costUsd);
          return cost === null ? null : exactCents(Math.max(0, cost + num(p.cacheSavingsUsd)));
        });
        const totalUsd = finiteOrNull(report.costUsd);
        const total = totalUsd === null ? null : Math.round(exactCents(totalUsd));
        const subtotal = totalUsd === null ? null : Math.round(exactCents(totalUsd + num(report.cacheSavingsUsd)));
        const discount = subtotal === null ? 0 : subtotal - total;
        const cents = exact.map(function (v) { return v === null ? null : Math.floor(v); });
        if (subtotal !== null) {
          const priced = exact.map(function (v, i) { return i; }).filter(function (i) { return exact[i] !== null; })
            .sort(function (a, b) { return (exact[b] - cents[b]) - (exact[a] - cents[a]); });
          let left = subtotal - priced.reduce(function (sum, i) { return sum + cents[i]; }, 0);
          for (let k = 0; left > 0 && k < priced.length && exact[priced[k]] > cents[priced[k]]; k += 1, left -= 1) cents[priced[k]] += 1;
        }
        return {
          lineItems: rows.map(function (p, i) {
            return {
              label: providerLabel(p.provider),
              tokens: fmtTokens(p.totalTokens),
              price: hideUsd ? null : (cents[i] === null ? "—" : fmtCents(cents[i])),
            };
          }),
          bill: hideUsd ? null : {
            subtotal: subtotal === null ? "—" : fmtCents(subtotal),
            discount: subtotal !== null && discount > 0 ? fmtCents(-discount) : null,
            total: total === null ? "—" : fmtCents(total),
          },
        };
      }

      // Notes that may show at all: Hide USD drops every note resting on USD amounts.
      function visibleNotes(report, hideUsd) {
        const notes = Array.isArray(report.notes) ? report.notes : [];
        return notes.filter(function (n) { return n && typeof n.line === "string" && n.line && !(hideUsd && n.citesUsd); });
      }
      // The strongest visible note that adds a fact beyond the persona on the card. For the
      // report's own persona with USD shown this is report.selectedNote; otherwise the same rule
      // falls through to the next qualifying note, so a hidden note never leaves the slot empty.
      function noteFor(report, persona, hideUsd) {
        const note = visibleNotes(report, hideUsd).find(function (n) { return n.restates !== persona.id; });
        return note || null;
      }

      // A note played as the character's ability: a name, the note's own number and its line.
      const ABILITIES = {
        "multi-agent-days": { name: "Double Booked", power: function (v) { return fmtDays(v); } },
        "peak-vs-typical": { name: "Red Letter Day", power: function (v) { return fmtRatio(v) + "×"; } },
        "concentration": { name: "Crunch Time", power: function (v) { return fmtDays(v); } },
        "model-loyalty": { name: "House Favorite", power: function (v) { return Math.floor(num(v)) + "%"; } },
        "model-hopper": { name: "Sampler", power: function (v) { return fmtCount(v) + " models"; } },
        "subscription-roi": { name: "Season Pass", power: function (v) { return fmtRatio(v) + "×"; } },
      };
      function fmtDays(v) {
        return fmtCount(v) + (Math.round(num(v)) === 1 ? " day" : " days");
      }
      function abilityFrom(note) {
        if (!note) return null;
        const ability = ABILITIES[note.id];
        return { name: ability ? ability.name : "Field Note", power: ability ? ability.power(note.value) : "", line: note.line };
      }

      // `quizScore` is { right, total } once the studio's persona quiz has been played.
      function buildCard(report, persona, hideUsd, format, quizScore) {
        const providers = Array.isArray(report.providers) ? report.providers.filter(function (p) { return num(p.share) > 0; }) : [];
        const activity = [
          ["Sessions", fmtCount(report.sessionCount)],
          ["Active days", fmtCount(report.activeDays)],
          ["Best streak", fmtCount(report.longestStreakDays) + (report.longestStreakDays === 1 ? " day" : " days")],
          ["Peak activity hour", fmtHour(report.peakActivityHour) ?? "—"],
          ["Longest stretch", formatActiveDuration(report.longestStretch?.durationMs) ?? "—"],
          ["Top model", report.topModel?.model ?? "—"],
        ];
        const stats = activity.slice();
        const money = buildReceiptMoney(report, hideUsd);
        const note = noteFor(report, persona, hideUsd);
        if (!hideUsd) stats.push(["Est. API value", fmtUsd(report.costUsd) ?? "—"]);
        if (!hideUsd && format === "story") stats.push(["Cache savings", fmtUsd(report.cacheSavingsUsd) ?? "—"]);
        return {
          year: report.year,
          span: fmtSpan(report.dateSpan && report.dateSpan.earliestDay, report.dateSpan && report.dateSpan.latestDay) || "No sessions yet",
          persona: persona,
          hero: fmtTokens(report.totals && report.totals.outputTokens),
          stats: stats,
          activityStats: activity,
          lineItems: money.lineItems,
          processed: fmtTokens(report.totalTokens),
          bill: money.bill,
          mix: agentMix(providers),
          agentCount: providers.length,
          topModels: (Array.isArray(report.models) ? report.models : []).slice(0, 3).map(function (m) {
            return { model: m.model, share: num(m.share) };
          }),
          note: note ? note.line : null,
          ability: abilityFrom(note),
          quiz: quizScore ? "Guessed " + fmtCount(quizScore.right) + " of " + fmtCount(quizScore.total) : null,
          coverage: buildCoverage(report),
          footnote: cardFootnote(report, "persona"),
        };
      }

      function fmtRatio(ratio) {
        const v = num(ratio);
        return v >= 10 ? String(Math.round(v)) : String(Math.round(v * 10) / 10);
      }
      // One wording for the card, its exports and What's on this card.
      function dailyPeakLine(report) {
        const peak = report.dailyPeak;
        if (!peak || !(num(peak.totalTokens) > 0) || !fmtDay(peak.localDay)) return null;
        const amount = fmtTokens(peak.totalTokens) + " tokens on " + fmtDay(peak.localDay);
        const comparison = typeof peak.ratio === "number" && Number.isFinite(peak.ratio) && peak.ratio > 0
          ? ", " + fmtRatio(peak.ratio) + "× your typical day"
          : "";
        if (peak.qualifier === "highest-observed") return "Highest observed day: " + amount + comparison + ".";
        return comparison ? amount + comparison + "." : "Busiest day: " + amount + ".";
      }

      function buildNumbersCard(report, persona, hideUsd, period, format) {
        const t = report.totals || {};
        const uncached = num(t.uncachedInputTokens);
        const cacheRead = num(t.cachedInputTokens);
        const cacheWrite = num(t.cacheCreationTokens);
        const output = num(t.outputTokens);
        const totalTokens = typeof report.totalTokens === "number" && Number.isFinite(report.totalTokens)
          ? report.totalTokens
          : uncached + cacheRead + cacheWrite + output;
        const inputTotal = uncached + cacheRead + cacheWrite;
        const cacheInsight = inputTotal > 0
          ? fmtPct(cacheRead / inputTotal) + " of what your agents read came from cache."
          : null;

        const activeProviders = (Array.isArray(report.providers) ? report.providers : [])
          .filter(function (p) { return num(p.totalTokens) > 0; })
          .slice()
          .sort(function (a, b) {
            return num(b.totalTokens) - num(a.totalTokens) || (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0);
          });

        const agents = activeProviders.map(function (p) {
          const tokens = num(p.totalTokens);
          const share = totalTokens > 0 ? tokens / totalTokens : 0;
          const sessions = num(p.sessionCount);
          const costUsd = typeof p.costUsd === "number" && Number.isFinite(p.costUsd) ? p.costUsd : null;
          return {
            id: p.provider,
            label: providerLabel(p.provider),
            mark: providerMark(p.provider),
            sessions: sessions,
            sessionsText: fmtCount(sessions) + (sessions === 1 ? " session" : " sessions"),
            tokens: tokens,
            tokensText: fmtTokens(tokens),
            share: share,
            shareText: fmtPct(share),
            costUsd: costUsd,
            fullyPriced: costUsd !== null && num(p.unpricedSessionCount) === 0,
            costText: hideUsd ? null : (fmtUsd(costUsd) ?? "—"),
          };
        });

        let costInsight = null;
        if (!hideUsd && totalTokens > 0) {
          const priced = agents.filter(function (a) { return a.costUsd !== null && a.costUsd >= 0 && a.share > 0; });
          const totalCost = priced.reduce(function (sum, a) { return sum + a.costUsd; }, 0);
          if (priced.length >= 2 && totalCost > 0) {
            let best = null;
            // An agent with unpriced sessions would look cheaper than it is, so it can never be the one credited.
            priced.filter(function (a) { return a.fullyPriced; }).forEach(function (a) {
              const costShare = a.costUsd / totalCost;
              const ratio = costShare / a.share;
              if (!best || ratio < best.ratio) {
                best = { agent: a, tokenShare: a.share, costShare: costShare, ratio: ratio };
              }
            });
            if (best && best.ratio < 0.5) {
              costInsight =
                best.agent.label + " handled " + fmtPct(best.tokenShare) +
                " of the tokens for " + fmtPct(best.costShare) + " of the bill.";
            }
          }
        }

        const monthly = period === "month";
        const periods = (monthly ? report.byMonth : report.byWeek) || [];
        const bars = periods.map(function (b) {
          const providerTokens = b.providerTokens || {};
          return {
            total: num(b.totalTokens),
            partial: Array.isArray(b.partialProviders) && b.partialProviders.length > 0,
            segments: agents
              .map(function (a) { return { id: a.id, mark: a.mark, tokens: num(providerTokens[a.id]) }; })
              .filter(function (seg) { return seg.tokens > 0; }),
          };
        });
        const maxBarTokens = bars.reduce(function (max, bar) { return Math.max(max, bar.total); }, 0);
        const peakLine = dailyPeakLine(report);
        // The period holding the day the peak line names, which need not be the tallest one.
        const peakDay = peakLine ? report.dailyPeak.localDay : null;
        const peakBarIndex = peakDay
          ? periods.findIndex(function (b) { return b.startDay <= peakDay && peakDay <= b.endDay; })
          : -1;

        const monthBarIndexes = MONTHS.map(function (_, i) {
          if (monthly) return i;
          const first = report.year + "-" + String(i + 1).padStart(2, "0") + "-01";
          return periods.findIndex(function (b) { return b.startDay <= first && first <= b.endDay; });
        });

        const partialIds = new Set();
        periods.forEach(function (b) { (b.partialProviders || []).forEach(function (id) { partialIds.add(id); }); });
        const historyCutoff = (report.coverage || []).reduce(function (latest, c) {
          return partialIds.has(c.provider) && c.earliestDay && c.earliestDay > latest ? c.earliestDay : latest;
        }, "");
        const partialCaption = historyCutoff
          ? "No full history before " + MONTHS[Number(historyCutoff.slice(5, 7)) - 1] + " " + Number(historyCutoff.slice(8, 10))
          : null;

        const buckets = TOKEN_BUCKETS.map(function (b) {
          const tokens = num(t[b.field]);
          return { key: b.key, label: b.label, tokens: tokens, tokensText: fmtTokens(tokens), color: b.color };
        }).filter(function (b) { return b.tokens > 0; });

        let readWriteInsight = null;
        const readsPerWrite = output > 0 ? Math.round(inputTotal / output) : 0;
        if (readsPerWrite >= 1) {
          const n = readsPerWrite;
          readWriteInsight = "Read " + fmtCount(n) + (n === 1 ? " token" : " tokens") + " for every one written.";
        }

        // Story has room for a primary and a secondary sentence; Horizontal shows every insight in its own slot.
        const insights = [
          { label: "Cache insight", text: cacheInsight },
          { label: "Cost insight", text: costInsight },
          { label: "Daily peak", text: peakLine },
          { label: "Read/write insight", text: readWriteInsight },
        ].filter(function (i) { return i.text; });
        const storyInsights = insights.filter(function (i) { return i.label !== "Read/write insight"; }).slice(0, 2);

        const sessionCount = num(report.sessionCount);
        return {
          year: report.year,
          span: fmtSpan(report.dateSpan && report.dateSpan.earliestDay, report.dateSpan && report.dateSpan.latestDay) || "No sessions yet",
          accent: persona.accent,
          eyebrow: "Your " + report.year + " in numbers",
          hero: fmtTokens(totalTokens),
          heroSubline: "tokens processed across " + fmtCount(sessionCount) + (sessionCount === 1 ? " session" : " sessions"),
          cacheInsight: cacheInsight,
          agents: agents,
          hideUsd: Boolean(hideUsd),
          costInsight: costInsight,
          monthly: monthly,
          chartLabel: monthly ? "Monthly processed tokens" : "Weekly processed tokens",
          peakLine: peakLine,
          insights: format === "story" ? storyInsights : insights,
          bars: bars,
          maxBarTokens: maxBarTokens,
          peakBarIndex: peakBarIndex,
          // Story drops the peak sentence, so the accented bar carries its own label.
          peakLabel: peakBarIndex >= 0 ? fmtDay(peakDay) + " · " + fmtTokens(report.dailyPeak.totalTokens) : null,
          monthBarIndexes: monthBarIndexes,
          partialCaption: partialCaption,
          buckets: buckets,
          readWriteInsight: readWriteInsight,
          coverage: buildCoverage(report),
          footnote: cardFootnote(report, "numbers"),
        };
      }

      // The estimate and the difference round like the other cards print them; the comparison is their sum,
      // so the printed amounts always add up.
      function buildApiCostCard(report, persona) {
        const cmp = report.studioApiCost || { kind: "unpriced" };
        const span = fmtSpan(report.dateSpan && report.dateSpan.earliestDay, report.dateSpan && report.dateSpan.latestDay);
        const estimate = cmp.kind === "unpriced" ? null : cmp.estimatedUsd;
        const whole = cmp.kind === "compared" ? cmp.cacheReadsAsInputUsd >= 100 : num(estimate) >= 100;
        const round = function (usd) { return whole ? Math.round(usd) : Math.round(usd * 100) / 100; };
        const usd = function (n) {
          return whole ? "$" + n.toLocaleString("en-US") : "$" + n.toFixed(2);
        };
        const shownEstimate = estimate === null ? null : round(estimate);
        const difference = cmp.kind === "compared" ? round(cmp.differenceUsd) : null;
        const shownIfUncached = difference === null ? null : round(shownEstimate + difference);

        let callout;
        if (cmp.kind === "unpriced") {
          callout = "No session in this range used a model with known API pricing, so there is no estimate.";
        } else if (difference === null) {
          callout = "The cache comparison is unavailable for this usage.";
        } else if (difference > 0) {
          callout = "Cheaper cache reads cut the estimate by " + usd(difference) + ".";
        } else {
          callout = "No difference. Billing cache reads as regular input adds " + usd(0) + ".";
        }

        const notes = ["Both amounts are estimates at public API list prices."];
        const unpriced = num(report.unpricedSessionCount);
        if (cmp.kind !== "unpriced" && unpriced > 0) {
          notes.push("Leaves out " + fmtCount(unpriced) + (unpriced === 1 ? " session" : " sessions") + " on models without known pricing.");
        }
        const reported = cmp.kind === "compared" ? cmp.reportedCostProviders.map(providerLabel) : [];
        if (reported.length > 0) {
          notes.push(reported.join(", ") + " cost is reported without a cache split and counts the same on both lines.");
        }
        const partial = (Array.isArray(report.coverage) ? report.coverage : [])
          .filter(function (c) { return c.partial; })
          .map(function (c) { return providerLabel(c.provider); });
        if (partial.length > 0) {
          notes.push("Logs are incomplete for " + partial.join(", ") + ".");
        }

        const roi = report.subscriptionRoi;
        // Under $10 keeps its cents, so a small positive amount never reads as "$0".
        const paidCents = !whole || (roi !== null && roi !== undefined && roi.paidUsd < 10);
        const paid = roi && shownEstimate !== null
          ? (paidCents ? Math.round(roi.paidUsd * 100) / 100 : Math.round(roi.paidUsd))
          : null;
        const paidUsd = function (n) { return paidCents ? "$" + n.toFixed(2) : usd(n); };
        // The ROI card has two bars, scaled by the two amounts it shows.
        const max = paid !== null
          ? Math.max(num(shownEstimate), paid)
          : Math.max(num(shownEstimate), num(shownIfUncached));
        const row = function (label, shown, color, format) {
          return {
            label: label,
            available: shown !== null,
            amount: shown === null ? "Unavailable" : (format || usd)(shown),
            share: shown !== null && max > 0 ? shown / max : 0,
            color: color,
          };
        };
        if (paid !== null) {
          const labels = roi.plans.map(function (p) { return p.label; })
            .filter(function (l, i, all) { return all.indexOf(l) === i; });
          const names = labels.length <= 2 ? labels.join(" + ") : labels.length + " plans";
          // From the amounts on the card, so the multiple matches what readers can check.
          const multiple = shownEstimate / paid;
          const times = fmtMultiple(multiple);
          const roiNotes = ["The API amount is an estimate at public API list prices."].concat(notes.slice(1).filter(function (n) {
            return n.indexOf("without a cache split") === -1;
          }));
          if (difference !== null && difference > 0) {
            roiNotes.push("Billing cache reads as regular input would add " + usd(difference) + ".");
          }
          roiNotes.push("Plan prices are US list prices (" + planCatalog(report).asOfLabel + ") or your own edits.");
          return {
            year: report.year,
            span: span || "No sessions yet",
            accent: persona.accent,
            eyebrow: "Estimated API cost",
            hero: usd(shownEstimate),
            heroSubline: "Estimate for " + (span ? span + ", " + report.year : String(report.year)),
            rowsLabel: "What you paid vs. API list prices",
            rows: [
              row("Paid for plans", paid, C.text, paidUsd),
              row("Same usage at API prices", shownEstimate, persona.accent),
            ],
            plans: roi.plans.map(function (p) {
              return p.label + " · " + fmtMonths(p.months) + " · " + fmtUsd(p.monthlyUsd) + "/mo";
            }),
            difference: difference === null ? null : usd(difference),
            callout: multiple >= 1
              ? "You paid " + paidUsd(paid) + " for " + names + ". API prices come to " + times + " that."
              : "You paid " + paidUsd(paid) + " for " + names + ", more than this usage would cost at API prices.",
            notes: roiNotes,
            shareText: "My " + report.year + " with AI coding agents: " + paidUsd(paid) + " in plans, " + usd(shownEstimate) +
              " of usage at API prices" + (multiple >= 1 ? ", " + times + " what I paid" : "") + ". Get yours: npx agentyear",
            coverage: buildCoverage(report),
            footnote: cardFootnote(report, "api-cost"),
          };
        }
        const shareText = shownEstimate === null
          ? null
          : "My " + report.year + " with AI coding agents: an estimated " + usd(shownEstimate) + " in API cost" +
            (shownIfUncached === null ? "" : ", or " + usd(shownIfUncached) + " if cache reads were billed as regular input") +
            ". Get yours: npx agentyear";
        return {
          year: report.year,
          span: span || "No sessions yet",
          accent: persona.accent,
          eyebrow: "Estimated API cost",
          hero: shownEstimate === null ? "Unavailable" : usd(shownEstimate),
          heroSubline: "Estimate for " + (span ? span + ", " + report.year : String(report.year)),
          rowsLabel: "Same usage, cache reads billed two ways",
          plans: null,
          rows: [
            row("Estimated API cost", shownEstimate, persona.accent),
            row("If cache reads were billed as regular input", shownIfUncached, C.muted),
          ],
          difference: difference === null ? null : usd(difference),
          callout: callout,
          notes: notes,
          shareText: shareText,
          coverage: buildCoverage(report),
          footnote: cardFootnote(report, "api-cost"),
        };
      }

      // ---------- canvas text primitives ----------

      function setFont(ctx, o) {
        ctx.font = (o.weight || 400) + " " + o.size + "px " + FAMILY[o.family || "sans"];
        ctx.letterSpacing = (o.spacing || 0) + "px";
      }
      function width(ctx, str, o) {
        setFont(ctx, o);
        return ctx.measureText(str).width;
      }
      /** CSS-style line box: returns the baseline for a line whose box starts at `top`. */
      function baseline(ctx, o, top, lineHeight) {
        setFont(ctx, o);
        const m = ctx.measureText("Hg");
        const ascent = m.fontBoundingBoxAscent || o.size * 0.92;
        const descent = m.fontBoundingBoxDescent || o.size * 0.24;
        const lh = lineHeight || ascent + descent;
        return top + (lh - ascent - descent) / 2 + ascent;
      }
      function normalLineHeight(ctx, o) {
        setFont(ctx, o);
        const m = ctx.measureText("Hg");
        return (m.fontBoundingBoxAscent || o.size * 0.92) + (m.fontBoundingBoxDescent || o.size * 0.24);
      }
      function draw(ctx, str, x, top, o) {
        const y = baseline(ctx, o, top, o.lineHeight);
        setFont(ctx, o);
        ctx.fillStyle = o.color || C.text;
        ctx.textAlign = o.align || "left";
        ctx.textBaseline = "alphabetic";
        let out = str;
        if (o.maxWidth && ctx.measureText(out).width > o.maxWidth) {
          while (out.length > 1 && ctx.measureText(out + "…").width > o.maxWidth) out = out.slice(0, -1);
          out = out.trimEnd() + "…";
        }
        ctx.fillText(out, x, y);
        return ctx.measureText(out).width;
      }
      // Shrinks a one-line style until `str` fits o.maxWidth, down to minSize; draw() ellipsizes past that.
      function fitLine(ctx, str, o, minSize) {
        let size = o.size;
        while (size > minSize && width(ctx, str, Object.assign({}, o, { size: size })) > o.maxWidth) size -= 0.5;
        return Object.assign({}, o, { size: size });
      }
      function wrap(ctx, str, maxWidth, o, separator = " ") {
        setFont(ctx, o);
        const lines = [];
        let line = "";
        str.split(separator).forEach(function (word) {
          const next = line ? line + separator + word : word;
          if (line && ctx.measureText(next).width > maxWidth) {
            lines.push(line);
            line = word;
          } else {
            line = next;
          }
        });
        if (line) lines.push(line);
        return lines;
      }
      // Keeps the greedy line count but narrows the measure until one more line would appear,
      // so lines even out and a lone last word becomes rare.
      function wrapBalanced(ctx, str, maxWidth, o) {
        const count = wrap(ctx, str, maxWidth, o).length;
        let lo = 0, hi = maxWidth;
        while (hi - lo > 1) {
          const mid = (lo + hi) / 2;
          if (wrap(ctx, str, mid, o).length > count) lo = mid;
          else hi = mid;
        }
        return wrap(ctx, str, hi, o);
      }
      function rule(ctx, x, y, w, color) {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, w, 1);
      }
      function roundRect(ctx, x, y, w, h, r, color) {
        if (w <= 0 || h <= 0) return;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
        ctx.fill();
      }
      function dot(ctx, x, top, o, color) {
        const lh = o.lineHeight || normalLineHeight(ctx, o);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x + o.size * 0.32, top + lh / 2, o.size * 0.32, 0, Math.PI * 2);
        ctx.fill();
        return o.size * 0.64;
      }
      function providerFill(ctx, mark, x, y, w, sideEdge = 0) {
        if (!mark.split && !sideEdge) return mark.color;
        const fill = ctx.createLinearGradient(x, y, x + w, y);
        const left = mark.split || mark.color;
        const inset = sideEdge / w;
        fill.addColorStop(0, sideEdge ? mark.edge : left);
        if (sideEdge) {
          fill.addColorStop(inset, mark.edge);
          fill.addColorStop(inset, left);
        }
        fill.addColorStop(0.5, left);
        fill.addColorStop(0.5, mark.color);
        if (sideEdge) {
          fill.addColorStop(1 - inset, mark.color);
          fill.addColorStop(1 - inset, mark.edge);
        }
        fill.addColorStop(1, sideEdge ? mark.edge : mark.color);
        return fill;
      }
      function drawProviderMark(ctx, mark, x, y, w, h, radius) {
        if (w <= 0 || h <= 0) return;
        if (radius === 0) {
          // Side edges preserve the dark center even on one-pixel weekly slices.
          ctx.fillStyle = providerFill(ctx, mark, x, y, w, mark.edge ? Math.min(1, w / 4) : 0);
          ctx.fillRect(x, y, w, h);
          if (mark.edge && h >= 3) {
            ctx.fillStyle = mark.edge;
            ctx.fillRect(x, y, w, 1);
            ctx.fillRect(x, y + h - 1, w, 1);
          }
          return;
        }
        if (mark.edge) {
          const inset = Math.min(1, w / 4, h / 4);
          roundRect(ctx, x, y, w, h, radius, mark.edge);
          x += inset;
          y += inset;
          w -= inset * 2;
          h -= inset * 2;
          radius -= inset;
        }
        const fill = providerFill(ctx, mark, x, y, w);
        roundRect(ctx, x, y, w, h, radius, fill);
      }
      function providerDot(ctx, x, top, o, mark) {
        if (!mark.edge) return dot(ctx, x, top, o, mark.color);
        const size = o.size * 0.64;
        const lh = o.lineHeight || normalLineHeight(ctx, o);
        drawProviderMark(ctx, mark, x, top + (lh - size) / 2, size, size, size / 2);
        return size;
      }
      function hexToRgb(hex) {
        const v = parseInt(hex.slice(1), 16);
        return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
      }
      function mix(a, b, t) {
        const x = hexToRgb(a);
        const y = hexToRgb(b);
        return "rgb(" + x.map(function (c, i) { return Math.round(c * t + y[i] * (1 - t)); }).join(",") + ")";
      }

      // ---------- evidence charts ----------
      // Each chart draws into a box and owns its title; `s` carries the format's sizes.

      function evidenceTitle(ev, year) {
        switch (ev.kind) {
          case "multi-agent-days": {
            const days = Array.isArray(ev.dailyAgentCounts) ? ev.dailyAgentCounts : [];
            let active = 0;
            let multi = 0;
            days.forEach(function (c) {
              if (c > 0) {
                active += 1;
                if (c >= 2) multi += 1;
              }
            });
            const share = active > 0 ? Math.round((multi / active) * 100) + "%" : "0%";
            return "Days with 2+ agents · " + share;
          }
          case "hours": return "Sessions by hour of day";
          case "streak-grid": return "Every day of " + year + " · longest streak highlighted";
          case "weekdays": return "Active days by weekday";
          case "longest-sessions": return "Your longest sessions";
          case "sessions-per-day": return "Active days by sessions per day";
          case "agent-models": return "Models inside " + providerLabel(ev.provider);
          case "tool-calls-per-session": return "Tool calls per session · " + fmtCount(ev.measuredSessions) + " measured";
          case "return-grid": return "Every day of " + year + " · returns highlighted";
          case "child-runs-per-session": return "Subagents per Codex session · " + fmtCount(ev.measuredSessions) + " measured";
          case "day-grid": return "Every day of " + year;
        }
        return "";
      }

      function bars(ctx, x, top, w, h, values, colors, s) {
        const n = values.length;
        const bw = (w - s.gap * (n - 1)) / n;
        const max = Math.max.apply(null, values.concat([0]));
        values.forEach(function (v, i) {
          const bh = h * (0.04 + 0.92 * (max > 0 ? v / max : 0));
          roundRect(ctx, x + i * (bw + s.gap), top + h - bh, bw, bh, s.radius, colors[i]);
        });
        return function center(i) { return x + i * (bw + s.gap) + bw / 2; };
      }

      function axisLabels(ctx, labels, top, s) {
        const o = { size: s.axis, family: "mono", color: C.axis };
        labels.forEach(function (l) { draw(ctx, l.text, l.x, top, Object.assign({ align: l.align || "center" }, o)); });
      }

      function isGridEvidence(ev) {
        return ev.kind === "streak-grid" || ev.kind === "day-grid" || ev.kind === "multi-agent-days" || ev.kind === "return-grid";
      }

      function chartHeight(ctx, ev, s) {
        const axis = normalLineHeight(ctx, { size: s.axis, family: "mono" });
        if (isGridEvidence(ev)) return gridHeight(s);
        return s.chart + s.axisGap + axis;
      }

      function gridHeight(s) {
        return 7 * s.cellH + 6 * s.cellGap;
      }

      function singleAgentCellColor() {
        return mix(C.text, C.cellBase, 0.35);
      }

      function drawMultiAgentLegend(ctx, rightX, top, s, accent) {
        const o = { size: s.label, family: "mono", spacing: s.label * 0.12, color: C.label };
        const lh = normalLineHeight(ctx, o);
        const sq = Math.round(s.label * 0.72);
        const sqGap = Math.round(s.label * 0.55);
        const itemGap = Math.round(s.label * 1.45);
        const items = [
          { label: "2+ AGENTS", color: accent },
          { label: "1 AGENT", color: singleAgentCellColor() },
        ];
        const totalW = items.reduce(function (acc, item, i) {
          return acc + sq + sqGap + width(ctx, item.label, o) + (i > 0 ? itemGap : 0);
        }, 0);
        let cx = rightX - totalW;
        const sqY = top + (lh - sq) / 2;
        items.forEach(function (item, i) {
          if (i > 0) cx += itemGap;
          roundRect(ctx, cx, sqY, sq, sq, s.cellRadius, item.color);
          cx += sq + sqGap;
          cx += draw(ctx, item.label, cx, top, o);
        });
      }

      function agentMixLineMetrics(ctx, card, maxW, o, allowWrap, lineGap) {
        const lh = normalLineHeight(ctx, o);
        if (card.mix.length === 0) return { height: 0, lines: [] };
        const sep = " · ";
        const sepW = width(ctx, sep, o);
        const pctO = Object.assign({}, o, { color: C.text });
        const lines = [];
        let current = [];
        let cx = 0;
        card.mix.forEach(function (m) {
          const pct = fmtPct(m.share);
          const label = " " + m.label + " ";
          const itemW = o.size * 0.64 + width(ctx, label, o) + width(ctx, pct, pctO);
          const needed = current.length > 0 ? sepW + itemW : itemW;
          if (allowWrap && current.length > 0 && cx + needed > maxW) {
            lines.push(current);
            current = [{ m: m, label: label, pct: pct }];
            cx = itemW;
          } else {
            current.push({ m: m, label: label, pct: pct });
            cx += needed;
          }
        });
        if (current.length > 0) lines.push(current);
        return {
          height: lines.length * lh + Math.max(0, lines.length - 1) * lineGap,
          lines: lines,
        };
      }

      function drawAgentMixLine(ctx, card, x, top, maxW, o, allowWrap, lineGap) {
        const metrics = agentMixLineMetrics(ctx, card, maxW, o, allowWrap, lineGap);
        if (metrics.lines.length === 0) return 0;
        const lh = normalLineHeight(ctx, o);
        const sepO = Object.assign({}, o, { color: C.label });
        const pctO = Object.assign({}, o, { color: C.text });
        let cy = top;
        metrics.lines.forEach(function (items) {
          let cx = x;
          items.forEach(function (item, i) {
            if (i > 0) cx += draw(ctx, " · ", cx, cy, sepO);
            cx += providerDot(ctx, cx, cy, o, item.m.mark);
            cx += draw(ctx, item.label, cx, cy, o);
            cx += draw(ctx, item.pct, cx, cy, pctO);
          });
          cy += lh + lineGap;
        });
        return metrics.height;
      }

      function drawGrid(ctx, ev, x, top, w, s, accent) {
        const multiAgent = ev.kind === "multi-agent-days";
        const streak = ev.kind === "streak-grid";
        const returns = ev.kind === "return-grid" ? new Set(ev.returnDayIndices || []) : null;
        const days = multiAgent
          ? (Array.isArray(ev.dailyAgentCounts) ? ev.dailyAgentCounts : [])
          : (Array.isArray(ev.dailyOutputTokens) ? ev.dailyOutputTokens : []);
        const active = multiAgent ? days.map(function (v) { return v > 0; })
          : (ev.dailyActive || days.map(function (v) { return v !== null; }));
        const lastDayIndex = Math.max(ev.lastDayIndex, active.lastIndexOf(true));
        const offset = (new Date(Date.UTC(ev.year, 0, 1)).getUTCDay() + 6) % 7;
        const cols = Math.ceil((offset + days.length) / 7);
        const cw = Math.min(s.cellMaxW, (w - s.cellGap * (cols - 1)) / cols);
        const max = multiAgent ? 0 : Math.max.apply(null, days.concat([0]));
        const singleAgentColor = singleAgentCellColor();
        days.forEach(function (value, i) {
          if (i > lastDayIndex) return;
          const slot = offset + i;
          const cx = x + Math.floor(slot / 7) * (cw + s.cellGap);
          const cy = top + (slot % 7) * (s.cellH + s.cellGap);
          let color = C.cellIdle;
          if (multiAgent) {
            if (value >= 2) color = accent;
            else if (value === 1) color = singleAgentColor;
          } else {
            const level = max > 0 && value > 0 ? 0.15 + 0.85 * Math.sqrt(value / max) : 0;
            if ((streak && i >= ev.streakStartIndex && i <= ev.streakEndIndex) || (returns && returns.has(i))) color = accent;
            else if (active[i]) color = (streak || returns) ? mix(C.text, C.cellBase, 0.1 + level * 0.3) : mix(accent, C.cellBase, 0.15 + level * 0.6);
          }
          roundRect(ctx, cx, cy, cw, s.cellH, s.cellRadius, color);
        });
      }

      function drawEvidence(ctx, ev, x, top, w, chartH, s, accent) {
        const axisTop = top + chartH + s.axisGap;
        if (ev.kind === "hours") {
          const hl = new Set(ev.highlightHours || []);
          const values = (ev.sessionsByHour || []).slice(0, 24);
          const center = bars(ctx, x, top, w, chartH, values, values.map(function (_, h) { return hl.has(h) ? accent : C.bar; }), s);
          axisLabels(ctx, [0, 6, 12, 18, 23].map(function (h) {
            return { text: String(h).padStart(2, "0"), x: center(h) };
          }), axisTop, s);
          return;
        }
        if (ev.kind === "weekdays") {
          const values = (ev.activeDaysByWeekday || []).slice(0, 7);
          const center = bars(ctx, x, top, w, chartH, values, values.map(function (_, d) { return d >= 5 ? accent : C.bar; }), Object.assign({}, s, { gap: s.gap * 4 }));
          axisLabels(ctx, WEEKDAYS.map(function (d, i) { return { text: d.toUpperCase(), x: center(i) }; }), axisTop, s);
          return;
        }
        if (ev.kind === "longest-sessions") {
          const values = (ev.durationsMs || []).slice(0, 10);
          const slots = 10;
          const slotW = (w - s.gap * 2 * (slots - 1)) / slots;
          const max = Math.max.apply(null, values.concat([0]));
          values.forEach(function (v, i) {
            const bh = chartH * (0.04 + 0.92 * (max > 0 ? v / max : 0));
            const bx = x + i * (slotW + s.gap * 2);
            roundRect(ctx, bx, top + chartH - bh, slotW, bh, s.radius, v > ev.highlightAboveMs ? accent : C.bar);
            axisLabels(ctx, [{ text: formatActiveDuration(v) ?? "", x: bx + slotW / 2 }], axisTop, s);
          });
          return;
        }
        if (ev.kind === "sessions-per-day") {
          const values = ev.activeDaysBySessionCount || [];
          const center = bars(ctx, x, top, w, chartH, values, values.map(function (_, i) { return i + 1 >= ev.highlightFrom ? accent : C.bar; }), s);
          axisLabels(ctx, values.map(function (_, i) {
            return { text: i === values.length - 1 ? i + 1 + "+" : String(i + 1), x: center(i) };
          }), axisTop, s);
          return;
        }
        if (ev.kind === "tool-calls-per-session" || ev.kind === "child-runs-per-session") {
          const buckets = Array.isArray(ev.buckets) ? ev.buckets : [];
          const values = buckets.map(function (b) { return num(b.sessions); });
          const gapScale = buckets.length <= 4 ? 6 : 3;
          const center = bars(
            ctx, x, top, w, chartH, values,
            buckets.map(function (_, i) { return i >= ev.highlightFromIndex ? accent : C.bar; }),
            Object.assign({}, s, { gap: s.gap * gapScale }),
          );
          axisLabels(ctx, buckets.map(function (b, i) { return { text: String(b.label), x: center(i) }; }), axisTop, s);
          return;
        }
        if (ev.kind === "agent-models") {
          const models = (ev.models || []).slice(0, 5);
          const area = chartH + s.axisGap + normalLineHeight(ctx, { size: s.axis, family: "mono" });
          const rowH = area / 5;
          const o = { size: s.modelFont, family: "mono", lineHeight: rowH };
          const nameW = w * 0.34;
          const pctW = w * 0.08;
          models.forEach(function (m, i) {
            const rowTop = top + i * rowH;
            draw(ctx, m.model, x, rowTop, Object.assign({ color: C.text, maxWidth: nameW - 16 }, o));
            const trackX = x + nameW;
            const trackW = w - nameW - pctW;
            const barH = Math.max(4, rowH * 0.32);
            roundRect(ctx, trackX, rowTop + (rowH - barH) / 2, trackW, barH, s.radius, C.cellIdle);
            roundRect(ctx, trackX, rowTop + (rowH - barH) / 2, Math.max(barH, trackW * num(m.share)), barH, s.radius, i === 0 ? accent : C.bar);
            draw(ctx, fmtPct(m.share), x + w, rowTop, Object.assign({ color: C.text, align: "right" }, o));
          });
          return;
        }
        if (isGridEvidence(ev)) {
          drawGrid(ctx, ev, x, top, w, s, accent);
        }
      }

      // ---------- shared blocks ----------

      function drawLabel(ctx, str, x, top, s) {
        return draw(ctx, str.toUpperCase(), x, top, { size: s.label, family: "mono", spacing: s.label * 0.12, color: C.label });
      }

      function drawDonut(ctx, card, x, top, size) {
        const k = size / 100;
        const cx = x + size / 2;
        const cy = top + size / 2;
        const r = 38 * k;
        const gap = 3 / 38;
        const ringWidth = 11 * k;
        ctx.lineCap = "butt";
        const strokeArc = function (radius, strokeWidth, color, start, end) {
          ctx.lineWidth = strokeWidth;
          ctx.strokeStyle = color;
          ctx.beginPath();
          ctx.arc(cx, cy, radius, start, end);
          ctx.stroke();
        };
        if (card.mix.length === 0) {
          strokeArc(r, ringWidth, C.cellIdle, 0, Math.PI * 2);
        }
        let angle = -Math.PI / 2;
        card.mix.forEach(function (m) {
          const sweep = m.share * Math.PI * 2;
          const spacing = card.mix.length > 1 ? Math.min(gap, sweep / 2) : 0;
          const end = angle + sweep - spacing;
          const mark = m.mark;
          const innerWidth = mark.edge ? ringWidth - 2 : ringWidth;
          if (mark.edge) strokeArc(r, ringWidth, mark.edge, angle, end);
          strokeArc(r, innerWidth, mark.color, angle, end);
          if (mark.split) strokeArc(r - innerWidth / 4, innerWidth / 2, mark.split, angle, end);
          angle += sweep;
        });
        const big = { size: 19 * k, weight: 600, color: C.text, align: "center" };
        setFont(ctx, big);
        ctx.fillStyle = C.text;
        ctx.textAlign = "center";
        ctx.fillText(String(card.agentCount), cx, top + 49 * k);
        setFont(ctx, { size: 8 * k * (size > 150 ? 0.875 : 1), family: "mono", spacing: k });
        ctx.fillStyle = C.label;
        ctx.fillText(card.agentCount === 1 ? "AGENT" : "AGENTS", cx, top + 63 * k);
      }

      function drawMixLegend(ctx, card, x, top, w, o, rowGap) {
        const lh = normalLineHeight(ctx, o);
        card.mix.forEach(function (m, i) {
          const rowTop = top + i * (lh + rowGap);
          const dw = providerDot(ctx, x, rowTop, o, m.mark);
          draw(ctx, "\u00a0 " + m.label, x + dw, rowTop, Object.assign({ color: C.muted }, o));
          draw(ctx, fmtPct(m.share), x + w, rowTop, Object.assign({ color: C.text, weight: 500, align: "right" }, o));
        });
        return card.mix.length * lh + Math.max(0, card.mix.length - 1) * rowGap;
      }

      function drawTop(ctx, card, x, top, w, size) {
        const o = { size: size, spacing: size * 0.1, color: C.label };
        const lw = draw(ctx, "AGENTYEAR", x, top, Object.assign({}, o, { color: C.text, weight: 500 }));
        draw(ctx, " \u00a0/\u00a0 " + card.year, x + lw, top, o);
        draw(ctx, card.span.toUpperCase(), x + w, top, Object.assign({ align: "right" }, o));
        return normalLineHeight(ctx, o);
      }

      // ---------- horizontal 1200x675 ----------

      const H_SIZES = {
        label: 11, axis: 10, chart: 118, axisGap: 6, gap: 4, radius: 2, segGap: 2, segRadius: 1.5,
        cellH: 13, cellGap: 3, cellMaxW: 10.5, cellRadius: 2, modelFont: 12,
      };

      function drawHorizontal(ctx, card) {
        const X = 56, R = 1144, T = 46, B = 635;
        const p = card.persona;
        const colW = 684;
        const sideX = R - 340;

        let y = T + drawTop(ctx, card, X, T, R - X, 12.5) + 30;
        const mainTop = y;

        const eyebrow = { size: 12, family: "mono", spacing: 12 * 0.14, color: p.accent };
        draw(ctx, ("Your " + card.year + " persona").toUpperCase(), X, y, eyebrow);
        y += normalLineHeight(ctx, eyebrow) + 2 + TYPE.eyebrowGap;

        const titleText = TYPE.upperTitles ? p.title.toUpperCase() : p.title;
        const th = TYPE.titleH;
        let titleSize = th.max;
        while (titleSize > th.min && width(ctx, titleText, { size: titleSize, weight: th.weight, family: th.family, spacing: titleSize * th.spacingEm }) > colW) titleSize -= 2;
        const title = { size: titleSize, weight: th.weight, family: th.family, spacing: titleSize * th.spacingEm, lineHeight: titleSize * th.lineHeightEm };
        draw(ctx, titleText, X, y, title);
        y += title.lineHeight + 12;

        const line = { size: 18, color: C.muted };
        const lineH = normalLineHeight(ctx, line);
        const greedyLines = wrap(ctx, p.line, 560, line);
        (greedyLines.length > 2 ? greedyLines : wrapBalanced(ctx, p.line, 560, line)).slice(0, 2).forEach(function (l) {
          draw(ctx, l, X, y, line);
          y += lineH;
        });
        const footO = { size: 11, family: "mono", color: C.foot };
        const footRuleY = drawFooter(ctx, card, X, R, B, 12, 32, footO, footO);

        const bottom = footRuleY - 18;
        const labelH = normalLineHeight(ctx, { size: H_SIZES.label, family: "mono" });
        const ev = p.evidence;
        const isMultiAgent = ev.kind === "multi-agent-days";
        const mixLineO = { size: H_SIZES.label, family: "mono", spacing: H_SIZES.label * 0.04, color: C.muted };
        const mixLineH = isMultiAgent && card.mix.length > 0
          ? agentMixLineMetrics(ctx, card, colW, mixLineO, false, 0).height + 10
          : 0;
        const evTop = bottom - (labelH + 10 + mixLineH + chartHeight(ctx, ev, H_SIZES));

        // The evidence is anchored to the footer, so a note tightens its gaps, then shrinks the
        // hero, until the hero caption clears the evidence heading.
        const noteO = card.note ? fitLine(ctx, card.note, Object.assign({ size: 16.5, color: C.text, maxWidth: colW }, TYPE.prose), 13) : null;
        const captionO = { size: 15.5, color: C.muted };
        const room = evTop - 16 - y;
        const fits = [[8, 20, 1], [6, 12, 1], [6, 12, 0.9], [6, 12, 0.8], [6, 12, 0.7], [6, 12, 0.6]].map(function (f) {
          const heroO = Object.assign({}, TYPE.heroH, {
            size: TYPE.heroH.size * f[2],
            lineHeight: TYPE.heroH.lineHeight * f[2],
            spacing: (TYPE.heroH.spacing || 0) * f[2],
          });
          const noteH = noteO ? f[0] + normalLineHeight(ctx, noteO) + f[1] : 28;
          return { above: f[0], below: f[1], hero: heroO, height: noteH + heroO.lineHeight + 10 + normalLineHeight(ctx, captionO) };
        });
        const fit = (noteO ? fits : fits.slice(0, 1)).find(function (f) { return f.height <= room; }) || (noteO ? fits[fits.length - 1] : fits[0]);
        if (noteO) {
          y += fit.above;
          draw(ctx, card.note, X, y, noteO);
          y += normalLineHeight(ctx, noteO) + fit.below;
        } else {
          y += 28;
        }

        const hero = fit.hero;
        draw(ctx, card.hero, X, y, hero);
        y += hero.lineHeight + 10;
        draw(ctx, "output tokens written by your agents", X, y, captionO);

        rule(ctx, sideX, mainTop, 340, C.rule);
        let sy = mainTop + 1;
        const statKey = { size: 14.5, color: C.muted };
        const statVal = { size: 17, weight: 500, color: C.text, align: "right" };
        const rowLh = normalLineHeight(ctx, statVal);
        card.stats.forEach(function (s) {
          const keyW = draw(ctx, s[0], sideX, sy + 10.5, Object.assign({ lineHeight: rowLh }, statKey));
          draw(ctx, s[1], R, sy + 10.5, Object.assign({ lineHeight: rowLh, maxWidth: 340 - keyW - 20 }, statVal));
          sy += 10.5 + rowLh + 10.5;
          rule(ctx, sideX, sy, 340, C.rule);
          sy += 1;
        });

        drawLabel(ctx, evidenceTitle(ev, card.year), X, evTop, H_SIZES);
        if (isMultiAgent) {
          drawMultiAgentLegend(ctx, X + colW, evTop, H_SIZES, p.accent);
        }
        let chartTop = evTop + labelH + 10;
        if (mixLineH > 0) {
          drawAgentMixLine(ctx, card, X, chartTop, colW, mixLineO, false, 0);
          chartTop += mixLineH;
        }
        drawEvidence(ctx, ev, X, chartTop, colW, isGridEvidence(ev) ? gridHeight(H_SIZES) : H_SIZES.chart, H_SIZES, p.accent);

        if (p.id === "multi-agent-conductor") {
          const rowO = { size: 14, color: C.muted };
          const rowLh2 = normalLineHeight(ctx, rowO);
          const rows = card.topModels;
          const top = bottom - (labelH + 12 + rows.length * (8 + rowLh2 + 8 + 1));
          drawLabel(ctx, "Top models", sideX, top, H_SIZES);
          let ry = top + labelH + 12;
          rows.forEach(function (m, i) {
            const iw = draw(ctx, String(i + 1) + "\u00a0 ", sideX, ry + 8, Object.assign({}, rowO, { color: C.axis }));
            draw(ctx, m.model, sideX + iw, ry + 8, { size: 14, family: "mono", color: C.text, maxWidth: 260 - iw });
            draw(ctx, fmtPct(m.share), R, ry + 8, { size: 14, weight: 500, color: C.text, align: "right" });
            ry += 8 + rowLh2 + 8;
            rule(ctx, sideX, ry, 340, C.rule);
            ry += 1;
          });
        } else {
          const donut = 124;
          const top = bottom - (labelH + 10 + donut);
          drawLabel(ctx, "Agent mix", sideX, top, H_SIZES);
          const rowTop = top + labelH + 10;
          drawDonut(ctx, card, sideX, rowTop, donut);
          const legendO = { size: 13 };
          const legendH = card.mix.length * normalLineHeight(ctx, legendO) + Math.max(0, card.mix.length - 1) * 5;
          drawMixLegend(ctx, card, sideX + donut + 22, rowTop + (donut - legendH) / 2, 340 - donut - 22, legendO, 5);
        }
      }

      // ---------- story 1080x1920 ----------

      const S_SIZES = {
        label: 20, axis: 18, chart: 170, axisGap: 12, gap: 8, radius: 4, segGap: 4, segRadius: 3,
        cellH: 18, cellGap: 4, cellMaxW: 18, cellRadius: 3, modelFont: 22,
      };
      const STORY_MIN_FOOT_GAP = 64;
      const STORY_MIN_CHART = 110;

      // One line under a rule: the footnote, if any, and the command. Its height never depends on
      // the report, so every layout above it gets the same room.
      function drawFooter(ctx, card, x, r, bottom, padding, gap, note, command) {
        const commandWidth = width(ctx, "npx agentyear", command);
        const lineHeight = normalLineHeight(ctx, command);
        const top = bottom - lineHeight;
        const ruleY = top - padding - 1;
        rule(ctx, x, ruleY, r - x, C.footRule);
        if (card.footnote) {
          draw(ctx, card.footnote, x, top, Object.assign({ lineHeight: lineHeight, maxWidth: r - x - commandWidth - gap }, note));
        }
        draw(ctx, "npx agentyear", r, top, Object.assign({ align: "right", lineHeight: lineHeight }, command));
        return ruleY;
      }

      function drawStory(ctx, card) {
        const X = 84, R = 996, T = 72, B = 1856;
        const w = R - X;
        const p = card.persona;
        const ev = p.evidence;
        const isGrid = isGridEvidence(ev);

        const footO = { size: 18, family: "mono", color: C.foot };
        const cmdO = { size: 26, family: "mono", color: C.text };
        const footRuleY = drawFooter(ctx, card, X, R, B, 26, 40, footO, cmdO);

        const eyebrow = { size: 22, family: "mono", spacing: 22 * 0.14, color: p.accent };
        const title = TYPE.titleS;
        const line = { size: 32, color: C.muted, lineHeight: 32 * 1.3 };
        const heroL = { size: 28, color: C.muted };
        const statK = { size: 20, color: C.statKey };
        const statV = { size: 40, weight: 500, spacing: -0.8, color: C.text };
        const labelH = normalLineHeight(ctx, { size: S_SIZES.label, family: "mono" });
        const titleLines = wrap(ctx, TYPE.upperTitles ? p.title.toUpperCase() : p.title, w, title);
        const lineLines = wrapBalanced(ctx, p.line, w, line);
        const stats = card.stats;
        const statRows = stats.length / 2;
        const isConductor = p.id === "multi-agent-conductor";
        const statKeyH = normalLineHeight(ctx, statK);
        const mixO = { size: 26, color: C.muted };
        const mixLh = normalLineHeight(ctx, mixO);
        const sideBody = isConductor ? card.topModels.length * mixLh + Math.max(0, card.topModels.length - 1) * 8 : 186;
        const axisH = isGrid ? 0 : S_SIZES.axisGap + normalLineHeight(ctx, { size: S_SIZES.axis, family: "mono" });
        const isMultiAgent = ev.kind === "multi-agent-days";
        const mixLineO = { size: S_SIZES.label, family: "mono", spacing: S_SIZES.label * 0.04, color: C.muted };
        const mixLineH = isMultiAgent && card.mix.length > 0 ? agentMixLineMetrics(ctx, card, w, mixLineO, true, 8).height + 16 : 0;
        let noteO = Object.assign({ size: 30, color: C.text, lineHeight: 30 * 1.3, maxWidth: w }, TYPE.prose);
        const noteGap = 20;
        const wrappedNote = card.note ? wrapBalanced(ctx, card.note, w, noteO) : [];

        // A two-line title or a note that needs room tightens the gaps and then the hero. The note
        // takes up to two lines when everything below still fits with the chart at its smallest and
        // the footer gap down to 24px, else one line set smaller to fit. Only when that layout would
        // still put text across the footer rule does every card take the further steps: the same
        // ones without a note, then a shorter day grid, then fewer rows below the evidence.
        const topY = T + drawTop(ctx, card, X, T, w, 24);
        function storyLayout(compact, heroScale, tightGrid) {
          const sizes = tightGrid ? Object.assign({}, S_SIZES, { cellH: 13 }) : S_SIZES;
          const statPad = compact ? 10 : 12;
          const statRowH = 2 * statPad + statKeyH + 6 + normalLineHeight(ctx, statV) + 1;
          const sectionGap = compact ? 34 : 46;
          const heroO = Object.assign({}, TYPE.heroS, {
            size: TYPE.heroS.size * heroScale,
            lineHeight: TYPE.heroS.lineHeight * heroScale,
            spacing: (TYPE.heroS.spacing || 0) * heroScale,
          });
          // headH runs from topY to the evidence top without the note; lowerH from the axis down.
          const headH = (compact ? 48 : 64) + normalLineHeight(ctx, eyebrow) + (compact ? 18 : 2) + TYPE.eyebrowGap +
            titleLines.length * title.lineHeight + 26 + lineLines.length * line.lineHeight + (compact ? 38 : 52) +
            heroO.lineHeight + 18 + normalLineHeight(ctx, heroL) + (compact ? 34 : 48) + 1 + statRows * statRowH + sectionGap +
            labelH + (isMultiAgent ? 14 : 18) + mixLineH;
          const lowerH = axisH + sectionGap + labelH + 22 + sideBody;
          const height = headH + (isGrid ? gridHeight(sizes) : STORY_MIN_CHART) + lowerH;
          return {
            compact: compact, statPad: statPad, statRowH: statRowH, sectionGap: sectionGap, hero: heroO, sizes: sizes,
            headH: headH, lowerH: lowerH, room: footRuleY - 24 - topY - height,
          };
        }
        const noteH = function (lines) { return lines.length > 0 ? noteGap + lines.length * noteO.lineHeight : 0; };
        function chartFor(l, evidenceTop) {
          return isGrid ? gridHeight(l.sizes)
            : Math.max(STORY_MIN_CHART, Math.min(S_SIZES.chart, footRuleY - STORY_MIN_FOOT_GAP - evidenceTop - l.lowerH));
        }
        // Where the last line of text below the evidence ends, with every row drawn.
        function textBottom(l, lines) {
          const evidenceTop = topY + l.headH + noteH(lines);
          const sideTop = evidenceTop + chartFor(l, evidenceTop) + l.lowerH - sideBody;
          const legendH = card.mix.length * mixLh + Math.max(0, card.mix.length - 1) * 8;
          return sideTop + (isConductor ? sideBody : (186 + legendH) / 2);
        }
        const twoLineTitle = titleLines.length > 1;
        function pickLayout(layouts) {
          const noteO0 = noteO;
          let lines = wrappedNote;
          let l = layouts.find(function (c) { return noteH(wrappedNote) <= c.room; });
          if (!l && wrappedNote.length > 0) {
            lines = [card.note];
            noteO = fitLine(ctx, card.note, noteO0, 22);
            l = layouts.find(function (c) { return noteH(lines) <= c.room; });
          }
          return { l: l || layouts[layouts.length - 1], lines: lines, noteO: noteO0 };
        }
        const layouts = [storyLayout(twoLineTitle, 1), storyLayout(true, 1), storyLayout(true, 0.85), storyLayout(true, 0.7)];
        let pick = pickLayout(wrappedNote.length === 0 ? layouts.slice(0, 1) : layouts);
        const fits = textBottom(pick.l, pick.lines) <= footRuleY;
        if (!fits) {
          noteO = pick.noteO;
          if (isGrid) layouts.push(storyLayout(true, 0.7, true));
          pick = pickLayout(layouts);
        }
        const L = pick.l;
        const noteLines = pick.lines;
        const compact = L.compact;
        const statPad = L.statPad;
        const statRowH = L.statRowH;
        const sectionGap = L.sectionGap;
        const hero = L.hero;

        let y = topY + (compact ? 48 : 64);
        draw(ctx, ("Your " + card.year + " persona").toUpperCase(), X, y, eyebrow);
        y += normalLineHeight(ctx, eyebrow) + (compact ? 18 : 2) + TYPE.eyebrowGap;
        titleLines.forEach(function (l) { draw(ctx, l, X, y, title); y += title.lineHeight; });
        y += 26;
        lineLines.forEach(function (l) { draw(ctx, l, X, y, line); y += line.lineHeight; });
        if (noteLines.length > 0) {
          y += noteGap;
          noteLines.forEach(function (l) { draw(ctx, l, X, y, noteO); y += noteO.lineHeight; });
        }
        y += compact ? 38 : 52;
        draw(ctx, card.hero, X, y, hero);
        y += hero.lineHeight + 18;
        draw(ctx, "output tokens written by your agents", X, y, heroL);
        y += normalLineHeight(ctx, heroL) + (compact ? 34 : 48);

        rule(ctx, X, y, w, C.rule);
        y += 1;
        const cellW = (w - 48) / 2;
        stats.forEach(function (s, i) {
          const cx = X + (i % 2) * (cellW + 48);
          const cy = y + Math.floor(i / 2) * statRowH;
          draw(ctx, s[0], cx, cy + statPad, statK);
          draw(ctx, s[1], cx, cy + statPad + statKeyH + 6, Object.assign({ maxWidth: cellW }, statV));
          rule(ctx, cx, cy + statRowH - 1, cellW, C.rule);
        });
        y += statRows * statRowH + sectionGap;

        drawLabel(ctx, evidenceTitle(ev, card.year), X, y, S_SIZES);
        if (isMultiAgent) {
          drawMultiAgentLegend(ctx, R, y, S_SIZES, p.accent);
        }
        y += labelH + (isMultiAgent ? 14 : 18);
        if (mixLineH > 0) {
          y += drawAgentMixLine(ctx, card, X, y, w, mixLineO, true, 8) + 16;
        }
        const chartH = chartFor(L, y);
        drawEvidence(ctx, ev, X, y, w, chartH, L.sizes, p.accent);
        y += chartH + axisH + sectionGap;

        // Past the last layout step, only the rows that clear the footer gap are drawn, at least one.
        const fitRows = function (h) { return fits ? Infinity : Math.max(1, Math.floor((h + 8) / (mixLh + 8))); };
        if (isConductor) {
          drawLabel(ctx, "Top models", X, y, S_SIZES);
          y += labelH + 22;
          card.topModels.slice(0, fitRows(footRuleY - 24 - y)).forEach(function (m, i) {
            const iw = draw(ctx, String(i + 1) + "\u00a0 ", X, y, Object.assign({}, mixO, { color: C.axis }));
            draw(ctx, m.model, X + iw, y, { size: 26, family: "mono", color: C.text, maxWidth: w - iw - 120 });
            draw(ctx, fmtPct(m.share), R, y, { size: 26, weight: 500, color: C.text, align: "right" });
            y += mixLh + 8;
          });
        } else {
          drawLabel(ctx, "Agent mix", X, y, S_SIZES);
          y += labelH + 22;
          // The donut shrinks to the room left; rows that don't fit beside it fold into "+N more".
          const donut = fits ? 186 : Math.max(80, Math.min(186, footRuleY - 24 - y));
          const rows = fitRows(donut);
          const shown = rows < card.mix.length ? Math.max(1, rows - 1) : card.mix.length;
          // Counts agents, not rows, so the "N others" row adds every agent it stands for.
          const more = rows >= 2 ? card.mix.slice(shown).reduce(function (n, m) { return n + (m.agents || 1); }, 0) : 0;
          const lines = shown + (more > 0 ? 1 : 0);
          const lh = lines * mixLh + Math.max(0, lines - 1) * 8;
          const legendX = X + donut + 44;
          const legendTop = y + (donut - lh) / 2;
          drawDonut(ctx, card, X, y, donut);
          drawMixLegend(ctx, Object.assign({}, card, { mix: card.mix.slice(0, shown) }), legendX, legendTop, w - donut - 44, mixO, 8);
          if (more > 0) draw(ctx, "+" + more + " more", legendX, legendTop + shown * (mixLh + 8), Object.assign({}, mixO, { color: C.label }));
        }
      }

      // ---------- numbers card (horizontal 1200x675 & story 1080x1920) ----------

      // Periods without full history get a faint dotted baseline instead of a full-height outline.
      function drawMissingHistory(ctx, card, x, top, w, h, gap) {
        const count = card.bars.length;
        const bw = (w - gap * (count - 1)) / count;
        let last = -1;
        card.bars.forEach(function (b, i) { if (b.partial) last = i; });
        if (last < 0) return;
        ctx.save();
        ctx.strokeStyle = C.axis;
        ctx.globalAlpha = 0.6;
        ctx.lineWidth = 1;
        ctx.setLineDash([1, 3]);
        ctx.beginPath();
        ctx.moveTo(x, top + h - 0.5);
        ctx.lineTo(x + last * (bw + gap) + bw, top + h - 0.5);
        ctx.stroke();
        ctx.restore();
      }

      // Story: single-tone bars; the accent marks the period holding the day the peak line names.
      function drawPeriodBars(ctx, card, x, top, w, h, gap, stubH, radius) {
        const bars = card.bars;
        const count = bars.length;
        const max = card.maxBarTokens;
        const bw = (w - gap * (count - 1)) / count;
        drawMissingHistory(ctx, card, x, top, w, h, gap);
        const labelO = { size: S_SIZES.axis, family: "mono", color: card.accent };
        // The label gets its own row above every bar, so no neighbour can reach it.
        const labelH = card.peakLabel ? S_SIZES.axis + S_SIZES.axisGap : 0;
        const barH = h - labelH;
        for (let i = 0; i < count; i += 1) {
          const wk = bars[i];
          const bx = x + i * (bw + gap);
          if (!(wk.total > 0) || !(max > 0)) {
            if (!wk.partial) roundRect(ctx, bx, top + h - stubH, bw, stubH, radius, C.cellIdle);
            continue;
          }
          const bh = Math.max(stubH, barH * (wk.total / max));
          const peak = i === card.peakBarIndex;
          roundRect(ctx, bx, top + h - bh, bw, bh, radius, peak ? card.accent : C.muted);
          if (peak && card.peakLabel) {
            setFont(ctx, labelO);
            const half = ctx.measureText(card.peakLabel).width / 2;
            const cx = Math.min(Math.max(bx + bw / 2, x + half), x + w - half);
            draw(ctx, card.peakLabel, cx, top, Object.assign({ align: "center" }, labelO));
          }
        }
      }

      // Horizontal: a smooth area stacked by agent in the agent table's order, the largest at the bottom.
      function drawPeriodArea(ctx, card, x, top, w, h, gap) {
        const bars = card.bars;
        const count = bars.length;
        const max = card.maxBarTokens;
        const bw = (w - gap * (count - 1)) / count;
        drawMissingHistory(ctx, card, x, top, w, h, gap);
        if (!(max > 0) || count === 0) return;
        const xs = bars.map(function (_, i) { return x + i * (bw + gap) + bw / 2; });
        xs[0] = x;
        xs[count - 1] = x + w;
        const yOf = function (v) { return top + h - h * (v / max); };
        // Horizontal-tangent Béziers between periods: smooth, and never overshooting a period's value.
        const trace = function (vals, forward) {
          for (let k = 0; k < count; k += 1) {
            const i = forward ? k : count - 1 - k;
            if (k === 0) { ctx.lineTo(xs[i], yOf(vals[i])); continue; }
            const p = forward ? i - 1 : i + 1;
            const mx = (xs[p] + xs[i]) / 2;
            ctx.bezierCurveTo(mx, yOf(vals[p]), mx, yOf(vals[i]), xs[i], yOf(vals[i]));
          }
        };
        let below = bars.map(function () { return 0; });
        card.agents.forEach(function (a) {
          const above = bars.map(function (b, i) {
            const seg = b.segments.find(function (s) { return s.id === a.id; });
            return below[i] + (seg ? seg.tokens : 0);
          });
          ctx.beginPath();
          ctx.moveTo(xs[0], yOf(below[0]));
          trace(above, true);
          trace(below, false);
          ctx.closePath();
          // A band cannot show a left/right split, so a split mark fills with its light half.
          ctx.fillStyle = a.mark.split || a.mark.color;
          ctx.fill();
          if (a.mark.edge) {
            // A black agent reads by its rim: stroke inside the band so it shows wherever the band
            // has thickness and vanishes where the agent has no tokens.
            ctx.save();
            ctx.clip();
            ctx.strokeStyle = a.mark.edge;
            ctx.lineWidth = 3;
            ctx.lineJoin = "round";
            ctx.stroke();
            ctx.restore();
          }
          below = above;
        });
      }

      function drawMonthAxis(ctx, card, x, top, w, gap, s) {
        const o = { size: s.axis, family: "mono", color: C.axis };
        const count = card.bars.length;
        const bw = (w - gap * (count - 1)) / count;
        MONTHS.forEach(function (m, i) {
          const idx = card.monthBarIndexes[i];
          if (idx >= 0) draw(ctx, m.toUpperCase(), x + idx * (bw + gap), top, o);
        });
      }

      function drawPartialCaption(ctx, card, right, top, s) {
        if (!card.partialCaption) return;
        draw(ctx, card.partialCaption.toUpperCase(), right, top, { size: s.axis, family: "mono", color: C.axis, align: "right" });
      }

      function drawTokenBar(ctx, buckets, x, top, w, h, radius, gap, minSegW) {
        if (buckets.length === 0) {
          roundRect(ctx, x, top, w, h, radius, C.cellIdle);
          return;
        }
        const sum = buckets.reduce(function (acc, b) { return acc + b.tokens; }, 0);
        if (!(sum > 0)) {
          roundRect(ctx, x, top, w, h, radius, C.cellIdle);
          return;
        }
        const avail = Math.max(0, w - gap * (buckets.length - 1));
        const widths = buckets.map(function (b) { return avail * (b.tokens / sum); });
        let deficit = 0;
        let maxIdx = 0;
        widths.forEach(function (sw, i) {
          if (sw > widths[maxIdx]) maxIdx = i;
          if (sw < minSegW) {
            deficit += minSegW - sw;
            widths[i] = minSegW;
          }
        });
        if (deficit > 0 && widths[maxIdx] > minSegW + deficit) {
          widths[maxIdx] -= deficit;
        }
        let cx = x;
        buckets.forEach(function (b, i) {
          roundRect(ctx, cx, top, widths[i], h, radius, b.color);
          cx += widths[i] + gap;
        });
      }

      function layoutTokenLegend(ctx, buckets, maxW, labelO, valO, itemGap, allowWrap) {
        const lh = normalLineHeight(ctx, labelO);
        const dotW = labelO.size * 0.64;
        const dotGap = Math.round(labelO.size * 0.45);
        const rows = [];
        let row = [];
        let cx = 0;
        buckets.forEach(function (b) {
          const itemW = dotW + dotGap + width(ctx, b.label + " ", labelO) + width(ctx, b.tokensText, valO);
          const needed = row.length > 0 ? itemGap + itemW : itemW;
          if (allowWrap && row.length > 0 && cx + needed > maxW) {
            rows.push(row);
            row = [b];
            cx = itemW;
          } else {
            row.push(b);
            cx += needed;
          }
        });
        if (row.length > 0) rows.push(row);
        return { rows: rows, lineHeight: lh, dotGap: dotGap };
      }

      function drawTokenLegendRows(ctx, layout, x, top, labelO, valO, itemGap, rowGap) {
        let cy = top;
        let lastRowEndX = x;
        layout.rows.forEach(function (items, rIdx) {
          let cx = x;
          items.forEach(function (b, i) {
            if (i > 0) cx += itemGap;
            cx += dot(ctx, cx, cy, labelO, b.color) + layout.dotGap;
            cx += draw(ctx, b.label + " ", cx, cy, labelO);
            cx += draw(ctx, b.tokensText, cx, cy, valO);
          });
          lastRowEndX = cx;
          if (rIdx < layout.rows.length - 1) cy += layout.lineHeight + rowGap;
        });
        return {
          height: layout.rows.length * layout.lineHeight + Math.max(0, layout.rows.length - 1) * rowGap,
          lastRowEndX: lastRowEndX,
        };
      }

      function drawNumbersHorizontal(ctx, card) {
        const X = 56, R = 1144, T = 46, B = 635;
        const W = R - X;
        const colW = 684;
        const sideX = R - 340;
        const sideW = 340;
        const labelO = { size: H_SIZES.label, family: "mono", spacing: H_SIZES.label * 0.12, color: C.label };
        const labelH = normalLineHeight(ctx, labelO);
        const axisH = normalLineHeight(ctx, { size: H_SIZES.axis, family: "mono" });

        const footO = { size: 11, family: "mono", color: C.foot };
        const footRuleY = drawFooter(ctx, card, X, R, B, 12, 32, footO, footO);

        let y = T + drawTop(ctx, card, X, T, W, 12.5) + 28;
        const mainTop = y;

        // Bottom full-width block: Tokens by type (anchored above footer).
        const legLabelO = { size: 13, color: C.muted };
        const legValO = { size: 13, weight: 500, color: C.text };
        const legLayout = layoutTokenLegend(ctx, card.buckets, W, legLabelO, legValO, 22, false);
        const rwO = Object.assign({ size: 18, color: C.text, align: "right" }, TYPE.prose);
        const legendRowH = Math.max(legLayout.lineHeight, normalLineHeight(ctx, rwO));
        const barH = 8;
        const tokensBlockH = labelH + 10 + barH + 14 + legendRowH;
        const tokensTop = footRuleY - 18 - tokensBlockH;

        drawLabel(ctx, "Tokens by type", X, tokensTop, H_SIZES);
        drawTokenBar(ctx, card.buckets, X, tokensTop + labelH + 10, W, barH, 2, 2, 3);
        const legendY = tokensTop + labelH + 10 + barH + 14;
        const drawnLeg = drawTokenLegendRows(ctx, legLayout, X, legendY, legLabelO, legValO, 22, 0);
        if (card.readWriteInsight) {
          const maxRwW = Math.max(120, R - drawnLeg.lastRowEndX - 20);
          draw(ctx, card.readWriteInsight, R, legendY, Object.assign({ lineHeight: legLayout.lineHeight, maxWidth: maxRwW }, rwO));
        }

        // Left column: eyebrow, hero, subline, insight 1, weekly chart.
        const eyebrow = { size: 12, family: "mono", spacing: 12 * 0.14, color: card.accent };
        draw(ctx, card.eyebrow.toUpperCase(), X, y, eyebrow);
        y += normalLineHeight(ctx, eyebrow) + 6 + TYPE.eyebrowGap;

        const hero = TYPE.heroTechH;
        draw(ctx, card.hero, X, y, hero);
        y += hero.lineHeight + 8;

        const sub = { size: 15.5, color: C.muted };
        draw(ctx, card.heroSubline, X, y, sub);
        y += normalLineHeight(ctx, sub) + 16;

        if (card.cacheInsight) {
          const ins1 = Object.assign({ size: 26, color: C.text, lineHeight: 30 }, TYPE.prose);
          wrap(ctx, card.cacheInsight, colW, ins1).slice(0, 2).forEach(function (l) {
            draw(ctx, l, X, y, ins1);
            y += ins1.lineHeight;
          });
          y += 18;
        } else {
          y += 12;
        }

        const peakO = Object.assign({ size: 17, color: C.text, lineHeight: 22 }, TYPE.prose);
        const peakH = card.peakLine ? peakO.lineHeight + 12 : 0;
        const chartBottom = tokensTop - 22 - peakH;
        const chartLabelTop = Math.max(y, chartBottom - (labelH + 10 + 132 + H_SIZES.axisGap + axisH));
        drawLabel(ctx, card.chartLabel, X, chartLabelTop, H_SIZES);
        const chartTop = chartLabelTop + labelH + 10;
        const chartH = Math.max(64, chartBottom - chartTop - H_SIZES.axisGap - axisH);
        const chartGap = card.monthly ? 10 : 3;
        drawPartialCaption(ctx, card, X + colW, chartLabelTop, H_SIZES);
        drawPeriodArea(ctx, card, X, chartTop, colW, chartH, chartGap);
        drawMonthAxis(ctx, card, X, chartTop + chartH + H_SIZES.axisGap, colW, chartGap, H_SIZES);
        if (card.peakLine) {
          draw(ctx, card.peakLine, X, chartTop + chartH + H_SIZES.axisGap + axisH + 12, Object.assign({ maxWidth: colW }, peakO));
        }

        // Right column: By agent table + Insight 2.
        let sy = mainTop;
        const tokensX = card.hideUsd ? R - 48 : R - 122;
        const shareX = card.hideUsd ? R : R - 80;
        const tokensHeaderX = shareX;
        const barW = card.hideUsd ? 110 : 92;

        drawLabel(ctx, "By agent", sideX, sy, H_SIZES);
        draw(ctx, "TOKENS", tokensHeaderX, sy, Object.assign({ align: "right" }, labelO));
        if (!card.hideUsd) {
          draw(ctx, "EST. USD", R, sy, Object.assign({ align: "right" }, labelO));
        }
        sy += labelH + 10;
        rule(ctx, sideX, sy, sideW, C.rule);
        sy += 1;

        const nameO = { size: 14.5, color: C.text };
        const nameLh = normalLineHeight(ctx, nameO);
        const sessO = { size: 12, color: C.label };
        const sessLh = normalLineHeight(ctx, sessO);
        const tokO = { size: 14.5, weight: 500, color: C.text, align: "right" };
        const pctO = { size: 14.5, color: C.muted, align: "right" };
        const usdO = { size: 14.5, weight: 500, color: C.text, align: "right" };
        const dotOffset = nameO.size * 0.64 + 8;

        card.agents.forEach(function (a) {
          const rowTop = sy + 9;
          providerDot(ctx, sideX, rowTop, nameO, a.mark);
          draw(ctx, a.label, sideX + dotOffset, rowTop, Object.assign({ maxWidth: tokensX - sideX - dotOffset - 54 }, nameO));
          draw(ctx, a.tokensText, tokensX, rowTop, tokO);
          draw(ctx, a.shareText, shareX, rowTop, pctO);
          if (!card.hideUsd) {
            draw(ctx, a.costText, R, rowTop, usdO);
          }

          const line2Top = rowTop + nameLh + 2;
          draw(ctx, a.sessionsText, sideX + dotOffset, line2Top, sessO);
          const trackY = line2Top + (sessLh - 3) / 2;
          roundRect(ctx, shareX - barW, trackY, barW, 3, 1.5, C.cellIdle);
          drawProviderMark(ctx, a.mark, shareX - barW, trackY, Math.max(3, barW * a.share), 3, 1.5);

          sy = line2Top + sessLh + 9;
          rule(ctx, sideX, sy, sideW, C.rule);
          sy += 1;
        });

        if (card.costInsight) {
          sy += 20;
          const ins2 = Object.assign({ size: 22, color: C.text, lineHeight: 27 }, TYPE.prose);
          wrap(ctx, card.costInsight, sideW, ins2).slice(0, 3).forEach(function (l) {
            if (sy + ins2.lineHeight <= tokensTop - 12) {
              draw(ctx, l, sideX, sy, ins2);
              sy += ins2.lineHeight;
            }
          });
        }
      }

      function drawNumbersStory(ctx, card) {
        const X = 84, R = 996, T = 72, B = 1856;
        const w = R - X;
        const labelO = { size: S_SIZES.label, family: "mono", spacing: S_SIZES.label * 0.12, color: C.label };
        const labelH = normalLineHeight(ctx, labelO);
        const axisH = S_SIZES.axisGap + normalLineHeight(ctx, { size: S_SIZES.axis, family: "mono" });

        const footO = { size: 18, family: "mono", color: C.foot };
        const cmdO = { size: 26, family: "mono", color: C.text };
        const footRuleY = drawFooter(ctx, card, X, R, B, 26, 40, footO, cmdO);

        let y = T + drawTop(ctx, card, X, T, w, 24) + 60;

        const eyebrow = { size: 22, family: "mono", spacing: 22 * 0.14, color: card.accent };
        draw(ctx, card.eyebrow.toUpperCase(), X, y, eyebrow);
        y += normalLineHeight(ctx, eyebrow) + 14 + TYPE.eyebrowGap;

        const hero = TYPE.heroTechS;
        draw(ctx, card.hero, X, y, hero);
        y += hero.lineHeight + 18;

        const heroL = { size: 28, color: C.muted };
        draw(ctx, card.heroSubline, X, y, heroL);
        y += normalLineHeight(ctx, heroL) + 32;

        // Everything is measured before drawing, so the chart takes exactly the room left above the footer.
        const ins1 = Object.assign({ size: 44, color: C.text, lineHeight: 52 }, TYPE.prose);
        const ins2 = Object.assign({ size: 34, color: C.text, lineHeight: 42 }, TYPE.prose);
        const primary = card.insights[0] ? wrap(ctx, card.insights[0].text, w, ins1).slice(0, 2) : [];
        const secondary = card.insights[1] ? wrap(ctx, card.insights[1].text, w, ins2).slice(0, 2) : [];
        const nameO = { size: 26, color: C.text };
        const nameLh = normalLineHeight(ctx, nameO);
        const sessO = { size: 20, color: C.label };
        const sessLh = normalLineHeight(ctx, sessO);
        const tableH = labelH + 16 + 1 + card.agents.length * (18 + nameLh + 6 + sessLh + 18 + 1);
        const chartHead = labelH + 20;
        const CHART_MIN = 72, CHART_MAX = 360;
        const secondaryH = secondary.length > 0 ? 36 + secondary.length * ins2.lineHeight : 0;
        const chartRoom = footRuleY - STORY_MIN_FOOT_GAP - y - (primary.length * ins1.lineHeight + 52) - tableH - secondaryH - 56 - chartHead - axisH;
        const chartH = Math.max(CHART_MIN, Math.min(CHART_MAX, chartRoom));

        primary.forEach(function (l) {
          draw(ctx, l, X, y, ins1);
          y += ins1.lineHeight;
        });
        y += 52;

        // By agent table.
        const tokensX = card.hideUsd ? R - 110 : R - 265;
        const shareX = card.hideUsd ? R : R - 170;
        const barW = card.hideUsd ? 230 : 210;

        drawLabel(ctx, "By agent", X, y, S_SIZES);
        draw(ctx, "TOKENS", shareX, y, Object.assign({ align: "right" }, labelO));
        if (!card.hideUsd) {
          draw(ctx, "EST. USD", R, y, Object.assign({ align: "right" }, labelO));
        }
        y += labelH + 16;
        rule(ctx, X, y, w, C.rule);
        y += 1;

        const tokO = { size: 26, weight: 500, color: C.text, align: "right" };
        const pctO = { size: 26, color: C.muted, align: "right" };
        const usdO = { size: 26, weight: 500, color: C.text, align: "right" };
        const dotOffset = nameO.size * 0.64 + 14;

        card.agents.forEach(function (a) {
          const rowTop = y + 18;
          providerDot(ctx, X, rowTop, nameO, a.mark);
          draw(ctx, a.label, X + dotOffset, rowTop, Object.assign({ maxWidth: tokensX - X - dotOffset - 120 }, nameO));
          draw(ctx, a.tokensText, tokensX, rowTop, tokO);
          draw(ctx, a.shareText, shareX, rowTop, pctO);
          if (!card.hideUsd) {
            draw(ctx, a.costText, R, rowTop, usdO);
          }

          const line2Top = rowTop + nameLh + 6;
          draw(ctx, a.sessionsText, X + dotOffset, line2Top, sessO);
          const trackY = line2Top + (sessLh - 6) / 2;
          roundRect(ctx, shareX - barW, trackY, barW, 6, 3, C.cellIdle);
          drawProviderMark(ctx, a.mark, shareX - barW, trackY, Math.max(6, barW * a.share), 6, 3);

          y = line2Top + sessLh + 18;
          rule(ctx, X, y, w, C.rule);
          y += 1;
        });

        if (secondary.length > 0) {
          y += 36;
          secondary.forEach(function (l) {
            draw(ctx, l, X, y, ins2);
            y += ins2.lineHeight;
          });
        }

        // The chart sits on the footer gap; any spare room opens up above it.
        y = Math.max(y + 56, footRuleY - STORY_MIN_FOOT_GAP - axisH - chartH - chartHead);
        drawLabel(ctx, card.chartLabel, X, y, S_SIZES);
        drawPartialCaption(ctx, card, X + w, y, S_SIZES);
        y += chartHead;
        const chartGap = card.monthly ? 16 : 5;
        drawPeriodBars(ctx, card, X, y, w, chartH, chartGap, 4, 2);
        drawMonthAxis(ctx, card, X, y + chartH + S_SIZES.axisGap, w, chartGap, S_SIZES);
      }

      // ---------- api cost card ----------

      function drawCostRows(ctx, card, x, top, w, o) {
        let y = top;
        card.rows.forEach(function (r) {
          const labelO = { size: o.label, color: C.muted };
          const amountO = { size: o.amount, weight: 600, color: r.available ? C.text : C.muted, align: "right" };
          const lineH = Math.max(normalLineHeight(ctx, labelO), normalLineHeight(ctx, amountO));
          const amountW = width(ctx, r.amount, amountO);
          draw(ctx, r.label, x, y, Object.assign({ lineHeight: lineH, maxWidth: w - amountW - 24 }, labelO));
          draw(ctx, r.amount, x + w, y, Object.assign({ lineHeight: lineH }, amountO));
          y += lineH + o.barGap;
          roundRect(ctx, x, y, w, o.bar, o.bar / 2, C.cellIdle);
          if (r.share > 0) roundRect(ctx, x, y, Math.max(o.bar, w * r.share), o.bar, o.bar / 2, r.color);
          y += o.bar + o.rowGap;
        });
        return y - top - o.rowGap;
      }

      function drawApiCostHorizontal(ctx, card) {
        const X = 56, R = 1144, T = 46, B = 635;
        const W = R - X;
        const footO = { size: 11, family: "mono", color: C.foot };
        const footRuleY = drawFooter(ctx, card, X, R, B, 12, 32, footO, footO);

        let y = T + drawTop(ctx, card, X, T, W, 12.5) + 28;
        const eyebrow = { size: 12, family: "mono", spacing: 12 * 0.14, color: card.accent };
        draw(ctx, card.eyebrow.toUpperCase(), X, y, eyebrow);
        y += normalLineHeight(ctx, eyebrow) + 6 + TYPE.eyebrowGap;

        // The dollar sign and comma reach past the line box, so the hero gets room above and below.
        const hero = TYPE.heroTechH;
        y += hero.size * 0.1;
        draw(ctx, card.hero, X, y, hero);
        y += hero.lineHeight + hero.size * 0.16;
        const sub = { size: 15.5, color: C.muted };
        draw(ctx, card.heroSubline, X, y, sub);
        y += normalLineHeight(ctx, sub) + 28;

        const contentBottom = footRuleY - 16;

        drawLabel(ctx, card.rowsLabel, X, y, H_SIZES);
        y += normalLineHeight(ctx, { size: H_SIZES.label, family: "mono" }) + 14;
        y += drawCostRows(ctx, card, X, y, W, { label: 15, amount: 22, bar: 10, barGap: 8, rowGap: 18 }) + 24;

        const callO = Object.assign({ size: 26, color: C.text, lineHeight: 30 }, TYPE.prose);
        wrap(ctx, card.callout, W, callO).slice(0, 2).forEach(function (l) {
          if (y + callO.lineHeight <= contentBottom - 8) {
            draw(ctx, l, X, y, callO);
            y += callO.lineHeight;
          }
        });
      }

      function drawApiCostStory(ctx, card) {
        const X = 84, R = 996, T = 72, B = 1856;
        const w = R - X;
        const footO = { size: 18, family: "mono", color: C.foot };
        const cmdO = { size: 26, family: "mono", color: C.text };
        const footRuleY = drawFooter(ctx, card, X, R, B, 26, 40, footO, cmdO);

        const topY = T + drawTop(ctx, card, X, T, w, 24);
        const eyebrow = { size: 22, family: "mono", spacing: 22 * 0.14, color: card.accent };
        const hero = TYPE.heroTechS;
        const sub = { size: 28, color: C.muted };
        const headH = normalLineHeight(ctx, eyebrow) + 14 + TYPE.eyebrowGap + hero.size * 0.1 + hero.lineHeight + hero.size * 0.16 + normalLineHeight(ctx, sub);
        const labelH = normalLineHeight(ctx, { size: S_SIZES.label, family: "mono" }) + 28;
        const rowsO = { label: 26, amount: 40, bar: 20, barGap: 16, rowGap: 44 };
        const rowsH = card.rows.length * (normalLineHeight(ctx, { size: rowsO.amount, weight: 600 }) + rowsO.barGap + rowsO.bar) + (card.rows.length - 1) * rowsO.rowGap;
        const callO = Object.assign({ size: 48, color: C.text, lineHeight: 58 }, TYPE.prose);
        const callLines = wrap(ctx, card.callout, w, callO).slice(0, 3);
        const blockH = labelH + rowsH + 80 + callLines.length * callO.lineHeight;

        // The hero and the comparison sit as one group, centered between the top line and the footer.
        const gap = 140;
        const room = footRuleY - STORY_MIN_FOOT_GAP - topY;
        let y = topY + Math.max(64, (room - headH - gap - blockH) / 2);
        draw(ctx, card.eyebrow.toUpperCase(), X, y, eyebrow);
        y += normalLineHeight(ctx, eyebrow) + 14 + TYPE.eyebrowGap;
        y += hero.size * 0.1;
        draw(ctx, card.hero, X, y, Object.assign({ maxWidth: w }, hero));
        y += hero.lineHeight + hero.size * 0.16;
        draw(ctx, card.heroSubline, X, y, sub);
        y += normalLineHeight(ctx, sub) + gap;

        drawLabel(ctx, card.rowsLabel, X, y, S_SIZES);
        y += labelH;
        y += drawCostRows(ctx, card, X, y, w, rowsO) + 80;
        callLines.forEach(function (l) {
          draw(ctx, l, X, y, callO);
          y += callO.lineHeight;
        });
      }

      // ---------- receipt theme ----------

      const R_INK = { desk: "#151514", paper: "#f1ede3", ink: "#25231f", soft: "#79746a", faint: "#cdc7b9" };

      function hashString(str) {
        let h = 2166136261;
        for (let i = 0; i < str.length; i += 1) {
          h ^= str.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        return h >>> 0;
      }
      function seededRandom(seed) {
        let s = seed || 1;
        return function () {
          s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
          return s / 4294967296;
        };
      }
      function stampInk(accent) {
        return mix(accent, "#2a1d14", 0.45);
      }

      // Torn edges run along the receipt's short sides: top and bottom in Story, left and right in Horizontal.
      function drawPaper(ctx, x, y, w, h, tooth, sideways, seed) {
        const steps = Math.round((sideways ? h : w) / tooth);
        const step = (sideways ? h : w) / steps;
        ctx.fillStyle = R_INK.paper;
        ctx.beginPath();
        if (sideways) {
          ctx.moveTo(x, y);
          for (let i = 0; i < steps; i += 1) ctx.lineTo(x + (i % 2 === 0 ? tooth * 0.5 : 0), y + (i + 0.5) * step);
          ctx.lineTo(x, y + h);
          for (let i = steps - 1; i >= 0; i -= 1) ctx.lineTo(x + w - (i % 2 === 0 ? tooth * 0.5 : 0), y + (i + 0.5) * step);
          ctx.lineTo(x + w, y);
        } else {
          ctx.moveTo(x, y);
          for (let i = 0; i < steps; i += 1) ctx.lineTo(x + (i + 0.5) * step, y + (i % 2 === 0 ? tooth * 0.5 : 0));
          ctx.lineTo(x + w, y + h);
          for (let i = steps - 1; i >= 0; i -= 1) ctx.lineTo(x + (i + 0.5) * step, y + h - (i % 2 === 0 ? tooth * 0.5 : 0));
          ctx.lineTo(x, y + h);
        }
        ctx.closePath();
        ctx.fill();
        const rand = seededRandom(seed);
        const specks = Math.round((w * h) / 900);
        for (let i = 0; i < specks; i += 1) {
          ctx.fillStyle = "rgba(60,52,40," + (0.03 + rand() * 0.05).toFixed(3) + ")";
          ctx.fillRect(x + tooth + rand() * (w - 2 * tooth), y + tooth + rand() * (h - 2 * tooth), 1 + rand() * 1.5, 1 + rand() * 1.5);
        }
      }

      function dashedRule(ctx, x, y, w, dash) {
        ctx.fillStyle = R_INK.soft;
        for (let cx = x; cx < x + w; cx += dash * 2) ctx.fillRect(cx, y, Math.min(dash, x + w - cx), Math.max(1.5, dash / 5));
      }

      function receiptRow(ctx, left, right, x, r, top, o, rightO) {
        const rw = right ? width(ctx, right, rightO || o) : 0;
        draw(ctx, left, x, top, Object.assign({ maxWidth: r - x - rw - o.size }, o));
        if (right) draw(ctx, right, r, top, Object.assign({}, rightO || o, { align: "right" }));
        return o.lineHeight || normalLineHeight(ctx, o);
      }

      // Every evidence kind prints as bars whose inked part is the persona's proof, or as plain lines.
      function weeklyCounts(days, lastDayIndex, pick) {
        const weeks = new Array(Math.ceil(Math.min(days.length, lastDayIndex + 1) / 7)).fill(0);
        days.forEach(function (v, i) { if (i <= lastDayIndex && pick(v, i)) weeks[Math.floor(i / 7)] += 1; });
        return weeks;
      }
      function gridActive(ev) {
        const days = Array.isArray(ev.dailyOutputTokens) ? ev.dailyOutputTokens : [];
        return ev.dailyActive || days.map(function (v) { return v !== null; });
      }
      function lastIndex(ev, active) {
        return Math.max(num(ev.lastDayIndex), active.lastIndexOf(true));
      }
      const RECEIPT_EVIDENCE = {
        "hours": function (ev) {
          const hl = new Set(ev.highlightHours || []);
          const values = (ev.sessionsByHour || []).slice(0, 24);
          return { values: values, inked: values.map(function (v, h) { return hl.has(h) ? v : 0; }) };
        },
        "weekdays": function (ev) {
          const values = (ev.activeDaysByWeekday || []).slice(0, 7);
          return { values: values, inked: values.map(function (v, d) { return d >= 5 ? v : 0; }) };
        },
        "longest-sessions": function (ev) {
          const values = (ev.durationsMs || []).slice(0, 10);
          return { values: values, inked: values.map(function (v) { return v > ev.highlightAboveMs ? v : 0; }) };
        },
        "sessions-per-day": function (ev) {
          const values = ev.activeDaysBySessionCount || [];
          return { values: values, inked: values.map(function (v, i) { return i + 1 >= ev.highlightFrom ? v : 0; }) };
        },
        "streak-grid": function (ev) {
          const active = gridActive(ev);
          const last = lastIndex(ev, active);
          return {
            values: weeklyCounts(active, last, function (a) { return a; }),
            inked: weeklyCounts(active, last, function (a, i) { return a && i >= ev.streakStartIndex && i <= ev.streakEndIndex; }),
          };
        },
        "day-grid": function (ev) {
          const active = gridActive(ev);
          const values = weeklyCounts(active, lastIndex(ev, active), function (a) { return a; });
          return { values: values, inked: values };
        },
        "multi-agent-days": function (ev) {
          const days = Array.isArray(ev.dailyAgentCounts) ? ev.dailyAgentCounts : [];
          const last = Math.max(num(ev.lastDayIndex), days.map(function (c) { return c > 0; }).lastIndexOf(true));
          return {
            values: weeklyCounts(days, last, function (c) { return c > 0; }),
            inked: weeklyCounts(days, last, function (c) { return c >= 2; }),
          };
        },
        "agent-models": function (ev) {
          return { lines: (ev.models || []).slice(0, 5).map(function (m) { return [m.model, fmtPct(m.share)]; }) };
        },
        "tool-calls-per-session": function (ev) {
          const buckets = Array.isArray(ev.buckets) ? ev.buckets : [];
          const values = buckets.map(function (b) { return num(b.sessions); });
          return { values: values, inked: values.map(function (v, i) { return i >= ev.highlightFromIndex ? v : 0; }) };
        },
        "return-grid": function (ev) {
          const active = gridActive(ev);
          const last = lastIndex(ev, active);
          const returns = new Set(ev.returnDayIndices || []);
          return {
            values: weeklyCounts(active, last, function (a) { return a; }),
            inked: weeklyCounts(active, last, function (a, i) { return a && returns.has(i); }),
          };
        },
        "child-runs-per-session": function (ev) {
          const buckets = Array.isArray(ev.buckets) ? ev.buckets : [];
          const values = buckets.map(function (b) { return num(b.sessions); });
          return { values: values, inked: values.map(function (v, i) { return i >= ev.highlightFromIndex ? v : 0; }) };
        },
      };

      function receiptEvidenceText(card) {
        const ev = card.persona.evidence;
        const printed = RECEIPT_EVIDENCE[ev.kind](ev);
        const title = evidenceTitle(ev, card.year);
        return printed.lines ? title + ": " + printed.lines.map(function (l) { return l[0] + " " + l[1]; }).join(", ") : title;
      }
      function receiptEvidenceHeight(ctx, ev, barsH, o) {
        const printed = RECEIPT_EVIDENCE[ev.kind](ev);
        return printed.lines ? printed.lines.length * o.lineHeight : barsH;
      }

      function drawReceiptEvidence(ctx, ev, x, top, w, barsH, o) {
        const printed = RECEIPT_EVIDENCE[ev.kind](ev);
        if (printed.lines) {
          let y = top;
          printed.lines.forEach(function (l) { y += receiptRow(ctx, l[0], l[1], x, x + w, y, o); });
          return;
        }
        const n = printed.values.length;
        if (n === 0) return;
        const gap = n > 30 ? 2 : Math.max(3, Math.round(w / n / 6));
        const bw = (w - gap * (n - 1)) / n;
        const max = Math.max.apply(null, printed.values.concat([0]));
        printed.values.forEach(function (v, i) {
          const bx = x + i * (bw + gap);
          const h = max > 0 && v > 0 ? Math.max(2, barsH * v / max) : 1;
          ctx.fillStyle = R_INK.faint;
          ctx.fillRect(bx, top + barsH - h, bw, h);
          const inked = max > 0 ? barsH * num(printed.inked[i]) / max : 0;
          if (inked > 0) {
            ctx.fillStyle = R_INK.ink;
            ctx.fillRect(bx, top + barsH - Math.max(2, inked), bw, Math.max(2, inked));
          }
        });
      }

      function drawBarcode(ctx, seed, x, top, w, h) {
        const rand = seededRandom(seed);
        ctx.fillStyle = R_INK.ink;
        let cx = x;
        while (cx < x + w) {
          const bar = 1 + Math.floor(rand() * 3) * 1.5;
          const space = 1.5 + Math.floor(rand() * 3) * 1.5;
          ctx.fillRect(cx, top, Math.min(bar, x + w - cx), h);
          cx += bar + space;
        }
      }

      function stampStyle(persona, size) {
        const ink = stampInk(persona.accent);
        return {
          ink: ink,
          head: { size: size * 0.36, family: "mono", weight: 500, spacing: size * 0.08, color: ink, align: "center" },
          title: { size: size, family: "mono", weight: 500, spacing: size * 0.02, color: ink, align: "center" },
        };
      }
      function measureStamp(ctx, persona, size) {
        const st = stampStyle(persona, size);
        const w = Math.max(width(ctx, persona.title.toUpperCase(), st.title), width(ctx, "SERVED BY", st.head)) + size * 1.2;
        return { w: w, h: normalLineHeight(ctx, st.head) + normalLineHeight(ctx, st.title) + size * 0.7 };
      }
      function drawStamp(ctx, persona, cx, cy, size, angle) {
        const st = stampStyle(persona, size);
        const box = measureStamp(ctx, persona, size);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle);
        ctx.strokeStyle = st.ink;
        ctx.lineWidth = Math.max(2, size * 0.08);
        ctx.beginPath();
        ctx.roundRect(-box.w / 2, -box.h / 2, box.w, box.h, size * 0.2);
        ctx.stroke();
        const top = -box.h / 2 + size * 0.35;
        draw(ctx, "SERVED BY", 0, top, st.head);
        draw(ctx, persona.title.toUpperCase(), 0, top + normalLineHeight(ctx, st.head), st.title);
        ctx.restore();
        return box;
      }

      // Tokens lead the bill so the USD lines read as one sum: subtotal, cache discount, total.
      function drawReceiptBill(ctx, card, x, r, top, rowO, totalO) {
        let y = top;
        if (!card.bill) return receiptRow(ctx, "TOTAL TOKENS", card.processed, x, r, y, totalO);
        y += receiptRow(ctx, "TOTAL TOKENS", card.processed, x, r, y, rowO);
        y += receiptRow(ctx, "SUBTOTAL", card.bill.subtotal, x, r, y, rowO);
        if (card.bill.discount) y += receiptRow(ctx, "CACHE DISCOUNT", card.bill.discount, x, r, y, rowO);
        y += receiptRow(ctx, "TOTAL", card.bill.total, x, r, y, totalO);
        return y - top;
      }

      function drawReceiptItems(ctx, card, x, r, top, rowO, headO) {
        let y = top;
        const priceW = card.lineItems.reduce(function (max, item) {
          return Math.max(max, item.price ? width(ctx, item.price, rowO) : 0);
        }, width(ctx, "USD", headO)) + rowO.size * 2.5;
        const tokensR = card.bill ? r - priceW : r;
        draw(ctx, "ITEM", x, y, headO);
        draw(ctx, "TOKENS", tokensR, y, Object.assign({ align: "right" }, headO));
        if (card.bill) draw(ctx, "USD", r, y, Object.assign({ align: "right" }, headO));
        y += headO.lineHeight;
        card.lineItems.forEach(function (item) {
          draw(ctx, item.label.toUpperCase(), x, y, Object.assign({ maxWidth: tokensR - x - rowO.size * 5 }, rowO));
          draw(ctx, item.tokens, tokensR, y, Object.assign({ align: "right" }, rowO));
          if (item.price) draw(ctx, item.price, r, y, Object.assign({ align: "right" }, rowO));
          y += rowO.lineHeight;
        });
        if (card.lineItems.length === 0) {
          draw(ctx, "NO SESSIONS YET", x, y, Object.assign({}, rowO, { color: R_INK.soft }));
          y += rowO.lineHeight;
        }
        return y - top;
      }

      function receiptSeed(card) {
        return hashString(card.year + "|" + card.persona.id + "|" + card.hero + "|" + card.processed);
      }

      function showsTopModels(card) {
        return card.topModels.length > 0;
      }

      // Rows that share the body line height: line items, bill, stats, evidence lines, top models.
      function receiptBodyRows(card) {
        const ev = RECEIPT_EVIDENCE[card.persona.evidence.kind](card.persona.evidence);
        return {
          count: Math.max(1, card.lineItems.length) + (card.bill ? (card.bill.discount ? 3 : 2) : 0) +
            card.activityStats.length + (ev.lines ? ev.lines.length : 0) + (showsTopModels(card) ? card.topModels.length : 0),
          evidenceLines: Boolean(ev.lines),
        };
      }

      // The first density, as [body line height, hero line height], whose fixed height plus rows fits.
      function fitDensity(densities, rows, fixed, available) {
        for (let i = 0; i < densities.length; i += 1) {
          if (fixed(densities[i][1]) + rows * densities[i][0] <= available) return densities[i];
        }
        return densities[densities.length - 1];
      }

      function drawReceiptStory(ctx, card) {
        const p = card.persona;
        const seed = receiptSeed(card);
        ctx.fillStyle = R_INK.desk;
        ctx.fillRect(0, 0, 1080, 1920);
        const PX = 110, PW = 860, PT = 36, PH = 1848;
        drawPaper(ctx, PX, PT, PW, PH, 22, false, seed);
        const X = PX + 64, R = PX + PW - 64, w = R - X, mid = X + w / 2;
        const ink = R_INK.ink;
        const head = { size: 21, family: "mono", spacing: 21 * 0.12, color: R_INK.soft, lineHeight: 31 };
        const center = { align: "center" };
        const RULE = 32, BARS = 84, TOTAL_LH = 52;
        function rule(y) { dashedRule(ctx, X, y, w, 10); return RULE; }

        const covO = { size: 17, family: "mono", color: R_INK.soft, lineHeight: 24 };
        const cov = card.footnote ? [card.footnote] : [];
        // The note prints as a footer line between the barcode and THANK YOU.
        const footNoteO = { size: 21, family: "mono", color: ink, lineHeight: 30, align: "center", maxWidth: w };
        const footNoteLines = card.note ? wrapBalanced(ctx, card.note, w - 40, footNoteO).slice(0, 2) : [];
        const footNoteH = footNoteLines.length > 0 ? footNoteLines.length * footNoteO.lineHeight + 18 : 0;
        const barcodeTop = PT + PH - 56 - cov.length * covO.lineHeight - 46 - 18 - 64 - footNoteH;
        const note = { size: 24, family: "mono", color: ink, lineHeight: 34, align: "center" };
        const noteLines = wrapBalanced(ctx, p.line, w - 40, note);
        const stampSize = Math.min(36, 36 * (w - 60) / measureStamp(ctx, p, 36).w);
        const stamp = measureStamp(ctx, p, stampSize);
        const stampBlockH = stamp.h + 26 + noteLines.length * note.lineHeight;

        const body = receiptBodyRows(card);
        const models = showsTopModels(card);
        const density = fitDensity(
          [[35, 139], [33, 139], [31, 139], [31, 118], [29, 118], [29, 102], [27, 102], [26, 92], [25, 84]],
          body.count,
          function (heroLh) {
            return 60 + 72 + head.lineHeight + 16 + RULE + head.lineHeight + heroLh + 14 + RULE + head.lineHeight + 10 + RULE +
              TOTAL_LH + 12 + RULE + 12 + RULE + head.lineHeight + 8 + (body.evidenceLines ? 0 : BARS) +
              (models ? 22 + head.lineHeight : 0) + 14 + RULE + 16;
          },
          barcodeTop - 24 - stampBlockH - PT,
        );
        const row = { size: Math.min(25, density[0] * 0.75), family: "mono", color: ink, lineHeight: density[0] };

        let y = PT + 60;
        draw(ctx, "AGENTYEAR", mid, y, Object.assign({ size: 62, family: "mono", weight: 500, spacing: 62 * 0.08, color: ink }, center));
        y += 72;
        draw(ctx, ("Receipt " + card.year + " · " + card.span).toUpperCase(), mid, y, Object.assign({}, head, center, { maxWidth: w }));
        y += head.lineHeight + 16;
        y += rule(y);

        draw(ctx, "OUTPUT TOKENS", mid, y, Object.assign({}, head, center));
        y += head.lineHeight;
        const heroSize = density[1] / 1.02;
        draw(ctx, card.hero, mid, y, Object.assign({ size: heroSize, family: "mono", weight: 500, spacing: -heroSize * 0.04, color: ink, lineHeight: density[1] }, center));
        y += density[1] + 14;
        y += rule(y);

        y += drawReceiptItems(ctx, card, X, R, y, row, head) + 10;
        y += rule(y);
        y += drawReceiptBill(ctx, card, X, R, y, row, { size: 38, family: "mono", weight: 500, color: ink, lineHeight: TOTAL_LH }) + 12;
        y += rule(y);
        card.activityStats.forEach(function (s) { y += receiptRow(ctx, s[0].toUpperCase(), s[1], X, R, y, row); });
        y += 12;
        y += rule(y);

        draw(ctx, evidenceTitle(p.evidence, card.year).toUpperCase(), X, y, Object.assign({ maxWidth: w }, head));
        y += head.lineHeight + 8;
        drawReceiptEvidence(ctx, p.evidence, X, y, w, BARS, row);
        y += receiptEvidenceHeight(ctx, p.evidence, BARS, row);
        if (models) {
          y += 22;
          draw(ctx, "TOP MODELS", X, y, head);
          y += head.lineHeight;
          card.topModels.forEach(function (m) { y += receiptRow(ctx, m.model, fmtPct(m.share), X, R, y, row); });
        }
        y += 14;
        y += rule(y);

        const covTop = PT + PH - 56 - cov.length * covO.lineHeight;
        cov.forEach(function (l, i) { draw(ctx, l, mid, covTop + i * covO.lineHeight, Object.assign({}, covO, center)); });
        draw(ctx, "THANK YOU · npx agentyear", mid, covTop - 46, Object.assign({ size: 25, family: "mono", weight: 500, color: ink, spacing: 1 }, center));
        drawBarcode(ctx, seed, X + 90, barcodeTop, w - 180, 64);
        footNoteLines.forEach(function (l, i) { draw(ctx, l, mid, barcodeTop + 64 + 18 + i * footNoteO.lineHeight, footNoteO); });

        const blockTop = y + Math.max(0, (barcodeTop - 24 - y - stampBlockH) / 2);
        drawStamp(ctx, p, mid, blockTop + stamp.h / 2, stampSize, -0.05);
        noteLines.forEach(function (l, i) { draw(ctx, l, mid, blockTop + stamp.h + 26 + i * note.lineHeight, note); });
      }

      function drawReceiptHorizontal(ctx, card) {
        const p = card.persona;
        const seed = receiptSeed(card);
        ctx.fillStyle = R_INK.desk;
        ctx.fillRect(0, 0, 1200, 675);
        const PX = 30, PY = 26, PW = 1140, PH = 623;
        drawPaper(ctx, PX, PY, PW, PH, 16, true, seed);
        const LX = PX + 58, LR = 590, RX = 652, RR = PX + PW - 58;
        const ink = R_INK.ink;
        const head = { size: 12.5, family: "mono", spacing: 12.5 * 0.12, color: R_INK.soft, lineHeight: 21 };
        const T = PY + 40, B = PY + PH - 36;
        const TOTAL_LH = 32;

        const models = showsTopModels(card);
        const leftRows = Math.max(1, card.lineItems.length) + (card.bill ? (card.bill.discount ? 3 : 2) : 0) + (models ? card.topModels.length : 0);
        const density = fitDensity(
          [[24, 84], [22, 84], [22, 70], [20, 70], [19, 60]],
          leftRows,
          function (heroLh) {
            return 50 + 14 + 16 + heroLh + 4 + 14 + head.lineHeight + 6 + 14 + TOTAL_LH + (models ? 8 + 14 + head.lineHeight : 0);
          },
          B - T,
        );
        const row = { size: Math.min(16, density[0] * 0.7), family: "mono", color: ink, lineHeight: density[0] };

        let y = T;
        draw(ctx, "AGENTYEAR", LX, y, { size: 34, family: "mono", weight: 500, spacing: 34 * 0.08, color: ink });
        draw(ctx, "RECEIPT · " + card.year, LR, y + 2, Object.assign({}, head, { align: "right" }));
        draw(ctx, card.span.toUpperCase(), LR, y + 20, Object.assign({}, head, { align: "right" }));
        y += 50;
        dashedRule(ctx, LX, y, LR - LX, 7);
        y += 14;
        draw(ctx, "OUTPUT TOKENS", LX, y, head);
        const heroSize = density[1] / 1.05;
        draw(ctx, card.hero, LX, y + 16, { size: heroSize, family: "mono", weight: 500, spacing: -heroSize * 0.04, color: ink, lineHeight: density[1] });
        y += 16 + density[1] + 4;
        dashedRule(ctx, LX, y, LR - LX, 7);
        y += 14;
        y += drawReceiptItems(ctx, card, LX, LR, y, row, head) + 6;
        dashedRule(ctx, LX, y, LR - LX, 7);
        y += 14;
        y += drawReceiptBill(ctx, card, LX, LR, y, row, { size: 22, family: "mono", weight: 500, color: ink, lineHeight: TOTAL_LH });
        if (models) {
          y += 8;
          dashedRule(ctx, LX, y, LR - LX, 7);
          y += 14;
          draw(ctx, "TOP MODELS", LX, y, head);
          y += head.lineHeight;
          card.topModels.forEach(function (m) { y += receiptRow(ctx, m.model, fmtPct(m.share), LX, LR, y, row); });
        }

        for (let ty = T; ty < B; ty += 14) {
          ctx.fillStyle = R_INK.faint;
          ctx.fillRect(621, ty, 1.5, 7);
        }

        const stampSize = Math.min(24, 24 * (RR - RX - 30) / measureStamp(ctx, p, 24).w);
        const stamp = measureStamp(ctx, p, stampSize);
        drawStamp(ctx, p, RX + 10 + stamp.w / 2, T + 6 + stamp.h / 2, stampSize, -0.05);
        const covO = { size: 10.5, family: "mono", color: R_INK.soft, lineHeight: 15 };
        const cov = card.footnote ? [card.footnote] : [];
        const barH = 32;
        const barTop = B - cov.length * covO.lineHeight - 10 - barH;
        const noteO = { size: 15, family: "mono", color: ink, lineHeight: 22 };
        const personaLines = wrapBalanced(ctx, p.line, RR - RX, noteO);

        // The note prints as up to two footer lines above the barcode. To keep five evidence rows
        // readable, it first tightens the rows and gaps above the evidence, then drops to one line.
        const footNoteO = { size: 12.5, family: "mono", color: ink, lineHeight: 18, maxWidth: RR - RX };
        const twoLineNote = card.note ? wrapBalanced(ctx, card.note, RR - RX, footNoteO).slice(0, 2) : [];
        const tightness = [{ lh: 22, gap: 1 }, { lh: 20, gap: 0.75 }, { lh: 18, gap: 0.5 }];
        function receiptRightLayout(noteLines, t) {
          const footNoteH = noteLines.length > 0 ? noteLines.length * footNoteO.lineHeight + 10 : 0;
          const evTop = T + stamp.h + 24 * t.gap + personaLines.length * t.lh + (10 + 12 + 8 + 12) * t.gap +
            card.activityStats.length * t.lh + head.lineHeight + 4;
          return { noteLines: noteLines, footNoteH: footNoteH, t: t, evRoom: barTop - footNoteH - 12 - evTop };
        }
        const EV_MIN_ROW = 18;
        const layouts = card.note
          ? tightness.map(function (t) { return receiptRightLayout(twoLineNote, t); })
            .concat(tightness.map(function (t) { return receiptRightLayout([card.note], t); }))
          : [receiptRightLayout([], tightness[0])];
        const RL = layouts.find(function (l) { return l.evRoom >= 5 * EV_MIN_ROW; }) || layouts[layouts.length - 1];
        const footNoteLineO = RL.noteLines.length === 1 ? fitLine(ctx, card.note, footNoteO, 10.5) : footNoteO;
        const gap = RL.t.gap;

        let sy = T + stamp.h + 24 * gap;
        const personaO = Object.assign({}, noteO, { lineHeight: RL.t.lh });
        personaLines.forEach(function (l) { draw(ctx, l, RX, sy, personaO); sy += personaO.lineHeight; });
        sy += 10 * gap;
        dashedRule(ctx, RX, sy, RR - RX, 7);
        sy += 12 * gap;
        const statO = { size: 15, family: "mono", color: ink, lineHeight: RL.t.lh };
        card.activityStats.forEach(function (s) { sy += receiptRow(ctx, s[0].toUpperCase(), s[1], RX, RR, sy, statO); });
        sy += 8 * gap;
        dashedRule(ctx, RX, sy, RR - RX, 7);
        sy += 12 * gap;

        RL.noteLines.forEach(function (l, i) { draw(ctx, l, RX, barTop - RL.footNoteH + i * footNoteO.lineHeight, footNoteLineO); });
        drawBarcode(ctx, seed, RX, barTop, 230, barH);
        draw(ctx, "THANK YOU", RR, barTop, { size: 15, family: "mono", weight: 500, color: ink, align: "right", spacing: 1 });
        draw(ctx, "npx agentyear", RR, barTop + 18, { size: 13, family: "mono", color: R_INK.soft, align: "right" });
        cov.forEach(function (l, i) { draw(ctx, l, RX, B - (cov.length - i) * covO.lineHeight, covO); });

        draw(ctx, evidenceTitle(p.evidence, card.year).toUpperCase(), RX, sy, Object.assign({ maxWidth: RR - RX }, head));
        sy += head.lineHeight + 4;
        const evRoom = barTop - RL.footNoteH - 12 - sy;
        drawReceiptEvidence(ctx, p.evidence, RX, sy, RR - RX, Math.max(24, Math.min(64, evRoom)),
          Object.assign({}, statO, { lineHeight: Math.min(statO.lineHeight, evRoom / 5) }));
      }

      // ---------- trading card theme ----------

      // Catmull-Rom through `pts`, `n` steps a span.
      function splinePoints(pts, n) {
        const out = [];
        for (let i = 0; i < pts.length - 1; i += 1) {
          const a = pts[Math.max(0, i - 1)], b = pts[i], c = pts[i + 1], d = pts[Math.min(pts.length - 1, i + 2)];
          for (let k = 0; k < n; k += 1) {
            const t = k / n;
            out.push([0, 1].map(function (j) {
              return 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t);
            }));
          }
        }
        out.push(pts[pts.length - 1]);
        return out;
      }
      // Emblems are block prints in a box 1000 wide centred on 0,0: ink, opaque white (`tint`), an accent
      // overprint (`mid`) and one part struck in foil.
      function blockPrint(ctx, inks) {
        const e = {
          ctx: ctx, ink: inks.ink, tint: inks.tint, mid: inks.mid, foil: inks.foil,
          fill: function (d, color) { ctx.fillStyle = color; ctx.fill(new Path2D(d)); },
          line: function (d, w, color) { ctx.lineWidth = w; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = color; ctx.stroke(new Path2D(d)); },
          oval: function (x, y, rx, ry, color, turn) { ctx.fillStyle = color; ctx.beginPath(); ctx.ellipse(x, y, rx, ry, turn || 0, 0, Math.PI * 2); ctx.fill(); },
          // A limb: a smooth line through `pts` that narrows from w0 to w1.
          limb: function (pts, w0, w1, color) {
            const s = splinePoints(pts, 14), left = [], right = [];
            s.forEach(function (p, i) {
              const a = s[Math.max(0, i - 1)], b = s[Math.min(s.length - 1, i + 1)];
              const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, w = (w0 + (w1 - w0) * i / (s.length - 1)) / 2;
              const nx = -(b[1] - a[1]) / len * w, ny = (b[0] - a[0]) / len * w;
              left.push([p[0] + nx, p[1] + ny]);
              right.unshift([p[0] - nx, p[1] - ny]);
            });
            ctx.fillStyle = color;
            ctx.beginPath();
            left.concat(right).forEach(function (p, i) { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
            ctx.closePath();
            ctx.fill();
            e.oval(s[0][0], s[0][1], w0 / 2, w0 / 2, color);
            e.oval(s[s.length - 1][0], s[s.length - 1][1], w1 / 2, w1 / 2, color);
            return s;
          },
          both: function (fn) { fn(); ctx.save(); ctx.scale(-1, 1); fn(); ctx.restore(); },
          inside: function (d, fn) { ctx.save(); ctx.clip(new Path2D(d)); fn(); ctx.restore(); },
        };
        return e;
      }
      const TRADING_EMBLEMS = {
        "night-owl": function (e) {
          e.oval(0, -60, 430, 430, e.tint);
          const body = "M-205,-430 C-150,-350 -80,-335 0,-335 C80,-335 150,-350 205,-430 C240,-330 255,-270 248,-190 C330,-60 330,200 190,340 C120,400 60,410 0,410 C-60,410 -120,400 -190,340 C-330,200 -330,-60 -248,-190 C-255,-270 -240,-330 -205,-430Z";
          e.fill(body, e.ink);
          e.inside("M0,-60 C150,-60 175,60 165,170 C155,300 80,385 0,385 C-80,385 -155,300 -165,170 C-175,60 -150,-60 0,-60Z", function () {
            for (let r = 0; r < 7; r += 1) for (let c = -3; c <= 3; c += 1) {
              const x = c * 74 + (r % 2 ? 37 : 0), y = 10 + r * 58;
              e.line("M" + (x - 30) + "," + y + " a30,34 0 0 0 60,0", 11, e.tint);
            }
          });
          e.both(function () {
            e.line("M208,-20 C262,80 250,220 190,310", 10, e.tint);
            e.line("M246,0 C286,90 278,190 238,262", 10, e.tint);
            e.oval(107, -195, 122, 122, e.tint);
            for (let i = 0; i < 22; i += 1) {
              const a = i / 22 * Math.PI * 2;
              e.line("M" + (107 + Math.cos(a) * 96) + "," + (-195 + Math.sin(a) * 96) + " L" + (107 + Math.cos(a) * 112) + "," + (-195 + Math.sin(a) * 112), 7, e.ink);
            }
            e.oval(107, -195, 84, 84, e.ink);
            e.oval(107, -195, 74, 74, e.foil);
            e.oval(100, -190, 40, 40, e.ink);
            e.oval(88, -205, 11, 11, e.tint);
          });
          e.fill("M0,-165 L36,-105 C28,-70 12,-48 0,-36 C-12,-48 -28,-70 -36,-105Z", e.mid);
          e.limb([[-470, 440], [-160, 420], [180, 428], [470, 400]], 44, 26, e.ink);
          e.both(function () { [58, 92, 126].forEach(function (x) { e.oval(x, 408, 15, 34, e.mid); }); });
          e.fill("M330,395 C350,330 420,320 450,330 C440,375 400,405 330,395Z M-350,445 C-390,400 -460,395 -480,410 C-460,450 -410,470 -350,445Z", e.ink);
        },
        "early-bird": function (e) {
          e.inside("M-520,-520H520V390H-520Z", function () {
            e.oval(0, 390, 370, 370, e.tint);
            for (let i = 1; i < 18; i += 1) {
              const a = Math.PI + i / 18 * Math.PI, r1 = 405, r2 = i % 2 ? 470 : 530;
              e.line("M" + Math.cos(a) * r1 + "," + (390 + Math.sin(a) * r1) + " L" + Math.cos(a) * r2 + "," + (390 + Math.sin(a) * r2), 12, e.ink);
            }
          });
          e.line("M-480,396H480", 16, e.ink);
          e.line("M-300,432H330 M-140,466H190", 12, e.ink);
          e.line("M-20,230 L-40,390 M60,230 L70,390", 17, e.ink);
          e.line("M-100,392 L-40,372 L10,392 M20,392 L70,372 L125,392", 15, e.ink);
          e.fill("M235,-215 C215,-330 70,-365 -5,-270 C-50,-205 -130,-130 -235,-50 L-455,70 C-462,100 -440,125 -410,128 L-235,120 C-165,250 30,315 160,215 C265,130 275,0 245,-95Z", e.ink);
          e.fill("M245,-95 C275,0 265,130 160,215 C100,255 45,262 -10,255 C130,190 170,40 130,-110 C165,-85 205,-80 245,-95Z", e.mid);
          e.fill("M-150,-50 C-30,-80 75,-25 70,65 C20,150 -120,160 -285,115 C-200,85 -160,25 -150,-50Z", e.tint);
          e.line("M-112,-10 C-40,-25 20,10 32,52 M-135,40 C-70,30 -20,55 -5,90 M-170,85 C-120,80 -80,90 -60,118", 11, e.ink);
          e.oval(128, -232, 34, 34, e.tint);
          e.oval(134, -232, 18, 18, e.ink);
          e.fill("M226,-240 C280,-230 330,-200 352,-176 L238,-160Z M236,-148 L330,-146 C300,-115 265,-108 240,-112Z", e.ink);
          e.line("M286,-160 C360,-130 320,-70 372,-52 C430,-32 400,40 448,48", 40, e.ink);
          e.line("M286,-160 C360,-130 320,-70 372,-52 C430,-32 400,40 448,48", 26, e.foil);
        },
        "multi-agent-conductor": function (e) {
          e.oval(0, -60, 430, 430, e.tint);
          const arms = [
            [[150, 0], [270, 10], [330, -90], [318, -230], [352, -300]],
            [[150, 50], [320, 90], [430, 30], [425, -90], [370, -105], [372, -50]],
            [[120, 90], [260, 200], [400, 210], [440, 110], [385, 80], [360, 125]],
            [[60, 110], [130, 290], [270, 380], [400, 330], [390, 265], [335, 275]],
          ];
          e.line("M318,-246 L476,-470", 24, e.ink);
          e.line("M318,-246 L476,-470", 12, e.foil);
          [1, -1].forEach(function (side) {
            e.ctx.save();
            e.ctx.scale(side, 1);
            arms.forEach(function (a, k) {
              const s = e.limb(a, 92, 24, e.ink);
              s.forEach(function (p, i) {
                if (i < 12 || i % 6 !== 0 || i > s.length - 6) return;
                const n = s[i + 1], len = Math.hypot(n[0] - p[0], n[1] - p[1]) || 1, w = 34 * (1 - i / s.length) ;
                const r = 12 * (1 - i / s.length) + 4;
                e.oval(p[0] - (n[1] - p[1]) / len * -w * 0.55, p[1] + (n[0] - p[0]) / len * -w * 0.55, r, r, e.tint);
              });
            });
            e.ctx.restore();
          });
          e.fill("M0,-445 C195,-445 270,-290 240,-140 C225,-65 190,-20 185,60 C150,160 70,180 0,180 C-70,180 -150,160 -185,60 C-190,-20 -225,-65 -240,-140 C-270,-290 -195,-445 0,-445Z", e.ink);
          e.line("M-150,-330 C-120,-380 -70,-400 -30,-405", 13, e.tint);
          e.oval(-165, -270, 11, 11, e.tint);
          e.both(function () {
            e.oval(98, -95, 62, 62, e.tint);
            e.fill("M56,-110 H140 V-80 H56Z", e.ink);
            e.line("M40,-182 C80,-205 125,-200 160,-170", 13, e.tint);
            e.fill("M0,62 L118,10 L118,132 L0,82Z", e.tint);
            e.line("M44,64 L92,48 M44,80 L92,96", 8, e.ink);
          });
          e.fill("M-26,42 H26 V102 H-26Z", e.mid);
        },
        "relentless-shipper": function (e) {
          e.line("M-480,400H480", 16, e.ink);
          e.line("M-400,436H-120 M-60,436H60 M130,436H420 M-260,470H-40 M30,470H300", 12, e.ink);
          const t = e.ctx;
          t.save();
          t.translate(-30, -205);
          t.rotate(-0.07);
          e.fill("M-290,-215H290V195H-290Z", e.ink);
          e.fill("M-270,-195H270V175H-270Z", e.tint);
          e.fill("M-270,-70H270V-56H-270Z M-270,50H270V64H-270Z", e.ink);
          e.line("M-240,-165h60 M-150,-130h90 M110,-160h110 M-230,-20h70 M140,10h80 M-210,100h80 M-90,135h50 M120,110h100 M170,145h50", 8, e.mid);
          e.fill("M-52,-215H52V195H-52Z", e.ink);
          e.fill("M-38,-215H38V195H-38Z", e.foil);
          e.fill("M150,-30 l45,-55 l45,55 h-28 v60 h-34 v-60Z", e.ink);
          t.restore();
          [[[-60, 110], [-170, 60], [-250, 250], [-330, 395]], [[-20, 120], [-70, 210], [-60, 300], [-130, 395]], [[30, 120], [90, 220], [60, 300], [120, 395]],
            [[70, 100], [170, 190], [190, 300], [270, 395]], [[-30, 110], [-130, 160], [-160, 280], [-230, 395]], [[50, 110], [120, 170], [140, 290], [200, 395]]].forEach(function (l) { e.limb(l, 30, 15, e.ink); });
          e.oval(-255, 105, 165, 108, e.ink, 0.28);
          e.line("M-345,18 C-300,60 -300,140 -345,185 M-275,15 C-225,70 -225,160 -270,212 M-205,40 C-165,90 -165,160 -198,205", 11, e.tint);
          e.oval(-95, 100, 34, 30, e.ink);
          e.oval(10, 85, 105, 66, e.ink, -0.1);
          e.oval(195, 70, 108, 88, e.ink, 0.2);
          e.oval(232, 45, 28, 28, e.tint);
          e.oval(238, 47, 14, 14, e.ink);
          e.line("M180,118 C205,128 235,122 255,108", 9, e.tint);
          e.limb([[285, 105], [335, 130], [325, 175]], 26, 10, e.ink);
          e.limb([[235, 0], [300, -90], [390, -80], [450, -20]], 20, 12, e.ink);
          e.limb([[200, -10], [290, -140], [390, -170], [470, -120]], 20, 12, e.ink);
        },
        "weekend-warrior": function (e) {
          e.oval(0, -20, 400, 400, e.tint);
          // Seven ridges a horn, one per weekday; the weekend pair is struck in foil.
          e.both(function () {
            e.fill("M90,-150 C170,-185 260,-150 300,-85 C230,-70 150,-70 95,-95Z", e.ink);
            e.line("M140,-130 C185,-140 230,-125 260,-100", 9, e.mid);
            const cx = 268, cy = -70, at = function (u, k) {
              const a = (-150 + u * 350) * Math.PI / 180, r = 220 - u * 100, w = 72 * (1 - u * 0.72);
              return (cx + Math.cos(a) * (r + k * w) * 0.95) + "," + (cy + Math.sin(a) * (r + k * w));
            };
            for (let i = 0; i < 7; i += 1) {
              const u0 = i / 7, u1 = (i + 1) / 7, pad = 0.008;
              [[-1.18, 0, e.ink], [-0.8, pad, i >= 5 ? e.foil : e.ink]].forEach(function (layer) {
                const outer = [], inner = [];
                for (let k = 0; k <= 8; k += 1) {
                  const u = u0 + layer[1] + (u1 - u0 - 2 * layer[1]) * k / 8;
                  outer.push(at(u, -layer[0]));
                  inner.unshift(at(u, layer[0]));
                }
                e.fill("M" + outer.concat(inner).join("L") + "Z", layer[2]);
              });
              if (i < 5) e.line("M" + at(u1, -0.95) + "L" + at(u1, 0.95), 10, e.tint);
              if (i < 5) e.line("M" + at((u0 + u1) / 2, -0.5) + "L" + at((u0 + u1) / 2, 0.5), 7, e.tint);
            }
          });
          e.fill("M-125,-215 C-70,-260 70,-260 125,-215 C150,-110 115,20 100,150 C112,215 92,300 60,335 C30,362 -30,362 -60,335 C-92,300 -112,215 -100,150 C-115,20 -150,-110 -125,-215Z", e.ink);
          [[-95, -235, 50], [95, -235, 50], [-45, -275, 56], [45, -275, 56], [0, -215, 60], [-60, -190, 44], [60, -190, 44]].forEach(function (c) {
            e.oval(c[0], c[1], c[2], c[2], e.ink);
            e.ctx.lineWidth = 11; e.ctx.strokeStyle = e.tint; e.ctx.beginPath(); e.ctx.arc(c[0], c[1], c[2] * 0.55, 0.4, 5); e.ctx.stroke();
          });
          e.both(function () {
            e.fill("M42,-70 C62,-105 100,-108 122,-88 C112,-52 72,-40 42,-70Z", e.tint);
            e.fill("M62,-84 H106 V-66 H62Z", e.ink);
            e.line("M44,-20 C56,60 58,120 52,190", 10, e.tint);
            e.line("M14,268 C30,240 52,232 72,240", 12, e.tint);
          });
          e.line("M0,275 V312 M-34,318 C-15,330 15,330 34,318", 10, e.tint);
          e.fill("M-34,352 C-26,400 -10,440 0,470 C10,440 26,400 34,352Z", e.ink);
        },
        "marathoner": function (e) {
          e.inside("M-520,-520H520V330H-520Z", function () { e.oval(-20, -40, 415, 415, e.tint); });
          e.line("M-480,330H480", 16, e.ink);
          e.line("M-420,366H-260 M-200,366H40 M110,366H200 M260,366H420 M-300,400H-80 M0,400H260", 12, e.ink);
          e.limb([[-320, 150], [-400, 190], [-450, 180]], 46, 10, e.ink);
          [[-235, 160], [185, 160]].forEach(function (p) {
            e.fill("M" + (p[0] - 75) + "," + p[1] + " h150 c5,70 20,110 35,168 h-175 c-5,-50 -10,-110 -10,-168Z", e.ink);
            [0, 34, 68].forEach(function (d) { e.line("M" + (p[0] + 28 + d) + ",326 v-24", 9, e.tint); });
            e.line("M" + (p[0] - 35) + ",215 h20 M" + (p[0] + 15) + ",235 h22 M" + (p[0] - 15) + ",262 h20", 9, e.tint);
          });
          e.limb([[250, 140], [350, 90], [395, -20]], 130, 92, e.ink);
          e.fill("M335,-60 C340,-140 440,-160 490,-95 C515,-55 500,-20 460,-10 C420,10 350,10 335,-60Z", e.ink);
          e.oval(432, -84, 22, 22, e.tint);
          e.oval(437, -84, 11, 11, e.ink);
          e.line("M500,-52 C470,-42 450,-42 428,-50 M318,60 C345,75 370,72 392,55 M300,100 C330,118 362,115 385,96", 9, e.tint);
          const shell = "M-375,165 C-390,-290 270,-330 318,165Z";
          e.fill(shell, e.ink);
          const scute = function (pts, color, inner) {
            e.fill("M" + pts.join("L") + "Z", color);
            if (inner) {
              const c = [0, 1].map(function (j) { return pts.reduce(function (s, p) { return s + p[j]; }, 0) / pts.length; });
              [0.66, 0.36].forEach(function (k) {
                e.line("M" + pts.map(function (p) { return [c[0] + (p[0] - c[0]) * k, c[1] + (p[1] - c[1]) * k]; }).join("L") + "Z", 8, e.ink);
              });
            }
          };
          e.inside("M-352,108 C-345,-262 235,-300 292,108Z", function () {
            scute([[-115, -165], [50, -165], [110, -45], [50, 70], [-115, 70], [-175, -45]], e.foil, true);
            scute([[-400, -50], [-195, -50], [-135, 70], [-170, 130], [-400, 130]], e.tint, true);
            scute([[130, -50], [400, -50], [400, 130], [105, 130], [70, 70]], e.tint, true);
            scute([[-400, -70], [-192, -66], [-130, -180], [-190, -290], [-400, -290]], e.mid, true);
            scute([[127, -66], [400, -70], [400, -290], [120, -290], [66, -180]], e.mid, true);
            scute([[-115, -185], [50, -185], [110, -300], [-175, -300]], e.tint, false);
            scute([[-118, 90], [52, 90], [80, 140], [-150, 140]], e.mid, false);
          });
          e.fill("M-400,120 H345 C352,150 340,182 315,190 H-370 C-398,182 -408,150 -400,120Z", e.ink);
          for (let x = -365; x < 310; x += 76) e.fill("M" + x + ",138 h58 l-8,34 h-58Z", e.tint);
        },
        "sprinter": function (e) {
          e.fill("M-500,-190H-120L-140,-168H-500Z M-500,-110H-250L-270,-88H-500Z M-500,-30H-340L-355,-8H-500Z", e.foil);
          e.line("M-480,330H-200 M-130,330H300 M360,330H480 M-380,366H-60 M20,366H250", 13, e.ink);
          e.limb([[-200, 60], [-310, 150], [-390, 130], [-490, 210]], 70, 26, e.mid);
          e.limb([[180, 0], [290, 90], [390, 80], [480, 130]], 60, 24, e.mid);
          e.fill("M300,-190 C290,-290 190,-420 85,-440 C60,-400 140,-240 245,-165Z", e.mid);
          e.fill("M-330,30 C-320,-110 -190,-160 -60,-130 C30,-110 110,-120 190,-180 C225,-240 320,-265 375,-215 C415,-195 438,-160 432,-125 C425,-90 395,-72 350,-75 C320,-70 290,-40 270,10 C245,80 180,110 90,90 C0,75 -60,80 -120,130 C-200,180 -320,150 -330,30Z", e.ink);
          e.limb([[-220, 80], [-280, 190], [-380, 190], [-490, 290]], 120, 28, e.ink);
          e.limb([[190, 30], [260, 130], [370, 150], [475, 220]], 80, 24, e.ink);
          e.fill("M305,-215 C250,-300 80,-365 -40,-325 C-50,-285 90,-185 250,-145Z", e.ink);
          e.fill("M235,-222 C170,-280 60,-315 -5,-304 C20,-270 120,-215 225,-195Z", e.tint);
          e.oval(-350, -20, 44, 38, e.tint);
          e.oval(345, -160, 26, 26, e.tint);
          e.oval(351, -158, 14, 14, e.ink);
          e.line("M-265,-10 C-250,-75 -170,-95 -110,-60 C-60,-25 -70,50 -130,90 M60,-85 C20,-50 10,10 35,50 M120,-95 C80,-60 70,10 95,55", 11, e.tint);
          e.oval(428, -158, 13, 11, e.tint);
          e.line("M385,-98 C400,-95 412,-98 422,-108", 8, e.tint);
        },
        "loyalist": function (e) {
          e.oval(20, -60, 430, 430, e.tint);
          e.limb([[-210, 390], [-380, 380], [-440, 270], [-390, 170]], 70, 22, e.ink);
          e.fill("M-30,-400 C50,-450 150,-430 195,-355 C240,-335 300,-325 345,-310 C375,-298 375,-235 340,-218 C300,-200 240,-195 205,-190 C175,-165 170,-130 180,-80 C205,20 200,110 192,200 L196,375 C225,385 255,395 255,425 C255,440 245,444 225,444 H95 L88,240 C70,320 45,350 42,392 C70,396 90,412 86,432 C84,442 76,444 60,444 H-200 C-330,430 -345,280 -275,160 C-215,65 -130,-20 -112,-130 C-108,-230 -110,-345 -30,-400Z", e.ink);
          e.line("M42,385 C-20,370 -40,290 10,220 C40,175 80,170 92,240", 12, e.tint);
          e.line("M-190,130 C-120,90 -40,100 0,150 M130,40 V190", 10, e.tint);
          e.fill("M-20,-385 C-105,-375 -165,-250 -140,-110 C-70,-85 20,-170 55,-310 C45,-350 15,-380 -20,-385Z", e.mid);
          e.line("M-20,-385 C-105,-375 -165,-250 -140,-110 C-70,-85 20,-170 55,-310", 11, e.tint);
          e.oval(145, -322, 24, 24, e.tint);
          e.oval(151, -320, 13, 13, e.ink);
          e.oval(352, -290, 34, 28, e.ink);
          e.line("M340,-235 C300,-225 270,-228 235,-245", 10, e.tint);
          e.limb([[-112, -70], [30, -40], [182, -105]], 44, 44, e.tint);
          e.limb([[-112, -70], [30, -40], [182, -105]], 20, 20, e.mid);
          e.oval(95, 2, 58, 58, e.ink);
          e.oval(95, 2, 47, 47, e.foil);
          e.line("M-480,448H480", 16, e.ink);
        },
        "daily-builder": function (e) {
          const hex = function (q, r, k) {
            const R = 120, x = R * Math.sqrt(3) * (q + r / 2), y = R * 1.5 * r, p = [];
            for (let i = 0; i < 6; i += 1) { const a = Math.PI / 3 * i - Math.PI / 2; p.push([x + Math.cos(a) * R * k, y + Math.sin(a) * R * k]); }
            return "M" + p.join("L") + "Z";
          };
          const cells = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1], [2, 0], [-2, 0], [2, -1], [-2, 1], [1, 1], [-1, -1], [2, -2], [-2, 2], [0, 2], [0, -2], [1, -2], [-1, 2]];
          cells.forEach(function (c) { e.fill(hex(c[0], c[1], 1.03), e.ink); });
          cells.forEach(function (c, i) { e.fill(hex(c[0], c[1], 0.9), [7, 13, 14].indexOf(i) >= 0 ? e.foil : [8, 16, 15].indexOf(i) >= 0 ? e.mid : e.tint); });
          e.both(function () {
            e.limb([[60, -60], [170, -130], [200, -250]], 24, 12, e.ink);
            e.limb([[70, -20], [220, 30], [280, 130]], 24, 12, e.ink);
            e.limb([[60, 20], [170, 130], [190, 290]], 26, 12, e.ink);
            e.limb([[35, -290], [70, -370], [140, -410]], 18, 12, e.ink);
            [[200, -90, 215, 84, -0.35], [165, 35, 150, 58, 0.45]].forEach(function (w) {
              e.oval(w[0], w[1], w[2], w[3], e.ink, w[4]);
              e.oval(w[0], w[1], w[2] - 14, w[3] - 14, e.tint, w[4]);
            });
            e.line("M60,-60 C170,-130 270,-160 370,-150 M80,-50 C190,-80 290,-100 380,-130 M60,0 C130,40 200,80 270,95", 8, e.ink);
          });
          const ab = "M0,-60 C130,-60 165,90 130,220 C100,320 45,385 0,420 C-45,385 -100,320 -130,220 C-165,90 -130,-60 0,-60Z";
          e.fill(ab, e.ink);
          e.inside(ab, function () { [50, 135, 220, 300].forEach(function (y) { e.line("M-170," + (y - 14) + " Q0," + (y + 42) + " 170," + (y - 14), 32, e.mid); }); });
          e.oval(0, -120, 118, 112, e.ink);
          e.line("M-60,-170 l14,22 M-20,-190 l8,26 M25,-190 l-4,26 M64,-168 l-12,22 M-72,-110 l20,12 M72,-110 l-20,12 M-30,-130 l8,22 M34,-130 l-8,22 M0,-95 v24", 8, e.mid);
          e.oval(0, -255, 88, 62, e.ink);
          e.both(function () { e.oval(56, -262, 22, 34, e.tint, -0.3); });
        },
        "pit-crew": function (e) {
          e.inside("M-520,-520H520V422H-520Z", function () { e.oval(-10, -35, 420, 420, e.tint); });
          // Bushy ringed tail sweeping behind on the left.
          const tail = "M-105,355 C-255,390 -400,295 -422,135 C-440,-5 -375,-125 -300,-125 C-240,-125 -225,-30 -255,65 C-285,155 -240,225 -130,235 Z";
          e.fill(tail, e.ink);
          e.inside(tail, function () {
            [
              ["M-430,-45 C-350,-35 -285,-55 -235,-90", 34, e.mid],
              ["M-445,45 C-355,65 -285,35 -235,-5", 34, e.tint],
              ["M-445,145 C-355,165 -280,125 -235,85", 34, e.mid],
              ["M-415,245 C-325,255 -255,205 -210,165", 34, e.tint],
              ["M-345,335 C-270,320 -210,275 -170,225", 34, e.mid],
            ].forEach(function (band) { e.line(band[0], band[1], band[2]); });
          });
          // Seated raccoon body and hind feet.
          e.fill("M-155,422 C-205,275 -190,105 -115,5 C-55,-65 95,-65 150,10 C215,105 225,275 175,422 Z", e.ink);
          e.fill("M-178,422 C-178,378 -110,368 -68,386 L-64,422 Z M64,422 L68,386 C115,368 188,378 188,422 Z", e.ink);
          e.line("M-136,422 v-22 M-108,422 v-24 M110,422 v-24 M138,422 v-22", 8, e.tint);
          e.line("M-82,190 C-65,245 -58,310 -65,365 M82,195 C68,250 62,310 68,365 M-20,250 C-15,295 -15,335 -20,370", 10, e.mid);
          // Raccoon head: rounded ears, wide cheeks, white rimmed bandit mask.
          e.fill("M-140,-215 C-175,-285 -148,-365 -95,-352 C-50,-340 -28,-295 -18,-258 C20,-266 58,-266 96,-258 C108,-295 130,-340 175,-352 C228,-365 252,-285 216,-215 C255,-165 262,-100 225,-52 C185,-5 108,35 38,42 C-32,35 -110,-5 -148,-52 C-185,-100 -178,-165 -140,-215 Z", e.ink);
          e.fill("M-126,-240 C-146,-282 -128,-324 -96,-316 C-68,-308 -54,-278 -48,-252 Z", e.tint);
          e.fill("M202,-240 C222,-282 204,-324 172,-316 C144,-308 130,-278 124,-252 Z", e.tint);
          // White forehead, cheeks, and muzzle framing the dark mask.
          e.fill("M38,-220 C115,-220 185,-190 218,-132 C175,-152 120,-168 38,-168 C-44,-168 -100,-152 -142,-132 C-110,-190 -40,-220 38,-220 Z", e.tint);
          e.fill("M-136,-72 C-98,-42 -42,-30 38,-30 C118,-30 174,-42 212,-72 C175,-8 108,28 38,34 C-32,28 -98,-8 -136,-72 Z", e.tint);
          e.fill("M-26,-162 C-10,-130 -6,-72 -32,-48 C-10,-32 86,-32 108,-48 C82,-72 86,-130 102,-162 C68,-146 8,-146 -26,-162 Z", e.tint);
          // Dark bandit mask patches, eyes, nose.
          e.oval(-48, -118, 66, 44, e.ink, 0.22);
          e.oval(124, -118, 66, 44, e.ink, -0.22);
          e.oval(-38, -122, 22, 22, e.tint);
          e.oval(-34, -122, 11, 11, e.ink);
          e.oval(114, -122, 22, 22, e.tint);
          e.oval(110, -122, 11, 11, e.ink);
          e.oval(38, -62, 28, 20, e.ink);
          e.oval(31, -67, 7, 5, e.tint);
          e.line("M12,-34 C26,-24 50,-24 64,-34", 8, e.ink);
          // Diagonal foil open-end wrench raised across the chest.
          const t = e.ctx;
          t.save();
          t.translate(95, 65);
          t.rotate(-0.72);
          const wrenchOuter = "M-325,-34 H210 C248,-88 335,-96 378,-42 L305,-42 L288,0 L305,42 L378,42 C335,96 248,88 210,34 H-325 C-352,66 -410,66 -435,28 C-452,0 -435,-48 -400,-58 C-368,-68 -342,-54 -325,-34 Z";
          e.fill(wrenchOuter, e.ink);
          const wrenchInner = "M-312,-20 H218 C252,-68 318,-76 352,-48 L294,-48 L272,0 L294,48 L352,48 C318,76 252,68 218,20 H-312 C-338,48 -394,48 -416,18 C-428,0 -416,-36 -388,-44 C-360,-52 -332,-38 -312,-20 Z";
          e.fill(wrenchInner, e.foil);
          e.line("M-265,0 H195", 12, e.ink);
          e.oval(-374, 0, 22, 22, e.ink);
          t.restore();
          // Dexterous raccoon paws gripping the wrench shaft.
          e.oval(-10, 148, 52, 36, e.ink, 0.35);
          e.line("M-40,130 L-18,162 M-18,124 L4,158 M4,122 L24,154", 9, e.tint);
          e.oval(162, 22, 50, 35, e.ink, 0.35);
          e.line("M134,4 L154,36 M156,-2 L176,32 M176,-4 L196,28", 9, e.tint);
          e.line("M-470,422H470", 16, e.ink);
          e.line("M-350,456H-80 M20,456H340", 12, e.ink);
        },
        "the-dispatcher": function (e) {
          e.oval(-10, -25, 410, 410, e.tint);
          // Radial dispatch signal arcs behind the soaring courier.
          e.ctx.save();
          e.ctx.strokeStyle = e.mid;
          e.ctx.lineCap = "round";
          [320, 390, 455].forEach(function (r, idx) {
            e.ctx.lineWidth = idx === 1 ? 14 : 10;
            e.ctx.beginPath();
            e.ctx.arc(215, -145, r, 0.42 * Math.PI, 0.88 * Math.PI);
            e.ctx.stroke();
          });
          e.ctx.restore();
          // Far wing sweeping high up-left.
          e.fill("M115,-120 C50,-285 -70,-405 -255,-445 C-230,-355 -205,-275 -165,-210 C-115,-125 -30,-75 85,-60 Z", e.ink);
          e.fill("M85,-118 C32,-260 -68,-368 -222,-408 C-204,-340 -178,-268 -142,-206 C-98,-132 -25,-90 66,-78 Z", e.mid);
          e.line("M-190,-365 C-110,-285 -35,-200 45,-125 M-160,-290 C-90,-225 -25,-165 40,-108 M-130,-215 C-70,-168 -18,-130 35,-92", 10, e.ink);
          // Fanned tail feathers down-left.
          e.fill("M-110,60 L-440,128 C-445,172 -425,212 -390,235 L-355,272 C-312,298 -268,295 -235,275 L-70,130 Z", e.ink);
          e.line("M-125,90 L-395,168 M-110,108 L-345,222 M-92,122 L-275,258", 11, e.tint);
          // Sleek soaring pigeon body, neck, head, beak.
          e.fill("M-145,55 C-75,-55 60,-135 160,-185 C200,-245 288,-258 330,-205 C352,-175 342,-130 302,-108 C258,-85 245,-25 208,45 C160,135 55,180 -65,155 C-115,145 -150,105 -145,55 Z", e.ink);
          e.fill("M322,-192 L412,-172 L326,-142 Z", e.ink);
          e.oval(325, -184, 18, 13, e.tint, 0.2);
          e.oval(274, -186, 26, 26, e.tint);
          e.oval(280, -186, 13, 13, e.ink);
          // Iridescent collar bars on the pigeon's neck.
          e.line("M170,-128 C208,-112 238,-102 266,-112 M152,-95 C192,-76 226,-68 256,-80", 14, e.mid);
          e.line("M135,-62 C175,-42 212,-35 242,-48", 9, e.tint);
          // Near wing sweeping wide and layered with carved covert feathers.
          const nearWing = "M75,-30 C-10,-165 -195,-230 -448,-178 C-422,-112 -382,-62 -325,-34 C-360,-18 -388,2 -410,28 C-345,45 -280,45 -220,30 C-155,75 -45,95 65,58 Z";
          e.fill(nearWing, e.ink);
          e.fill("M55,-18 C-18,-122 -162,-172 -358,-146 C-290,-82 -192,-38 -75,-12 C-25,0 22,5 55,-18 Z", e.tint);
          e.line("M-325,-128 C-230,-112 -140,-82 -45,-35 M-278,-88 C-190,-72 -112,-48 -28,-10 M-225,-48 C-150,-36 -85,-18 -15,12", 11, e.ink);
          e.line("M-375,-20 C-285,-5 -195,12 -100,20 M-345,18 C-265,26 -185,32 -105,34", 9, e.tint);
          // Courier legs + foil dispatch scroll capsule + trailing foil ribbon!
          e.limb([[92, 132], [118, 200], [150, 232]], 22, 14, e.ink);
          e.limb([[135, 118], [168, 182], [202, 212]], 22, 14, e.ink);
          // Trailing dispatch ribbon in foil behind the capsule.
          e.line("M142,248 C50,275 -30,362 -175,345 C-255,335 -315,375 -380,408", 42, e.ink);
          e.line("M142,248 C50,275 -30,362 -175,345 C-255,335 -315,375 -380,408", 24, e.foil);
          // Foil message capsule clasped under the legs.
          const t = e.ctx;
          t.save();
          t.translate(185, 235);
          t.rotate(-0.28);
          e.fill("M-86,-42 H86 C108,-42 120,-24 120,0 C120,24 108,42 86,42 H-86 C-108,42 -120,24 -120,0 C-120,-24 -108,-42 -86,-42 Z", e.ink);
          e.fill("M-78,-28 H78 C92,-28 102,-16 102,0 C102,16 92,28 78,28 H-78 C-92,28 -102,16 -102,0 C-102,-16 -92,-28 -78,-28 Z", e.foil);
          e.fill("M-16,-42 H16 V42 H-16 Z", e.mid);
          e.line("M-58,-28 V28 M58,-28 V28", 8, e.ink);
          t.restore();
          // Two small dispatched scout sparks in foil.
          e.oval(390, -255, 22, 22, e.ink);
          e.oval(390, -255, 13, 13, e.foil);
          e.oval(425, -90, 18, 18, e.ink);
          e.oval(425, -90, 10, 10, e.foil);
        },
        "the-encore": function (e) {
          // Stage spotlight disc and floor.
          e.inside("M-520,-520H520V418H-520Z", function () { e.oval(0, -45, 425, 425, e.tint); });
          // Sweeping S-curved tail rising gracefully on the right.
          e.limb([[105, 365], [275, 355], [372, 235], [368, 70], [290, -18], [235, 25]], 74, 46, e.ink);
          e.line("M225,358 C312,335 375,245 370,130", 11, e.tint);
          e.oval(248, 14, 24, 24, e.mid);
          // Tall, poised front-facing seated cat silhouette.
          const body = "M0,-42 C82,-42 130,38 150,130 C188,225 198,340 164,418 H-164 C-198,340 -188,225 -150,130 C-130,38 -82,-42 0,-42 Z";
          e.fill(body, e.ink);
          // Carved fur ruff, front legs, and tucked paws.
          e.fill("M-54,18 C-34,82 -14,126 0,145 C14,126 34,82 54,18 C22,38 -22,38 -54,18 Z", e.tint);
          e.both(function () {
            e.line("M82,115 C78,215 74,315 72,418", 12, e.tint);
            e.line("M126,175 C154,240 156,320 132,388", 10, e.mid);
            e.line("M26,418 v-24 M52,418 v-26", 8, e.tint);
            e.line("M112,388 C134,376 154,380 166,396", 9, e.tint);
          });
          e.line("M0,185 V418", 11, e.tint);
          // Poised cat head with tall pointed ears.
          e.fill("M-142,-208 L-156,-415 L-52,-314 C-18,-324 18,-324 52,-314 L156,-415 L142,-208 C172,-150 156,-76 100,-36 C65,-12 35,-4 0,-4 C-35,-4 -65,-12 -100,-36 C-156,-76 -172,-150 -142,-208 Z", e.ink);
          e.both(function () {
            // Inner ear triangle.
            e.fill("M122,-242 L134,-364 L68,-298 Z", e.mid);
            e.line("M92,-285 L114,-312", 8, e.tint);
            // Almond foil eyes with vertical slit pupils.
            const eye = "M30,-172 C58,-212 106,-212 132,-178 C108,-136 58,-134 30,-172 Z";
            e.fill(eye, e.tint);
            e.fill("M38,-172 C62,-204 102,-204 124,-177 C104,-144 62,-142 38,-172 Z", e.foil);
            e.oval(82, -173, 13, 30, e.ink);
            e.oval(72, -184, 6, 6, e.tint);
            // Sweeping whiskers.
            e.line("M112,-104 C192,-120 270,-118 340,-96 M114,-82 C196,-84 276,-72 346,-42 M108,-60 C184,-48 256,-26 318,12", 10, e.ink);
            e.line("M112,-104 C142,-109 168,-111 190,-110", 6, e.tint);
          });
          // Delicate nose and mouth.
          e.fill("M-20,-114 H20 L0,-92 Z", e.mid);
          e.line("M0,-92 V-74 M-32,-68 C-16,-56 -4,-62 0,-74 C4,-62 16,-56 32,-68", 9, e.tint);
          // Collar band and glowing foil bell medallion!
          e.line("M-100,-22 C-40,14 40,14 100,-22", 28, e.mid);
          e.line("M-98,-22 C-40,12 40,12 98,-22", 8, e.tint);
          e.oval(0, 26, 44, 44, e.ink);
          e.oval(0, 26, 33, 33, e.foil);
          e.line("M-22,34 H22", 7, e.ink);
          e.oval(0, 34, 7, 7, e.ink);
          // Stage floor line and woodblock floorboards.
          e.line("M-470,418H470", 16, e.ink);
          e.line("M-380,454H-100 M-20,454H210 M280,454H420 M-220,486H140", 12, e.ink);
        },
      };
      // A persona without its own animal yet.
      const UNHATCHED_EMBLEM = function (e) {
        e.oval(0, -40, 430, 430, e.mid);
        const egg = "M0,-400 C170,-400 290,-130 290,90 C290,290 160,400 0,400 C-160,400 -290,290 -290,90 C-290,-130 -170,-400 0,-400Z";
        e.fill(egg, e.tint);
        e.line(egg, 22, e.ink);
        [[-150, -120, 18], [-60, -260, 13], [90, -200, 20], [160, 20, 14], [-190, 120, 22], [-40, 250, 16], [120, 230, 24], [30, 330, 11], [-120, 10, 10], [60, -300, 9], [-110, 300, 12], [200, 150, 10]].forEach(function (s) { e.oval(s[0], s[1], s[2], s[2] * 1.25, e.ink, 0.4); });
        e.line("M-275,10 L-170,70 L-110,-10 L-20,80 L60,-20 L130,60 L195,-10 L280,40", 34, e.ink);
        e.line("M-275,10 L-170,70 L-110,-10 L-20,80 L60,-20 L130,60 L195,-10 L280,40", 16, e.foil);
        e.line("M-480,406H480", 16, e.ink);
      };

      // The accent is the card stock; everything else is mixed from it, so each persona is its own colourway.
      function tradingInks(ctx, card) {
        const a = card.persona.accent;
        return { stock: a, ink: mix(a, "#17130f", 0.1), tint: mix(a, "#ffffff", 0.16), mid: mix(a, "#3a2418", 0.68), foil: foilPattern(ctx, receiptSeed(card)) };
      }

      // Hot-stamped foil: diagonal bands that tile without a seam, under a fine diffraction hatch.
      const FOIL_BANDS = ["#fdfcf7", "#c3c8ca", "#ffffff", "#d6c3ea", "#f8e6ae", "#aadfe2", "#ffffff", "#bcc2c6", "#f7cdd6", "#fdfcf7"];
      function foilPattern(ctx, seed) {
        const size = 480;
        const sheet = document.createElement("canvas");
        sheet.width = size;
        sheet.height = size;
        const c = sheet.getContext("2d");
        const rand = seededRandom(seed);
        const stops = FOIL_BANDS.map(function (_, i) {
          return i === 0 || i === FOIL_BANDS.length - 1 ? i / (FOIL_BANDS.length - 1) : (i + (rand() - 0.5) * 0.7) / (FOIL_BANDS.length - 1);
        });
        const bands = c.createLinearGradient(0, 0, size, size);
        [0, 0.5].forEach(function (half) {
          FOIL_BANDS.forEach(function (color, i) { bands.addColorStop(half + stops[i] / 2, color); });
        });
        c.fillStyle = bands;
        c.fillRect(0, 0, size, size);
        c.strokeStyle = "rgba(255,255,255,0.5)";
        c.lineWidth = 1.5;
        for (let d = -size; d < size; d += 8) {
          c.beginPath();
          c.moveTo(d, size);
          c.lineTo(d + size, 0);
          c.stroke();
        }
        return ctx.createPattern(sheet, "repeat");
      }

      // Uncoated stock: flecks of fibre in the paper, and pinholes where the ink did not take.
      function drawFlecks(ctx, rand, x, y, w, h, perFleck, color, maxAlpha) {
        const n = Math.round((w * h) / perFleck);
        for (let i = 0; i < n; i += 1) {
          ctx.globalAlpha = maxAlpha * (0.3 + 0.7 * rand());
          ctx.fillStyle = color;
          ctx.fillRect(x + rand() * w, y + rand() * h, 1 + rand() * 1.6, 1 + rand() * 1.6);
        }
        ctx.globalAlpha = 1;
      }

      function drawEmblem(ctx, card, inks, cx, cy, size) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(size / 1040, size / 1040);
        (TRADING_EMBLEMS[card.persona.id] || UNHATCHED_EMBLEM)(blockPrint(ctx, inks));
        ctx.restore();
      }

      // The largest size, down to minSize, at which `str` wraps into maxLines of o.maxWidth. Past that the
      // last line takes the rest and draw() ellipsizes it.
      function fitLines(ctx, str, o, maxLines, minSize) {
        for (let size = o.size; ; size -= 0.5) {
          const fitted = Object.assign({}, o, { size: size, lineHeight: size * 1.28 });
          const lines = wrap(ctx, str, o.maxWidth, fitted);
          const fits = lines.length <= maxLines && lines.every(function (l) { return width(ctx, l, fitted) <= o.maxWidth; });
          if (fits) return { o: fitted, lines: wrapBalanced(ctx, str, o.maxWidth, fitted) };
          if (size <= minSize) return { o: fitted, lines: lines.slice(0, maxLines - 1).concat(lines.slice(maxLines - 1).join(" ")) };
        }
      }
      function drawLines(ctx, block, x, top) {
        block.lines.forEach(function (l, i) { draw(ctx, l, x, top + i * block.o.lineHeight, block.o); });
        return block.lines.length * block.o.lineHeight;
      }

      // The numbers this theme prints: a row of four and the top model under it.
      const TRADING_STATS = ["Sessions", "Active days", "Best streak"];
      function tradingStats(card) {
        return {
          row: [["Output tokens", card.hero]].concat(card.activityStats.filter(function (s) { return TRADING_STATS.indexOf(s[0]) >= 0; })),
          topModel: card.activityStats.find(function (s) { return s[0] === "Top model"; }),
        };
      }

      // Everything under the character's name, laid out upward from box.bottom. Returns where it starts.
      function drawTradingPanel(ctx, card, inks, box, s) {
        const X = box.x, R = box.r, w = R - X;
        const small = { size: s.small, weight: 500, color: inks.ink, lineHeight: s.small * 1.3 };
        const bold = Object.assign({}, small, { weight: 600 });
        const stats = tradingStats(card);

        let y = box.bottom - small.lineHeight;
        const left = draw(ctx, "npx agentyear", X, y, bold);
        const right = draw(ctx, card.span, R, y, Object.assign({}, small, { align: "right" }));
        if (card.footnote) draw(ctx, card.footnote, (X + left + R - right) / 2, y, Object.assign({}, small, { align: "center" }));

        const model = { size: s.model, weight: 500, color: inks.ink, lineHeight: s.model * 1.3 };
        y -= s.gap * 0.7 + model.lineHeight;
        const labelW = draw(ctx, stats.topModel[0], X, y, model) + s.model;
        const nameO = Object.assign({}, model, { weight: 600, align: "right", maxWidth: w - labelW });
        draw(ctx, stats.topModel[1], R, y, fitLine(ctx, stats.topModel[1], nameO, s.model * 0.6));
        y -= s.gap * 0.4;
        ctx.fillStyle = inks.ink;
        ctx.fillRect(X, y, w, s.rule);

        // Four columns, set apart by equal gaps; the numerals shrink together when the year is too big.
        const label = { size: s.label, weight: 500, color: inks.ink, lineHeight: s.label * 1.3 };
        let value = { size: s.stat, weight: 900, family: "display", color: inks.ink };
        let widths;
        for (;;) {
          widths = stats.row.map(function (st) { return Math.max(width(ctx, st[0], label), width(ctx, st[1].toUpperCase(), value)); });
          if (widths.reduce(function (a, b) { return a + b; }, 0) + s.label * 3 <= w || value.size <= s.label) break;
          value = Object.assign({}, value, { size: value.size - 1 });
        }
        const between = (w - widths.reduce(function (a, b) { return a + b; }, 0)) / (widths.length - 1);
        y -= s.gap * 0.55 + label.lineHeight + s.stat * 0.96;
        let cx = X;
        stats.row.forEach(function (st, i) {
          draw(ctx, st[1].toUpperCase(), cx, y, Object.assign({ lineHeight: s.stat * 0.96 }, value));
          draw(ctx, st[0], cx, y + s.stat * 0.96, label);
          cx += widths[i] + between;
        });

        // The ability is a band of solid ink that runs off the card's edge, with its number struck in foil.
        if (card.ability) {
          const head = { size: s.ability, weight: 900, family: "display", color: inks.tint };
          const name = card.ability.name.toUpperCase(), power = card.ability.power.toUpperCase();
          while (head.size > s.ability * 0.5 && width(ctx, name, head) + width(ctx, power, head) + s.label > w) head.size -= 1;
          head.lineHeight = s.ability;
          const note = fitLines(ctx, card.ability.line, { size: s.note, weight: 500, color: inks.tint, maxWidth: w }, 3, s.note * 0.75);
          const kicker = Object.assign({}, label, { color: inks.stock });
          const h = s.pad * 2 + kicker.lineHeight + head.lineHeight + s.pad * 0.45 + note.lines.length * note.o.lineHeight;
          y -= s.gap * 0.6 + h;
          ctx.fillStyle = inks.ink;
          ctx.fillRect(box.bandX, y, box.bandR - box.bandX, h);
          let by = y + s.pad;
          draw(ctx, "Special ability", X, by, kicker);
          by += kicker.lineHeight + s.pad * 0.2;
          draw(ctx, name, X, by, head);
          draw(ctx, power, R, by, Object.assign({}, head, { color: inks.foil, align: "right" }));
          drawLines(ctx, note, X, by + head.lineHeight + s.pad * 0.25);
        }
        return y;
      }

      // The name fills the measure, or as much of it as `maxH` leaves once the line under it has its room.
      // A card without an ability has space to spare, so its name may break over two lines to run larger.
      function layoutTradingName(ctx, card, inks, x, w, maxH, s) {
        const line = fitLines(ctx, card.persona.line, { size: s.line, weight: 500, color: inks.ink, maxWidth: w }, 2, s.line * 0.75);
        const below = s.line * 0.3 + line.lines.length * line.o.lineHeight;
        const title = card.persona.title.toUpperCase();
        const words = title.split(" ");
        const o = { size: s.title, weight: 900, family: "display", color: inks.ink, maxWidth: w };
        const name = [[title]].concat(card.ability || words.length < 2 ? [] : [[words.slice(0, -1).join(" "), words[words.length - 1]]])
          .map(function (lines) {
            const widest = lines.reduce(function (a, b) { return width(ctx, a, o) >= width(ctx, b, o) ? a : b; });
            const size = Math.min(fitLine(ctx, widest, o, s.title * 0.35).size, (maxH - below) / lines.length / 0.94);
            return { lines: lines, o: Object.assign({}, o, { size: size, lineHeight: size * 0.94 }) };
          })
          .reduce(function (a, b) { return b.o.size > a.o.size ? b : a; });
        const nameH = name.lines.length * name.o.lineHeight;
        return {
          h: nameH + below,
          draw: function (top) {
            drawLines(ctx, name, x, top);
            drawLines(ctx, line, x, top + nameH + s.line * 0.3);
          },
        };
      }

      // The blank card: desk, stock and the line along its top. The quiz score hangs from the top edge as a tab.
      function drawTradingStock(ctx, card, inks, box, s) {
        ctx.fillStyle = R_INK.desk;
        ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        ctx.beginPath();
        ctx.roundRect(box.x, box.y, box.w, box.h, s.corner);
        ctx.clip();
        ctx.fillStyle = inks.stock;
        ctx.fillRect(box.x, box.y, box.w, box.h);
        const rand = seededRandom(receiptSeed(card));
        drawFlecks(ctx, rand, box.x, box.y, box.w, box.h, 700, inks.ink, 0.12);
        drawFlecks(ctx, rand, box.x, box.y, box.w, box.h, 900, inks.tint, 0.4);
        const head = { size: s.small, weight: 600, color: inks.ink, lineHeight: s.small * 1.3 };
        const top = box.y + s.margin;
        draw(ctx, "agentyear", box.x + s.side, top, head);
        draw(ctx, card.year + " edition", box.x + box.w - s.side, top, Object.assign({}, head, { align: "right" }));
        if (card.quiz) {
          const cx = s.tabX, tw = width(ctx, card.quiz, head) + s.small * 1.6;
          ctx.fillStyle = inks.ink;
          ctx.fillRect(cx - tw / 2, box.y, tw, s.margin + head.lineHeight + s.small * 0.45);
          draw(ctx, card.quiz, cx, top, Object.assign({}, head, { color: inks.tint, align: "center" }));
        }
        return top + head.lineHeight;
      }

      function drawTradingStory(ctx, card) {
        const s = {
          small: 31, label: 29, model: 35, stat: 92, ability: 96, note: 37, line: 38, title: 196,
          gap: 52, pad: 34, rule: 4, margin: 48, side: 60, corner: 46, tabX: 540,
        };
        const inks = tradingInks(ctx, card);
        const box = { x: 50, y: 60, w: 980, h: 1800 };
        ctx.save();
        const top = drawTradingStock(ctx, card, inks, box, s);
        const X = box.x + s.side, R = box.x + box.w - s.side;
        const panelTop = drawTradingPanel(ctx, card, inks, { x: X, r: R, bandX: box.x, bandR: box.x + box.w, bottom: box.y + box.h - s.margin }, s);
        const name = layoutTradingName(ctx, card, inks, X, R - X, 480, s);
        const nameTop = panelTop - s.gap * 0.8 - name.h;
        name.draw(nameTop);
        const size = Math.min(R - X, nameTop - top - 20);
        drawEmblem(ctx, card, inks, box.x + box.w / 2, (top + nameTop) / 2 + 4, size);
        ctx.restore();
      }

      function drawTradingHorizontal(ctx, card) {
        const s = {
          small: 20, label: 20, model: 23, stat: 60, ability: 58, note: 24, line: 25, title: 116,
          gap: 28, pad: 17, rule: 3, margin: 24, side: 34, corner: 30, tabX: 370,
        };
        const inks = tradingInks(ctx, card);
        const box = { x: 20, y: 20, w: 1160, h: 635 };
        ctx.save();
        const top = drawTradingStock(ctx, card, inks, box, s);
        const X = 592, R = box.x + box.w - s.side;
        const panelTop = drawTradingPanel(ctx, card, inks, { x: X, r: R, bandX: X - 26, bandR: box.x + box.w, bottom: box.y + box.h - s.margin }, s);
        const room = panelTop - top;
        const name = layoutTradingName(ctx, card, inks, X, R - X, room - s.gap * 0.8, s);
        name.draw(top + (room - name.h) / 2);
        drawEmblem(ctx, card, inks, 294, (top + box.y + box.h) / 2 - 8, 512);
        ctx.restore();
      }

      // ---------- terminal / crt theme ----------

      const TERM = {
        bg: "#060b07",
        panel: "#09120b",
        primary: "#44ff77",
        bright: "#7dff9e",
        dim: "#1f8f47",
        mid: "#2bb35a",
        faint: "#0c2014",
        track: "#0a1b10",
        rule: "#143d24",
        amber: "#ffb84d",
      };
      const TERM_MIX_SHADES = [TERM.bright, TERM.primary, TERM.mid, TERM.amber];
      const H_TERM = {
        section: 11, axis: 9.5, axisGap: 6, barH: 104, barGap: 3, blockH: 5, blockGap: 2, maxBarW: 44,
        gridCellH: 10, gridCellGap: 3, gridCellMaxW: 12,
        modelFont: 11.5, modelMin: 8, modelPctW: 38,
        mixFont: 12, mixGap: 5, mixHeadGap: 8, mixBarH: 12, mixBarGap: 10, mixSegGap: 3, mixSwatch: 9, mixSwatchGap: 8,
        statsKey: 12, statsVal: 13.5, statsPad: 5,
        modelsFont: 11.5, modelsRowGap: 5, modelsHeadGap: 8,
      };
      const S_TERM = {
        section: 19, axis: 14, axisGap: 10, barH: 150, barGap: 5, blockH: 8, blockGap: 3, maxBarW: 72,
        gridCellH: 14, gridCellGap: 4, gridCellMaxW: 22,
        modelFont: 20, modelMin: 12, modelPctW: 72,
        mixFont: 21, mixGap: 10, mixHeadGap: 14, mixBarH: 22, mixBarGap: 16, mixSegGap: 5, mixSwatch: 16, mixSwatchGap: 14,
        modelsFont: 21, modelsRowGap: 8, modelsHeadGap: 10,
      };

      function termRule(ctx, x, y, w, color) {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, w, 1);
      }
      function drawTermBackdrop(ctx, w, h) {
        ctx.fillStyle = TERM.bg;
        ctx.fillRect(0, 0, w, h);
        const cx = w / 2, cy = h * 0.44;
        const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.72);
        glow.addColorStop(0, "rgba(38, 165, 86, 0.12)");
        glow.addColorStop(0.55, "rgba(16, 80, 40, 0.04)");
        glow.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(w, 0);
        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.closePath();
        ctx.fill();
      }
      function drawTermScanlines(ctx, w, h, spacing) {
        ctx.save();
        ctx.fillStyle = "rgba(0, 0, 0, 0.16)";
        for (let y = 0; y < h; y += spacing) ctx.fillRect(0, y, w, 1);
        const vg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.36, w / 2, h / 2, Math.max(w, h) * 0.74);
        vg.addColorStop(0, "rgba(0, 0, 0, 0)");
        vg.addColorStop(1, "rgba(0, 0, 0, 0.55)");
        ctx.fillStyle = vg;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(w, 0);
        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      function drawTermFrame(ctx, w, h, chromeH, s) {
        const x = s.frameX, y = s.frameY, fw = s.frameW, fh = s.frameH;
        const line = s.frameLine;
        // Bezel: dim phosphor outline, bright corner brackets, and a slightly raised shell bar.
        ctx.fillStyle = TERM.dim;
        ctx.fillRect(x, y, fw, line);
        ctx.fillRect(x, y + fh - line, fw, line);
        ctx.fillRect(x, y, line, fh);
        ctx.fillRect(x + fw - line, y, line, fh);
        ctx.fillStyle = TERM.panel;
        ctx.fillRect(x + line, y + line, fw - line * 2, chromeH);
        ctx.fillStyle = TERM.rule;
        ctx.fillRect(x + line, y + line + chromeH, fw - line * 2, 1);
        const c = s.corner, t = Math.max(2, line * 2);
        ctx.fillStyle = TERM.primary;
        [[x, y, 1, 1], [x + fw, y, -1, 1], [x, y + fh, 1, -1], [x + fw, y + fh, -1, -1]].forEach(function (b) {
          ctx.fillRect(b[2] > 0 ? b[0] : b[0] - c, b[3] > 0 ? b[1] : b[1] - t, c, t);
          ctx.fillRect(b[2] > 0 ? b[0] : b[0] - t, b[3] > 0 ? b[1] : b[1] - c, t, c);
        });
        const dot = s.chromeDot;
        [TERM.primary, TERM.amber, TERM.dim].forEach(function (color, i) {
          ctx.fillStyle = color;
          ctx.fillRect(x + s.chromePad + i * (dot + s.chromeDotGap), y + line + (chromeH - dot) / 2, dot, dot);
        });
        const titleO = { size: s.chromeFont, family: "mono", weight: 500, color: TERM.bright };
        const title = "agentyear - terminal";
        const titleTop = y + line + (chromeH - normalLineHeight(ctx, titleO)) / 2;
        const tx = x + s.chromePad + 3 * dot + 2 * s.chromeDotGap + s.chromeFont * 0.9;
        draw(ctx, title, tx, titleTop, titleO);
        const rightO = Object.assign({}, titleO, { weight: 400, color: TERM.dim, align: "right" });
        draw(ctx, "[ " + s.year + " ]", x + fw - s.chromePad, titleTop, rightO);
      }
      function drawTermFooter(ctx, card, x, r, bottom, s, commandO, footO) {
        const command = "npx agentyear";
        const lh = normalLineHeight(ctx, commandO);
        const top = bottom - lh;
        const ruleY = top - s.footPad - 1;
        termRule(ctx, x, ruleY, r - x, TERM.rule);
        ctx.fillStyle = TERM.dim;
        ctx.fillRect(x, ruleY - 1, s.footTick, 3);
        const status = "[ " + card.year + " · EOF ]";
        const statusO = { size: footO.size, family: "mono", color: TERM.dim, align: "center" };
        const statusW = width(ctx, status, statusO);
        const mid = (x + r) / 2;
        const leftMax = mid - statusW / 2 - x - 20;
        if (card.footnote) {
          const fitted = fitLine(ctx, card.footnote, Object.assign({}, footO, { color: TERM.amber, maxWidth: leftMax }), footO.size * 0.75);
          draw(ctx, card.footnote, x, top, Object.assign({ lineHeight: lh, maxWidth: leftMax }, fitted));
        }
        draw(ctx, status, mid, top, Object.assign({ lineHeight: lh }, statusO));
        draw(ctx, command, r, top, Object.assign({ lineHeight: lh, align: "right" }, commandO));
        return ruleY;
      }

      function drawTerminalMultiLegend(ctx, rightX, top, s) {
        const o = { size: s.axis, family: "mono", weight: 500, spacing: s.axis * 0.08, color: TERM.dim };
        const lh = normalLineHeight(ctx, o);
        const sq = Math.round(s.axis * 0.9), sqGap = Math.round(s.axis * 0.55), itemGap = Math.round(s.axis * 1.5);
        const items = [
          { label: "2+ AGENTS", color: TERM.amber },
          { label: "1 AGENT", color: TERM.dim },
        ];
        const totalW = items.reduce(function (acc, item, i) {
          return acc + sq + sqGap + width(ctx, item.label, o) + (i > 0 ? itemGap : 0);
        }, 0);
        let cx = rightX - totalW;
        const sy = top + (lh - sq) / 2;
        items.forEach(function (item, i) {
          if (i > 0) cx += itemGap;
          ctx.fillStyle = item.color;
          ctx.fillRect(cx, sy, sq, sq);
          cx += sq + sqGap;
          cx += draw(ctx, item.label, cx, top, o);
        });
        return totalW;
      }
      function terminalMultiLegendWidth(ctx, s) {
        const o = { size: s.axis, family: "mono", weight: 500, spacing: s.axis * 0.08, color: TERM.dim };
        const sq = Math.round(s.axis * 0.9), sqGap = Math.round(s.axis * 0.55), itemGap = Math.round(s.axis * 1.5);
        return sq + sqGap + width(ctx, "2+ AGENTS", o) + itemGap + sq + sqGap + width(ctx, "1 AGENT", o);
      }
      function terminalMeter(ctx, x, y, w, h, ratio, color) {
        const segGap = Math.max(1.5, Math.round(h * 0.28));
        const segments = Math.max(6, Math.round(w / (h + segGap)));
        const segW = (w - segGap * (segments - 1)) / segments;
        const filled = ratio > 0 ? Math.max(1, Math.round(segments * Math.min(1, ratio))) : 0;
        for (let i = 0; i < segments; i += 1) {
          ctx.fillStyle = i < filled ? color : TERM.track;
          ctx.fillRect(x + i * (segW + segGap), y, Math.max(1, segW), h);
        }
      }

      const TERM_EVIDENCE = {
        hours: function (ev) {
          const hl = new Set(ev.highlightHours || []);
          const values = (ev.sessionsByHour || []).slice(0, 24);
          return { bars: { values: values, highlight: values.map(function (_, h) { return hl.has(h); }) } };
        },
        weekdays: function (ev) {
          const values = (ev.activeDaysByWeekday || []).slice(0, 7);
          return { bars: { values: values, highlight: values.map(function (_, d) { return d >= 5; }), gapScale: 5 } };
        },
        "longest-sessions": function (ev) {
          const values = (ev.durationsMs || []).slice(0, 10);
          return {
            bars: { values: values, highlight: values.map(function (v) { return v > ev.highlightAboveMs; }), gapScale: 2 },
            labels: values.map(function (v) { return formatActiveDuration(v) ?? ""; }),
          };
        },
        "sessions-per-day": function (ev) {
          const values = ev.activeDaysBySessionCount || [];
          return {
            bars: { values: values, highlight: values.map(function (_, i) { return i + 1 >= ev.highlightFrom; }), gapScale: 2 },
            labels: values.map(function (_, i) { return i === values.length - 1 ? i + 1 + "+" : String(i + 1); }),
          };
        },
        "tool-calls-per-session": function (ev) {
          const buckets = Array.isArray(ev.buckets) ? ev.buckets : [];
          const values = buckets.map(function (b) { return num(b.sessions); });
          return {
            bars: { values: values, highlight: values.map(function (_, i) { return i >= ev.highlightFromIndex; }), gapScale: buckets.length <= 4 ? 5 : 3 },
            labels: buckets.map(function (b) { return String(b.label); }),
          };
        },
        "child-runs-per-session": function (ev) {
          const buckets = Array.isArray(ev.buckets) ? ev.buckets : [];
          const values = buckets.map(function (b) { return num(b.sessions); });
          return {
            bars: { values: values, highlight: values.map(function (_, i) { return i >= ev.highlightFromIndex; }), gapScale: buckets.length <= 4 ? 5 : 3 },
            labels: buckets.map(function (b) { return String(b.label); }),
          };
        },
      };

      function termGridHeight(s) {
        return 7 * s.gridCellH + 6 * s.gridCellGap;
      }
      function drawTerminalEvidence(ctx, ev, x, top, w, chartH, s) {
        const axisTop = top + chartH + s.axisGap;
        function labels(items) {
          const o = { size: s.axis, family: "mono", color: TERM.dim };
          items.forEach(function (it) { draw(ctx, it.text, it.x, axisTop, Object.assign({ align: it.align || "center" }, o)); });
        }
        function drawsBlockBars(spec) {
          const values = spec.values;
          const n = values.length;
          if (n === 0) return function (i) { return x + i * (w / 8); };
          const gap = s.barGap * (spec.gapScale || 1);
          const slotW = (w - gap * (n - 1)) / n;
          const bw = Math.min(s.maxBarW, slotW);
          const max = Math.max.apply(null, values.concat([0]));
          const rows = Math.max(1, Math.floor((chartH + s.blockGap) / (s.blockH + s.blockGap)));
          const totalH = rows * s.blockH + (rows - 1) * s.blockGap;
          const baseY = top + chartH - totalH;
          const centers = [];
          for (let i = 0; i < n; i += 1) {
            const slotX = x + i * (slotW + gap);
            const bx = slotX + (slotW - bw) / 2;
            centers.push(slotX + slotW / 2);
            for (let r = 0; r < rows; r += 1) {
              const by = baseY + (rows - 1 - r) * (s.blockH + s.blockGap);
              ctx.fillStyle = TERM.track;
              ctx.fillRect(bx, by, bw, s.blockH);
            }
            const v = num(values[i]);
            const filled = max > 0 && v > 0 ? Math.max(1, Math.ceil(rows * (v / max))) : 0;
            ctx.fillStyle = spec.highlight[i] ? TERM.amber : TERM.mid;
            for (let r = 0; r < filled; r += 1) {
              const by = baseY + (rows - 1 - r) * (s.blockH + s.blockGap);
              ctx.fillRect(bx, by, bw, s.blockH);
            }
          }
          return function (i) { return centers[i]; };
        }
        if (ev.kind === "agent-models") {
          const models = (ev.models || []).slice(0, 5);
          const area = chartH + s.axisGap + normalLineHeight(ctx, { size: s.axis, family: "mono" });
          const rowH = area / 5;
          const nameW = w * 0.52;
          const pctW = s.modelPctW;
          const modelBase = { size: s.modelFont, family: "mono", weight: 500, color: TERM.bright };
          const pctO = { size: s.modelFont, family: "mono", weight: 500, color: TERM.bright, align: "right" };
          models.forEach(function (m, i) {
            const rowTop = top + i * rowH;
            const nameO = fitLine(ctx, m.model, Object.assign({}, modelBase, { maxWidth: nameW - 12 }), s.modelMin);
            draw(ctx, m.model, x, rowTop, Object.assign({ lineHeight: rowH }, nameO));
            const trackX = x + nameW;
            const trackW = Math.max(24, w - nameW - pctW - 10);
            const barH = Math.max(4, Math.round(Math.min(11, rowH * 0.34)));
            terminalMeter(ctx, trackX, rowTop + (rowH - barH) / 2, trackW, barH, num(m.share), i === 0 ? TERM.amber : TERM.primary);
            draw(ctx, fmtPct(m.share), x + w, rowTop, Object.assign({ lineHeight: rowH }, pctO));
          });
          return;
        }
        if (isGridEvidence(ev)) {
          const multiAgent = ev.kind === "multi-agent-days";
          const streak = ev.kind === "streak-grid";
          const returns = ev.kind === "return-grid" ? new Set(ev.returnDayIndices || []) : null;
          const days = multiAgent
            ? (Array.isArray(ev.dailyAgentCounts) ? ev.dailyAgentCounts : [])
            : (Array.isArray(ev.dailyOutputTokens) ? ev.dailyOutputTokens : []);
          const active = multiAgent ? days.map(function (v) { return v > 0; })
            : (ev.dailyActive || days.map(function (v) { return v !== null; }));
          const lastDayIndex = Math.max(num(ev.lastDayIndex), active.lastIndexOf(true));
          const offset = (new Date(Date.UTC(ev.year, 0, 1)).getUTCDay() + 6) % 7;
          const cols = Math.max(1, Math.ceil((offset + days.length) / 7));
          const cw = Math.min(s.gridCellMaxW, (w - s.gridCellGap * (cols - 1)) / cols);
          const max = multiAgent ? 0 : Math.max.apply(null, days.concat([0]));
          days.forEach(function (value, i) {
            if (i > lastDayIndex) return;
            const slot = offset + i;
            const cx = x + Math.floor(slot / 7) * (cw + s.gridCellGap);
            const cy = top + (slot % 7) * (s.gridCellH + s.gridCellGap);
            let color = TERM.faint;
            if (multiAgent) {
              if (value >= 2) color = TERM.amber;
              else if (value === 1) color = TERM.dim;
            } else {
              const level = max > 0 && value > 0 ? 0.15 + 0.85 * Math.sqrt(value / max) : 0;
              if ((streak && i >= ev.streakStartIndex && i <= ev.streakEndIndex) || (returns && returns.has(i))) color = TERM.amber;
              else if (active[i]) color = mix(TERM.primary, TERM.faint, 0.2 + level * 0.6);
            }
            ctx.fillStyle = color;
            ctx.fillRect(cx, cy, cw, s.gridCellH);
          });
          return;
        }
        const printed = TERM_EVIDENCE[ev.kind](ev);
        if (!printed || !printed.bars) return;
        const center = drawsBlockBars(printed.bars);
        const values = printed.bars.values;
        if (printed.labels) {
          labels(printed.labels.map(function (text, i) { return { text: text, x: center(i) }; }));
        } else if (ev.kind === "hours") {
          labels([0, 6, 12, 18, 23].filter(function (h) { return h < values.length; }).map(function (h) {
            return { text: String(h).padStart(2, "0"), x: center(h) };
          }));
        } else if (ev.kind === "weekdays") {
          labels(WEEKDAYS.map(function (d, i) { return { text: d.toUpperCase(), x: center(i) }; }));
        } else {
          labels(values.map(function (_, i) { return { text: String(i + 1), x: center(i) }; }));
        }
      }

      function measureTermStatList(ctx, stats, w, s) {
        const keyO = { size: s.statsKey, family: "mono", color: TERM.dim };
        const valBase = { size: s.statsVal, family: "mono", weight: 500, color: TERM.bright };
        const keyLh = normalLineHeight(ctx, keyO);
        const rows = stats.map(function (st) {
          const key = st[0], value = st[1];
          const keyW = width(ctx, key, keyO);
          const avail = w - keyW - 14;
          let valO = valBase;
          let single = width(ctx, value, valO) <= avail;
          if (!single) {
            let size = valO.size;
            while (size > 11 && width(ctx, value, Object.assign({}, valO, { size: size })) > avail) size -= 0.5;
            valO = Object.assign({}, valO, { size: size });
            single = width(ctx, value, valO) <= avail;
          }
          let valLh = normalLineHeight(ctx, valO);
          if (!single) {
            valO = fitLine(ctx, value, Object.assign({}, valBase, { maxWidth: w }), 9);
            valLh = normalLineHeight(ctx, valO);
            return {
              key: key, value: value, single: false, keyW: keyW, valO: valO,
              keyLh: keyLh, valLh: valLh,
              height: s.statsPad * 2 + keyLh + 3 + valLh + 1,
            };
          }
          return {
            key: key, value: value, single: true, keyW: keyW, valO: valO,
            keyLh: keyLh, valLh: valLh,
            height: s.statsPad * 2 + Math.max(keyLh, valLh) + 1,
          };
        });
        return { rows: rows, height: rows.reduce(function (sum, r) { return sum + r.height; }, 0) };
      }
      function drawTermStatList(ctx, plan, x, top, r, w, s) {
        const keyO = { size: s.statsKey, family: "mono", color: TERM.dim };
        let y = top;
        plan.rows.forEach(function (row) {
          if (row.single) {
            const lineH = Math.max(row.keyLh, row.valLh);
            const contentTop = y + s.statsPad;
            draw(ctx, row.key, x, contentTop + (lineH - row.keyLh) / 2, Object.assign({ lineHeight: row.keyLh }, keyO));
            const textW = width(ctx, row.value, row.valO);
            const dotsStart = x + row.keyW + 8;
            const dotsEnd = r - textW - 8;
            if (dotsEnd > dotsStart + 6) {
              ctx.fillStyle = TERM.dim;
              const dy = contentTop + lineH / 2 - 1;
              for (let dx = dotsStart; dx < dotsEnd; dx += 5) ctx.fillRect(dx, dy, 1.5, 1.5);
            }
            draw(ctx, row.value, r, contentTop + (lineH - row.valLh) / 2, Object.assign({ lineHeight: row.valLh, align: "right" }, row.valO));
          } else {
            draw(ctx, row.key, x, y + s.statsPad, Object.assign({ lineHeight: row.keyLh }, keyO));
            draw(ctx, row.value, r, y + s.statsPad + row.keyLh + 3, Object.assign({ lineHeight: row.valLh, align: "right", maxWidth: w }, row.valO));
          }
          y += row.height;
          termRule(ctx, x, y - 1, w, TERM.rule);
        });
        return plan.height;
      }
      function measureTermStatsGrid(ctx, stats, w, cellGap) {
        const keyO = { size: 17, family: "mono", color: TERM.dim };
        const valBase = { size: 34, family: "mono", weight: 500, color: TERM.bright };
        const keyLh = normalLineHeight(ctx, keyO);
        const valLhBase = normalLineHeight(ctx, valBase);
        const cellW = (w - cellGap) / 2;
        const pad = 13;
        const rows = stats.map(function (st) {
          const valO = fitLine(ctx, st[1], Object.assign({}, valBase, { maxWidth: cellW }), 13);
          return { key: st[0], value: st[1], valO: valO };
        });
        return {
          rows: rows, cellW: cellW, keyO: keyO, keyLh: keyLh, valBase: valBase, valLhBase: valLhBase, pad: pad,
          rowH: pad + keyLh + 6 + valLhBase + pad + 1,
          height: Math.ceil(stats.length / 2) * (pad + keyLh + 6 + valLhBase + pad + 1),
        };
      }
      function drawTermStatsGrid(ctx, plan, x, top, w, cellGap) {
        plan.rows.forEach(function (row, i) {
          const cx = x + (i % 2) * (plan.cellW + cellGap);
          const cy = top + Math.floor(i / 2) * plan.rowH;
          draw(ctx, row.key, cx, cy + plan.pad, Object.assign({ lineHeight: plan.keyLh }, plan.keyO));
          const valLh = normalLineHeight(ctx, row.valO);
          const valTop = cy + plan.pad + plan.keyLh + 6 + Math.max(0, (plan.valLhBase - valLh) / 2);
          draw(ctx, row.value, cx, valTop, Object.assign({ lineHeight: valLh, maxWidth: plan.cellW }, row.valO));
          termRule(ctx, cx, cy + plan.rowH - 1, plan.cellW, TERM.rule);
        });
        return plan.height;
      }
      function termMixMetrics(ctx, card, w, s) {
        const headLh = normalLineHeight(ctx, { size: s.section, family: "mono", weight: 500 });
        const rowLh = normalLineHeight(ctx, { size: s.mixFont, family: "mono" });
        const n = card.mix.length;
        const legendH = n === 0 ? 0 : n * rowLh + (n - 1) * s.mixGap;
        return {
          headLh: headLh, rowLh: rowLh, legendH: legendH,
          height: headLh + s.mixHeadGap + s.mixBarH + (legendH > 0 ? s.mixBarGap + legendH : 0),
        };
      }
      function drawTermMix(ctx, card, x, top, w, s, plan) {
        const headO = { size: s.section, family: "mono", weight: 500, color: TERM.mid };
        draw(ctx, "> AGENT MIX", x, top, Object.assign({ lineHeight: plan.headLh }, headO));
        const count = card.agentCount + (card.agentCount === 1 ? " AGENT" : " AGENTS");
        draw(ctx, count, x + w, top, Object.assign({}, headO, { lineHeight: plan.headLh, color: TERM.dim, align: "right" }));
        const barTop = top + plan.headLh + s.mixHeadGap;
        ctx.fillStyle = TERM.track;
        ctx.fillRect(x, barTop, w, s.mixBarH);
        const n = card.mix.length;
        const gap = n > 1 ? s.mixSegGap : 0;
        const usable = w - gap * Math.max(0, n - 1);
        let cx = x;
        card.mix.forEach(function (m, i) {
          const segW = Math.max(0, num(m.share) * usable);
          if (segW <= 0) return;
          ctx.fillStyle = TERM_MIX_SHADES[i % TERM_MIX_SHADES.length];
          ctx.fillRect(cx, barTop, Math.max(1.5, segW), s.mixBarH);
          cx += segW + gap;
        });
        if (plan.legendH > 0) {
          const legendTop = barTop + s.mixBarH + s.mixBarGap;
          const rowBase = { size: s.mixFont, family: "mono", color: TERM.primary };
          const pctO = Object.assign({}, rowBase, { weight: 500, color: TERM.bright, align: "right" });
          card.mix.forEach(function (m, i) {
            const rowTop = legendTop + i * (plan.rowLh + s.mixGap);
            ctx.fillStyle = TERM_MIX_SHADES[i % TERM_MIX_SHADES.length];
            ctx.fillRect(x, rowTop + (plan.rowLh - s.mixSwatch) / 2, s.mixSwatch, s.mixSwatch);
            const pct = fmtPct(m.share);
            const pctW = width(ctx, pct, pctO);
            const labelMax = w - s.mixSwatch - s.mixSwatchGap - pctW - 12;
            const labelO = fitLine(ctx, m.label, Object.assign({}, rowBase, { maxWidth: labelMax }), s.mixFont * 0.75);
            draw(ctx, m.label, x + s.mixSwatch + s.mixSwatchGap, rowTop, Object.assign({ lineHeight: plan.rowLh }, labelO));
            draw(ctx, pct, x + w, rowTop, Object.assign({ lineHeight: plan.rowLh }, pctO));
          });
        }
      }
      function termModelsMetrics(ctx, card, s) {
        const headLh = normalLineHeight(ctx, { size: s.section, family: "mono", weight: 500 });
        const rowLh = normalLineHeight(ctx, { size: s.modelsFont, family: "mono" });
        const n = card.topModels.length;
        return {
          headLh: headLh, rowLh: rowLh,
          rowsH: n === 0 ? 0 : n * rowLh + (n - 1) * s.modelsRowGap,
          height: headLh + s.modelsHeadGap + (n === 0 ? 0 : n * rowLh + (n - 1) * s.modelsRowGap),
        };
      }
      function drawTermModels(ctx, card, x, top, w, s, plan) {
        const headO = { size: s.section, family: "mono", weight: 500, color: TERM.mid };
        draw(ctx, "> TOP MODELS", x, top, Object.assign({ lineHeight: plan.headLh }, headO));
        let y = top + plan.headLh + s.modelsHeadGap;
        const rowBase = { size: s.modelsFont, family: "mono", color: TERM.primary };
        const pctO = Object.assign({}, rowBase, { weight: 500, color: TERM.bright, align: "right" });
        card.topModels.forEach(function (m, i) {
          const idx = "[" + (i + 1) + "]";
          const idxO = Object.assign({}, rowBase, { color: TERM.dim });
          const idxW = draw(ctx, idx, x, y, Object.assign({ lineHeight: plan.rowLh }, idxO));
          const pct = fmtPct(m.share);
          const pctW = width(ctx, pct, pctO);
          const nameMax = w - idxW - 12 - pctW - 12;
          const nameO = fitLine(ctx, m.model, Object.assign({}, rowBase, { maxWidth: nameMax }), s.modelsFont * 0.65);
          draw(ctx, m.model, x + idxW + 12, y, Object.assign({ lineHeight: plan.rowLh }, nameO));
          draw(ctx, pct, x + w, y, Object.assign({ lineHeight: plan.rowLh }, pctO));
          y += plan.rowLh + s.modelsRowGap;
        });
      }

      function layoutTermTitle(ctx, text, maxW, s) {
        let size = s.titleMax;
        let lines = [];
        for (;;) {
          const o = { size: size, weight: 500, family: "mono" };
          lines = wrap(ctx, text, maxW - size * 0.62, o);
          if (lines.length <= 2 || size <= s.titleMin) break;
          size -= 1;
        }
        return { o: { size: size, weight: 500, family: "mono", spacing: 0, color: TERM.bright, lineHeight: size * 1.1 }, lines: lines };
      }

      function drawTerminalHorizontal(ctx, card) {
        const W = 1200, H = 675;
        drawTermBackdrop(ctx, W, H);
        drawTermFrame(ctx, W, H, 26, {
          frameX: 24, frameY: 20, frameW: 1152, frameH: 635, frameLine: 1, corner: 12,
          chromePad: 18, chromeDot: 7, chromeDotGap: 5, chromeFont: 11, year: card.year,
        });
        const X = 56, R = 1144, Wd = R - X, colW = 684, sideX = R - 340, sideW = 340;
        const p = card.persona, ev = p.evidence;
        const isGrid = isGridEvidence(ev);
        const T = 58;
        const promptO = { size: 13, family: "mono", weight: 500, color: TERM.bright };
        const promptLh = normalLineHeight(ctx, promptO);
        const dollarW = draw(ctx, "$", X, T, Object.assign({}, promptO, { color: TERM.amber }));
        draw(ctx, "agentyear --year " + card.year, X + dollarW + 6, T, promptO);
        const spanO = { size: 11, family: "mono", color: TERM.dim, align: "right" };
        draw(ctx, card.span.toUpperCase(), R, T + 1, Object.assign({ maxWidth: 420 }, spanO));
        const divY = T + promptLh + 6;
        termRule(ctx, X, divY, Wd, TERM.rule);
        const footO = { size: 11, family: "mono", color: TERM.dim };
        const cmdO = { size: 12.5, family: "mono", weight: 500, color: TERM.bright };
        const footRuleY = drawTermFooter(ctx, card, X, R, 636, { footPad: 12, footTick: 9 }, cmdO, footO);
        const contentBottom = footRuleY - 16;
        const mainTop = divY + 12;
        ctx.fillStyle = TERM.rule;
        ctx.fillRect(786, mainTop, 1, contentBottom - mainTop + 4);

        // Left column: persona prompt, note, hero output and evidence chart.
        const eyebrowO = { size: 11, family: "mono", weight: 500, spacing: 1.1, color: TERM.mid };
        let y = mainTop;
        draw(ctx, "> YOUR " + card.year + " PERSONA", X, y, eyebrowO);
        y += normalLineHeight(ctx, eyebrowO) + 10;
        const titleText = p.title.toUpperCase();
        const th = TYPE.titleH;
        let titleSize = th.max;
        while (titleSize > th.min && width(ctx, titleText, { size: titleSize, weight: th.weight, family: th.family }) + titleSize * 0.54 + 6 > colW) titleSize -= 1;
        const titleO = { size: titleSize, weight: th.weight, family: th.family, spacing: 0, color: TERM.bright, lineHeight: titleSize * 1.1 };
        const titleW = draw(ctx, titleText, X, y, titleO);
        ctx.fillStyle = TERM.primary;
        ctx.fillRect(X + titleW + 6, y + titleSize * 0.1, titleSize * 0.46, titleSize * 0.82);
        y += titleO.lineHeight + 12;
        const lineO = { size: 17, family: "mono", color: TERM.primary, lineHeight: 17 * 1.32 };
        wrapBalanced(ctx, p.line, colW, lineO).forEach(function (l) {
          const fitted = fitLine(ctx, l, Object.assign({}, lineO, { maxWidth: colW }), 10);
          draw(ctx, l, X, y, Object.assign({ lineHeight: lineO.lineHeight, maxWidth: colW }, fitted));
          y += lineO.lineHeight;
        });
        if (card.note) {
          y += 10;
          const prefix = "! ";
          const prefixO = { size: 14, family: "mono", weight: 500, color: TERM.amber };
          const prefixW = width(ctx, prefix, prefixO);
          const noteO = { size: 14, family: "mono", color: TERM.amber, lineHeight: 19 };
          const noteMaxW = colW - prefixW;
          wrapBalanced(ctx, card.note, noteMaxW, noteO).forEach(function (l, i) {
            if (i === 0) draw(ctx, prefix, X, y, prefixO);
            const fitted = fitLine(ctx, l, Object.assign({}, noteO, { maxWidth: noteMaxW }), 9);
            draw(ctx, l, X + prefixW, y, Object.assign({ lineHeight: noteO.lineHeight, maxWidth: noteMaxW }, fitted));
            y += noteO.lineHeight;
          });
        }

        const labelO = { size: 11, family: "mono", weight: 500, spacing: 0.8, color: TERM.mid };
        const labelLh = normalLineHeight(ctx, labelO);
        const axisLh = normalLineHeight(ctx, { size: H_TERM.axis, family: "mono" });
        const evHeight = isGrid ? termGridHeight(H_TERM) : H_TERM.barH + H_TERM.axisGap + axisLh;
        const evLabelTop = contentBottom - (labelLh + 9 + evHeight);
        const chartTop = evLabelTop + labelLh + 9;
        const isMultiAgent = ev.kind === "multi-agent-days";
        const legendW = isMultiAgent ? terminalMultiLegendWidth(ctx, H_TERM) : 0;
        draw(ctx, evidenceTitle(ev, card.year).toUpperCase(), X, evLabelTop, Object.assign({}, labelO, {
          maxWidth: colW - (legendW > 0 ? legendW + 16 : 0),
        }));
        if (isMultiAgent) drawTerminalMultiLegend(ctx, X + colW, evLabelTop, H_TERM);

        const captionO = { size: 12.5, family: "mono", color: TERM.dim };
        const caption = "output tokens written by your agents";
        const captionH = normalLineHeight(ctx, captionO);
        const heroRoom = evLabelTop - 14 - y;
        const heroBase = TYPE.heroH;
        let heroO = null;
        [1, 0.9, 0.8, 0.7, 0.6, 0.5].some(function (k) {
          const o = Object.assign({}, heroBase, { size: heroBase.size * k, lineHeight: heroBase.lineHeight * k, color: TERM.bright });
          if (18 + o.lineHeight + 8 + captionH <= heroRoom) { heroO = o; return true; }
          return false;
        });
        if (!heroO) heroO = Object.assign({}, heroBase, { size: heroBase.size * 0.5, lineHeight: heroBase.lineHeight * 0.5, color: TERM.bright });
        y += 18;
        draw(ctx, card.hero, X, y, heroO);
        y += heroO.lineHeight + 8;
        draw(ctx, caption, X, y, captionO);
        drawTerminalEvidence(ctx, ev, X, chartTop, colW, H_TERM.barH, H_TERM);

        // Right column: stats, agent mix, and top models where the persona carries them.
        let sy = mainTop;
        const headO = { size: H_TERM.section, family: "mono", weight: 500, color: TERM.mid };
        const headH = normalLineHeight(ctx, headO) + 8;
        const hasModels = p.id === "multi-agent-conductor" && card.topModels.length > 0;
        const mixPlan = termMixMetrics(ctx, card, sideW, H_TERM);
        const modelsPlan = hasModels ? termModelsMetrics(ctx, card, H_TERM) : null;
        let sideScale = H_TERM;
        let statPlan = measureTermStatList(ctx, card.stats, sideW, sideScale);
        let mixGap = 20, modelsGap = 16;
        if (modelsPlan && sy + headH + statPlan.height + mixGap + mixPlan.height + modelsGap + modelsPlan.height > contentBottom + 4) {
          sideScale = Object.assign({}, H_TERM, { statsPad: 3 });
          statPlan = measureTermStatList(ctx, card.stats, sideW, sideScale);
          mixGap = 12;
          modelsGap = 10;
        }
        draw(ctx, "> STATS", sideX, sy, headO);
        sy += headH;
        sy += drawTermStatList(ctx, statPlan, sideX, sy, R, sideW, sideScale);
        sy += mixGap;
        drawTermMix(ctx, card, sideX, sy, sideW, H_TERM, mixPlan);
        sy += mixPlan.height;
        if (modelsPlan) {
          sy += modelsGap;
          drawTermModels(ctx, card, sideX, sy, sideW, H_TERM, modelsPlan);
        }
        drawTermScanlines(ctx, W, H, 3);
      }

      function drawTerminalStory(ctx, card) {
        const W = 1080, H = 1920;
        drawTermBackdrop(ctx, W, H);
        drawTermFrame(ctx, W, H, 46, {
          frameX: 40, frameY: 34, frameW: 1000, frameH: 1852, frameLine: 1.5, corner: 20,
          chromePad: 32, chromeDot: 12, chromeDotGap: 8, chromeFont: 17, year: card.year,
        });
        const X = 84, R = 996, w = R - X;
        const p = card.persona, ev = p.evidence;
        const isGrid = isGridEvidence(ev);
        const T = 108;
        const promptO = { size: 22, family: "mono", weight: 500, color: TERM.bright };
        const promptLh = normalLineHeight(ctx, promptO);
        const dollarW = draw(ctx, "$", X, T, Object.assign({}, promptO, { color: TERM.amber }));
        draw(ctx, "agentyear --year " + card.year, X + dollarW + 12, T, promptO);
        const spanO = { size: 17, family: "mono", color: TERM.dim, align: "right" };
        draw(ctx, card.span.toUpperCase(), R, T + 2, Object.assign({ maxWidth: 440 }, spanO));
        const divY = T + promptLh + 12;
        termRule(ctx, X, divY, w, TERM.rule);
        const footO = { size: 18, family: "mono", color: TERM.dim };
        const cmdO = { size: 24, family: "mono", weight: 500, color: TERM.bright };
        const footRuleY = drawTermFooter(ctx, card, X, R, 1850, { footPad: 22, footTick: 14 }, cmdO, footO);
        const contentBottom = footRuleY - 30;
        const topY = divY + 22;

        const eyebrowO = { size: 20, family: "mono", weight: 500, spacing: 2, color: TERM.mid };
        const eyebrowLh = normalLineHeight(ctx, eyebrowO);
        const titleBlock = layoutTermTitle(ctx, p.title.toUpperCase(), w, { titleMax: 74, titleMin: 44 });
        const titleH = titleBlock.lines.length * titleBlock.o.lineHeight;
        const lineO = { size: 25, family: "mono", color: TERM.primary, lineHeight: 25 * 1.32 };
        const lineLines = wrapBalanced(ctx, p.line, w, lineO);
        const lineH = lineLines.length * lineO.lineHeight;
        let noteO = { size: 23, family: "mono", color: TERM.amber, lineHeight: 30 };
        const notePrefix = "! ";
        const notePrefixO = { size: 22, family: "mono", weight: 500, color: TERM.amber };
        const notePrefixW = width(ctx, notePrefix, notePrefixO);
        let noteLines = [];
        if (card.note) {
          for (let size = 23; size >= 17; size -= 1) {
            noteO = { size: size, family: "mono", color: TERM.amber, lineHeight: size * 1.3 };
            noteLines = wrapBalanced(ctx, card.note, w - notePrefixW, noteO);
            if (noteLines.length <= 2) break;
          }
        }
        const noteBlockH = card.note ? 18 + noteLines.length * noteO.lineHeight : 0;
        const headH = eyebrowLh + 10 + titleH + 14 + lineH + noteBlockH;
        const captionO = { size: 24, family: "mono", color: TERM.dim };
        const caption = "output tokens written by your agents";
        const captionLh = normalLineHeight(ctx, captionO);
        const heroBase = TYPE.heroS;
        const statsPlan = measureTermStatsGrid(ctx, card.stats, w, 48);
        const statsH = statsPlan.height;
        const labelO = { size: S_TERM.section, family: "mono", weight: 500, spacing: 1.2, color: TERM.mid };
        const labelLh = normalLineHeight(ctx, labelO);
        const axisLh = normalLineHeight(ctx, { size: S_TERM.axis, family: "mono" });
        const evBlockH = isGrid ? termGridHeight(S_TERM) : S_TERM.barH + S_TERM.axisGap + axisLh;
        const evH = labelLh + 12 + evBlockH;
        const mixPlan = termMixMetrics(ctx, card, w, S_TERM);
        const mixH = mixPlan.height;
        const hasModels = p.id === "multi-agent-conductor" && card.topModels.length > 0;
        const modelsPlan = hasModels ? termModelsMetrics(ctx, card, S_TERM) : null;
        const modelsH = modelsPlan ? modelsPlan.height : 0;
        const available = contentBottom - topY;
        const gapCount = hasModels ? 5 : 4;
        const layouts = [];
        [1, 0.9, 0.8, 0.7, 0.6].forEach(function (heroScale) {
          [1, 0.82, 0.66].forEach(function (gScale) {
            const heroO = Object.assign({}, heroBase, {
              size: heroBase.size * heroScale,
              lineHeight: heroBase.lineHeight * heroScale,
              color: TERM.bright,
            });
            const gaps = {
              headHero: Math.round(26 * gScale), heroStats: Math.round(30 * gScale),
              statsEv: Math.round(34 * gScale), evMix: Math.round(32 * gScale), mixModels: Math.round(24 * gScale),
            };
            const heroH = heroO.lineHeight + 12 + captionLh;
            const fixed = headH + heroH + statsH + evH + mixH + modelsH +
              gaps.headHero + gaps.heroStats + gaps.statsEv + gaps.evMix + (hasModels ? gaps.mixModels : 0);
            layouts.push({ heroO: heroO, gaps: gaps, fixed: fixed, leftover: available - fixed });
          });
        });
        let L = layouts.find(function (l) { return l.leftover >= 0; }) || layouts[layouts.length - 1];
        const extra = Math.max(0, L.leftover) / gapCount;
        const gaps = {
          headHero: L.gaps.headHero + extra, heroStats: L.gaps.heroStats + extra,
          statsEv: L.gaps.statsEv + extra, evMix: L.gaps.evMix + extra,
          mixModels: L.gaps.mixModels + (hasModels ? extra : 0),
        };

        let y = topY;
        draw(ctx, "> YOUR " + card.year + " PERSONA", X, y, eyebrowO);
        y += eyebrowLh + 10;
        let lastTitleTop = y;
        titleBlock.lines.forEach(function (l) {
          lastTitleTop = y;
          draw(ctx, l, X, y, titleBlock.o);
          y += titleBlock.o.lineHeight;
        });
        const lastTitle = titleBlock.lines[titleBlock.lines.length - 1] || "";
        const lastTitleW = width(ctx, lastTitle, titleBlock.o);
        ctx.fillStyle = TERM.primary;
        ctx.fillRect(X + lastTitleW + titleBlock.o.size * 0.16, lastTitleTop + titleBlock.o.size * 0.1, titleBlock.o.size * 0.42, titleBlock.o.size * 0.82);
        y += 14;
        lineLines.forEach(function (l) {
          const fitted = fitLine(ctx, l, Object.assign({}, lineO, { maxWidth: w }), 13);
          draw(ctx, l, X, y, Object.assign({ lineHeight: lineO.lineHeight, maxWidth: w }, fitted));
          y += lineO.lineHeight;
        });
        if (card.note) {
          y += 18;
          const noteMaxW = w - notePrefixW;
          noteLines.forEach(function (l, i) {
            if (i === 0) draw(ctx, notePrefix, X, y, notePrefixO);
            const fitted = fitLine(ctx, l, Object.assign({}, noteO, { maxWidth: noteMaxW }), 12);
            draw(ctx, l, X + notePrefixW, y, Object.assign({ lineHeight: noteO.lineHeight, maxWidth: noteMaxW }, fitted));
            y += noteO.lineHeight;
          });
        }
        y += gaps.headHero;
        draw(ctx, card.hero, X, y, L.heroO);
        y += L.heroO.lineHeight + 12;
        draw(ctx, caption, X, y, captionO);
        y += captionLh + gaps.heroStats;
        y += drawTermStatsGrid(ctx, statsPlan, X, y, w, 48);
        y += gaps.statsEv;
        const isMultiAgent = ev.kind === "multi-agent-days";
        const legendW = isMultiAgent ? terminalMultiLegendWidth(ctx, S_TERM) : 0;
        draw(ctx, evidenceTitle(ev, card.year).toUpperCase(), X, y, Object.assign({}, labelO, {
          maxWidth: w - (legendW > 0 ? legendW + 20 : 0),
        }));
        if (isMultiAgent) drawTerminalMultiLegend(ctx, R, y + (labelLh - normalLineHeight(ctx, { size: S_TERM.axis, family: "mono" })) / 2, S_TERM);
        y += labelLh + 12;
        drawTerminalEvidence(ctx, ev, X, y, w, S_TERM.barH, S_TERM);
        y += evBlockH + gaps.evMix;
        drawTermMix(ctx, card, X, y, w, S_TERM, mixPlan);
        y += mixH;
        if (hasModels && modelsPlan) {
          y += gaps.mixModels;
          drawTermModels(ctx, card, X, y, w, S_TERM, modelsPlan);
        }
        drawTermScanlines(ctx, W, H, 4);
      }

      // The legend has room for four rows. Past that, the smallest agents fold into one
      // "N others" row so the donut always closes at 100% and matches the agent count.
      const MIX_ROWS = 4;
      function agentMix(providers) {
        const row = function (p) {
          return { id: p.provider, label: providerLabel(p.provider), mark: providerMark(p.provider), share: num(p.share) };
        };
        if (providers.length <= MIX_ROWS) return providers.map(row);
        const rest = providers.slice(MIX_ROWS - 1);
        const others = rest.reduce(function (sum, p) { return sum + num(p.share); }, 0);
        return providers.slice(0, MIX_ROWS - 1).map(row).concat([
          { id: "others", label: rest.length + " others", mark: { color: C.label }, share: others, agents: rest.length },
        ]);
      }

      // ---------- the one renderer: preview and export share this canvas ----------

      // A view owns the card model; a theme draws it in its own layout, palette and type and never chooses the data.
      const VIEWS = {
        persona: { file: function () { return ""; }, needsUsd: false },
        numbers: { file: function (period) { return "-numbers" + (period === "month" ? "-monthly" : ""); }, needsUsd: false },
        "api-cost": { file: function () { return "-api-cost"; }, needsUsd: true },
      };
      // The Theme picker renders from this table: a theme supports exactly the views it can draw.
      const THEMES = {
        poster: {
          label: "Poster",
          file: "",
          type: TYPE_THEMES.poster,
          views: {
            persona: { horizontal: drawHorizontal, story: drawStory },
            numbers: { horizontal: drawNumbersHorizontal, story: drawNumbersStory },
            "api-cost": { horizontal: drawApiCostHorizontal, story: drawApiCostStory },
          },
        },
        receipt: {
          label: "Receipt",
          file: "-receipt",
          type: TYPE_THEMES.poster,
          views: { persona: { horizontal: drawReceiptHorizontal, story: drawReceiptStory } },
        },
        "trading-card": {
          label: "Trading card",
          file: "-trading-card",
          type: TYPE_THEMES.poster,
          views: { persona: { horizontal: drawTradingHorizontal, story: drawTradingStory } },
        },
        terminal: {
          label: "Terminal / CRT",
          file: "-terminal",
          type: TYPE_THEMES.terminal,
          views: { persona: { horizontal: drawTerminalHorizontal, story: drawTerminalStory } },
        },
        "boring-v0": {
          label: "Boring v0",
          file: "-boring-v0",
          type: TYPE_THEMES["boring-v0"],
          views: { persona: { horizontal: drawHorizontal, story: drawStory } },
        },
      };

      function themesFor(view) {
        return Object.keys(THEMES).filter(function (id) { return Boolean(THEMES[id].views[view]); });
      }

      function renderCard(canvas, card, view, format, theme) {
        const f = FORMATS[format];
        canvas.width = f.width;
        canvas.height = f.height;
        canvas.dataset.format = format;
        canvas.dataset.view = view;
        canvas.dataset.theme = theme;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = C.bg;
        ctx.fillRect(0, 0, f.width, f.height);
        TYPE = THEMES[theme].type;
        FAMILY = TYPE.families;
        THEMES[theme].views[view][format](ctx, card);
      }

      function renderPersonaEmblem(canvas, persona, year) {
        const size = canvas.width || 320;
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        const stub = { year: year || 2026, persona: persona, hero: "", processed: "" };
        const inks = tradingInks(ctx, stub);
        ctx.clearRect(0, 0, size, size);
        ctx.save();
        roundRect(ctx, 0, 0, size, size, size * 0.14, inks.stock);
        ctx.beginPath();
        ctx.roundRect(0, 0, size, size, size * 0.14);
        ctx.clip();
        const rand = seededRandom(receiptSeed(stub));
        drawFlecks(ctx, rand, 0, 0, size, size, 320, inks.ink, 0.08);
        drawEmblem(ctx, stub, inks, size / 2, size / 2, size * 0.86);
        ctx.restore();
      }

      return {
    FORMATS,
    MONTHS,
    VIEWS,
    THEMES,
    themesFor,
    renderCard,
    renderPersonaEmblem,
    buildCard,
    buildNumbersCard,
    buildApiCostCard,
    num,
    fmtCount,
    fmtSpan,
    fmtTokens,
    fmtUsd,
    fmtPct,
    fmtMonths,
    fmtMultiple,
    providerLabel,
    providerMark,
    article,
    visibleNotes,
    evidenceTitle,
    receiptEvidenceText,
    tradingStats,
    showsTopModels,
    planCatalog,
  };
})();
