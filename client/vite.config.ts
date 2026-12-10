import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';
const CESIUM = 'node_modules/cesium/Build/Cesium';
export default defineConfig({
  plugins: [
    react(), tailwind(),
    // CesiumJS loads its workers, widget CSS and assets at runtime from a base URL; they are served from /cesium, not bundled into the app.
    viteStaticCopy({ targets: ['Workers', 'ThirdParty', 'Assets', 'Widgets'].map((d) => ({ src: `${CESIUM}/${d}`, dest: 'cesium', rename: { stripBase: 4 } })) }),
  ],
  define: { CESIUM_BASE_URL: JSON.stringify('/cesium') },
  // maplibre-gl v6 ships its worker as a sibling module resolved via import.meta.url; pre-bundling breaks that path.
  optimizeDeps: { exclude: ['maplibre-gl'] },
  server: { port: 5173, proxy: { '/api': { target: process.env.VITE_API_PROXY ?? 'http://localhost:4000', changeOrigin: true }, '/socket.io': { target: process.env.VITE_API_PROXY ?? 'http://localhost:4000', ws: true } } },
});
