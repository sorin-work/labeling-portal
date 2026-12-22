/** Where the server of the browser tests hands in its mail: to `mail.spec.ts`, and nobody else. */
export const MAIL_PORT = Number(process.env.E2E_PORT ?? 4424) + 1;
