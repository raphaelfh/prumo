import {useEffect, useState} from "react";
import {useLocation, useNavigate} from "react-router";
import {AuthAlert} from "@/components/auth/AuthAlert";
import {NewPasswordFields} from "@/components/auth/NewPasswordFields";
import {supabase} from "@/integrations/supabase/client";
import {authErrorMessage} from "@/lib/auth/authError";
import {emailLinkAnswer} from "@/lib/auth/emailLink";
import {newPasswordProblem} from "@/lib/auth/passwordRules";
import {updateUserPassword} from "@/services/authService";
import {Button} from "@/components/ui/button";
import {t} from "@/lib/copy";
import {AlertCircle, BookOpen, CheckCircle2, Loader2} from "lucide-react";

// ─── Main component ───────────────────────────────────────────────────────────

export default function ResetPassword() {
    const navigate = useNavigate();
    const location = useLocation();
    const [session, setSession] = useState<"checking" | "ready" | "none">("checking");
    const [form, setForm] = useState({newPassword: "", confirmPassword: ""});
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [success, setSuccess] = useState(false);

    useEffect(() => {
        // getSession() waits for auth-js to finish with the link in the address,
        // so its answer is final: with no session, this link opened none.
        void supabase.auth.getSession().then(({data}) => setSession(data.session ? "ready" : "none"));
    }, []);

    useEffect(() => {
        if (success) {
            const timer = setTimeout(() => navigate("/"), 2000);
            return () => clearTimeout(timer);
        }
    }, [success, navigate]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const problem = newPasswordProblem(form.newPassword, form.confirmPassword);
        setError(problem);
        if (problem) return;

        setLoading(true);
        const result = await updateUserPassword(form.newPassword);
        setLoading(false);
        if (!result.ok) {
            setError(authErrorMessage(result.error, "errorResetPassword"));
            return;
        }
        setSuccess(true);
    };

    return (
        <div className="flex min-h-screen flex-col items-center justify-center bg-background p-6">
            <div className="w-full max-w-md space-y-8">
                {/* Logo */}
                <div className="flex flex-col items-center gap-3">
                    <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary">
                        <BookOpen className="h-6 w-6 text-primary-foreground"/>
                    </div>
                    <h1 className="text-2xl font-bold tracking-tight">Prumo</h1>
                </div>

                {/* Loading */}
                {session === "checking" && (
                    <div className="flex flex-col items-center gap-3 text-center">
                        <Loader2 className="h-8 w-8 animate-spin text-primary"/>
                        <p className="text-sm text-muted-foreground">{t("auth", "checkingLink")}</p>
                    </div>
                )}

                {/* The link opened no session */}
                {session === "none" && (
                    <div className="space-y-5 text-center">
                        <div
                            className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-destructive/15">
                            <AlertCircle className="h-7 w-7 text-destructive"/>
                        </div>
                        <div>
                            <p className="font-semibold">{t("auth", "linkExpiredTitle")}</p>
                            <p className="mt-1 text-sm text-muted-foreground">
                                {t("auth", emailLinkAnswer(location) === "accepted"
                                    ? "resetLinkElsewhereDesc"
                                    : "resetLinkExpiredDesc")}
                            </p>
                        </div>
                        <div className="space-y-2">
                            <Button
                                size="default"
                                className="w-full"
                                onClick={() => navigate("/auth?view=forgotPassword")}
                            >
                                {t("auth", "sendNewLink")}
                            </Button>
                            <Button
                                variant="outline"
                                size="default"
                                className="w-full"
                                onClick={() => navigate("/auth")}
                            >
                                {t("auth", "backToLogin")}
                            </Button>
                        </div>
                    </div>
                )}

                {/* Success */}
                {success && (
                    <div className="space-y-5 text-center">
                        <div
                            className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-success/15">
                            <CheckCircle2 className="h-7 w-7 text-success"/>
                        </div>
                        <div>
                            <p className="font-semibold">{t("auth", "passwordResetSuccessTitle")}</p>
                            <p className="mt-1 text-sm text-muted-foreground">
                                {t("auth", "passwordResetSuccessDesc")}
                            </p>
                        </div>
                        <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground"/>
                    </div>
                )}

                {/* Form */}
                {session === "ready" && !success && (
                    <div className="space-y-2">
                        <div className="mb-6">
                            <h2 className="text-xl font-bold">{t("auth", "newPasswordTitle")}</h2>
                            <p className="text-sm text-muted-foreground mt-1">
                                {t("auth", "newPasswordDesc")}
                            </p>
                        </div>

                        <form onSubmit={handleSubmit} className="space-y-4">
                            {error && <AuthAlert message={error}/>}

                            <NewPasswordFields
                                idPrefix="new"
                                label={t("auth", "newPasswordLabel")}
                                password={form.newPassword}
                                confirm={form.confirmPassword}
                                onPasswordChange={(newPassword) => setForm({...form, newPassword})}
                                onConfirmChange={(confirmPassword) => setForm({...form, confirmPassword})}
                            />

                            <Button type="submit" size="default" className="w-full" disabled={loading}>
                                {loading ? (
                                    <>
                                        <Loader2 className="mr-2 h-4 w-4 animate-spin"/>
                                        {t("auth", "resetting")}
                                    </>
                                ) : (
                                    t("auth", "resetPasswordButton")
                                )}
                            </Button>
                        </form>
                    </div>
                )}
            </div>
        </div>
    );
}
