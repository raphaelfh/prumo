/**
 * The e-mails of sign-up and password recovery never end in a dead end: every
 * state says what happened and offers the next step, and none of them tells
 * whether an account exists.
 */
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {MemoryRouter, Route, Routes, useLocation, type InitialEntry} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const auth = vi.hoisted(() => ({
    user: null as {id: string} | null,
    session: null as object | null,
    signedIn: (_user: {id: string}) => undefined as void,
}));
const api = vi.hoisted(() => ({
    signInWithPassword: vi.fn(),
    signUp: vi.fn(),
    resend: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
    useAuth: () => {
        const [user, setUser] = useState(auth.user);
        auth.signedIn = (next) => {
            auth.user = next;
            setUser(next);
        };
        return {user, session: null, loading: false, signOut: vi.fn()};
    },
}));
vi.mock('@/integrations/supabase/client', () => ({
    supabase: {auth: {...api, getSession: async () => ({data: {session: auth.session}, error: null})}},
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {ProtectedRoute} from '@/components/ProtectedRoute';
import {t} from '@/lib/copy';
import Auth from '@/pages/Auth';
import ResetPassword from '@/pages/ResetPassword';

const EMAIL = 'ada@example.com';
const refusal = (code: string) => Object.assign(new Error(`raw ${code}`), {code});
const c = (key: Parameters<typeof t<'auth'>>[1]) => t('auth', key);

function Where() {
    const {pathname, search, hash} = useLocation();
    return <div data-testid="where">{`${pathname}${search}${hash}`}</div>;
}

function open(entry: InitialEntry) {
    render(
        <MemoryRouter initialEntries={[entry]}>
            <Where/>
            <Routes>
                <Route path="/" element={<ProtectedRoute><div>home</div></ProtectedRoute>}/>
                <Route path="/auth" element={<Auth/>}/>
                <Route path="/auth/reset-password" element={<ResetPassword/>}/>
            </Routes>
        </MemoryRouter>,
    );
    return userEvent.setup();
}

const button = (key: Parameters<typeof c>[0]) => screen.getByRole('button', {name: c(key)});
const emailField = () => screen.getByLabelText(c('email'));

const EXPIRED = '?error=access_denied&error_code=otp_expired#error=access_denied&error_code=otp_expired&sb=';

beforeEach(() => {
    vi.stubEnv('VITE_SITE_URL', 'https://prumo.example');
    auth.user = null;
    auth.session = null;
    for (const call of Object.values(api)) call.mockReset();
    api.resend.mockResolvedValue({error: null});
    api.resetPasswordForEmail.mockResolvedValue({error: null});
    api.signUp.mockResolvedValue({data: {session: null}, error: null});
});

afterEach(() => vi.unstubAllEnvs());

describe('signing in before the e-mail is confirmed', () => {
    async function refused() {
        api.signInWithPassword.mockResolvedValue({error: refusal('email_not_confirmed')});
        const user = open('/auth');
        await user.type(emailField(), EMAIL);
        await user.type(screen.getByLabelText(c('password')), 'Secret123');
        await user.click(button('signIn'));
        expect(await screen.findByRole('alert')).toHaveTextContent(c('errorEmailNotConfirmed'));
        return user;
    }

    it('sends the confirmation again in one click', async () => {
        const user = await refused();

        await user.click(within(screen.getByRole('alert')).getByRole('button', {name: c('sendNewLink')}));

        expect(await screen.findByRole('heading', {name: c('checkEmailTitle')})).toHaveFocus();
        expect(screen.getByText(EMAIL)).toBeInTheDocument();
        expect(api.resend).toHaveBeenCalledWith({
            type: 'signup',
            email: EMAIL,
            options: {emailRedirectTo: 'https://prumo.example/'},
        });
    });

    it('offers no new link for another refusal', async () => {
        api.signInWithPassword.mockResolvedValue({error: refusal('invalid_credentials')});
        const user = open('/auth');
        await user.type(emailField(), EMAIL);
        await user.type(screen.getByLabelText(c('password')), 'Secret123');
        await user.click(button('signIn'));

        expect(await screen.findByRole('alert')).toHaveTextContent(c('errorInvalidCredentials'));
        expect(screen.queryByRole('button', {name: c('sendNewLink')})).not.toBeInTheDocument();
    });

    it('takes the offer back when the address is changed', async () => {
        const user = await refused();
        await user.type(emailField(), 'x');
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});

describe('a confirmation link that lands on the app', () => {
    it('says an expired link does not work and sends a new one', async () => {
        const user = open(`/${EXPIRED}`);

        expect(screen.getByText(c('linkExpiredTitle'))).toBeInTheDocument();
        await user.type(emailField(), EMAIL);
        await user.click(button('sendNewLink'));

        // The address typed for signing in comes along.
        expect(screen.getByRole('heading', {name: c('confirmEmailTitle')})).toBeInTheDocument();
        expect(emailField()).toHaveValue(EMAIL);
        await user.click(button('sendNewLink'));
        expect(await screen.findByRole('heading', {name: c('checkEmailTitle')})).toBeInTheDocument();
        expect(api.resend).toHaveBeenCalledTimes(1);
    });

    it.each(['/?code=abc', '/#access_token=secret&type=signup'])(
        'says the address is confirmed when %s opened no session here',
        (entry) => {
            open(entry);
            expect(screen.getByText(c('linkConfirmedTitle'))).toBeInTheDocument();
        },
    );

    it('does not carry the link into the app after sign-in', async () => {
        api.signInWithPassword.mockImplementation(async () => {
            act(() => auth.signedIn({id: 'u1'}));
            return {error: null};
        });
        const user = open(`/${EXPIRED}`);
        await user.type(emailField(), EMAIL);
        await user.type(screen.getByLabelText(c('password')), 'Secret123');
        await user.click(button('signIn'));

        expect(await screen.findByText('home')).toBeInTheDocument();
        expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/);
    });

    it('says nothing about links on an ordinary visit', () => {
        open('/');
        expect(emailField()).toBeInTheDocument();
        expect(screen.queryByText(c('linkExpiredTitle'))).not.toBeInTheDocument();
        expect(screen.queryByText(c('linkConfirmedTitle'))).not.toBeInTheDocument();
    });
});

describe('a recovery link that does not work', () => {
    it.each([
        [`/auth/reset-password${EXPIRED}`, 'resetLinkExpiredDesc'],
        // The link works only where it was asked for: the browser keeps the other half of the key.
        ['/auth/reset-password?code=abc', 'resetLinkElsewhereDesc'],
        ['/auth/reset-password', 'resetLinkExpiredDesc'],
    ] as const)('explains %s and opens the form that sends a new one', async (entry, why) => {
        const user = open(entry);

        expect(await screen.findByText(c(why))).toBeInTheDocument();
        await user.click(button('sendNewLink'));

        expect(screen.getByRole('heading', {name: c('resetPasswordTitle')})).toBeInTheDocument();
        expect(button('sendRecoveryLink')).toBeInTheDocument();
    });

    it('opens the new password form when the link signed the person in', async () => {
        auth.session = {user: {id: 'u1'}};
        open('/auth/reset-password');
        expect(await screen.findByLabelText(c('newPasswordLabel'))).toBeInTheDocument();
    });
});

describe('asking for an e-mail tells nothing about the account', () => {
    it.each([
        ['nobody has the address', null],
        ['one was sent to it a moment ago', refusal('over_email_send_rate_limit')],
    ])('shows the same screen when %s', async (_label, error) => {
        api.resetPasswordForEmail.mockResolvedValue({error});
        const user = open('/auth?view=forgotPassword');
        await user.type(emailField(), EMAIL);
        await user.click(button('sendRecoveryLink'));

        expect(await screen.findByRole('heading', {name: c('checkEmailTitle')})).toBeInTheDocument();
        expect(screen.getByText(c('recoverySentHint'))).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('says so when nothing could be sent', async () => {
        api.resetPasswordForEmail.mockResolvedValue({error: refusal('over_request_rate_limit')});
        const user = open('/auth?view=forgotPassword');
        await user.type(emailField(), EMAIL);
        await user.click(button('sendRecoveryLink'));
        expect(await screen.findByRole('alert')).toHaveTextContent(c('errorRateLimited'));
    });
});

describe('sending again', () => {
    afterEach(() => vi.useRealTimers());

    it('waits a minute, then sends and says so', async () => {
        vi.useFakeTimers();
        open('/auth?view=forgotPassword');
        fireEvent.change(emailField(), {target: {value: EMAIL}});
        await act(async () => fireEvent.click(button('sendRecoveryLink')));
        expect(api.resetPasswordForEmail).toHaveBeenCalledTimes(1);

        const waiting = screen.getByRole('button', {name: 'Send again in 60 s'});
        expect(waiting).toHaveAttribute('aria-disabled', 'true');
        await act(async () => fireEvent.click(waiting));
        expect(api.resetPasswordForEmail).toHaveBeenCalledTimes(1);

        act(() => vi.advanceTimersByTime(60_000));
        await act(async () => fireEvent.click(button('sendAgain')));
        expect(api.resetPasswordForEmail).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('status')).toHaveTextContent(c('sentAgain'));
        expect(screen.getByRole('button', {name: 'Send again in 60 s'})).toBeInTheDocument();
    });

    it('lets the person try at once when the second e-mail failed', async () => {
        vi.useFakeTimers();
        open('/auth?view=forgotPassword');
        fireEvent.change(emailField(), {target: {value: EMAIL}});
        await act(async () => fireEvent.click(button('sendRecoveryLink')));
        act(() => vi.advanceTimersByTime(60_000));
        api.resetPasswordForEmail.mockResolvedValue({error: refusal('over_request_rate_limit')});
        await act(async () => fireEvent.click(button('sendAgain')));

        expect(screen.getByRole('alert')).toHaveTextContent(c('errorRateLimited'));
        expect(button('sendAgain')).not.toHaveAttribute('aria-disabled', 'true');
    });
});

describe('creating an account', () => {
    it('shows the password rules before anything is sent, and ticks them', async () => {
        const user = open('/auth');
        await user.type(emailField(), EMAIL);
        await user.click(button('createAccount'));

        // Carried over from the sign-in form.
        expect(emailField()).toHaveValue(EMAIL);
        const password = screen.getByLabelText(c('password'));
        const rules = within(screen.getByRole('list', {name: c('passwordRulesLabel')}));
        const met = () => rules.queryAllByText(c('passwordRuleMet')).length;
        expect(rules.getAllByRole('listitem')).toHaveLength(4);
        expect(met()).toBe(0);
        expect(password).toHaveAccessibleDescription(expect.stringContaining(c('passwordRuleUppercase')));

        await user.type(password, 'abc');
        expect(met()).toBe(1);
        await user.type(screen.getByLabelText(c('fullName')), 'Ada');
        await user.type(screen.getByLabelText(c('confirmPassword')), 'abc');
        await user.click(button('createAccountButton'));
        expect(screen.getByRole('alert')).toHaveTextContent(c('passwordRulesUnmet'));
        expect(api.signUp).not.toHaveBeenCalled();

        await user.type(password, 'DEF12');
        expect(met()).toBe(4);
        await user.type(screen.getByLabelText(c('confirmPassword')), 'DEF12');
        await user.click(button('createAccountButton'));
        expect(await screen.findByRole('heading', {name: c('checkEmailTitle')})).toBeInTheDocument();
        expect(screen.getByText(c('confirmationSentHint'))).toBeInTheDocument();
    });

    it('names the button that shows the password', async () => {
        const user = open('/auth');
        const password = screen.getByLabelText(c('password'));
        expect(password).toHaveAttribute('type', 'password');
        await user.click(button('showPassword'));
        expect(password).toHaveAttribute('type', 'text');
        await user.click(button('hidePassword'));
        expect(password).toHaveAttribute('type', 'password');
    });
});

describe('a new password', () => {
    it('explains a refusal in plain words', async () => {
        auth.session = {user: {id: 'u1'}};
        api.updateUser.mockResolvedValue({error: refusal('same_password')});
        const user = open('/auth/reset-password');
        await user.type(await screen.findByLabelText(c('newPasswordLabel')), 'Secret123');
        await user.type(screen.getByLabelText(c('confirmPassword')), 'Secret123');
        await user.click(button('resetPasswordButton'));
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(c('errorSamePassword')));
    });
});
