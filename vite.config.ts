/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Cloud saves are off unless the build is asked for them: `CLOUD_SAVES=1 pnpm build` (see the README).
const setting = (process.env.CLOUD_SAVES ?? '').trim().toLowerCase();
if (!['', '0', '1', 'false', 'true'].includes(setting))
  throw new Error(`CLOUD_SAVES must be 1 or 0, not "${process.env.CLOUD_SAVES}"`);
const cloudSaves = setting === '1' || setting === 'true';

export default defineConfig({
  // Relative, so the built files work in any folder. `vite build --base=/some/folder/` also works.
  base: './',
  define: { __CLOUD_SAVES__: JSON.stringify(cloudSaves) },
  build: {
    // Card art stays as separate hashed files (cached by the service worker), never inlined into the JS.
    assetsInlineLimit: (file, content) =>
      file.includes('/src/content/art/') ? false : content.length < 4096,
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectManifest: { globPatterns: ['**/*.{js,css,html,svg,woff2}'] },
      manifest: {
        name: 'Spellfall',
        short_name: 'Spellfall',
        description: 'A single-player card battler: pick your targets, answer every spell.',
        theme_color: '#101127',
        background_color: '#101127',
        display: 'standalone',
        orientation: 'portrait',
        // start_url and scope are left to vite-plugin-pwa: it uses the base, so they are the game's own folder.
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
    }),
  ],
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/sim/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/rules/**', 'src/save/**', 'src/run/**'],
      exclude: ['src/save/index.ts'],
      thresholds: { statements: 90, lines: 90, functions: 90, branches: 90 },
    },
  },
});
