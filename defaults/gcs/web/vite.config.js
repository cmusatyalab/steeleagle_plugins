import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The large libraries each get their own chunk, which the browser keeps
// cached across GCS updates that don't change them
const VENDOR_CHUNKS = [
  ['mapbox', ['/mapbox-gl/', '/@mapbox/']],
  ['reactflow', ['/@xyflow/', '/@dagrejs/']],
  ['primereact', ['/primereact/', '/primeicons/']],
  ['react', ['/react/', '/react-dom/', '/scheduler/']],
]

function vendorChunk(id) {
  // Rollup's CommonJS helpers go with React, which loads at start; left to
  // Rollup they land in the first chunk to use them (mapbox), and the app
  // would load mapbox-gl at start to get them
  if (id.includes('commonjsHelpers')) return 'react'
  if (!id.includes('/node_modules/')) return undefined
  for (const [name, dirs] of VENDOR_CHUNKS) {
    if (dirs.some((d) => id.includes(`/node_modules${d}`))) return name
  }
  return undefined
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // mapbox-gl alone is about 1.75 MB minified, and loads only with a map
    chunkSizeWarningLimit: 1800,
    rollupOptions: {
      output: { manualChunks: vendorChunk },
    },
  },
  test: {
    environment: 'node',
    // Node 25+ has a built-in localStorage that shadows jsdom's (and is undefined without
    // --localstorage-file), so tests that use localStorage would fail. Turn Node's off.
    execArgv: ['--no-experimental-webstorage'],
  },
})
