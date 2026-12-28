import type { INestApplication } from '@nestjs/common';
import express from 'express';
import { READING_LIST_IMPORT_BODY_LIMIT, READING_LIST_IMPORT_PATH } from './recommendations/reading-list/reading-list.constants';

/**
 * Body parsers, in order. Exported so the e2e tests exercise exactly what production registers.
 * Raw buffers for webhook signature verification and the route-scoped 1 MB parser for the reading-list
 * import must come BEFORE the global 10 MB JSON parser (PRD 17, 9.4).
 */
export function configureBodyParsers(app: Pick<INestApplication, 'use'>): void {
  app.use('/payments/webhooks/stripe', express.raw({ type: 'application/json' }));
  app.use('/email/webhooks/resend', express.raw({ type: 'application/json' }));
  app.use(READING_LIST_IMPORT_PATH, express.json({ limit: READING_LIST_IMPORT_BODY_LIMIT }));
  // JSON parser for all other endpoints.
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));
}
