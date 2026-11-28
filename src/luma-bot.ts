// A composição da Luma: transport, storage, plugins e o ciclo de vida do processo (o kernel do
// Bridger não tem runner). Exportada para que uma instância com plugins próprios (ex.: a oficial,
// que tem este repositório como submódulo) some os dela aos públicos sem copiar o `bot.ts`. Nada de
// regra aqui: comportamento novo entra como plugin.

import { dirname, join } from 'node:path';
import {
  type Bot,
  type BotConfig,
  type BotMiddlewaresConfig,
  type ConfigEnv,
  createBot,
  createHttp,
  createLogger,
  createSecretSet,
  type Logger,
  type PluginDefinition,
} from '@usebridger/core';
import { sqlite } from '@usebridger/storage-sqlite';
import { baileys } from '@usebridger/transport-baileys';
import { plugins as apiPlugins } from '#api-plugins.ts';
import { type AppConfig, AUDIT_RETENTION_DAYS, loadConfig, pluginEnv } from '#config.ts';
import { localSecret } from '#local-secret.ts';
import { aiAnthropic } from '#plugins/ai-anthropic/ai-anthropic.ts';
import { aiContext } from '#plugins/ai-context/ai-context.ts';
import { aiDeepseek } from '#plugins/ai-deepseek/ai-deepseek.ts';
import { aiGoogle } from '#plugins/ai-google/ai-google.ts';
import { aiMetrics } from '#plugins/ai-metrics/ai-metrics.ts';
import { aiOpenai } from '#plugins/ai-openai/ai-openai.ts';
import { cloudflareAi } from '#plugins/cloudflare-ai/cloudflare-ai.ts';
import { download } from '#plugins/download/download.ts';
import { giveUp } from '#plugins/give-up.ts';
import { help } from '#plugins/help/help.ts';
import { luma } from '#plugins/luma/luma.ts';
import { pairing } from '#plugins/pairing.ts';
import { pdf } from '#plugins/pdf/pdf.ts';
import { ping } from '#plugins/ping.ts';
import { polls } from '#plugins/polls/polls.ts';
import { rank } from '#plugins/rank/rank.ts';
import { reminders } from '#plugins/reminders/reminders.ts';
import { resumo } from '#plugins/resumo/resumo.ts';
import { spontaneous } from '#plugins/spontaneous/spontaneous.ts';
import { sticker } from '#plugins/sticker/sticker.ts';
import { stickerConvert } from '#plugins/sticker-convert/sticker-convert.ts';
import { stickerEdit } from '#plugins/sticker-edit/sticker-edit.ts';
import { stickerText } from '#plugins/sticker-text/sticker-text.ts';
import { transcribe } from '#plugins/transcribe/transcribe.ts';
import { usage } from '#plugins/usage/usage.ts';
import { userNames } from '#plugins/user-names/user-names.ts';
import { utils } from '#plugins/utils/utils.ts';
import { webSearch } from '#plugins/web-search/web-search.ts';
import { welcome } from '#plugins/welcome/welcome.ts';

export interface LumaBotOptions {
  /**
   * Plugins da instância, carregados depois dos públicos: podem depender dos serviços e pontos de
   * extensão deles (`usage`, `usage.observers`, `ai`...).
   */
  readonly extraPlugins?: readonly PluginDefinition[];
  /**
   * Middlewares do bot. No Bridger middleware não vem de plugin, vem da config do bot; a Luma
   * aberta não usa nenhum além dos oficiais, então isto vai direto ao `createBot`.
   */
  readonly middlewares?: BotMiddlewaresConfig;
  /** Config do app. Padrão: `loadConfig()` (variáveis `LUMABOT_*`). */
  readonly config?: AppConfig;
  /** Ambiente da config de plugin (`BRIDGER_*`). Padrão: `pluginEnv()`. */
  readonly env?: ConfigEnv;
}

/**
 * O que o `createBot` recebe de puro da composição: separado para o teste montá-lo sobre o
 * transport falso.
 */
export function composeLuma(
  options: Pick<LumaBotOptions, 'extraPlugins' | 'middlewares'> & {
    readonly ytdlpCookies?: string | undefined;
    /** Destino do QR e do código de pareamento. */
    readonly onPairing: (text: string) => void;
    /** O core desistiu de reconectar e já logou o motivo. */
    readonly onGiveUp: () => void;
  },
): Pick<BotConfig, 'plugins' | 'middlewares'> {
  return {
    ...(options.middlewares ? { middlewares: options.middlewares } : {}),
    plugins: [
      pairing(options.onPairing),
      giveUp(options.onGiveUp),
      ping,
      // `metrics` e `ai`, os que registram rotas na API (a lista também gera a spec do dashboard).
      ...apiPlugins,
      aiMetrics,
      // Providers da cadeia: cada um com a própria chave; sem ela, fica só no catálogo.
      aiGoogle,
      aiOpenai,
      aiAnthropic,
      aiDeepseek,
      cloudflareAi,
      aiContext,
      luma,
      spontaneous,
      resumo,
      transcribe,
      webSearch(),
      help,
      welcome,
      sticker,
      stickerText,
      stickerConvert,
      stickerEdit,
      pdf(),
      reminders,
      polls,
      download({ cookies: options.ytdlpCookies }),
      userNames,
      rank,
      usage,
      utils,
      ...(options.extraPlugins ?? []),
    ],
  };
}

