// Assembles the landing page into _site/ for GitHub Pages: the page itself,
// the demo card, and self-hosted fonts from the same @fontsource packages
// the studio embeds.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "_site");
const fonts = path.join(root, "node_modules", "@fontsource");

const files = [
  ["site/index.html", "index.html"],
  ["docs/assets/card.png", "card.png"],
  ["site/cards/sprinter.png", "cards/sprinter.png"],
  [path.join(fonts, "geist-sans/files/geist-sans-latin-400-normal.woff2"), "fonts/geist-400.woff2"],
  [path.join(fonts, "geist-sans/files/geist-sans-latin-500-normal.woff2"), "fonts/geist-500.woff2"],
  [path.join(fonts, "geist-sans/files/geist-sans-latin-600-normal.woff2"), "fonts/geist-600.woff2"],
  [path.join(fonts, "geist-mono/files/geist-mono-latin-400-normal.woff2"), "fonts/geist-mono-400.woff2"],
  [path.join(fonts, "geist-mono/files/geist-mono-latin-500-normal.woff2"), "fonts/geist-mono-500.woff2"],
  [path.join(fonts, "instrument-serif/files/instrument-serif-latin-400-normal.woff2"), "fonts/instrument-serif-400.woff2"],
  [path.join(fonts, "instrument-serif/files/instrument-serif-latin-400-italic.woff2"), "fonts/instrument-serif-400-italic.woff2"],
];

rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, "fonts"), { recursive: true });
mkdirSync(path.join(out, "cards"), { recursive: true });
for (const [from, to] of files) {
  copyFileSync(path.resolve(root, from), path.join(out, to));
}
console.log(`Built ${files.length} files into _site/`);
