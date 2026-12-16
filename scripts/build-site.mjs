// Assembles the landing page into _site/ for GitHub Pages: the page, the card
// images, the studio's fonts, its card renderer and Wrapped flow, and the
// sample years they draw.
//
//   node scripts/build-site.mjs                        builds the package first
//   node scripts/build-site.mjs --from-dist --out DIR  reads the dist/ already there
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import providerPalette from "../src/studio/provider-palette.json" with { type: "json" };

const { values: args } = parseArgs({
  options: { "from-dist": { type: "boolean", default: false }, out: { type: "string", default: "_site" } },
});
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(root, args.out);
const fromRoot = (file) => import(pathToFileURL(path.join(root, file)));

if (!args["from-dist"]) {
  execFileSync(process.execPath, [path.join(root, "scripts/build.mjs")], { cwd: root, stdio: "inherit" });
}
const { STUDIO_FONTS } = await fromRoot("dist/studio/fonts.js");
const { assembleCardRendererScript } = await fromRoot("dist/studio/card-renderer-script.js");
const { formatActiveDuration } = await fromRoot("dist/domain/duration.js");
const quiz = await fromRoot("dist/domain/quiz.js");
const { createPersonaSamples } = await fromRoot("scripts/site-samples.mjs");

const rendererScript = assembleCardRendererScript(
  readFileSync(path.join(root, "src/studio/card-renderer.js"), "utf8"),
  formatActiveDuration.toString(),
  JSON.stringify(providerPalette),
);
const CardRenderer = new Function(`${rendererScript}\nreturn CardRenderer;`)();
// The studio's Wrapped beats and model search, served to the page as they are.
const wrappedScript = readFileSync(path.join(root, "src/studio/wrapped.js"), "utf8");
const WrappedFlow = new Function(`${wrappedScript}\nreturn WrappedFlow;`)();
// The README owns the audit prompt; the page shows and copies that exact text.
const auditPrompt = /To hand this to a coding agent, paste:\n\n```text\n(.+?)\n```/s
  .exec(readFileSync(path.join(root, "README.md"), "utf8").replaceAll("\r\n", "\n"))?.[1];
if (auditPrompt === undefined) throw new Error("README.md lost the audit prompt under \"Check it yourself\"");
// render-demo-card.mjs saves one image per theme under the theme's own file suffix.
const themeImages = CardRenderer.themesFor("persona").map((id) => {
  const { label, file } = CardRenderer.THEMES[id];
  return { label, file: `card${file}.png` };
});

rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, "fonts"), { recursive: true });
for (const file of ["card-numbers.png", "card-alternate.png", ...themeImages.map((image) => image.file)]) {
  copyFileSync(path.join(root, "docs/assets", file), path.join(out, file));
}
for (const [, , file] of STUDIO_FONTS) {
  copyFileSync(path.join(root, "node_modules/@fontsource", file), path.join(out, "fonts", path.basename(file)));
}
const samplesJson = JSON.stringify(createPersonaSamples(CardRenderer, WrappedFlow));
writeFileSync(path.join(out, "card-renderer.js"), rendererScript);
writeFileSync(path.join(out, "wrapped.js"), wrappedScript);
writeFileSync(path.join(out, "card-samples.json"), samplesJson);

const shortHash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 8);
const escapeHtml = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const choices = {
  time: quiz.TIME_OF_DAY_CHOICES,
  agent: quiz.AGENT_CHOICES.map((choice) => ({ ...choice, mark: providerPalette[choice.id] })),
};
const fill = {
  "/* @font-faces */": STUDIO_FONTS.map(([family, weight, file]) =>
    `@font-face { font-family: "${family}"; font-weight: ${weight}; font-display: swap; src: url(fonts/${path.basename(file)}) format("woff2"); }`,
  ).join("\n    "),
  "<!-- @provider-swatches -->": Object.values(providerPalette).map(({ label, color, edge, split }) => {
    const swatch = split ? `linear-gradient(90deg, ${split} 50%, ${color} 50%)` : color;
    const outline = edge ? `;--agent-edge:${edge}` : "";
    return `<span style="--agent-fill:${swatch}${outline}">${escapeHtml(label)}</span>`;
  }).join("\n              "),
  "<!-- @audit-prompt -->": escapeHtml(auditPrompt),
  "<!-- @theme-images -->": themeImages
    .map(({ label, file }) => `<a href="${file}">${escapeHtml(label)}</a>`)
    .join("\n            "),
  "/* @wrapped-v */": shortHash(wrappedScript),
  "/* @renderer-v */": shortHash(rendererScript),
  "/* @samples-v */": shortHash(samplesJson),
  // `<` is escaped, so no choice or prompt can close the script element around this.
  "/* @quiz */": JSON.stringify(
    quiz.QUIZ_IDS.map((id) => ({
      id,
      prompt: quiz.QUIZ_PROMPTS[id],
      ...(id === "model"
        ? { catalog: quiz.MODEL_CATALOG, quickPicks: quiz.MODEL_QUICK_PICKS }
        : { choices: choices[id] }),
    })),
  ).replace(/</g, "\\u003c"),
};
let page = readFileSync(path.join(root, "site/index.html"), "utf8");
for (const [marker, content] of Object.entries(fill)) {
  if (page.split(marker).length !== 2) throw new Error(`site/index.html must have one ${marker} marker`);
  page = page.replace(marker, () => content);
}
writeFileSync(path.join(out, "index.html"), page);
console.log(`Built the site into ${out}`);
