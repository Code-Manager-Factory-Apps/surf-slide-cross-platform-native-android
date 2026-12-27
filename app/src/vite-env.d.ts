/// <reference types="vite/client" />

interface Window {
  __TAURI_INTERNALS__?: unknown;
  __GAME__?: unknown;
  debugJumpTo?: (target: string | number) => void;
}
