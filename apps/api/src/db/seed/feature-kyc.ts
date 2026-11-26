import crypto from 'node:crypto';
import PDFDocument from 'pdfkit';
import { eq } from 'drizzle-orm';
import { db } from '../client';
import { kycSubmissions, tenants, users } from '../schema';
import { putObject } from '../../services/storage';
import type { FeatureSeedCtx } from './features';

/** Renders a small, clearly fictional one-page PDF. */
function demoPdf(title: string, lines: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: title, Author: 'VoxPilot demo data', Creator: 'VoxPilot seed' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.fontSize(9).fillColor('#B91C1C').text('SAMPLE DOCUMENT - FICTIONAL DEMO DATA - NOT A REAL RECORD', { align: 'center' });
    doc.moveDown(1.5).fontSize(18).fillColor('#0B1020').text(title);
    doc.moveDown();
    doc.fontSize(11).fillColor('#334155');
    for (const l of lines) doc.text(l).moveDown(0.4);
    doc.end();
  });
}

/** Brightline Solar: approved business verification (~60 days ago), 2 documents and a sandbox GB local bundle. */
export async function seedKycDemo(ctx: FeatureSeedCtx): Promise<void> {
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.platformRole, 'super_admin')).limit(1);
  const submittedAt = ctx.ago(62, 10, 15);
  const reviewedAt = ctx.ago(60, 14, 40);
  const business = {
    businessName: 'Brightline Solar Ltd',
    businessType: 'llc',
    registrationNumber: 'BSL-0042-7781',
    taxId: 'TX-99-1234567',
    website: 'https://brightline-solar.example',
    address: { line1: '100 Example Avenue', line2: 'Suite 400', city: 'Springfield', region: 'CA', postalCode: '90000', country: 'US' },
    contact: { name: ctx.owner.name, email: ctx.owner.email, phone: ctx.mainLine.numberE164 },
  };

  const docs = [
    {
      type: 'business_registration',
      name: 'brightline-certificate-of-incorporation.pdf',
      pdf: await demoPdf('Certificate of Incorporation', [
        `Company name: ${business.businessName}`,
        `Registration number: ${business.registrationNumber}`,
        'Entity type: Limited liability company',
        `Registered office: ${business.address.line1}, ${business.address.line2}, ${business.address.city}, ${business.address.region} ${business.address.postalCode}`,
        'Date of incorporation: 14 March 2019',
        'Issued by: Example Registry of Companies (fictional)',
      ]),
    },
    {
      type: 'proof_of_address',
      name: 'brightline-utility-statement.pdf',
      pdf: await demoPdf('Utility Statement', [
        'Example Power & Light Co. (fictional)',
        `Account holder: ${business.businessName}`,
        `Service address: ${business.address.line1}, ${business.address.line2}, ${business.address.city}, ${business.address.region} ${business.address.postalCode}`,
        `Statement date: ${submittedAt.toISOString().slice(0, 10)}`,
        'Amount due: $412.18',
      ]),
    },
  ];
  const documents = [];
  for (const [i, d] of docs.entries()) {
    const key = `tenants/${ctx.tenantId}/kyc/${crypto.randomUUID()}.pdf`;
    const { sizeBytes } = await putObject(key, d.pdf);
    documents.push({ key, name: d.name, type: d.type, sizeBytes, uploadedAt: new Date(submittedAt.getTime() - (2 - i) * 60_000).toISOString() });
  }

  const values = {
    tenantId: ctx.tenantId,
    status: 'approved',
    ...business,
    documents,
    regulatoryBundles: [{ country: 'GB', numberType: 'local', provider: 'sandbox', sid: `BU${crypto.randomBytes(16).toString('hex')}`, status: 'twilio-approved', updatedAt: ctx.ago(59, 9, 5).toISOString() }],
    reviewNotes: 'Registration and address documents match the submitted details.',
    reviewedBy: admin?.id ?? null,
    reviewedAt,
    submittedAt,
    createdAt: ctx.ago(63, 16, 0),
    updatedAt: reviewedAt,
  };
  await db.insert(kycSubmissions).values(values).onConflictDoUpdate({ target: kycSubmissions.tenantId, set: { ...values, tenantId: undefined, createdAt: undefined } });
  await db.update(tenants).set({ kycStatus: 'approved' }).where(eq(tenants.id, ctx.tenantId));
}
