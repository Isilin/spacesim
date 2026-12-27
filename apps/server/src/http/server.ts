import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { WebSocketServer } from "ws";
import type { App } from "./context.js";

/** Une commande de joueur tient en quelques centaines d'octets ; `ws` en accepte 100 Mio. */
const MAX_MESSAGE_BYTES = 64 * 1024;
/** Délai laissé aux clients pour accuser la fermeture avant de couper leur socket. */
const CLOSE_GRACE_MS = 1_000;

export interface RunningServer {
  port: number;
  /** Cesse d'accepter, ferme les WebSockets ouvertes, et rend la main une fois tout fermé. */
  close: () => Promise<void>;
}

/** Met l'application à l'écoute, WebSocket comprise. */
export function listen(
  app: App,
  { port, host }: { port: number; host: string },
): Promise<RunningServer> {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
  });
  return new Promise((resolve, reject) => {
    const server = serve(
      { fetch: app.fetch, port, hostname: host, websocket: { server: wss } },
      (info: AddressInfo) =>
        resolve({
          port: info.port,
          close: () =>
            new Promise((done) => {
              server.close(() => done());
              // 1001 « going away » : le client s'en sert pour se reconnecter tout seul.
              for (const socket of wss.clients) socket.close(1001);
              setTimeout(() => {
                for (const socket of wss.clients) socket.terminate();
                if ("closeAllConnections" in server)
                  server.closeAllConnections();
              }, CLOSE_GRACE_MS).unref();
            }),
        }),
    );
    server.once("error", reject);
  });
}
