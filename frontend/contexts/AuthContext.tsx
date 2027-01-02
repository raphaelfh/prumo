import {adoptDraftOwner, clearAllStartText} from "@/stores/protocolStartText";
import {createContext, ReactNode, useContext, useEffect, useRef, useState} from "react";
import {useQueryClient} from "@tanstack/react-query";
import {Session, User} from "@supabase/supabase-js";
import {supabase} from "@/integrations/supabase/client";
import {IS_LOCAL_SUPABASE, SUPABASE_ENV, SUPABASE_EXPECTED_ISSUER, SUPABASE_STORAGE_KEY,} from "@/config/supabase-env";
import {useNavigate} from "react-router";
import {signOnlyFor} from "@/integrations/signedFetch";
import {forgetExit, holdsUnsavedWork} from "@/hooks/useLeaveGuard";
import {parseJwt} from "@/lib/auth/jwt";
import {forgetSignOut, isSignOutChosen, markSignOut, onSignOutChosen} from "@/lib/auth/signOutMark";
import {startOver} from "@/lib/auth/startOver";
import {RESET_PASSWORD_PATH} from "@/lib/routes";
import {clearAnswerQueues} from "@/lib/screening/answerQueues";
import {usePubmedImportRuns} from "@/stores/pubmedImportRuns";
import {useSectionExtractionJobs} from "@/stores/sectionExtractionJobs";
import {clearAllStrategyDrafts} from "@/stores/strategyDrafts";
import {clearAllTemplateSaves, noteSessionReturn} from "@/stores/templateSaves";
import {useBackgroundJobs} from "@/stores/useBackgroundJobs";

const ALLOWED_ALGS = IS_LOCAL_SUPABASE
  ? new Set(["HS256", "RS256", "ES256"])
  : new Set(["RS256", "ES256"]);

type EnvCheckResult = {
  valid: boolean;
  header?: { alg?: string };
  payload?: { iss?: string };
  error?: unknown;
};

const validateSessionForEnv = (session: Session | null): EnvCheckResult => {
  if (!session?.access_token) {
    return { valid: true };
  }

  try {
    const { header, payload } = parseJwt(session.access_token);
    const algOk = typeof header?.alg === "string" && ALLOWED_ALGS.has(header.alg);
    const issuerOk = SUPABASE_EXPECTED_ISSUER
      ? payload?.iss === SUPABASE_EXPECTED_ISSUER
      : true;

    return { valid: algOk && issuerOk, header, payload };
  } catch (error) {
    return { valid: false, error };
  }
};

/** This tab was opened by a link from an email, and auth-js has yet to say what for. */
let openedByLink = new URLSearchParams(window.location.search).has("code");

const hasStoredSession = () =>
  Boolean(SUPABASE_STORAGE_KEY) && localStorage.getItem(SUPABASE_STORAGE_KEY) !== null;

