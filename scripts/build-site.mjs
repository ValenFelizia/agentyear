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
console.log(`Built ${files.length} files into _site/`);
