# Working with the press

Digitised newspapers call for a different approach: one title covers decades of issues, and the issues are what carry the text. This page explains how to build a corpus of **issues** rather than **titles**.

## Two levels: the title and the issue

- A **periodical title** (the collection) is a single record for the whole life of the newspaper. Its identifier starts with `cb`.
- An **issue** is a dated number with its digitised text. Its identifier starts with `bpt6k`.

An ordinary Gallica search groups the issues of a title into a single collection record. If you added those results to the corpus, you would be adding titles, not the issues that contain your words. The buffer tells the two apart: "Numéro de périodique" (periodical issue) and "Titre de périodique (collection)".

## Two ways to get issues

1. **A search that returns the issues themselves.** Ask the assistant to search for periodical issues with grouping by title switched off: the results are then individual issues, with their date and title, ready to be filtered. This is the path to prefer when your keywords, a title and a period are enough to delimit the corpus.
2. **Listing the issues of a title.** The assistant first lists the digitised years of a title from its collection identifier (`cb…`), then the issues of a chosen year. This is the tool for "every issue of 1889 of this newspaper". A daily has several hundred issues a year, so the list is read page by page. The metadata of those issues completes in the background; until it is resolved, filters do not apply to them.

## A typical approach

1. Identify the title (or titles) you care about: search for the **title**, not the subject, in Gallica or in the catalogue.
2. Narrow by title and date rather than lengthening the keywords.
3. Drop the issues into the buffer and **characterise them**: how many, which years, which titles. Discard what does not fit.
4. **Estimate the volume before adding.** One year of a daily is hundreds of issues of several pages each, and every indexed page counts toward your [page quota](/docs/quotas-and-plans). It is better to tighten the period or the title than to ingest a whole collection "just in case".
5. Add to the corpus, then [ingest](/docs/three-steps). Then write your [sourced syntheses](/docs/synthese-sourcee).

## Points of caution

- **Newspaper OCR is uneven.** Poorly recognised folios are flagged, and notes citing them carry a warning.
- **A title found is not a document found.** Do not draw conclusions from a collection that "contains" your words somewhere in decades of issues; go down to the issue.
- **A multi-word query returns noise on Gallica.** The words may sit pages apart. Use the fields (title, date, document type) and, if needed, a proximity query.
