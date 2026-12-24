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
  const field = signer?.fields[0];

  if (!signer || !field) {
    throw new Error('Seeded recipients not found');
  }

  const sign = async (value: string) => await signFieldWithToken({ token: signer.token, fieldId: field.id, value });

  await expect(sign('FIRST')).resolves.toMatchObject({ applied: true });

  // The field is signed but the signer has not finished. The answer must not carry the stored value:
  // this call doesn't check who may read it.
  await expect(sign('SECOND')).resolves.toEqual({ applied: false });

  // The signer has finished.
  await prisma.recipient.update({ where: { id: signer.id }, data: { signingStatus: SigningStatus.SIGNED } });
  await expect(sign('SECOND')).resolves.toEqual({ applied: false });

  // Everybody has finished.
  await prisma.envelope.update({ where: { id: document.id }, data: { status: DocumentStatus.COMPLETED } });
  await expect(sign('SECOND')).resolves.toEqual({ applied: false });

  // An expired link refuses, even on a completed document.
  await prisma.recipient.update({ where: { id: signer.id }, data: { expiresAt: new Date(0) } });
  await expect(sign('SECOND')).rejects.toThrow('expired');
  await prisma.recipient.update({ where: { id: signer.id }, data: { expiresAt: null } });

  // A rejected document still refuses.
  await prisma.envelope.update({ where: { id: document.id }, data: { status: DocumentStatus.REJECTED } });
  await expect(sign('SECOND')).rejects.toThrow('must be pending');

  const stored = await prisma.field.findUniqueOrThrow({ where: { id: field.id } });
  const inserts = await prisma.documentAuditLog.count({
    where: { envelopeId: document.id, type: 'DOCUMENT_FIELD_INSERTED' },
  });

  expect(stored.customText).toBe('FIRST');
  expect(inserts).toBe(1);
});
