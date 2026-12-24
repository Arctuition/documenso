import { signFieldWithToken } from '@documenso/lib/server-only/field/sign-field-with-token';
import { prisma } from '@documenso/prisma';
import { seedPendingDocumentWithFullFields } from '@documenso/prisma/seed/documents';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, test } from '@playwright/test';
import { DocumentStatus, FieldType, SigningStatus } from '@prisma/client';

/**
 * ArcSite: a browser can show the page it kept from before the signer signed. Tapping a field there
 * has to succeed without signing it again, since the page only refreshes after a success.
 */
test('[RESIGN_STALE_FIELD]: tapping a signed field on a stale page keeps the first value', async () => {
  const { user, team } = await seedUser();
  const { user: signerUser } = await seedUser();
  const { user: otherUser } = await seedUser();

  const { document, recipients } = await seedPendingDocumentWithFullFields({
    owner: user,
    teamId: team.id,
    recipients: [signerUser, otherUser],
    fields: [FieldType.TEXT],
    updateDocumentOptions: { internalVersion: 1 },
  });

  const signer = recipients.find((recipient) => recipient.email === signerUser.email);
  const other = recipients.find((recipient) => recipient.email === otherUser.email);
  const field = signer?.fields[0];

  if (!signer || !other || !field) {
    throw new Error('Seeded recipients not found');
  }

  const sign = async (value: string) => await signFieldWithToken({ token: signer.token, fieldId: field.id, value });

  await sign('FIRST');

  const countInserts = async () =>
    await prisma.documentAuditLog.count({ where: { envelopeId: document.id, type: 'DOCUMENT_FIELD_INSERTED' } });

  expect(await countInserts()).toBe(1);

  // The field is signed but the signer has not finished.
  const answer = await sign('SECOND');

  expect(answer).toMatchObject({ id: field.id, inserted: true, customText: 'FIRST' });
  // The other recipient's signing link must not reach this signer.
  expect(JSON.stringify(answer)).not.toContain(other.token);

  // The signer has finished.
  await prisma.recipient.update({ where: { id: signer.id }, data: { signingStatus: SigningStatus.SIGNED } });
  await expect(sign('SECOND')).resolves.toMatchObject({ customText: 'FIRST' });

  // Everybody has finished.
  await prisma.envelope.update({ where: { id: document.id }, data: { status: DocumentStatus.COMPLETED } });
  await expect(sign('SECOND')).resolves.toMatchObject({ customText: 'FIRST' });

  // A rejected document still refuses.
  await prisma.envelope.update({ where: { id: document.id }, data: { status: DocumentStatus.REJECTED } });
  await expect(sign('SECOND')).rejects.toThrow('must be pending');

  expect(await countInserts()).toBe(1);
});