export interface LumaBot {
  readonly bot: Bot;
  readonly log: Logger;
}

/** Monta a Luma completa, pronta para `start`/`stop`. Lê a config e gera os segredos locais. */
export async function createLumaBot(options: LumaBotOptions = {}): Promise<LumaBot> {
  const config = options.config ?? loadConfig();
  // O app cria o logger para registrar também a falha de boot; o mesmo SecretSet vai para o bot,
  // que censura nele os segredos da config de plugin. No terminal, linha legível; redirecionado
  // (serviço, agregador), JSON.
  const secrets = createSecretSet();
  const log = createLogger({
    level: config.logLevel,
    format: process.stdout.isTTY ? 'pretty' : 'json',
    secrets,
    bindings: { app: 'lumabot' },
  });

  // Com o .env vazio, o app gera a chave mestra (sem ela o dashboard não grava as chaves da IA) e
  // o token do primeiro acesso, e guarda os dois ao lado do banco. Variável definida vence o
  // arquivo.
  const env = { ...(options.env ?? pluginEnv()) };
  const dataDir = dirname(config.dbPath);
  if (!env['BRIDGER_SECRET_KEY']) {
    env['BRIDGER_SECRET_KEY'] = (await localSecret(join(dataDir, 'secret.key'), 32)).value;
  }

  // O dashboard (`dashboard/`) é cliente da API do core: login por e-mail e senha, e o
  // `bootstrapToken` cria o primeiro owner. Depois do primeiro usuário, o token não vale mais. O
  // bot serve só a API; o build do dashboard quem serve é o Vite (`start:all`) ou o proxy HTTPS.
  let apiConfig = {};
  if (config.dashboard) {
    const tokenFile = join(dataDir, 'bootstrap-token');
    const token = await localSecret(tokenFile, 24);
    // 0.0.0.0 é onde o bot escuta, não um endereço para abrir.
    const host = config.dashboard.hostname === '0.0.0.0' ? '127.0.0.1' : config.dashboard.hostname;
    // Fora do log, como o QR: o logger censuraria o valor. Só no primeiro boot; depois, o arquivo.
    process.stdout.write(
      `\nAPI: http://${host}:${config.dashboard.port}\n` +
        'Dashboard: o `pnpm start:all` mostra a URL (padrão http://localhost:4173); ' +
        'em desenvolvimento, `pnpm --filter @lumabot/dashboard dev`\n' +
        (token.created
          ? `Token do primeiro acesso (salvo em ${tokenFile}): ${token.value}\n`
          : `Token do primeiro acesso em ${tokenFile}\n`),
    );
    apiConfig = {
      http: createHttp(config.dashboard),
      api: { auth: { bootstrapToken: token.value } },
    };
  }

  const bot: Bot = createBot({
    transport: baileys({ pairing: config.pairing }),
    storage: sqlite({ path: config.dbPath }),
    logger: log,
    secrets,
    env,
    audit: { retentionDays: AUDIT_RETENTION_DAYS },
    ...apiConfig,
    ...composeLuma({
      extraPlugins: options.extraPlugins,
      middlewares: options.middlewares,
      ytdlpCookies: config.ytdlpCookies,
      onPairing: (text) => process.stdout.write(text),
      // O core já logou o motivo; sem `await`, o listener termina e o stop não espera por ele.
      onGiveUp: () => {
        process.exitCode = 1;
        bot.stop().catch((err: unknown) => log.error('falha ao encerrar', { err }));
      },
    }),
  });
  return { bot, log };
}

/** Monta a Luma, encerra no SIGINT/SIGTERM e sobe. Falha de boot vira `exitCode` 1, no log. */
export async function runLumaBot(options: LumaBotOptions = {}): Promise<void> {
  const { bot, log } = await createLumaBot(options);

  // `once`: um segundo Ctrl+C cai no comportamento padrão e mata o processo se o stop travar.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      log.info('encerrando', { signal });
      bot.stop().catch((err: unknown) => {
        log.error('falha ao encerrar', { err });
        process.exitCode = 1;
      });
    });
  }

  try {
    await bot.start();
  } catch (err) {
    // O bot já rodou o shutdown e está em `stopped`; o processo sai sozinho.
    log.fatal('falha no boot', { err });
    process.exitCode = 1;
  }
}
