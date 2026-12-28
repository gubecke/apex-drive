import { defineConfig } from 'vite';

// Relative base: the built game works from any folder, including GitHub Pages
// (https://<user>.github.io/apex-drive/) and a local preview.
export default defineConfig({
  base: './',
});
