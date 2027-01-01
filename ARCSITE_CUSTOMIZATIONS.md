# ArcSite customizations

This fork tracks upstream Documenso. Everything ArcSite changes on top of upstream is listed here so
the next upstream merge knows what to keep. Code comments mark each change with `ArcSite:`.

Current base: upstream `v2.21.0` (previous fork was based on `v1.10.0-rc.3`).

## cloudservice integration (must stay compatible)

cloudservice (`arcservice/services/documenso.py`) only uses API v1 with a raw token in `Authorization`:

| Call | Notes |
| --- | --- |
| `POST /api/v1/documents` | recipients carry `signingOrder` 0/1 and a per-recipient `redirectUrl`; `meta` is `{signingOrder: SEQUENTIAL, distributionMethod: NONE}` |
| `PUT <uploadUrl>` | raw PDF to the presigned S3 URL |
| `POST /api/v1/documents/{id}/fields` | array of SIGNATURE / INITIALS / DATE fields in percentages |
| `POST /api/v1/documents/{id}/send` | `{sendEmail: false, sendCompletionEmails: false}` |
| `GET /api/v1/documents/{id}`, `/download`, `DELETE /api/v1/documents/{id}` | reads `status`, `recipients[].id/signingStatus`, `downloadUrl` |
| Webhook | reads `event`, `payload.id`, `payload.Recipient[].id` |
| Signing link | stored `signingUrl` plus `?lang=`; the sales link is shown in an iframe in arcsite_web |

## Changes

### API and data

- **Per-recipient `redirectUrl`**: `Recipient.redirectUrl` column (migration
  `20250401032950_add_redirect_url_field_to_recipients`, keep the name, prod already applied it),
  accepted by API v1 `createDocument` and saved in `setDocumentRecipients`. The V1 page reads it from
  the full Prisma recipient; the V2 signing schema (`getEnvelopeForRecipientSigning`) adds it to the
  signing recipient. `ZRecipientLiteSchema` (API v2 / tRPC responses) deliberately leaves it out, since
  nothing reads it there. After signing, and when opening an already signed link, the signer goes to
  `recipient.redirectUrl`, then `documentMeta.redirectUrl`, then `/sign/{token}/complete`
  (V1 page, V2 complete dialog, both signing loaders).
- **Signing links never expire by default**: `resolveExpiresAt(null)` returns `null` and new
  organisations default to `{ disabled: true }`. Upstream defaults to 3 months, which would break
  stored cloudservice links. Organisations can still opt in from settings.

### Language

- `?lang=xx` on any page sets the UI language for that request without overwriting the `lang`
  cookie (`apps/remix/app/utils/get-request-language.server.ts`, `root.tsx`, `entry.server.tsx`).
- `formatSigningLink(token, language)` appends `?lang=` with the document language; every
  "copy signing link" UI passes `documentMeta.language` (document list rows now include it).
- The signature disclosure links to ArcSite's terms (French: `modalites-et-conditions`).
- Fork translations (mostly French) were carried over into `packages/lib/translations/*/web.po`.

### Signing page (V1 envelopes, which API v1 creates)

- Fixed compact header with the title and a "Next field (n)" / "Finish" button
  (`document-signing-next-field.tsx`); the signing sidebar, mobile widget and reject button are gone.
- Full-width PDF, no "Page x of y" labels.
- Date fields are signed automatically when the page opens, and `completeDocumentWithToken` stamps
  them again with the completion time, so a recipient who opens the link one day and signs the next
  gets the signing date (v1.10 kept the first-open date). Until then the page shows a filled date as
  the current time (`DocumentSigningDateField` `showCurrentTime`), not the stored first-open value.
- Signature field: bottom sheet on mobile; clicking a signed field shows Change / Clear; an existing
  signature is reused for other fields; uploaded signatures are disabled; thicker drawn strokes.
- Field text shrinks to fit small fields (`use-fit-text.ts`, `packages/ui/components/field/field-fit-text.tsx`),
  and empty fields keep a 44px tap target. Fit text only transitions colour: upstream's `duration-200`
  also animated font-size, so measurements read stale sizes and always shrank to the minimum.
