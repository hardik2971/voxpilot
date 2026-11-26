import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { firebaseClientIp } from '../src/app';

const SECRET = 'x'.repeat(40);
function app() {
  const a = express();
  a.set('trust proxy', 1);
  a.use(firebaseClientIp(SECRET));
  a.get('/ip', (req, res) => res.json({ ip: req.ip, leaked: req.get('x-vp-proxy-secret') ?? null }));
  return a;
}

describe('Firebase proxy client IP', () => {
  it('trusts the forwarded visitor IP only with the shared secret', async () => {
    const ok = await request(app()).get('/ip').set('x-vp-proxy-secret', SECRET).set('x-vp-client-ip', '203.0.113.7').set('x-forwarded-for', '66.249.1.1');
    expect(ok.body).toEqual({ ip: '203.0.113.7', leaked: null });
  });

  it('ignores the header with a wrong secret or an invalid IP', async () => {
    const bad = await request(app()).get('/ip').set('x-vp-proxy-secret', 'y'.repeat(40)).set('x-vp-client-ip', '203.0.113.7').set('x-forwarded-for', '66.249.1.1');
    expect(bad.body.ip).toBe('66.249.1.1');
    const junk = await request(app()).get('/ip').set('x-vp-proxy-secret', SECRET).set('x-vp-client-ip', 'not-an-ip').set('x-forwarded-for', '66.249.1.1');
    expect(junk.body.ip).toBe('66.249.1.1');
  });
});
