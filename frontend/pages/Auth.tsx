import {useEffect, useRef, useState} from "react";
import {useLocation, useNavigate, useSearchParams} from "react-router";
import {AuthAlert} from "@/components/auth/AuthAlert";
import {EmailSent} from "@/components/auth/EmailSent";
import {NewPasswordFields} from "@/components/auth/NewPasswordFields";
import {PasswordField} from "@/components/auth/PasswordField";
import {authErrorMessage, isEmailNotConfirmed} from "@/lib/auth/authError";
import type {SignInNotice, SignInState} from "@/lib/auth/signInState";
import {newPasswordProblem} from "@/lib/auth/passwordRules";
import type {ErrorResult} from "@/lib/error-utils";
import {resendConfirmation, resetPasswordForEmail, signInWithPassword, signUp} from "@/services/authService";
import {RESET_PASSWORD_PATH, safeReturnPath} from "@/lib/routes";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {toast} from "sonner";
import {t} from "@/lib/copy";
import {
    BarChart3,
    BookOpen,
    CheckCircle2,
    ClipboardCheck,
    FileText,
    Info,
    Loader2,
} from "lucide-react";

// ─── E-mails ──────────────────────────────────────────────────────────────────

const getAuthRedirectBaseUrl = (): string => {
    const configuredUrl = import.meta.env.VITE_SITE_URL?.trim();
    if (!configuredUrl) {
        return window.location.origin;
    }

    try {
        return new URL(configuredUrl).origin;
    } catch {
        return window.location.origin;
    }
};

const confirmationReturnUrl = () => `${getAuthRedirectBaseUrl()}/`;
const sendConfirmation = (email: string) => resendConfirmation(email, confirmationReturnUrl());
const sendRecovery = (email: string) =>
    resetPasswordForEmail(email, `${getAuthRedirectBaseUrl()}${RESET_PASSWORD_PATH}`);

// ─── Sub-components ───────────────────────────────────────────────────────────

function FeatureItem({icon: Icon, title, desc}: { icon: React.ElementType; title: string; desc: string }) {
    return (
        <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/10">
                <Icon className="h-5 w-5 text-white"/>
            </div>
            <div>
                <p className="text-sm font-semibold text-white">{title}</p>
                <p className="text-xs text-indigo-200">{desc}</p>
            </div>
        </div>
    );
}

function LeftPanel() {
    return (
        <div
            className="hidden md:flex md:w-1/2 flex-col justify-between bg-gradient-to-br from-indigo-900 via-slate-900 to-indigo-800 p-10">
            <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15">
                    <BookOpen className="h-5 w-5 text-white"/>
                </div>
                <span className="text-lg font-bold text-white">Prumo</span>
            </div>

            <div className="space-y-8">
                <div>
                    <h1 className="text-3xl font-bold leading-tight text-white">
                        {t("auth", "tagline")}
                    </h1>
                    <p className="mt-3 text-indigo-200 text-sm leading-relaxed">
                        {t("auth", "taglineDesc")}
                    </p>
                </div>
                <div className="space-y-4">
                    <FeatureItem
                        icon={FileText}
                        title={t("auth", "featureArticlesTitle")}
                        desc={t("auth", "featureArticlesDesc")}
                    />
                    <FeatureItem
                        icon={ClipboardCheck}
                        title={t("auth", "featureQualityTitle")}
                        desc={t("auth", "featureQualityDesc")}
                    />
                    <FeatureItem
                        icon={BarChart3}
                        title={t("auth", "featureExtractionTitle")}
                        desc={t("auth", "featureExtractionDesc")}
                    />
                </div>
            </div>

            <p className="text-xs text-indigo-300">
                © {new Date().getFullYear()} Prumo · {t("auth", "rightsReserved")}
            </p>
        </div>
    );
}

function EmailField({id, value, onChange}: { id: string; value: string; onChange: (value: string) => void }) {
    return (
        <div className="space-y-1.5">
            <Label htmlFor={id}>{t("auth", "email")}</Label>
            <Input
                id={id}
                type="email"
                placeholder={t("auth", "emailPlaceholder")}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                required
                autoComplete="email"
            />
        </div>
    );
}

