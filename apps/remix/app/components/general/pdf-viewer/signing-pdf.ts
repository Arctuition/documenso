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
      void task?.destroy().catch(() => {});
      worker?.destroy();
      port?.terminate();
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

      if (retry) {
        // The CDN may have a deployment prefix. Both Vite builds emit the same hashed worker.
        const src = new URL(workerSrc, window.location.href);
        const local =
          src.origin === location.origin ? src.href : formatPath(`/assets/${src.pathname.split('/').pop()}`);
        port = new Worker(local, { type: 'module' });
        port.onerror = () => fail('error');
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
