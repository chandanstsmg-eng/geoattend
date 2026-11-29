import pino from 'pino';
import { config } from '../config.js';
import { redact } from './redact.js';

/** A PostgreSQL error detail without the row values it quotes. */
export const redactDatabaseDetail = (detail: string) =>
  redact(detail.replace(/(Failing row contains )\(.*\)/s, '$1([row values redacted])').replace(/\)=\((.*?)\)( already exists| is not present| is still referenced| conflicts)/gs, ')=([redacted])$2'));

export const logger = pino({
  level: config.logLevel,
  redact: {
    paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', '*.password', '*.refreshToken', '*.accessToken'],
    censor: '[redacted]',
  },
  serializers: {
    err: (e) => {
      const s = pino.stdSerializers.err(e);
      // A PostgreSQL error's detail repeats the values of the row it refused ("Failing row contains (…)",
      // "Key (email)=(…) already exists"): names, e-mail addresses, password hashes, coordinates. Keep the shape only.
      const detail = typeof s.detail === 'string' ? { detail: redactDatabaseDetail(s.detail) } : {};
      return { ...s, ...detail, message: redact(String(s.message ?? '')), stack: redact(String(s.stack ?? '')) };
    },
  },
  ...(config.isProduction || config.isTest
    ? {}
    : { transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } } }),
});
