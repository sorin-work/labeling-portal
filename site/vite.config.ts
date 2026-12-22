import { fileURLToPath } from 'node:url';

import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [tailwindcss(), reactRouter()],
  // the demo uses the labeling interfaces of the app itself
  resolve: { alias: { '~': fileURLToPath(new URL('../app', import.meta.url)) } },
  server: { port: 4422 },
});
