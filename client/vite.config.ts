import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // reachable from a phone on the same Wi-Fi for Safari testing
    proxy: { "/socket.io": { target: "http://localhost:3001", ws: true } },
  },
});
