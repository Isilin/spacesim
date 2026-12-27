import type { HttpBindings } from "@hono/node-server";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z, type ZodType } from "zod";
import type { Account } from "../auth.js";
import { config } from "../config.js";

export interface AppEnv {
  /** Absent quand un test appelle `app.request` sans serveur Node derrière. */
  Bindings: Partial<HttpBindings>;
  Variables: {
    /** Posé par `requires` une fois la session et le rôle validés. */
    adminAccount: Account;
  };
}

export type App = OpenAPIHono<AppEnv>;

/** Un routeur dont les requêtes invalides répondent `{ error }`, comme toutes les autres erreurs. */
export function createRouter(): App {
  return new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (result.success) return;
      const error = result.error.issues
        .map(({ path, message }) =>
          path.length > 0 ? `${path.join(".")} : ${message}` : message,
        )
        .join(" ; ");
      return c.json({ error }, 400);
    },
  });
}

/** Adresse du client, pour les quotas et le blocage par IP. */
export function clientIp(c: Context<AppEnv>): string {
  // La DERNIÈRE adresse est celle que notre proxy a vue. Les précédentes viennent du client,
  // qui peut y écrire ce qu'il veut.
  const forwarded = config.trustProxy
    ? c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim()
    : undefined;
  if (forwarded) return forwarded;
  return c.env?.incoming?.socket.remoteAddress ?? "?";
}

/**
 * Corps JSON des routes sans schéma déclaré (`/auth/*`, `/dev/*`). Un corps absent vaut un
 * objet vide : `/auth/logout` et la plupart des outils de dev n'en envoient pas.
 */
export async function readBody<T extends object>(
  c: Context<AppEnv>,
): Promise<Partial<T>> {
  const text = await c.req.text();
  if (text === "") return {};
  if (!c.req.header("content-type")?.startsWith("application/json")) {
    throw new HTTPException(415, { message: "Le corps doit être du JSON" });
  }
  try {
    return (JSON.parse(text) ?? {}) as Partial<T>;
  } catch {
    throw new HTTPException(400, { message: "Corps JSON illisible" });
  }
}

/**
 * Réponse déclarée. Le gestionnaire la filtre par ce même schéma : `c.json` ne le fait pas.
 *
 * Le type vient de Zod, mais la spec reçoit le JSON Schema déjà produit. `zod-openapi` décrit
 * en effet toujours l'ENTRÉE d'un schéma : un champ à valeur par défaut, toujours présent dans
 * une réponse, y passerait pour facultatif jusque dans le client admin généré.
 */
export const returns = <S extends ZodType>(schema: S) => ({
  description: "Default Response",
  content: {
    "application/json": {
      schema: z.toJSONSchema(schema, {
        target: "openapi-3.0",
        io: "output",
      }) as unknown as S,
    },
  },
});

/** `required` n'est pas cosmétique : sans lui, une requête sans corps SAUTE la validation. */
export const accepts = <S extends ZodType>(schema: S) => ({
  required: true,
  content: { "application/json": { schema } },
});
