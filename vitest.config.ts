/// <reference types="vitest" />
import {defineConfig} from 'vite';
import {reactWithCompiler} from './vite.shared-plugins';
import path from 'path';

export default defineConfig({
  plugins: reactWithCompiler(),
  // Vite 8 denies serving files outside the workspace root by default; tests
  // that import pdfjs-dist's worker via `?url` (frontend/lib/pdf-worker.ts)
  // hit that gate because the worker mjs lives under node_modules. Relaxing
  // strict here lets vitest resolve the asset URL the same way the browser
  // build does.
  server: {
    fs: {
      strict: false,
    },
  },
  test: {
    globals: true,
    // Under a full parallel run a slow page test passes 5s without anything being wrong.
    testTimeout: 15_000,
    environment: 'jsdom',
    setupFiles: [
        './frontend/test/mocks/localStorage.ts',
        './frontend/test/setup.ts',
    ],
    css: true,
    exclude: [
      'node_modules/**',
      'dist/**',
      'build/**',
      'coverage/**',
      // Both worktree roots: a worktree's specs resolve `@/` to THIS checkout's
      // source, so a stale copy runs its old tests against current code.
      '.claude/worktrees/**',
      '.worktrees/**',
      // Exclude Edge Function tests (Deno) - they must be run with deno test
      'supabase/functions/**/*.test.ts',
      'supabase/functions/**/*.spec.ts',
      'supabase/functions/**/tests/**',
      // Exclude tests of libraries in node_modules
      '**/node_modules/**/*.test.*',
      '**/node_modules/**/*.spec.*',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      // Globs, matched against the path from the root: Vitest 5 expands a bare
      // directory name for `include` only, never for `exclude`.
      exclude: [
        'node_modules/**',
        'frontend/test/**',
        '**/*.d.ts',
        '**/*.config.*',
        'dist/**',
        'build/**',
        'coverage/**',
        '**/*.test.*',
        '**/*.spec.*',
      ],
    },
  },
  resolve: {
    alias: {
        '@': path.resolve(__dirname, './frontend'),
        '@prumo/pdf-viewer': path.resolve(__dirname, './frontend/pdf-viewer/index.ts'),
    },
  },
});
