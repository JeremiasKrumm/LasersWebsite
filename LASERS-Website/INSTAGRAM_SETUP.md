# Instagram Story Setup (LASERS Website)

## 1. Dependencies installieren

```bash
npm install
```

## 2. `.env` anlegen

`.env.example` nach `.env` kopieren und Werte eintragen:

```env
PORT=3000
IG_USERNAME=lasers_wuerzburg
IG_PROFILE_URL=https://www.instagram.com/lasers_wuerzburg/
IG_USER_ID=DEINE_IG_USER_ID
IG_ACCESS_TOKEN=DEIN_LONG_LIVED_ACCESS_TOKEN
```

## 3. Meta/Instagram API freischalten

1. Meta Developer App erstellen.
2. Produkt `Instagram Graph API` aktivieren.
3. Instagram Business/Creator Account mit Facebook-Seite verbinden.
4. Token mit passenden Rechten erzeugen.
5. `IG_USER_ID` und `IG_ACCESS_TOKEN` in `.env` eintragen.

## 4. Server starten

```bash
npm start
```

Dann im Browser:

- `http://localhost:3000`

## Hinweise

- Stories laufen nach 24h ab. Wenn keine Story aktiv ist, zeigt die Website automatisch den letzten Feed-Inhalt oder den Profil-Link.
- Token niemals ins Frontend schreiben. Er bleibt nur in `.env` auf dem Server.
