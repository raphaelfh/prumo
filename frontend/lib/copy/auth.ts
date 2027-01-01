/**
 * UI copy for auth flows (login, register, forgot password, reset password). English only.
 */
export const auth = {
    // Refusals, by Supabase error code (lib/auth/authError.ts)
    errorInvalidCredentials: 'Invalid email or password',
    errorEmailNotConfirmed: 'Your email is not confirmed yet. Click the link in the email we sent you, or get a new link.',
    errorAlreadyRegistered: 'This email is already registered',
    errorWeakPassword: 'This password is too easy to guess. Choose another one.',
    errorSamePassword: 'This is the password you have now. Choose a new one.',
    errorRateLimited: 'Too many attempts. Please wait a few minutes',
    errorLogin: 'Error signing in',
    errorCreateAccount: 'Error creating account',
    errorSendEmail: 'Error sending email',
    errorResetPassword: 'Error resetting password',

    // Password rules, listed below the field
    passwordRulesLabel: 'Your password needs:',
    passwordRuleLength: '8 characters or more',
    passwordRuleUppercase: 'A capital letter (A to Z)',
    passwordRuleLowercase: 'A small letter (a to z)',
    passwordRuleNumber: 'A number (0 to 9)',
    passwordRuleMet: 'done',
    passwordRulesUnmet: 'Your password does not have everything on the list yet.',
    showPassword: 'Show password',
    hidePassword: 'Hide password',

    // Match indicator
    passwordsMatch: 'Passwords match',
    passwordsDoNotMatch: 'Passwords do not match',

    // Left panel (Auth page)
    tagline: 'Systematic reviews with precision and efficiency',
    taglineDesc: 'Manage your research reviews from start to finish, with collaborative tools and full traceability.',
    featureArticlesTitle: 'Article management',
    featureArticlesDesc: 'Import, organize, and track all articles in your protocol',
    featureQualityTitle: 'Unified evaluation',
    featureQualityDesc: 'Run unified review workflows with full traceability',
    featureExtractionTitle: 'Data extraction',
    featureExtractionDesc: 'Extract and harmonize data with full traceability',
    rightsReserved: 'All rights reserved',

    // Login form
    sessionEnded: 'Your session ended. Sign in to go on.',
    workLost: 'You signed out in another tab. What was not saved in this one is lost.',
    lockedTitle: 'Sign in again to go on',
    lockedDesc: 'Your session ended. What you have not saved is still here, and you go on where you were.',
    lockedOther: 'Lose it and use another account',
    loginSuccess: 'Signed in successfully!',
    email: 'Email',
    emailPlaceholder: 'you@example.com',
    password: 'Password',
    passwordPlaceholder: 'Your password',
    forgotPassword: 'Forgot password?',
    signingIn: 'Signing in…',
    signIn: 'Sign in',
    noAccount: "Don't have an account?",
    createAccount: 'Create account',

    // Register form
    backToLogin: 'Back to sign in',
    fullName: 'Full name',
    fullNamePlaceholder: 'Your name',
    newPasswordPlaceholder: 'Choose a password',
    confirmPassword: 'Confirm password',
    confirmPasswordPlaceholder: 'Repeat password',
    creatingAccount: 'Creating account…',
    createAccountButton: 'Create account',
    alreadyHaveAccount: 'Already have an account?',

    // Asking for an email. Nothing here may tell whether an account exists.
    linkExpiredTitle: 'This link does not work',
    linkExpiredDesc: 'It is too old or was already used. If you already confirmed your email, sign in below. If not, get a new link.',
    linkConfirmedTitle: 'Your email is confirmed',
    linkConfirmedDesc: 'Sign in to continue.',
    sendNewLink: 'Get a new link',
    checkEmailTitle: 'Check your email',
    confirmationSentNext: 'Click the link in the email to confirm your address. It can take a few minutes to arrive.',
    confirmationSentHint: 'No email? Look in your spam folder. If you already have a confirmed account, no email is sent: sign in, or reset your password.',
    recoverySentNext: 'Click the link in the email to choose a new password. Open it in this browser. It can take a few minutes to arrive.',
    recoverySentHint: 'No email? Look in your spam folder, and check the address. If it has no account, no email is sent.',
    sendAgain: 'Send again',
    sendAgainIn: 'Send again in {{n}} s',
    sentAgain: 'Done. If you get more than one email, use the newest.',
    sending: 'Sending…',
    sendRecoveryLink: 'Send recovery link',
    backToLoginArrow: '← Back to sign in',

    // View headings (Auth tabs)
    welcomeBack: 'Welcome back',
    welcomeBackSubtitle: 'Sign in to your account to continue',
    createAccountTitle: 'Create account',
    createAccountSubtitle: 'Sign up to start using Prumo',
    resetPasswordTitle: 'Reset password',
    resetPasswordSubtitle: 'Enter your email. We will send you a link to choose a new password.',
    confirmEmailTitle: 'Confirm your email',
    confirmEmailSubtitle: 'Enter your email. We will send you a new link to confirm it.',

    // Reset password page
    checkingLink: 'Checking link…',
    resetLinkExpiredDesc: 'It is too old or was already used. Get a new link to choose a new password.',
    resetLinkElsewhereDesc: 'A link works once, and only in the browser where you asked for it. Get a new link and open it in this browser.',
    newPasswordTitle: 'Create new password',
    newPasswordDesc: 'Choose a strong password to protect your account.',
    newPasswordLabel: 'New password',
    resetting: 'Resetting…',
    resetPasswordButton: 'Reset password',
    passwordResetSuccessTitle: 'Password reset!',
    passwordResetSuccessDesc: 'Your password has been changed successfully. Redirecting…',
} as const;

