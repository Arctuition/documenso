import { formatPath } from '@documenso/lib/constants/app';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerSrc from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';

type Stage = 'download' | 'parse' | 'render';
type Reason = 'error' | 'timeout';
type Event = 'downloaded' | 'first-page' | 'retry' | 'failed' | 'manual';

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

export const reportSigningPdf = (event: Event, stage: Stage, reason: Reason | 'ok', started: number) => {
  void fetch(formatPath(`/api/signing-pdf/${event}/${stage}/${reason}`), {
    method: 'POST',
    headers: { 'X-Pdf-Elapsed-Ms': String(Math.round(performance.now() - started)) },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    keepalive: true,
  }).catch(() => {});
};

// Reset the deadline on progress. A large contract can take much longer than 15s to download.
const download = async (url: string, signal: AbortSignal, progress: () => void, retry: boolean, script = false) => {
  const response = await fetch(url, {
    signal,
    cache: retry ? 'reload' : 'default',
    redirect: script ? 'error' : 'follow',
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch PDF data: ${response.status}`);
  }

  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (script && type !== 'application/javascript' && type !== 'text/javascript') {
    throw new Error('Unexpected PDF worker content type');
  }

  if (!response.body) {
    return response.blob();
  }

  const reader = response.body.getReader();
  const parts: BlobPart[] = [];

  while (true) {
    const chunk = await reader.read();
    if (chunk.done) {
      return new Blob(parts, { type });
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
  const script = await download(path, signal, progress, retry, true);
  if (signal.aborted) {
    return;
  }
  progress();
  const url = URL.createObjectURL(script);
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
  return new Worker(url, { type: 'module' });
};

export const loadSigningPdf = <T>(
  url: string,
  read: (pdf: pdfjs.PDFDocumentProxy, progress: () => void) => Promise<T>,
  onLoaded: (result: T, started: number) => void,
  onError: () => void,
) => {
  const started = performance.now();
  let file: Blob | undefined;
  let dispose: () => void;

  const attempt = (retry: boolean) => {
    const controller = new AbortController();
    const { signal } = controller;
    let stage: Stage = 'download';
    let task: pdfjs.PDFDocumentLoadingTask | undefined;
    let port: Worker | undefined;
    let worker: pdfjs.PDFWorker | undefined;
    let loaded = false;

    const cleanup = () => {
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
      if (loaded && destroyed) {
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

      cleanup();
      reportSigningPdf(retry ? 'failed' : 'retry', stage, reason, started);

      if (retry) {
        file = undefined;
        onError();
      } else {
        attempt(true);
      }
    };

    const { progress, stop } = watchPdfIdle(() => fail('timeout'));

    const load = async () => {
      if (!file) {
        const blob = await download(url, signal, progress, retry);
        if (signal.aborted) {
          return;
        }
        file = blob;
        reportSigningPdf('downloaded', stage, 'ok', started);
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
        if (port) {
          port.onerror = null;
        }
        stop();
        file = undefined;
        onLoaded(result, started);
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
  return () => dispose();
};
