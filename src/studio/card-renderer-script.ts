// Shared by the studio build and, later, the site build. The studio page keeps
// formatActiveDuration in its own script tag; assembleCardRendererScript is the
// single script a page without that tag needs.

export const CARD_RENDERER_MARKER = "/*@card-renderer*/";
export const WRAPPED_MARKER = "/*@wrapped*/";
export const REEL_MARKER = "/*@reel*/";
export const DURATION_MARKER = "/*@duration*/";
export const PROVIDERS_MARKER = "/*@providers*/";

function fillProviders(rendererSource: string, providersJson: string): string {
  if (!rendererSource.includes(PROVIDERS_MARKER)) {
    throw new Error("src/studio/card-renderer.js lost its /*@providers*/ marker");
  }
  return rendererSource.replaceAll(PROVIDERS_MARKER, () => providersJson);
}

/** A literal end tag in the inlined source would close the surrounding script element. */
export function escapeInlineScript(source: string): string {
  return source.replace(/<\/script/gi, "<\\/script");
}

/** Renderer source with the provider palette filled in, safe to place in a script element. */
export function inlineCardRenderer(rendererSource: string, providersJson: string): string {
  return escapeInlineScript(fillProviders(rendererSource, providersJson));
}

/** Duration function, then the renderer with its provider palette. */
export function assembleCardRendererScript(
  rendererSource: string,
  durationSource: string,
  providersJson: string,
): string {
  return escapeInlineScript(`${durationSource}\n${fillProviders(rendererSource, providersJson)}`);
}
