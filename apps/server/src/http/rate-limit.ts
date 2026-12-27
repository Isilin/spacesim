import type { MiddlewareHandler } from "hono";
import { clientIp, type AppEnv } from "./context.js";

const WINDOW_MS = 60_000;

/**
 * Quota par IP sur une fenêtre fixe d'une minute. En mémoire : un univers n'a qu'un serveur, et
 * un compteur perdu au redémarrage ne coûte rien. Chaque appel crée un compteur distinct.
 */
export function rateLimit(max: number): MiddlewareHandler<AppEnv> {
  const hits = new Map<string, { count: number; resetAt: number }>();
  let sweepAt = 0;
  return async (c, next) => {
    const now = Date.now();
    // Sans balayage, chaque adresse vue une fois resterait en mémoire à jamais.
    if (now >= sweepAt) {
      for (const [ip, hit] of hits) if (now >= hit.resetAt) hits.delete(ip);
      sweepAt = now + WINDOW_MS;
    }
    const ip = clientIp(c);
    let hit = hits.get(ip);
    if (!hit || now >= hit.resetAt) {
      hit = { count: 0, resetAt: now + WINDOW_MS };
      hits.set(ip, hit);
    }
    hit.count++;
    const resetSeconds = Math.ceil((hit.resetAt - now) / 1000);
    c.header("x-ratelimit-limit", String(max));
    c.header("x-ratelimit-remaining", String(Math.max(0, max - hit.count)));
    c.header("x-ratelimit-reset", String(resetSeconds));
    if (hit.count > max) {
      c.header("retry-after", String(resetSeconds));
      return c.json(
        { error: `Trop de requêtes, réessayer dans ${resetSeconds} s` },
        429,
      );
    }
    await next();
  };
}
