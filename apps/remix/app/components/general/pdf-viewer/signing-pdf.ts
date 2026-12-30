import { formatPath } from '@documenso/lib/constants/app';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerSrc from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';

import { monitorSigningPdf } from './signing-pdf-monitor';

type Reason = 'error' | 'timeout';

const PDF_IDLE_TIMEOUT = 15_000;

// Browsers can suspend PDF.js animation frames and workers while a tab is hidden.
export const watchPdfIdle = (onTimeout: () => void) => {
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;

  const progress = () => {
    clearTimeout(timer);
    if (!stopped && document.visibilityState === 'visible') {
      timer = setTimeout(onTimeout, PDF_IDLE_TIMEOUT);
    }
  };

  document.addEventListener('visibilitychange', progress);
  progress();
  return {
    progress,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', progress);
    },
  };
};

// Reset the deadline on progress. A large contract can take much longer than 15s to download.
const download = async (
  url: string,
  signal: AbortSignal,
  progress: () => void,
  retry: boolean,
  source: 'worker' | ReturnType<typeof monitorSigningPdf>,
) => {
  if (source !== 'worker') {
    source.startDownload();
  }

  const response = await fetch(url, {
    signal,
    cache: retry ? 'reload' : 'default',
    redirect: source === 'worker' ? 'error' : 'follow',
  });

  if (source !== 'worker' && !signal.aborted) {
    source.onHeaders(response.headers);
  }

  if (!response.ok) {
    throw new Error(`Failed to fetch PDF data: ${response.status}`);
  }

  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (source === 'worker' && type !== 'application/javascript' && type !== 'text/javascript') {
    throw new Error('Unexpected PDF worker content type');
  }

  if (!response.body) {
    const blob = await response.blob();
    if (source !== 'worker' && !signal.aborted) {
      source.onBytes(blob.size);
    }
    return blob;
  }

  const reader = response.body.getReader();
  const parts: BlobPart[] = [];

  while (true) {
    const chunk = await reader.read();
    if (chunk.done) {
      return new Blob(parts, { type });
    }

    if (signal.aborted) {
      throw signal.reason;
    }
    if (source !== 'worker') {
      source.onBytes(chunk.value.byteLength);
    }
    progress();
    parts.push(chunk.value);
  }
};

// Read the worker as a stream too. An opaque module import hides transfer progress.
const startWorker = async (retry: boolean, signal: AbortSignal, progress: () => void) => {
  const src = new URL(workerSrc, window.location.href);
  // Both builds emit the same hashed filename, but the CDN may use a deployment prefix.
  const path =
    retry && src.origin !== location.origin ? formatPath(`/assets/${src.pathname.split('/').pop()}`) : src.href;
  const script = await download(path, signal, progress, retry, 'worker');
  if (signal.aborted) {
    return;
  }
  progress();
  const url = URL.createObjectURL(script);
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
  return new Worker(url, { type: 'module' });
};

export type SigningPages = {
  status: 'watching' | 'restarting' | 'failed';
  visibility: (page: number, visible: boolean, drawn?: boolean) => void;
  rendered: (page: number) => void;
  stalled: (page: number, reason: Reason, since: number) => void;
  failedPages: ReadonlySet<number>;
  retry: (page?: number) => void;
};

