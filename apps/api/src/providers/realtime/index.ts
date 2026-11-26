import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { logger } from '../../lib/logger';
import { handleMediaConnection } from './session';
import { verifyMediaToken, type MediaProvider } from './token';

export { signMediaToken, verifyMediaToken, mediaStreamUrl } from './token';

/**
 * Parse `/media/<provider>/<token>` (token in the path — Twilio forbids query strings on <Stream url>)
 * or `/media/<provider>?token=…`; also accepted under the `/api/v1` prefix for proxies that only forward /api.
 */
export function parseMediaPath(rawUrl: string | undefined): { provider: MediaProvider; token: string | null } | null | 'not_media' {
  if (!rawUrl) return 'not_media';
  const u = new URL(rawUrl, 'http://localhost');
  const m = u.pathname.match(/^(?:\/api\/v1)?\/media\/([^/]+)(?:\/([^/]+))?\/?$/);
  if (!m) return u.pathname.startsWith('/media/') || u.pathname.startsWith('/api/v1/media/') ? null : 'not_media';
  if (m[1] !== 'twilio' && m[1] !== 'plivo') return null;
  return { provider: m[1], token: m[2] ?? u.searchParams.get('token') };
}

function reject(socket: Duplex, status: number, text: string) {
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } finally {
    socket.destroy();
  }
}

/** Media-stream WebSocket server for realtime voice engines (Twilio Media Streams / Plivo Audio Streams). */
export function attachRealtime(server: Server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const parsed = parseMediaPath(req.url);
    if (parsed === 'not_media') {
      // Another upgrade handler (e.g. a different feature) may own this path; reject only if nobody does.
      if (server.listenerCount('upgrade') <= 1) reject(socket, 404, 'Not Found');
      return;
    }
    if (!parsed) return reject(socket, 404, 'Not Found');
    const auth = verifyMediaToken(parsed.token, parsed.provider);
    if (!auth) {
      logger.warn({ provider: parsed.provider }, 'media stream rejected: invalid or expired token');
      return reject(socket, 401, 'Unauthorized');
    }
    wss.handleUpgrade(req, socket, head, (ws) => handleMediaConnection(ws, parsed.provider, auth.callId));
  });
  return wss;
}
