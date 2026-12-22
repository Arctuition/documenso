/**
 * This is the main entry point for the server which will launch the RR7 application
 * and spin up auth, api, etc.
 *
 * Note:
 *  This file will be copied to the build folder during build time.
 *  Running this file will not work without a build.
 */
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import handle from 'hono-react-router-adapter/node';

import { getLoadContext } from './hono/server/load-context.js';
import server from './hono/server/router.js';
import * as build from './index.js';

const originBuild = /^https?:/.test(build.publicPath) ? await import('../origin/server/index.js') : null;
const clientRoot = originBuild ? 'build/origin/client' : 'build/client';

// Sub-path the app is served under (e.g. "/ESign"). Empty = root.
// Must match the basePath used by the Hono router and the Vite `base`/RR
// `basename` so that hashed asset URLs like `/ESign/assets/app-xxx.css`
// resolve to files on disk in the client build.
const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? '').replace(/\/$/, '');

server.use(
  serveStatic({
    root: clientRoot,
    rewriteRequestPath: (path) => {
      if (basePath && (path === basePath || path.startsWith(`${basePath}/`))) {
        const stripped = path.slice(basePath.length);
        return stripped === '' ? '/' : stripped;
      }
      return path;
    },
    onFound: (path, c) => {
      if (path.startsWith(`${clientRoot}/assets/`)) {
        // Hard cache assets with hashed file names.
        c.header('Cache-Control', 'public, immutable, max-age=31536000');
      } else {
        // Cache with revalidation for rest of static files.
        c.header('Cache-Control', 'public, max-age=0, stale-while-revalidate=86400');
      }
    },
  }),
);

const handler = handle(build, server, { getLoadContext });
const originHandler = originBuild && handle(originBuild, server, { getLoadContext });

const fetch = (request, ...args) => {
  if (originHandler && request.method === 'GET') {
    const url = new URL(request.url);
    const retry = url.searchParams.get('signingFallback');
    const signing = url.pathname.startsWith(`${basePath}/sign/`) && (retry === 'asset' || retry === 'timeout');
    const manifest =
      url.pathname === `${basePath}/__manifest` && url.searchParams.get('version') === originBuild.assets.version;
    if (signing || manifest) {
      return originHandler.fetch(request, ...args);
    }
  }
  return handler.fetch(request, ...args);
};

const port = parseInt(process.env.PORT || '3000', 10);

serve({ fetch, port });
