import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['src/index.ts', 'src/bot/client.ts'],
    },
  },
  resolve: {
    // allow vitest to resolve .js extensions from TypeScript sources when
    // imports use the NodeNext convention (import './foo.js')
    extensionAlias: {
      '.js': ['.ts', '.js'],
    },
  },
});
