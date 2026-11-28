import {
  type Contact,
  definePlugin,
  type Logger,
  type Message,
  type PluginDefinition,
  type Reply,
} from '@usebridger/core';
import { NoObjectGeneratedError } from 'ai';
import { z } from 'zod';
import { AiUnavailableError, chainItem } from '#plugins/ai/ai.ts';
import { personId } from '#plugins/ai/person-id.ts';
import { cleanResponse, splitIntoParts } from '#plugins/ai/response.ts';
import { aiTool, fail, mediaMessage, ok } from '#plugins/ai/tools.ts';
import type { MemoryDoc } from '#plugins/ai-context/memory.ts';
import { type Entry, mediaLabel, replyNote, stripHeader } from '#plugins/ai-context/transcript.ts';
import {
  AI_METRICS_FAILED,
  ERROR_NOTICE_FAILED,
  MEMORY_MIGRATION_FAILED,
  NAME_FAILED,
  PERSONA_CREATE_FAILED,
  REPLY_FAILED,
  TYPING_FAILED,
} from './log-events.ts';
import {
  PersonaParseError,
  parsePersona,
  personaPrompt,
  personaSchema,
  slugify,
} from './persona-generator.ts';
import { DEFAULT_PERSONA, PERSONAS, type Persona } from './personas.ts';
import { buildPrompt, type QuotedInfo, quotedContext } from './prompt.ts';
import { renderStats } from './stats.ts';
import { isTriggered, stripTrigger } from './trigger.ts';

/** A chat já tem as personas que a Luma deixa criar. */
export class PersonaLimitError extends Error {
  override readonly name = 'PersonaLimitError';
}

export type PersonaRemoval =
  | { readonly removed: true; readonly wasActive: boolean }
  | { readonly removed: false; readonly reason: 'predefined' | 'not-found' };

/** Personas por chat: as de fábrica mais as que o chat criou. */
export interface PersonasService {
  /** Na ordem do menu: fábrica primeiro, depois as do chat. */
  list(chatId: string): Promise<Persona[]>;
  active(chatId: string): Promise<Persona>;
  /** Ativa a persona pela `key`; `null` se o chat não a tem. */
  select(chatId: string, key: string, isGroup?: boolean): Promise<Persona | null>;
  /**
   * Gera uma persona da descrição, guarda no chat e a ativa. Lança `PersonaLimitError` no teto,
   * `PersonaParseError` se a IA não devolve algo aproveitável e `AiUnavailableError` sem IA.
   */
  create(
    chatId: string,
    description: string,
    signal?: AbortSignal,
    isGroup?: boolean,
  ): Promise<Persona>;
  /** Só as personas criadas no chat saem; as de fábrica ficam. */
  remove(chatId: string, key: string, isGroup?: boolean): Promise<PersonaRemoval>;
}

export interface LumaService {
  readonly personas: PersonasService;
  /** Esquece a transcrição do chat da mensagem (em grupo, a de todos). */
  clearHistory(message: Pick<Message, 'chat' | 'sender'>): void;
  /**
   * A mensagem chama a Luma: privado, citação de fala dela, nome em `names` ou menção. A mesma
   * regra que ela usa para responder, com a config viva. `text` é o texto de trabalho (o
   * `ctx.text` de um middleware); ausente, vale o `message.text`.
   */
  addressed(message: Message, text?: string | null): boolean;
}

declare module '@usebridger/core' {
  interface Services {
    luma: LumaService;
  }
}

