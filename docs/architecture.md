# Architecture — référence profonde

Ce document couvre le détail technique de SpaceSim : inventaire réel des services, des
endpoints, de la configuration, des quirks d'environnement. Pour le *pourquoi* des décisions
structurantes, voir [`docs/adr/`](adr/). Pour la roadmap, voir [`docs/design.md`](design.md).
Pour la direction visuelle, voir [`docs/ui-brief.md`](ui-brief.md). `CLAUDE.md` reste le point
d'entrée court qui pointe ici pour le détail.

## Vue d'ensemble du monorepo

Workspaces pnpm, TypeScript partout :

- **`packages/shared`** — modèles, contenu (`content/`), génération d'univers
  (`universe.ts`), simulation pure et déterministe. Zéro dépendance runtime.
- **`packages/protocol`** — contrats HTTP/WS, schémas Zod, `admin.ts` (rôles/permissions).
  Dépend de `shared` ; jamais l'inverse.
- **`packages/ui`** — design system HUD (19 composants, CSS Modules), agnostique de
  `game-store`/`protocol`/du routeur. Direction visuelle itérée via **DesignSync** (projet
  claude.ai/design) : l'utilisateur y ajuste des cartes seed, les composants sont ensuite
  tirés (`list_files`/`get_file`) et implémentés en camelCase CSS Modules — le seed reste la
  référence visuelle, pas le gabarit d'implémentation littéral — puis repoussés en preview pour
  revue.
- **`apps/server`** — Hono + WebSocket, moteur de tick, Postgres (Drizzle en prod, PGlite en
  tests). Serveur autoritaire.
- **`apps/web`** — client joueur, React + Vite + React Router, port 5173. État poussé par
  WebSocket centralisé dans un store Zustand (`state/game-store.ts`), navigation par URL
  (6 onglets plats + carte en routes imbriquées `/map/galaxy/:id/system/:id/body/:id`,
  résolues par `hooks/useMapView.ts`). Une feature qui n'a qu'un seul consommateur d'une
  valeur la reçoit en prop depuis son parent ; une dérivation dupliquée (colonie active,
  système exploré…) passe par un sélecteur (`state/selectors.ts`,
  `useGameStore(selectXxx(...))`) plutôt qu'une chaîne de props.
- **`apps/admin`** — client d'administration, React + Vite + React Router, port 5174, sans
  WebSocket ni `zustand`.

## Services applicatifs (`apps/server/src/runtime/`)

`composeEngine()` (`runtime/composition.ts`, ~335 lignes) câble **16 services** + le
`TickRunner`, une fois au boot. Cycles de dépendances cassés par des fermetures paresseuses sur
des `let` non encore affectées — voir [ADR 0001](adr/0001-composition-explicite-sans-conteneur-di.md).

| Service | Domaine |
|---|---|
| `IndustryService` | Colonies, production, bâtiments, blueprints |
| `LogisticsService` | Missions, convois, ascenseur orbital, routes |
| `GatewayService` | Portails inter-galactiques |
| `ContractService` | Contrats de vente entre joueurs |
| `MarketService` | Comptoirs commerciaux PNJ, prix régionaux |
| `ExplorationService` | Découverte de systèmes, claims, croissance de l'univers |
| `FleetService` | Flottes, combat |
| `DiplomacyService` | Relations inter-empires, guerre |
| `ObjectiveService` | Objectifs/quêtes |
| `StationService` | Stations orbitales (voir détail ci-dessous) |
| `InboxService` | Journal d'événements d'empire, digest de reconnexion |
| `CorporationService` | Corporations, membres, rôles, coffre partagé, standings |
| `CommunicationService` | Canaux de discussion dérivés, courrier, silence |
| `OrderBookService` | Carnet d'ordres et avoirs déposés en station |
| `BootstrapService` | Amorçage d'univers/d'empire |
| `DevService` | Endpoints `/dev/*` (hors production) |

### `StationService` — une station n'est pas une colonie

Une station est une entité de premier rang distincte d'une colonie : elle orbite un corps sans
revendiquer de territoire (pas de claim système), possède sa propre grille de croissance
hexagonale (chantier 26, voir plus bas) et son propre accès marché inter-empire.

- `resolveTradeAccess` — validateur d'accès partagé : existence de la colonie/station,
  système découvert, distance de saut, politique diplomatique du propriétaire
  (`canTradeAtStation`) contre la relation du visiteur. Réutilisé tel quel par
  `IndustryService` pour le commerce de blueprints/vaisseaux.
- `setMarketPolicy` — action réservée au propriétaire : `marketAccess` (paliers
  diplomatiques) et `marketTaxRate` (0–1).
