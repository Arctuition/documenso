import { useAnalytics } from '@documenso/lib/client-only/hooks/use-analytics';
import type { ImageLoadingState, PageRenderData } from '@documenso/lib/client-only/providers/envelope-render-provider';
import { PDF_VIEWER_PAGE_CLASSNAME } from '@documenso/lib/constants/pdf-viewer';
import { cn } from '@documenso/ui/lib/utils';
import { useToast } from '@documenso/ui/primitives/use-toast';
import { Trans, useLingui } from '@lingui/react/macro';
import pMap from 'p-map';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';
import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';

import type { ScrollTarget } from '../virtual-list/use-virtual-list';
import { useVirtualList } from '../virtual-list/use-virtual-list';
import { PdfViewerPageImage } from './pdf-viewer-page-image';
import { PdfViewerErrorState, PdfViewerLoadingState } from './pdf-viewer-states';
import { loadSigningPdf, reportSigningPdf, type SigningPages, watchPdfIdle } from './signing-pdf';
import { useScrollToPage } from './use-scroll-to-page';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

type PageMeta = {
  width: number;
  height: number;
};

type LoadingState = 'loading' | 'loaded' | 'error';

const readPages = (pdf: pdfjsLib.PDFDocumentProxy, progress?: () => void) =>
  pMap(Array.from({ length: pdf.numPages }), async (_, index) => {
    const page = await pdf.getPage(index + 1);
    progress?.();
    const { width, height } = page.getViewport({ scale: 1 });
    return { width, height };
  });

const LOW_RENDER_RESOLUTION = 1;
const HIGH_RENDER_RESOLUTION = 2;
const IDLE_RENDER_DELAY = 200;

export type PDFViewerProps = {
  className?: string;
  signing?: boolean;

  /**
   * The PDF data to render.
   *
   * If it's a URL, it will be fetched and rendered.
   *
   * If null will render an empty state.
   */
  data: Uint8Array | string | null;

  /**
   * Ref to the scrollable parent container that handles scrolling.
   *
   * This must point to an element with `overflow-y: auto` or `overflow-y: scroll`
   * that is an ancestor of this component, or `'window'` to use the browser
   * window as the scroll container.
   */
  scrollParentRef: ScrollTarget;

  onDocumentLoad?: () => void;

  /**
   * Additional component to render next to the image, such as a Konva canvas
   * for rendering fields.
   */
  customPageRenderer?: React.FunctionComponent<{ pageData: PageRenderData }>;
} & React.HTMLAttributes<HTMLDivElement>;

