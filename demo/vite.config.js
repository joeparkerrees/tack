import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// No Tack plugin: the panel is loaded by the extension or /tack, and sources come from React's dev info.
export default defineConfig({
  plugins: [react()],
})
