import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { execSync } from 'node:child_process';

const rootDir = path.resolve(__dirname, '../../..');

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@mplatinum/web-rpc/client/browser': path.resolve(rootDir, 'dist/client.browser.js'),
      '@mplatinum/web-rpc/client/http': path.resolve(rootDir, 'dist/esm/client/http.js'),
      '@mplatinum/web-rpc/client/ws': path.resolve(rootDir, 'dist/esm/client/ws.js'),
      '@mplatinum/web-rpc/client': path.resolve(rootDir, 'dist/esm/client/index.js'),
      '@mplatinum/web-rpc': path.resolve(rootDir, 'dist/esm/index.js')
    }
  },
  server: {
    port: 5173
  },
  optimizeDeps: {
    include: ['@mplatinum/web-rpc', '@mplatinum/react-web-rpc', '@msgpack/msgpack']
  }
});
