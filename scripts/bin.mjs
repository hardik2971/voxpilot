#!/usr/bin/env node
/**
 * Cross-platform binary runner.
 * Runs a package's CLI with the current Node executable instead of the
 * node_modules/.bin shims. The Windows .cmd shims break when the project
 * path contains characters such as "&" — this runner avoids them entirely.
 *
 *   node scripts/bin.mjs <package-or-bin> [...args]
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const BIN_TO_PACKAGE = { 'drizzle-kit': 'drizzle-kit', tsx: 'tsx', vite: 'vite', vitest: 'vitest', tsup: 'tsup', tsc: 'typescript', concurrently: 'concurrently' };

const [, , name, ...args] = process.argv;
if (!name) {
  console.error('usage: node scripts/bin.mjs <bin> [...args]');
  process.exit(1);
}
const pkgName = BIN_TO_PACKAGE[name] ?? name;
const require = createRequire(path.join(process.cwd(), 'noop.js'));
let pkgJsonPath;
try {
  pkgJsonPath = require.resolve(`${pkgName}/package.json`);
} catch {
  // Some packages do not export package.json; walk up from the resolved main entry.
  let dir = path.dirname(require.resolve(pkgName));
  while (!fs.existsSync(path.join(dir, 'package.json'))) dir = path.dirname(dir);
  pkgJsonPath = path.join(dir, 'package.json');
}
const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
const binRel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[name] ?? Object.values(pkg.bin ?? {})[0];
if (!binRel) {
  console.error(`No bin entry found for ${name}`);
  process.exit(1);
}
const binPath = path.join(path.dirname(pkgJsonPath), binRel);
const child = spawn(process.execPath, [binPath, ...args], { stdio: 'inherit', env: process.env });
const forward = (sig) => () => child.kill(sig);
process.on('SIGINT', forward('SIGINT'));
process.on('SIGTERM', forward('SIGTERM'));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
