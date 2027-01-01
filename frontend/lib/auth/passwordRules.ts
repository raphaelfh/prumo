import {t} from '@/lib/copy';

/** What a password needs. The form lists these and refuses a password that misses one. */
export const PASSWORD_RULES = [
    {key: 'passwordRuleLength', met: (password: string) => password.length >= 8},
    {key: 'passwordRuleUppercase', met: (password: string) => /[A-Z]/.test(password)},
    {key: 'passwordRuleLowercase', met: (password: string) => /[a-z]/.test(password)},
    {key: 'passwordRuleNumber', met: (password: string) => /[0-9]/.test(password)},
] as const;

/** Why this pair cannot be sent yet, or null. */
export function newPasswordProblem(password: string, confirm: string): string | null {
    if (!PASSWORD_RULES.every((rule) => rule.met(password))) return t('auth', 'passwordRulesUnmet');
    return password === confirm ? null : t('auth', 'passwordsDoNotMatch');
}
