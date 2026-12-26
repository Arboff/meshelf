import react from '@vitejs/plugin-react';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { defineConfig, type Plugin } from 'vite';

/** Stores small copies next to the built files, so the server has nothing to compress while answering. */
function compressed(): Plugin {
  let out = '';
  return {
    name: 'compressed',
    apply: 'build',
    configResolved: (config) => void (out = path.resolve(config.root, config.build.outDir)),
    closeBundle() {
      for (const entry of readdirSync(out, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !/\.(js|css|html|svg|json|webmanifest|exr|wasm)$/.test(entry.name)) continue;
        const file = path.join(entry.parentPath, entry.name);
        const data = readFileSync(file);
        if (data.length < 1000) continue;
        for (const [kind, small] of [['gz', gzipSync(data, { level: 9 })], ['br', brotliCompressSync(data)]] as const) {
          if (small.length < data.length * 0.95) writeFileSync(`${file}.${kind}`, small);
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), compressed()],
  worker: { format: 'es' },
  // Inlined fonts would be refused by the server's content security policy.
  build: { target: 'es2022', chunkSizeWarningLimit: 1500, assetsInlineLimit: 0 },
  server: { proxy: { '/api': 'http://localhost:3865' } },
});
