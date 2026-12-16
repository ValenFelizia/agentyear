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
  ["src/pricing/models.snapshot.json", "dist/pricing/models.snapshot.json"],
];

for (const [srcRel, dstRel] of assets) {
  const dstPath = path.join(rootDir, dstRel);
  mkdirSync(path.dirname(dstPath), { recursive: true });
  copyFileSync(path.join(rootDir, srcRel), dstPath);
}

const { FONTS_MARKER, embedStudioFonts } = await import(pathToFileURL(path.join(distDir, "studio/fonts.js")));
const {
  CARD_RENDERER_MARKER,
  DURATION_MARKER,
  REEL_MARKER,
  WRAPPED_MARKER,
  escapeInlineScript,
  inlineCardRenderer,
} = await import(pathToFileURL(path.join(distDir, "studio/card-renderer-script.js")));
const template = readFileSync(path.join(rootDir, "src/studio/template.html"), "utf8");
const rendererSource = readFileSync(path.join(rootDir, "src/studio/card-renderer.js"), "utf8");
const wrappedSource = readFileSync(path.join(rootDir, "src/studio/wrapped.js"), "utf8");
const reelSource = readFileSync(path.join(rootDir, "src/studio/reel-exporter.js"), "utf8");
if (!FONTS_MARKER.test(template)) {
  throw new Error("src/studio/template.html lost its /*@fonts*/[]/*@end*/ marker");
}
if (!template.includes(DURATION_MARKER)) {
  throw new Error("src/studio/template.html lost its /*@duration*/ marker");
}
if (!template.includes(CARD_RENDERER_MARKER)) {
  throw new Error("src/studio/template.html lost its /*@card-renderer*/ marker");
}
if (!template.includes(WRAPPED_MARKER)) {
  throw new Error("src/studio/template.html lost its /*@wrapped*/ marker");
}
if (!template.includes(REEL_MARKER)) {
  throw new Error("src/studio/template.html lost its /*@reel*/ marker");
}
const { formatActiveDuration } = await import(pathToFileURL(path.join(distDir, "domain/duration.js")));
const durationSource = formatActiveDuration.toString();
const providersJson = JSON.stringify(providerPalette);
mkdirSync(path.join(distDir, "studio"), { recursive: true });
writeFileSync(
  path.join(distDir, "studio/template.html"),
  (await embedStudioFonts(template))
    .replace(CARD_RENDERER_MARKER, () => inlineCardRenderer(rendererSource, providersJson))
    .replace(WRAPPED_MARKER, () => escapeInlineScript(wrappedSource))
    .replace(REEL_MARKER, () => escapeInlineScript(reelSource))
    .replace(DURATION_MARKER, () => durationSource),
);

// npm only marks bin targets executable on install; set it in dist so linked and packed builds run directly on POSIX.
if (process.platform !== "win32") {
  chmodSync(path.join(distDir, "cli.js"), 0o755);
}
