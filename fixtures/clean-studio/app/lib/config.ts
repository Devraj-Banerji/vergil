// Names and rules, not secrets: the values below are labels and settings.
export const SESSION_COOKIE_NAME = "stillwater-session-token";
export const tokenStorageKey = "sb-stillwater-auth-token";
export const PASSWORD_MIN_LENGTH = 10;
export const passwordPattern = "^(?=.*[0-9])(?=.*[a-z]).{10,}$";
export const apiKeyHeader = "x-stillwater-request";
export const secretEnvName = "STRIPE_WEBHOOK_SECRET";
export const passwordResetPath = "/account/reset-password";

export const messages = {
  passwordLabel: "Password",
  passwordTooShort: "Use at least 10 characters, with a number.",
  tokenExpired: "Your sign-in link has expired. We have sent a new one.",
};
