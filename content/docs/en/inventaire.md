# Building an inventory

An **inventory** answers the question "what do the collections hold on this subject?": finding and describing every document that concerns a person, a work, a place, a period or a kind of document. It is done in the "Constituer" step; ingestion is only needed if you then want to read those documents.

## The approach

1. **Pick the right source.** The catalogue can tell you what exists (including what is not digitised); Gallica can search inside the text of what is. For a broad inventory, query both.
2. **Multiply the entry points.** A person is searched as an author, not only in the text; a work by its title; a kind of document (directories, exhibition catalogues, dictionaries…) by its genre. Also ask for variants of a name, a spelling or a company name.
3. **Let everything go through the buffer.** Each search drops its results there with their metadata. Anything that did not pass through it cannot be sorted afterwards.
4. **Characterise before sorting.** Ask for the buffer's statistics: breakdown by type, language, source and period, and cross-tabulations (period × type, for example). It is the fastest way to see what you actually gathered.
5. **Sort in bulk, after a preview.** "Drop the English-language documents", "keep 1880–1900": the assistant says how many documents are concerned before acting.
6. **Validate** by adding the buffer to the corpus, then **export** the list as CSV: that is the deliverable of the inventory.

## Reading the numbers carefully

- **Zero results is not proof of absence.** It means "no record carries these terms in this index". Before concluding, try the single distinctive term, the other source, a field (author or title) instead of free text, and a variant of the name. Phrase your conclusions as a search finding ("nothing found under this term in the catalogue"), never as a fact ("the BnF has nothing").
- **The figures come from the tools.** Announced totals are read from each search result. If you see two different figures for the same set, ask the assistant to re-read the state of the buffer or of the corpus.
- **Catalogue records and digitised documents are not the same thing.** A record may be replaced by its digitised version when it is added, which lowers the total while duplicates are merged: read the total after validation.
- **Metadata for documents added by ARK arrives in the background.** Until it is resolved, filters do not apply to those documents.
- **An inventory is not proof of exhaustiveness.** The assistant shows the query it ran: read it, because it is what defines what your inventory covers.

## What next

If you then want to read and cite these documents, move on to [ingestion](/docs/three-steps), then to the [sourced synthesis](/docs/synthese-sourcee). For newspapers, read [the dedicated page](/docs/press) first.
