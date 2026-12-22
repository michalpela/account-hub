import type { Messages } from '../types.ts'

export const pl = {
  common: {
    siteName: 'pepelke.com',
    accountName: 'Konto pepelke.com',
  },
  language: {
    pl: 'Polski',
    en: 'English',
  },
  login: {
    cancelledTitle: 'Logowanie przerwane',
    cancelledText: 'Logowanie przez Google nie zostało dokończone.',
    retry: 'Spróbuj ponownie',
    backToApp: 'Wróć do aplikacji',
    failedTitle: 'Nie udało się zalogować',
    failedText: 'Nie udało się potwierdzić logowania przez Google. Spróbuj ponownie.',
    emailNotVerifiedText: 'Twoje konto Google nie ma potwierdzonego adresu e-mail, więc nie możemy Cię zalogować.',
    accountDisabledText: 'To konto zostało usunięte albo zablokowane.',
  },
  logout: {
    title: 'Wylogowanie',
    question: 'Czy chcesz wylogować się z konta pepelke.com?',
    confirm: 'Wyloguj',
    stay: 'Nie wylogowuj',
    doneTitle: 'Wylogowano',
    doneText: 'Wylogowano Cię z konta pepelke.com.',
  },
  error: {
    title: 'Coś poszło nie tak',
    sessionExpired: 'Sesja logowania wygasła. Wróć do aplikacji i zaloguj się ponownie.',
    generic: 'Wystąpił nieoczekiwany błąd. Spróbuj ponownie później.',
    code: 'Kod błędu: {{code}}',
    tooManyRequestsTitle: 'Za dużo prób',
    tooManyRequests: 'Z Twojej sieci było za dużo prób. Odczekaj kilka minut i spróbuj ponownie.',
  },
} satisfies Messages
