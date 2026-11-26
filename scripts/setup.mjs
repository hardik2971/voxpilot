#!/usr/bin/env node
/**
 * One-time local setup: creates .env from .env.example with strong random secrets.
 * Safe to re-run — an existing .env is never overwritten (use --force to regenerate secrets).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const example = path.join(root, '.env.example');
const target = path.join(root, '.env');
const force = process.argv.includes('--force');

if (fs.existsSync(target) && !force) {
  console.log('✔ .env already exists — leaving it untouched (use `npm run setup -- --force` to regenerate secrets).');
  process.exit(0);
}

const secret = (bytes = 48) => crypto.randomBytes(bytes).toString('base64url');
let env = fs.readFileSync(example, 'utf8');
const replacements = {
  SESSION_SECRET: secret(),
  ENCRYPTION_KEY: secret(32),
  JWT_ACCESS_SECRET: secret(),
  JWT_REFRESH_SECRET: secret(),
};
for (const [k, v] of Object.entries(replacements)) env = env.replace(new RegExp(`^${k}=.*$`, 'm'), `${k}=${v}`);
fs.writeFileSync(target, env, { mode: 0o600 });
fs.mkdirSync(path.join(root, 'data'), { recursive: true });
console.log('✔ Created .env with freshly generated secrets.');
console.log('  Next: npm run db:migrate && npm run db:seed && npm run dev');
