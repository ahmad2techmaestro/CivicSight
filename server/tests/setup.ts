process.env.NODE_ENV = 'test'; if (process.env.DEBUG_TESTS) process.env.LOG_LEVEL = 'error';
process.env.JWT_ACCESS_SECRET = 'test-secret-test-secret-test-secret-123';

if (process.env.TEST_POSTGRES_URL) process.env.POSTGRES_URL = process.env.TEST_POSTGRES_URL;
