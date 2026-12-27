import { purgeExpiredSessions } from "./auth.js";
import { config } from "./config.js";
import { db, runMigrations } from "./db/index.js";
import { lockUniverse } from "./db/universe-lock.js";
import { GameEngine } from "./game.js";
import { buildApp } from "./http/app.js";
import { listen } from "./http/server.js";

// Avant toute écriture, migrations comprises.
const releaseUniverse = await lockUniverse(config.databaseUrl, (reason) => {
  console.error(`[server] verrou de l'univers perdu (${reason}), arrêt`);
  process.exit(1);
});

// Migrations appliquées explicitement au tout début du boot (chantier 20.1) — plus
// un effet de bord de l'import de `db/index.ts`.
await runMigrations(config.databaseUrl, db);

/**
 * Boot prod : jamais de bootstrap implicite (chantier 20.4). `load()` lève sur une
 * base vierge — un serveur officiel mal configuré doit planter, pas repartir de
 * zéro. `SPACESIM_BOOTSTRAP=1` est le geste conscient, unique dans la vie du
 * serveur, qui crée l'univers officiel. Dev/tests gardent `loadOrBootstrap()`.
 */
const engine =
  config.nodeEnv === "production"
    ? config.bootstrap
      ? await GameEngine.bootstrapNewUniverse()
      : await GameEngine.load()
    : await GameEngine.loadOrBootstrap();
// Population PNJ (chantier 14) : distinct de `load()`, idempotent — jamais doublé
// au redémarrage, backfillé si absent sur une partie créée avant ce chantier.
engine.ensureNpcPopulation();
engine.start();
await purgeExpiredSessions();

const server = await listen(buildApp(engine), {
  port: config.port,
  host: config.host,
});
console.log(
  `[server] http://${config.host}:${config.port} — partie ${engine.game.id} (seed ${engine.game.seed}), tick ${engine.game.tick}`,
);

/**
 * Arrêt propre. Couper net ne corrompt rien, mais perd ce que la mémoire n'a pas encore écrit
 * (ADR 0003). D'abord plus aucune commande ni aucun tick, ensuite seulement la dernière écriture.
 */
let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`[server] ${signal} reçu, arrêt`);
  engine.stop();
  await server.close();
  await engine.flush();
  const { tick, lastFlushError } = engine.opsHealth();
  await releaseUniverse();
  if (lastFlushError) {
    console.error(`[server] dernière écriture échouée : ${lastFlushError}`);
    process.exit(1);
  }
  console.log(`[server] arrêté au tick ${tick}, tout est écrit`);
  process.exit(0);
}
process.on("SIGTERM", (signal) => void shutdown(signal));
process.on("SIGINT", (signal) => void shutdown(signal));
