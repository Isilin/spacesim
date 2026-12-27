import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  accountDetailResponseSchema,
  accountsListResponseSchema,
  opsEmpiresResponseSchema,
  opsHealthResponseSchema,
  warshipsListResponseSchema,
} from "@spacesim/protocol";
import { sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vite-plus/test";
import { WebSocket } from "ws";
import type { z } from "zod";
import { config } from "../config.js";
import { db, schema } from "../db/index.js";
import { GameEngine } from "../game.js";
import { ALL_TABLES } from "../test-harness.js";
import { buildApp } from "./app.js";
import {
  registerTestAccount,
  setTestRole,
} from "./routes/admin/test-helpers.js";
import { listen, send, type TestApp } from "./test-client.js";

/**
 * Contrat HTTP et WebSocket vu du client (chantier 51.2) : ce que le framework faisait en
 * silence et qu'aucun test ne tenait. Écrit et passé contre Fastify AVANT le portage sur Hono,
 * pour en être le juge. Rien ici ne dépend du framework.
 */
let app: TestApp;
let engine: GameEngine;
let server: Awaited<ReturnType<typeof listen>>;
let adminToken: string;
let adminId: string;

beforeAll(async () => {
  const names = [...ALL_TABLES, schema.sessions, schema.accounts].map(
    (t) => sql`${t}`,
  );
  await db.execute(sql`TRUNCATE TABLE ${sql.join(names, sql`, `)} CASCADE`);
  engine = await GameEngine.loadOrBootstrap();
  app = buildApp(engine);
  server = await listen(app);
  const admin = await registerTestAccount(app, "admin@exemple.fr");
  adminToken = admin.token;
  adminId = admin.accountId;
  await setTestRole(adminId, "admin");
});

afterAll(() => server.close());

const asAdmin = () => ({ authorization: `Bearer ${adminToken}` });

describe("corps de requête", () => {
  const post = (init: RequestInit) =>
    fetch(`${server.url}/dev/fundgateway`, { method: "POST", ...init });

  it("un POST sans corps vaut un objet vide", async () => {
    expect((await post({})).status).toBe(200);
  });

  it("un JSON illisible est refusé (400), avec une erreur en texte", async () => {
    const res = await post({
      headers: { "content-type": "application/json" },
      body: "{pas du json",
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: unknown }).error).toBeTypeOf(
      "string",
    );
  });

  it("un type de contenu inconnu est refusé (415)", async () => {
    const res = await post({
      headers: { "content-type": "application/xml" },
      body: "<a/>",
    });
    expect(res.status).toBe(415);
  });

  it("un corps de plus d'un mébioctet est refusé (413)", async () => {
    const res = await post({
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ galaxyId: "x".repeat(1024 * 1024) }),
    });
    expect(res.status).toBe(413);
  });

  it("une écriture admin sans corps, ou au corps invalide, n'atteint jamais le contenu", async () => {
    const before = structuredClone(engine.content.warships);
    const url = `${server.url}/api/admin/content/warships/fantome`;
    const naked = await fetch(url, { method: "PUT", headers: asAdmin() });
    expect(naked.status).toBe(400);
    const invalid = await send(app, {
      method: "PUT",
      url: "/api/admin/content/warships/fantome",
      headers: asAdmin(),
      payload: { nameFr: 3 },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error).toBeTypeOf("string");
    expect(engine.content.warships).toEqual(before);
  });
});

describe("garde admin", () => {
  it("toute route admin refuse un anonyme (401) et un joueur (403)", async () => {
    const spec = (
      await send(app, { method: "GET", url: "/documentation/json" })
    ).json<{ paths: Record<string, Record<string, unknown>> }>();
    const routes = Object.entries(spec.paths).flatMap(([path, verbs]) =>
      Object.keys(verbs).map((verb) => ({
        method: verb.toUpperCase() as "GET" | "PUT" | "POST",
        url: path.replace(/\{\w+\}/g, "x"),
      })),
    );
    expect(routes.length).toBeGreaterThan(30);
    expect(routes.every(({ url }) => url.startsWith("/api/admin/"))).toBe(true);
    // Une instance à part : ces requêtes épuiseraient le quota partagé des autres tests.
    const fresh = buildApp(engine);
    const player = await registerTestAccount(fresh, "curieux@exemple.fr");
    for (const route of routes) {
      const label = `${route.method} ${route.url}`;
      const anonymous = await send(fresh, route);
      expect([label, anonymous.statusCode]).toEqual([label, 401]);
    }
    const other = buildApp(engine);
    for (const route of routes) {
      const label = `${route.method} ${route.url}`;
      const refused = await send(other, {
        ...route,
        headers: { authorization: `Bearer ${player.token}` },
      });
      expect([label, refused.statusCode]).toEqual([label, 403]);
    }
  });
});

