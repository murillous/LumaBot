// Única camada que lê `process.env` (regra do Biome). O app recebe a config já pronta; os
// testes injetam o ambiente.

import type { ConfigEnv, LogLevel } from '@usebridger/core';
import type { BaileysPairing } from '@usebridger/transport-baileys';

export interface AppConfig {
  /** Arquivo SQLite: dados dos plugins e credenciais do WhatsApp. */
  readonly dbPath: string;
  readonly pairing: BaileysPairing;
  readonly logLevel: LogLevel;
  /** Cookies (formato Netscape) que o plugin `download` repassa ao yt-dlp. */
  readonly ytdlpCookies?: string;
  /** Ligado por padrão; ausente só com `LUMABOT_DASHBOARD_PORT=off`, e aí o app não abre HTTP. */
  readonly dashboard?: { readonly port: number; readonly hostname: string };
}

/** `audit.retentionDays` do bot: o log de auditoria do kernel guarda 1 ano (o padrão do core é 5). */
export const AUDIT_RETENTION_DAYS = 365;

const LOG_LEVELS: readonly LogLevel[] = [
  'trace',
  'debug',
  'info',
  'warn',
  'error',
  'fatal',
  'silent',
];

/**
 * Lê a config do app das variáveis `LUMABOT_*`. Lança com o nome da variável quando o valor é
 * inválido; o telefone de pareamento é validado pelo `baileys()`.
 */
export function loadConfig(env: ConfigEnv = process.env): AppConfig {
  const logLevel = env['LUMABOT_LOG_LEVEL'] || 'info';
  if (!LOG_LEVELS.includes(logLevel as LogLevel)) {
    throw new Error(`LUMABOT_LOG_LEVEL inválido: "${logLevel}" (use ${LOG_LEVELS.join(', ')})`);
  }
  const phone = env['LUMABOT_PAIRING_PHONE'];
  return {
    dbPath: env['LUMABOT_DB'] || 'data/lumabot.sqlite',
    pairing: phone ? { phone } : 'qr',
    logLevel: logLevel as LogLevel,
    ...(env['LUMABOT_YTDLP_COOKIES'] ? { ytdlpCookies: env['LUMABOT_YTDLP_COOKIES'] } : {}),
    ...loadDashboard(env),
  };
}

/** Providers que eram embutidos no `ai`, com a chave em `BRIDGER_AI__KEYS__<NOME>`. */
const LEGACY_KEY_ENV = ['google', 'openai', 'anthropic', 'deepseek'] as const;

/**
 * Ambiente da config de plugin (`BRIDGER_*`). O `luma-bot.ts` completa nele o token do primeiro
 * acesso e a chave mestra quando faltam, sem ler o `process.env` por conta própria.
 *
 * A variável antiga da chave (`BRIDGER_AI__KEYS__GOOGLE`) também vale para o plugin do provider
 * (`BRIDGER_AI_GOOGLE__KEY`), para o `.env` de antes seguir funcionando e o dashboard mostrar a
 * chave como vinda do ambiente. A nova, se definida, vence.
 */
export function pluginEnv(env: ConfigEnv = process.env): ConfigEnv {
  const mapped: Record<string, string> = {};
  for (const name of LEGACY_KEY_ENV) {
    const legacy = env[`BRIDGER_AI__KEYS__${name.toUpperCase()}`];
    const current = `BRIDGER_AI_${name.toUpperCase()}__KEY`;
    if (legacy && !env[current]) mapped[current] = legacy;
  }
  return Object.keys(mapped).length > 0 ? { ...env, ...mapped } : env;
}

/**
 * Ambiente com que o `main.ts` relança o processo no Windows, ou `undefined` quando não precisa.
 * O fontconfig embutido no Sharp (Windows) não tem o alias `emoji → Noto Color Emoji` das distros
 * Linux, e o `FONTCONFIG_FILE` que o acrescenta só vale no ambiente do início do processo: o
 * `getenv` do runtime C não vê o que o Node muda depois. Variável já definida vence.
 */
export function fontconfigRelaunchEnv(
  file: string,
  platform: NodeJS.Platform = process.platform,
  env: ConfigEnv = process.env,
): ConfigEnv | undefined {
  if (platform !== 'win32' || env['FONTCONFIG_FILE']) return undefined;
  return { ...env, FONTCONFIG_FILE: file };
}

function loadDashboard(env: ConfigEnv): Pick<AppConfig, 'dashboard'> {
  const raw = env['LUMABOT_DASHBOARD_PORT'] || '3000';
  if (raw === 'off') return {};
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port < 1 || port > 65535) {
    throw new Error(`LUMABOT_DASHBOARD_PORT inválido: "${raw}" (use 1 a 65535 ou off)`);
  }
  // Só loopback por padrão: o core não faz TLS nem limita tentativas de login, então a porta só
  // sai da máquina por decisão explícita (atrás de um proxy HTTPS).
  return { dashboard: { port, hostname: env['LUMABOT_DASHBOARD_HOST'] || '127.0.0.1' } };
}
