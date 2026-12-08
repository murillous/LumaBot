# Dashboard da Luma

SPA (Vite, React, TypeScript, Tailwind v4) que fala com a API HTTP do Bridger. É a única interface
do bot e não é plugin: o bot não serve o build, quem serve é o Vite (`preview`) ou o proxy HTTPS.
Regras visuais e telas em [`DESIGN.md`](./DESIGN.md).

## Rodar

Com o bot rodando (`pnpm dev` na raiz; a API HTTP vem ligada, na porta 3000, salvo `LUMABOT_DASHBOARD_PORT`):

```sh
pnpm --filter @lumabot/dashboard dev      # http://localhost:5173
```

O Vite repassa ao bot `/api` e `/openapi.json`. Assim o app e a API ficam na mesma origem: o
cookie de sessão do core é `Secure; SameSite=Strict` e não há CORS configurado,
então a API só aceita o app sob a mesma origem. O Host não é reescrito (`changeOrigin` fica
desligado) porque o core não o confere.

O bot em outro endereço que `http://127.0.0.1:3000`: defina `LUMA_BOT_URL` (no ambiente ou num
`dashboard/.env`).

No primeiro acesso, o token de bootstrap está em `bootstrap-token`, ao lado do banco do bot (o bot
também o imprime no primeiro boot).

## Build

```sh
pnpm --filter @lumabot/dashboard build    # dashboard/dist
pnpm --filter @lumabot/dashboard preview  # http://localhost:4173, serve o build com o mesmo proxy
```

Na raiz, `pnpm start:all` sobe o bot (`dist/main.mjs`) e esse `preview` juntos, depois do
`pnpm build`.

## Telas de um build próprio

Quem faz o build do dashboard a partir deste repositório (como submódulo, por exemplo em
`vendor/lumabot`) pode somar telas sem editar `src/routes.ts`. As telas do app vêm de
`src/routes.ts` e as de fora de `#extensions.ts`, que aqui é `src/extensions.ts`, vazio. O build
próprio troca esse módulo por um arquivo dele com `LUMA_DASHBOARD_EXTENSIONS` (caminho absoluto, ou
relativo à pasta `dashboard/`):

```ts
// dashboard-ext/extensions.ts, no repositório de fora
import type { Screen } from '#routes.ts';
import { Subscribers } from './Subscribers.tsx';

export const SCREENS: readonly Screen[] = [
  {
    label: 'Assinantes',
    group: 'Cobrança',
    permission: 'users.manage',
    paths: ['/assinantes', '/assinantes/:id'],
    page: Subscribers,
  },
];
```

```sh
# Gera vendor/lumabot/dashboard/dist
LUMA_DASHBOARD_EXTENSIONS="$PWD/dashboard-ext/extensions.ts" pnpm -C vendor/lumabot --filter @lumabot/dashboard build
```

O mesmo vale para `dev` e `preview`, e a variável pode ir no `dashboard/.env`.

- Cada `Screen` segue as regras das do app: `permission` é a `x-permission` da spec (sem ela, o
  item some do menu e a rota mostra "Sem permissão"), `menu: false` tira a tela do menu, e o
  primeiro caminho é o do item.
- `group` com um nome que não está entre os do app cria um grupo novo, depois de Administração,
  na ordem em que as telas aparecem. Um nome que já existe põe o item no fim desse grupo.
- As telas de fora vêm depois das do app: num caminho repetido, a do app vence.
- No arquivo de fora, `#` aponta para o `src/` do dashboard (`#components/ui.tsx`,
  `#lib/router.tsx`, `#components/context.tsx` com `useApi` e `useSession`). Os arquivos do
  próprio repositório de fora entram por caminho relativo (`./`). De `#routes.ts`, só
  `import type`: o valor cria um ciclo com `routes.ts`.
- React, React DOM e React Query saem sempre do `node_modules` do dashboard (uma cópia só); o
  Tailwind também varre a pasta do arquivo de fora, então as classes dele entram no CSS.
- O cliente tipado (`useApi().client`) só conhece as rotas da spec deste repositório; rota que só
  existe no bot de fora precisa de `fetch` próprio (mesma origem, o cookie da sessão vai junto) ou
  de tipos do lado de lá.
- O typecheck do arquivo de fora é do repositório de fora, por exemplo um `tsconfig` com
  `"paths": { "#*": ["./vendor/lumabot/dashboard/src/*"] }` e as mesmas opções do
  `dashboard/tsconfig.json`.

## API tipada

`openapi.json` e `src/lib/api-types.d.ts` são versionados. Rode ao mudar rota de plugin
do app ou ao atualizar o Bridger:

```sh
pnpm --filter @lumabot/dashboard gen:api
```

A spec sai do core mais os plugins de `src/api-plugins.ts` (os do app que registram rotas;
plugin novo com `ctx.http.api` entra nessa lista). Um teste falha se os tipos não batem com a
spec.

## Estrutura

- `src/routes.ts`: tabela de telas e menu, com a permissão de cada uma; `src/extensions.ts` é o
  encaixe vazio das telas de um build próprio. `menu: false` tira a tela dos grupos do menu
  sem tirá-la das rotas (Minha conta, `/conta`, que o rodapé da sidebar abre).
- `src/pages/`: uma tela por arquivo; tela grande pode ter a pasta `src/pages/<tela>/` com as
  seções e as queries dela (a Visão geral usa `pages/overview/`). Todo título de tela é
  `<PageTitle>`: o Shell leva o foco até ele quando a rota troca.
- `src/components/`: base reutilizável (`ui.tsx`), layout (`Shell.tsx`) e contextos (sessão e
  stream de eventos único, `useLiveEvent`).
- Guarda de saída: tela com alteração pendente chama `useLeaveGuard(dirty, mensagem)`
  (`lib/router.tsx`). Link, `navigate`, voltar do browser, "Sair" e `beforeunload` pedem
  confirmação; mudar só a query (filtro) não conta. `confirmLeave()` serve a ações próprias que
  deixam a tela.
- Foco: o Shell leva o foco ao `<PageTitle>` e troca o `document.title` só quando a *tela* muda
  (outra entrada de `routes.ts`); `/plugins/a` para `/plugins/b` é a mesma tela e não refoca.
- `src/tokens.css`: único lugar com cor literal.
