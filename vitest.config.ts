import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    testTimeout: 15_000,
    globals: true,
    include: [
      'src/**/*.test.{ts,tsx}',
      'e2e/**/*.e2e.test.ts',
    ],
    coverage: {
      provider: 'v8',
      thresholds: {
        lines: 100,
        functions: 100,
        statements: 100,
        branches: 100,
      },
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        '**/*.test.{ts,tsx}',
        '**/*.test/**',
        '**/*.e2e.test.ts',
      ],
    },
  },
})
