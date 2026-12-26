import signingCelebration from '@documenso/assets/images/signing-celebration.png';
import { useOptionalSession } from '@documenso/lib/client-only/providers/session';
import { SigningCard3D, type SigningCardProps } from '@documenso/ui/components/signing-card';
import { Trans } from '@lingui/react/macro';
import { Clock8 } from 'lucide-react';
import { Link } from 'react-router';

type SigningCancelledProps = Pick<SigningCardProps, 'name' | 'signature'> & { title: string };

export const SigningCancelled = (props: SigningCancelledProps) => {
  const { sessionData } = useOptionalSession();
  const user = sessionData?.user;

  return (
    <div className="-mx-4 flex max-w-[100vw] flex-col items-center overflow-x-hidden px-4 pt-16 md:-mx-8 md:px-8 lg:pt-16 xl:pt-24">
      <SigningCard3D name={props.name} signature={props.signature} signingCelebrationImage={signingCelebration} />

      <div className="relative mt-2 flex w-full flex-col items-center">
        <div className="mt-8 flex items-center text-center text-red-600">
          <Clock8 className="mr-2 h-5 w-5" />
          <span className="text-sm">
            <Trans>Document Cancelled</Trans>
          </span>
        </div>

        <h2 className="mt-6 max-w-[35ch] text-center font-semibold text-2xl leading-normal md:text-3xl lg:text-4xl">
          <Trans>
            <span className="mt-1.5 block">"{props.title}"</span> is no longer available to sign
          </Trans>
        </h2>

        <p className="mt-2.5 max-w-[60ch] text-center font-medium text-muted-foreground/60 text-sm md:text-base">
          <Trans>This document has been cancelled by the owner.</Trans>
        </p>

        {user ? (
          <Link to="/" className="mt-36 text-documenso-700 hover:text-documenso-600">
            <Trans>Go Back Home</Trans>
          </Link>
        ) : (
          <p className="mt-36 text-muted-foreground/60 text-sm">
            <Trans>
              Want to send slick signing links like this one?{' '}
              <Link to="https://documenso.com" className="text-documenso-700 hover:text-documenso-600">
                Check out Documenso
              </Link>
              .
            </Trans>
          </p>
        )}
      </div>
    </div>
  );
};
