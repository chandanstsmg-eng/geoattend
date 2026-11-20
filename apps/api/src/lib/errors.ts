export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (code: string, message: string, details?: unknown) => new HttpError(400, code, message, details);
export const unauthorized = (message = 'Authentication required') => new HttpError(401, 'UNAUTHENTICATED', message);
export const forbidden = (message = 'You do not have access to this resource') => new HttpError(403, 'FORBIDDEN', message);
export const notFound = (what = 'Resource') => new HttpError(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (code: string, message: string, details?: unknown) => new HttpError(409, code, message, details);

/**
 * The database is not there for a moment rather than the request being wrong: refused or reset connections,
 * the server shutting down or starting (57P01, 57P03), the database being dropped and created again (3D000,
 * e.g. the sample company being rebuilt under a running server), or a pooled connection that the server closed
 * (node-postgres reports that without a code). Answered with 503 so the page retries instead of showing an error.
 */
export const isDatabaseUnavailable = (e: any): boolean =>
  ['ECONNREFUSED', 'ECONNRESET', '57P01', '57P03', '3D000', 'ETIMEDOUT'].includes(e?.code) ||
  (!e?.code && typeof e?.message === 'string' && /^Connection terminated/.test(e.message)) ||
  (Array.isArray(e?.errors) && e.errors.some(isDatabaseUnavailable));
