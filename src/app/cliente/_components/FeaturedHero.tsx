import Image from "next/image";
import { AddToCartButton } from "./AddToCartButton";
import { CarouselRow } from "./CarouselRow";
import type { MenuProduct } from "./MenuSection";

interface Props {
  label: string;
  featured: readonly MenuProduct[];
  firstName?: string;
  paused: boolean;
}

const FALLBACK_TITLE = "Menú del día";
const FALLBACK_TEXT = "Pronto vas a ver acá las novedades de la cocina.";

/** Bloque superior del portal: un destacado o, si el admin eligió varios, un carrusel horizontal. */
export function FeaturedHero({ label, featured, firstName, paused }: Props) {
  if (featured.length > 1) {
    return (
      <section aria-label={label} className="pt-6 pb-8">
        <div className="px-5 fade-up">
          {firstName && <p className="text-sm font-bold text-gray-500 mb-2">Hola, {firstName}</p>}
          <span className="badge-orange gb-badge text-2xs font-black tracking-widest uppercase px-3 py-1.5 rounded-full inline-block">
            {label}
          </span>
        </div>
        <CarouselRow className="mt-4 flex gap-3 overflow-x-auto snap-x snap-mandatory pb-3 px-5" arrowsClassName="px-5 -mb-1">
          {featured.map((product, index) => (
            <li key={product.id} className="snap-start shrink-0 w-[85%] sm:w-[48%] neumorphic rounded-2xl overflow-hidden flex flex-col">
              {product.image_url && (
                <div className="relative h-44 neumorphic-inset">
                  <Image alt={product.name} fill sizes="(min-width: 640px) 380px, 85vw" className="object-cover" src={product.image_url} priority={index === 0} />
                </div>
              )}
              <div className="p-5 flex flex-col gap-3 flex-1">
                <h2 className="font-headline text-xl font-bold uppercase text-gray-800 leading-tight">{product.name}</h2>
                {product.description && <p className="text-gray-500 text-sm leading-relaxed">{product.description}</p>}
                <div className="mt-auto">
                  <AddToCartButton variant="hero" product={product} options={product.options} disabled={paused} />
                </div>
              </div>
            </li>
          ))}
        </CarouselRow>
      </section>
    );
  }

  const product = featured[0];
  return (
    <section className="relative flex items-center pt-6 pb-10 px-5 min-h-[260px] sm:min-h-[300px] overflow-visible">
      <div aria-hidden className="pointer-events-none absolute right-0 top-0 w-64 h-64 rounded-full bg-brand-orange/5 blur-3xl" />

      <div className="z-10 max-w-xs fade-up">
        {firstName && <p className="text-sm font-bold text-gray-500 mb-2">Hola, {firstName}</p>}
        <span className="badge-orange gb-badge text-2xs font-black tracking-widest uppercase px-3 py-1.5 rounded-full mb-3 inline-block">
          {label}
        </span>
        <h2 className={`font-headline text-3xl sm:text-4xl font-bold uppercase text-gray-800 leading-tight mb-3 break-words ${product?.image_url ? "max-w-[calc(100%-128px)] sm:max-w-none" : ""}`}>
          {product?.name ?? FALLBACK_TITLE}
        </h2>
        <p className={`text-gray-500 text-sm mb-5 leading-relaxed ${product?.image_url ? "max-w-[min(240px,calc(100%-128px))] sm:max-w-[240px]" : "max-w-[240px]"}`}>
          {product?.description ?? FALLBACK_TEXT}
        </p>
        {product && <AddToCartButton variant="hero" product={product} options={product.options} disabled={paused} />}
      </div>

      {product?.image_url && (
        <div className="absolute right-2 top-1/2 -translate-y-1/2 w-[120px] h-[120px] sm:w-[200px] sm:h-[200px] md:w-[260px] md:h-[260px] float-slow">
          <div className="w-full h-full rounded-full overflow-hidden neumorphic border-2 border-white/60 relative">
            <Image alt={product.name} fill sizes="260px" className="object-cover rounded-full" src={product.image_url} priority />
          </div>
        </div>
      )}
    </section>
  );
}
