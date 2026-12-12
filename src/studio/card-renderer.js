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
        return note ? note.line : null;
      }

      function buildCard(report, persona, hideUsd, format) {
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
          note: noteFor(report, persona, hideUsd),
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
        return ev.kind === "streak-grid" || ev.kind === "day-grid" || ev.kind === "multi-agent-days";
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
            if (streak && i >= ev.streakStartIndex && i <= ev.streakEndIndex) color = accent;
            else if (active[i]) color = streak ? mix(C.text, C.cellBase, 0.1 + level * 0.3) : mix(accent, C.cellBase, 0.15 + level * 0.6);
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

  return {
    FORMATS,
    MONTHS,
    VIEWS,
    THEMES,
    themesFor,
    renderCard,
    buildCard,
    buildNumbersCard,
    buildApiCostCard,
    num,
    fmtTokens,
    fmtUsd,
    fmtPct,
    fmtMonths,
    fmtMultiple,
    providerLabel,
    article,
    visibleNotes,
    evidenceTitle,
    receiptEvidenceText,
    showsTopModels,
    planCatalog,
  };
})();
