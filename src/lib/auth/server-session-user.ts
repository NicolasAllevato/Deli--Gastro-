import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { sessionUser, type SessionUser } from "@/lib/data";
import { DEMO_COOKIE, isDemoMode } from "@/lib/demo/mode";
import { accountByRole, toDemoUser } from "@/lib/demo/users";

/** Usuario de la sesión actual en el servidor (cookie demo en modo demo, Better Auth en el resto); null sin sesión. */
export const getServerSessionUser = cache(async (): Promise<SessionUser | null> => {
  if (isDemoMode()) {
    const account = accountByRole((await cookies()).get(DEMO_COOKIE)?.value);
    return account ? (toDemoUser(account) as unknown as SessionUser) : null;
  }
  return sessionUser(await headers());
});
