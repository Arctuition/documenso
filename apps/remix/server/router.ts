import { tsRestHonoApp } from '@documenso/api/hono';
import { auth } from '@documenso/auth/server';
import { rejectEmbedSessionMiddleware } from '@documenso/auth/server/lib/session/embed-session-restrictions';
import { csc } from '@documenso/ee/server-only/signing/csc/hono';
import { PDF_WORKER_ERROR_NAMES } from '@documenso/lib/constants/pdf-viewer';
import { jobsClient } from '@documenso/lib/jobs/client';
import { LicenseClient } from '@documenso/lib/server-only/license/license-client';
import { createRateLimitMiddleware } from '@documenso/lib/server-only/rate-limit/rate-limit-middleware';
import {
  aiRateLimit,
  apiTrpcRateLimit,
  apiV1RateLimit,
  apiV2RateLimit,
  fileUploadRateLimit,
} from '@documenso/lib/server-only/rate-limit/rate-limits';
import { TelemetryClient } from '@documenso/lib/server-only/telemetry/telemetry-client';
import { migrateDeletedAccountServiceAccount } from '@documenso/lib/server-only/user/service-accounts/deleted-account';
import { migrateLegacyServiceAccount } from '@documenso/lib/server-only/user/service-accounts/legacy-service-account';
import { env } from '@documenso/lib/utils/env';
import { logger } from '@documenso/lib/utils/logger';
import { openApiDocument } from '@documenso/trpc/server/open-api';
import { Hono } from 'hono';
import { contextStorage } from 'hono/context-storage';
import { cors } from 'hono/cors';
import type { RequestIdVariables } from 'hono/request-id';
import { requestId } from 'hono/request-id';
import type { Logger } from 'pino';

import { aiRoute } from './api/ai/route';
import { downloadRoute } from './api/download/download';
import { filesRoute } from './api/files/files';
import { type AppContext, appContext } from './context';
import { csrfMiddleware } from './csrf-middleware';
import { appMiddleware } from './middleware';
import { securityHeadersMiddleware } from './security-headers';
import { openApiTrpcServerHandler } from './trpc/hono-trpc-open-api';
import { reactRouterTrpcServer } from './trpc/hono-trpc-remix';

// Re-export so the rollup build (entry: server/router.ts) bundles
// load-context.ts. server/main.js imports getLoadContext from the rolled-up
// output to wire it into the React Router adapter.
export { getLoadContext } from './load-context';

export interface HonoEnv {
  Variables: RequestIdVariables & {
    context: AppContext;
    logger: Logger;
    cspNonce: string;
  };
}

const basePath = (env('NEXT_PUBLIC_BASE_PATH') ?? '').replace(/\/$/, '');

const app = new Hono<HonoEnv>().basePath(basePath || '/');

/**
 * Database-backed rate limiting for API routes.
 */
const apiV1RateLimitMiddleware = createRateLimitMiddleware(apiV1RateLimit);
const apiV2RateLimitMiddleware = createRateLimitMiddleware(apiV2RateLimit);
const aiRateLimitMiddleware = createRateLimitMiddleware(aiRateLimit);
const trpcRateLimitMiddleware = createRateLimitMiddleware(apiTrpcRateLimit);
const fileRateLimitMiddleware = createRateLimitMiddleware(fileUploadRateLimit);

/**
 * Attach session and context to requests.
 */
app.use(contextStorage());
app.use(appContext);

/**
 * Emit response security headers (CSP with per-request nonce, plus
 * Referrer-Policy and X-Content-Type-Options on embed routes). Must run
 * after `contextStorage()` so the nonce is readable via `getContext()` from
 * `getLoadContext`, and before the React Router handler so the response
 * carries the header.
 */
app.use(securityHeadersMiddleware);

/**
 * RR7 app middleware.
 */
app.use('*', appMiddleware);
app.use('*', requestId());
app.use(async (c, next) => {
  const metadata = c.get('context').requestMetadata;

  const honoLogger = logger.child({
    requestId: c.var.requestId,
    requestPath: c.req.path,
    ipAddress: metadata.ipAddress,
    userAgent: metadata.userAgent,
  });

  c.set('logger', honoLogger);

  await next();
});

// CSRF: mount on every route that accepts a session cookie. Must run after the logger.
// Not mounted on `/api/v1` (Authorization header only, see `authenticatedMiddleware`),
// `/api/jobs` (signature auth) or `/api/csc` (GET only).
app.use('/api/auth/*', csrfMiddleware);
app.use('/api/trpc/*', csrfMiddleware);
app.use('/api/v2/*', csrfMiddleware);
app.use('/api/v2-beta/*', csrfMiddleware);
app.use('/api/files/*', csrfMiddleware);
app.use('/api/ai/*', csrfMiddleware);

// Embed sessions are signing-only. `/api/files` instead ignores them per route
// (`getOptionalNonEmbedSession`) so embedded authoring on a host that also ran
// embedded signing still falls through to its presign token.
app.use('/api/ai/*', rejectEmbedSessionMiddleware);

// Apply cors and rate limits to API routes.
app.use(`/api/v1/*`, cors());
app.use('/api/v1/*', apiV1RateLimitMiddleware);
app.use(`/api/v2/*`, cors());
app.use('/api/v2/*', apiV2RateLimitMiddleware);
app.use(`/api/v2-beta/*`, cors());
app.use('/api/v2-beta/*', apiV2RateLimitMiddleware);

const signingBrowser = (ua: string) =>
  ua.match(/Edg\/\d+/)?.[0] ?? ua.match(/(?:CriOS|Chrome|Firefox|FxiOS|Version)\/\d+/)?.[0];

