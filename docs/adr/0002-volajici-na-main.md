# ADR-0002: Volající repa berou recept z větve main

Stav: přijat
Datum: 2026-12-12

## Kontext

Repa volala recept v pevné verzi: plný SHA commitu s komentářem `# vX.Y.Z`. Každá změna receptu tak potřebovala PR v každém volajícím repu, a protože jde o změnu workflow, i schválení vlastníka v každém z nich. Recept se mění často a volající repa zůstávala na různých verzích: Guard a CI na 1.6.0, Review na 1.7.1.

Možnosti:

- Pevný SHA jako dosud. Volající repo se nezmění, dokud o tom samo nerozhodne; cena je správa verzí napříč repy.
- Tag verze (`@v1`). Verze se posouvá přesunem tagu, tedy mimo PR a mimo kontroly.
- Větev `main`. Jedno místo kontroly, žádná správa verzí.

## Rozhodnutí

Volající repa odkazují na všechny workflows receptu jako `@main`, bez SHA a bez komentáře verze. Vlastník 12. 12. 2026 rozhodl, že verze receptu napříč repy spravovat nechce a že kontrola změn receptu má být na jednom místě, v tomto repu.

Proto každá změna v tomto repu potřebuje schválení vlastníka: `.github/protected-files.json` uvádí pod `approval` všechny cesty a workflow `guard.yml` pouští na PR receptu jeho vlastní kontrolu `Guard / Protected files`. PR se slučuje jen se štítkem `human-approved` a se zeleným `Self-check`. `guard.yml` volá kontrolu jako `Tempo-Ventures/ci-recipe/.github/workflows/protected-files.yml@main`, stejně jako volající repa: PR receptu vždy posuzuje verze kontroly z `main`, ne verze, kterou PR sám přináší.

Volající repo má výjimku pro audit zizmor `unpinned-uses` jen pro reusable workflows receptu, které volá, vyjmenované cestou; ostatní akce a workflows zůstávají připnuté na hash.

Tagy `vX.Y.Z` zůstávají jako značky v historii a v `CHANGELOG.md`. Verzi, kterou repa používají, neurčují.

## Důsledky

- Větev `main` tohoto repa je jediné místo kontroly. Každý merge je okamžitě účinný ve všech volajících repech, bez PR a bez schválení v nich.
- Chybný merge rozbije CI, Guard a Review ve všech repech najednou. Oprava je revert nebo další PR tady; volající repo se může dočasně vrátit na SHA.
- Kdo může zapsat do `main` tohoto repa, mění kontroly všech repů, včetně kontroly Review, která běží se secretem `ANTHROPIC_API_KEY` a s právem zápisu do PR a issues. Guard je kontrola na PR; přímý push do `main` nezastaví. Tomu brání jen ochrana větve nebo omezení práva zápisu do repa.
- Soubor `guard.yml` (i `protected-files.yml` ve volajícím repu) se na události `pull_request` bere z PR. PR, který ho změní, mění i to, jak se kontrola volá; taková změna je vidět v diffu a kryje ji jen schválení vlastníka.
- Běh workflow ve volajícím repu vezme recept ve stavu `main` v okamžiku spuštění. Opakovaný běh téhož commitu může po změně receptu dopadnout jinak.
- Převzetí výsledku z PR (`reuse-pr-result`) porovnává strom volajícího repa, ne verzi receptu: výsledek běhu PR se starším receptem se na push do `main` převezme.
- Změna vstupů, oprávnění nebo názvů kontrol receptu musí být zpětně slučitelná, nebo musí volající repa dostat úpravu dřív, než se změna sloučí.
- Kopie kontroly v runneru AIQ (`src/vendor/ci-recipe/`) se dál obnovuje přes PR v `ai-queue-runner`.
