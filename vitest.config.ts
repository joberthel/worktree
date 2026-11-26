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
        lines: 85,
        functions: 85,
        statements: 85,
        branches: 70,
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
