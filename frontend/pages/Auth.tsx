import {useState} from "react";
import {useLocation, useNavigate, useSearchParams} from "react-router";
import {signInWithPassword, signUp, resetPasswordForEmail} from "@/services/authService";
import {RESET_PASSWORD_PATH, safeReturnPath} from "@/lib/routes";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {toast} from "sonner";
import {t, auth} from "@/lib/copy";
import {
    AlertCircle,
    BarChart3,
    BookOpen,
    CheckCircle2,
    ClipboardCheck,
    Eye,
    EyeOff,
    FileText,
    Loader2,
} from "lucide-react";

// ─── Error mapping ────────────────────────────────────────────────────────────

const AUTH_ERROR_KEYS: Record<string, keyof typeof auth> = {
    "Invalid login credentials": "errorInvalidCredentials",
    "Email not confirmed": "errorEmailNotConfirmed",
    "User already registered": "errorAlreadyRegistered",
    "Password should be at least 6 characters": "errorPasswordMinLength",
    "rate limited": "errorRateLimited",
};

const mapAuthError = (msg: string): string => {
    const key = Object.keys(AUTH_ERROR_KEYS).find((k) =>
        msg.toLowerCase().includes(k.toLowerCase())
    );
    return key ? t("auth", AUTH_ERROR_KEYS[key]) : msg;
};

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

// ─── Password helpers ─────────────────────────────────────────────────────────

function validatePassword(password: string): string | null {
    if (password.length < 8) return t("auth", "passwordMinLength");
    if (!/[A-Z]/.test(password)) return t("auth", "passwordUppercase");
    if (!/[a-z]/.test(password)) return t("auth", "passwordLowercase");
    if (!/[0-9]/.test(password)) return t("auth", "passwordNumber");
    return null;
}

type StrengthKey = "strengthWeak" | "strengthMedium" | "strengthStrong";

function getPasswordStrength(password: string): { strength: number; labelKey: StrengthKey; color: string } {
    if (!password) return {strength: 0, labelKey: "strengthWeak", color: ""};
    let strength = 0;
    if (password.length >= 8) strength++;
    if (password.length >= 12) strength++;
    if (/[A-Z]/.test(password)) strength++;
    if (/[a-z]/.test(password)) strength++;
    if (/[0-9]/.test(password)) strength++;
    if (/[^A-Za-z0-9]/.test(password)) strength++;
    if (strength <= 2) return {strength, labelKey: "strengthWeak", color: "bg-destructive"};
    if (strength <= 4) return {strength, labelKey: "strengthMedium", color: "bg-warning"};
    return {strength, labelKey: "strengthStrong", color: "bg-success"};
}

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

function PasswordStrengthBar({password}: { password: string }) {
    const {strength, labelKey, color} = getPasswordStrength(password);
    if (!password) return null;
    const label = t("auth", labelKey);
    return (
        <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">{t("auth", "passwordStrengthLabel")}</span>
                <span className={`font-medium ${
                    labelKey === "strengthWeak" ? "text-destructive" : labelKey === "strengthMedium" ? "text-warning" : "text-success"
                }`}>{label}</span>
            </div>
            <div className="flex gap-1">
                {[...Array(6)].map((_, i) => (
                    <div
                        key={i}
                        className={`h-1 flex-1 rounded-full ${i < strength ? color : "bg-muted"}`}
                    />
                ))}
            </div>
        </div>
    );
}

function PasswordMatchIndicator({password, confirm}: { password: string; confirm: string }) {
    if (!confirm) return null;
    const match = password === confirm;
    return (
        <div className="flex items-center gap-1.5 text-xs">
            {match ? (
                <>
                    <CheckCircle2 className="h-3 w-3 text-success"/>
                    <span className="text-success">{t("auth", "passwordsMatch")}</span>
                </>
            ) : (
                <>
                    <AlertCircle className="h-3 w-3 text-destructive"/>
                    <span className="text-destructive">{t("auth", "passwordsDoNotMatch")}</span>
                </>
            )}
        </div>
    );
}

// ─── LoginForm ────────────────────────────────────────────────────────────────

