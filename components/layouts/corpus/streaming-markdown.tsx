"use client"

// components/layouts/corpus/streaming-markdown.tsx
// Renders an agent message body as markdown, revealed word-by-word at a steady
// cadence so chunky model deltas read as a smooth "typewriter" stream rather
// than appearing in big jumps. This mirrors the @alien/chat-sdk client-side
// smoother (25ms / word) — the SDK does the same buffering on its event stream;
// we do it on the already-accumulated content because our transport
// (useTurnStream) appends raw deltas to message.content.
//
// Markdown is rendered with explicit, compact component overrides (the chat
// bubble is dense at 13px) — the app does not load @tailwindcss/typography, so
// `prose` classes would be no-ops here.

import { useEffect, useRef, useState } from "react"
import ReactMarkdown from "react-markdown"
import { useMarkdownPipeline } from "@/lib/markdown/use-markdown-pipeline"
import { CHAT_STREAM_REVEAL_MS } from "@/lib/constants"
import { CHAT_MD_COMPONENTS } from "./streaming-markdown-components"

interface StreamingMarkdownProps {
  /** The full content accumulated so far (grows as deltas arrive). */
  content: string
  /** True while the turn is still streaming this message. */
  streaming: boolean
}

/** Length of the next word to reveal from `rest` — a leading run of whitespace
 *  plus one non-space token (matches the chat-sdk smoother's word chunking). */
function nextChunkLength(rest: string): number {
  const m = /^\s*\S+\s?/.exec(rest)
  return m ? m[0].length : Math.min(8, rest.length)
}

export function StreamingMarkdown({ content, streaming }: StreamingMarkdownProps) {
  // Completed/historical messages render in full immediately; only a live
  // streaming message animates its reveal.
  const [revealedLen, setRevealedLen] = useState(streaming ? 0 : content.length)

  // The latest target, read by the interval without re-subscribing on each
  // delta. Updated in an effect (never during render) so the reveal ticker can
  // always see the freshest accumulated content.
  const targetRef = useRef(content)
  useEffect(() => {
    targetRef.current = content
  }, [content])

  useEffect(() => {
    if (!streaming) {
      // Snap to the final content when the turn ends (or for history).
      setRevealedLen(targetRef.current.length)
      return
    }
    const timer = setInterval(() => {
      setRevealedLen((shown) => {
        const target = targetRef.current.length
        if (shown >= target) return shown
        const rest = targetRef.current.slice(shown)
        return shown + nextChunkLength(rest)
      })
    }, CHAT_STREAM_REVEAL_MS)
    return () => clearInterval(timer)
  }, [streaming])

  const shown = streaming ? content.slice(0, revealedLen) : content
  const pipeline = useMarkdownPipeline()

  return (
    <div className="text-[13px] leading-[1.55] text-neutral-100">
      <ReactMarkdown
        {...pipeline}
        components={CHAT_MD_COMPONENTS}
      >
        {shown}
      </ReactMarkdown>
      {streaming && (
        <span className="ml-0.5 inline-block animate-pulse align-text-bottom">▌</span>
      )}
    </div>
  )
}
