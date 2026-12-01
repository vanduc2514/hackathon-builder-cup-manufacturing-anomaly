/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_AR_SINK_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
