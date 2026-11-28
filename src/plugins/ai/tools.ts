// Contrato do ponto `ai.tools`: só tipos e funções puras, sem depender do plugin `ai`.
// Cada plugin contribui as próprias tools; a IA lê `list()` e não conhece nenhum plugin.

import {
  type Capability,
  defineLogEvent,
  type JsonObject,
  type JsonValue,
  type Logger,
  type Media,
  type MediaMessageType,
  type Message,
  type Reply,
} from '@usebridger/core';
import { z } from 'zod';

/** Exceção que a tool não traduziu; o modelo recebe só `failed`. */
export const TOOL_FAILED = defineLogEvent({
  name: 'ai.tool.failed',
  level: 'error',
  message: 'tool da IA falhou',
});

/** Guarda que lançou: a tool roda mesmo assim, porque um guarda quebrado não pode calar a IA. */
export const TOOL_GUARD_FAILED = defineLogEvent({
  name: 'ai.tool-guard.failed',
  level: 'error',
  message: 'guarda de tool da IA falhou',
});

/** O que a tool recebe da mensagem que originou a chamada da IA. */
export interface AiToolContext {
  /** Mensagem do usuário: chat, remetente, menções, mídia e a citada. */
  readonly message: Message;
  /** Responde no chat da mensagem, citando-a. O que vai para o chat sai por aqui. */
  readonly reply: Reply;
  readonly signal: AbortSignal;
  readonly log: Logger;
}

/** Devolvido ao modelo, nunca enviado ao chat: texto ou estrutura em JSON. */
export type AiToolResult = JsonValue;

export interface AiTool<A = unknown> {
  /** Único no bot, em snake_case. */
  readonly name: string;
  /** Para o modelo: o que a tool faz e quando usar. */
  readonly description: string;
  /** Validado antes do `run`; vira o JSON Schema dos parâmetros (`z.toJSONSchema`). */
  readonly args: z.ZodType<A>;
  /** A IA só oferece a tool se o transport tiver todas. */
  readonly requires?: readonly Capability[];
  /** `false` para tool só de leitura: iniciada, ela não impede o fallback. Ausente = tem efeito. */
  readonly sideEffects?: boolean;
  run(args: A, ctx: AiToolContext): Promise<AiToolResult>;
}

/** Recusa de um guarda: vai ao modelo como `fail(error, detail)`, no lugar do resultado da tool. */
export interface AiToolRefusal {
  /** Código curto que o modelo entende (`no-quota`). */
  readonly error: string;
  readonly detail?: string;
}

/** `null` deixa a tool rodar; a recusa a barra. */
export type AiToolGuardResult = AiToolRefusal | null;

/** A chamada que o guarda examina: a tool, os argumentos já validados e o contexto da mensagem. */
export interface AiToolCall {
  readonly tool: AiTool;
  readonly args: unknown;
  readonly ctx: AiToolContext;
}

/**
 * Checa uma tool antes do `run` (cota, permissão). Existe porque a tool roda dentro da resposta da
 * IA, por onde os middlewares de mensagem não passam.
 */
export type AiToolGuard = (call: AiToolCall) => AiToolGuardResult | Promise<AiToolGuardResult>;

declare module '@usebridger/core' {
  interface ExtensionPoints {
    /** Tool que a IA pode chamar, na ordem de carga de quem contribui. */
    'ai.tools': AiTool;
    /** Guarda de toda tool, em ordem de contribuição: a primeira recusa vence. */
    'ai.toolGuards': AiToolGuard;
  }
}

/** Sucesso para o modelo, com os dados que ele precisa ler. */
export const ok = (data: JsonObject = {}): JsonObject => ({ ok: true, ...data });

/** Recusa esperada para o modelo: `error` é um código curto que ele entende (`no-media`). */
export const fail = (error: string, detail?: string): JsonObject =>
  detail === undefined ? { ok: false, error } : { ok: false, error, detail };

/** Identidade tipada: infere `A` do `args`, o que o `contribute` sozinho não faz. */
export const aiTool = <A>(tool: AiTool<A>): AiTool => tool as AiTool;

/** Tools que o transport atende: a IA nunca oferece uma que vai falhar por capability. */
export function offeredTools(
  tools: readonly AiTool[],
  capabilities: ReadonlySet<Capability>,
): AiTool[] {
  return tools.filter((t) => (t.requires ?? []).every((c) => capabilities.has(c)));
}

/**
 * Valida os argumentos do modelo, passa pelos `guards` e roda a tool. Argumento inválido, recusa e
 * falha inesperada voltam como resultado, não como erro: o modelo lê o motivo e conta ao usuário ou
 * chama de novo. A falha vai para o log; a tool só traduz os erros que ela espera.
 */
export async function invokeTool(
  tool: AiTool,
  raw: unknown,
  ctx: AiToolContext,
  guards: readonly AiToolGuard[] = [],
): Promise<AiToolResult> {
  const parsed = tool.args.safeParse(raw);
  if (!parsed.success) {
    return fail('invalid-args', z.prettifyError(parsed.error));
  }
  for (const guard of guards) {
    let refusal: AiToolGuardResult;
    try {
      refusal = await guard({ tool, args: parsed.data, ctx });
    } catch (err) {
      ctx.log.event(TOOL_GUARD_FAILED, { err, tool: tool.name });
      continue;
    }
    if (refusal) return fail(refusal.error, refusal.detail);
  }
  try {
    return await tool.run(parsed.data, ctx);
  } catch (err) {
    ctx.log.event(TOOL_FAILED, { err, tool: tool.name });
    return fail('failed');
  }
}

/** Mensagem com mídia de um dos `types`: a do usuário ou, na falta, a citada. */
export function mediaMessage(
  message: Message,
  types: readonly MediaMessageType[],
): (Message & { readonly media: Media }) | null {
  for (const m of [message, message.quoted]) {
    if (m && 'media' in m && (types as readonly string[]).includes(m.type)) return m;
  }
  return null;
}
