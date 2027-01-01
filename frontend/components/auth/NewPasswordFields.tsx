import {AlertCircle, CheckCircle2, Circle} from 'lucide-react';

import {PasswordField} from '@/components/auth/PasswordField';
import {PASSWORD_RULES} from '@/lib/auth/passwordRules';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

function PasswordRules({id, password}: {id: string; password: string}) {
    return (
        <div id={id} className="space-y-1 pt-0.5 text-xs">
            <p id={`${id}-label`} className="text-muted-foreground">{t('auth', 'passwordRulesLabel')}</p>
            <ul aria-labelledby={`${id}-label`} className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                {PASSWORD_RULES.map(({key, met}) => {
                    const done = met(password);
                    const Icon = done ? CheckCircle2 : Circle;
                    return (
                        <li
                            key={key}
                            className={cn('flex items-center gap-1.5', done ? 'text-foreground' : 'text-muted-foreground')}
                        >
                            <Icon className={cn('h-3.5 w-3.5 shrink-0', done && 'text-success')} strokeWidth={1.5}/>
                            <span>{t('auth', key)}</span>
                            {done && <span className="sr-only">{t('auth', 'passwordRuleMet')}</span>}
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

function PasswordMatch({match}: {match: boolean}) {
    const Icon = match ? CheckCircle2 : AlertCircle;
    return (
        <p className={cn('flex items-center gap-1.5 text-xs', match ? 'text-success' : 'text-destructive')}>
            <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5}/>
            {t('auth', match ? 'passwordsMatch' : 'passwordsDoNotMatch')}
        </p>
    );
}

interface NewPasswordFieldsProps {
    /** Prefix of the two field ids. */
    idPrefix: string;
    label: string;
    password: string;
    confirm: string;
    onPasswordChange: (value: string) => void;
    onConfirmChange: (value: string) => void;
}

/** Choosing a password: the rules stand below the field from the start and are ticked as it is typed. */
export function NewPasswordFields({
    idPrefix, label, password, confirm, onPasswordChange, onConfirmChange,
}: NewPasswordFieldsProps) {
    const rulesId = `${idPrefix}-rules`;
    return (
        <>
            <PasswordField
                id={`${idPrefix}-password`}
                label={label}
                value={password}
                onChange={onPasswordChange}
                autoComplete="new-password"
                placeholder={t('auth', 'newPasswordPlaceholder')}
                describedBy={rulesId}
            >
                <PasswordRules id={rulesId} password={password}/>
            </PasswordField>
            <PasswordField
                id={`${idPrefix}-confirm`}
                label={t('auth', 'confirmPassword')}
                value={confirm}
                onChange={onConfirmChange}
                autoComplete="new-password"
                placeholder={t('auth', 'confirmPasswordPlaceholder')}
            >
                {confirm && <PasswordMatch match={password === confirm}/>}
            </PasswordField>
        </>
    );
}