const NOTICES = {
    refused: {
        title: t("auth", "linkExpiredTitle"), desc: t("auth", "linkExpiredDesc"),
        icon: Info, box: "border-warning/30 bg-warning/10", mark: "text-warning",
    },
    accepted: {
        title: t("auth", "linkConfirmedTitle"), desc: t("auth", "linkConfirmedDesc"),
        icon: CheckCircle2, box: "border-success/30 bg-success/10", mark: "text-success",
    },
    sessionEnded: {
        title: t("auth", "sessionEnded"), desc: null,
        icon: Info, box: "border-warning/30 bg-warning/10", mark: "text-warning",
    },
} as const;

function Notice({notice, onNewLink}: { notice: SignInNotice; onNewLink: () => void }) {
    const {title, desc, icon: Icon, box, mark} = NOTICES[notice];
    return (
        <div role="status" className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${box}`}>
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${mark}`}/>
            <div className="min-w-0 space-y-2">
                <div>
                    <p className="font-medium">{title}</p>
                    {desc && <p>{desc}</p>}
                </div>
                {notice === "refused" && (
                    <Button type="button" variant="outline" onClick={onNewLink}>{t("auth", "sendNewLink")}</Button>
                )}
            </div>
        </div>
    );
}

// ─── LoginForm ────────────────────────────────────────────────────────────────

interface EmailProps {
    /** One address for every form: what was typed in one is there in the next. */
    email: string;
    onEmailChange: (email: string) => void;
}

function LoginForm({
    email,
    onEmailChange,
    notice,
    goTo,
}: EmailProps & {
    notice: SignInNotice | null;
    goTo: (view: ViewState) => void;
}) {
    const navigate = useNavigate();
    const location = useLocation();
    const [password, setPassword] = useState("");
    const [loading, setLoading] = useState(false);
    const [resending, setResending] = useState(false);
    const [error, setError] = useState<{ message: string; canResend: boolean } | null>(null);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        setLoading(true);
        const result = await signInWithPassword(email, password);
        setLoading(false);
        if (!result.ok) {
            setError({
                message: authErrorMessage(result.error, "errorLogin"),
                canResend: isEmailNotConfirmed(result.error),
            });
            return;
        }
        toast.success(t("auth", "loginSuccess"));
        navigate(safeReturnPath((location.state as SignInState | null)?.from));
    };

    const handleResend = async () => {
        setResending(true);
        const result = await sendConfirmation(email);
        setResending(false);
        if (result.ok) goTo("confirmationSent");
        else setError({message: authErrorMessage(result.error, "errorSendEmail"), canResend: true});
    };

    return (
        <form onSubmit={handleSubmit} className="space-y-5">
            {error ? (
                <AuthAlert
                    message={error.message}
                    action={error.canResend && (
                        <Button type="button" variant="outline" disabled={resending} onClick={handleResend}>
                            {t("auth", resending ? "sending" : "sendNewLink")}
                        </Button>
                    )}
                />
            ) : notice && (
                <Notice notice={notice} onNewLink={() => goTo("resendConfirmation")}/>
            )}

            <EmailField
                id="login-email"
                value={email}
                onChange={(value) => {
                    // The offer to send a link was for the address that was refused.
                    setError(null);
                    onEmailChange(value);
                }}
            />

            <PasswordField
                id="login-password"
                label={t("auth", "password")}
                value={password}
                onChange={setPassword}
                autoComplete="current-password"
                placeholder={t("auth", "passwordPlaceholder")}
                aside={
                    <button
                        type="button"
                        onClick={() => goTo("forgotPassword")}
                        className="text-xs text-primary hover:underline"
                    >
                        {t("auth", "forgotPassword")}
                    </button>
                }
            />

            <Button type="submit" size="default" className="w-full" disabled={loading}>
                {loading ? (
                    <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin"/>
                        {t("auth", "signingIn")}
                    </>
                ) : (
                    t("auth", "signIn")
                )}
            </Button>

            <p className="text-center text-sm text-muted-foreground">
                {t("auth", "noAccount")}{" "}
                <button
                    type="button"
                    onClick={() => goTo("register")}
                    className="font-medium text-primary hover:underline"
                >
                    {t("auth", "createAccount")}
                </button>
            </p>
        </form>
    );
}

