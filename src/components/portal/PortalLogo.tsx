import Image from "next/image";

/** Logo de La Gambeta para las pantallas de acceso del cliente. */
export function PortalLogo({ width = 220 }: { width?: number }) {
  return (
    <Image
      src="/brand/la-gambeta.svg"
      alt="La Gambeta"
      width={width}
      height={Math.round((width * 367) / 1263)}
      priority
      className="mx-auto h-auto"
      style={{ width }}
    />
  );
}
