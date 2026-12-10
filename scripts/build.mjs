import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import providerPalette from "../src/studio/provider-palette.json" with { type: "json" };

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(rootDir, "dist");
const tscBin = path.join(rootDir, "node_modules", "typescript", "bin", "tsc");

rmSync(distDir, { recursive: true, force: true });
execFileSync(process.execPath, [tscBin, "-p", path.join(rootDir, "tsconfig.build.json")], {
  cwd: rootDir,
  stdio: "inherit",
});

const assets = [
  ["src/pricing/rates.snapshot.json", "dist/pricing/rates.snapshot.json"],
  ["src/pricing/plans.snapshot.json", "dist/pricing/plans.snapshot.json"],
];

for (const [srcRel, dstRel] of assets) {
  const dstPath = path.join(rootDir, dstRel);
  mkdirSync(path.dirname(dstPath), { recursive: true });
  copyFileSync(path.join(rootDir, srcRel), dstPath);
}

// The studio runs offline under a strict CSP, so the card fonts ship inside the template.
const fonts = [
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
].map(([family, weight, file]) => ({
  family,
  weight: String(weight),
  data: readFileSync(path.join(rootDir, "node_modules", "@fontsource", file)).toString("base64"),
}));
const fontsMarker = /\/\*@fonts\*\/\[\]\/\*@end\*\//;
const durationMarker = "/*@duration*/";
const providersMarker = "/*@providers*/";
const template = readFileSync(path.join(rootDir, "src/studio/template.html"), "utf8");
if (!fontsMarker.test(template)) {
  throw new Error("src/studio/template.html lost its /*@fonts*/[]/*@end*/ marker");
}
if (!template.includes(durationMarker)) {
  throw new Error("src/studio/template.html lost its /*@duration*/ marker");
}
if (!template.includes(providersMarker)) {
  throw new Error("src/studio/template.html lost its /*@providers*/ marker");
}
const { formatActiveDuration } = await import(pathToFileURL(path.join(distDir, "domain/duration.js")));
mkdirSync(path.join(distDir, "studio"), { recursive: true });
writeFileSync(
  path.join(distDir, "studio/template.html"),
  template.replace(fontsMarker, () => JSON.stringify(fonts))
    .replace(durationMarker, () => formatActiveDuration.toString())
    .replace(providersMarker, () => JSON.stringify(providerPalette)),
);

// npm only marks bin targets executable on install; set it in dist so linked and packed builds run directly on POSIX.
if (process.platform !== "win32") {
  chmodSync(path.join(distDir, "cli.js"), 0o755);
}
