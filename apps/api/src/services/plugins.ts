import type { NextFunction, Request, Response } from 'express';
import { asc, eq, sql } from 'drizzle-orm';
import { PLUGIN_CATALOG, PLUGIN_KEYS, type PluginKey } from '@voxpilot/shared';
import { db } from '../db/client';
import { plugins } from '../db/schema';
import { AppError } from '../lib/errors';

/**
 * CONTRACT (owned by the Platform Admin workstream). Platform-wide feature toggles.
 *
 * "Plugins" are the registry of built-in feature modules. Super Admins can enable/disable them
 * and keep per-plugin JSON configuration; no third-party code is ever uploaded or executed.
 */

const CACHE_TTL_MS = 15_000;
let cache: { at: number; enabled: Map<string, boolean> } | null = null;
let ensured: Promise<void> | null = null;

/** Creates (or refreshes metadata of) a row for every built-in plugin. Idempotent; runs once per process. */
export function ensurePlugins(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      for (const key of PLUGIN_KEYS) {
        const c = PLUGIN_CATALOG[key];
        await db
          .insert(plugins)
          .values({ key, name: c.name, description: c.description, category: c.category, version: c.version, isCore: false, enabled: true })
          .onConflictDoUpdate({ target: plugins.key, set: { name: c.name, description: c.description, category: c.category, version: c.version, isCore: false } });
      }
    })().catch((err) => {
      ensured = null;
      throw err;
    });
  }
  return ensured;
}

export function invalidatePluginCache() {
  cache = null;
}

async function enabledMap(): Promise<Map<string, boolean>> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.enabled;
  await ensurePlugins();
  const rows = await db.select({ key: plugins.key, enabled: plugins.enabled }).from(plugins);
  const map = new Map(rows.map((r) => [r.key, r.enabled]));
  cache = { at: Date.now(), enabled: map };
  return map;
}

export async function isPluginEnabled(key: PluginKey): Promise<boolean> {
  const map = await enabledMap();
  return map.get(key) ?? true;
}

export async function enabledPluginKeys(): Promise<PluginKey[]> {
  const map = await enabledMap();
  return PLUGIN_KEYS.filter((k) => map.get(k) ?? true);
}

export async function listPlugins() {
  await ensurePlugins();
  const rows = await db.select().from(plugins).orderBy(asc(plugins.name));
  return rows
    .filter((r) => (PLUGIN_KEYS as readonly string[]).includes(r.key))
    .map((r) => {
      const c = PLUGIN_CATALOG[r.key as PluginKey];
      return { ...r, features: c.features, navPaths: c.navPaths };
    });
}

export async function updatePlugin(key: PluginKey, patch: { enabled?: boolean; config?: Record<string, unknown> }) {
  await ensurePlugins();
  const [row] = await db
    .update(plugins)
    .set({ ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}), ...(patch.config !== undefined ? { config: patch.config } : {}), updatedAt: sql`now()` })
    .where(eq(plugins.key, key))
    .returning();
  invalidatePluginCache();
  return row ?? null;
}

/** Express guard: 403 `plugin_disabled` when the feature is switched off by the Super Admin. */
export function requirePlugin(key: PluginKey) {
  return async (_req: Request, _res: Response, next: NextFunction) => {
    try {
      if (!(await isPluginEnabled(key))) return next(new AppError(403, 'plugin_disabled', 'This feature is disabled by the platform administrator.'));
      next();
    } catch (e) {
      next(e);
    }
  };
}
