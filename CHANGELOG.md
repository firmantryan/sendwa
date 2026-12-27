# Changelog

## 1.1.1

- Fixed: `ALLOW_PRIVATE_URLS=1` did not apply to webhook addresses, so n8n on `localhost` or the same private network could not receive messages.

## 1.1.0

Bot canvas

- New boxes: Ask (validates text, number, phone, email, date, or file and stores the answer), Opening hours with holidays, Delay, Set data, Label, Random split, Save data with a ticket number, Check ticket, End, and Note.
- Messages can send video, documents, and audio, continue without waiting for a reply, store the customer's choice, and follow up when there is no reply.
- IF and Switch can check labels and stored customer data. Webhooks receive that data and can return `vars` to store.
- Editor: box palette, undo/redo, multi-select, copy/paste between bots, tidy up, minimap, search, 7 templates, version history (last 20 saves, in `data/bot-versions/`), and visits per box.
- Simulator: shows stored data and the path taken, can start from any box, and can simulate a photo or no reply.

Contacts and submissions

- **Contacts** page with labels, customer data, notes, CSV import and export. Existing chats are added automatically.
- **Submissions** page for data saved by the bot, with status, notes, customer notification, and CSV export.
- Broadcasts can target labels and use `{{nama}}` and other customer data.
- Unsubscribe words. **On by default:** a customer who replies exactly `STOP` (plus `UNSUBSCRIBE` or `BERHENTI`, depending on `DEFAULT_LANG`) gets a confirmation and no longer receives broadcasts. Change or turn this off under Contacts → Unsubscribing.

Changed

- `{{name}}` placeholders with no value are now sent as empty text instead of the raw placeholder.
- A delayed bot message no longer holds up other messages in the queue.

The database is upgraded automatically at startup. Back it up first.

## 1.0.1

- Security: files sent by WhatsApp contacts with script-capable extensions such as `.xhtml` or `.shtml` could run in the dashboard's domain when opened. Unknown file types are now stored as `.bin` and always downloaded.
- Cleaned up leftover example texts and styles.

## 1.0.0

First open-source release.

- Multiple WhatsApp numbers, linked by QR or pairing code
- Text, media, voice notes, location, buttons, lists, polls, reactions, forwarding, groups and communities
- Sending queue with random delays, per-number flood limits, and a priority lane for OTP messages
- REST API, signed webhooks, built-in API documentation, n8n node
- Visual bot builder with IF, Switch, webhook, AI and human hand-over steps, a simulator, and JSON import/export
- AI replies and an AI flow assistant with your own keys, model failover and logs (OpenAI, Gemini, Claude, or any OpenAI-compatible API)
- Google Sheets as a data source for AI answers
- Team inbox with support-agent accounts, broadcasts, auto replies
- English and Indonesian interface, two-step verification
