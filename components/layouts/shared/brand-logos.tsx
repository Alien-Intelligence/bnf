// components/layouts/shared/brand-logos.tsx
// LayoutSharedBrandLogos — the Alien × BnF co-brand lockup shared by the
// workspace and public headers. Each logo is `shrink-0` with its intrinsic
// aspect ratio: left to flex, `h-* w-auto` images were squeezed narrower than
// their height implies and the BnF logo overlapped its neighbours.

import Image from "next/image"
import { useTranslations } from "next-intl"
import { Separator } from "@/components/ui/separator"
import { BRAND_ASSET } from "@/lib/constants"

export function LayoutSharedBrandLogos() {
  const tBrand = useTranslations("brand")

  return (
    <>
      <Image
        src={BRAND_ASSET.ALIEN_LOGO.src}
        alt={tBrand("alien")}
        width={BRAND_ASSET.ALIEN_LOGO.width}
        height={BRAND_ASSET.ALIEN_LOGO.height}
        priority
        className="h-4.5 w-auto shrink-0"
      />
      <Separator orientation="vertical" className="shrink-0 data-vertical:h-6.5 data-vertical:self-center" />
      <Image
        src={BRAND_ASSET.BNF_LOGO.src}
        alt={tBrand("bnf")}
        width={BRAND_ASSET.BNF_LOGO.width}
        height={BRAND_ASSET.BNF_LOGO.height}
        priority
        className="h-5 w-auto shrink-0"
      />
    </>
  )
}
