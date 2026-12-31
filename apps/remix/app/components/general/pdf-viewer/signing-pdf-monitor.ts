import { formatPath } from '@documenso/lib/constants/app';

export type WorkerStage = 'worker-download' | 'worker-init';
type Stage = WorkerStage | 'download' | 'parse' | 'render' | 'page' | 'ready' | 'failed';
type Event =
  | 'timing'
  | 'started'
  | 'stalled'
  | 'lifecycle'
  | 'downloaded'
  | 'first-page'
  | 'retry'
  | 'failed'
  | 'manual'
  | 'recovered';
type Reason = 'ok' | 'timeout' | 'error' | 'hidden' | 'visible' | 'pagehide' | 'bfcache';

export const monitorSigningPdf = (started: number, currentStage: () => Stage) => {
  // One viewer load, including automatic retries. Never derive this from the signing URL.
  const loadId = globalThis.crypto?.randomUUID?.();
  let attempt = 0;
  let sequence = 0;
  let lastProgress = started;
  let headersReceived = false;
  let receivedBytes = 0;
  let totalBytes: number | undefined;

  const report = (event: Event, stage: Stage, reason: Reason, since = started, workerSource?: 'cdn' | 'origin') => {
    const now = performance.now();
    const headers: Record<string, string> = {
      'X-Pdf-Elapsed-Ms': String(Math.round(now - since)),
      'X-Pdf-Attempt': String(attempt),
      'X-Pdf-Sequence': String(++sequence),
    };

    if (workerSource) {
      headers['X-Pdf-Worker-Source'] = workerSource;
    }

    if (loadId) {
      headers['X-Pdf-Load-Id'] = loadId;
    }

    if (stage === 'download' && event !== 'manual') {
      headers['X-Pdf-Received-Bytes'] = String(receivedBytes);
      headers['X-Pdf-Idle-Ms'] = String(Math.round(now - lastProgress));
      headers['X-Pdf-Headers-Received'] = headersReceived ? '1' : '0';
      if (totalBytes !== undefined) {
        headers['X-Pdf-Total-Bytes'] = String(totalBytes);
      }
    }

    void fetch(formatPath(`/api/signing-pdf/${event}/${stage}/${reason}`), {
      method: 'POST',
      headers,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
    }).catch(() => {});
  };

  const startDownload = () => {
    attempt++;
    receivedBytes = 0;
    totalBytes = undefined;
    headersReceived = false;
    lastProgress = performance.now();
    report('started', 'download', 'ok');
    // A background tab may already have fired pageshow before the viewer mounted.
    visibilityChanged();
  };

  const onHeaders = (headers: Headers) => {
    headersReceived = true;
    const length = Number(headers.get('content-length'));
    // Fetch exposes decoded chunks, but Content-Length may describe the compressed response.
    if ((headers.get('content-encoding') ?? 'identity') === 'identity' && Number.isSafeInteger(length) && length > 0) {
      totalBytes = length;
    }
  };

  const onBytes = (size: number) => {
    if (size > 0) {
      receivedBytes += size;
      lastProgress = performance.now();
    }
  };

  let away = false;
  const visibilityChanged = () => {
    const hidden = document.visibilityState === 'hidden';
    if (away !== hidden) {
      away = hidden;
      report('lifecycle', currentStage(), hidden ? 'hidden' : 'visible');
    }
  };

  const pageHidden = (event: PageTransitionEvent) => {
    // A tab switch can fire visibilitychange without leaving the document.
    away = true;
    report('lifecycle', currentStage(), event.persisted ? 'bfcache' : 'pagehide');
  };

  document.addEventListener('visibilitychange', visibilityChanged);
  window.addEventListener('pagehide', pageHidden);
  window.addEventListener('pageshow', visibilityChanged);

  const stop = () => {
    document.removeEventListener('visibilitychange', visibilityChanged);
    window.removeEventListener('pagehide', pageHidden);
    window.removeEventListener('pageshow', visibilityChanged);
  };

  return { report, startDownload, onHeaders, onBytes, stop };
};
