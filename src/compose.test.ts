// A composição do app: todos os plugins juntos sobre o transport falso. Pega o que um plugin sozinho
// não vê: conflito de nome de comando ou de serviço, ciclo de dependência, plugin que não carrega.

import {
  type BotMessageContext,
  createHttp,
  definePlugin,
  type Middleware,
} from '@usebridger/core';
import { metrics } from '@usebridger/plugin-metrics';
import { createTestBot, fixtures, type TestBot } from '@usebridger/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { type LumaBotOptions, personId, type UsageEntry, type UsageObserver } from '#index.ts';
import { composeLuma } from '#luma-bot.ts';
import { ai } from '#plugins/ai/ai.ts';
import { fakeProvider, scripted } from '#plugins/ai/testing.ts';
import { aiContext } from '#plugins/ai-context/ai-context.ts';
import { aiMetrics } from '#plugins/ai-metrics/ai-metrics.ts';
import { download } from '#plugins/download/download.ts';
import { help } from '#plugins/help/help.ts';
import { luma } from '#plugins/luma/luma.ts';
import { pdf } from '#plugins/pdf/pdf.ts';
import { ping } from '#plugins/ping.ts';
import { rank } from '#plugins/rank/rank.ts';
import { reminders } from '#plugins/reminders/reminders.ts';
import { resumo } from '#plugins/resumo/resumo.ts';
import { spontaneous } from '#plugins/spontaneous/spontaneous.ts';
import { sticker } from '#plugins/sticker/sticker.ts';
import { stickerConvert } from '#plugins/sticker-convert/sticker-convert.ts';
import { stickerText } from '#plugins/sticker-text/sticker-text.ts';
import { transcribe } from '#plugins/transcribe/transcribe.ts';
import { usage } from '#plugins/usage/usage.ts';
import { userNames } from '#plugins/user-names/user-names.ts';
import { utils } from '#plugins/utils/utils.ts';
import { webSearch } from '#plugins/web-search/web-search.ts';

let bot: TestBot | undefined;
afterEach(async () => {
  await bot?.stop();
  bot = undefined;
});

const http = createHttp({ port: 0, hostname: '127.0.0.1' });
const TOKEN = 'token-de-teste-com-16+';

async function start(model = scripted('oi')) {
  bot = await createTestBot({
    http,
    api: { auth: { bootstrapToken: TOKEN } },
    plugins: [
      ping,
      metrics,
      ai,
      fakeProvider({ a: model }, { nativeSearch: true }),
      aiMetrics,
      aiContext,
      luma,
      spontaneous,
      resumo,
      transcribe,
      webSearch(),
      help,
      sticker,
      stickerText,
      stickerConvert,
      pdf(),
      reminders,
      download({}),
      userNames,
      rank,
      usage,
      utils,
    ],
    pluginConfig: {
      ai: { models: [{ model: 'fake:a' }] },
      luma: { thinkingDelayMs: { min: 0, max: 0 } },
    },
  });
  return bot;
}

