/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Serveur de jeu des previews Vercel. Absent partout ailleurs : même origine que la page. */
  readonly VITE_WS_ORIGIN?: string;
}
