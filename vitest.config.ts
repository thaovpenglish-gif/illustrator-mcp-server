import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['test/unit/**/*.test.ts', 'test/integration/**/*.test.ts'],
    env: {
      // Most tool tests use paths such as /tmp/a.png or /out/x.pdf. Allow everything here;
      // test/unit/path-policy.test.ts checks the real allow-list with an explicit env.
      ILLUSTRATOR_MCP_ALLOWED_DIRS: '/',
    },
  },
});
