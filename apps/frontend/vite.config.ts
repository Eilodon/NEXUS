import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/regime": "http://localhost:8000",
      "/strategy": "http://localhost:8000",
      "/health": "http://localhost:8000",
      "/backtest": "http://localhost:8000",
      "/positions": "http://localhost:8000",
      "/pnl": "http://localhost:8000",
      "/metrics": "http://localhost:8000",
      "/intelligence": "http://localhost:8000",
      "/webhook": "http://localhost:8000",
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom"],
          router: ["react-router-dom"],
          charts: ["echarts"],
        },
      },
    },
  },
});
