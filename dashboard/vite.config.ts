import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { loadEnv, normalizePath, type Plugin, searchForWorkspaceRoot } from 'vite';
import { defineConfig } from 'vitest/config';

const root = normalizePath(import.meta.dirname);
const src = `${root}/src`;

/**
 * Troca `#extensions.ts` pelo arquivo de um build próprio (telas de fora, ver o README). O `#` do
 * arquivo de fora vem do `imports` do package.json mais próximo dele, que não é o do dashboard:
 * aqui ele passa a apontar para `src/` também, para a tela de fora usar `#lib/...` e
 * `#components/...` como as daqui.
 */
function extensions(file: string): Plugin {
  return {
    name: 'luma-extensions',
    enforce: 'pre',
    resolveId(source, importer, options) {
      if (source === '#extensions.ts') return file;
      if (!source.startsWith('#') || importer === undefined) return null;
      const from = normalizePath(importer);
      // Dependência com `#` próprio (subpath imports) continua resolvendo do pacote dela.
      if (from.startsWith(`${root}/`) || from.includes('/node_modules/')) return null;
      return this.resolve(`${src}/${source.slice(1)}`, importer, { ...options, skipSelf: true });
    },
    // O Tailwind só varre as classes dentro do dashboard; sem o `@source`, as classes que só a
    // tela de fora usa ficam fora do CSS.
    transform(code, id) {
      if (normalizePath(id) !== `${src}/styles.css`) return null;
      return `${code}
@source "${path.posix.dirname(file)}";
`;
    },
  };
}

export default defineConfig(({ mode }) => {
  // `loadEnv` lê o `.env` do dashboard e o ambiente (o Biome proíbe `process.env`). Prefixo
  // `LUMA_` só para a config do dev server; nada disso vai para o bundle.
  const env = loadEnv(mode, import.meta.dirname, 'LUMA_');
  const target = env['LUMA_BOT_URL'] || 'http://127.0.0.1:3000';
  // Mesma origem: o cookie de sessão do core é `Secure; SameSite=Strict` e sem `api.cors` não há
  // CORS, então a API só funciona sob a origem do próprio app. Sem `changeOrigin` o Host chega ao
  // bot como o do browser; o core não confere Host nem Origin sem `api.cors`, então tanto faz, e
  // o padrão do proxy é o mais simples.
  // Caminho do arquivo de telas de fora; relativo, conta a partir desta pasta.
  const extra = env['LUMA_DASHBOARD_EXTENSIONS']
    ? normalizePath(path.resolve(import.meta.dirname, env['LUMA_DASHBOARD_EXTENSIONS']))
    : null;
  const proxy = {
    '/api': { target },
    '/openapi.json': { target },
  };
  return {
    plugins: [...(extra === null ? [] : [extensions(extra)]), react(), tailwindcss()],
    // Uma cópia só do React e do React Query: a tela de fora importa os dois do node_modules dela,
    // e duas cópias quebram hooks e contexto.
    resolve: { dedupe: ['react', 'react-dom', '@tanstack/react-query'] },
    server: {
      proxy,
      // O dev server só serve arquivos do workspace; o de fora mora em outro repositório.
      ...(extra === null
        ? {}
        : { fs: { allow: [searchForWorkspaceRoot(root), path.posix.dirname(extra)] } }),
    },
    preview: { proxy },
    test: {
      include: ['src/**/*.test.{ts,tsx}'],
      // pushState precisa de uma origem de verdade; about:blank lança SecurityError.
      environmentOptions: { happyDOM: { url: 'http://localhost:3000/' } },
    },
  };
});
