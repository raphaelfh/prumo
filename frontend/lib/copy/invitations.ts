/**
 * Invitations to join a project: how a manager makes and sends one, and what the invited person
 * reads. prumo sends no email, and says so. No sentence may tell whether an address has an account.
 */
export const invitations = {
  // Team page
  formTitle: 'Invite a colleague',
  email: 'Email',
  emailPlaceholder: 'name@example.com',
  role: 'Role',
  create: 'Create invitation',
  noEmailSent: 'They do not need an account yet. prumo sends no email: you copy the invitation and send it yourself.',
  ready: 'The invitation for {{email}} is ready. prumo did not send it: copy this text and send it to them.',
  text: 'Text to send',
  copy: 'Copy invitation',
  copied: 'Copied',
  listTitle: 'Invitations',
  listError: 'Could not load the invitations.',
  tryAgain: 'Try again',
  waiting: 'Waiting for an answer until {{date}}',
  expired: 'Expired',
  declined: 'Declined',
  inviter_left: 'Not valid: the person who invited them is not a manager any more',
  copyFor: 'Copy invitation for {{email}}',
  renew: 'Renew',
  renewFor: 'Renew the invitation for {{email}}',
  remove: 'Remove the invitation for {{email}}',
  removed: 'The invitation for {{email}} does not work any more',
  /** What the manager sends. The address is the one thing the invitation is tied to. */
  message:
    'You are invited to work on a review in prumo.\n\nProject: {{project}}\nYour role: {{role}} ({{about}})\n\n1. Open {{address}}\n2. Sign in with {{email}}. No account yet? Create one with this same email.\n3. On the Projects page, choose Accept.\n\nThe invitation is open until {{date}}.',

  // Projects page
  mineTitle: 'You are invited',
  mineAbout: '{{who}} invites you as {{role}}: {{about}}.',
  someone: 'A manager of the project',
  accept: 'Accept',
  acceptFor: 'Accept the invitation to {{project}}',
  decline: 'Decline',
  declineFor: 'Decline the invitation to {{project}}',
  declineTitle: 'Decline the invitation to {{project}}?',
  declineAbout: 'The managers of the project will see that you declined. They can invite you again.',
  keep: 'Keep it',
  joined: 'You are now in {{project}}',
  declinedToast: 'You declined the invitation to {{project}}',
  mineError: 'Could not check whether somebody invited you.',
  waitingHint: 'Invited to a review? Give your manager the email you signed up with:',
  /** Under the projects. Always the same, so it tells nothing about an invitation to another email. */
  otherEmailHint:
    'Invited to a review that is not here? You are signed in as {{email}}. Sign in with the email the invitation names.',

  // Refusals
  errMember: 'This person is already in the project.',
  errClosed: 'This invitation does not work any more. Ask a manager of the project for a new one.',
  errTooMany: 'Too many invitations in one hour. Try again later.',
  errEmail: 'Check the email address.',
  errFailed: 'This did not work. Try again.',
  notMade: 'The invitation for {{email}} was not made.',
} as const;
