# Travailler sur la presse

La presse numérisée demande une démarche à part : un titre de journal couvre des décennies de numéros, et les numéros sont ce qui porte le texte. Cette page explique comment constituer un corpus de **numéros** plutôt que de **titres**.

## Deux niveaux : le titre et le numéro

- Un **titre de périodique** (la collection) est une seule notice pour toute la carrière du journal. Son identifiant commence par `cb`.
- Un **numéro** est un fascicule daté, avec son texte numérisé. Son identifiant commence par `bpt6k`.

Une recherche Gallica ordinaire regroupe les numéros d'un même titre en une seule notice de collection. Si vous ajoutiez ces résultats au corpus, vous y mettriez des titres, pas les numéros qui contiennent vos mots. Le tampon distingue les deux : « Numéro de périodique » et « Titre de périodique (collection) ».

## Deux chemins pour obtenir des numéros

1. **Une recherche qui renvoie les numéros eux-mêmes.** Demandez à l'assistant de chercher des fascicules en désactivant le regroupement par titre : les résultats sont alors des numéros individuels, avec leur date et leur titre, prêts à être filtrés. C'est le chemin à préférer quand vos mots-clés, un titre et une période suffisent à délimiter le corpus.
2. **L'énumération des numéros d'un titre.** L'assistant liste d'abord les années numérisées d'un titre à partir de son identifiant de collection (`cb…`), puis les numéros d'une année choisie. C'est l'outil de « tous les numéros de 1889 de ce journal ». Un quotidien compte plusieurs centaines de numéros par an : la liste est parcourue par pages. Les métadonnées de ces numéros se complètent en arrière-plan ; tant qu'elles ne sont pas résolues, les filtres ne s'appliquent pas à eux.

## Une démarche type

1. Identifiez le titre (ou les titres) qui vous intéressent : cherchez le **titre**, pas le sujet, dans la source Gallica ou dans le catalogue.
2. Bornez par titre et par date plutôt que d'allonger les mots-clés.
3. Déposez les numéros dans le tampon et **caractérisez-les** : combien, quelles années, quels titres. Écartez ce qui ne correspond pas.
4. **Estimez le volume avant d'ajouter.** Une année d'un quotidien, ce sont des centaines de numéros de plusieurs pages chacun, et chaque page indexée compte dans votre [quota de pages](/docs/quotas-and-plans). Mieux vaut resserrer la période ou le titre que d'ingérer une collection entière « au cas où ».
5. Ajoutez au corpus, puis [ingérez](/docs/three-steps). Rédigez ensuite vos [synthèses sourcées](/docs/synthese-sourcee).

## Points de vigilance

- **L'OCR de la presse est inégal.** Les folios mal reconnus sont signalés, et les notes qui les citent portent un avertissement.
- **Un titre trouvé n'est pas un document trouvé.** Ne tirez pas de conclusion d'une collection qui « contient » vos mots quelque part dans des décennies de numéros ; descendez au numéro.
- **Une requête à plusieurs mots renvoie du bruit sur Gallica.** Les mots peuvent se trouver à des pages d'écart. Utilisez les champs (titre, date, type de document) et, si besoin, une requête de proximité.
