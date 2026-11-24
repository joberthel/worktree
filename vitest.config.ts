import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  test: {
    testTimeout: 15_000,
    globals: true,
    include: [
      'src/**/*.test.ts',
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
      include: ['src/**/*.ts'],
      exclude: [
        '**/*.test.ts',
        '**/*.test/**',
        '**/*.e2e.test.ts',
      ],
    },
  },
})
