// Transactional email through Resend. Without RESEND_API_KEY the message is logged instead (development).
import { config } from './config.js';
import { log } from './log.js';

export type Email = { to: string; subject: string; text: string };
export const sent: Email[] = []; // last messages, for tests and local debugging

export async function sendEmail(e: Email) {
  sent.push(e);
  if (sent.length > 50) sent.shift();
  if (!config.RESEND_API_KEY) {
    log.info({ to: e.to, subject: e.subject }, 'email (not sent: RESEND_API_KEY unset)');
    return;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: config.EMAIL_FROM, to: [e.to], subject: e.subject, text: e.text }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Resend responded ${res.status}`); // the queue retries
}
