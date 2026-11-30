# Pulley sandbox demo

Levy Ledger is a small body corporate app that runs on the Pulley sandbox API. We use it to dogfood the production sandbox the way a tenant such as a body corporate software vendor would.

![Levy Ledger showing 12 Tory Street Body Corporate: balances, levy payments, contractor payments and the API call log](docs/12-tory-street.png)

It covers the full tenant flow:

1. `GET /api/v1/ping` shows the tenant and the scopes of the key.
2. Create a body corporate: `POST /api/v1/customers`, then `PATCH /api/v1/customers/{id}` for the legal name.
3. Open a trust account: `POST /api/v1/customers/{customer_id}/accounts`.
4. Simulate an owner levy payment with a reference such as `UNIT4-Q1`: `POST /api/v1/sandbox/inbound_transactions`.
5. Add a contractor as a payee, with a Confirmation of Payee check: `POST /api/v1/customers/{customer_id}/payees`. A close match needs `POST /api/v1/customers/{customer_id}/payees/{id}/acknowledgement` before you can pay it. In the sandbox, put a word such as `mbam` or `no_match` in the payee name to get that result.
6. Pay the contractor: `POST /api/v1/payments` with the `payee_id`.
7. Show balances and transactions: `GET /api/v1/customers/{customer_id}/accounts/{id}` and `GET /api/v1/accounts/{account_id}/transactions`.

The right-hand panel logs every API call with its status, time and response body.

## Setup

1. Install the tools: `mise install`.
2. Install the packages: `pnpm install`.
3. Copy `.env.example` to `.env`. Set `PULLEY_API_BASE_URL` to `https://sandbox.api.pulleypayments.com` and `PULLEY_API_KEY` to a sandbox key.
4. Start the app: `pnpm dev`. Open `http://localhost:5317`.

The browser never sees the key. The Vite dev server proxies `/pulley/*` to the sandbox and adds the `x-api-key` header, the same way a tenant backend holds its key.

## Fill the sandbox with sample data

A new sandbox tenant starts empty. `pnpm seed` creates body corporates, bank accounts, levy payments, contractors and contractor payments from a scenario file.

1. Check the key: `pnpm seed --check`. It shows the tenant and the key scopes.
2. See the plan: `pnpm seed --dry-run`. It makes no changes.
3. Run it: `pnpm seed`. The default scenario is `scenarios/body-corporate.json`. Pass `--file <path>` to use another one.

The script runs only against a sandbox host. A second run with the same file adds no duplicates.

With Claude Code, run `claude` in this folder and describe the data you want, for example "add 3 buildings with 10 units each and two owners in arrears". The `populate-sandbox` skill writes the scenario, shows you the dry run, and runs the script. Claude never reads `.env`.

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
| `pnpm typecheck` | Typecheck the app against the generated types  |
| `pnpm spec:sync` | Download the public OpenAPI spec               |
| `pnpm types`     | Generate `src/pulley.d.ts` from the spec        |
| `pnpm seed`      | Fill the sandbox from a scenario file          |
