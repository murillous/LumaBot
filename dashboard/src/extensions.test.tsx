// @vitest-environment happy-dom
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENTRIES, GROUPS, resolveRoute } from '#routes.ts';
import { LOG_READER, renderApp } from './test-support.tsx';

// O mesmo que um build próprio faz com `LUMA_DASHBOARD_EXTENSIONS`: troca o módulo vazio por um
// com telas. Uma num grupo novo, com permissão, e outra num grupo do app, sem.
vi.mock('#extensions.ts', async () => {
  const { PageTitle } = await import('#components/PageTitle.tsx');
  return {
    SCREENS: [
      {
        label: 'Assinantes',
        group: 'Cobrança',
        permission: 'users.manage',
        paths: ['/assinantes', '/assinantes/:id'],
        page: ({ params }: { params: Record<string, string> }) => (
          <PageTitle>Assinante {params['id'] ?? 'todos'}</PageTitle>
        ),
      },
      {
        label: 'Status',
        group: 'Bot',
        paths: ['/status'],
        page: () => <PageTitle>Status</PageTitle>,
      },
    ],
  };
});

afterEach(cleanup);

describe('rotas com telas de fora', () => {
  it('o grupo novo entra depois dos do app; grupo repetido não duplica', () => {
    expect(GROUPS).toEqual(['Bot', 'Observabilidade', 'Administração', 'Cobrança']);
  });

  it('resolveRoute acha a tela de fora com os parâmetros, e as do app continuam', () => {
    expect(resolveRoute('/assinantes/42')).toEqual({
      entry: ENTRIES.find((e) => e.label === 'Assinantes'),
      params: { id: '42' },
    });
    expect(resolveRoute('/logs')?.entry.label).toBe('Logs');
  });

  it('a sidebar mostra o grupo novo e o item dele, e a rota abre a página', async () => {
    renderApp({ path: '/assinantes/42' });
    expect(await screen.findByRole('heading', { name: 'Assinante 42' })).toBeTruthy();
    const menu = screen.getByRole('navigation', { name: 'Principal' });
    expect(
      within(menu)
        .getAllByRole('heading')
        .map((h) => h.textContent),
    ).toEqual(['Bot', 'Observabilidade', 'Administração', 'Cobrança']);
    const item = within(menu).getByRole('link', { name: 'Assinantes' });
    expect(item.getAttribute('href')).toBe('/assinantes');
    expect(item.getAttribute('aria-current')).toBe('page');
    expect(within(menu).getByRole('link', { name: 'Status' })).toBeTruthy();
  });

  it('sem a permissão, o item some, o grupo vazio também e a rota avisa', async () => {
    renderApp({ me: LOG_READER, path: '/assinantes' });
    expect(await screen.findByRole('heading', { name: 'Sem permissão' })).toBeTruthy();
    const menu = screen.getByRole('navigation', { name: 'Principal' });
    expect(within(menu).queryByRole('link', { name: 'Assinantes' })).toBeNull();
    expect(within(menu).queryByRole('heading', { name: 'Cobrança' })).toBeNull();
    expect(within(menu).getByRole('link', { name: 'Status' })).toBeTruthy();
  });
});
