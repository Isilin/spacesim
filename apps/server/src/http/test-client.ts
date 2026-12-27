import type { AddressInfo } from "node:net";
import type { buildApp } from "./app.js";

/**
 * Seul point des tests HTTP qui connaît le framework (chantier 51.2).
 *
 * Deux cents appels passaient par `app.inject`, l'API de test de Fastify : la suite censée
 * juger un changement de framework en dépendait elle-même.
 */
export type TestApp = Awaited<ReturnType<typeof buildApp>>;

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
  const res = await app.inject({
    method,
    url,
    headers,
    payload: payload as object | undefined,
  });
  return {
    statusCode: res.statusCode,
    headers: res.headers as Record<string, string | undefined>,
    json: () => res.json(),
  };
}

/** Un vrai serveur sur un port libre — le seul moyen d'atteindre le WebSocket. */
export async function listen(
  app: TestApp,
): Promise<{ url: string; close: () => Promise<void> }> {
  await app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = app.server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      await app.close();
    },
  };
}
