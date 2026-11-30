---
name: populate-sandbox
description: Fill a Pulley sandbox tenant with sample data - body corporates (customers), bank accounts, levy payments from owners, contractors (payees with a Confirmation of Payee check) and contractor payments. Use when the user asks to "populate the sandbox", "seed sample data", "add some buildings", "add test data", "set up demo data", or describes data they want in their Pulley sandbox.
---

# Populate the Pulley sandbox

A new Pulley sandbox tenant starts empty. This skill fills it with sample data through the Pulley API. It writes a scenario file, then runs `pnpm seed`, which makes every API call. You never call the API yourself.

## Rules

1. Never read, print or edit `.env`. It holds the user's API key. Never ask the user to paste a key into the chat. If the key is missing, tell the user to copy `.env.example` to `.env` and set `PULLEY_API_KEY` themselves.
2. Run the script only through `pnpm seed`. Do not call the Pulley API with `curl` or other tools.
3. The script runs only against a sandbox host. If it refuses a host, tell the user. Do not change the check.
4. Show the dry run to the user and get a yes before the real run.

## Steps

1. Check the key: run `pnpm seed --check`. It prints the tenant name and the key scopes.
   1. If it says `.env` is missing or a variable is not set, stop and give the user the setup step from rule 1.
   2. If it says scopes are missing, tell the user which ones. They need a new sandbox key.
2. Agree the data with the user.
   1. With no details from the user, offer `scenarios/body-corporate.json`: 2 buildings, 9 units, 3 owners in arrears, 3 contractors.
   2. Otherwise, write a new file `scenarios/<short-name>.json` in the format below.
3. Run the dry run: `pnpm seed --file scenarios/<file>.json --dry-run`. Show the plan and any warnings, and ask the user to confirm.
4. Run it: `pnpm seed --file scenarios/<file>.json`.
5. Report from the summary JSON: for each building, the account number, the balance, the levies recorded, the units in arrears, and the payees and payments. Tell the user that payments stay `accepted` for up to 10 minutes, then become `pending` and `completed`.

## Scenario format

```json
{
  "buildings": [
    {
      "name": "12 Tory Street Body Corporate",
      "period": "Q1-2027",
      "units": [
        { "unit": "1", "owner": "Aroha Te Rangi", "levy": "850.00" },
        { "unit": "4", "owner": "Sam Walker", "levy": "920.00", "paid": false }
      ],
      "contractors": [
        {
          "name": "Kiwi Lifts Ltd",
          "account_number": "12-3009-1234560-00",
          "account_type": "Business",
          "payments": [{ "amount": "320.00", "reference": "LIFTSVC" }]
        }
      ]
    }
  ]
}
```

| Field | Rule |
|---|---|
| `name` | Required, max 140 characters, unique in the file. It becomes the customer's legal name. |
| `period` | Optional, max 12 characters. Default `Q1`. It is the `code` on each levy payment. |
| `units[].unit`, `units[].owner` | Required. The levy reference is `UNIT<unit>`, max 12 characters. |
| `units[].levy` | Required. A positive amount with up to 2 decimals, as a string. |
| `units[].paid` | Optional, default `true`. Set `false` to leave the unit in arrears. |
| `units[].payor_account_number` | Optional. Default `12-3009-9999999-00`. |
| `contractors[].account_number` | Required. An NZ account number, 15 or 16 digits. Dashes are allowed. |
| `contractors[].account_type` | `Business` (default) or `Personal`. |
| `contractors[].payments[]` | `amount` and `reference` (max 12 characters). |

Keep total contractor payments below the levies paid for each building, or the payments can be rejected later for lack of funds. The dry run warns about this.

## Sandbox Confirmation of Payee results

The sandbox checks contractor names against a stub. A word in `contractors[].name` picks the result:

1. Any other name: full match. The payee is `active`.
2. `banm` or `panm`: match with a name note. The payee is `active`.
3. `mbam`, `bamm` or `pamm`: may be a match. The script acknowledges the payee for the user, so it becomes `active`.
4. `annm`, `ac01`, `acns` or `bsbf`: no match. The API rejects the payee, and the script stops with `cop_rejected`.
5. `service_unavailable` or `timeout`: the check service is down. The script stops with `cop_unavailable`.

Use these words only when the user asks to see a CoP result. Tell the user which result each name will give.

## Running twice

A second run with the same file adds no duplicates:

1. Buildings are matched by legal name.
2. A building's first account is reused.
3. Levies are matched by `period` and unit reference.
4. Payees are matched by account number.
5. Payments reuse the same idempotency key.

To add more data, add buildings, units or payments to the file and run it again. Change `period` to record the next quarter's levies.

## When it fails

The script exits with code 1 for a setup or scenario problem and prints what to fix. It exits with code 2 for an API error and prints the call, the status and the response body. Explain the error to the user in plain words. Do not retry an API error more than once.
