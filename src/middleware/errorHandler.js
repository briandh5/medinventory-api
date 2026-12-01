import { AppError } from '../lib/errors.js';

// Postgres error codes mapped to HTTP responses, so constraint violations never leak as 500s.
const PG_ERRORS = {
  23505: [409, 'CONFLICT', 'A record with these values already exists'],
  23503: [422, 'UNPROCESSABLE', 'A referenced record does not exist'],
  23514: [422, 'UNPROCESSABLE', 'The change violates a data rule'],
  '22P02': [400, 'BAD_REQUEST', 'Malformed value'],
};

export function notFoundHandler(req, res) {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.path} not found`, requestId: req.id },
  });
}

export function errorHandler(err, req, res, _next) {
  let status = 500;
  let code = 'INTERNAL';
  let message = 'Something went wrong';
  let details;

  if (err instanceof AppError) {
    ({ status, code, message, details } = err);
  } else if (err.type === 'entity.parse.failed') {
    [status, code, message] = [400, 'BAD_REQUEST', 'Body is not valid JSON'];
  } else if (PG_ERRORS[err.code]) {
    [status, code, message] = PG_ERRORS[err.code];
    details = err.constraint ? { constraint: err.constraint } : undefined;
  }

  if (status >= 500) req.log?.error({ err }, 'unhandled error');
  res.status(status).json({ error: { code, message, details, requestId: req.id } });
}
