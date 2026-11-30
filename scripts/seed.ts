import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import createClient from "openapi-fetch";
import type { components, paths } from "../src/pulley.d.ts";
import {
  type BuildingPlan,
  type ContractorPlan,
  type Scenario,
  ScenarioError,
  levyReference,
  parseScenario,
  slug,
  sum,
} from "./scenario.ts";

type BankAccount = components["schemas"]["BankAccount"];
type Payee = components["schemas"]["Payee"];
type PulleyClient = ReturnType<typeof createClient<paths>>;
type FetchResult<T> = { data?: T; error?: unknown; response: Response };

type BuildingResult = {
  building: string;
  customerId: string;
  accountId: string;
  accountNumber: string;
  balance: string;
  availableBalance: string;
  levies: { created: number; reused: number; unpaidUnits: string[] };
  payees: { name: string; id: string; status: string }[];
  payments: { payee: string; amount: string; id: string; status: string }[];
  customerReused: boolean;
  accountReused: boolean;
};

const REQUIRED_SCOPES = [
  "customers:read",
  "customers:write",
  "transactions:read",
  "sandbox:write",
  "payees:read",
  "payees:write",
  "payments:write",
];
const SANDBOX_HOST_PATTERN = /sandbox|^localhost$|^127\.0\.0\.1$/;

class SeedError extends Error {}

class PulleyCallError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(label: string, status: number, body: unknown) {
    super(`${label} failed with ${status}: ${JSON.stringify(body)}`);
    this.status = status;
    this.body = body;
  }
}

async function call<T>(label: string, request: Promise<FetchResult<T>>): Promise<T> {
  const { data, error, response } = await request;
  if (error !== undefined || data === undefined) throw new PulleyCallError(label, response.status, error);
  return data;
}

function sandboxClient(): PulleyClient {
  const baseUrl = process.env.PULLEY_API_BASE_URL?.trim();
  const apiKey = process.env.PULLEY_API_KEY?.trim();
  if (!baseUrl || !apiKey) {
    throw new SeedError("Set PULLEY_API_BASE_URL and PULLEY_API_KEY in .env. See .env.example.");
  }
  const host = new URL(baseUrl).hostname;
  if (!SANDBOX_HOST_PATTERN.test(host)) {
    throw new SeedError(`Refusing to seed ${host}: this script runs only against a Pulley sandbox host.`);
  }
  return createClient<paths>({ baseUrl: baseUrl.replace(/\/$/, ""), headers: { "x-api-key": apiKey } });
}

async function checkKey(pulley: PulleyClient) {
  const { data: ping } = await call("GET /api/v1/ping", pulley.GET("/api/v1/ping"));
  const missing = REQUIRED_SCOPES.filter((scope) => !ping.scopes.includes(scope));
  console.log(`Tenant: ${ping.tenant_name} (${ping.tenant_id})`);
  console.log(`Key:    ${ping.key_id}, scopes: ${ping.scopes.join(" ")}`);
  if (missing.length > 0) {
    throw new SeedError(`The key is missing scopes: ${missing.join(", ")}. Use a sandbox key with these scopes.`);
  }
}

async function findCustomerByName(pulley: PulleyClient, name: string): Promise<string | undefined> {
  let page: string | undefined;
  do {
    const { data, links } = await call(
      "GET /api/v1/customers",
      pulley.GET("/api/v1/customers", { params: { query: { limit: 100, page } } }),
    );
    const match = data.find((customer) => (customer.legal_name as string | null) === name);
    if (match) return match.id;
    page = links.next ? (new URL(links.next, "http://next").searchParams.get("page") ?? undefined) : undefined;
  } while (page);
  return undefined;
}

async function ensureCustomer(pulley: PulleyClient, name: string): Promise<{ id: string; reused: boolean }> {
  const existingId = await findCustomerByName(pulley, name);
  if (existingId) return { id: existingId, reused: true };
  const { data: created } = await call(
    "POST /api/v1/customers",
    pulley.POST("/api/v1/customers", { body: { customer: { external_id: crypto.randomUUID() } } }),
  );
  await call(
    "PATCH /api/v1/customers/{id}",
    pulley.PATCH("/api/v1/customers/{id}", {
      params: { path: { id: created.id } },
      body: { customer: { legal_name: name } },
    }),
  );
  return { id: created.id, reused: false };
}