describe("réponses", () => {
  it("une route inconnue répond 404 en JSON", async () => {
    const res = await send(app, { method: "GET", url: "/nulle-part" });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBeTypeOf("string");
  });

  it("HEAD suit GET", async () => {
    const res = await fetch(`${server.url}/health`, { method: "HEAD" });
    expect(res.status).toBe(200);
  });

  // Fastify sérialise selon le schéma déclaré : un champ ajouté au moteur ne part pas sur le
  // fil tant que le contrat ne le nomme pas. `strict` échoue sur le premier champ en trop.
  it.each<[string, z.ZodObject]>([
    ["/api/admin/accounts", accountsListResponseSchema],
    ["/api/admin/ops/empires", opsEmpiresResponseSchema],
    ["/api/admin/ops/health", opsHealthResponseSchema],
    ["/api/admin/content/warships", warshipsListResponseSchema],
  ])("%s ne renvoie que ce que son schéma déclare", async (url, shape) => {
    const res = await send(app, { method: "GET", url, headers: asAdmin() });
    expect(res.statusCode).toBe(200);
    expect(shape.parse(res.json())).toEqual(res.json());
  });

  it("un champ hors schéma est retiré de la réponse", async () => {
    const [id, warship] = Object.entries(engine.content.warships)[0]!;
    const leaky = { ...warship, secret: "ne doit pas sortir" };
    engine.content.warships[id] = leaky;
    try {
      const res = await send(app, {
        method: "GET",
        url: "/api/admin/content/warships",
        headers: asAdmin(),
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.stringify(res.json())).not.toContain("secret");
    } finally {
      engine.content.warships[id] = warship;
    }
  });

  it("le détail d'un compte ne laisse pas sortir l'empreinte du mot de passe", async () => {
    const res = await send(app, {
      method: "GET",
      url: `/api/admin/accounts/${adminId}`,
      headers: asAdmin(),
    });
    expect(accountDetailResponseSchema.parse(res.json())).toEqual(res.json());
    expect(JSON.stringify(res.json()).toLowerCase()).not.toContain("hash");
  });

  it("le contenu publié se met en cache une minute", async () => {
    const res = await send(app, { method: "GET", url: "/api/content/astro" });
    expect(res.headers["cache-control"]).toBe("public, max-age=60");
  });
});

// Avant le test du quota : ses dix échecs bloquent ensuite toute connexion depuis cette adresse.
describe("inscriptions fermées", () => {
  const close = (value: boolean) =>
    Object.assign(config, { registrationClosed: value });
  afterEach(() => close(false));

  it("refuse un nouveau compte sans rien créer, et laisse entrer un compte existant", async () => {
    const fresh = buildApp(engine);
    const attempt = (url: string, email: string) =>
      send(fresh, {
        method: "POST",
        url,
        payload: { email, password: "orbite-basse-42" },
      });
    const counts = async () => [
      await db.$count(schema.accounts),
      await db.$count(schema.players),
    ];
    const before = await counts();
    close(true);

    const refused = await attempt("/auth/register", "tardif@exemple.fr");
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBeTypeOf("string");
    expect(await counts()).toEqual(before);
    const login = await attempt("/auth/login", "admin@exemple.fr");
    expect(login.statusCode).toBe(200);

    close(false);
    const accepted = await attempt("/auth/register", "tardif@exemple.fr");
    expect(accepted.statusCode).toBe(200);
  });
});

describe("en-têtes", () => {
  it("sécurité : les valeurs exactes", async () => {
    const { headers } = await send(app, { method: "GET", url: "/health" });
    const csp = headers["content-security-policy"]!.split(";")
      .map((d) => d.trim())
      .sort();
    expect(csp).toEqual([
      "base-uri 'self'",
      "default-src 'self'",
      "font-src 'self' https: data:",
      "form-action 'self'",
      "frame-ancestors 'self'",
      "img-src 'self' data:",
      "object-src 'none'",
      "script-src 'self'",
      "script-src-attr 'none'",
      "style-src 'self' 'unsafe-inline'",
      "upgrade-insecure-requests",
    ]);
    expect(headers).toMatchObject({
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-resource-policy": "same-origin",
      "origin-agent-cluster": "?1",
      "referrer-policy": "no-referrer",
      "strict-transport-security": "max-age=31536000; includeSubDomains",
      "x-content-type-options": "nosniff",
      "x-dns-prefetch-control": "off",
      "x-download-options": "noopen",
      "x-frame-options": "SAMEORIGIN",
      "x-permitted-cross-domain-policies": "none",
      "x-xss-protection": "0",
    });
  });

  it("quota : annoncé sur chaque réponse, et partagé entre les routes ordinaires", async () => {
    const remaining = async (url: string) => {
      const { headers } = await send(app, { method: "GET", url });
      expect(headers["x-ratelimit-limit"]).toBe("100");
      return Number(headers["x-ratelimit-remaining"]);
    };
    const first = await remaining("/health");
    expect(await remaining("/api/content/astro")).toBe(first - 1);
  });

  it("quota : l'inscription et la connexion ont chacune leur compteur strict", async () => {
    const hit = (url: string) =>
      send(app, { method: "POST", url, payload: { email: "x" } });
    const login = await hit("/auth/login");
    const register = await hit("/auth/register");
    expect(login.headers["x-ratelimit-limit"]).toBe("10");
    expect(login.headers["x-ratelimit-remaining"]).toBe("9");
    // Une inscription a déjà eu lieu : celle de l'admin, dans `beforeAll`.
    expect(register.headers["x-ratelimit-remaining"]).toBe("8");
  });

  it("quota dépassé : 429, une erreur en texte et un délai d'attente", async () => {
    const fresh = buildApp(engine);
    const attempt = () =>
      send(fresh, { method: "POST", url: "/auth/login", payload: {} });
    for (let i = 0; i < 10; i++) await attempt();
    const res = await attempt();
    expect(res.statusCode).toBe(429);
    expect(res.json().error).toBeTypeOf("string");
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
  });
});

describe("adresse du client", () => {
  // `config` est figée au démarrage : le test pose la bascule le temps d'un appel.
  const trustProxy = (value: boolean) =>
    Object.assign(config, { trustProxy: value });
  afterEach(() => trustProxy(false));

  /** Quota restant vu par une requête qui annonce cette chaîne d'adresses. */
  const remaining = async (fresh: TestApp, forwarded: string) => {
    const { headers } = await send(fresh, {
      method: "GET",
      url: "/health",
      headers: { "x-forwarded-for": forwarded },
    });
    return Number(headers["x-ratelimit-remaining"]);
  };

  it("sans proxy de confiance, l'en-tête est ignoré : il ne donne pas un quota neuf", async () => {
    const fresh = buildApp(engine);
    expect(await remaining(fresh, "203.0.113.1")).toBe(99);
    expect(await remaining(fresh, "203.0.113.2")).toBe(98);
  });

  it("derrière un proxy, chaque client a son quota", async () => {
    trustProxy(true);
    const fresh = buildApp(engine);
    expect(await remaining(fresh, "203.0.113.1")).toBe(99);
    expect(await remaining(fresh, "203.0.113.2")).toBe(99);
  });

  it("une adresse inventée par le client n'ouvre pas un quota neuf", async () => {
    trustProxy(true);
    const fresh = buildApp(engine);
    expect(await remaining(fresh, "198.51.100.1, 203.0.113.1")).toBe(99);
    expect(await remaining(fresh, "198.51.100.2, 203.0.113.1")).toBe(98);
  });
});

describe("clients construits", () => {
  let dir: string;
  let withClients: TestApp;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "clients-"));
    for (const name of ["web", "admin"]) {
      mkdirSync(join(dir, name, "assets"), { recursive: true });
      writeFileSync(join(dir, name, "index.html"), `<p>${name}</p>`);
      writeFileSync(join(dir, name, "assets", "app.js"), `"${name}"`);
    }
    withClients = buildApp(engine, { clientsDir: dir });
  });
  afterAll(() => rmSync(dir, { recursive: true }));

  const get = async (url: string) => {
    const res = await withClients.request(url);
    return {
      status: res.status,
      cache: res.headers.get("cache-control"),
      quota: res.headers.get("x-ratelimit-limit"),
      body: await res.text(),
    };
  };

  it("chaque adresse d'un client rend sa page, revalidée à chaque visite", async () => {
    for (const url of ["/", "/colony", "/map/system/3"])
      expect(await get(url)).toMatchObject({
        status: 200,
        cache: "no-cache",
        body: "<p>web</p>",
      });
    for (const url of ["/admin", "/admin/", "/admin/accounts/12"])
      expect((await get(url)).body).toBe("<p>admin</p>");
  });

  it("les fichiers se cachent pour toujours et n'entament pas le quota", async () => {
    expect(await get("/assets/app.js")).toEqual({
      status: 200,
      cache: "public, max-age=31536000, immutable",
      quota: null,
      body: '"web"',
    });
    expect((await get("/admin/assets/app.js")).body).toBe('"admin"');
  });

  it("un fichier absent ou une route d'API inconnue ne rend jamais une page", async () => {
    for (const url of [
      "/assets/absent.js",
      "/admin/assets/absent.js",
      "/api/inconnue",
      "/auth/inconnue",
      "/assets/..%2f..%2findex.html",
    ]) {
      const res = await get(url);
      expect([url, res.status]).toEqual([url, 404]);
      expect(JSON.parse(res.body).error).toBeTypeOf("string");
    }
  });

  it("l'API répond toujours", async () => {
    expect(JSON.parse((await get("/health")).body).ok).toBe(true);
    const anonymous = await get("/api/admin/accounts");
    expect(anonymous.status).toBe(401);
  });
});

