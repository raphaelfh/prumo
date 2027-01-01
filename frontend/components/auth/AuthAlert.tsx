import type {ReactNode} from 'react';
import {AlertCircle} from 'lucide-react';

/** Why the last try did not work, above the fields; `action` is the way out, when there is one. */
export function AuthAlert({message, action}: {message: string; action?: ReactNode}) {
    return (
        <div
            role="alert"
            data-testid="auth-error"
            className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true"/>
            <div className="min-w-0 space-y-2">
                <p>{message}</p>
                {action && <div className="text-foreground">{action}</div>}
            </div>
        </div>
    );
}
