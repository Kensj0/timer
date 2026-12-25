# Dalvolt Timer

En stoppur-app för mobil och dator med GPS. Den synkar åt båda hållen med Timer i Order & Offert.

- **Appen** (`public/`) är en webbapp som du kan lägga på hemskärmen. Den tar GPS-position vid Start och Stopp. Mapbox gör om positionen till en adress och räknar ut rutt, km och karta. Appen fungerar utan nät och synkar när nätet kommer tillbaka.
- **Servern** (`src/worker.js`) är en Cloudflare Worker med en D1-databas. Alla anrop till `/api/` kräver nyckeln `APP_KEY`.
- **Order & Offert** läser och skriver i samma databas via Cloudflare-kopplingen i Claude. Du slår på det under Admin → Timer → Synk med Timer-appen.

Om samma logg ändras på två ställen gäller den senaste ändringen.

## Första gången

Du behöver Node.js och ett Cloudflare-konto där dalvolt.se ligger.

```
cd dalvolt-timer
npm install
npx wrangler login
npx wrangler d1 create dalvolt-timer
```

Kopiera `database_id` från svaret och klistra in det i `wrangler.toml`, där det står `FYLL_I_DATABASE_ID`. Fortsätt sedan:

```
npx wrangler d1 migrations apply dalvolt-timer --remote
npx wrangler secret put APP_KEY
npx wrangler secret put MAPBOX_TOKEN
npx wrangler deploy
```

- **APP_KEY:** hitta på en lång, slumpad nyckel och spara den i din lösenordshanterare. Du skriver in den i appen en gång per enhet.
- **MAPBOX_TOKEN:** din publika Mapbox-nyckel (börjar med `pk.`). Gör helst en egen nyckel som är begränsad till `https://timer.dalvolt.se` på account.mapbox.com.

Om dalvolt.se inte ligger på Cloudflare: ta bort raderna med `routes` i `wrangler.toml`. Appen hamnar då på en `workers.dev`-adress som `deploy` skriver ut.

## Uppdatera

```
cd dalvolt-timer
git pull
npx wrangler deploy
```

Har det kommit en ny fil i `migrations/` kör du också:

```
npx wrangler d1 migrations apply dalvolt-timer --remote
```

## Testa lokalt

```
cd dalvolt-timer
printf 'APP_KEY=test\nMAPBOX_TOKEN=pk....\n' > .dev.vars
npx wrangler d1 migrations apply dalvolt-timer --local
npx wrangler dev
```

GPS fungerar bara på `https` eller `localhost`.
