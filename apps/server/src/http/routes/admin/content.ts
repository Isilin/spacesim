import { createRoute } from "@hono/zod-openapi";
import {
  astroListResponseSchema,
  astroParamsSchema,
  buildingsListResponseSchema,
  chassisListResponseSchema,
  constantsListResponseSchema,
  errorResponseSchema,
  factionsListResponseSchema,
  idParamSchema,
  installationsListResponseSchema,
  keyParamSchema,
  milestonesListResponseSchema,
  modulesListResponseSchema,
  presetsListResponseSchema,
  shipsListResponseSchema,
  techsListResponseSchema,
  upsertAstroSchema,
  upsertBuildingSchema,
  upsertChassisSchema,
  upsertConstantSchema,
  upsertFactionSchema,
  upsertInstallationSchema,
  upsertMilestoneSchema,
  upsertModuleSchema,
  upsertPresetSchema,
  upsertShipSchema,
  upsertTechSchema,
  upsertWarshipSchema,
  upsertZoneTypeSchema,
  warshipsListResponseSchema,
  zoneTypesListResponseSchema,
} from "@spacesim/protocol";
import {
  ASTRO_FAMILIES,
  BUILDING_IDS,
  DEFAULT_BALANCE,
  validateTree,
  type AstroFamily,
  type AstroOverrides,
  type BuildingId,
} from "@spacesim/shared";
import { recordAuditEntry } from "../../../admin/audit-service.js";
import type { GameEngine } from "../../../game.js";
import { ContentRepository } from "../../../runtime/content/content-repository.js";
import { techDefsFromContent } from "../../../runtime/content/content-service.js";
import type {
  ContentBuilding,
  ContentChassis,
  ContentConstant,
  ContentFaction,
  ContentInstallation,
  ContentMilestone,
  ContentModule,
  ContentPreset,
  ContentShip,
  ContentTech,
  ContentWarship,
  ContentZoneType,
} from "../../../runtime/content/content-types.js";
import { accepts, returns, type App } from "../../context.js";
import { requires } from "./guard.js";

const repo = new ContentRepository();

/**
 * Routes `/api/admin/content/*` (chantier 23.5+) : un domaine à la fois, en commençant
 * par les vaisseaux de guerre. `admin.put(".../<domaine>/:id")` fait office de
 * create-ou-update (upsert) : pas de `POST` séparé, l'id est choisi par l'admin (une
 * chaîne lisible, pas un UUID serveur) — permet de créer une entrée neuve sans mécanique
 * dédiée (chantier 23, « conséquence assumée » de la décision 1).
 */