- Typed signatures stay on one line and shrink to fit instead of wrapping out of the field.
- Fields other recipients already filled (e.g. the customer's date when sales signs) also stay on one
  line and shrink to fit, with `px-0.5` instead of `px-2`: `FieldContent` `fitInsertedText`, turned on
  by `DocumentReadOnlyFields`. Upstream wrapped them and clipped the second line.
- The document starts right below the fixed header (spacing follows the header's real height) and
  uses slimmer side gutters on phones.
- Mobile signature sheet: drag handle, taller pad (`SignaturePad` `contentClassName`), Sign/Cancel
  pinned to the bottom above the home indicator, bigger "Clear Signature" tap target; the field hint
  says "Tap" on phones.
- The signature pad's "Type" tab uses msgid `Type Signature` (context `Type signature`), carried over
  from v1.10 where it only gave French its own "Saisir". English still shows "Type". Upstream's
  `msgctxt "Type signature"` / `msgid "Type"` now does the same job (and translates de/es/it/pl
  better), so this can go back to upstream.
- Recipients can't hide completed fields.
- Signing a field that is already filled, or after the signer or the document has finished, writes
  nothing and returns `{ applied: false }` instead of an error (`sign-field-with-token.ts`). A phone
  can show the page it kept from before the signer signed, and the page only refreshes after a
  success, so the error left signers stuck there. The first value stays; Change still replaces a
  signature. Other fields reuse a newly entered signature only once the server has saved it.

### PDF

- When sealing V1 envelopes, date fields signed with no timezone (or UTC) get a ` UTC` suffix
  (`get-date-field-text-for-pdf.ts`).
- API v1 `createDocument` sets `useLegacyFieldInsertion: true` (new `createEnvelope` option), so
  sealing uses `legacy_insertFieldInPDF`, the same code v1.10 used: values shrink to fit the field.
  Upstream's newer insertion lets them run right and clips them at the page edge, which cut the
  `UTC` off sales dates near the right margin. Migrated documents already have the flag.

### Look and feel

- Always light theme, blue primary (`216 70% 59%`), grey page background and overlays
  (`--gray-background-bg-dark`), smaller card radius on mobile.

### Build and deploy

- **Signing startup fallback.** With a CDN asset base, the Remix build produces a second React
  Router build in `apps/remix/build/origin` with the asset base unset. Deploy the entire `build`
  directory together. Only the primary client assets go to the CDN. The local server serves
  the second build's assets, including the PDF worker, and handles its manifest requests.
- The Vite signing plugin groups shared root dependencies in both builds. The main client
  merges small chunks conservatively. Only the retry build groups the signing route and
  its static dependencies together. The server reads each client's Vite manifest at build
  time so React Router can preload the requested language and PDF viewer in parallel.
- V1 keeps the signature pad available immediately. The signed-in header, V2 screen,
  verification UI and cancelled document screen load on demand. The signing screen signals
  readiness inside its Suspense boundary so rendering a spinner cannot cancel the retry.
- On the signing page, a nonce-protected inline script starts a 10-second timer before the
  client modules load. The client waits for the stylesheet, language and viewer module before
  mounting React. If mounting stalls, replace the page once with the same link plus
  `signingFallback=asset` or `signingFallback=timeout`. A second timeout offers a manual refresh.
  Once the signing screen mounts, a slow PDF or someone filling in a form cannot trigger a reload.
  Each page load can add a document view to the audit log.
- To verify on test, use a synthetic document. Block the CDN host in the browser, open the
  link and check that it navigates once, keeps the language and loads the PDF and worker from
  the signing site. Block both asset sources to check the manual refresh. With the CDN restored,
  keep an unsaved input open for over 10 seconds. On a cold V1 page, check that the current
  language and viewer have nonce-bearing module preloads and that the V2 renderer and
  verification modules are absent until needed. The `Signing asset fallback` log records
  `retry`, `ready` (React mounted) and `failed` (local startup timed out), without the signing URL.
- **Safari PDF worker.** The worker is a standalone `?url` asset. Vite copies it without
  lowering class static blocks, which Safari versions before 16.4 cannot parse. The pdfjs-dist
  patch moves the same startup check just after the class and preserves the module export.
  Apply root postinstall patches after installing dependencies, including when reusing an
  existing dependency tree. Check the worker hash in both builds after a PDF.js upgrade.
- **Signing PDF recovery.** URL-backed signing viewers fetch the PDF and the worker script
  in parallel. Each has its own 15-second idle timer and one independent retry. Progress on
  one transfer cannot mask a stall on the other. Keep the other transfer or its completed result
  while retrying. Worker retries use the same-origin hashed script. Parse only after both
  the document and the worker are ready. Start the worker only when both downloads
  have finished to avoid a dormant worker on WebKit. The wait for the PDF has no worker
  timeout and is excluded from both worker durations. A parse failure can restart once if neither resource
  has already retried. Timers pause while hidden and reset on bytes, worker readiness, page
  metadata and PDF.js drawing progress. Keep both worker copies available with a JavaScript
  MIME type. Nearby pages render
  a preview for scrolling. Signing pages upgrade to double resolution after 200 ms in view
  with a preview. Leaving the viewport cancels an unfinished upgrade. A completed upgrade
  stays available while the page is mounted at the same scale. Only visible pages
  start a render watchdog. On an error or 15 seconds without drawing progress, rebuild the
  shared worker once from the in-memory PDF. Keep the virtual list and form mounted so the
  scroll position and signing fields survive. If a page still fails, offer Retry on that page
  and continue rendering the others. A failed high-resolution pass keeps the existing preview.
  Visible pages share one automatic restart and one failure report. Manual Retry also retries
  other visible failed pages. Only a failed worker restart needs a viewer-wide Retry.
  The V1 signature pad stays open if its original page scrolls out of the virtual list.
- `POST /api/signing-pdf/:event/:stage/:reason` records `Signing PDF` with browser family/version
  and elapsed milliseconds. Initial loading events, including `downloaded` and `first-page`,
  measure from the start of the viewer load. Page recovery events measure from when the
  visible page began waiting for a render, including failures during a worker restart.
  An immediate drawing error can report 0 ms even after a long download. A manual retry
  of the entire document starts a new clock. `downloaded` means the response body arrived.
  `first-page` is sent on the first page image load, once per document load. `retry` and `failed`
  distinguish a recoverable attempt from an exhausted retry in download, parse or render.
  Render events use `render` for page one and `page` for later pages. `manual` records a Retry
  click. `recovered` means the affected page image loaded after a retry. No per-page success
  traffic is sent for normal scrolling. Events for one viewer share a random, in-memory
  `loadId` when available. Order events by `sequence` even if requests arrive out of order.
  A full manual reload gets a new ID. The server accepts older
  clients without these fields. No signing links, page numbers or recipient data are logged.
- `started/download/ok` marks each actual PDF fetch. `attempt` increments only for a fresh PDF
  request, not a worker restart. `stalled/download/timeout` records the existing visible-tab
  idle deadline before `retry` or `failed`. Count those events separately to avoid double counting.
  Download snapshots give `headersReceived`, `receivedBytes`, `totalBytes` when an uncompressed
  Content-Length is available, and `idleMs` since request start or the most recent body chunk.
  No extra requests are made per chunk.
- `timing/worker-download` and `timing/worker-init` give separate `elapsedMs` for reading
  the complete script and starting a module worker through its first message. Each phase
  reports ok, error or timeout with `workerSource` (cdn or origin). A cancelled operation
  sends no failure. These intervals can overlap the PDF transfer. Never add them to the
  first-page metric. Use sequence within a load to distinguish restarts, including page
  recovery. A retry or failure for the same phase is an outcome, not a second timing sample.
- On `timing/worker-init/error`, `workerErrorAt` distinguishes construction from a script
  error. `workerError` is an allowlisted exception type, with OpaqueError for an event
  without usable error details or UnknownError for an unclassified exception. Script line
  and column are optional. Never send raw messages, filenames or stacks. Older clients
  omit these fields. A worker that never posts a message still reports timeout.
- `lifecycle` records the stage (download, worker-download, worker-init, parse, render, page,
  ready or failed). PDF download takes precedence until the bytes arrive. It reports a switch
  to the background (`hidden`), return (`visible`), page departure (`pagehide`) or possible
  back/forward cache entry (`bfcache`). A load that begins in a hidden tab reports hidden
  immediately after started. A departure can also fire hidden. Group by load ID,
  and check later progress before classifying an interruption. Navigation, refresh and tab
  closure can all fire pagehide. Mobile termination may send nothing. Delivery is best effort.
  Keep these requests credential-free and referrer-free even on page exit.
  Check on test by stalling the PDF and the CDN worker separately, then blocking both attempts
  and restoring the network before clicking Retry. The page should stay open throughout.
- `npm run build` / `start` only build and run the remix app. `npm run build:prod` sets
  `NEXT_PUBLIC_ASSET_URL` (Vite `base`) to CloudFront and `CDN_S3_BUCKET`, and
  `apps/remix/.bin/build.sh` syncs hashed assets and the fonts to that bucket. Both variables must
  be listed in `turbo.json` `globalEnv`: turbo 2 drops undeclared variables, and without
  `CDN_S3_BUCKET` the build silently skips the upload, so prod pages load assets that aren't on the
  CDN. `build:prod` also gives Node a 4 GB heap, because `tsc` runs out of the default ~2 GB on the
  8 GB prod host.
- `npm run build:test` is the same for the test site, with its own bucket (`arc-esign-assets-test`)
  and CloudFront distribution. Use it to test CDN failures; never put these files in another site's
  directory on arc-test.
- `turbo.json` turns the cache off for `@documenso/remix#build` only. Its output isn't declared and it
  uploads to the CDN, so a cache hit reported success while the site kept the previous build. Keep the
  cache on for `@documenso/prisma#build`: `start` depends on it, and without the cache every restart
  would run `prisma generate`. A cache hit there leaves the previous Prisma client in place, so
  `build:prod` and `build:test` pass `--force`. Commits from before PR #50 don't: when rolling back
  to one of them, run `npm run build:prod -- --force`.
- No `prebuild` in `@documenso/prisma`; commitlint hook disabled; `certificate.p12` and
  `ecosystem.config.cjs` are git-ignored.
- GitHub Actions: upstream's Crowdin workflows (`translations-pull`, `translations-upload`,
  `translations-force-pull`) are deleted. They need upstream's Crowdin project and would overwrite the
  fork's own translations; the pull one also ran every two hours and failed each time. `ci.yml` and
  `codeql-analysis.yml` run on `ubuntu-24.04` instead of `ubuntu-latest`, which moved to Ubuntu 26.04
  where `npm ci` fails installing Playwright's Chromium. Drop the pin once Playwright supports 26.04.
- We removed upstream's `e2e-tests.yml` because this fork has no `warp-ubuntu-2204-x64-8x`
  runner. To run the Playwright suite in `packages/app-tests`, use an isolated local test
  environment with the services running, a seeded test database and Playwright browsers installed.
  Run this command from the repository root. It uses the example certificate and disables
  rate limits for this test run only.

  ```sh
  NEXT_PRIVATE_SIGNING_LOCAL_FILE_PATH=./example/cert.p12 DANGEROUS_BYPASS_RATE_LIMITS=true npm run ci
  ```

- `claude-review.yml` and [REVIEW.md](REVIEW.md) are ArcSite's: Claude sorts each pull request into a
  risk tier and comments on it. It needs the repository secret `CLAUDE_CODE_OAUTH_TOKEN`.
- Keep ArcSite’s Chinese [pull request template](.github/PULL_REQUEST_TEMPLATE.md) when merging
  upstream. It requires a brief summary, review focus and risks, and verification results.

## Upgrade checklist (v1.10 → v2.21)

1. Stop the app and back up the database. The `add_envelopes` migration moves documents into
   `Envelope` and drops the `Document` / `Template` tables; it can't be rolled back.
2. Record `SELECT last_value FROM "Document_id_seq";`, then run
   `packages/prisma/arcsite-upgrade/pre-v2-upgrade.sql`. Upstream's `add_organisations` migration
   only creates organisations for personal teams and teams/users with a `Subscription`; with billing
   off the "ArcSite" team has none and the migration fails on `OrganisationGroup.organisationId`
   ([upstream #1880](https://github.com/documenso/documenso/issues/1880)). The script adds a
   placeholder subscription per such team.
3. `npm run prisma:migrate-deploy`, then
   `psql -v last_document_id=<last_value> -f packages/prisma/arcsite-upgrade/post-v2-upgrade.sql`. It
   removes the placeholders and bumps `Counter` so a hard-deleted newest document's id can't be
   handed out again.
4. Runtime: Node >= 24, npm >= 11.17. Prisma 6 and React 19 come with the upgrade.
5. Env: `NEXT_PUBLIC_WEBAPP_URL` must be the exact public https origin (tRPC now checks `Origin`),
   `NEXT_PUBLIC_UPLOAD_TRANSPORT=s3`, nginx must keep sending `X-Forwarded-For` (rate limits are
   per IP: 1000/min for `/api/v1`, 100/min for `/api/trpc`).
6. Webhooks to private addresses are now blocked. Check `SELECT "webhookUrl" FROM "Webhook";`; if the
   cloudservice host resolves to a private IP from the Documenso box, add it to
   `NEXT_PRIVATE_WEBHOOK_SSRF_BYPASS_HOSTS`. Webhook calls now time out after 10s and don't follow
   redirects.
7. Rehearse on a copy of prod, then run cloudservice's flow end to end: create → upload → fields →
   send → sign (customer and sales, `?lang=fr`, iframe) → redirect → webhook → download.
