import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  base: './',
  plugins: [vue()],
  build: {
    outDir: join(here, 'out/site'),
    emptyOutDir: true,
  },
})
