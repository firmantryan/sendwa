# SendWA

**Self-hosted WhatsApp chatbot builder and gateway.** Link your numbers with a QR code, draw a bot on a canvas, let AI answer from your own data, and send messages through a REST API.

[Bahasa Indonesia](README.id.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

![Bot builder](docs/img/bot.png)

> [!WARNING]
> SendWA connects through [Baileys](https://github.com/WhiskeySockets/Baileys), an **unofficial** WhatsApp Web library. It is not affiliated with or endorsed by WhatsApp or Meta. WhatsApp may restrict or ban numbers that use it, especially for bulk or unsolicited messages. Do not use it to send spam, and do not link a number you cannot afford to lose. If you need guarantees, use the official WhatsApp Business Platform.

## Features

- **Bot builder:** 18 box types on a canvas: messages, questions that check and store the answer, opening hours, IF and Switch branches, delays, labels, A/B splits, tickets, webhooks, AI, and hand-over to a human. Start from a template, test in the simulator, see visits per box, and restore earlier versions.
- **Contacts and submissions:** customer data, labels, and unsubscribe words are kept per contact. Orders, bookings, and complaints collected by the bot get a ticket number that customers can check.
- **AI with your own keys:** OpenAI, Gemini, Claude, or any OpenAI-compatible API, including a local model. If one model fails, the next one answers. Answers can use live prices or stock from Google Sheets.
- **AI flow assistant:** describe a change in chat and review the proposed flow before saving.
- **Team inbox:** support agents take over from the bot, and the bot pauses while a person is replying.
- **REST API and webhooks:** text, media, buttons, lists, polls, groups, delivery and read status. Interactive docs are at `/docs`, and there is an [n8n node](https://www.npmjs.com/package/n8n-nodes-sendwa).
- **Gentler sending:** queue with random delays, per-number limits, typing indicators, and a priority lane for OTP codes.
- **Multiple numbers, broadcasts to labels, auto replies, two-step login, English and Indonesian.**

Buttons and lists rely on unofficial WhatsApp features and may stop working or not show on every phone.

## Quick start with Docker

You need Docker with Compose.

```bash
git clone https://github.com/firmantrianhidayat-gif/sendwa.git
cd sendwa
cp .env.example .env
# edit .env: set DB_PASS to a long random password
docker compose up -d --build
docker compose logs app      # shows the setup code
```

Open <http://localhost:3000>, enter the setup code, and create the admin account. Then go to **Device**, add a device, and scan the QR code with WhatsApp → Linked devices.

On a server, set `APP_URL` to your `https://` address and put a reverse proxy in front of port 3000. It must forward WebSocket upgrades:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 25m;
}
```

## Install without Docker

Requires Node.js 20 or newer and MySQL 8 or MariaDB 10.6+.

1. Create an empty database and a user for it.
2. `cp .env.example .env` and fill in `DB_*` and `APP_URL`.
3. `npm ci --omit=dev`
4. `npm start`. Tables are created automatically, and the setup code is printed and saved to `data/setup-code.txt`.

Using aaPanel? See the [step-by-step guide (Indonesian)](docs/install-aapanel.id.md).

## Send your first message

Create a key under **Developer**, copy the device ID, then:

```bash
curl -X POST http://localhost:3000/api/v1/messages \
  -H "X-API-Key: YOUR_KEY" -H "Content-Type: application/json" \
  -d '{"device_id":"DEVICE_ID","to":"6281234567890","text":"Hello from SendWA"}'
```

## Configuration

Every option is documented in [.env.example](.env.example). Outside Indonesia, set `COUNTRY_CODE`, which is used for local numbers starting with 0, and `UTC_OFFSET` before you start sending. The offset is fixed and does not follow daylight saving time.

## Maintenance

- **Back up** the database, the `data/` folder and `public/uploads/`. Losing `data/session.secret` makes stored AI keys unreadable.
- **Update:** back up, then `git pull && docker compose up -d --build`. Without Docker: `git pull && npm ci --omit=dev`, then restart. Migrations run at startup.
- **Forgot the password:** `docker compose exec app node scripts/reset-password.js you@example.com`. Add `--reset-2fa` if you also lost the authenticator.
- Run a **single** instance per database. WhatsApp sessions live in the process.

## Hosted version

Prefer not to run a server? [sendwa.biz.id](https://sendwa.biz.id) is the hosted service by the same developer.

## License

Copyright (C) 2026 PT Arimbi Technology Indonesia. Licensed under the [GNU AGPL-3.0](LICENSE), version 3 only. If you run a modified version for others over a network, you must offer them its source code; set `SOURCE_URL` to where it lives.

Icons by [Lucide](https://lucide.dev) (ISC). WhatsApp is a trademark of its owner and is used here only to describe compatibility.