// ─── RegisterForm ─────────────────────────────────────────────────────────────

function RegisterForm({email, onEmailChange, goTo}: EmailProps & { goTo: (view: ViewState) => void }) {
    const navigate = useNavigate();
    const location = useLocation();
    const [form, setForm] = useState({fullName: "", password: "", confirmPassword: ""});
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const problem = newPasswordProblem(form.password, form.confirmPassword);
        setError(problem);
        if (problem) return;

        setLoading(true);
        const result = await signUp(email, form.password, form.fullName, confirmationReturnUrl());
        setLoading(false);
        if (!result.ok) {
            setError(authErrorMessage(result.error, "errorCreateAccount"));
            return;
        }
        // Supabase returns a session when email confirmations are disabled
        // (the local CLI default). In that case the user is already
        // authenticated; navigate to the dashboard instead of parking
        // them on a "check your email" screen for an email that will
        // never arrive.
        if (result.data.sessionReady) {
            toast.success(t("auth", "loginSuccess"));
            navigate(safeReturnPath((location.state as SignInState | null)?.from));
        } else {
            goTo("confirmationSent");
        }
    };

    return (
        <form onSubmit={handleSubmit} className="space-y-4">
            {error && <AuthAlert message={error}/>}

            <div className="space-y-1.5">
                <Label htmlFor="reg-name">{t("auth", "fullName")}</Label>
                <Input
                    id="reg-name"
                    type="text"
                    placeholder={t("auth", "fullNamePlaceholder")}
                    value={form.fullName}
                    onChange={(e) => setForm({...form, fullName: e.target.value})}
                    required
                    autoComplete="name"
                />
            </div>

            <EmailField id="reg-email" value={email} onChange={onEmailChange}/>

            <NewPasswordFields
                idPrefix="reg"
                label={t("auth", "password")}
                password={form.password}
                confirm={form.confirmPassword}
                onPasswordChange={(password) => setForm({...form, password})}
                onConfirmChange={(confirmPassword) => setForm({...form, confirmPassword})}
            />

            <Button type="submit" size="default" className="w-full" disabled={loading}>
                {loading ? (
                    <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin"/>
                        {t("auth", "creatingAccount")}
                    </>
                ) : (
                    t("auth", "createAccountButton")
                )}
            </Button>

            <p className="text-center text-sm text-muted-foreground">
                {t("auth", "alreadyHaveAccount")}{" "}
                <button
                    type="button"
                    onClick={() => goTo("login")}
                    className="font-medium text-primary hover:underline"
                >
                    {t("auth", "signIn")}
                </button>
            </p>
        </form>
    );
}

// ─── EmailRequestForm ─────────────────────────────────────────────────────────

/** Asks for the address an e-mail goes to: a new confirmation link, or a recovery link. */
function EmailRequestForm({email, onEmailChange, submitLabel, send, onSent, onBack}: EmailProps & {
    submitLabel: string;
    send: (email: string) => Promise<ErrorResult<void>>;
    onSent: () => void;
    onBack: () => void;
}) {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        setLoading(true);
        const result = await send(email);
        setLoading(false);
        if (result.ok) onSent();
        else setError(authErrorMessage(result.error, "errorSendEmail"));
    };

    return (
        <form onSubmit={handleSubmit} className="space-y-5">
            {error && <AuthAlert message={error}/>}

            <EmailField id="request-email" value={email} onChange={onEmailChange}/>

            <Button type="submit" size="default" className="w-full" disabled={loading}>
                {loading ? (
                    <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin"/>
                        {t("auth", "sending")}
                    </>
                ) : (
                    submitLabel
                )}
            </Button>

            <button
                type="button"
                onClick={onBack}
                className="w-full text-center text-sm text-muted-foreground hover:text-foreground"
            >
                {t("auth", "backToLoginArrow")}
            </button>
        </form>
    );
}

// ─── View state headings ──────────────────────────────────────────────────────