export default function PDFViewer({
  className,
  signing = false,
  data,
  scrollParentRef,
  onDocumentLoad,
  customPageRenderer,
  ...props
}: PDFViewerProps) {
  const { t } = useLingui();
  const { toast } = useToast();
  const analytics = useAnalytics();

  const $el = useRef<HTMLDivElement>(null);

  const [reload, setReload] = useState(0);
  const [signingPages, setSigningPages] = useState<SigningPages>();
  const [loadingState, setLoadingState] = useState<LoadingState>('loading');

  const pdfRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);

  const [pages, setPages] = useState<PageMeta[]>([]);

  useEffect(() => {
    if (!data) {
      return;
    }

    if (signing && typeof data === 'string') {
      setLoadingState('loading');
      setPages([]);
      const stop = loadSigningPdf(
        data,
        async (pdf, progress) => ({ pdf, pages: await readPages(pdf, progress) }),
        (result) => {
          pdfRef.current = result.pdf;
          setPages(result.pages);
          setLoadingState('loaded');
        },
        setSigningPages,
        () => setLoadingState('error'),
      );

      return () => {
        stop();
        pdfRef.current = null;
      };
    }

    let isCancelled = false;

    const fetchMetadata = async () => {
      try {
        setLoadingState('loading');
        setPages([]);

        if (isCancelled) {
          return;
        }

        let result: Uint8Array | null = typeof data === 'string' ? null : new Uint8Array(data);

        if (typeof data === 'string') {
          const response = await fetch(data);

          if (!response.ok) {
            throw new Error(`Failed to fetch PDF data: ${response.status}`);
          }

          result = new Uint8Array(await response.arrayBuffer());
        }

        if (isCancelled) {
          return;
        }

        const loadedPdf = await pdfjsLib.getDocument({ data: result!, cMapUrl: '/static/cmaps/' }).promise;

        if (isCancelled) {
          await loadedPdf.destroy();
          return;
        }

        // Destroy previous PDF if it exists
        if (pdfRef.current) {
          await pdfRef.current.destroy();
        }

        // eslint-disable-next-line require-atomic-updates
        pdfRef.current = loadedPdf;

        const pages = await readPages(loadedPdf);

        if (isCancelled) {
          return;
        }

        setPages(pages);

        setLoadingState('loaded');
      } catch (err) {
        if (isCancelled) {
          return;
        }

        console.error(err);
        setLoadingState('error');

        analytics.captureException(err, {
          source: 'pdf_viewer',
          location: 'pdf_load',
        });

        toast({
          title: t`Error`,
          description: t`An error occurred while loading the document.`,
          variant: 'destructive',
        });
      }
    };

    void fetchMetadata();

    return () => {
      isCancelled = true;

      if (pdfRef.current) {
        void pdfRef.current.destroy();
        pdfRef.current = null;
      }
    };
  }, [data, signing, reload]);

  // Notify when document is loaded
  useEffect(() => {
    if (loadingState === 'loaded' && onDocumentLoad) {
      onDocumentLoad();
    }
  }, [loadingState, onDocumentLoad]);

  const retryDocument = () => {
    reportSigningPdf('manual', 'download', 'ok', performance.now());
    setReload((n) => n + 1);
  };

  const isLoading = loadingState === 'loading';
  const hasError = loadingState === 'error';

  if (!data) {
    return (
      <div ref={$el} className={cn('h-full w-full', className)} {...props}>
        <p className="py-32 text-center text-muted-foreground text-sm">
          <Trans>No document found</Trans>
        </p>
      </div>
    );
  }

  return (
    <div ref={$el} className={cn('h-full w-full', className)} {...props}>
      {/* Loading State */}
      {isLoading && <PdfViewerLoadingState />}

      {/* Error State */}
      {hasError && <PdfViewerErrorState onRetry={signing ? retryDocument : undefined} />}

      {/* Loaded State */}
      {loadingState === 'loaded' && pages.length > 0 && pdfRef.current && (
        <VirtualizedPageList
          recovery={signing && typeof data === 'string' ? signingPages : undefined}
          scrollParentRef={scrollParentRef}
          constraintRef={$el}
          numPages={pages.length}
          pages={pages}
          pdf={pdfRef.current}
          customPageRenderer={customPageRenderer}
        />
      )}
    </div>
  );
}

type VirtualizedPageListProps = {
  recovery?: SigningPages;
  scrollParentRef: ScrollTarget;
  constraintRef: React.RefObject<HTMLDivElement | null>;
  pages: PageMeta[];
  numPages: number;
  pdf: pdfjsLib.PDFDocumentProxy;
  customPageRenderer?: React.FunctionComponent<{ pageData: PageRenderData }>;
};

const VirtualizedPageList = ({
  recovery,
  scrollParentRef,
  constraintRef,
  pages,
  numPages,
  pdf,
  customPageRenderer,
}: VirtualizedPageListProps) => {
  const contentRef = useRef<HTMLDivElement>(null);

  const { virtualItems, totalSize, constraintWidth, scrollToItem } = useVirtualList({
    scrollRef: scrollParentRef,
    constraintRef,
    contentRef,
    itemCount: numPages,
    itemSize: (index, width) => {
      const pageMeta = pages[index];

      // Calculate height based on aspect ratio and available width
      const aspectRatio = pageMeta.height / pageMeta.width;
      const scaledHeight = width * aspectRatio;

      // ArcSite: no page number text, just a 4px gap between pages.
      // Add additional 2px for the top and bottom borders.
      return scaledHeight + 4 + 2;
    },
    overscan: 5,
  });

  useScrollToPage(contentRef, scrollToItem);

  return (
    <div
      ref={contentRef}
      // Note: This is actually used.
      data-pdf-content=""
      data-page-count={numPages}
      style={{
        height: `${totalSize}px`,
        width: '100%',
        position: 'relative',
      }}
    >
      {recovery?.status === 'failed' && <PdfViewerErrorState inline onRetry={() => recovery.retry()} />}
      {virtualItems.map((virtualItem) => {
        const index = virtualItem.index;
        const pageMeta = pages[index];
        const pageNumber = index + 1;

        // Calculate scale based on constraint width
        const scale = constraintWidth / pageMeta.width;

        const scaledWidth = Math.floor(pageMeta.width * scale);
        const scaledHeight = Math.floor(pageMeta.height * scale);

        return (
          <div
            key={virtualItem.key}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: constraintWidth,
              height: `${virtualItem.size}px`,
              transform: `translateY(${virtualItem.start}px)`,
            }}
          >
            <PdfViewerPage
              recovery={recovery}
              unscaledWidth={pageMeta.width}
              unscaledHeight={pageMeta.height}
              scaledWidth={scaledWidth}
              scaledHeight={scaledHeight}
              pageNumber={pageNumber}
              pdf={pdf}
              scale={scale}
              customPageRenderer={customPageRenderer}
            />
          </div>
        );
      })}
    </div>
  );
};

