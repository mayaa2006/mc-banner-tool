import { defineConfig } from 'vite';
export default defineConfig({ build: { target: 'es2022' }, worker: { format: 'es' }, test: { include: ['test/**/*.test.ts'] } } as Parameters<typeof defineConfig>[0]);
