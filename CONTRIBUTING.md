# Contributing

Thanks for helping! Issues and pull requests are welcome in English or Indonesian. / Issue dan pull request boleh dalam bahasa Inggris atau Indonesia.

## Development

```bash
npm install
cp .env.example .env      # fill in DB_*
npm start
```

Run the tests before opening a pull request. The integration test **drops every table** in `TEST_DB_NAME`, so point it at an empty database made for this purpose:

```bash
DB_USER=sendwa DB_PASS=secret TEST_DB_NAME=sendwa_test npm test
```

Without `TEST_DB_NAME`, only the unit tests run.

## Conventions

- **Text:** Indonesian text in the source is the translation key. Add the English version to `src/i18n/` (`en_app` dashboard, `en_js` browser scripts, `en_msgs` server messages, `en_docs` API docs, `en` login and setup).
- **Database:** real columns rather than JSON blobs, UUID ids. For a schema change, update `database/schema.sql` **and** append a step to `MIGRATIONS` in `src/migrate.js`. The step must be safe when the column already exists.
- **UI:** use `UI.modal`, `UI.confirm` and `UI.toast`, never `alert`, `confirm` or `prompt`.
- **Outgoing requests:** any URL that a user can set goes through `src/utils/safeUrl.js`.
- Keep one topic per pull request.

## Licensing of contributions

SendWA is licensed under AGPL-3.0, and PT Arimbi Technology Indonesia also runs a hosted version from the same code. By submitting a contribution you confirm that you have the right to do so, you license it under AGPL-3.0, and you grant PT Arimbi Technology Indonesia a perpetual, worldwide, non-exclusive, royalty-free right to use and relicense it, including in the hosted version. You keep your copyright.
