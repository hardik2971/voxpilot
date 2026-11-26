/**
 * VoxPilot proxy for Firebase Hosting.
 *
 * Firebase Hosting serves the built web assets from its CDN; every other request (/api/*, pages, robots.txt,
 * sitemap.xml, widget.js) is rewritten to this function, which forwards it to the VoxPilot server on Ubuntu.
 * The browser therefore talks to a single origin and login cookies keep working.
 *
 * Settings (infrastructure/firebase/functions/.env, deployed as environment variables — never commit it):
 *   VOXPILOT_API_ORIGIN    https://46-202-167-173.sslip.io   (the Ubuntu server, no trailing slash)
 *   VOXPILOT_PROXY_SECRET  same value as FIREBASE_PROXY_SECRET in the server's .env
 */
import { onRequest } from 'firebase-functions/v2/https';
import net from 'node:net';

// Keep in sync with "region" in firebase.json. Pick the region closest to the Ubuntu server.
const REGION = 'us-central1';

// Headers that must not be copied between connections.
const DROP_REQUEST = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'proxy-authorization', 'content-length', 'accept-encoding', 'forwarded']);
const DROP_RESPONSE = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length', 'set-cookie']);

/** The visitor's IP as seen by Firebase Hosting (the right-most entries are Google's own hops). */
function clientIp(req) {
  const fastly = String(req.headers['fastly-client-ip'] ?? '').trim();
  if (net.isIP(fastly)) return fastly;
  const chain = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter((s) => net.isIP(s));
  if (chain.length >= 2) return chain[chain.length - 2];
  return chain[0] ?? req.ip ?? '';
}

export const voxpilotProxy = onRequest(
  { region: REGION, timeoutSeconds: 120, memory: '256MiB', concurrency: 80, maxInstances: 20, invoker: 'public' },
  async (req, res) => {
    const origin = (process.env.VOXPILOT_API_ORIGIN ?? '').replace(/\/$/, '');
    const secret = process.env.VOXPILOT_PROXY_SECRET ?? '';
    if (!origin || secret.length < 32) {
      res.status(500).json({ error: { code: 'proxy_not_configured', message: 'VOXPILOT_API_ORIGIN / VOXPILOT_PROXY_SECRET are not set.' } });
      return;
    }

    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || DROP_REQUEST.has(k) || k.startsWith('x-forwarded-') || k.startsWith('x-vp-') || k.startsWith('x-cloud-') || k.startsWith('x-appengine-')) continue;
      headers[k] = Array.isArray(v) ? v.join(', ') : v;
    }
    headers['x-forwarded-proto'] = 'https';
    headers['x-vp-client-ip'] = clientIp(req);
    headers['x-vp-proxy-secret'] = secret;

    let upstream;
    try {
      upstream = await fetch(origin + req.originalUrl, {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.rawBody,
        redirect: 'manual',
      });
    } catch (err) {
      console.error('VoxPilot server unreachable', err);
      res.status(502).json({ error: { code: 'upstream_unreachable', message: 'The VoxPilot server could not be reached. Please try again shortly.' } });
      return;
    }

    res.status(upstream.status);
    upstream.headers.forEach((value, key) => {
      if (!DROP_RESPONSE.has(key)) res.setHeader(key, value);
    });
    const cookies = upstream.headers.getSetCookie();
    if (cookies.length) res.setHeader('set-cookie', cookies);
    // Never let the CDN cache API responses unless the server explicitly allows it.
    if (!upstream.headers.has('cache-control')) res.setHeader('cache-control', 'private, no-store');

    if (!upstream.body || req.method === 'HEAD') {
      res.end();
      return;
    }
    for await (const chunk of upstream.body) res.write(chunk);
    res.end();
  },
);
