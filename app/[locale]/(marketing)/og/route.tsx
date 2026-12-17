// app/[locale]/(marketing)/og/route.tsx
// The landing's social card, rendered per locale. A route handler rather than
// the opengraph-image file convention so the URL is stable and follows the
// app's locale prefixing (`/og`, `/en/og`): the convention's URL carried an
// explicit `/fr/` that is then redirected. Dark palette and product title; the
// text comes from the same `landing.og` messages as the page.

import { ImageResponse } from "next/og"
import { getTranslations } from "next-intl/server"
import { OG_IMAGE_SIZE } from "@/lib/constants"
import { routing } from "@/i18n/routing"

const size = OG_IMAGE_SIZE

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ locale: string }> },
) {
  const { locale } = await params
  if (!routing.locales.some((l) => l === locale)) throw new Error(`Unsupported locale "${locale}"`)
  const t = await getTranslations({ locale, namespace: "landing.og" })

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 72,
          background: "#0b0b0f",
          color: "#f4f4f5",
        }}
      >
        <div style={{ fontSize: 28, letterSpacing: 6, textTransform: "uppercase", color: "#a1a1aa" }}>
          {t("eyebrow")}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <div style={{ fontSize: 72, fontWeight: 700, lineHeight: 1.1 }}>{t("title")}</div>
          <div style={{ fontSize: 32, color: "#a1a1aa" }}>{t("tagline")}</div>
        </div>
      </div>
    ),
    { ...size },
  )
}