async function ensureAccount(pulley: PulleyClient, customerId: string): Promise<{ account: BankAccount; reused: boolean }> {
  const { data: accounts } = await call(
    "GET /api/v1/customers/{customer_id}/accounts",
    pulley.GET("/api/v1/customers/{customer_id}/accounts", { params: { path: { customer_id: customerId } } }),
  );
  if (accounts[0]) return { account: accounts[0], reused: true };
  const { data: account } = await call(
    "POST /api/v1/customers/{customer_id}/accounts",
    pulley.POST("/api/v1/customers/{customer_id}/accounts", {
      params: { path: { customer_id: customerId } },
      body: {},
    }),
  );
  return { account, reused: false };
}

async function fetchAccount(pulley: PulleyClient, customerId: string, accountId: string): Promise<BankAccount> {
  const { data } = await call(
    "GET /api/v1/customers/{customer_id}/accounts/{id}",
    pulley.GET("/api/v1/customers/{customer_id}/accounts/{id}", {
      params: { path: { customer_id: customerId, id: accountId } },
    }),
  );
  return data;
}

async function existingLevyIds(pulley: PulleyClient, accountId: string): Promise<Set<string>> {
  const references = new Set<string>();
  let page: string | undefined;
  do {
    const { data, links } = await call(
      "GET /api/v1/accounts/{account_id}/transactions",
      pulley.GET("/api/v1/accounts/{account_id}/transactions", {
        params: { path: { account_id: accountId }, query: { limit: 100, page } },
      }),
    );
    for (const transaction of data) {
      const details = transaction.details as { from_reference?: string; code?: string } | undefined;
      if (transaction.direction === "credit" && details?.from_reference && details.code) {
        references.add(`${details.code}/${details.from_reference}`);
      }
    }
    page = links.next ? (new URL(links.next, "http://next").searchParams.get("page") ?? undefined) : undefined;
  } while (page);
  return references;
}

async function recordLevies(pulley: PulleyClient, building: BuildingPlan, accountId: string) {
  const alreadyPaid = await existingLevyIds(pulley, accountId);
  const result = { created: 0, reused: 0, unpaidUnits: [] as string[] };
  for (const unit of building.units) {
    if (!unit.paid) {
      result.unpaidUnits.push(unit.unit);
      continue;
    }
    const reference = levyReference(unit);
    if (alreadyPaid.has(`${building.period}/${reference}`)) {
      result.reused += 1;
      continue;
    }
    await call(
      "POST /api/v1/sandbox/inbound_transactions",
      pulley.POST("/api/v1/sandbox/inbound_transactions", {
        body: {
          bank_account_id: accountId,
          amount: unit.levy,
          payor_name: unit.owner,
          payor_account_number: unit.payorAccountNumber,
          particulars: "LEVY",
          code: building.period,
          from_reference: reference,
          unique_identifier: `seed-${slug(building.name)}-${slug(building.period)}-${slug(unit.unit)}`,
        },
      }),
    );
    result.created += 1;
  }
  return result;
}

function payeeIdFromConflict(error: unknown): string | undefined {
  if (!(error instanceof PulleyCallError) || error.status !== 422) return undefined;
  const body = error.body as { error?: { code?: string; payee_id?: string } } | undefined;
  return body?.error?.code === "payee_exists" ? body.error.payee_id : undefined;
}

async function ensurePayee(pulley: PulleyClient, customerId: string, contractor: ContractorPlan): Promise<Payee> {
  let payee: Payee;
  try {
    const { data } = await call(
      "POST /api/v1/customers/{customer_id}/payees",
      pulley.POST("/api/v1/customers/{customer_id}/payees", {
        params: { path: { customer_id: customerId } },
        body: {
          account_name: contractor.name,
          account_number: contractor.accountNumber,
          account_type: contractor.accountType,
        },
      }),
    );
    payee = data;
  } catch (error) {
    const existingId = payeeIdFromConflict(error);
    if (!existingId) throw error;
    const { data } = await call(
      "GET /api/v1/customers/{customer_id}/payees/{id}",
      pulley.GET("/api/v1/customers/{customer_id}/payees/{id}", {
        params: { path: { customer_id: customerId, id: existingId } },
      }),
    );
    payee = data;
  }
  if (payee.status !== "pending_acknowledgement") return payee;
  const { data: acknowledged } = await call(
    "POST /api/v1/customers/{customer_id}/payees/{id}/acknowledgement",
    pulley.POST("/api/v1/customers/{customer_id}/payees/{id}/acknowledgement", {
      params: { path: { customer_id: customerId, id: payee.id } },
      body: {},
    }),
  );
  return acknowledged;
}

