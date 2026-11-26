import pino from 'pino';
import { config } from '../config';

/** Structured logger. Secrets, tokens and payment details are redacted. */
export const logger = pino({
  level: config.isTest ? 'silent' : config.LOG_LEVEL,
  base: { service: 'voxpilot' },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-twilio-signature"]',
      'req.headers["stripe-signature"]',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.token',
      '*.accessToken',
      '*.refreshToken',
      '*.secret',
      '*.secrets',
      '*.apiKey',
      '*.authToken',
      '*.cardNumber',
    ],
    censor: '[REDACTED]',
  },
  transport:
    !config.isProd && !config.isTest
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname,service' } }
      : undefined,
});
