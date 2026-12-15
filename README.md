# Kerkmodel

Een programma in de browser om het kerkmodel te bekijken en te bewerken: de tijdlijn, de zekerheid (LOIS),
de uitleg bij onderdelen en de opgravingen.

Het staat op **https://lukevdpoel.github.io/ModelEditor/**

## Het model op de website vervangen

Iedereen die de website opent, ziet het model in `public/Kerkmodel/Kerk_Alles.glb`. Om een bewerkt model
voor iedereen zichtbaar te maken:

1. Open de website, zet **Bewerken** aan en kies **Downloaden als GLB**.
2. Geef het bestand de naam `Kerk_Alles.glb`. Die naam moet precies zo blijven.
3. Ga op GitHub naar de map `public/Kerkmodel` van deze opslagplaats en kies **Add file** en dan
   **Upload files**. Sleep het bestand erin en kies **Commit changes**.
4. Na een paar minuten staat het nieuwe model op de website. Onder **Actions** is te zien hoe ver dat is.

Via de website van GitHub kan een bestand hoogstens 25 MB zijn. Is het model groter, gebruik dan
GitHub Desktop.

Wat iemand in de browser met **Opslaan** bewaart, blijft alleen in die browser op die computer. Pas als
het model zoals hierboven is geüpload, ziet iedereen het.

## Voor wie aan het programma werkt

Nodig: [Node.js](https://nodejs.org) 22 of nieuwer.

```
npm install
npm run dev
```

Daarna staat het programma op het adres dat in het venster verschijnt. `npm run build` maakt de website
in de map `dist`.

Elke wijziging op de branch `main` wordt vanzelf gebouwd en op de website gezet
(`.github/workflows/pages.yml`). Dat werkt alleen als bij **Settings**, **Pages**, **Source** gekozen is
voor **GitHub Actions**.

Hoe het programma in elkaar zit staat in `CLAUDE.md` (in het Engels).
