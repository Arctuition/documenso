import { EnvelopeRenderProvider } from '@documenso/lib/client-only/providers/envelope-render-provider';
import { useOptionalSession } from '@documenso/lib/client-only/providers/session';
import { DocumentStatus } from '@prisma/client';
import type { SigningDataV2 } from '~/routes/_recipient+/sign.$token+/_index';

import { CscRecipientBlockedPage } from './csc-recipient-blocked-page';
import { CscRecipientSigningInProgressPage } from './csc-recipient-signing-in-progress-page';
import { DocumentSigningAuthProvider } from './document-signing-auth-provider';
import { DocumentSigningPageViewV2 } from './document-signing-page-view-v2';
import { EnvelopeSigningProvider } from './envelope-signing-provider';
import { SigningCancelled } from './signing-cancelled';

export const SigningPageV2 = ({ data }: { data: SigningDataV2 }) => {
  const { sessionData } = useOptionalSession();
  const user = sessionData?.user;

  if ('csc' in data && data.csc?.state === 'blocked') {
    return <CscRecipientBlockedPage code={data.csc.code} recipientToken={data.envelopeForSigning.recipient.token} />;
  }

  if ('csc' in data && data.csc?.state === 'signing-in-progress') {
    return (
      <CscRecipientSigningInProgressPage
        sessionId={data.csc.sessionId}
        recipientToken={data.envelopeForSigning.recipient.token}
      />
    );
  }

  const { envelope, recipientSignature, recipient } = data.envelopeForSigning;

  if (envelope.deletedAt || envelope.status === DocumentStatus.REJECTED) {
    return (
      <SigningCancelled name={recipient.name} title={envelope.title} signature={recipientSignature ?? undefined} />
    );
  }

  return (
    <EnvelopeSigningProvider
      envelopeData={data.envelopeForSigning}
      email={recipient.email}
      fullName={user?.email === recipient.email ? user?.name : recipient.name}
      signature={user?.email === recipient.email ? user?.signature : undefined}
    >
      <DocumentSigningAuthProvider documentAuthOptions={envelope.authOptions} recipient={recipient} user={user}>
        <EnvelopeRenderProvider
          version="current"
          envelope={envelope}
          envelopeItems={envelope.envelopeItems}
          token={recipient.token}
        >
          <DocumentSigningPageViewV2 />
        </EnvelopeRenderProvider>
      </DocumentSigningAuthProvider>
    </EnvelopeSigningProvider>
  );
};
