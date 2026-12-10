import pino from 'pino';
import { env } from '../config/env.js';
export const logger = pino({
  level: env.NODE_ENV === 'test' && !process.env.DEBUG_TESTS ? 'silent' : env.LOG_LEVEL,
  redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', 'password', '*.password', 'refreshToken'],
});
