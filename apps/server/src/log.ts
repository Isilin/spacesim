import { pino } from "pino";
import { config } from "./config.js";

/** Journal du serveur, une ligne JSON par entrée. `LOG_LEVEL` règle le niveau (défaut : warn). */
export const log = pino({ level: config.logLevel });
