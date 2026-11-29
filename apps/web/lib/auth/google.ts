const GOOGLE_AUTH_ERRORS: Record<string, string> = {
  google_cancelled: 'Google sign-in was cancelled.',
  google_failed: 'Google sign-in could not be completed. Please try again.',
  google_unverified: 'Use a Google account with a verified email address.',
  google_conflict: 'This Google account is already linked to another user.',
  google_unavailable:
    'Google sign-in is not configured yet. Add the Google OAuth client to the API environment.',
  google_rate_limited:
    'Too many Google sign-in attempts. Please wait and try again.',
};

export function googleAuthError(code: string | null): string {
  if (!code) return '';
  return GOOGLE_AUTH_ERRORS[code] ?? '';
}