const MESSAGES = {
  historyCleared: '🗑️ Memória limpa nesta conversa!',
  lumaUsage: 'ℹ️ Use: *{prefix}luma clear* ou *{prefix}luma stats*',
  unavailable: 'Tô sem cabeça agora, volta daqui a pouco.',
  personaHeader: '🎭 *CONFIGURAÇÃO DA LUMA*\n_Escolha a personalidade:_',
  personaCurrent: '🔹 Atual neste chat: {name}',
  personaFooter:
    '_A mudança é aplicada imediatamente neste chat. Criar: *{prefix}persona criar <descrição>*; apagar uma criada (🗑️): *{prefix}persona deletar <número ou nome>*_',
  markDefault: ' ⭐ (Padrão)',
  markCustom: ' 🗑️',
  personaChanged: '✅ Personalidade alterada para: *{name}*',
  personaInvalid: '❌ Opção inválida. Tente o número da lista ou o nome da personalidade.',
  personaCreateHelp:
    'Pra eu virar um personagem novo, me conta como ele é logo depois do *criar*.\nEx: `{prefix}persona criar uma vó fofa que adora fazer bolo`',
  personaLimit:
    'Opa, esse chat já tem o limite de personas criadas ({max}) 😅\nApaga alguma com `{prefix}persona deletar <número>` antes de criar outra.',
  personaCreateOk: 'Prontinho! Agora eu sou *{name}*! 😎',
  personaCreateFail: 'Eita, não rolou criar essa persona agora 🥺 Tenta de novo daqui a pouco?',
  personaDeleteOk: '🗑️ Pronto, apaguei a persona *{name}*.',
  personaDeleteActive: '\nComo era a que tava ativa, voltei pra padrão.',
  statsTitle: '📊 *Estatísticas da Luma* (últimos {days} dias)',
  statsConversations: '🧠 Conversas ativas: {count}',
  statsResponses: '💬 Respostas: {count} ({rate} de sucesso)',
  statsFallback: '↪️ Salvas pelo fallback: {count}',
  statsTokens: '🔤 Tokens: {input} de entrada, {output} de saída',
  statsCache: '♻️ Cache: {rate} da entrada',
  statsLatency: '⚡ Latência: p50 {p50}, p95 {p95}',
  statsCost: '💵 Custo estimado: {cost}',
  statsUnpriced: '⚠️ Sem preço na tabela: {models}',
  statsModelsTitle: '*Por modelo*',
  statsModel: '• {model}: {count} respostas ({cost})',
  statsNoData: 'Nenhuma resposta da IA registrada nesse período.',
  personaDeletePredefined:
    'Essa é de fábrica, não dá pra apagar 😅 Só dá pra deletar as que foram criadas aqui no chat.',
};

/** Cadeia de modelos no formato do `ai` (`provider:modelo`); o `ai` valida de novo a cada chamada. */
const chain = z.array(chainItem);

const config = z.object({
  /** Como a Luma é chamada no chat; cada nome vale como gatilho em qualquer ponto do texto. */
  names: z.array(z.string().min(1)).min(1).default(['luma']),
  /** Cadeia só da Luma, no formato do `ai`. Vazio usa a cadeia principal. */
  models: chain.default([]),
  /** Cadeia para a mensagem com imagem (nem todo modelo enxerga). Vazio usa `models`. */
  visionModels: chain.default([]),
  /** Persona de um chat que nunca escolheu. */
  defaultPersona: z.string().default(DEFAULT_PERSONA),
  /** Personas que cada chat pode criar. */
  maxCustomPersonas: z.number().int().min(0).default(10),
  /**
   * Balões da resposta. Quantos mandar é decisão do modelo, que usa o mínimo possível:
   * `maxPartLength` só corta o texto que veio sem `[PARTE]`, e `maxParts` é a trava contra loop.
   */
  maxPartLength: z.number().int().min(20).default(1500),
  maxParts: z.number().int().min(1).default(6),
  /** Espera "digitando" antes de gerar, sorteada entre `min` e `max`; 0 desliga. */
  thinkingDelayMs: z
    .object({
      min: z.number().int().nonnegative().default(2000),
      max: z.number().int().nonnegative().default(5000),
    })
    .refine((d) => d.min <= d.max, 'min não pode passar de max')
    .default({ min: 2000, max: 5000 }),
  /** Prazo da resposta inteira (espera, modelo, tools): acima do padrão de 30 s dos listeners. */
  replyTimeoutMs: z.number().int().positive().default(180_000),
  /** Quando chamam sem dizer nada. */
  boredReplies: z
    .array(z.string())
    .min(1)
    .default(['Fala logo, mds...', 'Tô ouvindo, pode falar.', '🙄 Digita aí...']),
  /** Quando a resposta falha por outro motivo que não a IA estar fora. */
  errorReplies: z
    .array(z.string())
    .min(1)
    .default([
      'Ahn?',
      'Não entendi direito, pode repetir?',
      'Acho que tô com cera no ouvido hoje...',
    ]),
});

