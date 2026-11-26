import nodemailer from 'nodemailer';
import { config } from '../config';
import { db } from '../db/client';
import { emailOutbox } from '../db/schema';
import { logger } from '../lib/logger';
import { eq } from 'drizzle-orm';

const transporter = config.SMTP_HOST
  ? nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: config.SMTP_PORT === 465,
      auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD } : undefined,
    })
  : null;

function layout(title: string, bodyHtml: string, cta?: { label: string; url: string }) {
  return `<!doctype html><html><body style="margin:0;background:#F5F3FF;font-family:Inter,Segoe UI,Arial,sans-serif;color:#0B1020">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
  <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;overflow:hidden">
  <tr><td style="background:linear-gradient(135deg,#6D28D9,#A855F7);padding:24px 32px;color:#fff;font-size:22px;font-weight:700">VoxPilot</td></tr>
  <tr><td style="padding:32px"><h1 style="font-size:20px;margin:0 0 12px">${title}</h1><div style="font-size:15px;line-height:1.6;color:#334155">${bodyHtml}</div>
  ${cta ? `<p style="margin:28px 0 0"><a href="${cta.url}" style="background:#6D28D9;color:#fff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:600">${cta.label}</a></p><p style="font-size:12px;color:#64748B;margin-top:20px;word-break:break-all">Or paste this link into your browser: ${cta.url}</p>` : ''}
  </td></tr><tr><td style="padding:16px 32px;background:#FAFAFF;font-size:12px;color:#64748B">AI Voice &amp; Lead Intelligence · You received this email because of activity on your VoxPilot account.</td></tr>
  </table></td></tr></table></body></html>`;
}

export async function sendEmail(to: string, subject: string, title: string, bodyHtml: string, cta?: { label: string; url: string }) {
  const html = layout(title, bodyHtml, cta);
  const [row] = await db.insert(emailOutbox).values({ to, subject, body: html, status: 'queued' }).returning();
  if (!transporter) {
    // No SMTP configured: keep a copy in the outbox (visible to super admins) and log the link for local development.
    await db.update(emailOutbox).set({ status: 'logged' }).where(eq(emailOutbox.id, row!.id));
    logger.info({ to, subject, link: cta?.url }, '✉  email (SMTP not configured — logged only)');
    return;
  }
  try {
    await transporter.sendMail({ from: `"${config.SMTP_FROM_NAME}" <${config.SMTP_EMAIL_FROM}>`, to, subject, html });
    await db.update(emailOutbox).set({ status: 'sent', sentAt: new Date() }).where(eq(emailOutbox.id, row!.id));
  } catch (err) {
    logger.error({ err, to, subject }, 'email send failed');
    await db.update(emailOutbox).set({ status: 'failed', error: (err as Error).message }).where(eq(emailOutbox.id, row!.id));
  }
}