type ViewState =
    | "login"
    | "register"
    | "forgotPassword"
    | "recoverySent"
    | "resendConfirmation"
    | "confirmationSent";

const VIEW_HEADINGS: Record<ViewState, { title: string; subtitle?: string }> = {
    login: {title: t("auth", "welcomeBack"), subtitle: t("auth", "welcomeBackSubtitle")},
    register: {title: t("auth", "createAccountTitle"), subtitle: t("auth", "createAccountSubtitle")},
    forgotPassword: {title: t("auth", "resetPasswordTitle"), subtitle: t("auth", "resetPasswordSubtitle")},
    recoverySent: {title: t("auth", "checkEmailTitle")},
    resendConfirmation: {title: t("auth", "confirmEmailTitle"), subtitle: t("auth", "confirmEmailSubtitle")},
    confirmationSent: {title: t("auth", "checkEmailTitle")},
};

// ─── Main component ───────────────────────────────────────────────────────────

export default function Auth() {
    // The recovery page links here with ?view=forgotPassword, the welcome page with ?view=register.
    const [params] = useSearchParams();
    const asked = params.get("view");
    const [view, setView] = useState<ViewState>(asked === "forgotPassword" || asked === "register" ? asked : "login");
    const location = useLocation();
    const [notice, setNotice] = useState<SignInNotice | null>((location.state as SignInState | null)?.notice ?? null);
    const [email, setEmail] = useState("");
    const {title, subtitle} = VIEW_HEADINGS[view];

    // The button that changed the view is gone with it: the focus goes to what replaced it.
    const heading = useRef<HTMLHeadingElement>(null);
    const focusedView = useRef(view);
    useEffect(() => {
        if (focusedView.current === view) return;
        focusedView.current = view;
        heading.current?.focus();
    }, [view]);

    const goTo = (next: ViewState) => {
        setNotice(null);
        setView(next);
    };
    const emailProps = {email, onEmailChange: setEmail};
    const backToLogin = () => goTo("login");

    return (
        <div className="flex min-h-screen">
            <LeftPanel/>

            {/* Right panel */}
            <div className="flex w-full flex-col items-center justify-center bg-background p-6 md:w-1/2">
                {/* Mobile logo — only when left panel is hidden */}
                <div className="mb-8 flex items-center gap-3 md:hidden">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary">
                        <BookOpen className="h-5 w-5 text-primary-foreground"/>
                    </div>
                    <span className="text-lg font-bold">Prumo</span>
                </div>

                <div className="w-full max-w-md">
                    <div className="mb-7">
                        <h2 ref={heading} tabIndex={-1} className="text-2xl font-bold tracking-tight outline-hidden">
                            {title}
                        </h2>
                        {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
                    </div>

                    {view === "login" && <LoginForm {...emailProps} notice={notice} goTo={goTo}/>}
                    {view === "register" && <RegisterForm {...emailProps} goTo={goTo}/>}
                    {view === "forgotPassword" && (
                        <EmailRequestForm
                            {...emailProps}
                            submitLabel={t("auth", "sendRecoveryLink")}
                            send={sendRecovery}
                            onSent={() => goTo("recoverySent")}
                            onBack={backToLogin}
                        />
                    )}
                    {view === "recoverySent" && (
                        <EmailSent
                            email={email}
                            next={t("auth", "recoverySentNext")}
                            hint={t("auth", "recoverySentHint")}
                            sendAgain={() => sendRecovery(email)}
                            onBack={backToLogin}
                        />
                    )}
                    {view === "resendConfirmation" && (
                        <EmailRequestForm
                            {...emailProps}
                            submitLabel={t("auth", "sendNewLink")}
                            send={sendConfirmation}
                            onSent={() => goTo("confirmationSent")}
                            onBack={backToLogin}
                        />
                    )}
                    {view === "confirmationSent" && (
                        <EmailSent
                            email={email}
                            next={t("auth", "confirmationSentNext")}
                            hint={t("auth", "confirmationSentHint")}
                            sendAgain={() => sendConfirmation(email)}
                            onBack={backToLogin}
                        />
                    )}
                </div>
            </div>
        </div>
    );
}
