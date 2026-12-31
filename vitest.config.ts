import { defineConfig } from 'vitest/config';

// Keep root filters relative to the repository, not to tests/ or nested release copies.
export default defineConfig({
  test: { include: ['tests/**/*.test.ts'] },
});
