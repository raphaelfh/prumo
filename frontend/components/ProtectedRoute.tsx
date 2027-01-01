import {Navigate, useLocation} from "react-router";
import {useAuth} from "@/contexts/AuthContext";
import {emailLinkAnswer} from "@/lib/auth/emailLink";
import type {SignInState} from "@/lib/auth/signInState";
import {t} from "@/lib/copy";

export function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, sessionEnded, workLost } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent mx-auto mb-4"></div>
            <p className="text-muted-foreground">{t('common', 'loading')}</p>
        </div>
      </div>
    );
  }

  if (!user) {
    // A confirmation link comes back to "/". Its answer is for the sign-in page to
    // say, and is no address to return to.
    const emailLink = location.pathname === "/" ? emailLinkAnswer(location) : null;
    const state: SignInState = emailLink
      ? {notice: emailLink}
      : {
          from: `${location.pathname}${location.search}${location.hash}`,
          notice: workLost ? "workLost" : sessionEnded ? "sessionEnded" : undefined,
        };
    return <Navigate to="/auth" replace state={state} />;
  }

  return <>{children}</>;
}
