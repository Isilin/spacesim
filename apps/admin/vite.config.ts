import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

export default defineConfig({
  // Le serveur de jeu sert l'admin sous /admin (chantier 52.5). Même adresse en dev, où
  // Vite y redirige la racine.
  base: "/admin/",
  plugins: [react()],
  run: {
    tasks: {
      build: { command: "vp build", output: ["dist/**"] },
      dev: { command: "vp dev", cache: false },
    },
  },
  server: {
    // Voir apps/web : HOST vient de Compose, pas d'un drapeau de ligne de commande.
    host: process.env.HOST,
    port: 5174,
    proxy: {
      "/auth": { target: "http://127.0.0.1:3001" },
      "/health": { target: "http://127.0.0.1:3001" },
      "/api/admin": { target: "http://127.0.0.1:3001" },
    },
  },
  test: {
    environment: "jsdom",
    // Node 26.8 masque le `localStorage` de jsdom — voir apps/web/vite.config.ts.
    execArgv: ["--no-experimental-webstorage"],
  },
});
