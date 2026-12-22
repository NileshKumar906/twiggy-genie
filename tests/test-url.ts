export function testUrl() {
  const url = process.env.TEST_DATABASE_URL;
  if (process.env.NODE_ENV !== 'test' || process.env.DATABASE_URL || !url
    || !/^postgresql:\/\/twiggy_test:[a-f0-9]{64}@127\.0\.0\.1:\d+\/twiggy_test$/.test(url)) {
    throw new Error('Use npm test with its isolated PostgreSQL launcher');
  }
  return url;
}
