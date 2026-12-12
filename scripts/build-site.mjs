// Assembles the landing page into _site/ for GitHub Pages: the page itself,
// the demo card, and self-hosted fonts from the same @fontsource packages
// the studio embeds.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import providerPalette from "../src/studio/provider-palette.json" with { type: "json" };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "_site");
const fonts = path.join(root, "node_modules", "@fontsource");

// The site shares the built aggregation code and the one studio card renderer.
execFileSync(process.execPath, [path.join(root, "scripts/build.mjs")], { cwd: root, stdio: "inherit" });

const files = [
  ["docs/assets/card.png", "card.png"],
  ["docs/assets/card-numbers.png", "card-numbers.png"],
  ["docs/assets/card-alternate.png", "card-alternate.png"],
  ["docs/assets/card-receipt.png", "card-receipt.png"],
  ["docs/assets/card-boring-v0.png", "card-boring-v0.png"],
  ["docs/assets/card-trading-card.png", "card-trading-card.png"],
  [path.join(fonts, "schibsted-grotesk/files/schibsted-grotesk-latin-400-normal.woff2"), "fonts/schibsted-grotesk-400.woff2"],
  [path.join(fonts, "schibsted-grotesk/files/schibsted-grotesk-latin-500-normal.woff2"), "fonts/schibsted-grotesk-500.woff2"],
  [path.join(fonts, "schibsted-grotesk/files/schibsted-grotesk-latin-600-normal.woff2"), "fonts/schibsted-grotesk-600.woff2"],
  [path.join(fonts, "martian-mono/files/martian-mono-latin-400-normal.woff2"), "fonts/martian-mono-400.woff2"],
  [path.join(fonts, "martian-mono/files/martian-mono-latin-500-normal.woff2"), "fonts/martian-mono-500.woff2"],
  [path.join(fonts, "big-shoulders-display/files/big-shoulders-display-latin-800-normal.woff2"), "fonts/big-shoulders-display-800.woff2"],
  [path.join(fonts, "big-shoulders-display/files/big-shoulders-display-latin-900-normal.woff2"), "fonts/big-shoulders-display-900.woff2"],
  [path.join(fonts, "geist-sans/files/geist-sans-latin-400-normal.woff2"), "fonts/geist-sans-400.woff2"],
  [path.join(fonts, "geist-mono/files/geist-mono-latin-400-normal.woff2"), "fonts/geist-mono-400.woff2"],
  [path.join(fonts, "instrument-serif/files/instrument-serif-latin-400-normal.woff2"), "fonts/instrument-serif-400.woff2"],
];

rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, "fonts"), { recursive: true });
for (const [from, to] of files) {
  copyFileSync(path.resolve(root, from), path.join(out, to));
}
const landing = readFileSync(path.join(root, "site/index.html"), "utf8");
const { createDemoReport } = await import(pathToFileURL(path.join(root, "test/fixtures/demo-history.mjs")));
const { QUIZ_PROMPTS, TIME_OF_DAY_CHOICES, MODEL_FAMILY_CHOICES, AGENT_CHOICES } = await import(pathToFileURL(path.join(root, "dist/domain/quiz.js")));
const { PERSONA_IDS } = await import(pathToFileURL(path.join(root, "dist/domain/types.js")));
const { assembleCardRendererScript } = await import(pathToFileURL(path.join(root, "dist/studio/card-renderer-script.js")));
const { formatActiveDuration } = await import(pathToFileURL(path.join(root, "dist/domain/duration.js")));
const renderer = readFileSync(path.join(root, "src/studio/card-renderer.js"), "utf8");
const quiz = { questions: [
  { id: "time", prompt: QUIZ_PROMPTS.time, choices: TIME_OF_DAY_CHOICES },
  { id: "model", prompt: QUIZ_PROMPTS.model, choices: MODEL_FAMILY_CHOICES },
  { id: "agent", prompt: QUIZ_PROMPTS.agent, choices: AGENT_CHOICES },
] };
const report = createDemoReport();
writeFileSync(path.join(out, "demo-report.json"), JSON.stringify({ report, personas: PERSONA_IDS }));
writeFileSync(path.join(out, "quiz-data.json"), JSON.stringify(quiz));
const swatchesMarker = "<!-- @provider-swatches -->";
if (!landing.includes(swatchesMarker)) {
  throw new Error("site/index.html lost its provider swatches marker");
}
const swatches = Object.values(providerPalette).map(({ label, color, edge, split }) => {
  const fill = split ? `linear-gradient(90deg, ${split} 50%, ${color} 50%)` : color;
  const outline = edge ? `;--agent-edge:${edge}` : "";
  return `<span style="--agent-fill:${fill}${outline}">${label}</span>`;
}).join("\n              ");
const rendererScript = assembleCardRendererScript(renderer, formatActiveDuration.toString(), JSON.stringify(providerPalette));
const page = landing.replace(swatchesMarker, () => swatches).replace("/*@site-card-renderer*/", () => rendererScript);
writeFileSync(path.join(out, "index.html"), page);
console.log(`Built ${files.length + 3} files into _site/`);
