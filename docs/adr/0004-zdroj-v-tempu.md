# ADR-0004: Recept se edituje v Tempo-Ventures/ci-recipe, honzapav/ci-recipe je jeho veřejná kopie

Stav: přijat
Datum: 2026-12-26

## Kontext
ADR-0003 udělal zdrojem veřejný `honzapav/ci-recipe` a Tempo recept jeho zrcadlem. Recept ale sdílí a mění tým Tempa, takže obsah i práce na něm patří do repa organizace. Veřejná kopie je nutná, protože recept volají veřejná repa a GitHub veřejnému repu nedovolí volat reusable workflow ze soukromého repa; z veřejné kopie čte kontrolu chráněných souborů i runner AIQ.

Stejný vzor už používají skilly: soukromé `tempo-skills-marketplace` se po každé změně kopíruje do veřejného repa.

## Rozhodnutí
Recept se edituje jen v `Tempo-Ventures/ci-recipe`, přes PR se schválením člověka. Workflow `publish.yml` v něm po každé změně `main` a každou hodinu zkopíruje celý obsah do `honzapav/ci-recipe` a pushne ho. Obě repa mají stejný obsah; ruční změnu ve veřejné kopii přepíše další běh a každý PR do ní shodí Self-check.

Co se mezi organizacemi liší, rozhoduje obsah podle vlastníka volajícího repa (výchozí runner Ubicloud v repech Tempo-Ventures, jinde `ubuntu-latest`).

Nahrazuje ADR-0003.

## Důsledky
- Změna receptu je jeden PR do `Tempo-Ventures/ci-recipe`. Ve veřejné kopii platí po doběhnutí Publish, obvykle do pár minut.
- Tempo recept potřebuje secret `PUBLIC_RECIPE_TOKEN` s právem zápisu obsahu a workflow jen do `honzapav/ci-recipe`. Bez něj se veřejná kopie nemění a osobní repa i runner zůstanou na poslední publikované verzi.
- Token je secret repa, ne chráněného GitHub prostředí s omezením na `main`: organizace na plánu Free prostředí u soukromého repa nemá. Kdo může pushnout větev do `Tempo-Ventures/ci-recipe`, může si v ní workflow upravit a token získat; ochranu drží jen to, kdo má do repa zápis.
- Recept je veřejný; nepatří do něj tajemství, interní adresy ani názvy neveřejných systémů.
