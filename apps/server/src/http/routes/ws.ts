import { upgradeWebSocket } from "@hono/node-server";
import { ClientMessageSchema } from "@spacesim/protocol";
import type { ServerMessage } from "@spacesim/protocol";
import type { WSContext, WSEvents } from "hono/ws";
import { accountMuteStatus, resolveSession } from "../../auth.js";
import type { GameEngine } from "../../game.js";
import { log } from "../../log.js";
import { dispatchClientMessage } from "../../ws/dispatch.js";
import type { App } from "../context.js";

/** Fermeture WS : session absente/expirée (le client renvoie alors vers l'écran de connexion). */
const WS_UNAUTHORIZED = 4001;

/**
 * Accepte la connexion pour la fermer aussitôt. Refuser la mise à niveau en HTTP priverait le
 * client du code 4001, et il réessaierait sans fin au lieu de redemander une connexion.
 */
const reject = (reason: string): WSEvents => ({
  onOpen: (_event, ws) => ws.close(WS_UNAUTHORIZED, reason),
});

const send = (ws: WSContext, msg: ServerMessage) =>
  ws.send(JSON.stringify(msg));

// Compression des trames : ESSAYÉE PUIS RETIRÉE (chantier 37.8).
//
// `ws` laisse `perMessageDeflate` désactivé par défaut, et le snapshot d'univers est du
// JSON très répétitif : la mesure (`universe.payload.test.ts`) donne un facteur quatre.
// Mais comprimer 270 Ko par joueur et par poussée coûte assez de latence pour qu'un
// aller-retour WS dépasse cinq secondes — mesuré deux fois en A/B sur les specs à deux
// sessions (`communication`, `corporation`), qui passent sans et échouent avec.
//
// Le bon levier n'est pas de comprimer un envoi trop gros, c'est de ne pas l'envoyer :
// l'univers part en entier à chaque `hello` et à chaque changement d'exploration, sans
// aucune pagination. À rouvrir si la mesure change, avec le même A/B pour juge.
export function registerWsRoutes(app: App, engine: GameEngine): void {
  app.get(
    "/ws",
    upgradeWebSocket(async (c): Promise<WSEvents> => {
      // Identité de connexion (chantier 8) : jeton de session `?session=` → compte → empire.
      const account = await resolveSession(c.req.query("session"));
      if (!account) return reject("Session invalide");
      const empire =
        engine.empireForAccount(account.id) ??
        engine.createEmpireForAccount(account.id);
      if (!empire) return reject("Aucun empire pour ce compte");
      // Silence en vigueur (chantier 32.16) : recopié sur l'empire à l'ouverture, parce
      // que l'envoi d'un message est synchrone alors que les sanctions sont en base.
      const mute = await accountMuteStatus(account.id);
      engine.setMuted(
        account.id,
        mute.muted ? (mute.expiresAt ?? Number.POSITIVE_INFINITY) : null,
      );
      // Contexte d'acteur : chaque log de cette connexion porte l'empire concerné.
      const connectionLog = log.child({ empireId: empire.id });
      let unsubscribe = () => {};

      return {
        onOpen: (_event, ws) => {
          connectionLog.info("connexion WS ouverte");
          send(ws, {
            type: "hello",
            playerId: empire.id,
            universe: engine.clientUniverseForEmpire(empire),
            ...engine.snapshotForEmpire(empire),
          });
          unsubscribe = engine.onChange(() =>
            send(ws, { type: "tick", ...engine.snapshotForEmpire(empire) }),
          );
        },
        onMessage: (event, ws) => {
          let payload: unknown;
          try {
            payload = JSON.parse(String(event.data));
          } catch {
            send(ws, { type: "actionError", message: "Message illisible" });
            return;
          }
          const parsed = ClientMessageSchema.safeParse(payload);
          if (!parsed.success) {
            send(ws, { type: "actionError", message: "Commande invalide" });
            return;
          }
          const error = dispatchClientMessage(engine, empire, parsed.data);
          if (error) send(ws, { type: "actionError", message: error });
          // Frontière de flush (chantier 20.2) : la commande a déjà muté la mémoire et
          // notifié — l'écriture en base est fire-and-forget, elle ne retarde pas la réponse.
          void engine.flush();
        },
        onClose: () => {
          unsubscribe();
          connectionLog.info("connexion WS fermée");
        },
      };
    }),
  );
}