const pick = <T>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)] as T;

/** Espera `ms`, mas acorda na hora se o `signal` abortar; nenhum timer sobrevive ao plugin. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

type PersonaDoc = {
  chatId: string;
  key: string;
  name: string;
  description: string;
  context: string;
  style: string;
  traits: string[];
};

/** O que a conversa precisa de uma mensagem; o listener e (se preciso) um passo fornecem. */
interface Incoming {
  readonly message: Message;
  readonly text: string;
  readonly reply: Reply;
  readonly signal: AbortSignal;
  readonly log: Logger;
  /** A transcrição do chat antes desta fala. */
  readonly prior: readonly Entry[];
  /** Esta fala na transcrição; ausente se ela não tem texto nem mídia (uma localização). */
  readonly current: Entry | undefined;
}

/**
 * A Luma: responde em conversa privada, quando citada, chamada pelo nome ou mencionada, com
 * histórico, persona por chat e as ferramentas do ponto `ai.tools`. A IA em si (cadeia de modelos,
 * fallback, métricas) é do plugin `ai`; aqui fica o que é da personagem.
 */
export const luma: PluginDefinition = definePlugin({
  name: 'luma',
  version: '0.1.0',
  engine: '<1.0.0',
  dependsOn: { ai: '^0.1.0', 'ai-context': '^0.1.0' },
  config,
  messages: MESSAGES,
  setup: async (ctx) => {
    const cfg = ctx.config;
    const ai = ctx.services.get('ai');
    const tools = ctx.services.extensionPoint('ai.tools');
    const context = ctx.services.get('aiContext');
    const docs = ctx.storage.collection<PersonaDoc>('personas', { indexes: ['chatId'] });
    const kv = ctx.storage.kv;
    const factory = new Map(PERSONAS.map((p) => [p.key, p]));
    const defaultKey = factory.has(cfg.defaultPersona) ? cfg.defaultPersona : DEFAULT_PERSONA;

    // ---- personas -------------------------------------------------------------------------

    const custom = async (chatId: string): Promise<Persona[]> =>
      (await docs.find({ where: { chatId } })).map(({ id: _id, chatId: _c, ...p }) => p);

    // Em conversa privada o id do chat é o número do contato: vai pseudonimizado. Sem `isGroup`
    // (chamada que não sabe), assume privado, o lado seguro.
    const auditChat = (chatId: string, isGroup = false) =>
      isGroup ? chatId : ctx.pseudonym(chatId);

    const personas: PersonasService = {
      list: async (chatId) => [...PERSONAS, ...(await custom(chatId))],
      active: async (chatId) => {
        const key = await kv.get<string>(`persona:${chatId}`);
        const all = await personas.list(chatId);
        // Persona apagada (ou config trocada) cai na padrão, nunca em erro.
        return (
          all.find((p) => p.key === key) ?? factory.get(defaultKey) ?? (PERSONAS[0] as Persona)
        );
      },
      select: async (chatId, key, isGroup) => {
        const found = (await personas.list(chatId)).find((p) => p.key === key);
        if (!found) return null;
        await kv.set(`persona:${chatId}`, key);
        // Sem o texto da persona: o que importa é qual e onde, não o conteúdo.
        ctx.audit.record({
          action: 'luma.persona.set',
          target: { type: 'chat', id: auditChat(chatId, isGroup) },
          details: { key },
        });
        return found;
      },
      create: async (chatId, description, signal, isGroup) => {
        const existing = await custom(chatId);
        if (existing.length >= cfg.maxCustomPersonas) throw new PersonaLimitError();
        const request = {
          purpose: 'persona',
          messages: [{ role: 'user' as const, content: personaPrompt(description) }],
          output: personaSchema,
          ...(cfg.models.length > 0 && { models: cfg.models }),
          ...(signal && { signal }),
        };
        const generatePersona = async () => {
          try {
            return parsePersona((await ai.generate(request)).output);
          } catch (err) {
            // Objeto fora do schema: para o usuário é a mesma persona inválida.
            if (NoObjectGeneratedError.isInstance(err)) {
              throw new PersonaParseError('a IA não devolveu um objeto de persona', { cause: err });
            }
            throw err;
          }
        };
        // Nem todo provider garante o schema: o DeepSeek só tem `json_object`, e o schema vai como
        // texto no sistema. Uma segunda tentativa resolve a maioria das respostas fora do formato.
        let parsed: ReturnType<typeof parsePersona>;
        try {
          parsed = await generatePersona();
        } catch (err) {
          if (!(err instanceof PersonaParseError)) throw err;
          parsed = await generatePersona();
        }
        const key = slugify(parsed.name, [...factory.keys(), ...existing.map((p) => p.key)]);
        const persona: Persona = { key, ...parsed };
        await docs.insert({ chatId, ...persona, traits: [...persona.traits] });
        await kv.set(`persona:${chatId}`, key);
        ctx.audit.record({
          action: 'luma.persona.create',
          target: { type: 'chat', id: auditChat(chatId, isGroup) },
          details: { key },
        });
        return persona;
      },
      remove: async (chatId, key, isGroup) => {
        if (factory.has(key)) return { removed: false, reason: 'predefined' };
        const removed = await docs.delete({ chatId, key });
        if (removed === 0) return { removed: false, reason: 'not-found' };
        const wasActive = (await kv.get<string>(`persona:${chatId}`)) === key;
        if (wasActive) await kv.delete(`persona:${chatId}`);
        ctx.audit.record({
          action: 'luma.persona.delete',
          target: { type: 'chat', id: auditChat(chatId, isGroup) },
          details: { key, wasActive },
        });
        return { removed: true, wasActive };
      },
    };

    const clearHistory = (message: Pick<Message, 'chat' | 'sender'>) => {
      context.forget(message.chat.id);
    };
    // Só o pedido explícito de esquecer é auditado (comando e tool); limpar ao trocar de persona
    // já está coberto pela ação da persona. Quem pediu sai como ator `contact` pelo kernel. O
    // pedido explícito apaga também a memória longa do chat; trocar de persona, não.
    const auditClear = async (message: Pick<Message, 'chat' | 'sender'>) => {
      await context.clear(message.chat.id);
      ctx.audit.record({
        action: 'luma.history.clear',
        target: { type: 'chat', id: auditChat(message.chat.id, message.chat.isGroup) },
      });
    };
    const mentionsSelf = (m: Message): boolean => {
      const self = ctx.self;
      if (!self) return false;
      return m.mentions.some((c) => c.id === self.id || (!!self.phone && c.phone === self.phone));
    };

    // A regra única de quando a Luma responde: o listener e o serviço usam esta função, para quem
    // decide antes dela (a cota de uma instância) nunca discordar. Lê o `cfg` deste setup, que o
    // reload troca junto com o serviço.
    const addressed = (m: Message, text: string | null = m.text): boolean =>
      !m.sender.isBot &&
      (!m.chat.isGroup ||
        m.quoted?.fromMe === true ||
        isTriggered(text, cfg.names) ||
        mentionsSelf(m));

    ctx.services.provide('luma', { personas, clearHistory, addressed });

    // A memória longa era da Luma até o `ai-context` existir: os fatos guardados no storage dela
    // passam para ele uma vez. Falhou, ficam aqui e a migração tenta de novo no próximo boot.
    const legacy = ctx.storage.collection<MemoryDoc>('memory', { indexes: ['chatId'] });
    try {
      const facts = await legacy.find();
      if (facts.length > 0) {
        await context.importMemory(facts);
        await legacy.delete({});
      }
    } catch (err) {
      ctx.log.event(MEMORY_MIGRATION_FAILED, { err });
    }

    // ---- a conversa -----------------------------------------------------------------------

    /** Nome de exibição: o apelido do `user-names`, se o plugin existe; senão o do perfil. */
    const nameOf = async (contact: Contact): Promise<string> => {
      if (ctx.services.has('userNames')) {
        try {
          return await ctx.services.get('userNames').displayName(contact.id);
        } catch (err) {
          ctx.log.event(NAME_FAILED, { err });
        }
      }
      return contact.name ?? 'Usuário';
    };

    const hasTool = (name: string) => tools.list().some((t) => t.name === name);

    const quotedOf = async (m: Message): Promise<QuotedInfo | null> => {
      const q = m.quoted;
      if (!q) return null;
      return {
        text: q.text,
        senderName: q.fromMe ? 'Luma' : await nameOf(q.sender),
        fromLuma: q.fromMe,
        visual: q.type === 'sticker' ? 'figurinha' : q.type === 'image' ? 'imagem' : null,
      };
    };

    /**
     * A citação na fala de agora: pela transcrição, se a citada ainda está nela (só o ID); senão,
     * pelo texto dela, como antes.
     */
    const quoteNote = async (i: Incoming): Promise<string> => {
      const lastLuma = i.prior.findLast((e) => e.fromSelf);
      const replyTo = i.current?.replyTo;
      const cited = replyTo ? i.prior.find((e) => e.ref === replyTo) : undefined;
      // Citar a última fala dela é só continuação: ela já está logo antes, na transcrição.
      if (cited) return cited === lastLuma ? '' : replyNote(cited, context.speech);
      return quotedContext(await quotedOf(i.message), lastLuma?.text ?? undefined);
    };

    const converse = async (i: Incoming): Promise<void> => {
      const { message, signal } = i;
      const chat = message.chat;
      try {
        const senderName = i.current?.name ?? (await nameOf(message.sender));
        const image = await context.image(message, i.log);
        const hasAudio = mediaMessage(message, ['voice', 'audio']) !== null;

        let userText = stripTrigger(i.text, cfg.names);
        if (!userText && image) {
          userText =
            message.type === 'sticker' || message.quoted?.type === 'sticker'
              ? '[O usuário respondeu com uma figurinha/sticker. Analise a imagem visualmente, entenda a emoção dela e reaja ao contexto]'
              : '[O usuário enviou uma imagem. Analise o conteúdo]';
        }
        if (!userText && hasAudio) {
          userText = hasTool('transcribe_audio')
            ? '[O usuário mandou um áudio. Ouça-o com a ferramenta de transcrição antes de responder]'
            : '[O usuário mandou um áudio que você não consegue ouvir]';
        }

        const quoted = await quoteNote(i);
        if (quoted) userText = userText ? `${quoted} ${userText}` : quoted;
        // Mídia sem imagem anexada (vídeo, documento) só aparece como marca, como na transcrição.
        if (i.current?.media && !image && userText)
          userText = `${mediaLabel(i.current, context.speech)} ${userText}`;

        if (!userText) {
          await i.reply(pick(cfg.boredReplies));
          return;
        }

        if (ctx.capabilities.has('typing')) {
          await ctx.send.typing(chat.id, 'text').catch((err: unknown) => {
            i.log.event(TYPING_FAILED, { err });
          });
        }
        const { min, max } = cfg.thinkingDelayMs;
        // A compactação, quando precisa, roda durante o "digitando": não soma à espera.
        const [, built] = await Promise.all([
          sleep(min + Math.random() * (max - min), signal),
          context.build({
            message,
            observed: { prior: i.prior, current: i.current },
            signal,
            log: i.log,
            name: 'Luma',
            // O resumo usa a cadeia da Luma, como a resposta.
            ...(cfg.models.length > 0 && { models: cfg.models }),
          }),
        ]);

        const { instructions, messages } = buildPrompt({
          persona: await personas.active(chat.id),
          timeZone: context.timeZone,
          guide: context.guide('Luma', built.memory),
          speech: context.speech,
          senderName,
          userText,
          history: built.turns,
          ...(built.summary && { summary: built.summary }),
          ...(built.memory && { memory: built.memory }),
          ...(built.header && { header: built.header }),
          today: built.today,
          ...(image && { image }),
        });
        const models = image && cfg.visionModels.length > 0 ? cfg.visionModels : cfg.models;
        const result = await ai.generate({
          purpose: 'luma',
          instructions,
          messages,
          signal,
          toolContext: { message, reply: i.reply, signal, log: i.log },
          // A resposta entra no `usage` de quem pediu, com o custo, pelo observer do `ai-metrics`.
          actor: { id: personId(message.sender), chatId: chat.id },
          ...(models.length > 0 && { models }),
        });

        const text = stripHeader(cleanResponse(result.text));
        const parts = splitIntoParts(text, {
          maxLength: cfg.maxPartLength,
          maxParts: cfg.maxParts,
        });
        // Trocar de persona ou limpar a memória por tool é recomeçar: guardar esta troca levaria a
        // fala da persona anterior para dentro da nova.
        const restarted = result.toolCalls.some(
          (c) => (c.name === 'create_persona' || c.name === 'clear_history') && isOk(c.result),
        );
        const ids: string[] = [];
        for (const part of parts) ids.push((await i.reply(part)).id);
        // A fala dela entra na transcrição como foi ao chat, com o ID de cada balão: quem citar
        // qualquer um deles cita esta fala.
        if (parts.length > 0 && !restarted) {
          context.record(chat.id, { text: parts.join(' '), name: 'Luma' }, ids);
        }
        if (parts.length === 0 && result.toolCalls.length === 0) {
          await i.reply(pick(cfg.errorReplies));
        }
      } catch (err) {
        if (signal.aborted) throw err;
        i.log.event(REPLY_FAILED, { err });
        const text =
          err instanceof AiUnavailableError
            ? ctx.plugin.messages.unavailable
            : pick(cfg.errorReplies);
        await i.reply(text).catch((replyErr: unknown) => {
          i.log.event(ERROR_NOTICE_FAILED, { err: replyErr });
        });
      }
    };

    ctx.events.on('message', { timeoutMs: cfg.replyTimeoutMs }, async (e) => {
      const m = e.message;
      const text = e.text ?? '';
      // Reivindica antes de qualquer `await`: os listeners de prioridade menor (`spontaneous`)
      // começam na mesma volta e só veem o que já foi reivindicado.
      if (e.claimed || !addressed(m, e.text)) return;
      e.claim();

      // O `ai-context` grava toda fala, chamem a Luma ou não; aqui ela espera a gravação desta e
      // recebe o que veio antes, que é o contexto.
      const { prior, current } = await context.observe(m, text);

      await converse({
        message: m,
        text,
        reply: e.reply,
        signal: e.signal,
        log: e.log,
        prior,
        current,
      });
    });

    // ---- comandos -------------------------------------------------------------------------

    const STATS_DAYS = 7;
    /** Os números da IA vêm do `aiMetrics`, se ele existe; sem ele, só o que a Luma sabe sozinha. */
    const stats = async (t: Parameters<typeof renderStats>[3]): Promise<string> => {
      let summary = null;
      if (ctx.services.has('aiMetrics')) {
        try {
          summary = await ctx.services.get('aiMetrics').summary({ days: STATS_DAYS });
        } catch (err) {
          ctx.log.event(AI_METRICS_FAILED, { err });
        }
      }
      return renderStats(context.conversations(), summary, STATS_DAYS, t);
    };

    ctx.commands.add({
      name: 'luma',
      aliases: ['lc', 'clear', 'ls'],
      description: 'Memória e estatísticas da Luma: `!luma clear` ou `!luma stats` (`!lc`, `!ls`)',
      run: async (c) => {
        // Os atalhos do legacy (`!lc`, `!clear`, `!ls`) são alias do mesmo comando.
        const sub =
          c.invokedAs === 'lc' || c.invokedAs === 'clear'
            ? 'clear'
            : c.invokedAs === 'ls'
              ? 'stats'
              : (c.args[0] ?? '').toLowerCase();
        if (sub === 'clear') {
          await auditClear(c.message);
          return c.t('historyCleared');
        }
        if (sub === 'stats') return stats(c.t);
        return c.t('lumaUsage');
      },
    });

    /** Persona pelo número do menu (`2`, `p2`), pela chave ou pelo nome. */
    const resolve = (list: readonly Persona[], ref: string): Persona | undefined => {
      const wanted = ref.trim().toLowerCase();
      const n = /^p?(\d+)$/.exec(wanted)?.[1];
      if (n) return list[Number(n) - 1];
      return list.find((p) => p.key === wanted || p.name.toLowerCase() === wanted);
    };

    ctx.commands.add({
      name: 'persona',
      description:
        'Muda a personalidade da Luma neste chat: `!persona`, `!persona criar <descrição>` ou `!persona deletar <número>`',
      // Criar uma persona é uma chamada à IA, com fallback entre modelos: passa dos 30 s padrão.
      timeoutMs: 120_000,
      run: async (c) => {
        const chatId = c.message.chat.id;
        const sub = (c.args[0] ?? '').toLowerCase();
        const arg = c.rawArgs.replace(/^\S+\s*/, '').trim();

        if (sub === '') {
          const list = await personas.list(chatId);
          const current = await personas.active(chatId);
          const lines = list.map((p) => {
            const mark = !factory.has(p.key)
              ? c.t('markCustom')
              : p.key === defaultKey
                ? c.t('markDefault')
                : '';
            return `${p.name}${mark}\n${p.description}`;
          });
          const body = [
            c.t('personaHeader'),
            c.t('personaCurrent', { name: current.name }),
            lines.join('\n\n'),
            c.t('personaFooter'),
          ].join('\n\n');
          // Com botões, o clique roda `!persona usar <chave>`; sem eles, o kernel acrescenta o menu
          // numerado e trata o número respondido como o clique.
          await c.reply(body, {
            actions: list.map((p) => ({
              label: p.name,
              command: 'persona',
              args: ['usar', p.key],
            })),
          });
          return undefined;
        }

        if (sub === 'criar') {
          if (!arg) return c.t('personaCreateHelp');
          try {
            const persona = await personas.create(chatId, arg, c.signal, c.message.chat.isGroup);
            // Persona nova começa do zero: a memória da anterior não pode vazar para ela.
            clearHistory(c.message);
            return c.t('personaCreateOk', { name: persona.name });
          } catch (err) {
            if (err instanceof PersonaLimitError) {
              return c.t('personaLimit', { max: cfg.maxCustomPersonas });
            }
            c.log.event(PERSONA_CREATE_FAILED, { err });
            return c.t('personaCreateFail');
          }
        }

        if (sub === 'deletar' || sub === 'apagar') {
          const target = resolve(await personas.list(chatId), arg);
          if (!target) return c.t('personaInvalid');
          const result = await personas.remove(chatId, target.key, c.message.chat.isGroup);
          if (!result.removed) {
            return c.t(
              result.reason === 'not-found' ? 'personaInvalid' : 'personaDeletePredefined',
            );
          }
          return (
            c.t('personaDeleteOk', { name: target.name }) +
            (result.wasActive ? c.t('personaDeleteActive') : '')
          );
        }

        // `usar <ref>` (o botão) ou direto `!persona 2` / `!persona pirata`.
        const ref = sub === 'usar' ? arg : c.rawArgs;
        const picked = resolve(await personas.list(chatId), ref);
        if (!picked) return c.t('personaInvalid');
        await personas.select(chatId, picked.key, c.message.chat.isGroup);
        return c.t('personaChanged', { name: picked.name });
      },
    });

    // ---- ferramentas da IA ----------------------------------------------------------------

    ctx.services.contribute(
      'ai.tools',
      aiTool({
        name: 'create_persona',
        description:
          'Cria uma nova personalidade (persona) a partir de uma descrição livre e a ativa neste chat, no lugar da atual, até alguém trocar de novo. Use quando o usuário pedir que você passe a ser, imitar ou responder como um personagem, figura ou tipo de pessoa (ex.: "vira uma vovó italiana", "responde como o Sherlock"). Não use para uma frase solta no tom de alguém dentro da conversa, nem quando o usuário só cita um personagem. Falha se o chat já tem o máximo de personas criadas.',
        args: z.object({
          description: z
            .string()
            .describe(
              "A descrição livre da personalidade, do jeito que o usuário pediu. Ex: 'uma vovó italiana carinhosa que fala com sotaque'",
            ),
        }),
        run: async ({ description }, t) => {
          const text = description.trim();
          if (!text) return fail('empty');
          try {
            const persona = await personas.create(
              t.message.chat.id,
              text,
              t.signal,
              t.message.chat.isGroup,
            );
            clearHistory(t.message);
            await t.reply(ctx.plugin.messages.personaCreateOk.replace('{name}', persona.name));
            return ok({ name: persona.name });
          } catch (err) {
            if (err instanceof PersonaLimitError)
              return fail('limit', String(cfg.maxCustomPersonas));
            if (err instanceof PersonaParseError) return fail('invalid-persona');
            if (err instanceof AiUnavailableError) return fail('unavailable');
            throw err;
          }
        },
      }),
    );
  },
});

function isOk(result: unknown): boolean {
  return typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === true;
}
