import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const ROOT_DIR = import.meta.dirname;
const PKG_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(ROOT_DIR, 'package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
})();
const BUILD_VERSION = `${PKG_VERSION}-${new Date().toISOString().replace(/[:.]/g, '-')}`;

export default defineConfig(() => {
  return {
    base: './',
    define: {
      __APP_BUILD_VERSION__: JSON.stringify(BUILD_VERSION),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: './',
          name: 'Família Ne Nkanga — Aldeia Tanga',
          short_name: 'Ne Nkanga',
          description:
            'Plataforma genealógica, histórica, social e administrativa da Família Ne Nkanga (Aldeia Tanga, Zaire, Angola).',
          theme_color: '#0A2E6E',
          background_color: '#F8FAFC',
          display: 'standalone',
          orientation: 'portrait-primary',
          start_url: './',
          scope: './',
          icons: [
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          skipWaiting: true,
          clientsClaim: true,
          cleanupOutdatedCaches: true,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,jpg,jpeg,webp,woff2,webmanifest}'],
          globIgnores: ['**/version.json', '**/404.html'],
          maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
          navigateFallback: 'index.html',
          navigateFallbackDenylist: [
            /^\/api\//,
            /\/version\.json(?:\?.*)?$/i,
            /\/sw\.js(?:\?.*)?$/i,
          ],
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.pathname.endsWith('/version.json'),
              handler: 'NetworkOnly',
            },
            {
              urlPattern: ({ request, url }) =>
                request.mode === 'navigate' &&
                url.origin === self.location.origin &&
                !url.pathname.startsWith('/api/') &&
                !url.pathname.endsWith('/version.json'),
              handler: 'NetworkFirst',
              options: {
                cacheName: 'nkanga-pages-shell-v3',
                networkTimeoutSeconds: 1,
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: ({ request, url }) =>
                url.origin === self.location.origin &&
                !url.pathname.startsWith('/api/') &&
                !url.pathname.endsWith('/version.json') &&
                !url.pathname.includes('/node_modules/') &&
                !url.pathname.includes('/.vite/') &&
                !url.pathname.startsWith('/@') &&
                !url.pathname.startsWith('/src/') &&
                !url.searchParams.has('v') &&
                !url.searchParams.has('t') &&
                request.destination !== 'document',
              handler: 'NetworkFirst',
              options: {
                cacheName: 'nkanga-app-runtime-v3',
                networkTimeoutSeconds: 2,
                expiration: {
                  maxEntries: 400,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'google-fonts-stylesheets',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-webfonts',
                expiration: {
                  maxEntries: 30,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
          navigateFallback: 'index.html',
        },
      }),
      {
        name: 'copy-unbundled-assets-and-github-docs',
        apply: 'build',
        enforce: 'post',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(ROOT_DIR, 'dist');
          const srcAssets = path.resolve(ROOT_DIR, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }

          if (fs.existsSync(distDir)) {
            fs.writeFileSync(
              path.resolve(distDir, 'version.json'),
              JSON.stringify(
                {
                  version: BUILD_VERSION,
                  builtAt: new Date().toISOString(),
                },
                null,
                2
              )
            );
            fs.writeFileSync(path.resolve(distDir, '.nojekyll'), '');
            fs.writeFileSync(
              path.resolve(distDir, '404.html'),
              `<!doctype html>
<html lang="pt">
  <head>
    <meta charset="UTF-8" />
    <title>Família Ne Nkanga — Aldeia Tanga</title>
    <script>
      (function () {
        var path = window.location.pathname || '/';
        var docsIdx = path.indexOf('/docs');
        var repoIdx = path.indexOf('/Nkanga_a_Tanga');
        var target = '/';
        if (docsIdx !== -1) {
          target = path.slice(0, docsIdx) + '/docs/';
        } else if (repoIdx !== -1) {
          target = path.slice(0, repoIdx) + '/Nkanga_a_Tanga/';
        } else {
          target = path.replace(/\\/[^/]*$/, '/') || '/';
        }
        window.location.replace(
          target + (window.location.search || '') + (window.location.hash || '')
        );
      })();
    </script>
  </head>
  <body></body>
</html>
`
            );
          }

          // Mirror production build into /docs for GitHub Pages ("/docs" folder hosting)
          const docsDir = path.resolve(ROOT_DIR, 'docs');
          if (fs.existsSync(distDir)) {
            fs.rmSync(docsDir, { recursive: true, force: true });
            fs.cpSync(distDir, docsDir, { recursive: true, force: true });
          }
        },
      },
    ],
    resolve: {
      dedupe: [
        'firebase',
        '@firebase/app',
        '@firebase/auth',
        '@firebase/firestore',
        '@firebase/util',
        '@firebase/component',
        'react',
        'react-dom',
      ],
      alias: {
        '@': path.resolve(ROOT_DIR, '.'),
      },
    },
    optimizeDeps: {
      include: ['firebase/app', 'firebase/auth', 'firebase/firestore'],
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      forwardConsole: process.env.DISABLE_HMR === 'true' ? false : undefined,
    },
  };
});
