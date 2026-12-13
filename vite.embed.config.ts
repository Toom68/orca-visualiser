import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * The embed edition: a self-contained, demo-mode-only browser build.
 *
 * Three things make it different from the desktop build:
 * - Tauri, the updater and the React controls island are aliased to inert
 *   stubs so they never enter the bundle (the glass engine portals into
 *   document.body — incompatible with shadow-DOM encapsulation anyway).
 * - The emitted CSS is scoped for shadow-DOM use: :host joins :root/html
 *   selectors, and every rem length is re-expressed as
 *   calc(n * var(--ov-rem)) so the widget scales off its own variable instead
 *   of the host page's root font size.
 * - Output is a single IIFE + one CSS file + local assets — copyable whole.
 */
function embedScopeCss(): Plugin {
  return {
    name: 'embed-scope-css',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type !== 'asset' || !file.fileName.endsWith('.css')) continue;
        const scoped = String(file.source)
          .replace(/:root\b/g, ':root,:host')
          .replace(/\bhtml\s*,\s*body/g, 'html,body,:host')
          .replace(/\bhtml\s*\{/g, 'html,:host{')
          .replace(/(-?[\d.]+)rem\b/g, 'calc($1 * var(--ov-rem, 16px))');
        file.source = scoped;
        // The widget registers fonts document-wide for canvas text — a
        // font-face-only stylesheet styles nothing, so it is safe to hang on
        // the host page's <head>.
        const faces = scoped.match(/@font-face\{[^}]*\}/g);
        if (faces?.length) {
          this.emitFile({ type: 'asset', fileName: 'orca-visualiser-embed-fonts.css', source: faces.join('\n') });
        }
      }
    },
  };
}

const stub = (name: string): string => fileURLToPath(new URL(`./src/embed/${name}`, import.meta.url));

/** Routes the desktop-only imports to inert stubs — regex-free and exact. */
function embedStubs(): Plugin {
  return {
    name: 'embed-stubs',
    enforce: 'pre',
    resolveId(source) {
      if (/(^|\/)bridge-tauri$/.test(source)) return stub('stub-tauri.ts');
      if (source === './updater') return stub('stub-updater.ts');
      if (source === './controls') return stub('stub-controls.ts');
      // The away story is desktop chrome — the embed never sees it.
      if (/(^|\/)away\/(away|journal)$/.test(source)) return stub('stub-away.ts');
      if (/(^|\/)renderer\/digest$/.test(source)) return stub('stub-digest.ts');
      return null;
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), embedStubs(), embedScopeCss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  // Relative asset URLs: orca-visualiser-embed.css resolves fonts/images
  // beside itself, so the folder works under any path prefix.
  base: './',
  publicDir: 'embed-public',
  envPrefix: ['VITE_'],
  build: {
    target: 'es2022',
    outDir: 'dist-embed',
    emptyOutDir: true,
    // Flat output: index.html, the js and two css files sit side by side.
    assetsDir: '',
    // Images imported into JS (demo album covers) become data URIs — the
    // widget must never fetch. In library mode Vite inlines woff2 into the
    // stylesheet the same way, so dist-embed ships as flat files with zero
    // asset paths to resolve.
    assetsInlineLimit: (file) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(file),
    lib: {
      entry: fileURLToPath(new URL('./src/embed/index.ts', import.meta.url)),
      formats: ['iife'],
      name: 'OrcaVisualiserEmbed',
      fileName: () => 'orca-visualiser-embed.js',
      cssFileName: 'orca-visualiser-embed',
    },
  },
});