- `sellToStation`/`buyFromStation` — actions joueur, gardées par `resolveTradeAccess`, miroir
  de `MarketService.sellToTradingPost/buyFromTradingPost`.
- `buildZone`/`buildInstallation` — construction sur la grille hexagonale.

### CMS en DB (`runtime/content/`)

`content-service.ts` (`ensureContentSeeded()`, `loadContentBundle()`) couvre **13 domaines** :
warships, combatTuning, factions, buildings, ships, constants, techs, chassis, modules,
presets, milestones, zoneTypes, installations. **12 d'entre eux** ont une vue CRUD dédiée côté
admin (`ContentLayout.tsx`) — `combatTuning` est seedé/chargé mais n'a pas de vue admin propre.

## Conception de vaisseaux (Blueprint)

Pas de classes figées — un vaisseau est un `Blueprint` (châssis + modules), assemblé par le
joueur (`ShipDesigner`, onglet Chantier), résolu par `sim/design.ts`
(`resolveBlueprint`/`validateBlueprint`). Châssis (`content/chassis.ts`) = coque de base +
emplacements typés (`weapon`/`defense`/`propulsion`/`utility`) + budgets partagés
énergie/tonnage/calcul (EVE-like) + `domain` (`fleet` = flotte militaire, `colony` = pool
civil). Modules (`content/modules.ts`) débloqués par la recherche
(`EmpireEffects.unlockedChassis`/`unlockedModules`, dérivés de `requiresTech`). `sim/combat.ts`
et `sim/ships.ts` prennent des stats **injectées** (défaut : tables historiques `SHIPS`/
`WARSHIPS`, conservées pour la parité). Plans commercialisables en station PNJ
(`StationPanel`) : achat au catalogue (`PRESETS`, marge +40 %), revente de plan ou de vaisseau
assemblé (décote −50 %).

## Chantier 26 — grille hexagonale de croissance des stations

`packages/shared/src/sim/industry/station-layout.ts` : coordonnées axiales `{q, r}`
(`HexCoord`), 6 directions (`HEX_DIRECTIONS`). Le hub `(0,0)` est toujours occupé (jamais une
vraie zone). `computeGrowthPoints` retourne toutes les cellules vides adjacentes à une cellule
occupée — garantit une silhouette toujours connexe, jamais de zone flottante. Fonction pure,
partagée entre la validation serveur et le rendu client.

- `apps/web/src/StationDiagram.tsx` — rendu SVG de la grille : conversion axial→pixel
  (`hexPixelPosition`, formule hexagone pointy-top standard), jitter organique déterministe par
  cellule (RNG seedé), style visuel "gooey"/fusion de blobs, couleur de zone dérivée d'un hash
  stable de `zoneTypeId` (rend les types de zone créés en admin sans id codé en dur).
- `apps/web/src/StationBuildPicker.tsx` — panneau "quoi construire" sous le diagramme :
  sélection d'un type de zone pour un point de croissance, ou d'une installation pour une zone
  construite, avec vérification de coût/capacité (`canAffordStation`).

## `apps/admin` — structure réelle

4 onglets de navigation (`App.tsx`, `NAV_ITEMS`) : **Joueurs** (`/accounts`,
`AccountsListView`/`AccountDetailView` — gestion de comptes, les sanctions vivent dans
`AccountDetailView`, pas de vue dédiée), **Contenu** (`/content`, 12 sous-routes CRUD),
**Ops** (`/ops`, `OpsView` — santé du moteur), **Journal d'audit** (`/audit`,
`AuditLogView`).

## Comptes joueurs

