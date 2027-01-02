import type {EmailLinkAnswer} from '@/lib/auth/emailLink';

/** Why the person is at sign-in, said before they have to guess it. */
export type SignInNotice = EmailLinkAnswer | 'sessionEnded' | 'workLost';

/** What the page that sent a person to sign-in hands over, in the router's state. */
export interface SignInState {
    /** Where to go back to. Anybody can write the history state: read it through `safeReturnPath`. */
    from?: unknown;
    notice?: SignInNotice;
}
