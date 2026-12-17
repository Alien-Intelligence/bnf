# Quotas and plans

Use of the application is governed along two independent axes, both attached to your **organisation**.

## Two axes

- **The plan**: *trial*, *pilot* or *paid*. It sets the quotas and the billing.
- **The features**: options switched on organisation by organisation (tools reserved for some organisations, extras). They do not depend on the plan: an organisation can have a paid plan with or without extra options.

Quota values are configuration and may change; this page gives no figures. Check your organisation for the values currently in force.

## What is counted

- **Indexed pages**: the number of pages **held in the index**. It is a stock, not a monthly flow. Removing documents and running another ingestion takes them out of the index. On the paid plan, a volume of pages is included in total; beyond it, the extra pages are billed pro rata for the days they are held.
- **Tokens**: everything the models read and write, inputs and outputs alike, including sub-agent work, the generation of conversation titles and the summarising of context.

## Quotas are per organisation

Everyone in an organisation draws on the same quota. In a shared project, usage is counted against **the project's organisation**, whoever acts, including someone who belongs to another organisation (see [sharing](/docs/sharing)).

## When the limit is reached

- **The current turn finishes**, then no new conversation turn starts.
- **An ingestion stops between batches**: what is already indexed remains searchable.

## When a trial ends

A trial lasts one month. When it ends, the organisation becomes **read-only for 30 days**: you can consult and export your notes, but no longer start new work. After that period, **the index is deleted**; projects and notes are kept. If the organisation moves to the paid plan, the counters start again from zero.

## Where to follow your consumption

In your organisation settings, under "Usage". The organisation's administrators also enter the billing details there (legal name, address, VAT number, billing email).
