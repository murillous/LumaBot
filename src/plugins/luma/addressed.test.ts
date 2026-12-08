import { definePlugin } from '@usebridger/core';
import { createTestBot, DEFAULT_SELF, type TestBot } from '@usebridger/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { ai } from '#plugins/ai/ai.ts';
import { fakeProvider, scripted } from '#plugins/ai/testing.ts';
import { aiContext } from '#plugins/ai-context/ai-context.ts';
import { type LumaService, luma } from './luma.ts';

let bot: TestBot | undefined;
afterEach(async () => {
  await bot?.stop();
  bot = undefined;
});

const group = { id: 'grupo@fake', isGroup: true };
const FAST = { thinkingDelayMs: { min: 0, max: 0 } };

// Plugin de fora (a cota de uma instância): guarda o serviço no setup, que o reload da `luma`
// roda de novo porque ele depende dela.
let service: LumaService | undefined;
const quota = definePlugin({
  name: 'quota',
  version: '0.0.0',
  engine: '<1.0.0',
  dependsOn: { luma: '^0.1.0' },
  setup: (ctx) => {
    service = ctx.services.get('luma');
  },
});

async function start() {
  bot = await createTestBot({
    plugins: [ai, fakeProvider({ a: scripted('oi') }), aiContext, luma, quota],
    pluginConfig: { ai: { models: [{ model: 'fake:a' }] }, luma: FAST },
  });
  return bot;
}

const addressed = (...args: Parameters<LumaService['addressed']>) => {
  if (!service) throw new Error('serviço luma ausente');
  return service.addressed(...args);
};

describe('serviço luma: addressed', () => {
  it('conversa privada chama a Luma', async () => {
    const b = await start();

    expect(addressed(await b.receive({ text: 'bom dia' }))).toBe(true);
  });

  it('em grupo, só o nome, a citação de fala dela ou a menção chamam', async () => {
    const b = await start();

    expect(addressed(await b.receive({ text: 'bom dia, pessoal', chat: group }))).toBe(false);
    expect(addressed(await b.receive({ text: 'a luma sabe?', chat: group }))).toBe(true);
    const quoting = await b.receive({
      text: 'sério?',
      chat: group,
      quoted: { text: 'eu amo pizza', fromMe: true, chat: group },
    });
    expect(addressed(quoting)).toBe(true);
    const mention = await b.receive({
      text: '@bot vem cá',
      chat: group,
      mentions: [{ ...DEFAULT_SELF, tag: '@bot' }],
    });
    expect(addressed(mention)).toBe(true);
  });

  it('mensagem de outro bot não chama', async () => {
    const b = await start();

    expect(addressed(await b.receive({ text: 'luma, oi', sender: { isBot: true } }))).toBe(false);
  });

  it('usa o texto de trabalho quando dado', async () => {
    const b = await start();
    const m = await b.receive({ text: 'bom dia', chat: group });

    expect(addressed(m, 'luma, bom dia')).toBe(true);
    expect(addressed(m, null)).toBe(false);
  });

  it('dá a mesma resposta que a Luma usa para responder', async () => {
    const b = await start();

    await b.receive({ text: 'bom dia, pessoal', chat: group });
    expect(b.sent).toHaveLength(0);
    expect(addressed(await b.receive({ text: 'ei luma', chat: group }))).toBe(true);
    expect(b.sent.length).toBeGreaterThan(0);
  });

  it('depois do reload com names novos, segue os novos', async () => {
    const b = await start();

    await b.bot.config.setOverrides('luma', { ...FAST, names: ['bia'] });

    expect(addressed(await b.receive({ text: 'a bia sabe?', chat: group }))).toBe(true);
    expect(addressed(await b.receive({ text: 'a luma sabe?', chat: group }))).toBe(false);
    expect(b.sent).toHaveLength(1);
  });
});
