import crypto from 'node:crypto';
import { AppError, badRequest } from '../lib/errors';
import { getObject, hasObject, putObject } from './storage';

/**
 * Platform branding assets (logo, favicon). Validated by magic bytes (never by the client's
 * content-type), stored through the storage adapter under content-hashed names and served publicly
 * by GET /api/v1/public/branding/:file with immutable caching (the hash busts caches on change).
 */

export const BRANDING_MAX_BYTES = 1024 * 1024;
export const BRANDING_FILE_RE = /^(logo|favicon)-[a-f0-9]{16}\.(png|svg|ico|webp)$/;
export const BRANDING_MIME: Record<string, string> = { png: 'image/png', svg: 'image/svg+xml', ico: 'image/x-icon', webp: 'image/webp' };

export function sniffImage(buf: Buffer): 'png' | 'ico' | 'webp' | 'svg' | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 6 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0 && buf.readUInt16LE(4) > 0) return 'ico';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  const head = buf.subarray(0, 2048).toString('utf8').replace(/^﻿/, '').trimStart().toLowerCase();
  if ((head.startsWith('<?xml') || head.startsWith('<svg') || head.startsWith('<!--')) && head.includes('<svg')) return 'svg';
  return null;
}

/**
 * Conservative SVG check: rejects anything that could execute script or load external content
 * (scripts, event handlers, foreignObject, javascript:/data:text URLs, external hrefs, entities).
 * The file is additionally served with a sandboxing CSP.
 */
export function assertSafeSvg(buf: Buffer) {
  const text = buf.toString('utf8');
  const lower = text.toLowerCase();
  const banned: [RegExp, string][] = [
    [/<script[\s>]/i, 'script elements'],
    [/\son[a-z]+\s*=/i, 'event handler attributes'],
    [/<foreignobject[\s>]/i, 'foreignObject'],
    [/<!entity/i, 'XML entities'],
    [/<!doctype/i, 'DOCTYPE declarations'],
    [/javascript:/i, 'javascript: URLs'],
    [/data:text\/html/i, 'HTML data URLs'],
    [/(?:xlink:)?href\s*=\s*["']\s*(?!#)[^"']*["']/i, 'external links'],
    [/<(iframe|embed|object|use)[\s>]/i, 'embedded content'],
    [/@import/i, 'CSS imports'],
    [/url\(\s*["']?\s*(?!#)/i, 'external CSS URLs'],
  ];
  for (const [re, what] of banned) if (re.test(text)) throw badRequest(`SVG files may not contain ${what}`);
  if (!lower.includes('</svg>')) throw badRequest('SVG file is incomplete');
}

export async function storeBrandingAsset(kind: 'logo' | 'favicon', file: { buffer: Buffer; size: number } | undefined) {
  if (!file?.buffer?.length) throw badRequest('Attach an image file in the "file" field');
  if (file.size > BRANDING_MAX_BYTES || file.buffer.length > BRANDING_MAX_BYTES) throw new AppError(413, 'too_large', 'Branding images must be 1 MB or smaller');
  const ext = sniffImage(file.buffer);
  if (!ext) throw new AppError(415, 'unsupported_media_type', 'Upload a PNG, SVG, ICO or WebP image');
  if (kind === 'logo' && ext === 'ico') throw new AppError(415, 'unsupported_media_type', 'Use PNG, SVG or WebP for the logo');
  if (ext === 'svg') assertSafeSvg(file.buffer);
  const hash = crypto.createHash('sha256').update(file.buffer).digest('hex').slice(0, 16);
  const name = `${kind}-${hash}.${ext}`;
  await putObject(`branding/${name}`, file.buffer);
  return { name, url: `/api/v1/public/branding/${name}`, mimeType: BRANDING_MIME[ext]!, sizeBytes: file.buffer.length };
}

export async function readBrandingAsset(name: string): Promise<{ data: Buffer; mimeType: string } | null> {
  if (!BRANDING_FILE_RE.test(name)) return null;
  const key = `branding/${name}`;
  if (!(await hasObject(key))) return null;
  const ext = name.split('.').pop()!;
  return { data: await getObject(key), mimeType: BRANDING_MIME[ext]! };
}
