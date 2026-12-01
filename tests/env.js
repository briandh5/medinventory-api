process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@localhost:5432/medinv_test';
process.env.JWT_SECRET ??= 'test-secret';
