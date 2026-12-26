import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { defaultOptions as devServerDefaults } from '@hono/vite-dev-server';
import { lingui } from '@lingui/vite-plugin';
import { reactRouter } from '@react-router/dev/vite';
import autoprefixer from 'autoprefixer';
import serverAdapter from 'hono-react-router-adapter/vite';
import type { AppLoadContext } from 'react-router';
import tailwindcss from 'tailwindcss';
import { defineConfig, type Manifest, normalizePath, type Plugin } from 'vite';
import macrosPlugin from 'vite-plugin-babel-macros';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import tsconfigPaths from 'vite-tsconfig-paths';

const require = createRequire(import.meta.url);

const pdfjsDistPath = path.dirname(require.resolve('pdfjs-dist/package.json'));
const cMapsDir = normalizePath(path.join(pdfjsDistPath, 'cmaps'));

/**
 * Note: We load the env variables externally so we can have runtime enviroment variables
 * for docker.
 *
 * Do not configure any envs here.
 */
export default defineConfig({
  // No trailing slash: the React Router dev server requires its `basename` to
  // start with this raw value (see react-router.config.ts). Vite normalizes
  // and joins asset URLs correctly either way.
  // NEXT_PUBLIC_ASSET_URL (build only) points hashed assets at the CDN, see build:prod.
  base:
    process.env.NEXT_PUBLIC_ASSET_URL ??
    (process.env.NEXT_PUBLIC_BASE_PATH ? process.env.NEXT_PUBLIC_BASE_PATH.replace(/\/$/, '') : '/'),
  css: {
    postcss: {
      plugins: [tailwindcss, autoprefixer],
    },
  },
  server: {
    port: parseInt(process.env.PORT || '3000', 10),
    strictPort: true,
  },
  plugins: [
    signingAssets(),
    viteStaticCopy({
      targets: [
        {
          src: cMapsDir,
          dest: 'static',
        },
      ],
    }),
    reactRouter(),
    macrosPlugin(),
    lingui(),
    tsconfigPaths(),
    serverAdapter({
      entry: 'server/router.ts',
      getLoadContext: async () => {
        const { getLoadContext } = await import('./server/load-context');
        return getLoadContext() as unknown as AppLoadContext;
      },
      exclude: [
        // Spread the defaults but replace the /.css$/ rule so that Bull
        // Board's static CSS at /api/jobs/board/static/** passes through to Hono.
        ...devServerDefaults.exclude.map((pattern) =>
          pattern instanceof RegExp && pattern.source === '.*\\.css$' ? /^(?!\/api\/jobs\/board\/).*\.css$/ : pattern,
        ),
        '/assets/**',
        '/src/app/**',
        /\?(?:inline|url|no-inline|raw|import(?:&(?:inline|url|no-inline|raw)?)?)$/,
      ],
    }),
  ],
  ssr: {
    noExternal: ['react-dropzone', 'plausible-tracker'],
    external: [
      '@napi-rs/canvas',
      '@node-rs/bcrypt',
      '@prisma/client',
      '@documenso/tailwind-config',
      'playwright',
      'playwright-core',
      '@playwright/browser-chromium',
      'pdfjs-dist',
      '@google-cloud/kms',
      '@google-cloud/secret-manager',
    ],
  },
  optimizeDeps: {
    entries: ['./app/**/*', '../../packages/ui/**/*', '../../packages/lib/**/*'],
    include: ['prop-types', 'file-selector', 'attr-accept'],
    exclude: [
      'node_modules',
      '@napi-rs/canvas',
      '@node-rs/bcrypt',
      'sharp',
      'playwright',
      'playwright-core',
      '@playwright/browser-chromium',
      'lightningcss',
      'fsevents',
    ],
  },
  resolve: {
    alias: {
      https: 'node:https',
      '.prisma/client/default': path.resolve(__dirname, '../../node_modules/.prisma/client/default.js'),
      '.prisma/client/index-browser': path.resolve(__dirname, '../../node_modules/.prisma/client/index-browser.js'),
      canvas: path.resolve(__dirname, './app/types/empty-module.ts'),
    },
  },
  /**
   * Note: Re run rollup again to build the server afterwards.
   *
   * See rollup.config.mjs which is used for that.
   */
  build: {
    rollupOptions: {
      output: {
        // Serve the module worker as JavaScript even on static hosts without a .mjs MIME mapping.
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith('.mjs'))
            ? 'assets/[name]-[hash].js'
            : 'assets/[name]-[hash][extname]',
      },
      external: [
        '@napi-rs/canvas',
        '@node-rs/bcrypt',
        '@aws-sdk/cloudfront-signer',
        '@google-cloud/kms',
        '@google-cloud/secret-manager',
        'nodemailer',
        /playwright/,
        '@playwright/browser-chromium',
        '@documenso/skia-canvas',
      ],
    },
  },
});

function signingAssets(): Plugin {
  const origin = process.env.SIGNING_ORIGIN_BUILD === '1';

  const manualChunks = (id: string) => {
    // Every page needs the root, but only the same-origin retry build can assume a signing route.
    if (id.endsWith('/app/root.tsx')) {
      return 'app-shell';
    }
    if (origin && id.endsWith('/routes/_recipient+/sign.$token+/_index.tsx')) {
      return 'signing';
    }
  };

  return {
    name: 'arcsite-signing-assets',
    apply: 'build',
    config(config, { isSsrBuild }) {
      if (!isSsrBuild) {
        const output = { manualChunks, experimentalMinChunkSize: origin ? 1 : 4096 };
        return { build: { rollupOptions: { output } } };
      }

      // React Router builds the client before SSR. Each asset base has its own hashed modules.
      const client = origin ? 'build/origin/client' : 'build/client';
      const manifest: Manifest = JSON.parse(
        readFileSync(path.resolve(import.meta.dirname, client, '.vite/manifest.json'), 'utf8'),
      );
      const base = (config.base ?? '/').replace(/\/?$/, '/');
      const viewer = base + manifest['app/components/general/pdf-viewer/pdf-viewer.tsx'].file;
      const locales: Record<string, string> = {};
      for (const [key, chunk] of Object.entries(manifest)) {
        const locale = key.match(/\/translations\/([^/]+)\/web\.mjs$/)?.[1];
        if (locale) {
          locales[locale] = base + chunk.file;
        }
      }

      return { define: { __SIGNING_ASSETS__: JSON.stringify({ viewer, locales }) } };
    },
  };
}
