import { definePlugin } from '@usebridger/core';
import { createTestBot, type TestBot } from '@usebridger/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ai } from './ai.ts';
import { fakeProvider, promptText, scripted, toolAnswer } from './testing.ts';
import {
  type AiToolContext,
  type AiToolGuard,
  aiTool,
  invokeTool,
  ok,
  TOOL_GUARD_FAILED,
} from './tools.ts';

let bot: TestBot | undefined;
afterEach(async () => {
  await bot?.stop();
  bot = undefined;
});

const run = vi.fn(async ({ text }: { text: string }) => ok({ echoed: text }));
const echo = aiTool({
  name: 'echo',
  description: 'Devolve o texto',
  args: z.object({ text: z.string().transform((t) => t.trim()) }),
  run,
});

const toolCtx = () => ({ log: { event: vi.fn() } }) as unknown as AiToolContext;

afterEach(() => run.mockClear());

describe('invokeTool com guardas', () => {
  it('sem guarda, roda a tool', async () => {
    expect(await invokeTool(echo, { text: 'oi' }, toolCtx(), [])).toEqual({
      ok: true,
      echoed: 'oi',
    });
  });

  it('guarda que deixa passar recebe a tool, os argumentos validados e o contexto', async () => {
    const ctx = toolCtx();
    const guard = vi.fn<AiToolGuard>(() => null);

    expect(await invokeTool(echo, { text: ' oi ' }, ctx, [guard])).toEqual({
      ok: true,
      echoed: 'oi',
    });
    expect(guard).toHaveBeenCalledExactlyOnceWith({ tool: echo, args: { text: 'oi' }, ctx });
  });

  it('a primeira recusa vence: a tool e os guardas seguintes não rodam', async () => {
    const after = vi.fn<AiToolGuard>(() => null);
    const guards: AiToolGuard[] = [
      () => null,
      async () => ({ error: 'no-quota', detail: 'sem saldo de transcrição' }),
      () => ({ error: 'outro' }),
      after,
    ];

    expect(await invokeTool(echo, { text: 'oi' }, toolCtx(), guards)).toEqual({
      ok: false,
      error: 'no-quota',
      detail: 'sem saldo de transcrição',
    });
    expect(run).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
  });

  it('guarda que lança vai para o log e não barra a tool', async () => {
    const ctx = toolCtx();
    const guards: AiToolGuard[] = [
      () => {
        throw new Error('boom');
      },
      () => Promise.reject(new Error('boom')),
    ];

    expect(await invokeTool(echo, { text: 'oi' }, ctx, guards)).toEqual({
      ok: true,
      echoed: 'oi',
    });
    expect(ctx.log.event).toHaveBeenCalledTimes(2);
    expect(ctx.log.event).toHaveBeenCalledWith(TOOL_GUARD_FAILED, {
      err: expect.any(Error),
      tool: 'echo',
    });
  });

  it('argumento inválido não chega ao guarda', async () => {
    const guard = vi.fn<AiToolGuard>(() => null);

    expect(await invokeTool(echo, { text: 1 }, toolCtx(), [guard])).toMatchObject({
      error: 'invalid-args',
    });
    expect(guard).not.toHaveBeenCalled();
  });
});

describe('ponto ai.toolGuards', () => {
  // Plugin de outro dono: contribui a tool, um guarda e um comando que chama a IA com a mensagem.
  const owner = (guard?: AiToolGuard) =>
    definePlugin({
      name: 'owner',
      version: '0.0.0',
      engine: '<1.0.0',
      dependsOn: { ai: '^0.1.0' },
      setup: (ctx) => {
        ctx.services.contribute('ai.tools', echo);
        if (guard) ctx.services.contribute('ai.toolGuards', guard);
        ctx.commands.add({
          name: 'ask',
          run: async (c) =>
            (
              await ctx.services.get('ai').generate({
                purpose: 'teste',
                messages: [{ role: 'user', content: 'oi' }],
                toolContext: { message: c.message, reply: c.reply, signal: c.signal, log: c.log },
              })
            ).text,
        });
      },
    });

  async function ask(guard?: AiToolGuard) {
    const model = scripted(toolAnswer('echo', { text: 'oi' }), 'feito');
    bot = await createTestBot({
      plugins: [ai, fakeProvider({ a: model }), owner(guard)],
      pluginConfig: { ai: { models: [{ model: 'fake:a' }] } },
    });
    await bot.receive({ text: '!ask' });
    return model;
  }

  it('sem guarda, a tool roda como antes', async () => {
    const model = await ask();

    expect(run).toHaveBeenCalledOnce();
    expect(promptText(model, 1)).toContain('echoed');
  });

  it('a recusa do guarda chega ao modelo como resultado da tool', async () => {
    const guard = vi.fn<AiToolGuard>(({ tool, ctx }) =>
      tool.name === 'echo' && ctx.message.text === '!ask' ? { error: 'no-quota' } : null,
    );
    const model = await ask(guard);

    expect(guard).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
    expect(promptText(model, 1)).toContain('no-quota');
    expect(bot?.sent).toHaveReplied('feito');
  });
});
