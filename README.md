# Atlas for WhatsApp

[Português do Brasil](README.pt-BR.md) · [MIT](LICENSE) · Bun + TypeScript + React

Atlas runs a WhatsApp assistant on your computer. Use the Portuguese dashboard to choose which chats may receive replies, manage AI providers and pause automation. This experimental project builds on [Talky](https://github.com/rocker1166/talky) by Suman Jana (upstream commit `8d0e833`).

## What Atlas adds

- Set different reply policies for each group and manage direct chats separately.
- Choose AI providers and review free-tier preferences in the control panel.
- Turn media into stickers and optionally extract text from documents locally.
- Use Guardian to supervise the process and manage backups.

## First run

Install [Bun](https://bun.sh/) (tested with 1.4.5) and Git. Run these commands in a new directory.

```sh
git clone https://github.com/samutiro00612-a11y/atlas-whatsapp.git
cd atlas-whatsapp
bun run setup
bun run config:init
bun run persona:init
```

Copy `.env.example` to `.env` and fill in only the keys you need. Run `bun start`, open [the local dashboard](http://127.0.0.1:4173) and follow the pairing instructions. Select a provider and an available model. Start with one consenting test group. Keep direct chats disabled unless needed. Stop with Ctrl+C.

**Run config:init only once.** It overwrites config.yaml. Local file sharing to groups is disabled by default. Keep the dashboard on localhost. Messages and media may reach external providers and incur charges. Protect backups, QR codes, session folders and logs. This unofficial client can put your account at risk.

## Development

With Node.js and npm installed, run `bun run vision:install` for optional local OCR and the full test suite. Then run `bun run typecheck`, `bun run ui:build` and `bun test --timeout 30000 tests/guardian.test.ts`. Use synthetic chats in bug reports and tests. Never attach your configuration or real conversations.

See [LICENSE](LICENSE) for the original MIT notice.
