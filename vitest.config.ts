import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Fails any unit test that touches the real filesystem, network or processes.
    setupFiles: ['tests/setup/no-io.ts'],
    // Never pick up anything the factory generates at runtime.
    exclude: ['node_modules/**', 'dist/**', 'workspace/**', 'runs/**'],
  },
});
