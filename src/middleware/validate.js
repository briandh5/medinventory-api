import { badRequest } from '../lib/errors.js';

/**
 * Validates and coerces req.body / req.query / req.params with zod schemas.
 * Parsed values replace the raw ones on req.valid so handlers only see clean data.
 */
export const validate = (schemas) => (req, _res, next) => {
  req.valid = {};
  for (const part of ['params', 'query', 'body']) {
    if (!schemas[part]) continue;
    const result = schemas[part].safeParse(req[part] ?? {});
    if (!result.success) {
      return next(
        badRequest(
          `Invalid request ${part}`,
          result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        ),
      );
    }
    req.valid[part] = result.data;
  }
  next();
};
