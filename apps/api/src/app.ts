import { isPluginEnabled } from './services/plugins';
import { AppError } from './lib/errors';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import express, { type Router } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import pinoHttp from 'pino-http';
import { config, ROOT_DIR } from './config';
import { logger } from './lib/logger';
import { authenticate } from './middleware/auth';
import { errorHandler, maintenanceGate, notFoundHandler, requestId } from './middleware/http';
import { guardUuidParams } from './middleware/params';
import { adminRouter } from './modules/admin';
import { agentsRouter } from './modules/agents';
import { flowsRouter } from './modules/flows';
import { analyticsRouter } from './modules/analytics';
import { authRouter } from './modules/auth';
import { billingRouter } from './modules/billing';
import { callsRouter } from './modules/calls';
import { campaignsRouter } from './modules/campaigns';
import { contactsRouter } from './modules/contacts';
import { filesRouter } from './modules/files';
import { integrationsRouter } from './modules/integrations';
import { knowledgeRouter } from './modules/knowledge';
import { leadsRouter } from './modules/leads';
import { numbersRouter } from './modules/numbers';
import { providerWebhooksRouter } from './modules/provider-webhooks';
import { healthRouter, publicRouter } from './modules/public';
import { mountApiDocs } from './modules/openapi';
import { tenantsRouter } from './modules/tenants';
import { formsRouter } from './modules/forms';
import { googlePublicRouter, googleRouter } from './modules/google';
import { kycAdminRouter, kycRouter } from './modules/kyc';
import { reportsRouter } from './modules/reports';
import { mountSeo, spaIndexHandler } from './modules/seo';
import { sipAdminRouter, sipRouter } from './modules/sip';
import { whatsappRouter, whatsappWebhooksRouter } from './modules/whatsapp';
import { mountWidget, widgetsRouter } from './modules/widget';
import { devApiRouter } from './modules/devapi';
import { storageAdminRouter, tenantStorageRouter } from './modules/storage';

/**
 * Behind Firebase Hosting every request arrives from the proxy function, so rate limits and audit logs would see
 * Google's IPs. The function sends the visitor's IP with a shared secret; only then is that IP trusted.
 */
