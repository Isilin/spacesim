import {
  bearerToken,
  login,
  register,
  resolveSession,
  revokeSession,
  type AuthResult,
} from "../../auth.js";
import { config } from "../../config.js";
import type { GameEngine } from "../../game.js";
import { clientIp, readBody, type App } from "../context.js";
import { rateLimit } from "../rate-limit.js";

/** Corps de réponse commun à l'inscription et à la connexion. */
function authPayload(
  engine: GameEngine,
  result: Extract<AuthResult, { ok: true }>,
) {
  const empire = engine.empireForAccount(result.account.id);
  return {
    token: result.token,
    expiresAt: result.expiresAt,
    email: result.account.email,
    // Exposé pour le client admin (chantier 23.2) : vérif de rôle côté UX uniquement, la
    // vraie frontière reste le garde serveur (`adminGuard`) sur chaque route /api/admin/*.
    role: result.account.role,
    empire: empire
      ? { id: empire.id, name: empire.name, color: empire.color }
      : null,
  };
}

// ── Comptes (chantier 8) ─────────────────────────────────────────────────────
export function registerAuthRoutes(app: App, engine: GameEngine): void {
  // Quota strict (chantier 20.5), un compteur par route, en plus du blocage par IP déjà
  // géré par `auth.ts` (`isRateLimited`, sur les échecs seulement).
  const strict = () => rateLimit(config.authRateLimitMax);

  app.post("/auth/register", strict(), async (c) => {
    if (config.registrationClosed)
      return c.json({ error: "Les inscriptions sont fermées" }, 403);
    const { email, password, empireName } = await readBody<{
      email: string;
      password: string;
      empireName: string;
    }>(c);
    const result = await register(email ?? "", password ?? "", clientIp(c));
    if (!result.ok) return c.json({ error: result.error }, 400);
    // L'empire naît avec le compte : une inscription = un empire dans l'univers partagé.
    if (!engine.createEmpireForAccount(result.account.id, empireName)) {
      return c.json(
        {
          error: "Univers plein — aucune planète d'accueil disponible",
        },
        503,
      );
    }
    return c.json(authPayload(engine, result));
  });

  app.post("/auth/login", strict(), async (c) => {
    const { email, password, locale } = await readBody<{
      email: string;
      password: string;
      locale: string;
    }>(c);
    const result = await login(
      email ?? "",
      password ?? "",
      clientIp(c),
      locale,
    );
    if (!result.ok) return c.json({ error: result.error }, 401);
    // Compte sans empire (partie réinitialisée sous lui) : on lui en refait un.
    if (!engine.empireForAccount(result.account.id)) {
      engine.createEmpireForAccount(result.account.id);
    }
    return c.json(authPayload(engine, result));
  });

  app.post("/auth/logout", async (c) => {
    const token = bearerToken(c.req.header("authorization"));
    if (token) await revokeSession(token);
    return c.json({ ok: true });
  });

  app.get("/auth/me", async (c) => {
    const account = await resolveSession(
      bearerToken(c.req.header("authorization")),
    );
    if (!account) return c.json({ error: "Session expirée" }, 401);
    const empire = engine.empireForAccount(account.id);
    return c.json({
      email: account.email,
      role: account.role,
      empire: empire
        ? { id: empire.id, name: empire.name, color: empire.color }
        : null,
    });
  });
}
