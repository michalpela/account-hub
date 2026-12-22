// English texts: the source of truth for message keys. Plural keys end with _one, _other, etc.
export const en = {
  common: {
    siteName: 'pepelke.com',
    accountName: 'pepelke.com account',
  },
  language: {
    pl: 'Polski',
    en: 'English',
  },
  login: {
    cancelledTitle: 'Login cancelled',
    cancelledText: 'You did not finish logging in with Google.',
    retry: 'Try again',
    backToApp: 'Back to the app',
    failedTitle: 'Login failed',
    failedText: 'We could not confirm your Google login. Please try again.',
    emailNotVerifiedText: 'Your Google account has no verified email address, so we cannot log you in.',
    accountDisabledText: 'This account has been deleted or blocked.',
  },
  logout: {
    title: 'Log out',
    question: 'Do you want to log out of your pepelke.com account?',
    confirm: 'Log out',
    stay: 'Stay logged in',
    doneTitle: 'You are logged out',
    doneText: 'You have been logged out of your pepelke.com account.',
  },
  error: {
    title: 'Something went wrong',
    sessionExpired: 'Your login session has expired. Go back to the app and log in again.',
    generic: 'An unexpected error happened. Please try again later.',
    code: 'Error code: {{code}}',
    tooManyRequestsTitle: 'Too many attempts',
    tooManyRequests: 'There were too many attempts from your network. Please wait a few minutes and try again.',
  },
} as const