type PdfViewerPageProps = {
  recovery?: SigningPages;
  pageNumber: number;
  pdf: pdfjsLib.PDFDocumentProxy;
  unscaledWidth: number;
  unscaledHeight: number;
  scaledWidth: number;
  scaledHeight: number;
  scale: number;
  customPageRenderer?: React.FunctionComponent<{ pageData: PageRenderData }>;
};

const PdfViewerPage = ({
  recovery,
  pageNumber,
  pdf,
  unscaledWidth,
  unscaledHeight,
  scaledWidth,
  scaledHeight,
  scale,
  customPageRenderer: CustomPageRenderer,
}: PdfViewerPageProps) => {
  const { imageProps, imageLoadingState, pageRef } = usePdfPageImage({
    recovery,
    pageNumber,
    pdf,
    unscaledWidth,
    unscaledHeight,
    scaledWidth,
    scaledHeight,
    scale,
  });

  return (
    <div
      ref={pageRef}
      className="relative w-full rounded border border-border"
      style={{ width: scaledWidth, height: scaledHeight }}
    >
      {CustomPageRenderer && imageLoadingState === 'loaded' && (
        <CustomPageRenderer
          pageData={{
            scale,
            pageIndex: pageNumber - 1,
            pageNumber,
            pageWidth: unscaledWidth,
            pageHeight: unscaledHeight,
            imageLoadingState,
          }}
        />
      )}

      {recovery?.status === 'watching' && recovery.failedPages.has(pageNumber) ? (
        <PdfViewerErrorState inline pageOnly onRetry={() => recovery.retry(pageNumber)} />
      ) : (
        (recovery?.status !== 'failed' || imageLoadingState === 'loaded') && (
          <PdfViewerPageImage imageLoadingState={imageLoadingState} imageProps={imageProps} />
        )
      )}
    </div>
  );
};

/**
 * Manages rendering a page from a pdf.
 */
