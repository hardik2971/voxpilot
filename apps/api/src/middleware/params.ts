import type { NextFunction, Request, Response, Router } from 'express';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Route params named like ids must be UUIDs. A non-UUID value skips to the next matching
 * route (so `/contacts/imports` is not captured by `/contacts/:id`) and malformed ids never
 * reach the database.
 */
export function guardUuidParams(router: Router, names = ['id', 'memberId', 'importId', 'sourceId', 'campaignId', 'callId', 'keyId', 'deliveryId', 'tenantId', 'userId', 'paymentId', 'agentId']) {
  for (const name of names) {
    router.param(name, (_req: Request, _res: Response, next: NextFunction, value: string) => {
      if (UUID.test(value)) return next();
      next('route');
    });
  }
}