export function registerContentRoutes(admin: App, engine: GameEngine): void {
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/warships",
      middleware: requires("content.warships.read"),
      responses: { 200: returns(warshipsListResponseSchema) },
    }),
    (c) =>
      c.json(
        warshipsListResponseSchema.parse({
          warships: Object.values(engine.content.warships),
        }),
        200,
      ),
  );

  // Réglages de combat au-delà des stats par vaisseau (chantier 23.5) : exposé en
  // lecture pour l'instant, l'édition (matrice de triangle + directives) reste hors
  // périmètre de ce sous-chantier — voir docs/design.md.
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/combat-tuning",
      middleware: requires("content.warships.read"),
      responses: { 200: { description: "Default Response" } },
    }),
    (c) => c.json(engine.content.combatTuning, 200),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/warships/{id}",
      middleware: requires("content.warships.write"),
      request: { params: idParamSchema, body: accepts(upsertWarshipSchema) },
      responses: { 200: returns(warshipsListResponseSchema) },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const isNew = !(id in engine.content.warships);
      const warship: ContentWarship = { id, ...c.req.valid("json") };
      await repo.saveWarship(warship);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.warships.write",
        targetType: "content_warship",
        targetId: id,
        reason: isNew ? "création" : "modification",
      });
      return c.json(
        warshipsListResponseSchema.parse({
          warships: Object.values(engine.content.warships),
        }),
        200,
      );
    },
  );

  // Factions (chantier 23.6) : même recette que les vaisseaux de guerre.
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/factions",
      middleware: requires("content.factions.read"),
      responses: { 200: returns(factionsListResponseSchema) },
    }),
    (c) =>
      c.json(
        factionsListResponseSchema.parse({
          factions: Object.values(engine.content.factions),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/factions/{id}",
      middleware: requires("content.factions.write"),
      request: { params: idParamSchema, body: accepts(upsertFactionSchema) },
      responses: { 200: returns(factionsListResponseSchema) },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const isNew = !(id in engine.content.factions);
      const faction: ContentFaction = { id, ...c.req.valid("json") };
      await repo.saveFaction(faction);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.factions.write",
        targetType: "content_faction",
        targetId: id,
        reason: isNew ? "création" : "modification",
      });
      return c.json(
        factionsListResponseSchema.parse({
          factions: Object.values(engine.content.factions),
        }),
        200,
      );
    },
  );

  // Bâtiments (chantier 23.7) : même recette, sauf l'id — `BUILDING_IDS` reste un tuple
  // fermé pour cette passe (voir packages/protocol/src/content.ts), la route refuse donc
  // un id qui n'en fait pas partie plutôt que de créer une entrée inutilisable en jeu.
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/buildings",
      middleware: requires("content.buildings.read"),
      responses: { 200: returns(buildingsListResponseSchema) },
    }),
    (c) =>
      c.json(
        buildingsListResponseSchema.parse({
          buildings: Object.values(engine.content.buildings),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/buildings/{id}",
      middleware: requires("content.buildings.write"),
      request: { params: idParamSchema, body: accepts(upsertBuildingSchema) },
      responses: {
        200: returns(buildingsListResponseSchema),
        400: returns(errorResponseSchema),
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      if (!(BUILDING_IDS as readonly string[]).includes(id)) {
        return c.json(
          {
            error:
              "Id de bâtiment inconnu — la création n'est pas prise en charge pour ce domaine",
          },
          400,
        );
      }
      const building: ContentBuilding = {
        id: id as BuildingId,
        ...c.req.valid("json"),
      };
      await repo.saveBuilding(building);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.buildings.write",
        targetType: "content_building",
        targetId: id,
        reason: "modification",
      });
      return c.json(
        buildingsListResponseSchema.parse({
          buildings: Object.values(engine.content.buildings),
        }),
        200,
      );
    },
  );

  // Vaisseaux civils historiques (chantier 23.8) : même recette que les vaisseaux de
  // guerre/factions (id libre, id-minting).
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/ships",
      middleware: requires("content.ships.read"),
      responses: { 200: returns(shipsListResponseSchema) },
    }),
    (c) =>
      c.json(
        shipsListResponseSchema.parse({
          ships: Object.values(engine.content.ships),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/ships/{id}",
      middleware: requires("content.ships.write"),
      request: { params: idParamSchema, body: accepts(upsertShipSchema) },
      responses: { 200: returns(shipsListResponseSchema) },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const isNew = !(id in engine.content.ships);
      const ship: ContentShip = { id, ...c.req.valid("json") };
      await repo.saveShip(ship);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.ships.write",
        targetType: "content_ship",
        targetId: id,
        reason: isNew ? "création" : "modification",
      });
      return c.json(
        shipsListResponseSchema.parse({
          ships: Object.values(engine.content.ships),
        }),
        200,
      );
    },
  );

  // Constantes d'équilibrage (chantier 23.8) : même recette que les bâtiments — la clé
  // doit être un des champs de BalanceConstants, pas un id libre (pas d'id-minting).
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/constants",
      middleware: requires("content.constants.read"),
      responses: { 200: returns(constantsListResponseSchema) },
    }),
    (c) =>
      c.json(
        constantsListResponseSchema.parse({
          constants: Object.values(engine.content.constants),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/constants/{key}",
      middleware: requires("content.constants.write"),
      request: { params: keyParamSchema, body: accepts(upsertConstantSchema) },
      responses: {
        200: returns(constantsListResponseSchema),
        400: returns(errorResponseSchema),
      },
    }),
    async (c) => {
      const { key } = c.req.valid("param");
      if (!(key in DEFAULT_BALANCE)) {
        return c.json(
          {
            error:
              "Clé de constante inconnue — la création n'est pas prise en charge pour ce domaine",
          },
          400,
        );
      }
      const constant: ContentConstant = { key, ...c.req.valid("json") };
      await repo.saveConstant(constant);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.constants.write",
        targetType: "content_constant",
        targetId: key,
        reason: "modification",
      });
      return c.json(
        constantsListResponseSchema.parse({
          constants: Object.values(engine.content.constants),
        }),
        200,
      );
    },
  );

  // Arbre de recherche (chantier 23.9) : id libre (id-minting), mais chaque écriture
  // rejoue `validateTree` sur la table candidate (prérequis inconnus, cycles) — le même
  // garde-fou que le contrôle d'intégrité en CI, appliqué ici à l'admin en direct.
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/techs",
      middleware: requires("content.techs.read"),
      responses: { 200: returns(techsListResponseSchema) },
    }),
    (c) =>
      c.json(
        techsListResponseSchema.parse({
          techs: Object.values(engine.content.techs),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/techs/{id}",
      middleware: requires("content.techs.write"),
      request: { params: idParamSchema, body: accepts(upsertTechSchema) },
      responses: {
        200: returns(techsListResponseSchema),
        400: returns(errorResponseSchema),
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const isNew = !(id in engine.content.techs);
      const tech: ContentTech = { id, ...c.req.valid("json") };
      const candidate = { ...engine.content.techs, [id]: tech };
      const problems = validateTree(techDefsFromContent(candidate));
      if (problems.length > 0) {
        return c.json({ error: problems[0] ?? "Requête invalide" }, 400);
      }
      await repo.saveTech(tech);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.techs.write",
        targetType: "content_tech",
        targetId: id,
        reason: isNew ? "création" : "modification",
      });
      return c.json(
        techsListResponseSchema.parse({
          techs: Object.values(engine.content.techs),
        }),
        200,
      );
    },
  );

  // Châssis + modules (chantier 23.10) : id libre (id-minting), même recette que les
  // vaisseaux/techs. Domaine le plus risqué de la vague — `sim/industry/design.ts`
  // n'avait aucune injection avant ce chantier.
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/chassis",
      middleware: requires("content.chassis.read"),
      responses: { 200: returns(chassisListResponseSchema) },
    }),
    (c) =>
      c.json(
        chassisListResponseSchema.parse({
          chassis: Object.values(engine.content.chassis),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/chassis/{id}",
      middleware: requires("content.chassis.write"),
      request: { params: idParamSchema, body: accepts(upsertChassisSchema) },
      responses: { 200: returns(chassisListResponseSchema) },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const isNew = !(id in engine.content.chassis);
      const chassis: ContentChassis = { id, ...c.req.valid("json") };
      await repo.saveChassis(chassis);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.chassis.write",
        targetType: "content_chassis",
        targetId: id,
        reason: isNew ? "création" : "modification",
      });
      return c.json(
        chassisListResponseSchema.parse({
          chassis: Object.values(engine.content.chassis),
        }),
        200,
      );
    },
  );

  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/modules",
      middleware: requires("content.modules.read"),
      responses: { 200: returns(modulesListResponseSchema) },
    }),
    (c) =>
      c.json(
        modulesListResponseSchema.parse({
          modules: Object.values(engine.content.modules),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/modules/{id}",
      middleware: requires("content.modules.write"),
      request: { params: idParamSchema, body: accepts(upsertModuleSchema) },
      responses: { 200: returns(modulesListResponseSchema) },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const isNew = !(id in engine.content.modules);
      const module: ContentModule = { id, ...c.req.valid("json") };
      await repo.saveModule(module);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.modules.write",
        targetType: "content_module",
        targetId: id,
        reason: isNew ? "création" : "modification",
      });
      return c.json(
        modulesListResponseSchema.parse({
          modules: Object.values(engine.content.modules),
        }),
        200,
      );
    },
  );

  // Presets (chantier 23.11) : id libre, un preset n'est qu'un couple châssis/modules déjà
  // validé par les tables injectables de 23.10 — pas de garde-fou dédié à rejouer ici.
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/presets",
      middleware: requires("content.presets.read"),
      responses: { 200: returns(presetsListResponseSchema) },
    }),
    (c) =>
      c.json(
        presetsListResponseSchema.parse({
          presets: Object.values(engine.content.presets),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/presets/{id}",
      middleware: requires("content.presets.write"),
      request: { params: idParamSchema, body: accepts(upsertPresetSchema) },
      responses: { 200: returns(presetsListResponseSchema) },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const isNew = !(id in engine.content.presets);
      const preset: ContentPreset = { id, ...c.req.valid("json") };
      await repo.savePreset(preset);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.presets.write",
        targetType: "content_preset",
        targetId: id,
        reason: isNew ? "création" : "modification",
      });
      return c.json(
        presetsListResponseSchema.parse({
          presets: Object.values(engine.content.presets),
        }),
        200,
      );
    },
  );

  // Jalons (chantier 23.11) : id libre, mais `metric` reste un enum fermé (voir
  // packages/protocol/src/content.ts) — dernier domaine de la première vague de contenu.
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/milestones",
      middleware: requires("content.milestones.read"),
      responses: { 200: returns(milestonesListResponseSchema) },
    }),
    (c) =>
      c.json(
        milestonesListResponseSchema.parse({
          milestones: Object.values(engine.content.milestones),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/milestones/{id}",
      middleware: requires("content.milestones.write"),
      request: { params: idParamSchema, body: accepts(upsertMilestoneSchema) },
      responses: { 200: returns(milestonesListResponseSchema) },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const isNew = !(id in engine.content.milestones);
      const milestone: ContentMilestone = { id, ...c.req.valid("json") };
      await repo.saveMilestone(milestone);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.milestones.write",
        targetType: "content_milestone",
        targetId: id,
        reason: isNew ? "création" : "modification",
      });
      return c.json(
        milestonesListResponseSchema.parse({
          milestones: Object.values(engine.content.milestones),
        }),
        200,
      );
    },
  );

  // Types de zone de station orbitale (chantier 24.7) : id libre, même recette que
  // châssis/modules.
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/zone-types",
      middleware: requires("content.zoneTypes.read"),
      responses: { 200: returns(zoneTypesListResponseSchema) },
    }),
    (c) =>
      c.json(
        zoneTypesListResponseSchema.parse({
          zoneTypes: Object.values(engine.content.zoneTypes),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/zone-types/{id}",
      middleware: requires("content.zoneTypes.write"),
      request: { params: idParamSchema, body: accepts(upsertZoneTypeSchema) },
      responses: { 200: returns(zoneTypesListResponseSchema) },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const isNew = !(id in engine.content.zoneTypes);
      const zoneType: ContentZoneType = { id, ...c.req.valid("json") };
      await repo.saveZoneType(zoneType);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.zoneTypes.write",
        targetType: "content_zone_type",
        targetId: id,
        reason: isNew ? "création" : "modification",
      });
      return c.json(
        zoneTypesListResponseSchema.parse({
          zoneTypes: Object.values(engine.content.zoneTypes),
        }),
        200,
      );
    },
  );

  // Installations de station orbitale (chantier 24.7) : id libre, `zoneType` référence
  // un type de zone par son id, non vérifié contre `content.zoneTypes` ici (même choix
  // que `unlockBuildings` sur les techs — une faute de frappe ne débloquerait simplement
  // rien de reconnu, sans casser l'écriture).
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/installations",
      middleware: requires("content.installations.read"),
      responses: { 200: returns(installationsListResponseSchema) },
    }),
    (c) =>
      c.json(
        installationsListResponseSchema.parse({
          installations: Object.values(engine.content.installations),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/installations/{id}",
      middleware: requires("content.installations.write"),
      request: {
        params: idParamSchema,
        body: accepts(upsertInstallationSchema),
      },
      responses: { 200: returns(installationsListResponseSchema) },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const isNew = !(id in engine.content.installations);
      const installation: ContentInstallation = { id, ...c.req.valid("json") };
      await repo.saveInstallation(installation);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.installations.write",
        targetType: "content_installation",
        targetId: id,
        reason: isNew ? "création" : "modification",
      });
      return c.json(
        installationsListResponseSchema.parse({
          installations: Object.values(engine.content.installations),
        }),
        200,
      );
    },
  );

  // Catalogues astronomiques (chantier 45.4). Deux différences avec les douze domaines
  // précédents, toutes deux venues de l'ADR 0021.
  //
  // La ressource est une PAIRE (famille, id), pas un id : « icy » nomme une lune de glace
  // et une ceinture glacée, dans deux catalogues sans rapport.
  //
  // Et le corps est un CORRECTIF, pas une entrée : `upsertAstroSchema` n'accepte que la
  // moitié « effets », si bien qu'une requête tentant de corriger une entrée de génération
  // est refusée par le contrat avant d'atteindre la base. La frontière de l'ADR n'est donc
  // pas une convention à respecter, c'est une validation.
  admin.openapi(
    createRoute({
      method: "get",
      path: "/content/astro",
      middleware: requires("content.astro.read"),
      responses: { 200: returns(astroListResponseSchema) },
    }),
    (c) =>
      c.json(
        astroListResponseSchema.parse({
          astro: astroRows(engine.content.astro),
        }),
        200,
      ),
  );

  admin.openapi(
    createRoute({
      method: "put",
      path: "/content/astro/{family}/{id}",
      middleware: requires("content.astro.write"),
      request: { params: astroParamsSchema, body: accepts(upsertAstroSchema) },
      responses: { 200: returns(astroListResponseSchema) },
    }),
    async (c) => {
      const { family, id } = c.req.valid("param");
      // `family` arrive en double — dans le chemin et dans le corps, où le schéma en fait
      // le discriminant. Le chemin fait foi, et le corps ne garde que le correctif.
      const { family: _bodyFamily, ...payload } = c.req.valid("json");
      const isNew = !(id in (engine.content.astro[family] ?? {}));
      await repo.saveAstro(family, id, payload);
      await engine.loadContent();

      const actor = c.var.adminAccount;
      await recordAuditEntry({
        actorAccountId: actor.id,
        actorEmail: actor.email,
        action: "content.astro.write",
        targetType: "content_astro",
        targetId: `${family}/${id}`,
        reason: isNew ? "création" : "modification",
      });
      return c.json(
        astroListResponseSchema.parse({
          astro: astroRows(engine.content.astro),
        }),
        200,
      );
    },
  );
}

/** Aplatit les surcharges en lignes, la forme que l'admin liste et édite. */
function astroRows(
  overrides: AstroOverrides,
): { family: AstroFamily; id: string; payload: Record<string, unknown> }[] {
  return ASTRO_FAMILIES.flatMap((family) =>
    Object.entries(overrides[family] ?? {}).map(([id, payload]) => ({
      family,
      id,
      payload: payload as Record<string, unknown>,
    })),
  );
}
