import type { Screen } from '#routes.ts';

/**
 * Telas de fora: um build próprio troca este módulo pelo dele (`LUMA_DASHBOARD_EXTENSIONS`, ver
 * `vite.config.ts` e o README) e as telas daqui entram depois das de `routes.ts`. Vazio, o build é
 * o de sempre.
 */
export const SCREENS: readonly Screen[] = [];
