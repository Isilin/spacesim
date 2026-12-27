# 0025 — Hono comme couche HTTP, et aucun framework applicatif

## Statut

Accepté — remplace [0005](0005-effect-ts-en-conditions-reelles.md)

## Contexte

L'ADR 0005 ouvrait une trajectoire en trois temps : apprendre Effect.ts dans le code réel
(chantier 28), puis AdonisJS (chantier 29), puis remplacer `composeEngine` par leur conteneur
(chantier 30). Elle n'a jamais dépassé un essai local de trois lignes, non committé, dans
`canAfford` — et cet essai cassait la règle qu'il réécrivait : un `Effect` est toujours vrai
dans un `if`, donc toute construction devenait gratuite.

Depuis, le contexte a changé par le bas. Les autres projets de la même équipe tournent sur Hono,
livrés par GitHub Actions vers GHCR puis Coolify, sur un VPS partagé. SpaceSim est le seul à
porter Fastify, avec ses greffons, ses types et ses pièges propres.

Ce que Fastify faisait ici est mince : cinquante-trois routes, un WebSocket, cinq greffons. Toute
la simulation vit dans `GameEngine`, qui ne connaît pas HTTP.

## Décision

1. **Effect.ts et AdonisJS sont abandonnés.** Les chantiers 28, 29 et 30 sont clos sans suite.
   L'[ADR 0001](0001-composition-explicite-sans-conteneur-di.md) reste donc en vigueur sans
   réserve, et `packages/shared` garde sa propriété « zéro dépendance runtime ».
2. **Hono remplace Fastify** pour les routes HTTP et le WebSocket : `hono`,
   `@hono/node-server` (dont `upgradeWebSocket`, sur `ws`) et `@hono/zod-openapi`.
3. **Zod reste la source de vérité** des contrats, dans `packages/protocol`. La spec OpenAPI se
   dérive des mêmes schémas, et le client admin se régénère par orval comme avant.
4. **Le contrat observable ne change pas.** Des tests de caractérisation écrits contre Fastify,
   et passés avant le portage, en sont le juge.

## Conséquences

- Hono ne sérialise pas selon le schéma de réponse : là où Fastify retirait les champs non
  déclarés, `c.json` envoie l'objet tel quel. Le retrait devient explicite, par le schéma.
- Un corps invalide répondait `{ statusCode, error: "Bad Request", message }`. Il répond
  désormais `{ error }`, la forme de toutes les autres erreurs du serveur et la seule que le
  client admin lise.
- L'obstacle 4 de l'[ADR 0023](0023-le-serveur-tourne-depuis-ses-sources.md) — l'identité des
  greffons Fastify — disparaît. Les cinq autres suffisent : le serveur reste non empaqueté.

## Alternatives écartées

- **Garder Fastify** — écarté : il fonctionne, mais fait de SpaceSim un cas à part pour chaque
  montée de version et chaque recette d'exploitation partagée.
- **Poursuivre l'ADR 0005** — écarté : la taxe d'interop qu'elle reconnaissait ne s'amortit que
  par une adoption systémique, qu'elle excluait elle-même.
- **Un framework applicatif complet (AdonisJS, NestJS)** — écarté : son ORM, son conteneur et
  son cycle de requête s'adressent à une application centrée sur la base, alors qu'ici la RAM
  fait autorité ([ADR 0003](0003-persistance-write-behind.md)).
