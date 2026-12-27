# Security

**Report vulnerabilities privately** through this repository's *Security → Report a vulnerability* tab. Please do not open a public issue. / Laporkan celah keamanan lewat tab *Security → Report a vulnerability*, jangan lewat issue publik.

Only the latest release receives security fixes.

## Running it safely

- Serve the app over HTTPS and set `APP_URL` to the `https://` address, so that session cookies are marked secure.
- Keep `TRUST_PROXY` equal to the number of reverse proxies in front of the app. If the port is exposed directly, set it to `0`; otherwise clients can fake their IP address and evade login rate limits.
- Turn on two-step verification in **Settings**.
- Back up the database **and** the `data/` folder. `data/session.secret` encrypts stored AI keys, Google tokens and 2FA secrets. Without it they cannot be recovered.
- The table `wa_auth_state` holds live WhatsApp session keys. Anyone with a copy of the database can act as your linked numbers, so protect backups accordingly.
- Uploaded and received media are served from `/uploads/` without a login, under unguessable file names. WhatsApp and webhook receivers need this. Do not send files that must never be reachable by link.
- Never set `ALLOW_PRIVATE_URLS=1` on a public server. It disables the SSRF protection for webhooks and media.
- AI provider base URLs are not restricted, so the admin can use a local model such as Ollama.
