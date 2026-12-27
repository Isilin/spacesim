import { createRoute } from "@hono/zod-openapi";
import {
  accountDetailResponseSchema,
  accountsListResponseSchema,
  accountsQuerySchema,
  applySanctionSchema,
  auditEntriesResponseSchema,
  errorResponseSchema,
  hasPermission,
  idParamSchema,
  opsEmpiresResponseSchema,
  opsHealthResponseSchema,
  SANCTION_ACTIONS,
} from "@spacesim/protocol";
import { accountDetail, listAccounts } from "../../../admin/accounts-query.js";
import {
  listAuditEntries,
  recordAuditEntry,
} from "../../../admin/audit-service.js";
import { applySanction } from "../../../admin/sanctions-service.js";
import { accountMuteStatus } from "../../../auth.js";
import type { GameEngine } from "../../../game.js";
import { accepts, createRouter, returns, type App } from "../../context.js";
import { registerContentRoutes } from "./content.js";
import { requires } from "./guard.js";

/**
 * Espace `/api/admin/*` (chantier 23.1) : garde de rôle sur chaque route (`requires`),
 * dans un routeur à part monté sous son préfixe. Contrairement à `/dev/*`, toujours actif — la protection est
 * le rôle du compte, pas l'environnement.
 */
export function registerAdminRoutes(app: App, engine: GameEngine): void {
  const admin = createRouter();

  // Route de fumée (chantier 23.1) : prouve tout le tuyau (session → rôle → DB) avant
  // qu'aucune fonctionnalité produit n'existe.
  admin.openapi(
    createRoute({
      method: "get",
      path: "/audit",
      middleware: requires("audit.read"),
      responses: { 200: returns(auditEntriesResponseSchema) },
    }),
    async (c) =>
      c.json(
        auditEntriesResponseSchema.parse({
          entries: await listAuditEntries(),
        }),
        200,
      ),
  );

  // Gestion joueurs (chantier 23.3) : recherche/liste + détail d'un compte. Un
  // paramètre malformé (ex. limit=abc) renvoie désormais un 400 Zod plutôt que de se
  // coercer silencieusement (chantier 27.8).
  admin.openapi(
    createRoute({
      method: "get",
      path: "/accounts",
      middleware: requires("account.view"),
      request: { query: accountsQuerySchema },
      responses: { 200: returns(accountsListResponseSchema) },
    }),
    async (c) => {
      const { query, limit, offset } = c.req.valid("query");
      const page = await listAccounts(engine, {
        query,
        limit: Math.min(limit ?? 50, 200),
        offset: offset ?? 0,
      });
      return c.json(accountsListResponseSchema.parse(page), 200);
    },
  );

  admin.openapi(
    createRoute({
      method: "get",
      path: "/accounts/{id}",
      middleware: requires("account.view"),
      request: { params: idParamSchema },
      responses: {
        200: returns(accountDetailResponseSchema),
        404: returns(errorResponseSchema),
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const detail = await accountDetail(engine, id);
      if (!detail) return c.json({ error: "Compte inconnu" }, 404);
      return c.json(accountDetailResponseSchema.parse(detail), 200);
    },
  );

  // Sanctions (chantier 23.4) : `requires("account.warn")` n'est que le seuil
  // d'entrée sur la route (le moins sévère des 5 genres) — le genre réellement demandé
  // est revérifié individuellement contre `SANCTION_ACTIONS` juste après, pour que la
  // matrice de permissions reste la seule source de vérité même si un rôle futur
  // n'obtient pas tous les genres de sanction.
  admin.openapi(
    createRoute({
      method: "post",
      path: "/accounts/{id}/sanctions",
      middleware: requires("account.warn"),
      request: { params: idParamSchema, body: accepts(applySanctionSchema) },
      responses: {
        200: returns(accountDetailResponseSchema),
        403: returns(errorResponseSchema),
        404: returns(errorResponseSchema),
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const { kind, reason, durationMs } = c.req.valid("json");
      const actor = c.var.adminAccount;
      const action = SANCTION_ACTIONS[kind];
      if (!hasPermission(actor.role, action)) {
        return c.json({ error: "Action non autorisée pour ce rôle" }, 403);
      }
      const target = await accountDetail(engine, id);
      if (!target) return c.json({ error: "Compte inconnu" }, 404);

      await applySanction({
        accountId: id,
        kind,
        reason,
        actorAccountId: actor.id,
        actorEmail: actor.email,
        durationMs,
      });
      // Effet immédiat sur un joueur déjà connecté : sans cette ligne, un spammeur
      // continuerait de parler jusqu'à sa prochaine reconnexion (chantier 32.16).
      if (kind === "mute" || kind === "unmute") {
        const mute = await accountMuteStatus(id);
        engine.setMuted(
          id,
          mute.muted ? (mute.expiresAt ?? Number.POSITIVE_INFINITY) : null,
        );
      }
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action,
        targetType: "account",
        targetId: id,
        reason,
      });
      const updated = await accountDetail(engine, id);
      if (!updated) return c.json({ error: "Compte inconnu" }, 404);
      return c.json(accountDetailResponseSchema.parse(updated), 200);
    },
  );

  registerContentRoutes(admin, engine);

  // Tableau de bord ops (chantier 23.12) : additif, réservé à "admin" — pas de mutation,
  // donc pas d'audit. `/ops/empires` délègue à `devEmpireSummaries()` (déjà utilisé par
  // `/dev/empires`, même forme) ; `/ops/health` expose tick/flush/croissance de l'univers,
  // jusqu'ici visibles seulement dans les logs.
  admin.openapi(
    createRoute({
      method: "get",
      path: "/ops/empires",
      middleware: requires("ops.read"),
      responses: { 200: returns(opsEmpiresResponseSchema) },
    }),
    (c) =>
      c.json(
        opsEmpiresResponseSchema.parse({
          empires: engine.devEmpireSummaries(),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "get",
      path: "/ops/health",
      middleware: requires("ops.read"),
      responses: { 200: returns(opsHealthResponseSchema) },
    }),
    (c) => c.json(opsHealthResponseSchema.parse(engine.opsHealth()), 200),
  );
  app.route("/api/admin", admin);
}
