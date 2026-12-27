import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";
import { isPostgresUrl } from "./migrator.js";

/** « SPAC » en ASCII : la clé est propre à la base, il suffit qu'elle ne change jamais. */
const LOCK_KEY = 0x53504143;
/** Un déploiement chevauche l'arrêt de l'ancien serveur : on lui laisse le temps de finir. */
const WAIT_MS = 30_000;
const RETRY_MS = 1_000;

/**
 * Garantit qu'un seul serveur fait vivre l'univers. La RAM fait autorité (ADR 0003) : deux
 * serveurs sur la même base s'écraseraient l'un l'autre, sans qu'aucune erreur ne le signale.
 *
 * Le verrou appartient à la connexion : Postgres le rend seul si le processus meurt. S'il est
 * perdu alors que le processus vit, `onLost` doit arrêter le serveur, qui n'a plus le droit
 * d'écrire. PGlite est embarqué dans le processus et n'en a pas besoin.
 *
 * @returns de quoi rendre le verrou.
 */
export async function lockUniverse(
  url: string,
  onLost: (reason: string) => void,
): Promise<() => Promise<void>> {
  if (!isPostgresUrl(url)) return async () => {};

  const client = new Client({ connectionString: url, keepAlive: true });
  let released = false;
  const lost = (reason: string) => {
    if (released) return;
    released = true;
    onLost(reason);
  };
  client.on("error", (err) => lost(err.message));
  client.on("end", () => lost("connexion fermée"));
  await client.connect();

  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const { rows } = await client.query<{ locked: boolean }>(
      "select pg_try_advisory_lock($1) as locked",
      [LOCK_KEY],
    );
    if (rows[0]?.locked) break;
    if (Date.now() >= deadline) {
      released = true;
      await client.end();
      throw new Error("Un autre serveur fait déjà vivre cet univers");
    }
    await sleep(RETRY_MS);
  }

  return async () => {
    released = true;
    await client.end();
  };
}
