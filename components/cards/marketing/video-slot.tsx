// components/cards/marketing/video-slot.tsx
// CardMarketingVideoSlot — the landing's explainer-video region. The anchor
// (id, 16:9 box, caption) is stable: without a video it shows a poster-less
// placeholder, and once LANDING_VIDEO (lib/constants.ts) is set the same slot
// plays the file with the native <video> element and one captions track per
// locale. No third-party player, nothing loaded before the visitor presses play.

import { PlayCircle } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { Card, CardContent } from "@/components/ui/card"
import { LANDING_VIDEO_ANCHOR, type LandingVideo } from "@/lib/constants"

interface CardMarketingVideoSlotProps {
  video: LandingVideo | null
}

export function CardMarketingVideoSlot({ video }: CardMarketingVideoSlotProps) {
  const t = useTranslations("landing.video")
  const locale = useLocale()
  const languageNames = new Intl.DisplayNames([locale], { type: "language" })

  return (
    <Card id={LANDING_VIDEO_ANCHOR} className="scroll-mt-24">
      <CardContent>
        <div className="aspect-video overflow-hidden rounded-lg bg-muted/40">
          {video ? (
            <video
              controls
              preload="none"
              playsInline
              aria-label={t("ariaLabel")}
              className="size-full object-cover"
            >
              <source src={video.src} type="video/mp4" />
              {video.captions.map((caption) => (
                <track
                  key={caption.locale}
                  kind="captions"
                  src={caption.src}
                  srcLang={caption.locale}
                  label={languageNames.of(caption.locale) ?? caption.locale}
                  default={caption.locale === locale}
                />
              ))}
            </video>
          ) : (
            <div
              role="img"
              aria-label={t("placeholderTitle")}
              className="flex size-full flex-col items-center justify-center gap-3 px-6 text-center"
            >
              <PlayCircle className="size-12 text-muted-foreground/60" strokeWidth={1.25} aria-hidden />
              <p className="text-sm font-medium">{t("placeholderTitle")}</p>
              <p className="max-w-md text-sm text-muted-foreground">{t("placeholderBody")}</p>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
