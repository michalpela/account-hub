import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['apps/*/test/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
    environment: 'node',
    // testy integracyjne dzielą jedną bazę testową, więc pliki idą po kolei
    fileParallelism: false,
  },
})
