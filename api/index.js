/**
 * Vercel entry point.
 *
 * Static files come from public/ (see vercel.json). Every /api/* request is
 * rewritten here and handled by the stateless cloud runtime.
 */
import { handleCloud } from '../server/cloud.js';

export const config = { maxDuration: 300 };

export default async function handler(req, res) {
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  let url;
  try {
    url = new URL(req.url || '/', `${proto}://${host}`);
  } catch {
    url = new URL('http://localhost/');
  }

  try {
    await handleCloud(req, res, url);
  } catch (error) {
    if (!res.headersSent) {
      const payload = JSON.stringify({ error: error?.message || 'Server error' });
      res.writeHead(500, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(payload),
        'cache-control': 'no-store',
      });
      res.end(payload);
    } else {
      res.end();
    }
  }
}
