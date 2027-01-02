/**
 * Stands over a page that holds unsaved work when its session ended by itself (`AuthContext.locked`).
 *
 * The page stays mounted, so nothing typed is lost, and nothing of it is drawn or can be reached until the
 * same person signs in: `index.css` takes everything but this dialog out of the page. The password goes to
 * the sign-in service, and the answer comes back through `AuthContext`, which also hears of a sign-in in
 * another tab. Mounted once, above every route.
 */
import {useRef, useState, type FormEvent} from 'react';
import {Loader2} from 'lucide-react';

import {AuthAlert} from '@/components/auth/AuthAlert';
import {PasswordField} from '@/components/auth/PasswordField';
import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {COARSE_LINK_HIT} from '@/components/ui/touch';
import {useAuth} from '@/contexts/AuthContext';
import {authErrorMessage} from '@/lib/auth/authError';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import {signInWithPassword} from '@/services/authService';

function SignInAgainForm({email, onOther}: {email: string; onOther: () => void}) {
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setLoading(true);
    const result = await signInWithPassword(email, password);
    setLoading(false);
    if (!result.ok) setError(authErrorMessage(result.error, 'errorLogin'));
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="contents">
      <AlertDialogBody className="space-y-4">
        <AlertDialogDescription>{t('auth', 'lockedDesc')}</AlertDialogDescription>
        {error && <AuthAlert message={error} />}
        <div className="space-y-1.5">
          <Label htmlFor="again-email">{t('auth', 'email')}</Label>
          <Input id="again-email" type="email" value={email} readOnly autoComplete="username" />
        </div>
        <PasswordField
          id="again-password"
          label={t('auth', 'password')}
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          placeholder={t('auth', 'passwordPlaceholder')}
          aside={
            // In its own tab: this one holds the work.
            <a
              href="/auth?view=forgotPassword"
              target="_blank"
              rel="noreferrer"
              className={cn('text-xs text-primary hover:underline', COARSE_LINK_HIT)}
            >
              {t('auth', 'forgotPassword')}
            </a>
          }
        />
      </AlertDialogBody>
      <AlertDialogFooter>
        <Button type="button" variant="ghost" className="text-muted-foreground sm:mr-auto" onClick={onOther}>
          {t('auth', 'lockedOther')}
        </Button>
        <Button type="submit" disabled={loading}>
          {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {t('auth', loading ? 'signingIn' : 'signIn')}
        </Button>
      </AlertDialogFooter>
    </form>
  );
}

export function SignInAgain() {
  const {user, locked, endLocked} = useAuth();
  const wasIn = useRef<Element | null>(null);
  return (
    <AlertDialog open={locked}>
      <AlertDialogContent
        className="signs-in-again"
        size="md"
        // The page's own keys do not hear what is typed here.
        onKeyDown={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          wasIn.current = document.activeElement;
          document.getElementById('again-password')?.focus();
        }}
        // The person goes on in the control they were in.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (wasIn.current instanceof HTMLElement) wasIn.current.focus();
          wasIn.current = null;
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t('auth', 'lockedTitle')}</AlertDialogTitle>
        </AlertDialogHeader>
        <SignInAgainForm email={user?.email ?? ''} onOther={endLocked} />
      </AlertDialogContent>
    </AlertDialog>
  );
}