function LoginForm({
                       onForgotPassword,
                       onSwitchToRegister,
                   }: {
    onForgotPassword: () => void;
    onSwitchToRegister: () => void;
}) {
  const navigate = useNavigate();
    const location = useLocation();
    const [form, setForm] = useState({email: "", password: ""});
    const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const result = await signInWithPassword(form.email, form.password);
    setLoading(false);
    if (!result.ok) {
      setError(mapAuthError(result.error.message || t("auth", "errorLogin")));
      return;
    }
    toast.success(t("auth", "loginSuccess"));
    navigate(safeReturnPath((location.state as {from?: unknown} | null)?.from));
  };

    return (
        <form onSubmit={handleSubmit} className="space-y-5">
            {error && (
                <div
                    role="alert"
                    data-testid="auth-error"
                    className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                    <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true"/>
                    {error}
                </div>
            )}

            <div className="space-y-1.5">
                <Label htmlFor="login-email">{t("auth", "email")}</Label>
                <Input
                    id="login-email"
                    type="email"
                    placeholder={t("auth", "emailPlaceholder")}
                    value={form.email}
                    onChange={(e) => setForm({...form, email: e.target.value})}
                    required
                    autoComplete="email"
                />
            </div>

            <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                    <Label htmlFor="login-password">{t("auth", "password")}</Label>
                    <button
                        type="button"
                        onClick={onForgotPassword}
                        className="text-xs text-primary hover:underline"
                    >
                        {t("auth", "forgotPassword")}
                    </button>
                </div>
                <div className="relative">
                    <Input
                        id="login-password"
                        type={showPassword ? "text" : "password"}
                        value={form.password}
                        onChange={(e) => setForm({...form, password: e.target.value})}
                        required
                        autoComplete="current-password"
                        className="pr-10"
                    />
                    <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        tabIndex={-1}
                    >
                        {showPassword ? <EyeOff className="h-4 w-4"/> : <Eye className="h-4 w-4"/>}
                    </button>
                </div>
            </div>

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
                    onClick={onSwitchToRegister}
                    className="font-medium text-primary hover:underline"
                >
                    {t("auth", "createAccount")}
                </button>
            </p>
        </form>
    );
}

// ─── RegisterForm ─────────────────────────────────────────────────────────────

function RegisterForm({onSwitchToLogin}: { onSwitchToLogin: () => void }) {
    const navigate = useNavigate();
    const location = useLocation();
    const [form, setForm] = useState({
        fullName: "",
        email: "",
        password: "",
        confirmPassword: "",
    });
    const [show, setShow] = useState({password: false, confirm: false});
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [emailSent, setEmailSent] = useState(false);
    const authRedirectBaseUrl = getAuthRedirectBaseUrl();

    const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const pwError = validatePassword(form.password);
    if (pwError) {
      setError(pwError);
      return;
    }
    if (form.password !== form.confirmPassword) {
      setError(t("auth", "passwordsDoNotMatch"));
      return;
    }

    setLoading(true);
    const result = await signUp(
      form.email,
      form.password,
      form.fullName,
      `${authRedirectBaseUrl}/`,
    );
    setLoading(false);
    if (!result.ok) {
      setError(mapAuthError(result.error.message || t("auth", "errorCreateAccount")));
      return;
    }
    // Supabase returns a session when email confirmations are disabled
    // (the local CLI default). In that case the user is already
    // authenticated; navigate to the dashboard instead of parking
    // them on a "check your email" screen for an email that will
    // never arrive. When confirmations are required (production
    // default), sessionReady is false and we keep the original UX.
    if (result.data.sessionReady) {
      toast.success(t("auth", "loginSuccess"));
      navigate(safeReturnPath((location.state as {from?: unknown} | null)?.from));
    } else {
      setEmailSent(true);
    }
  };

    if (emailSent) {
        return (
            <div className="space-y-4 text-center">
                <div
                    className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-success/15">
                    <CheckCircle2 className="h-7 w-7 text-success"/>
                </div>
                <div>
                    <p className="font-semibold">{t("auth", "checkEmailTitle")}</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                        {t("auth", "checkEmailDesc")} <strong>{form.email}</strong>. {t("auth", "checkEmailAction")}
                    </p>
                </div>
                <Button variant="outline" size="default" className="w-full" onClick={onSwitchToLogin}>
                    {t("auth", "backToLogin")}
                </Button>
            </div>
        );
    }

    return (
        <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
                <div
                    role="alert"
                    data-testid="auth-error"
                    className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                    <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true"/>
                    {error}
                </div>
            )}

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

            <div className="space-y-1.5">
                <Label htmlFor="reg-email">{t("auth", "email")}</Label>
                <Input
                    id="reg-email"
                    type="email"
                    placeholder={t("auth", "emailPlaceholder")}
                    value={form.email}
                    onChange={(e) => setForm({...form, email: e.target.value})}
                    required
                    autoComplete="email"
                />
            </div>

            <div className="space-y-1.5">
                <Label htmlFor="reg-password">{t("auth", "password")}</Label>
                <div className="relative">
                    <Input
                        id="reg-password"
                        type={show.password ? "text" : "password"}
                        placeholder={t("auth", "passwordPlaceholder")}
                        value={form.password}
                        onChange={(e) => setForm({...form, password: e.target.value})}
                        required
                        autoComplete="new-password"
                        className="pr-10"
                    />
                    <button
                        type="button"
                        onClick={() => setShow((s) => ({...s, password: !s.password}))}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        tabIndex={-1}
                    >
                        {show.password ? <EyeOff className="h-4 w-4"/> : <Eye className="h-4 w-4"/>}
                    </button>
                </div>
                <PasswordStrengthBar password={form.password}/>
            </div>

            <div className="space-y-1.5">
                <Label htmlFor="reg-confirm">{t("auth", "confirmPassword")}</Label>
                <div className="relative">
                    <Input
                        id="reg-confirm"
                        type={show.confirm ? "text" : "password"}
                        placeholder={t("auth", "confirmPasswordPlaceholder")}
                        value={form.confirmPassword}
                        onChange={(e) => setForm({...form, confirmPassword: e.target.value})}
                        required
                        autoComplete="new-password"
                        className="pr-10"
                    />
                    <button
                        type="button"
                        onClick={() => setShow((s) => ({...s, confirm: !s.confirm}))}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        tabIndex={-1}
                    >
                        {show.confirm ? <EyeOff className="h-4 w-4"/> : <Eye className="h-4 w-4"/>}
                    </button>
                </div>
                <PasswordMatchIndicator password={form.password} confirm={form.confirmPassword}/>
            </div>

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
                    onClick={onSwitchToLogin}
                    className="font-medium text-primary hover:underline"
                >
                    {t("auth", "signIn")}
                </button>
            </p>
        </form>
    );
}