describe('composição do app', () => {
  it('sobe com todos os plugins, sem conflito de comando, serviço ou dependência', async () => {
    const b = await start();

    const loaded = b.bot.plugins().filter((p) => p.status === 'loaded');
    expect(loaded.map((p) => p.name)).toEqual(
      expect.arrayContaining([
        'ai',
        'ai-metrics',
        'ai-context',
        'luma',
        'spontaneous',
        'resumo',
        'transcribe',
        'web-search',
        'usage',
      ]),
    );
    expect(b.bot.plugins().filter((p) => p.status !== 'loaded')).toEqual([]);
  });

  it('o dashboard atende com o primeiro acesso, o admin dos plugins e as métricas da Luma', async () => {
    const b = await start();
    await b.receive({ text: 'oi', sender: { id: 'ana@x', name: 'Ana' } });

    const origin = `http://127.0.0.1:${http.port}`;
    expect((await fetch(`${origin}/api/plugins`)).status).toBe(401);
    const accept = await fetch(`${origin}/api/auth/invites/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: TOKEN,
        name: 'Dona',
        email: 'dona@exemplo.com',
        password: 'uma senha bem longa',
      }),
    });
    expect(accept.ok).toBe(true);
    const cookie = accept.headers.get('set-cookie')?.split(';')[0] ?? '';
    const get = (path: string) => fetch(`${origin}/api/${path}`, { headers: { cookie } });

    const { plugins } = (await (await get('plugins')).json()) as {
      plugins: { name: string; status: string }[];
    };
    expect(plugins.find((p) => p.name === 'luma')?.status).toBe('loaded');
    expect(JSON.stringify(await (await get('plugins/metrics/catalog')).json())).toMatch(
      /"ai_attempts_total"/,
    );
    // O painel genérico saiu: o bot só serve a API, o dashboard é o `dashboard/`.
    expect((await fetch(`${origin}/plugins/dashboard/`)).status).toBe(404);
  });

  it('!help lista os comandos novos agrupados', async () => {
    const b = await start();

    await b.receive({ text: '!help' });

    const text = b.sent
      .flatMap(({ content }) => (content.type === 'text' ? [content.text] : []))
      .join('\n');
    expect(text).toMatch(/Inteligência artificial\*\n.*!luma/);
    expect(text).toMatch(/!resumo/);
    expect(text).toMatch(/!transcribe\* \(!t\)/);
    expect(text).toMatch(/!persona/);
  });

  it('a conversa com a Luma conta no rank e aparece no !luma stats', async () => {
    const b = await start();

    await b.receive({ text: 'oi', sender: { id: 'ana@x', name: 'Ana' } });
    await b.receive({ text: '!rank global' });
    await b.receive({ text: '!luma stats' });

    expect(b.sent).toContainText(/— 1/);
    expect(b.sent).toContainText(/Respostas: 1/);
  });

  it('a Luma pode criar figurinha pelo ai.tools do sticker', async () => {
    const { toolAnswer } = await import('#plugins/ai/testing.ts');
    const b = await start(scripted(toolAnswer('create_sticker', {}), 'prontinho'));

    await b.receive({ text: 'faz uma figurinha dessa imagem', image: fixtures.image() });

    expect(b.sent).toContainSticker();
    expect(b.sent).toHaveReplied('prontinho');
  });
});

// A composição de verdade (`composeLuma`, a mesma do `createLumaBot`), com os plugins extras como
// uma instância de fora os passaria: pela API estável do `index.ts`.
describe('composição exportável', () => {
  async function startLuma(options: Pick<LumaBotOptions, 'extraPlugins' | 'middlewares'> = {}) {
    bot = await createTestBot({
      ...composeLuma({
        onPairing: () => {
          // O transport falso já vem pareado: nada a mostrar.
        },
        onGiveUp: () => {
          // O transport falso não desiste de reconectar.
        },
        ...options,
        // O `ai` sem chave real: o provider falso entra como extra, depois dos públicos.
        extraPlugins: [fakeProvider({ a: scripted('oi') }), ...(options.extraPlugins ?? [])],
      }),
      pluginConfig: {
        ai: { models: [{ model: 'fake:a' }] },
        luma: { thinkingDelayMs: { min: 0, max: 0 } },
      },
    });
    return bot;
  }

  it('sem plugins extras, sobe todos os plugins da Luma', async () => {
    const b = await startLuma();

    const names = b.bot.plugins().map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(['ai', 'luma', 'usage', 'pairing', 'welcome']));
    expect(b.bot.plugins().filter((p) => p.status !== 'loaded')).toEqual([]);
  });

  it('um plugin extra observa o usage, consulta o histórico e um middleware barra a mensagem', async () => {
    const seen: UsageEntry[] = [];
    const observer: UsageObserver = ({ at: _, ...entry }) => {
      seen.push(entry);
    };
    const quota = definePlugin({
      name: 'quota',
      version: '0.0.0',
      engine: '<1.0.0',
      dependsOn: { usage: '*' },
      setup: (ctx) => {
        ctx.services.contribute('usage.observers', observer);
        ctx.commands.add({
          name: 'cota',
          description: 'Uso dos últimos dias',
          run: async ({ message }) => {
            const rows = await ctx.services.get('usage').history(personId(message.sender));
            return `usos: ${rows.reduce((n, r) => n + r.count, 0)}`;
          },
        });
      },
    });
    const blocked: Middleware<BotMessageContext> = async (ctx, next) => {
      if (ctx.text === 'bloqueado') return;
      await next();
    };

    const b = await startLuma({ extraPlugins: [quota], middlewares: { use: [blocked] } });
    await b.receive({ text: 'oi', sender: { id: 'ana@x', name: 'Ana' } });
    await b.receive({ text: '!cota', sender: { id: 'ana@x', name: 'Ana' } });
    expect(b.sent).toContainText('usos: 1');
    b.transport.clear();
    await b.receive({ text: 'bloqueado', sender: { id: 'ana@x', name: 'Ana' } });

    expect(seen).toContainEqual(expect.objectContaining({ action: 'luma', outcome: 'ok' }));
    expect(b.bot.plugins().find((p) => p.name === 'quota')?.status).toBe('loaded');
    expect(b.sent).toEqual([]);
  });
});
