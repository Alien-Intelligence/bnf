# Writing a sourced synthesis

A **sourced synthesis** answers a historical question from the documents of your corpus, with every claim tied to a specific page. It is done in the "Research" step, on a corpus that has already been [ingested](/docs/three-steps).

## The approach

1. **Ask one question at a time.** A precise question ("how does the press present this event in 1889?") yields better passages than a broad subject. For a broad subject, chain several questions: each one will enrich the same note.
2. **Let the assistant search and read.** It combines search by meaning with search by keywords, then reads the text around promising passages. It answers only from what it read in your corpus; if it finds almost nothing, it tells you the corpus probably does not cover that point rather than filling the gap with general knowledge.
3. **Ask for a note.** It is written in the notebook: title, headings, lists, quotations. To enrich it, ask for an addition: the assistant appends the new passage at the end instead of rewriting everything. Notes can link to one another, for instance an overview note pointing to detail notes.
4. **Check.** Click each reference: the source is shown in the application, with its folio; a link in the panel opens the document on Gallica.

## What the application guarantees, and what it does not

- Every reference has the form *ARK + folio*. The folio comes from the retrieved passage and is never guessed; without a reliable folio, the source is cited in prose.
- **Whatever is between quotation marks is meant to be copied verbatim**, with its own reference. A paraphrase carries no quotation marks, and neither does a translation. When a note is written, an automatic check compares the quotations with the text of the cited folio; when it finds a discrepancy (quotation absent from the folio, excessive cut, unmarked correction), the assistant fixes the note or turns the quotation into a paraphrase.
- A cut inside a quotation is written `[…]` and never joins two paragraphs or two folios. An OCR word corrected by the assistant is marked in brackets.
- When a folio is poorly recognised by OCR, the note citing it carries a BnF warning, and the assistant quotes without correcting. For those passages, the original page is authoritative.
- The automatic check is not a historical proofreading: **it is up to you to judge a source's relevance and to verify the decisive passages**.

## Good practice

- Tell the assistant your angle (period, point of view, kind of sources): it records it in the project memory and picks it up again in the next session.
- For a voluminous collection, let it delegate the search to a sub-agent: its summary then feeds the note.
- Reread the notes before circulating them. The notebook exports as Markdown, in one block.
- If the assistant answers that the corpus holds nothing on a point, go back to "Build" to extend the corpus, then run another ingestion: only the additions are processed.
