// app/[locale]/(workspace)/layout.tsx
// The authenticated side of the app (projects, admin, auth pages) shares the
// client providers: TanStack Query (with the toast host) and the chat's
// thinking-box preference. The public (marketing) pages sit outside this group
// and never ship them.

import { QueryProvider } from "@/components/providers/query"
import { ThinkingProvider } from "@/components/providers/thinking"

export default function WorkspaceLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <QueryProvider>
      <ThinkingProvider>{children}</ThinkingProvider>
    </QueryProvider>
  )
}
