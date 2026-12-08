// API estável para quem roda a Luma com plugins próprios (ex.: com este repositório como
// submódulo): exposta pelo `exports` do `package.json`, para o consumidor importar de `lumabot` e
// não depender do caminho interno de cada módulo. Mudança incompatível aqui quebra instâncias de
// fora; o resto de `src/` pode mudar livremente.

export { plugins as apiPlugins } from '#api-plugins.ts';
export { type AppConfig, loadConfig, pluginEnv } from '#config.ts';
export {
  createLumaBot,
  type LumaBot,
  type LumaBotOptions,
  runLumaBot,
} from '#luma-bot.ts';
export { personId } from '#plugins/ai/person-id.ts';
export {
  type AiTool,
  type AiToolCall,
  type AiToolContext,
  type AiToolGuard,
  type AiToolGuardResult,
  type AiToolRefusal,
  fail,
} from '#plugins/ai/tools.ts';
export type { LumaService } from '#plugins/luma/luma.ts';
export {
  recordUsage,
  type UsageEntry,
  type UsageObserver,
  type UsageOutcome,
  type UsageRow,
  type UsageService,
} from '#plugins/usage/usage.ts';
