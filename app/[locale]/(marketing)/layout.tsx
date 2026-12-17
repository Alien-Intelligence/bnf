// app/[locale]/(marketing)/layout.tsx
// The public pages' frame: header, content, footer. It sits outside the
// (workspace) group, so no TanStack Query / toast / thinking providers are
// mounted or shipped to anonymous visitors.

import { LayoutMarketingFooter } from "@/components/layouts/marketing/footer"
import { LayoutMarketingHeader } from "@/components/layouts/marketing/header"

export default function MarketingLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <>
      <LayoutMarketingHeader />
      <main className="flex-1">{children}</main>
      <LayoutMarketingFooter />
    </>
  )
}
