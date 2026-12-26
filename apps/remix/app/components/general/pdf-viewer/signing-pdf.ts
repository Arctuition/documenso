import { formatPath } from '@documenso/lib/constants/app';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerSrc from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';

type Stage = 'download' | 'parse' | 'render';
type Reason = 'error' | 'timeout';
type Event = 'downloaded' | 'first-page' | 'retry' | 'failed' | 'manual';

export const PDF_IDLE_TIMEOUT = 15_000;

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
const download = async (url: string, signal: AbortSignal, progress: () => void, retry: boolean) => {
  const response = await fetch(url, { signal, cache: retry ? 'reload' : 'default' });

  if (!response.ok) {
    throw new Error(`Failed to fetch PDF data: ${response.status}`);
  }

  if (!response.body) {
    return response.blob();
  }

  const reader = response.body.getReader();
  const parts: BlobPart[] = [];

  while (true) {
    const chunk = await reader.read();
    if (chunk.done) {
      return new Blob(parts);
    }

    progress();
    parts.push(chunk.value);
  }
};

// Keep a failed CDN import out of PDF.js's shared fake-worker cache. A Worker entry
// must be same-origin, so use the same module wrapper as PDF.js for the CDN.
const startWorker = (retry: boolean, signal: AbortSignal) => {
  const src = new URL(workerSrc, window.location.href);
  if (src.origin === location.origin) {
    return new Worker(src, { type: 'module' });
  }

  if (retry) {
    // The CDN can have a deployment prefix. Both builds emit the same hashed worker.
    const local = formatPath(`/assets/${src.pathname.split('/').pop()}`);
    return new Worker(local, { type: 'module' });
  }

  const wrapper = new Blob([`await import(${JSON.stringify(src.href)});`], { type: 'text/javascript' });
  const url = URL.createObjectURL(wrapper);
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
  return new Worker(url, { type: 'module' });
};

export const loadSigningPdf = <T>(
  url: string,
  read: (pdf: pdfjs.PDFDocumentProxy) => Promise<T>,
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
    let timer: ReturnType<typeof setTimeout>;
    let task: pdfjs.PDFDocumentLoadingTask | undefined;
    let port: Worker | undefined;
    let worker: pdfjs.PDFWorker | undefined;
    let loaded = false;

    const cleanup = () => {
      if (signal.aborted) {
        return;
      }
      clearTimeout(timer);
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

    const progress = () => {
      clearTimeout(timer);
      if (!signal.aborted) {
        timer = setTimeout(() => fail('timeout'), PDF_IDLE_TIMEOUT);
      }
    };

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
        port = startWorker(retry, signal);
        port.onerror = (event) => {
          event.preventDefault();
          fail('error');
        };
        // A supplied port skips PDF.js's handshake. The CDN wrapper can receive
        // messages before its dynamic import installs the document handler.
        const activePort = port;
        await new Promise<void>((resolve) => {
          activePort.addEventListener('message', () => resolve(), { once: true, signal });
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        if (signal.aborted) {
          return;
        }
        worker = pdfjs.PDFWorker.create({ port });
      }

      task = pdfjs.getDocument({ data, worker, cMapUrl: '/static/cmaps/' });
      const pdf = await task.promise;
      if (signal.aborted) {
        return;
      }

      const result = await read(pdf);
      if (!signal.aborted) {
        loaded = true;
        if (port) {
          port.onerror = null;
        }
        clearTimeout(timer);
        file = undefined;
        onLoaded(result, started);
      }
    };

    progress();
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
