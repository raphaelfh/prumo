import {render, screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: null})}));

import {t} from '@/lib/copy';
import Auth from '@/pages/Auth';

const open = (address: string) =>
  render(
    <MemoryRouter initialEntries={[address]}>
      <Auth />
    </MemoryRouter>,
  );

describe('the first form of the sign-in page', () => {
  it('is the sign-up form when the welcome page asks for it', () => {
    open('/auth?view=register');
    expect(screen.getByRole('heading', {name: t('auth', 'createAccountTitle')})).toBeInTheDocument();
  });

  it.each(['/auth', '/auth?view=other'])('is the sign-in form at %s', (address) => {
    open(address);
    expect(screen.getByRole('heading', {name: t('auth', 'welcomeBack')})).toBeInTheDocument();
  });
});
