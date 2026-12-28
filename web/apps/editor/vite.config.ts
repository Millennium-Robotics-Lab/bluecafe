import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
const proxy = {
  '/api': {
    target: 'http://127.0.0.1:' + (process.env.BLUECAFE_PORT || 4874),
    changeOrigin: false,
    ws: true,
  },
}
const server = {
  host: '127.0.0.1',
  port: Number(process.env.BLUECAFE_EDITOR_PORT || 4873),
  strictPort: true,
  proxy,
}
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  cacheDir: 'node_modules/.vite-' + server.port,
  plugins: [react(), tailwind()],
  server,
  preview: server,
  build: { target: 'es2022' },
})
