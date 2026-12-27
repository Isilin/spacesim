import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { config } from "../config.js";
import type { GameEngine } from "../game.js";
import { log } from "../log.js";
import { registerClientAssets, registerClientPages } from "./clients.js";
import { createRouter, type App } from "./context.js";
import { rateLimit } from "./rate-limit.js";
import { registerAdminRoutes } from "./routes/admin/index.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerContentRoutes } from "./routes/content.js";
import { registerDevRoutes } from "./routes/dev.js";
import { registerWsRoutes } from "./routes/ws.js";

const MAX_BODY_BYTES = 1024 * 1024;

export interface BuildAppOptions {
  /** Enregistre les routes `/dev/*`. Défaut : `NODE_ENV !== "production"`. */
  devRoutes?: boolean;
  /** Dossier des clients construits. Défaut : `CLIENTS_DIR`. */
  clientsDir?: string;
}

/** Assemble l'application (routes + WS) sans écouter — le boot appelle `listen` séparément. */
export function buildApp(engine: GameEngine, opts: BuildAppOptions = {}): App {
  const app = createRouter();
  const clientsDir = opts.clientsDir ?? config.clientsDir;

  // En-têtes de sécurité (chantier 27.11), aux valeurs qu'Helmet posait. `styleSrc` élargi :
  // apps/web et packages/ui utilisent des `style={{...}}` inline (ex. point de couleur
  // d'empire) — la CSP les bloquerait sinon. Risque accepté sciemment, pas un oubli.
  app.use(
    secureHeaders({
      strictTransportSecurity: "max-age=31536000; includeSubDomains",
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        fontSrc: ["'self'", "https:", "data:"],
        formAction: ["'self'"],
        frameAncestors: ["'self'"],
        imgSrc: ["'self'", "data:"],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        scriptSrcAttr: ["'none'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        upgradeInsecureRequests: [],
      },
    }),
  );
  app.use(
    cors({
      origin: config.corsOrigin,
      allowMethods: ["GET", "HEAD", "POST", "PUT", "DELETE"],
    }),
  );
  // Avant le quota : une page charge à elle seule des dizaines de fichiers.
  if (clientsDir) registerClientAssets(app, clientsDir);
  // Global généreux (config, défaut 100/min) ; `/auth/*` a sa propre limite plus stricte,
  // en plus (pas à la place) du blocage par IP déjà géré par `auth.ts` (isRateLimited).
  app.use(rateLimit(config.rateLimitMax));
  app.use(
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => {
        // Le corps n'est pas lu jusqu'au bout, donc la connexion n'est pas réutilisable. Le
        // taire ferait échouer la requête SUIVANTE du client, sur une socket déjà coupée.
        c.header("connection", "close");
        return c.json({ error: "Corps trop volumineux" }, 413);
      },
    }),
  );

  app.notFound((c) => c.json({ error: "Route inconnue" }, 404));
  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json({ error: err.message }, err.status);
    }
    // Le chemin sans sa requête : `/ws?session=` porte un jeton (chantier 20.5).
    log.error({ err, method: c.req.method, path: c.req.path }, "erreur HTTP");
    return c.json({ error: "Erreur interne" }, 500);
  });

  // Le moteur journalise via ce même logger (mêmes messages, même niveau).
  engine.setLogger(log);

  app.get("/health", (c) => c.json({ ok: true, tick: engine.game.tick }));
  // Spec OpenAPI pour usage interne (orval, 27.8b), donc fermée en production. Seules les
  // routes déclarées par `openapi()` y figurent, soit l'API d'admin — la seule qui ait un
  // client généré.
  if (config.nodeEnv !== "production") {
    app.doc("/documentation/json", {
      openapi: "3.0.0",
      info: { title: "SpaceSim admin API", version: "0.1.0" },
    });
  }

  registerAuthRoutes(app, engine);
  // Contenu publié au client joueur : cachable, sans authentification, hors du fil mesuré
  // par `universe.payload.test.ts` (chantier 45.4).
  registerContentRoutes(app, engine);
  // Toujours actif, y compris en production — la protection est le rôle du compte (`requires`),
  // pas l'environnement (contrairement à /dev/*).
  registerAdminRoutes(app, engine);
  // Triches de dev : jamais en production.
  if (opts.devRoutes ?? config.nodeEnv !== "production") {
    registerDevRoutes(app, engine);
  }
  registerWsRoutes(app, engine);
  if (clientsDir) registerClientPages(app, clientsDir);

  return app;
}
