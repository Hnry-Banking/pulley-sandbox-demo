# Pulley sandbox demo

Levy Ledger is a small body corporate app built on the Pulley sandbox API. It shows how a body corporate platform can give each building its own bank account, collect levies from owners and pay contractors through Pulley.

![Levy Ledger showing 12 Tory Street Body Corporate: balances, levy payments, contractor payments and the API call log](docs/12-tory-street.png)

## Get started

1. Get a sandbox API key from the [Pulley portal](https://portal.pulleypayments.com).
2. Install the tools: `mise install`.
3. Install the packages: `pnpm install`.
4. Copy `.env.example` to `.env`. Set `PULLEY_API_BASE_URL` to `https://sandbox.api.pulleypayments.com` and `PULLEY_API_KEY` to your sandbox key.
5. Start the app: `pnpm dev`. Open `http://localhost:5317`.

The browser never sees the key. The Vite dev server proxies `/pulley/*` to the sandbox and adds the `x-api-key` header, the same way your backend would hold it.

## Fill your sandbox with Claude Code

A new sandbox starts empty. The fastest way to get data is the `populate-sandbox` skill in this repo:

1. Run `claude` in this folder.
2. Describe the data you want, for example "add 3 buildings with 10 units each and two owners in arrears", or "populate the sandbox".
3. Claude writes a scenario file, shows you a dry run, and runs `pnpm seed` when you confirm.

Claude never reads `.env` or asks for your key. To fill the sandbox without Claude, see [Fill the sandbox from a script](#fill-the-sandbox-from-a-script).

## Explore the app

| Try this | What happens | API |
| :-- | :-- | :-- |
| **+ Add** a building | Creates a body corporate and opens its bank account | `POST /customers`, `POST /customers/{id}/accounts` |
| **Record levy** | Pretends an owner paid a levy, with a reference such as `UNIT4-Q1`. The money arrives at once. | `POST /sandbox/inbound_transactions` |
| **Add contractor** | Checks the name on the contractor's bank account (Confirmation of Payee) before you can pay them | `POST /customers/{id}/payees` |
| **Pay contractor** | Sends a payment to a checked contractor | `POST /payments` |
| **Activity**, **Levies** and **Contractors** tabs | Show the account history, the levies received and the saved contractors | `GET /accounts/{id}/transactions`, `GET /customers/{id}/payees` |

Things to look for:

1. **Confirmation of Payee results.** Put a word in the contractor name to get each result: `mbam` gives "may be a match", which you must accept before you pay. `annm` or `no_match` gives "not a match", and the contractor is not saved. Any other name is a full match.
2. **Payment lifecycle.** A payment starts as accepted. It moves to pending at the next payment run, within about 10 minutes, then to done. "Waiting to go out" shows the money in flight, and "Free to spend" shows what is left.
3. **The API call log.** The panel under the building lists every call the app makes, with its status, time and response body. Open a row to see the JSON. Use it with the [API reference](https://docs.pulleypayments.com).

## Fill the sandbox from a script

`pnpm seed` creates buildings, bank accounts, levy payments, contractors and contractor payments from a scenario file.

1. Check the key: `pnpm seed --check`. It shows the tenant and the key scopes.
2. See the plan: `pnpm seed --dry-run`. It makes no changes.
3. Run it: `pnpm seed`. The default scenario is `scenarios/body-corporate.json`. Pass `--file <path>` to use another one.

The script runs only against a sandbox host. A second run with the same file adds no duplicates.

## Update the API types

The client is typed from the public OpenAPI spec. `pnpm spec:sync` downloads it from `https://docs.pulleypayments.com/openapi.yml` to `openapi/spec.yml`.

```sh
pnpm spec:sync
pnpm types
```

## Commands

| Command          | Action                                         |
| :--------------- | :--------------------------------------------- |
| `pnpm dev`       | Start the app at `localhost:5317`              |
| `pnpm seed`      | Fill the sandbox from a scenario file          |
| `pnpm typecheck` | Typecheck the app against the generated types  |
| `pnpm spec:sync` | Download the public OpenAPI spec               |
| `pnpm types`     | Generate `src/pulley.d.ts` from the spec        |