Chaque joueur a un compte (e-mail + mot de passe) ; un compte possède un empire dans l'univers
partagé. Hash scrypt via `node:crypto` (aucune dépendance d'auth), sessions à jeton opaque en
DB (`apps/server/src/auth.ts`), jeton client en `localStorage`.

```
POST /auth/register  {"email", "password", "empireName"}  # crée le compte ET son empire
POST /auth/login     {"email", "password"}
POST /auth/logout                                          # en-tête Authorization: Bearer <token>
GET  /auth/me                                              # idem — session + empire courants
```

Le WebSocket exige une session : `/ws?session=<token>`, sinon fermeture avec le code `4001`
(le client repasse alors par l'écran de connexion). Le **premier** compte inscrit sur une base
neuve adopte l'empire amorcé au boot ; les suivants reçoivent un empire neuf. `apps/admin`
utilise les mêmes routes `/auth/*`, clé `localStorage` distincte
(`spacesim.admin.session`) — un compte admin est un compte joueur promu par `accounts.role`,
jamais un compte séparé.

## Endpoints

### `/dev/*` (hors production, 10 routes réelles)

```
POST /dev/grant        {"ore": 100, "science": 500}       # injecte des ressources (1re colonie)
POST /dev/fastforward  {"seconds": 3600}                  # avance le temps simulé (rejoue les ticks)
POST /dev/fundgateway  {"galaxyId": "gal-1", "leave": 40} # pré-finance un portail (reste `leave` à livrer)
POST /dev/spawnpirate  {"systemId": "gal-0-sys-3", "threat": 2} # repaire pirate (threat 1-3, défaut 2)
POST /dev/setfactionmood
POST /dev/triggerworldevent
POST /dev/spawnempire  {"name": "Colonia"}                # instancie un empire supplémentaire
POST /dev/spawnnpc
GET  /dev/empires                                          # résumé de tous les empires en mémoire
POST /dev/armfleet     {"empireId": "…", "systemId": "…", "ships": {…}} # arme une flotte (tests PvP)
```

`systemId` vide (`{}`) sur `spawnpirate` → repaire dans le système de la colonie mère.
`/dev/armfleet` sans `empireId` cible l'empire par défaut.

### `/api/admin/*`

Même socle de services applicatifs que l'API publique. Garde `requires(action)` sur
chaque route (`contract.test.ts` parcourt la spec et échoue si une route l'oublie), matrice `ROLE_PERMISSIONS`
(`packages/protocol/src/admin.ts`), audit des mutations (pas des lectures) dans
`admin_audit_log`.

## Configuration et durcissement prod (`apps/server/src/config.ts`)

Validé par Zod au premier import (erreurs lisibles immédiatement plutôt que des `undefined`
silencieux) : `PORT`, `DATABASE_URL` (`postgres://…` en prod, sinon `SPACESIM_DB`/chemin
PGlite), `NODE_ENV`, `LOG_LEVEL`, `CORS_ORIGIN`, `RATE_LIMIT_MAX`, `TRUST_PROXY`, `CLIENTS_DIR`, `DEV_ROUTES`,
`REGISTRATION_CLOSED`, `SPACESIM_BOOTSTRAP` — convention `z.enum(["0","1"])` pour les flags booléens. Les routes
`/dev/*` sont à double verrou : jamais actives en prod sauf `DEV_ROUTES=1` explicite.
Quotas, CORS, en-têtes de sécurité et taille de corps se posent dans `http/app.ts`. Les requêtes
ne sont pas journalisées, seulement les erreurs, et sans leur chaîne de requête : `/ws?session=`
porte un jeton.

Sauvegarde de l'univers officiel : `scripts/backup.sh` (`pg_dump -Fc`, horodaté) — voir
l'en-tête du script pour l'usage exact (y compris via `docker compose exec postgres` en dev, le
conteneur `app` n'ayant pas `pg_dump`). Restauration via `pg_restore --clean --if-exists`.

## Environnement Docker

Le CLI docker n'est pas toujours sur le PATH de l'hôte. Sur cette machine il y est, et le
binaire vit sous `C:\Program Files\Docker\Docker\resources\bin\docker.exe` — l'ancien chemin
sous `AppData\Local\Programs\DockerDesktop\` n'existe plus.

`docker compose up app` sert Postgres + serveur (3001) + web (5173) + admin (5174) — les trois
ports client sont exposés et documentés en tête de `docker-compose.yml`. `Dockerfile` part de
l'image officielle `ghcr.io/voidzero-dev/vite-plus`, épinglée à la version du CLI (chantier 48) :
`vp` y est déjà installé, et la version de Node vient de `devEngines` du `package.json` racine —
la MÊME source que la CI, au lieu des deux déclarations indépendantes d'avant (tag d'image
`node:26` / `node-version:` du workflow) que rien ne vérifiait. pnpm 12 épingle alors Node dans
le lockfile, avec intégrité par plateforme. `Dockerfile.e2e` l'étend avec les dépendances
système de Chromium (service `e2e` seulement, pour ne pas alourdir `app`/`test`/`typecheck` —
binaire installé au premier `docker compose run e2e`, caché dans le volume nommé
`playwright_browsers`).

Cette image tourne en utilisateur non-root `vp` (uid 1000). C'est un gain pour l'e2e — le bac à
sable de Chromium reste actif — mais Docker crée les volumes nommés appartenant à root :
`docker-entrypoint.sh` les réattribue une fois par volume, repéré par un fichier témoin. Le
témoin, plutôt qu'un test sur le propriétaire du dossier de tête, parce que le magasin pnpm vit
dans `node_modules/.pnpm-store` et qu'une tête déjà réattribuée peut garder des enfants root.
Deux volumes s'ajoutent : `vp_toolchain` (sinon Node serait retéléchargé à chaque `run`) et le
cache navigateur, passé de `/root` à `/home/vp`.

**Mise en production** (chantiers 49 et 52) : `Dockerfile.server` construit une seule image, qui
sert le jeu sur `/`, l'admin sur `/admin` et l'API. Les clients sont construits, le serveur
exécute ses SOURCES par `tsx` : voir
[ADR 0023](adr/0023-le-serveur-tourne-depuis-ses-sources.md) pour les six obstacles à un
bundle. Le service Compose `server_prod` (profil `prod`) la fait tourner contre le Postgres de
dev. `scripts/smoke-image.sh <image>` la prouve sur un Postgres jetable, en local comme en CI.

- **Amorçage** : `NODE_ENV=production` fait passer le boot par `GameEngine.load()`. Sur une base
  vide, le démarrage échoue ; créer l'univers demande `SPACESIM_BOOTSTRAP=1`, à retirer ensuite
  (le serveur refuse aussi de démarrer avec ce drapeau sur un univers existant).
- **Un seul serveur par univers** : `db/universe-lock.ts` prend un verrou consultatif Postgres
  avant toute écriture. Un second serveur attend trente secondes, puis renonce. Un serveur qui
  perd son verrou s'arrête. L'hébergeur ne doit donc pas faire se chevaucher deux versions.
- **Arrêt** : sur SIGTERM, le serveur ferme les connexions, écrit ce que la mémoire tient encore,
  puis sort. `node` est le processus principal de l'image pour recevoir ce signal.
- **`TRUST_PROXY=1`** derrière un proxy inverse, et seulement là : les quotas lisent alors la
  dernière adresse de `X-Forwarded-For`.

**Livraison** (chantier 52.6) : les PR se fusionnent dans `develop`, et `main` ne contient que des
versions publiées. `deploy.yml` construit l'image sur GitHub Actions, la pousse sur GHCR et
demande à Coolify de la tirer : `develop` met à jour `spacesim-dev`, une release met à jour la
production. Revenir en arrière, c'est relancer ce workflow à la main avec l'ancien tag. Dans
Coolify, l'application doit porter un nom de conteneur fixe : deux versions ne peuvent pas se
chevaucher (voir le verrou plus haut).

**Previews** (chantier 52.7) : Vercel construit le client joueur de chaque PR (`vercel.json`) et le
branche sur `spacesim-dev`, donc sur un vrai univers partagé. HTTP passe par une réécriture, le
WebSocket va directement au serveur (`VITE_WS_ORIGIN`), que Vercel ne relaie pas. Une PR qui
change aussi le serveur ou le protocole ne se juge donc pas sur sa preview.
`preview-cleanup.yml` ne garde que la dernière preview de chaque branche vivante.

Pas de Node/pnpm natif attendu sur l'hôte : `node_modules` vivent dans des volumes nommés
(binaires Linux isolés de l'hôte Windows) — **les huit paquets**, `packages/ui` et
`packages/i18n-config` ayant rejoint les six autres au chantier 49. Après un changement de dépendances, l'install se
relance au prochain `up`/`run` (lockfile figé). C'est aussi pourquoi aucun hook git n'est
installé : `vp hooks` poserait un hook qui s'exécute sur l'hôte, où `vp` n'existe pas. La
déclaration `staged` est prête dans `vite.config.ts`, le hook n'est pas posé.

**Édition locale (VS Code)** : sans Node/pnpm sur l'hôte, un VS Code ouvert directement sur le
dossier ne peut résoudre ni les imports `@spacesim/*` ni les dépendances externes.
`.devcontainer/devcontainer.json` référence le service `app` existant :
`Dev Containers: Reopen in Container` (extension `ms-vscode-remote.remote-containers`) attache
VS Code à ce conteneur, où le serveur TypeScript et l'extension Oxc trouvent les vraies
dépendances.
`shutdownAction: "none"` évite qu'une fermeture de VS Code n'arrête la pile.

Le bind mount hôte Windows → conteneur (Docker Desktop/WSL2) ne fait pas remonter les
événements fs de façon fiable : `tsx watch` et Vite ne voyaient aucune modification faite
depuis l'hôte. `CHOKIDAR_USEPOLLING`/`CHOKIDAR_INTERVAL` sur le service `app` forcent le
polling — le hot reload fonctionne, au prix d'une détection à ~300 ms plutôt qu'instantanée.

Migrations drizzle-kit (`apps/server/drizzle/`), appliquées automatiquement au boot : après un
changement de `src/db/schema.ts`, lancer `pnpm --filter @spacesim/server db:generate` et
committer la migration générée. Ne jamais modifier une migration déjà appliquée.
