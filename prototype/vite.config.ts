import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

// The artifact is published as one self-contained HTML page, so the build
// inlines all JS and CSS. `base: "./"` keeps any stray asset URL relative.
export default defineConfig({
  base: "./",
  plugins: [react(), viteSingleFile()],
  build: {
    outDir: "dist",
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    target: "es2020",
  },
});
