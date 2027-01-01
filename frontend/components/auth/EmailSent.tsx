import {useEffect, useState} from 'react';

import {AuthAlert} from '@/components/auth/AuthAlert';
import {Button} from '@/components/ui/button';
import {authErrorMessage} from '@/lib/auth/authError';
import {t} from '@/lib/copy';
import type {ErrorResult} from '@/lib/error-utils';
import {fill} from '@/lib/reporting/fill';

// Supabase sends one e-mail a minute to an address.
const WAIT_SECONDS = 60;

/** Seconds left of a wait that starts on mount and again on `restart`. */
function useWait(): [number, () => void] {
    const [round, setRound] = useState(0);
    const [left, setLeft] = useState(WAIT_SECONDS);
    useEffect(() => {
        const end = Date.now() + WAIT_SECONDS * 1000;
        const timer = setInterval(() => {
            const seconds = Math.max(0, Math.ceil((end - Date.now()) / 1000));
            setLeft(seconds);
            if (seconds === 0) clearInterval(timer);
        }, 1000);
        return () => clearInterval(timer);
    }, [round]);
    return [left, () => {
        setLeft(WAIT_SECONDS);
        setRound((n) => n + 1);
    }];
}

interface EmailSentProps {
    email: string;
    /** What to do with the e-mail. */
    next: string;
    /** What it means when none comes. It never tells which case this address is. */
    hint: string;
    sendAgain: () => Promise<ErrorResult<void>>;
    onBack: () => void;
}

/** After an e-mail was asked for. The server does not tell whether one was sent, so neither does this. */
export function EmailSent({email, next, hint, sendAgain, onBack}: EmailSentProps) {
    const [left, restart] = useWait();
    const [sending, setSending] = useState(false);
    const [outcome, setOutcome] = useState<{error: string | null} | null>(null);
    const waiting = left > 0 || sending;

    const handleSendAgain = async () => {
        if (waiting) return;
        setSending(true);
        setOutcome(null);
        const result = await sendAgain();
        setSending(false);
        setOutcome({error: result.ok ? null : authErrorMessage(result.error, 'errorSendEmail')});
        if (result.ok) restart();
    };

    return (
        <div className="space-y-5">
            {outcome?.error && <AuthAlert message={outcome.error}/>}
            <div className="space-y-2 text-sm">
                <p className="font-medium break-words">{email}</p>
                <p>{next}</p>
                <p className="text-muted-foreground">{hint}</p>
            </div>
            <div className="space-y-2">
                {/* aria-disabled, not disabled: the focus stays here while the wait runs. */}
                <Button
                    variant="outline"
                    size="default"
                    className="w-full tabular-nums"
                    aria-disabled={waiting}
                    onClick={handleSendAgain}
                >
                    {sending
                        ? t('auth', 'sending')
                        : left > 0
                            ? fill(t('auth', 'sendAgainIn'), {n: left})
                            : t('auth', 'sendAgain')}
                </Button>
                <p role="status" className="text-center text-[13px] text-muted-foreground">
                    {outcome && !outcome.error ? t('auth', 'sentAgain') : ''}
                </p>
            </div>
            <Button size="default" className="w-full" onClick={onBack}>
                {t('auth', 'backToLogin')}
            </Button>
        </div>
    );
}
