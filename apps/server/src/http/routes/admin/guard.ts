import type { AdminActionId } from "@spacesim/protocol";
import { hasPermission } from "@spacesim/protocol";
import { createMiddleware } from "hono/factory";
import { bearerToken, resolveSession } from "../../../auth.js";
import type { AppEnv } from "../../context.js";

/**
 * Garde de chaque route `/api/admin/*` (chantier 23.1) : résout la session comme `/auth/*`
 * (même `resolveSession`/`bearerToken`), puis vérifie le rôle contre l'action nommée ici.
 *
 * Se pose sur CHAQUE route, avec son action. Un oubli laisserait la route ouverte : le test
 * « toute route admin refuse un joueur » parcourt la spec et le rattrape.
 */
export const requires = (action: AdminActionId) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const account = await resolveSession(
      bearerToken(c.req.header("authorization")),
    );
    if (!account) return c.json({ error: "Session invalide" }, 401);
    if (!hasPermission(account.role, action)) {
      return c.json({ error: "Action non autorisée pour ce rôle" }, 403);
    }
    c.set("adminAccount", account);
    await next();
  });
