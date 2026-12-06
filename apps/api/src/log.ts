import { pino } from 'pino';
import { config } from './config.js';

/** Logger for work outside a request (jobs, sweeps). Requests use req.log from pino-http. */
export const log = pino({ level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL });
