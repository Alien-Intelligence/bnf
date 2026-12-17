# Rédiger une synthèse sourcée

Une **synthèse sourcée** répond à une question historique à partir des documents de votre corpus, chaque affirmation étant rattachée à une page précise. Elle se fait à l'étape « Rechercher », sur un corpus déjà [ingéré](/docs/three-steps).

## La démarche

1. **Posez une question à la fois.** Une question précise (« comment la presse présente-t-elle tel événement en 1889 ? ») donne de meilleurs passages qu'un sujet vaste. Pour un sujet large, enchaînez plusieurs questions : chacune enrichira la même note.
2. **Laissez l'assistant chercher et lire.** Il combine la recherche par sens et la recherche par mots-clés, puis lit le texte autour des passages prometteurs. Il répond uniquement à partir de ce qu'il a lu dans votre corpus ; s'il ne trouve presque rien, il vous dit que le corpus ne couvre probablement pas ce point plutôt que de combler avec des connaissances générales.
3. **Demandez une note.** Elle est rédigée dans le carnet : titre, sous-titres, listes, citations. Pour l'enrichir, demandez un complément : l'assistant ajoute le nouveau passage à la fin au lieu de tout réécrire. Les notes peuvent se renvoyer les unes aux autres, par exemple une note de synthèse qui pointe vers des notes de détail.
4. **Vérifiez.** Cliquez sur chaque référence : la source s'affiche dans l'application, avec son folio ; un lien du panneau ouvre le document sur Gallica.

## Ce que l'application garantit, et ce qu'elle ne garantit pas

- Chaque référence a la forme *ARK + folio*. Le folio vient du passage retrouvé, il n'est jamais deviné ; sans folio sûr, la source est citée en prose.
- **Ce qui est entre guillemets est censé être recopié à la lettre**, avec sa propre référence. Une paraphrase ne porte pas de guillemets, une traduction non plus. À l'écriture d'une note, un contrôle automatique compare les citations au texte du folio cité ; quand il relève un écart (citation absente du folio, coupure abusive, correction non signalée), l'assistant corrige la note ou transforme la citation en paraphrase.
- Une coupure dans une citation s'écrit `[…]` et ne relie jamais deux paragraphes ou deux folios. Un mot de l'OCR corrigé par l'assistant est signalé entre crochets.
- Quand un folio est mal reconnu par l'OCR, la note qui le cite porte un avertissement de la BnF, et l'assistant cite sans corriger. Pour ces passages, la page originale fait foi.
- Le contrôle automatique n'est pas une relecture historique : **c'est à vous de juger la pertinence d'une source et de vérifier les passages décisifs**.

## Bonnes pratiques

- Indiquez à l'assistant votre angle (période, point de vue, type de sources) : il le consigne dans la mémoire du projet et le retrouve à la session suivante.
- Pour une collecte volumineuse, laissez-le déléguer la recherche à un sous-agent : sa synthèse alimente ensuite la note.
- Relisez les notes avant de les diffuser. Le carnet s'exporte en Markdown, d'un seul bloc.
- Si l'assistant répond que le corpus ne contient rien sur un point, retournez à « Constituer » pour étendre le corpus, puis relancez une ingestion : seuls les ajouts seront traités.
