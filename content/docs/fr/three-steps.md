# Les trois étapes : Constituer, Ingérer, Rechercher

## 1. Constituer le corpus

Vous décrivez votre sujet, la période, les sources souhaitées ; l'assistant interroge la BnF et prépare la liste des documents. L'écran est coupé en deux : la conversation à gauche, l'état de votre corpus à droite.

### Le tampon

Chaque recherche de l'assistant dépose ses résultats dans le **tampon de recherche** : une zone de préparation qui est visible, persistante, et distincte du corpus. Les résultats y arrivent avec leurs métadonnées (titre, auteur, date, type, source), ce qui permet de les trier ensuite : « garde seulement la presse », « écarte les documents après 1950 ».

- Le tampon n'est **pas** le corpus. Vider le tampon ne touche pas au corpus.
- **Ajouter au corpus** valide les candidats du tampon et crée une nouvelle version du corpus.
- Un retrait en bloc (par langue, par période, par type…) est d'abord **prévisualisé** : l'assistant vous donne le nombre de documents concernés avant de les retirer.

### Comprendre le corpus

Le panneau de droite affiche le nombre de documents, leur répartition par type, langue, source et période, et la liste complète. Les filtres affinent ces compteurs. Le corpus s'exporte en CSV.

### Deux sources de recherche

- le **catalogue** de la BnF : des notices bibliographiques (titre, auteur, éditeur, sujet), sans texte intégral ; une notice peut décrire un document qui n'a jamais été numérisé ;
- **Gallica** : le texte intégral des documents numérisés.

Les deux ne se rédigent pas de la même façon. Sur le catalogue, ne mettez que ce qui peut figurer sur une notice (un nom, un titre). Sur Gallica, un mot de plus dans la requête retire des résultats ; préférez un champ précis (auteur, titre, date, type de document) à une longue requête. L'assistant applique ces règles pour vous, et vous pouvez lui demander de vous montrer la requête exacte qu'il a exécutée.

## 2. Ingérer

L'ingestion rend vos documents consultables par l'assistant de recherche. Elle est **asynchrone** : une fois lancée, le traitement continue côté serveur même si vous fermez la page.

- Seuls les documents nouveaux sont traités : la première fois, tout le corpus ; ensuite, uniquement les documents ajoutés depuis la dernière ingestion. Les documents retirés de votre sélection cessent d'être consultables au traitement suivant.
- La page affiche les phases (lecture des notices, récupération des pages à la BnF, description des images, préparation du texte, indexation) et une estimation du temps restant. Les traitements de plusieurs projets se partagent la cadence que la BnF autorise : une file d'attente peut s'afficher.
- Certains documents ne sont pas ajoutés : la page affiche leur nombre et la raison (sans texte lisible, ou non numérisés à la BnF). Les documents en échec peuvent être relancés.
- Un document numérisé sans couche de texte peut être transcrit **à la demande**, après une confirmation qui affiche le coût ; l'assistant ne lance jamais cette transcription de lui-même, et un budget par projet la plafonne.
- Sans ingestion, l'étape « Rechercher » n'a rien à interroger : l'assistant vous le dit et vous renvoie vers « Ingérer ».

## 3. Rechercher

Vous posez des questions en langage naturel. L'assistant cherche dans les passages indexés (par sens, ou par mots-clés avec filtres sur le type, la langue, la source), lit le texte autour d'un passage quand il faut du contexte, puis répond en citant ses sources.

- **Citations** : chaque affirmation renvoie à l'ARK et au folio. Un clic sur la référence affiche la source dans l'application ; un lien du panneau ouvre le document sur Gallica. Sans folio sûr, l'assistant cite en prose plutôt que d'en inventer un.
- **Notes** : l'assistant rédige des notes en Markdown dans le **carnet** du projet. Une note existante s'enrichit plutôt que de se dupliquer, l'ancienne version est conservée à chaque correction, et le carnet s'exporte en Markdown.
- **Qualité de la reconnaissance de texte (OCR)** : quand un folio est mal reconnu, la note qui le cite porte automatiquement un avertissement de la BnF, et l'assistant doit citer à la lettre sans « réparer » le texte.
- **Mémoire du projet** : l'assistant consigne les constats et les pistes ; vous pouvez consulter et supprimer ces éléments depuis la mémoire du projet.

Pour une question large, l'assistant peut déléguer la collecte à un sous-agent qui travaille à part et ne rapporte qu'une synthèse courte ; vous n'avez rien à faire.

Vous pouvez aller et venir entre les étapes : constituer de nouveaux documents, relancer une ingestion (qui ne traitera que les ajouts) puis reprendre la recherche.
