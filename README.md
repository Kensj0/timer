# Dalvolt Timer

En stoppur-app för mobil och dator med GPS. Den synkar åt båda hållen med Timer i Order & Offert.

- **Appen** (`public/`) är en webbapp som du kan lägga på hemskärmen. Den tar GPS-position vid Start och Stopp. Mapbox gör om positionen till en adress och räknar ut rutt, km och karta. Appen fungerar utan nät och synkar när nätet kommer tillbaka.
- **Servern** (`src/worker.js`) är en Cloudflare Worker med en D1-databas. Alla anrop till `/api/` kräver nyckeln `APP_KEY`.
- **Order & Offert** läser och skriver i samma databas via Cloudflare-kopplingen i Claude. Du slår på det under Admin → Timer → Synk med Timer-appen.

Om samma logg ändras på två ställen gäller den senaste ändringen.

## Så är det uppsatt

- Adress: **https://timer.dalvolt.se**. Worker `dalvolt-timer` på Cloudflare-kontot där dalvolt.se ligger.
- Databas: D1 `dalvolt-timer`. Tabellerna `logs` och `kv` är skapade.
- Hemligheter på workern: `APP_KEY` (nyckeln appen loggar in med) och `MAPBOX_TOKEN`.
- Appens filer (`public/`) hämtas direkt från det här repot på GitHub. **En `git push` till `main` med ändringar i `public/` blir live inom 5 minuter**, utan deploy.

## Uppdatera servern

Bara om `src/worker.js` eller databasen ändras:

```
cd timer
git pull
npm install
npx wrangler login
npx wrangler deploy
```

Obs: `wrangler deploy` laddar också upp `public/` som filer på Cloudflare. Då serveras appen därifrån, och en `git push` räcker inte längre för att uppdatera appen. Vill du ha kvar "push = live" tar du bort `[assets]`-blocket i `wrangler.toml` innan du deployar.

Har det kommit en ny fil i `migrations/` kör du också:

```
npx wrangler d1 migrations apply dalvolt-timer --remote
```

Byta nyckel: `npx wrangler secret put APP_KEY`, och skriv sedan in den nya nyckeln i appen.

## Testa lokalt

```
cd dalvolt-timer
printf 'APP_KEY=test\nMAPBOX_TOKEN=pk....\n' > .dev.vars
npx wrangler d1 migrations apply dalvolt-timer --local
npx wrangler dev
```

GPS fungerar bara på `https` eller `localhost`.
