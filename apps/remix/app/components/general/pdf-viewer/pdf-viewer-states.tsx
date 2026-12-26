import { cn } from '@documenso/ui/lib/utils';
import { Button } from '@documenso/ui/primitives/button';
import { Spinner } from '@documenso/ui/primitives/spinner';
import { Trans } from '@lingui/react/macro';

export const PdfViewerLoadingState = () => {
  return (
    <div className="flex h-[80vh] max-h-[60rem] w-full flex-col items-center justify-center overflow-hidden opacity-50">
      <Spinner />
    </div>
  );
};

export const PdfViewerErrorState = ({
  onRetry,
  inline = false,
  pageOnly = false,
}: {
  onRetry?: () => void;
  inline?: boolean;
  pageOnly?: boolean;
}) => {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center',
        inline
          ? 'sticky top-[35vh] z-40 mx-auto w-fit rounded-lg border bg-background p-4 shadow-sm'
          : 'h-[80vh] max-h-[60rem] bg-white/50 dark:bg-background',
      )}
    >
      <div className="text-center text-muted-foreground">
        <p>
          {pageOnly ? (
            <Trans>Error loading page</Trans>
          ) : (
            <Trans>Something went wrong while loading the document.</Trans>
          )}
        </p>
        <p className="mt-1 text-sm">
          <Trans>Please try again or contact our support.</Trans>
        </p>
        {onRetry && (
          <Button type="button" className="mt-4" variant="outline" onClick={onRetry}>
            <Trans>Retry</Trans>
          </Button>
        )}
      </div>
    </div>
  );
};