export const loadSigningPdf = <T>(
  url: string,
  read: (pdf: pdfjs.PDFDocumentProxy, progress: () => void) => Promise<T>,
  onLoaded: (result: T) => void,
  onPages: (pages: SigningPages) => void,
  onError: () => void,
) => {
  const started = performance.now();
  let file: Blob | undefined;
  let dispose: (restarting?: boolean) => void;
  const visiblePages = new Set<number>();
  const waitingPages = new Set<number>();
  const failedPages = new Map<number, number>();
  let restartedPages = new Set<number>();
  let failureReported = false;
  let firstPageShown = false;
  let pending: { page: number; since: number } | undefined;
  let status: SigningPages['status'] = 'watching';

  let stage: 'download' | 'parse' | 'loaded' | 'failed' = 'download';
  const monitor = monitorSigningPdf(started, () => {
    if (stage !== 'loaded') {
      return stage;
    }
    if (waitingPages.has(1)) {
      return 'render';
    }
    if (waitingPages.size) {
      return 'page';
    }
    if (Array.from(visiblePages).some((page) => failedPages.has(page))) {
      return 'failed';
    }
    return firstPageShown ? 'ready' : 'render';
  });

  // A single document worker serves all pages. Concurrent stalls must share one restart.
  const visibility = (page: number, visible: boolean, drawn = false) => {
    if (visible) {
      visiblePages.add(page);
      if (!drawn && !failedPages.has(page)) {
        waitingPages.add(page);
      }
    } else {
      visiblePages.delete(page);
      waitingPages.delete(page);
      restartedPages.delete(page);
    }
  };

  const publish = (next: SigningPages['status']) => {
    status = next;
    onPages({ status, visibility, rendered, stalled, retry, failedPages: new Set(failedPages.keys()) });
  };

  const rendered = (page: number) => {
    if (status !== 'watching') {
      return;
    }
    restartedPages.delete(page);
    waitingPages.delete(page);
    if (page === 1 && !firstPageShown) {
      firstPageShown = true;
      monitor.report('first-page', 'render', 'ok', started);
    }
    if (pending?.page === page) {
      monitor.report('recovered', page === 1 ? 'render' : 'page', 'ok', pending.since);
      pending = undefined;
    }
  };

  const restart = () => {
    // Siblings in the same viewport get the same recovery attempt, even if one finishes first.
    restartedPages = new Set(visiblePages);
    failureReported = false;
    publish('restarting');
    dispose(true);
    attempt(true);
  };

  const stalled = (page: number, reason: Reason, since: number) => {
    if (status !== 'watching' || !visiblePages.has(page) || failedPages.has(page)) {
      return;
    }
    const stage = page === 1 ? 'render' : 'page';
    if (pending?.page === page || restartedPages.has(page)) {
      // The worker restarted successfully. Only the page that still cannot draw needs Retry.
      const pageStarted = pending?.page === page ? pending.since : since;
      failedPages.set(page, pageStarted);
      waitingPages.delete(page);
      if (pending?.page === page) {
        pending = undefined;
      }
      if (!failureReported) {
        monitor.report('failed', stage, reason, pageStarted);
        failureReported = true;
      }
      publish('watching');
      return;
    }

    pending = { page, since };
    monitor.report('retry', stage, reason, since);
    restart();
  };

  const retry = (page?: number) => {
    if (page !== undefined) {
      const since = failedPages.get(page);
      if (status !== 'watching' || since === undefined) {
        return;
      }
      failedPages.delete(page);
      pending = { page, since };
    } else if (status !== 'failed') {
      return;
    }

    if (pending) {
      for (const visible of visiblePages) {
        if (failedPages.has(visible) || visible === pending.page) {
          waitingPages.add(visible);
        }
        failedPages.delete(visible);
      }
      monitor.report('manual', pending.page === 1 ? 'render' : 'page', 'ok', pending.since);
      restart();
    }
  };

  const attempt = (retry: boolean) => {
    const controller = new AbortController();
    const { signal } = controller;
    stage = file ? 'parse' : 'download';
    let task: pdfjs.PDFDocumentLoadingTask | undefined;
    let port: Worker | undefined;
    let worker: pdfjs.PDFWorker | undefined;
    let loaded = false;

    const cleanup = (restarting = false) => {
      if (signal.aborted) {
        return;
      }
      stop();
      controller.abort();
      const closeWorker = () => {
        worker?.destroy();
        port?.terminate();
      };
      const destroyed = task?.destroy().catch(() => {});
      // A dead worker cannot acknowledge the PDF.js destroy message.
      if (!restarting && loaded && destroyed) {
        void destroyed.then(closeWorker);
      } else {
        closeWorker();
      }
    };

    dispose = cleanup;

    const fail = (reason: Reason) => {
      if (signal.aborted || loaded) {
        return;
      }

      if (stage === 'download' && reason === 'timeout') {
        monitor.report('stalled', 'download', 'timeout');
      }
      cleanup();
      monitor.report(
        retry ? 'failed' : 'retry',
        stage === 'download' ? 'download' : 'parse',
        reason,
        pending?.since ?? started,
      );
      stage = 'failed';

      if (pending) {
        publish('failed');
      } else if (retry) {
        file = undefined;
        onError();
      } else {
        attempt(true);
      }
    };

    const { progress, stop } = watchPdfIdle(() => fail('timeout'));

    const load = async () => {
      if (!file) {
        const blob = await download(url, signal, progress, retry, monitor);
        if (signal.aborted) {
          return;
        }
        file = blob;
        monitor.report('downloaded', 'download', 'ok');
      }

      stage = 'parse';
      progress();

      // PDF.js transfers the buffer to its worker. Keep the Blob until parsing succeeds.
      const data = await file.arrayBuffer();
      if (signal.aborted) {
        return;
      }

      if (typeof Worker !== 'undefined') {
        port = await startWorker(retry, signal, progress);
        if (!port || signal.aborted) {
          port?.terminate();
          return;
        }
        port.onerror = (event) => {
          event.preventDefault();
          fail('error');
        };
        // A supplied port skips PDF.js's handshake. Wait for the worker to install its handler.
        const activePort = port;
        await new Promise<void>((resolve) => {
          activePort.addEventListener('message', () => resolve(), { once: true, signal });
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        if (signal.aborted) {
          return;
        }
        progress();
        worker = pdfjs.PDFWorker.create({ port });
      }

      task = pdfjs.getDocument({ data, worker, cMapUrl: '/static/cmaps/' });
      const pdf = await task.promise;
      if (signal.aborted) {
        return;
      }

      progress();
      const result = await read(pdf, progress);
      if (!signal.aborted) {
        loaded = true;
        stage = 'loaded';
        if (port) {
          port.onerror = null;
        }
        stop();
        // Keep the original bytes for page recovery without fetching another document.
        onLoaded(result);
        publish('watching');
      }
    };

    void load().catch((error) => {
      if (!signal.aborted && error instanceof pdfjs.InvalidPDFException) {
        file = undefined;
      }
      fail('error');
    });
  };

  attempt(false);
  return {
    reportManualRetry: () => monitor.report('manual', 'download', 'ok', performance.now()),
    stop: () => {
      monitor.stop();
      file = undefined;
      dispose();
    },
  };
};
