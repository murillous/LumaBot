// @vitest-environment happy-dom
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ENTRIES, GROUPS, resolveRoute } from '#routes.ts';
import { renderApp } from './test-support.tsx';

afterEach(cleanup);

// Sem build próprio, `#extensions.ts` é o vazio do repositório: tudo como antes do encaixe.
describe('rotas sem telas de fora', () => {
  it('os grupos são só os do app, na ordem do menu', () => {
    expect(GROUPS).toEqual(['Bot', 'Observabilidade', 'Administração']);
  });

  it('resolveRoute acha a tela do app com os parâmetros e devolve null no resto', () => {
    expect(resolveRoute('/plugins/ai')).toEqual({
      entry: ENTRIES.find((e) => e.label === 'Plugins'),
      params: { nome: 'ai' },
    });
    expect(resolveRoute('/assinantes')).toBeNull();
  });

  it('a sidebar tem só os três grupos do app', async () => {
    renderApp();
    const menu = await screen.findByRole('navigation', { name: 'Principal' });
    expect(
      within(menu)
        .getAllByRole('heading')
        .map((h) => h.textContent),
    ).toEqual(['Bot', 'Observabilidade', 'Administração']);
  });
});
