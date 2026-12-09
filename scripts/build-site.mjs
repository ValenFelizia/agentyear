// Assembles the landing page into _site/ for GitHub Pages: the page itself,
// the demo card, and self-hosted fonts from the same @fontsource packages
// the studio embeds.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import providerPalette from "../src/studio/provider-palette.json" with { type: "json" };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "_site");
const fonts = path.join(root, "node_modules", "@fontsource");

const files = [
  ["docs/assets/card.png", "card.png"],
  ["docs/assets/card-numbers.png", "card-numbers.png"],
  ["docs/assets/card-alternate.png", "card-alternate.png"],
  ["docs/assets/card-receipt.png", "card-receipt.png"],
  ["docs/assets/card-boring-v0.png", "card-boring-v0.png"],
  [path.join(fonts, "schibsted-grotesk/files/schibsted-grotesk-latin-400-normal.woff2"), "fonts/schibsted-grotesk-400.woff2"],
  [path.join(fonts, "schibsted-grotesk/files/schibsted-grotesk-latin-500-normal.woff2"), "fonts/schibsted-grotesk-500.woff2"],
  [path.join(fonts, "schibsted-grotesk/files/schibsted-grotesk-latin-600-normal.woff2"), "fonts/schibsted-grotesk-600.woff2"],
  [path.join(fonts, "martian-mono/files/martian-mono-latin-400-normal.woff2"), "fonts/martian-mono-400.woff2"],
  [path.join(fonts, "martian-mono/files/martian-mono-latin-500-normal.woff2"), "fonts/martian-mono-500.woff2"],
  [path.join(fonts, "big-shoulders-display/files/big-shoulders-display-latin-800-normal.woff2"), "fonts/big-shoulders-display-800.woff2"],
  [path.join(fonts, "big-shoulders-display/files/big-shoulders-display-latin-900-normal.woff2"), "fonts/big-shoulders-display-900.woff2"],
];

rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, "fonts"), { recursive: true });
for (const [from, to] of files) {
  copyFileSync(path.resolve(root, from), path.join(out, to));
}
const landing = readFileSync(path.join(root, "site/index.html"), "utf8");
const swatchesMarker = "<!-- @provider-swatches -->";
if (!landing.includes(swatchesMarker)) {
  throw new Error("site/index.html lost its provider swatches marker");
}
const swatches = Object.values(providerPalette).map(({ label, color, edge, split }) => {
  const fill = split ? `linear-gradient(90deg, ${split} 50%, ${color} 50%)` : color;
  const outline = edge ? `;--agent-edge:${edge}` : "";
  return `<span style="--agent-fill:${fill}${outline}">${label}</span>`;
}).join("\n              ");
writeFileSync(path.join(out, "index.html"), landing.replace(swatchesMarker, () => swatches));
console.log(`Built ${files.length + 1} files into _site/`);