const clearStoredSession = () => {
  if (SUPABASE_STORAGE_KEY) {
    localStorage.removeItem(SUPABASE_STORAGE_KEY);
  }
};

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  /** There was a session and it ended without the person asking for it here. */
  sessionEnded: boolean;
  /** A sign-out in another tab took unsaved work of this one along. */
  workLost: boolean;
  /**
   * The session ended by itself while the page held unsaved work. `user` is still the person it belongs to,
   * so that the page stays mounted behind `SignInAgain`; nothing can be read or sent without a session.
   */
  locked: boolean;
  /** Gives the unsaved work up, so that somebody else can sign in. */
  endLocked: () => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [workLost, setWorkLost] = useState(false);
  const [locked, setLocked] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // The account the query cache currently holds data for; null while signed
  // out, which is also how the tab starts.
  const cachedIdentity = useRef<string | null>(null);
  // A session that is there, or was there when the app opened: one that can end.
  const canEnd = useRef(false);
  const release = useRef<() => void>(() => undefined);
  const [isStartingOver, setIsStartingOver] = useState(false);
  // Once the page of the person before is gone from the screen, so that none of it asks to stay.
  useEffect(() => {
    if (isStartingOver) startOver();
  }, [isStartingOver]);

  useEffect(() => {
    canEnd.current = hasStoredSession();
    let isLocked = false;
    /** Whose page this is: the first person, until the app is loaded again. */
    let owner: string | null = null;
    /**
     * Announce the account the client state now belongs to, and drop what
     * belonged to the previous one.
     *
     * Sign-out is a client-side navigate() that tears nothing down, so what
     * the person left in memory goes here, and not when somebody else signs
     * in: nobody may find it at this browser in between. For somebody else
     * the app is loaded again on top of it (`adoptSession`), which ends the
     * timers, queues and requests on their way too.
     *
     * It runs inside the auth notification rather than in an effect watching
     * `user`, because the reset has to land before React renders anything
     * under the new identity — an effect fires only after the render that has
     * already read the stale state.
     *
     * The two guards below are deliberately NOT the same, because the state
     * they protect is not the same:
     *
     *   - The query cache is in memory, so a fresh page load legitimately
     *     starts empty and the ref here is the right record. Adopting the
     *     same account again must not clear: getSession() and the listener
     *     report the same session from two paths, and auth-js re-emits for
     *     the same user on every refresh, on visibilitychange and on every
     *     broadcast from another tab — clearing on those would drop rows the
     *     signed-in user is still reading.
     *
     *   - The background jobs are PERSISTED, precisely so they survive a
     *     reload, and a reload re-announces the same account from a clean
     *     slate. This ref would read that as a change of account and throw
     *     away the import the user is watching, so the comparison lives in
     *     the store instead, against an ownerId persisted with the jobs.
     */
    const adoptIdentity = (userId: string | null) => {
      const previous = cachedIdentity.current;
      cachedIdentity.current = userId;
      if (userId === null) {
        if (canEnd.current) {
          canEnd.current = false;
          setSessionEnded(true);
          setWorkLost(previous !== null && isSignOutChosen() && holdsUnsavedWork());
        }
      } else if (previous !== userId) {
        // Somebody signed in. The same person told again says nothing of a sign-out that is on its way.
        canEnd.current = true;
        forgetSignOut();
        setSessionEnded(false);
        setWorkLost(false);
      }
      if (previous !== userId) {
        // First, so that no store failing to write its own record can leave the data behind.
        queryClient.clear();
        // A question about the last account's work is not one for this account.
        forgetExit();
        // Before anything else can send: no answer is ever sent for another person.
        clearAnswerQueues();
        // Typed and never sent: the next person at this browser must not find it.
        clearAllStartText();
        clearAllStrategyDrafts();
        clearAllTemplateSaves();
      }
      // Each compares against its own persisted record; see above.
      useBackgroundJobs.getState().adoptOwner(userId);
      useSectionExtractionJobs.getState().adoptOwner(userId);
      usePubmedImportRuns.getState().adoptOwner(userId);
      adoptDraftOwner(userId);
    };

    /** Every session, or its end, comes through here. */
    const adoptSession = (next: Session | null) => {
      const endedByItself = next === null && cachedIdentity.current !== null && canEnd.current && !isSignOutChosen();
      if (endedByItself && holdsUnsavedWork()) {
        // Nothing of the person's is dropped, and `user` stays: see `locked`.
        isLocked = true;
        forgetExit();
        setLocked(true);
        setSession(null);
        return;
      }
      if (next !== null) {
        if (owner === null) owner = next.user.id;
        signOnlyFor(owner);
        if (owner !== next.user.id) {
          // Another person, here or in another tab. This page was never theirs: they get a new one.
          isLocked = false;
          adoptIdentity(next.user.id);
          setLocked(false);
          setSession(null);
          setUser(null);
          setLoading(true);
          setIsStartingOver(true);
          return;
        }
      }
      const isBack = isLocked && next !== null && next.user.id === cachedIdentity.current;
      isLocked = false;
      adoptIdentity(next?.user?.id ?? null);
      setLocked(false);
      setSession(next);
      setUser(next?.user ?? null);
      setLoading(false);
      if (!isBack) return;
      noteSessionReturn();
      // What was read meanwhile was refused.
      void queryClient.refetchQueries({type: "active", predicate: ({state}) => state.status === "error"});
    };
    const giveUp = () => {
      if (!isLocked) return;
      isLocked = false;
      adoptIdentity(null);
      setLocked(false);
      setUser(null);
    };
    release.current = giveUp;
    const stopHearing = onSignOutChosen(giveUp);

    // Set up auth state listener
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => {
        // If the session is invalid (403 error), clear localStorage and sign out
        if (event === 'SIGNED_OUT' || (event === 'TOKEN_REFRESHED' && !session)) {
          clearStoredSession();
        }

        const envCheck = validateSessionForEnv(session);
        if (!envCheck.valid) {
          console.warn("[Supabase] Session does not match environment", {
            supabaseEnv: SUPABASE_ENV,
            expectedIssuer: SUPABASE_EXPECTED_ISSUER,
            alg: envCheck.header?.alg,
            iss: envCheck.payload?.iss,
            event,
          });
          clearStoredSession();
          void supabase.auth.signOut();
          adoptSession(null);
          return;
        }

        adoptSession(session);

        // A recovery link must reach the password form even when GoTrue sent
        // the user elsewhere. GoTrue honours `redirect_to` only when it
        // matches the Redirect URLs allow list and silently falls back to the
        // Site URL otherwise, but the PKCE exchange still succeeds: auth-js
        // reads the recovery type from the verifier it stored locally, not
        // from the URL. Without this the user is signed in on whatever page
        // they landed on and never asked for a new password. Every other tab
        // hears the same event, and stays where its person is working.
        if (event === "PASSWORD_RECOVERY" && openedByLink) {
          navigate(RESET_PASSWORD_PATH, {replace: true});
        }
        if (event === "PASSWORD_RECOVERY" || event === "SIGNED_IN") openedByLink = false;
      }
    );

    // Check for existing session
    supabase.auth.getSession().then(({ data: { session }, error }) => {
      const envCheck = validateSessionForEnv(session);
      // If getting the session fails (e.g. the user no longer exists), clear it
      if (error || !session || !envCheck.valid) {
        if (!envCheck.valid) {
          console.warn("[Supabase] Session does not match environment", {
            supabaseEnv: SUPABASE_ENV,
            expectedIssuer: SUPABASE_EXPECTED_ISSUER,
            alg: envCheck.header?.alg,
            iss: envCheck.payload?.iss,
            event: "getSession",
          });
        }
        clearStoredSession();
        supabase.auth.signOut();
      }
      adoptSession(envCheck.valid ? session : null);
    });

    return () => {
      subscription.unsubscribe();
      stopHearing();
    };
  }, []);

  const signOut = async () => {
    // The person asked for it: what follows is no session that ended by itself.
    canEnd.current = false;
    markSignOut();
    // auth-js reports a failure as `{error}`, it does not throw: say it, so a
    // failed sign-out neither navigates away nor reads as a success.
    const {error} = await supabase.auth.signOut();
    // What is stored tells whether the person is still signed in here. getSession() does not: without
    // a connection it answers that there is none while an expired one stays, to be renewed later.
    if (error && hasStoredSession()) {
      canEnd.current = true;
      forgetSignOut();
      throw error;
    }
    navigate("/auth");
  };

  return (
    <AuthContext.Provider value={{ user, session, loading, sessionEnded, workLost, locked, endLocked: () => release.current(), signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
