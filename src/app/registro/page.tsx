import { verifyWaSignupToken } from "@/lib/clients/wa-signup-token";
import { normalizeArPhone } from "@/lib/clients/signup-schema";
import { RegistroForm } from "./RegistroForm";

/** El token del link del bot se valida acá, en el servidor: un token inválido o vencido da el registro normal, sin avisar. */
export default async function RegistroPage({ searchParams }: { searchParams: Promise<{ wa?: string | string[] }> }) {
  const { wa } = await searchParams;
  const token = typeof wa === "string" ? wa : "";
  const phone = token ? await verifyWaSignupToken(process.env.BOT_INTERNAL_SECRET?.trim() ?? "", token) : null;
  const valid = phone !== null && normalizeArPhone(phone) !== null;
  return <RegistroForm waPhone={valid ? phone : null} waToken={valid ? token : null} />;
}
