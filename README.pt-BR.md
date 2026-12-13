# Atlas para WhatsApp

[English](README.md) · [Licença MIT](LICENSE)

O Atlas roda no seu computador. No painel em português, você escolhe quais grupos podem receber respostas, configura os provedores de IA e pausa a automação. O projeto é experimental e deriva do [Talky](https://github.com/rocker1166/talky), de Suman Jana, na versão `8d0e833`.

## Recursos do Atlas

- Configure respostas por grupo e controle conversas privadas separadamente.
- Escolha provedores de IA e revise as preferências de uso gratuito.
- Crie figurinhas e, se desejar, extraia texto de documentos no computador.
- Use o Guardian para acompanhar o processo e gerenciar cópias de segurança.

## Instalação

Instale o Git e o [Bun](https://bun.sh/) (testado com a versão 1.4.5). Abra o terminal e execute os comandos abaixo.

```sh
git clone https://github.com/samutiro00612-a11y/atlas-whatsapp.git
cd atlas-whatsapp
bun run setup
bun run config:init
bun run persona:init
```

1. Copie `.env.example` para `.env` e preencha apenas as chaves necessárias.
2. Execute `bun start`, abra o [painel local](http://127.0.0.1:4173) e siga as instruções de vinculação.
3. Escolha um provedor e um modelo disponível. Autorize um grupo de teste com o consentimento dos participantes. Deixe as conversas privadas desativadas até precisar delas.
4. Para encerrar, pressione Ctrl+C no terminal.

**Use config:init apenas na primeira instalação.** Esse comando sobrescreve config.yaml. O compartilhamento de arquivos locais com grupos começa desativado. Mantenha o painel restrito ao computador. Provedores externos podem receber mensagens e mídias e gerar custos. Proteja o QR, as sessões, os registros e os backups. O uso de um cliente não oficial pode colocar sua conta em risco.

## Como contribuir

Com Node.js e npm instalados, execute `bun run vision:install` para habilitar a leitura local de documentos e os testes completos. Rode `bun run typecheck`, `bun run ui:build` e `bun test --timeout 30000 tests/guardian.test.ts`. Use conversas fictícias em testes e relatos de falhas. Nunca anexe configurações pessoais ou conversas reais.
