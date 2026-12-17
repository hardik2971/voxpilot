import crypto from 'node:crypto';
import { Readable } from 'node:stream';

/**
 * Minimal S3-compatible client (AWS S3, Cloudflare R2, Backblaze B2, MinIO, DigitalOcean Spaces…)
 * with AWS Signature Version 4 implemented on node:crypto — no SDK dependency.
 * Supports PUT / GET / HEAD / DELETE object and presigned GET URLs.
 */

export interface S3Config {
  /** e.g. https://<account>.r2.cloudflarestorage.com, https://s3.us-west-004.backblazeb2.com, http://localhost:9000. Empty = AWS. */
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  /** Path-style addressing (https://host/bucket/key). Required for MinIO and most self-hosted endpoints. */
  forcePathStyle?: boolean;
  /** Optional key prefix inside the bucket (e.g. "voxpilot/"). */
  prefix?: string;
}

export class S3Error extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const sha256Hex = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key: crypto.BinaryLike, data: string) => crypto.createHmac('sha256', key).update(data).digest();
export const EMPTY_SHA256 = sha256Hex('');

/** RFC 3986 encoding as required by SigV4 (unreserved: A-Z a-z 0-9 - _ . ~). */
export function awsUriEncode(input: string, encodeSlash = true): string {
  let out = '';
  for (const ch of Buffer.from(input, 'utf8')) {
    const c = String.fromCharCode(ch);
    if (/[A-Za-z0-9\-_.~]/.test(c)) out += c;
    else if (c === '/' && !encodeSlash) out += c;
    else out += '%' + ch.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

export function amzDate(d: Date): string {
  return d.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

export interface SignInput {
  method: string;
  host: string;
  /** Already-canonical (URI-encoded) path, e.g. "/bucket/key.wav". */
  canonicalPath: string;
  query?: Record<string, string>;
  /** Headers to sign (host is added automatically). */
  headers?: Record<string, string>;
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
  date: Date;
}

export interface SignResult {
  authorization: string;
  signature: string;
  signedHeaders: string;
  canonicalRequest: string;
  stringToSign: string;
  credentialScope: string;
  amzDate: string;
}

function canonicalQuery(q: Record<string, string> = {}): string {
  return Object.keys(q)
    .sort()
    .map((k) => `${awsUriEncode(k)}=${awsUriEncode(q[k]!)}`)
    .join('&');
}

const decodeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** AWS Signature Version 4 (header-based). Exposed for tests against the published AWS test vectors. */
export function signV4(input: SignInput): SignResult {
  const date = amzDate(input.date);
  const day = date.slice(0, 8);
  const headers: Record<string, string> = { host: input.host };
  for (const [k, v] of Object.entries(input.headers ?? {})) headers[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ');
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [input.method.toUpperCase(), input.canonicalPath || '/', canonicalQuery(input.query), canonicalHeaders, signedHeaders, input.payloadHash].join('\n');
  const credentialScope = `${day}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', date, credentialScope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${input.secretAccessKey}`, day);
  const kRegion = hmac(kDate, input.region);
  const kService = hmac(kRegion, input.service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  return {
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    signature,
    signedHeaders,
    canonicalRequest,
    stringToSign,
    credentialScope,
    amzDate: date,
  };
}

type FetchLike = typeof fetch;

export interface S3ClientOptions {
  /** Called before every request with the target URL (SSRF guard for tenant-supplied endpoints). */
  guard?: (url: string) => Promise<void>;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export class S3Client {
  constructor(
    public readonly cfg: S3Config,
    private readonly opts: S3ClientOptions = {},
  ) {
    if (!cfg.bucket) throw new Error('Bucket is required');
    if (!cfg.accessKeyId || !cfg.secretAccessKey) throw new Error('Access key and secret key are required');
  }

  /** Public description without secrets. */
  describe() {
    return { endpoint: this.baseUrl().origin, bucket: this.cfg.bucket, region: this.cfg.region, pathStyle: this.pathStyle() };
  }

  private pathStyle() {
    // Virtual-hosted style needs a DNS-compatible bucket name.
    return !!this.cfg.forcePathStyle || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(this.cfg.bucket);
  }

  private baseUrl(): URL {
    const raw = (this.cfg.endpoint || `https://s3.${this.cfg.region || 'us-east-1'}.amazonaws.com`).replace(/\/+$/, '');
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!this.pathStyle()) u.hostname = `${this.cfg.bucket}.${u.hostname}`;
    return u;
  }

  fullKey(key: string) {
    const p = (this.cfg.prefix ?? '').replace(/^\/+/, '');
    return p ? `${p.replace(/\/?$/, '/')}${key}` : key;
  }

  private target(key: string) {
    const base = this.baseUrl();
    const basePath = base.pathname.replace(/\/+$/, '');
    const objectPath = `/${awsUriEncode(this.fullKey(key), false)}`;
    const canonicalPath = this.pathStyle() ? `${basePath}/${awsUriEncode(this.cfg.bucket)}${objectPath}` : `${basePath}${objectPath}`;
    return { host: base.host, origin: base.origin, canonicalPath };
  }

  /** Bucket-level target (no object key), used by ListObjectsV2. */
  private bucketTarget() {
    const base = this.baseUrl();
    const basePath = base.pathname.replace(/\/+$/, '');
    const canonicalPath = this.pathStyle() ? `${basePath}/${awsUriEncode(this.cfg.bucket)}` : `${basePath}/`;
    return { host: base.host, origin: base.origin, canonicalPath };
  }

  private async request(method: string, key: string | null, body?: Buffer, extraHeaders: Record<string, string> = {}, query?: Record<string, string>): Promise<Response> {
    const t = key === null ? this.bucketTarget() : this.target(key);
    const url = `${t.origin}${t.canonicalPath}${query ? `?${canonicalQuery(query)}` : ''}`;
    if (this.opts.guard) await this.opts.guard(url);
    const payloadHash = body ? sha256Hex(body) : EMPTY_SHA256;
    const date = new Date();
    const headers: Record<string, string> = { ...extraHeaders, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate(date) };
    if (this.cfg.sessionToken) headers['x-amz-security-token'] = this.cfg.sessionToken;
    const s = signV4({ method, host: t.host, canonicalPath: t.canonicalPath, query, headers, payloadHash, accessKeyId: this.cfg.accessKeyId, secretAccessKey: this.cfg.secretAccessKey, region: this.cfg.region || 'us-east-1', service: 's3', date });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 30_000);
    try {
      return await (this.opts.fetchImpl ?? fetch)(url, {
        method,
        headers: { ...headers, authorization: s.authorization },
        body: body ? new Uint8Array(body) : undefined,
        redirect: 'manual',
        signal: ctrl.signal,
      });
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw new S3Error(504, 'timeout', 'Object storage request timed out');
      throw new S3Error(502, 'network', `Object storage unreachable: ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private async fail(res: Response, op: string): Promise<never> {
    const text = await res.text().catch(() => '');
    const code = text.match(/<Code>([^<]+)<\/Code>/)?.[1] ?? (res.status === 404 ? 'NoSuchKey' : `HTTP${res.status}`);
    const msg = text.match(/<Message>([^<]+)<\/Message>/)?.[1] ?? res.statusText;
    throw new S3Error(res.status, code, `${op} failed: ${code}${msg ? ` — ${msg}` : ''}`);
  }

  async putObject(key: string, body: Buffer, contentType = 'application/octet-stream'): Promise<void> {
    const res = await this.request('PUT', key, body, { 'content-type': contentType });
    if (!res.ok) await this.fail(res, 'PutObject');
    await res.arrayBuffer().catch(() => undefined);
  }

  async getObject(key: string): Promise<Buffer> {
    const res = await this.request('GET', key);
    if (!res.ok) await this.fail(res, 'GetObject');
    return Buffer.from(await res.arrayBuffer());
  }

  async getObjectStream(key: string): Promise<{ stream: Readable; contentLength: number | null; contentType: string | null }> {
    const res = await this.request('GET', key);
    if (!res.ok) await this.fail(res, 'GetObject');
    const len = res.headers.get('content-length');
    return { stream: res.body ? Readable.fromWeb(res.body as any) : Readable.from([]), contentLength: len ? Number(len) : null, contentType: res.headers.get('content-type') };
  }

  async headObject(key: string): Promise<boolean> {
    const res = await this.request('HEAD', key);
    await res.arrayBuffer().catch(() => undefined);
    if (res.status === 404 || res.status === 403) return false;
    if (!res.ok) throw new S3Error(res.status, `HTTP${res.status}`, `HeadObject failed: HTTP ${res.status}`);
    return true;
  }

  async deleteObject(key: string): Promise<void> {
    const res = await this.request('DELETE', key);
    if (!res.ok && res.status !== 404) await this.fail(res, 'DeleteObject');
    await res.arrayBuffer().catch(() => undefined);
  }

  /** Every key under `prefix` (ListObjectsV2, paged). Keys are returned without the client's own prefix. */
  async listKeys(prefix: string): Promise<string[]> {
    const own = this.fullKey('');
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const query: Record<string, string> = { 'list-type': '2', prefix: this.fullKey(prefix), 'max-keys': '1000' };
      if (token) query['continuation-token'] = token;
      const res = await this.request('GET', null, undefined, {}, query);
      if (!res.ok) await this.fail(res, 'ListObjectsV2');
      const xml = await res.text();
      for (const m of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
        const k = decodeXml(m[1]!);
        if (k.startsWith(own)) keys.push(k.slice(own.length));
      }
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? decodeXml(xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1] ?? '') || undefined : undefined;
    } while (token);
    return keys;
  }

  /** Presigned GET URL (query-string SigV4, UNSIGNED-PAYLOAD). */
  presignGet(key: string, ttlSec = 300, opts: { contentType?: string; contentDisposition?: string; date?: Date } = {}): string {
    const t = this.target(key);
    const date = opts.date ?? new Date();
    const day = amzDate(date).slice(0, 8);
    const region = this.cfg.region || 'us-east-1';
    const query: Record<string, string> = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${this.cfg.accessKeyId}/${day}/${region}/s3/aws4_request`,
      'X-Amz-Date': amzDate(date),
      'X-Amz-Expires': String(Math.max(1, Math.min(604_800, Math.floor(ttlSec)))),
      'X-Amz-SignedHeaders': 'host',
    };
    if (this.cfg.sessionToken) query['X-Amz-Security-Token'] = this.cfg.sessionToken;
    if (opts.contentType) query['response-content-type'] = opts.contentType;
    if (opts.contentDisposition) query['response-content-disposition'] = opts.contentDisposition;
    const s = signV4({ method: 'GET', host: t.host, canonicalPath: t.canonicalPath, query, payloadHash: 'UNSIGNED-PAYLOAD', accessKeyId: this.cfg.accessKeyId, secretAccessKey: this.cfg.secretAccessKey, region, service: 's3', date });
    return `${t.origin}${t.canonicalPath}?${canonicalQuery(query)}&X-Amz-Signature=${s.signature}`;
  }
}