export function firebaseClientIp(secret: string): express.RequestHandler {
  const expected = Buffer.from(secret);
  return (req, _res, next) => {
    const given = Buffer.from(req.get('x-vp-proxy-secret') ?? '');
    const ip = (req.get('x-vp-client-ip') ?? '').trim();
    if (given.length === expected.length && crypto.timingSafeEqual(given, expected) && net.isIP(ip)) req.headers['x-forwarded-for'] = ip;
    delete req.headers['x-vp-proxy-secret'];
    delete req.headers['x-vp-client-ip'];
    next();
  };
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  if (config.firebaseProxySecret) app.use(firebaseClientIp(config.firebaseProxySecret));

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).requestId ?? '',
      autoLogging: { ignore: (req) => (req.url ?? '').startsWith('/health') || (req.url ?? '').startsWith('/assets') },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'debug'),
    }),
  );
  app.use(
    helmet({
      contentSecurityPolicy: config.SERVE_WEB
        ? {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'"],
              styleSrc: ["'self'", "'unsafe-inline'"],
              imgSrc: ["'self'", 'data:', 'blob:'],
              mediaSrc: ["'self'", 'blob:', 'https:'],
              connectSrc: ["'self'"],
              fontSrc: ["'self'", 'data:'],
              frameAncestors: ["'none'"],
            },
          }
        : false,
      hsts: config.isProd ? { maxAge: 31_536_000, includeSubDomains: true } : false,
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
  // Embeddable widget: public endpoints with their own per-widget origin allowlist (before the app CORS policy).
  mountWidget(app);
  mountSeo(app);
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes(origin)),
      credentials: true,
      allowedHeaders: ['content-type', 'authorization', 'x-requested-with', 'x-support-grant', 'idempotency-key', 'x-request-id'],
      maxAge: 600,
    }),
  );
  app.use(cookieParser());

  // Raw body is kept for payment webhook signature verification.
  app.use(
    express.json({
      limit: '16mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }),
  );
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  app.use(healthRouter);
  // Swagger UI playground for the public REST API (/api/docs).
  mountApiDocs(app);

  const api = express.Router();
  const limiterOpts = { standardHeaders: 'draft-7' as const, legacyHeaders: false, message: { error: { code: 'rate_limited', message: 'Too many requests. Please slow down.' } } };
  api.use('/auth', rateLimit({ ...limiterOpts, windowMs: 15 * 60_000, limit: config.isProd ? 40 : 400, skip: (req) => req.path === '/me' || req.path === '/refresh' }));
  api.use('/public/contact', rateLimit({ ...limiterOpts, windowMs: 60 * 60_000, limit: 10 }));
  api.use(authenticate);
  // API-key traffic is switched off platform-wide when the REST API plugin is disabled.
  api.use(async (req, _res, next) => {
    try {
      if (req.auth?.apiKeyId && !(await isPluginEnabled('rest_api'))) return next(new AppError(403, 'plugin_disabled', 'The REST API is disabled by the platform administrator.'));
      next();
    } catch (e) {
      next(e);
    }
  });
  // Per API key (public API) or per IP for sessions.
  api.use(
    rateLimit({
      ...limiterOpts,
      windowMs: 60_000,
      limit: (req) => (req.auth?.apiKeyId ? (req.auth.apiKeyRateLimit ?? 100) : 900),
      keyGenerator: (req) => req.auth?.apiKeyId ?? req.auth?.userId ?? ipKeyGenerator(req.ip ?? '0.0.0.0'),
      skip: (req) => req.path.startsWith('/webhooks/'),
    }),
  );
  api.use(maintenanceGate);

  const routers: Router[] = [publicRouter, filesRouter, providerWebhooksRouter, adminRouter, tenantsRouter, agentsRouter, flowsRouter, knowledgeRouter, contactsRouter, campaignsRouter, callsRouter, analyticsRouter, leadsRouter, numbersRouter, integrationsRouter, billingRouter, formsRouter, googleRouter, googlePublicRouter, kycRouter, kycAdminRouter, reportsRouter, sipRouter, sipAdminRouter, whatsappRouter, whatsappWebhooksRouter, widgetsRouter, devApiRouter, tenantStorageRouter, storageAdminRouter];
  api.use('/auth', authRouter);
  for (const r of [authRouter, ...routers]) guardUuidParams(r);
  // Routers that apply tenant guards globally must only see their own paths.
  api.use(publicRouter);
  api.use(filesRouter);
  api.use(providerWebhooksRouter);
  api.use(whatsappWebhooksRouter);
  api.use(googlePublicRouter);
  const adminScoped: [string, Router][] = [
    ['/admin/kyc', kycAdminRouter],
    ['/admin/storage', storageAdminRouter],
    ['/admin/sip-trunks', sipAdminRouter],
  ];
  api.use((req, res, next) => {
    if (!req.path.startsWith('/admin')) return next();
    const hit = adminScoped.find(([prefix]) => req.path === prefix || req.path.startsWith(prefix + '/'));
    (hit ? hit[1] : adminRouter)(req, res, next);
  });
  const tenantScoped: [string, Router][] = [
    ['/tenants/current/storage', tenantStorageRouter],
    ['/tenants', tenantsRouter],
    ['/notifications', tenantsRouter],
    ['/audit-logs', tenantsRouter],
    ['/agents', agentsRouter],
    ['/providers', agentsRouter],
    ['/knowledge', knowledgeRouter],
    ['/contacts/batch', devApiRouter],
    ['/contacts/import-jobs', devApiRouter],
    ['/contacts', contactsRouter],
    ['/suppression', contactsRouter],
    ['/campaigns', campaignsRouter],
    ['/calls', callsRouter],
    ['/analytics', analyticsRouter],
    ['/leads', leadsRouter],
    ['/appointments', leadsRouter],
    ['/tasks', leadsRouter],
    ['/phone-numbers', numbersRouter],
    ['/integrations/google', googleRouter],
    ['/integrations', integrationsRouter],
    ['/webhook-endpoints', integrationsRouter],
    ['/webhook-deliveries', integrationsRouter],
    ['/api-keys', integrationsRouter],
    ['/workflows', integrationsRouter],
    ['/billing', billingRouter],
    ['/forms', formsRouter],
    ['/form-submissions', formsRouter],
    ['/whatsapp', whatsappRouter],
    ['/messages', whatsappRouter],
    ['/widgets', widgetsRouter],
    ['/sip-trunks', sipRouter],
    ['/kyc', kycRouter],
    ['/reports', reportsRouter],
    ['/flow-executions', agentsRouter],
    ['/flows', flowsRouter],
  ];
  api.use((req, res, next) => {
    const hit = tenantScoped.find(([prefix]) => req.path === prefix || req.path.startsWith(prefix + '/'));
    if (!hit) return next();
    hit[1](req, res, next);
  });
  api.use(notFoundHandler);

  app.use('/api/v1', api);

  // Production: serve the built web app (SPA) from the same process.
  const webDist = path.join(ROOT_DIR, 'apps', 'web', 'dist');
  if (config.SERVE_WEB && fs.existsSync(webDist)) {
    app.use(express.static(webDist, { index: false, maxAge: '1y', immutable: true, setHeaders: (res, p) => p.endsWith('.html') && res.setHeader('cache-control', 'no-cache') }));
    // SPA shell with SEO + branding meta injected from platform settings (cached briefly).
    app.get(/^(?!\/api\/).*/, spaIndexHandler(webDist));
  }

  app.use(errorHandler);
  return app;
}
