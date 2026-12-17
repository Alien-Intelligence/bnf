// app/[locale]/(marketing)/opengraph-image.tsx
// The landing's social card, rendered per locale at build/first request. Uses
// the app's dark palette and the product title; text comes from the same
// `landing.og` messages as the page, so both languages stay in step.

import { ImageResponse } from "next/og"
import { getTranslations } from "next-intl/server"
import { OG_IMAGE_SIZE } from "@/lib/constants"
import { routing } from "@/i18n/routing"

export const size = OG_IMAGE_SIZE
export const contentType = "image/png"
// Language-neutral: the brand line, identical in both locales.
export const alt = "Alien Intelligence × BnF"

export default async function OpengraphImage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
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
