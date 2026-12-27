import type { GameEngine } from "../../game.js";
import { readBody, type App } from "../context.js";

/** Triches de dev : injection de ressources, avance rapide. Jamais en production. */
export function registerDevRoutes(app: App, engine: GameEngine): void {
  app.post("/dev/grant", async (c) => {
    engine.devGrant(await readBody<Record<string, number>>(c));
    return c.json({ ok: true });
  });
  app.post("/dev/fastforward", async (c) => {
    const { seconds } = await readBody<{ seconds: number }>(c);
    engine.devFastForward(seconds ?? 0);
    return c.json({ ok: true, tick: engine.game.tick });
  });
  app.post("/dev/fundgateway", async (c) => {
    const { galaxyId, leave } = await readBody<{
      galaxyId: string;
      leave: number;
    }>(c);
    engine.devFundGateway(galaxyId ?? "", leave ?? 50);
    return c.json({ ok: true });
  });
  app.post("/dev/spawnpirate", async (c) => {
    const { systemId, threat } = await readBody<{
      systemId: string;
      threat: number;
    }>(c);
    engine.devSpawnPirate(systemId ?? "", threat ?? 2);
    return c.json({ ok: true });
  });
  app.post("/dev/setfactionmood", async (c) => {
    const { factionId, mood, durationMs } = await readBody<{
      factionId: string;
      mood: string;
      durationMs: number;
    }>(c);
    const ok = engine.devSetFactionMood(
      factionId ?? "",
      (mood ?? "neutral") as Parameters<typeof engine.devSetFactionMood>[1],
      durationMs,
    );
    if (!ok) return c.json({ error: "Faction inconnue" }, 404);
    return c.json({ ok: true });
  });
  app.post("/dev/triggerworldevent", async (c) => {
    const { kind, target, durationMs } = await readBody<{
      kind: string;
      target: string;
      durationMs: number;
    }>(c);
    const eventId = engine.devTriggerWorldEvent(
      (kind ?? "economic_crisis") as Parameters<
        typeof engine.devTriggerWorldEvent
      >[0],
      target ?? "",
      durationMs,
    );
    if (!eventId) return c.json({ error: "Cible inconnue" }, 404);
    return c.json({ ok: true, eventId });
  });
  app.post("/dev/foundstation", async (c) => {
    const { empireId, name, access, taxRate, zones, installations, queued } =
      await readBody<{
        empireId: string;
        name: string;
        access: string;
        taxRate: number;
        zones: string[];
        installations: Record<string, number>;
        queued: string;
      }>(c);
    const empire = empireId
      ? engine.empireById(empireId)
      : engine.defaultEmpireForDev;
    if (!empire) return c.json({ error: "Empire inconnu" }, 404);
    const id = engine.devService.devFoundStation(
      empire,
      name,
      (access ?? "public") as never,
      taxRate ?? 0,
      zones ?? [],
      installations ?? {},
      queued,
    );
    return c.json({ ok: id !== null, stationId: id });
  });
  app.post("/dev/spawnempire", async (c) => {
    const { name } = await readBody<{ name: string }>(c);
    const empireId = engine.devSpawnEmpire(name);
    return c.json({ ok: empireId !== null, empireId });
  });
  app.post("/dev/spawnnpc", async (c) => {
    const { name } = await readBody<{ name: string }>(c);
    const empireId = engine.devSpawnNpcEmpire(name);
    return c.json({ ok: empireId !== null, empireId });
  });
  app.get("/dev/empires", (c) => c.json(engine.devEmpireSummaries()));
  app.post("/dev/armfleet", async (c) => {
    const { empireId, systemId, ships } = await readBody<{
      empireId: string;
      systemId: string;
      ships: Record<string, number>;
    }>(c);
    const empire = empireId
      ? engine.empireById(empireId)
      : engine.defaultEmpireForDev;
    if (!empire) return c.json({ error: "Empire inconnu" }, 404);
    const fleetId = engine.devArmFleet(empire, systemId ?? "", ships ?? {});
    return c.json({ ok: true, fleetId });
  });
}
