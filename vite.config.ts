import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rolldownOptions: {
      output: {
        // The globe download is split into parallel chunks (three.js core, the rest of three.js,
        // R3F, the globe's own code), so they arrive sooner on slow connections (F-08). Names
        // start with "GlobeView" so `scripts/check-bundle-size.ts` counts them as globe.
        // The R3F group takes only the listed packages (React stays in the shell chunk); its CJS
        // dependency use-sync-external-store must sit in the same chunk as zustand.
        codeSplitting: {
          groups: [
            { name: "GlobeView-three-core", test: /[\\/]node_modules[\\/]three[\\/]build[\\/]three\.core\.js$/ },
            { name: "GlobeView-three", test: /[\\/]node_modules[\\/]three[\\/]/ },
            {
              name: "GlobeView-r3f",
              test: /[\\/]node_modules[\\/](@react-three|its-fine|suspend-react|react-use-measure|zustand|use-sync-external-store)[\\/]/,
              includeDependenciesRecursively: false,
            },
          ],
        },
      },
    },
  },
});
