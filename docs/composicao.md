# Compor a Luma com plugins próprios

Uma instância que quer a Luma completa e mais os próprios plugins (cobrança, integrações) não copia
o `src/bot.ts`: importa a composição exportada e passa os extras. O `bot.ts` da Luma aberta é só
`await runLumaBot()`.

## API

Tudo pelo `exports` do `package.json` (`src/index.ts`), o único caminho estável; o resto de `src/`
pode mudar sem aviso.

```ts
import {
  apiPlugins,     // `metrics` e `ai`: os que registram rotas, para a spec da API (`bridger openapi`)
  createLumaBot,  // (options?: LumaBotOptions) => Promise<{ bot: Bot; log: Logger }>
  runLumaBot,     // (options?: LumaBotOptions) => Promise<void>: cria, trata SIGINT/SIGTERM e sobe
  loadConfig,     // config `LUMABOT_*`
  pluginEnv,      // ambiente `BRIDGER_*` da config de plugin
  personId,       // id estável da pessoa (o `actor` do `usage`)
  recordUsage,    // registra uma ação no `usage` sem nunca atrapalhá-la
  fail,           // recusa esperada para o modelo, no formato das tools
  type AiTool,
  type AiToolCall,
  type AiToolContext,
  type AiToolGuard,       // guarda do ponto `ai.toolGuards` (docs/ai-tools.md#guardas-aitoolguards)
  type AiToolGuardResult,
  type AiToolRefusal,
  type LumaBotOptions,
  type LumaService,       // serviço `luma`, com `addressed(message, text?)` (docs/luma.md#serviço-luma)
  type UsageEntry,
  type UsageObserver,
  type UsageRow,
  type UsageService,
} from 'lumabot';
```

`LumaBotOptions`, todos opcionais:

| Campo | O que faz |
| --- | --- |
| `extraPlugins` | Plugins da instância, carregados **depois** dos públicos: podem usar `usage`, `usage.observers`, `ai` e os demais serviços e pontos de extensão |
| `middlewares` | `BotMiddlewaresConfig` do Bridger, repassado ao `createBot`. Middleware não vem de plugin: é config do bot (`use: [...]`, com `priority` opcional) |
| `config` | `AppConfig` no lugar do `loadConfig()` |
| `env` | Ambiente da config de plugin no lugar do `pluginEnv()` |

A config dos plugins extras segue a regra do Bridger: `BRIDGER_<PLUGIN>__<CHAVE>` no ambiente, que
o `pluginEnv()` já repassa, ou o dashboard.

## Exemplo

```ts
// src/main.ts da instância
import { type BotMessageContext, definePlugin, type Middleware } from '@usebridger/core';
import { personId, runLumaBot, type UsageObserver } from 'lumabot';

const onUsage: UsageObserver = async (entry) => {
  // entry: { actor, chatId, action, kind, outcome, cost?, at }
};

const billing = definePlugin({
  name: 'billing',
  version: '0.1.0',
  engine: '<1.0.0',
  dependsOn: { usage: '*' },
  setup: (ctx) => {
    ctx.services.contribute('usage.observers', onUsage);
    ctx.commands.add({
      name: 'cota',
      description: 'Uso dos últimos 30 dias',
      run: async ({ message }) => {
        const rows = await ctx.services.get('usage').history(personId(message.sender));
        return `usos: ${rows.reduce((n, r) => n + r.count, 0)}`;
      },
    });
  },
});

// Sem `next()`, a mensagem para aqui: nem comando nem Luma.
const quota: Middleware<BotMessageContext> = async (ctx, next) => {
  if (await overQuota(personId(ctx.message.sender))) return;
  await next();
};

await runLumaBot({ extraPlugins: [billing], middlewares: { use: [quota] } });
```

Uma cota que barra pela mensagem não vê as tools que a Luma chama sozinha na resposta: para essas,
contribua um guarda em `ai.toolGuards` ([ai-tools.md](ai-tools.md#guardas-aitoolguards)). Para
saber se a mensagem vai acionar a Luma, pergunte à própria (`ctx.services.get('luma').addressed`)
em vez de copiar a regra.

Um middleware que precisa de serviço de plugin (o `usage`, por exemplo) pega a referência no
`setup` do plugin e a guarda num escopo que o middleware lê: o middleware nasce antes do boot dos
plugins.

## Instalar como submódulo

Com o LumaBot em `vendor/lumabot` (submódulo git), o caminho recomendado é um workspace pnpm na
instância:

```yaml
# pnpm-workspace.yaml da instância
packages:
  - vendor/lumabot
  - vendor/lumabot/dashboard
# Copie também `allowBuilds` e `minimumReleaseAgeExclude` do pnpm-workspace.yaml do LumaBot: o
# workspace aninhado não vale quando a raiz é a instância.
```

```jsonc
// package.json da instância
"dependencies": {
  "lumabot": "workspace:*",
  // Mesma faixa do LumaBot: com uma cópia só do core, o `definePlugin` e os tipos dos serviços
  // (`usage`, `ai`...) são os mesmos dos dois lados.
  "@usebridger/core": "<a mesma do vendor/lumabot/package.json>"
}
```

- O pacote aponta para o `.ts` (`./src/index.ts`): o Node roda direto com type stripping, porque o
  link do workspace resolve para `vendor/lumabot`, fora do `node_modules`. Para produção, o
  `tsdown` da instância empacota o código do submódulo junto (os imports `#...` internos resolvem
  pelo `package.json` do LumaBot).
- O `tsc` da instância checa o código do LumaBot com as opções dela: estenda o
  `vendor/lumabot/tsconfig.json` (ou use as mesmas opções) para não divergir.
- Os tipos dos serviços e pontos de extensão (`usage.observers`...) chegam pelo `import` de
  `lumabot`: o módulo que declara cada um entra junto.
- O `runLumaBot` não faz o relançamento com o `FONTCONFIG_FILE` do `src/main.ts` (emoji colorido
  da legenda no Windows); a instância que roda no Windows repete o `main.ts`.