const usePdfPageImage = ({ recovery, pageNumber, pdf, scale, scaledWidth, scaledHeight }: PdfViewerPageProps) => {
  const analytics = useAnalytics();

  const pageRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [imageLoadingState, setImageLoadingState] = useState<ImageLoadingState>('loading');
  const signing = !!recovery;
  const paused = signing && (recovery.status !== 'watching' || recovery.failedPages.has(pageNumber));
  const rendered = recovery?.rendered;
  const stalled = recovery?.stalled;
  const visibility = recovery?.visibility;

  useEffect(() => {
    const page = pageRef.current;
    if (!visibility || !page) {
      return;
    }
    // Edge contact can already be intersecting at zero area. Watch the first positive overlap too.
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        const shown = entry.isIntersecting && entry.intersectionRatio > 0;
        visibility(pageNumber, shown);
        setVisible(shown);
      },
      { threshold: [0, Number.EPSILON] },
    );
    observer.observe(page);
    return () => {
      observer.disconnect();
      visibility(pageNumber, false);
    };
  }, [visibility, pageNumber]);

  const [imageUrl, setImageUrl] = useState('');
  const lastLoadedImage = useRef('');
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const renderProgress = useRef<(() => void) | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const renderedResolutionRef = useRef<number | null>(null);
  const renderedPageNumberRef = useRef<number | null>(null);
  const renderedPdfRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);

  useEffect(() => {
    let isCancelled = false;

    if (paused) {
      // Never remount an undecodable image while waiting for a fresh render.
      setImageUrl(lastLoadedImage.current);
      setImageLoadingState(lastLoadedImage.current ? 'loaded' : 'loading');
      return;
    }

    const cancelRenderTask = () => {
      if (!renderTaskRef.current) {
        return;
      }

      renderTaskRef.current.cancel();
      renderTaskRef.current = null;
    };

    const hasMatchingRenderedImage = (resolution: number) => {
      return (
        renderedPdfRef.current === pdf &&
        renderedPageNumberRef.current === pageNumber &&
        renderedResolutionRef.current === resolution
      );
    };

    const setRenderedImageMeta = (resolution: number) => {
      renderedPdfRef.current = pdf;
      renderedPageNumberRef.current = pageNumber;
      renderedResolutionRef.current = resolution;
    };

    const renderAtResolution = async (resolution: number) => {
      let currentTask: pdfjsLib.RenderTask | null = null;

      try {
        if (isCancelled) {
          return;
        }

        if (hasMatchingRenderedImage(resolution)) {
          return;
        }

        cancelRenderTask();

        const page = await pdf.getPage(pageNumber);

        if (isCancelled) {
          return;
        }

        const renderScale = scale * resolution;
        const viewport = page.getViewport({ scale: renderScale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);

        const context = canvas.getContext('2d');

        if (!context) {
          throw new Error('Failed to get canvas context');
        }

        currentTask = page.render({
          canvasContext: context,
          viewport,
          canvas,
        });
        renderTaskRef.current = currentTask;
        if (signing) {
          currentTask.onContinue = (resume: () => void) => {
            renderProgress.current?.();
            resume();
          };
        }

        await currentTask.promise;

        if (isCancelled || renderTaskRef.current !== currentTask) {
          return;
        }

        setRenderedImageMeta(resolution);

        setImageUrl(canvas.toDataURL('image/jpeg'));
      } catch (err) {
        if (err instanceof Error && err.name === 'RenderingCancelledException') {
          return;
        }

        if (!isCancelled) {
          console.error(err);

          analytics.captureException(err, {
            source: 'pdf_viewer',
            location: 'pdf_page_render',
          });

          // A failed higher-resolution pass must not remove the existing image or its fields.
          if (!signing || !lastLoadedImage.current) {
            setImageLoadingState('error');
          }
        }
      } finally {
        if (renderTaskRef.current === currentTask) {
          renderTaskRef.current = null;
        }
      }
    };

    void renderAtResolution(LOW_RENDER_RESOLUTION);

    idleTimerRef.current = setTimeout(() => {
      void renderAtResolution(HIGH_RENDER_RESOLUTION);
    }, IDLE_RENDER_DELAY);

    return () => {
      isCancelled = true;

      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }

      cancelRenderTask();
    };
  }, [pdf, pageNumber, scale, paused, signing]);

  useEffect(() => {
    if (paused || !rendered || !stalled) {
      return;
    }
    if (imageLoadingState === 'loaded') {
      rendered(pageNumber);
      return;
    }
    if (!visible) {
      return;
    }
    const since = performance.now();
    if (imageLoadingState === 'error') {
      stalled(pageNumber, 'error', since);
      return;
    }
    const idle = watchPdfIdle(() => stalled(pageNumber, 'timeout', since));
    renderProgress.current = idle.progress;
    return () => {
      renderProgress.current = null;
      idle.stop();
    };
  }, [paused, rendered, stalled, imageLoadingState, visible, pageNumber]);

  const imageProps = useMemo(
    (): React.ImgHTMLAttributes<HTMLImageElement> & Record<string, unknown> & { alt: '' } => ({
      className: PDF_VIEWER_PAGE_CLASSNAME,
      width: Math.floor(scaledWidth),
      height: Math.floor(scaledHeight),
      alt: '',
      onLoad: () => {
        lastLoadedImage.current = imageUrl;
        setImageLoadingState('loaded');
      },
      onError: () => {
        if (signing && lastLoadedImage.current && lastLoadedImage.current !== imageUrl) {
          setImageUrl(lastLoadedImage.current);
          return;
        }
        lastLoadedImage.current = '';
        setImageLoadingState('error');
      },
      src: imageUrl,
      'data-page-number': pageNumber,
      draggable: false,
    }),
    [scaledWidth, scaledHeight, imageUrl, pageNumber, signing],
  );

  return {
    pageRef,
    imageProps,
    imageLoadingState,
  };
};
