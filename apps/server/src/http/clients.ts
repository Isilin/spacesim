import { readFileSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { App } from "./context.js";

/** Chemins de l'API : une route inconnue y répond en JSON, jamais par la page du jeu. */
const API_PATHS = ["/api", "/auth", "/dev", "/documentation", "/health", "/ws"];

/** L'admin d'abord : le client joueur, à la racine, répond à tout le reste. */
const CLIENTS = [
  { base: "/admin", dir: "admin" },
  { base: "", dir: "web" },
];

/** Fichiers construits. Leur nom porte une empreinte : ils se cachent pour toujours. */
export function registerClientAssets(app: App, root: string): void {
  for (const { base, dir } of CLIENTS) {
    app.get(
      `${base}/assets/*`,
      serveStatic({
        root: join(root, dir),
        rewriteRequestPath: (path) => path.slice(base.length),
        onFound: (_path, c) =>
          c.header("cache-control", "public, max-age=31536000, immutable"),
      }),
      (c) => c.notFound(),
    );
  }
}

/** Page de chaque client, pour toute adresse que l'API ne connaît pas. À enregistrer en dernier. */
export function registerClientPages(app: App, root: string): void {
  for (const path of API_PATHS) app.all(`${path}/*`, (c) => c.notFound());
  for (const { base, dir } of CLIENTS) {
    const page = readFileSync(join(root, dir, "index.html"), "utf8");
    // Revalidée à chaque visite : c'est elle qui nomme les fichiers de la version en ligne.
    app.get(`${base}/*`, (c) =>
      c.html(page, 200, { "cache-control": "no-cache" }),
    );
  }
}
