/**
 * Locates a local Chrome or Edge for the playwright-core based scripts (brand renderer, smoke test, video recorders).
 * Set CHROME_PATH to use a specific browser executable.
 */
import fs from 'node:fs';
import path from 'node:path';

export function findChrome() {
  const win = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const candidates = [
    process.env.CHROME_PATH,
    ...win.map((d) => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe')),
    ...win.map((d) => path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}
