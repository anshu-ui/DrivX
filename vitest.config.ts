import { fileURLToPath } from 'node:url';

export default {
  resolve: {
    alias: {
      '@drivx/domain': fileURLToPath(new URL('./packages/domain/src/index.ts', import.meta.url)),
    },
  },
};
