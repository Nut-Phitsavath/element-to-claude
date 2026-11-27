import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 5173 is one of the ports the extension looks for first.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
})