// ─── ForgotPasswordForm ───────────────────────────────────────────────────────

function ForgotPasswordForm({onBack}: { onBack: () => void }) {
    const [email, setEmail] = useState("");
    const [loading, setLoading] = useState(false);
    const [sent, setSent] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const authRedirectBaseUrl = getAuthRedirectBaseUrl();

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        setLoading(true);
        const result = await resetPasswordForEmail(email, `${authRedirectBaseUrl}${RESET_PASSWORD_PATH}`);
        setLoading(false);
        if (!result.ok) {
            setError(mapAuthError(result.error.message || t("auth", "errorSendEmail")));
            return;
        }
        setSent(true);
    };

    if (sent) {
        return (
            <div className="space-y-4 text-center">
                <div
                    className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-success/15">
                    <CheckCircle2 className="h-7 w-7 text-success"/>
                </div>
                <div>
                    <p className="font-semibold">{t("auth", "emailSentTitle")}</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                        {t("auth", "emailSentDesc")} <strong>{email}</strong>. {t("auth", "emailSentAction")}
                    </p>
                </div>
                <Button variant="outline" size="default" className="w-full" onClick={onBack}>
                    {t("auth", "backToLogin")}
                </Button>
            </div>
        );
    }

    return (
        <form onSubmit={handleSubmit} className="space-y-5">
            {error && (
                <div
                    role="alert"
                    data-testid="auth-error"
                    className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                    <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true"/>
                    {error}
                </div>
            )}

            <p className="text-sm text-muted-foreground">
                {t("auth", "enterEmailDesc")}
            </p>

            <div className="space-y-1.5">
                <Label htmlFor="forgot-email">{t("auth", "email")}</Label>
                <Input
                    id="forgot-email"
                    type="email"
                    placeholder={t("auth", "emailPlaceholder")}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    autoComplete="email"
                />
            </div>

            <Button type="submit" size="default" className="w-full" disabled={loading}>
                {loading ? (
                    <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin"/>
                        {t("auth", "sending")}
                    </>
                ) : (
                    t("auth", "sendRecoveryLink")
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

const VIEW_HEADINGS: Record<ViewState, { title: string; subtitle: string }> = {
    login: {title: t("auth", "welcomeBack"), subtitle: t("auth", "welcomeBackSubtitle")},
    register: {title: t("auth", "createAccountTitle"), subtitle: t("auth", "createAccountSubtitle")},
    forgotPassword: {title: t("auth", "resetPasswordTitle"), subtitle: t("auth", "resetPasswordSubtitle")},
};

type ViewState = "login" | "register" | "forgotPassword";

// ─── Main component ───────────────────────────────────────────────────────────

export default function Auth() {
    // The welcome page links here with ?view=register: a new visitor starts at the sign-up form.
    const [params] = useSearchParams();
    const [view, setView] = useState<ViewState>(params.get("view") === "register" ? "register" : "login");
    const {title, subtitle} = VIEW_HEADINGS[view];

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
                        <h2 className="text-2xl font-bold tracking-tight">{title}</h2>
                        <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>
                    </div>

                    {view === "login" && (
                        <LoginForm
                            onForgotPassword={() => setView("forgotPassword")}
                            onSwitchToRegister={() => setView("register")}
                        />
                    )}
                    {view === "register" && (
                        <RegisterForm onSwitchToLogin={() => setView("login")}/>
                    )}
                    {view === "forgotPassword" && (
                        <ForgotPasswordForm onBack={() => setView("login")}/>
                    )}
                </div>
            </div>
    </div>
  );
}
