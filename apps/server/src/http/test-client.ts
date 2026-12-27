import type { App } from "./context.js";
import { listen as listenOn } from "./server.js";

/**
 * Seul point des tests HTTP qui connaît le framework (chantier 51.2).
 *
 * Deux cents appels passaient par `app.inject`, l'API de test de Fastify : la suite censée
 * juger un changement de framework en dépendait elle-même.
 */
export type TestApp = App;

export interface TestRequest {
  method: "GET" | "HEAD" | "POST" | "PUT" | "DELETE" | "OPTIONS";
  url: string;
  headers?: Record<string, string>;
  /** Sérialisé en JSON. Pour un corps brut, passer par `listen` et `fetch`. */
  payload?: unknown;
}

export interface TestResponse {
  statusCode: number;
  headers: Record<string, string | undefined>;
  // Même contrat que `Response.json()` : l'appelant sait ce qu'il attend.
  // eslint-disable-next-line typescript/no-explicit-any
  json<T = any>(): T;
}

/** Une requête en mémoire, sans ouvrir de port. */
export async function send(
  app: TestApp,
  { method, url, headers, payload }: TestRequest,
): Promise<TestResponse> {
  const res = await app.request(url, {
    method,
    headers: {
      ...(payload === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const body = await res.text();
  return {
    statusCode: res.status,
    headers: Object.fromEntries(res.headers),
    json: () => JSON.parse(body),
  };
}

/** Un vrai serveur sur un port libre — le seul moyen d'atteindre le WebSocket. */
export async function listen(
  app: TestApp,
): Promise<{ url: string; close: () => Promise<void> }> {
  const { port, close } = await listenOn(app, { port: 0, host: "127.0.0.1" });
  return { url: `http://127.0.0.1:${port}`, close };
}