describe("/ws", () => {
  let token: string;
  beforeEach(async () => {
    token ??= (await registerTestAccount(app, "pilote@exemple.fr")).token;
  });

  /** Ouvre une connexion et met en file tout ce qu'elle reçoit. */
  function connect(session: string) {
    const socket = new WebSocket(
      `${server.url.replace("http", "ws")}/ws?session=${session}`,
    );
    const inbox: { type: string; [key: string]: unknown }[] = [];
    const waiting: (() => void)[] = [];
    socket.on("message", (raw: Buffer) => {
      inbox.push(JSON.parse(raw.toString()));
      waiting.shift()?.();
    });
    const next = async () => {
      if (inbox.length === 0) await new Promise<void>((r) => waiting.push(r));
      return inbox.shift()!;
    };
    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      socket.on("close", (code, reason) =>
        resolve({ code, reason: reason.toString() }),
      ),
    );
    return { socket, next, closed };
  }

  it("une session invalide est fermée en 4001, après l'ouverture", async () => {
    // Le client distingue 4001 (retour à la connexion) d'une coupure (nouvel essai) : refuser
    // la mise à niveau en HTTP lui ferait réessayer sans fin.
    expect(await connect("inconnue").closed).toEqual({
      code: 4001,
      reason: "Session invalide",
    });
  });

  it("salue, refuse l'illisible et l'inconnu, pousse les changements", async () => {
    const { socket, next, closed } = connect(token);
    const hello = await next();
    expect(hello.type).toBe("hello");
    expect(hello.universe).toBeDefined();
    expect(hello.colonies).toHaveLength(1);

    socket.send("{");
    expect(await next()).toEqual({
      type: "actionError",
      message: "Message illisible",
    });
    socket.send(JSON.stringify({ type: "inconnu" }));
    expect(await next()).toEqual({
      type: "actionError",
      message: "Commande invalide",
    });

    engine.devFastForward(5);
    expect((await next()).type).toBe("tick");

    socket.close();
    await closed;
    // Une connexion fermée n'est plus servie : pousser ne doit rien lever.
    engine.devFastForward(5);
  });

  it("une trame corrompue coupe sa connexion, pas le serveur", async () => {
    const { socket, next, closed } = connect(token);
    await next();
    // Un en-tête de trame aux bits réservés levés : `ws` émet `error`, qui ferait tomber le
    // processus si personne ne l'écoutait.
    (
      socket as unknown as { _socket: { write(b: Buffer): void } }
    )._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
    expect((await closed).code).not.toBe(1000);
    expect((await fetch(`${server.url}/health`)).status).toBe(200);
  });

  it("un message démesuré coupe sa connexion (1009) au lieu d'être lu", async () => {
    const { socket, next, closed } = connect(token);
    await next();
    socket.send("x".repeat(65 * 1024));
    expect((await closed).code).toBe(1009);
  });

  it("GET /ws sans mise à niveau n'est pas une route HTTP", async () => {
    const res = await fetch(`${server.url}/ws`);
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
