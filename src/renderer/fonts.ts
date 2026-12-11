export const FONT_UI = '"Bricolage Grotesque Variable", ui-sans-serif, system-ui, "Segoe UI", sans-serif';
export const FONT_DOT = '"Silkscreen", ui-monospace, monospace';
export const FONT_MONO = '"Martian Mono Variable", ui-monospace, "Cascadia Mono", Menlo, monospace';

export const ui = (weight: number, px: number): string => `${weight} ${px}px ${FONT_UI}`;
export const mono = (weight: number, px: number): string => `${weight} ${px}px ${FONT_MONO}`;

/** Resolves once the bundled fonts are ready, so canvas text is never rasterised with a fallback face. */
export async function loadFonts(): Promise<void> {
  if (!document.fonts) return;
  try {
    await Promise.all([
      document.fonts.load(ui(500, 14), 'Aa0'),
      document.fonts.load(ui(700, 14), 'Aa0'),
      document.fonts.load(mono(500, 12), 'Aa0'),
      document.fonts.load(mono(700, 12), 'Aa0'),
      document.fonts.load('700 16px "Silkscreen"', 'LIVE'),
    ]);
  } catch {
    /* fall back to system faces */
  }
}
