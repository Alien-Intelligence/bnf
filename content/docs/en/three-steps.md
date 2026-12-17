# The three steps: Build, Ingest, Research

## 1. Build the corpus

You describe your subject, the period and the sources you want; the assistant queries the BnF and prepares the list of documents. The screen is split in two: the conversation on the left, the state of your corpus on the right.

### The buffer

Every search the assistant runs drops its results into the **research buffer**: a staging area that is visible, persistent, and separate from the corpus. Results arrive with their metadata (title, author, date, type, source), which is what lets you sort them afterwards: "keep only the press", "drop documents after 1950".

- The buffer is **not** the corpus. Clearing the buffer leaves the corpus untouched.
- **Add to corpus** validates the buffer's candidates and creates a new version of the corpus.
- A bulk removal (by language, period, type…) is **previewed** first: the assistant tells you how many documents it concerns before removing them.

### Understanding the corpus

The right-hand panel shows the number of documents, their breakdown by type, language, source and period, and the full list. Filters narrow those counters. The corpus can be exported as CSV.

### Two search sources

- the BnF **catalogue**: bibliographic records (title, author, publisher, subject) without full text; a record may describe a document that was never digitised;
- **Gallica**: the full text of digitised documents.

They are not queried the same way. In the catalogue, use only what can appear on a record (a name, a title). In Gallica, each extra word removes results; prefer a precise field (author, title, date, document type) to a long query. The assistant applies these rules for you, and you can ask it to show the exact query it ran.

## 2. Ingest

Ingestion makes your documents searchable by the research assistant. It is **asynchronous**: once started, processing continues on the server even if you close the page.

- Only new documents are processed: the first time, the whole corpus; afterwards, only the documents added since the last ingestion. Documents you removed from your selection stop being searchable at the next run.
- The page shows the phases (reading records, fetching pages from the BnF, describing images, preparing text, indexing) and an estimate of the remaining time. Runs from several projects share the pace the BnF allows, so a queue may be shown.
- Some documents are not added: the page shows how many and the reason (no readable text, or not digitised at the BnF). Failed documents can be retried.
- A digitised document with no text layer can be transcribed **on demand**, after a confirmation that shows the cost; the assistant never starts this transcription on its own, and a per-project budget caps it.
- Without an ingestion, the "Research" step has nothing to query: the assistant tells you so and sends you back to "Ingest".

## 3. Research

You ask questions in natural language. The assistant searches the indexed passages (by meaning, or by keywords with filters on type, language and source), reads the text around a passage when it needs context, then answers with its sources.

- **Citations**: every claim points to the ARK and the folio. A click on the reference shows the source in the application; a link in the panel opens the document on Gallica. Without a reliable folio, the assistant cites in prose rather than inventing one.
- **Notes**: the assistant writes Markdown notes in the project's **notebook**. An existing note is extended rather than duplicated, the previous version is kept at each correction, and the notebook can be exported as Markdown.
- **Text recognition (OCR) quality**: when a folio is poorly recognised, any note citing it automatically carries a BnF warning, and the assistant must quote verbatim without "repairing" the text.
- **Project memory**: the assistant records findings and leads; you can review and delete these items from the project memory.

For a broad question, the assistant may delegate the gathering to a sub-agent that works separately and brings back only a short summary; you have nothing to do.

You can move back and forth between steps: build more of the corpus, run another ingestion (which only processes the additions), then resume your research.
