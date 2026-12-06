/** Mensaje único (exista o no la cuenta) del bloqueo por 3 intentos fallidos; lo comparten servidor y navegador. */
export const LOGIN_BLOCKED_MESSAGE = "Demasiados intentos. Revisá tu mail para restablecer la contraseña.";

/** Código fijo (401) cuando el login exige Turnstile: el mail ya acumuló fallos. */
export const CAPTCHA_REQUIRED = "CAPTCHA_REQUIRED";