async function payContractors(pulley: PulleyClient, building: BuildingPlan, customerId: string, accountId: string) {
  const payees: BuildingResult["payees"] = [];
  const payments: BuildingResult["payments"] = [];
  for (const contractor of building.contractors) {
    const payee = await ensurePayee(pulley, customerId, contractor);
    payees.push({ name: contractor.name, id: payee.id, status: payee.status });
    for (const [index, payment] of contractor.payments.entries()) {
      const { data } = await call(
        "POST /api/v1/payments",
        pulley.POST("/api/v1/payments", {
          body: {
            bank_account_id: accountId,
            payee_id: payee.id,
            amount: payment.amount,
            idempotency_key: `seed-${slug(building.name)}-${slug(building.period)}-${slug(contractor.name)}-${index + 1}`,
            details: { payor_account_name: building.name, reference: payment.reference },
          },
        }),
      );
      payments.push({ payee: contractor.name, amount: payment.amount, id: data.id, status: data.status });
    }
  }
  return { payees, payments };
}

async function seedBuilding(pulley: PulleyClient, building: BuildingPlan): Promise<BuildingResult> {
  console.log(`\n${building.name}`);
  const customer = await ensureCustomer(pulley, building.name);
  console.log(`  customer ${customer.reused ? "found" : "created"}: ${customer.id}`);
  const { account, reused: accountReused } = await ensureAccount(pulley, customer.id);
  console.log(`  account ${accountReused ? "found" : "opened"}: ${account.account_number}`);
  const levies = await recordLevies(pulley, building, account.id);
  console.log(`  levies: ${levies.created} recorded, ${levies.reused} already there, ${levies.unpaidUnits.length} unpaid`);
  const { payees, payments } = await payContractors(pulley, building, customer.id, account.id);
  console.log(`  payees: ${payees.length}, payments: ${payments.length}`);
  const refreshed = await fetchAccount(pulley, customer.id, account.id);
  return {
    building: building.name,
    customerId: customer.id,
    accountId: refreshed.id,
    accountNumber: refreshed.account_number,
    balance: refreshed.balance,
    availableBalance: refreshed.available_balance,
    levies,
    payees,
    payments,
    customerReused: customer.reused,
    accountReused,
  };
}

function printPlan(scenario: Scenario) {
  console.log("\nPlan (dry run, no API calls after the key check):");
  for (const building of scenario.buildings) {
    const paidUnits = building.units.filter((unit) => unit.paid);
    const levyTotal = sum(paidUnits.map((unit) => unit.levy));
    const paymentTotal = sum(building.contractors.flatMap((contractor) => contractor.payments.map((p) => p.amount)));
    console.log(`\n${building.name} (${building.period})`);
    console.log(`  units: ${building.units.length}, paid: ${paidUnits.length}, levies in: ${levyTotal.toFixed(2)}`);
    for (const unit of building.units.filter((unit) => !unit.paid)) {
      console.log(`  arrears: unit ${unit.unit}, ${unit.owner}, ${unit.levy}`);
    }
    for (const contractor of building.contractors) {
      const amounts = contractor.payments.map((payment) => payment.amount).join(", ") || "no payments";
      console.log(`  contractor: ${contractor.name} (${contractor.accountType}), pays: ${amounts}`);
    }
    if (paymentTotal > levyTotal) {
      console.log(`  warning: payments (${paymentTotal.toFixed(2)}) are more than levies in (${levyTotal.toFixed(2)})`);
    }
  }
}

async function loadScenario(path: string): Promise<Scenario> {
  const raw = JSON.parse(await readFile(path, "utf8"));
  return parseScenario(raw);
}

async function main() {
  const { values } = parseArgs({
    options: {
      file: { type: "string", short: "f", default: "scenarios/body-corporate.json" },
      "dry-run": { type: "boolean", default: false },
      check: { type: "boolean", default: false },
    },
  });

  const pulley = sandboxClient();
  await checkKey(pulley);
  if (values.check) return;

  const scenario = await loadScenario(values.file);
  if (values["dry-run"]) {
    printPlan(scenario);
    return;
  }

  const results: BuildingResult[] = [];
  for (const building of scenario.buildings) {
    results.push(await seedBuilding(pulley, building));
  }
  console.log("\nSummary:");
  console.log(JSON.stringify(results, null, 2));
}

main().catch((error: unknown) => {
  if (error instanceof SeedError || error instanceof ScenarioError) {
    console.error(error.message);
    process.exit(1);
  }
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
});
