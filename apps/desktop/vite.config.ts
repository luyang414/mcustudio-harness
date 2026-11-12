import { defineConfig } from 'vite'

/**
 * 单入口 IIFE 包：renderer 由 `loadFile` 以 file:// 加载。
 * file:// 下 ES module 会被 CORS 拒绝，classic script 不受影响；
 * 代价是没有代码分割（本应用只有一个入口）。
 */
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  // lib 模式不会替换 process.env.NODE_ENV；renderer 里没有 process。
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: 'renderer-dist',
    emptyOutDir: true,
    target: 'chrome120',
    sourcemap: true,
    lib: {
      entry: 'renderer/src/main.tsx',
      formats: ['iife'],
      name: 'McuStudioRenderer',
      fileName: () => 'app.js',
      cssFileName: 'app',
    },
    rollupOptions: {
      output: { inlineDynamicImports: true },
    },
  },
})