app.post('/api/signing-startup/:event{retry|ready|failed}/:reason{asset|timeout}', (c) => {
  const { event, reason } = c.req.param();
  const browser = signingBrowser(c.req.header('user-agent') ?? '');
  logger.info({ event, reason, browser }, 'Signing asset fallback');
  return c.body(null, 204);
});

const pdfMetric = (value?: string) => {
  if (!value || !/^\d{1,16}$/.test(value)) {
    return undefined;
  }

  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
};

const pdfLoadId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

app.post(
  '/api/signing-pdf/:event{timing|started|stalled|lifecycle|downloaded|first-page|retry|failed|manual|recovered}/:stage{worker-download|worker-init|download|parse|render|page|ready|failed}/:reason{ok|error|timeout|hidden|visible|pagehide|bfcache}',
  (c) => {
    const { event, stage, reason } = c.req.param();
    const workerStage = stage === 'worker-download' || stage === 'worker-init';
    const source = c.req.header('X-Pdf-Worker-Source');
    const lifecycle = ['hidden', 'visible', 'pagehide', 'bfcache'].includes(reason);
    if (
      (event === 'lifecycle') !== lifecycle ||
      (event === 'timing' && (!workerStage || (source !== 'cdn' && source !== 'origin'))) ||
      (workerStage && !['timing', 'lifecycle', 'retry', 'failed'].includes(event)) ||
      (workerStage && (event === 'retry' || event === 'failed') && reason === 'ok') ||
      (!lifecycle && (stage === 'ready' || stage === 'failed')) ||
      (event === 'started' && (stage !== 'download' || reason !== 'ok')) ||
      (event === 'stalled' && (stage !== 'download' || reason !== 'timeout'))
    ) {
      return c.notFound();
    }

    const initError = event === 'timing' && stage === 'worker-init' && reason === 'error';
    const errorName = initError ? c.req.header('X-Pdf-Worker-Error') : undefined;
    const errorAt = initError ? c.req.header('X-Pdf-Worker-Error-At') : undefined;
    const id = c.req.header('X-Pdf-Load-Id');
    const received = c.req.header('X-Pdf-Headers-Received');
    logger.info(
      {
        event,
        stage,
        reason,
        browser: signingBrowser(c.req.header('user-agent') ?? ''),
        workerSource: event === 'timing' ? source : undefined,
        workerError: errorName && PDF_WORKER_ERROR_NAMES.has(errorName) ? errorName : undefined,
        workerErrorAt: errorAt === 'construct' || errorAt === 'script' ? errorAt : undefined,
        workerLine: errorAt === 'script' ? pdfMetric(c.req.header('X-Pdf-Worker-Line')) : undefined,
        workerColumn: errorAt === 'script' ? pdfMetric(c.req.header('X-Pdf-Worker-Column')) : undefined,
        elapsedMs: pdfMetric(c.req.header('X-Pdf-Elapsed-Ms')),
        loadId: id && pdfLoadId.test(id) ? id : undefined,
        attempt: pdfMetric(c.req.header('X-Pdf-Attempt')),
        sequence: pdfMetric(c.req.header('X-Pdf-Sequence')),
        headersReceived: received === '1' ? true : received === '0' ? false : undefined,
        receivedBytes: pdfMetric(c.req.header('X-Pdf-Received-Bytes')),
        totalBytes: pdfMetric(c.req.header('X-Pdf-Total-Bytes')),
        idleMs: pdfMetric(c.req.header('X-Pdf-Idle-Ms')),
      },
      'Signing PDF',
    );
    return c.body(null, 204);
  },
);

// Auth server.
app.route('/api/auth', auth);

// Files route.
app.use('/api/files/upload-pdf', fileRateLimitMiddleware);
app.route('/api/files', filesRoute);

// AI route.
app.use('/api/ai/*', aiRateLimitMiddleware);
app.route('/api/ai', aiRoute);

// CSC OAuth routes (mounted from @documenso/ee).
app.route('/api/csc', csc);

// API servers.
app.route('/api/v1', tsRestHonoApp);
app.use('/api/jobs/*', jobsClient.getApiHandler());

app.use('/api/trpc/*', trpcRateLimitMiddleware);
app.use('/api/trpc/*', reactRouterTrpcServer);

// Unstable API server routes. Order matters for these two.
app.get(`/api/v2/openapi.json`, (c) => c.json(openApiDocument));
// Shadows the download routes that tRPC defines since tRPC-to-openapi doesn't support their return types.
app.route(`/api/v2`, downloadRoute);
app.use(`/api/v2/*`, async (c) =>
  openApiTrpcServerHandler(c, {
    isBeta: false,
  }),
);

// Unstable API server routes. Order matters for these two.
app.get(`/api/v2-beta/openapi.json`, (c) => c.json(openApiDocument));
// Shadows the download routes that tRPC defines since tRPC-to-openapi doesn't support their return types.
app.route(`/api/v2-beta`, downloadRoute);
app.use(`/api/v2-beta/*`, async (c) =>
  openApiTrpcServerHandler(c, {
    isBeta: true,
  }),
);

// Start telemetry client for anonymous usage tracking.
// Can be disabled by setting DOCUMENSO_DISABLE_TELEMETRY=true
if (env('NODE_ENV') !== 'development') {
  void TelemetryClient.start();
}

// Start license client to verify license on startup.
void LicenseClient.start();

// Start cron scheduler for background jobs (e.g. envelope expiration sweep).
// No-op for Inngest provider which handles cron externally.
jobsClient.startCron();

void migrateDeletedAccountServiceAccount();
void migrateLegacyServiceAccount();

export default app;
