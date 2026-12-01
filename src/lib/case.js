const toCamel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

/** Converts snake_case database rows to camelCase API objects (recursively). */
export function camel(value) {
  if (Array.isArray(value)) return value.map(camel);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [toCamel(k), camel(v)]));
  }
  return value;
}
