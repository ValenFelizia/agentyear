import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

// The studio runs offline under a strict CSP, so the card fonts ship inside the template.
export const STUDIO_FONTS = [
  ["Schibsted Grotesk", 400, "schibsted-grotesk/files/schibsted-grotesk-latin-400-normal.woff2"],
  ["Schibsted Grotesk", 500, "schibsted-grotesk/files/schibsted-grotesk-latin-500-normal.woff2"],
  ["Schibsted Grotesk", 600, "schibsted-grotesk/files/schibsted-grotesk-latin-600-normal.woff2"],
  ["Martian Mono", 400, "martian-mono/files/martian-mono-latin-400-normal.woff2"],
  ["Martian Mono", 500, "martian-mono/files/martian-mono-latin-500-normal.woff2"],
  ["Big Shoulders Display", 800, "big-shoulders-display/files/big-shoulders-display-latin-800-normal.woff2"],
  ["Big Shoulders Display", 900, "big-shoulders-display/files/big-shoulders-display-latin-900-normal.woff2"],
  // boring-v0 theme
  ["Geist", 400, "geist-sans/files/geist-sans-latin-400-normal.woff2"],
  ["Geist", 500, "geist-sans/files/geist-sans-latin-500-normal.woff2"],
  ["Geist", 600, "geist-sans/files/geist-sans-latin-600-normal.woff2"],
  ["Geist Mono", 400, "geist-mono/files/geist-mono-latin-400-normal.woff2"],
  ["Geist Mono", 500, "geist-mono/files/geist-mono-latin-500-normal.woff2"],
  ["Instrument Serif", 400, "instrument-serif/files/instrument-serif-latin-400-normal.woff2"],
] as const;

export const FONTS_MARKER = /\/\*@fonts\*\/\[\]\/\*@end\*\//;

/**
 * Fills the template's empty font list from the `@fontsource` dev dependencies.
 * The build does this once for dist; running from source does it on load, so
 * a card drawn from source uses the same fonts as the published one instead
 * of whatever each browser picks for `monospace`.
 */
export async function embedStudioFonts(template: string): Promise<string> {
  if (!FONTS_MARKER.test(template)) return template;
  const require = createRequire(import.meta.url);
  const fonts = await Promise.all(STUDIO_FONTS.map(async ([family, weight, file]) => ({
    family,
    weight: String(weight),
    data: (await readFile(require.resolve(`@fontsource/${file}`))).toString("base64"),
  })));
  return template.replace(FONTS_MARKER, () => JSON.stringify(fonts));
}
