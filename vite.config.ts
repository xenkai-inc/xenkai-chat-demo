import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  // ローカル開発: Pages Functions は wrangler pages dev でのみ動作
  // LLM は Cloudflare 環境でのみ利用可（spec §2.2 ローカル開発制約）
  server: {
    port: 5173,
  },
});
