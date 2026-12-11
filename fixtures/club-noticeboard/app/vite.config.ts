import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Source maps for the error tracker only; they are not published with the site.
  build: { sourcemap: "hidden" },
});
