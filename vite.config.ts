import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const page = (file: string) => fileURLToPath(new URL(file, import.meta.url));

// Shown in the page's top bar, so it's easy to tell which version a browser has loaded.
const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
const commit = process.env.GITHUB_SHA?.slice(0, 7) ?? 'local';

export default defineConfig({
  // Relative paths, so the built site works under any folder (e.g. GitHub Pages' /sequencing-lab/).
  base: './',
  define: {
    __BUILD__: JSON.stringify(`build ${stamp} UTC · ${commit}`),
  },
  build: {
    rollupOptions: {
      input: {
        main: page('./index.html'),
        test: page('./test.html'),
        lanes: page('./lanes.html'),
      },
    },
  },
});
