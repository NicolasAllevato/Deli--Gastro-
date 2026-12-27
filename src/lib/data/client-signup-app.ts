/** Alta de clientes desde la app: binding D1 único (getDb) + Better Auth con el envío del mail de confirmación. */
import type { ClientSignupInput } from "../clients/signup-schema.ts";
import { registerClient, type ClientSignupResult } from "./client-signup.ts";

export const clientSignupApp = {
  register: async (
    input: ClientSignupInput,
    sendVerificationEmail: (to: string, url: string) => Promise<void>,
    waPhone: string | null = null,
    waToken: string | null = null,
  ): Promise<ClientSignupResult> => {
    const { getDb } = await import("./db.ts");
    const { runtimeSignupAuth } = await import("./session.ts");
    const db = await getDb();
    const { backgroundHandler } = await import("../background-task.ts");
    return registerClient(db, runtimeSignupAuth(db, sendVerificationEmail), input, { background: backgroundHandler, waPhone, waToken });
  },
};
