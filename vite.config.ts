import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const page = (file: string) => fileURLToPath(new URL(file, import.meta.url));

export default defineConfig({
  // Relative paths, so the built site works under any folder (e.g. GitHub Pages' /sequencing-lab/).
  base: './',
  build: {
    rollupOptions: {
      input: {
        main: page('./index.html'),
        test: page('./test.html'),
      },
    },
  },
});
