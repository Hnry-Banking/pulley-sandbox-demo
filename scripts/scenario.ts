export type AccountType = "Business" | "Personal";

export type UnitPlan = {
  unit: string;
  owner: string;
  levy: string;
  paid: boolean;
  payorAccountNumber: string;
};

export type ContractorPayment = {
  amount: string;
  reference: string;
};

export type ContractorPlan = {
  name: string;
  accountNumber: string;
  accountType: AccountType;
  payments: ContractorPayment[];
};

export type BuildingPlan = {
  name: string;
  period: string;
  units: UnitPlan[];
  contractors: ContractorPlan[];
};

export type Scenario = {
  buildings: BuildingPlan[];
};

const DEFAULT_PAYOR_ACCOUNT_NUMBER = "12-3009-9999999-00";
const AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/;
const MAX_REFERENCE_LENGTH = 12;

export class ScenarioError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`The scenario is not valid:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
    this.problems = problems;
  }
}

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function amount(value: unknown, where: string, problems: string[]): string {
  const parsed = text(value);
  if (parsed && AMOUNT_PATTERN.test(parsed) && Number(parsed) > 0) return parsed;
  problems.push(`${where}: amount must be a positive number with up to 2 decimals, for example "850.00"`);
  return "0";
}

function digitsOnly(accountNumber: string): string {
  return accountNumber.replace(/[\s-]/g, "");
}

function parseUnit(raw: unknown, where: string, problems: string[]): UnitPlan | undefined {
  if (!isRecord(raw)) {
    problems.push(`${where}: must be an object`);
    return undefined;
  }
  const unit = text(raw.unit);
  const owner = text(raw.owner);
  if (!unit) problems.push(`${where}: "unit" is required`);
  if (!owner) problems.push(`${where}: "owner" is required`);
  return {
    unit: unit ?? "",
    owner: owner ?? "",
    levy: amount(raw.levy, where, problems),
    paid: raw.paid !== false,
    payorAccountNumber: text(raw.payor_account_number) ?? DEFAULT_PAYOR_ACCOUNT_NUMBER,
  };
}

function parseContractor(raw: unknown, where: string, problems: string[]): ContractorPlan | undefined {
  if (!isRecord(raw)) {
    problems.push(`${where}: must be an object`);
    return undefined;
  }
  const name = text(raw.name);
  const accountNumber = text(raw.account_number);
  const accountType = text(raw.account_type) ?? "Business";
  if (!name) problems.push(`${where}: "name" is required`);
  if (!accountNumber || !/^\d{15,16}$/.test(digitsOnly(accountNumber))) {
    problems.push(`${where}: "account_number" must be an NZ account number with 15 or 16 digits`);
  }
  if (accountType !== "Business" && accountType !== "Personal") {
    problems.push(`${where}: "account_type" must be "Business" or "Personal"`);
  }
  const payments = list(raw.payments).map((payment, index) => {
    const paymentWhere = `${where}.payments[${index}]`;
    if (!isRecord(payment)) {
      problems.push(`${paymentWhere}: must be an object`);
      return { amount: "0", reference: "" };
    }
    const reference = text(payment.reference);
    if (!reference || reference.length > MAX_REFERENCE_LENGTH) {
      problems.push(`${paymentWhere}: "reference" is required, max ${MAX_REFERENCE_LENGTH} characters`);
    }
    return { amount: amount(payment.amount, paymentWhere, problems), reference: reference ?? "" };
  });
  return {
    name: name ?? "",
    accountNumber: digitsOnly(accountNumber ?? ""),
    accountType: accountType === "Personal" ? "Personal" : "Business",
    payments,
  };
}

function parseBuilding(raw: unknown, where: string, problems: string[]): BuildingPlan | undefined {
  if (!isRecord(raw)) {
    problems.push(`${where}: must be an object`);
    return undefined;
  }
  const name = text(raw.name);
  const period = text(raw.period) ?? "Q1";
  if (!name || name.length > 140) problems.push(`${where}: "name" is required, max 140 characters`);
  if (period.length > MAX_REFERENCE_LENGTH) problems.push(`${where}: "period" is max ${MAX_REFERENCE_LENGTH} characters`);
  const units = list(raw.units)
    .map((unit, index) => parseUnit(unit, `${where}.units[${index}]`, problems))
    .filter((unit): unit is UnitPlan => unit !== undefined);
  const contractors = list(raw.contractors)
    .map((contractor, index) => parseContractor(contractor, `${where}.contractors[${index}]`, problems))
    .filter((contractor): contractor is ContractorPlan => contractor !== undefined);
  const duplicateUnits = units.map((unit) => unit.unit).filter((unit, index, all) => all.indexOf(unit) !== index);
  if (duplicateUnits.length > 0) problems.push(`${where}: unit numbers repeat: ${[...new Set(duplicateUnits)].join(", ")}`);
  return { name: name ?? "", period, units, contractors };
}

export function parseScenario(raw: unknown): Scenario {
  const problems: string[] = [];
  if (!isRecord(raw) || !Array.isArray(raw.buildings) || raw.buildings.length === 0) {
    throw new ScenarioError(['the file must be an object with a non-empty "buildings" array']);
  }
  const buildings = raw.buildings
    .map((building, index) => parseBuilding(building, `buildings[${index}]`, problems))
    .filter((building): building is BuildingPlan => building !== undefined);
  const names = buildings.map((building) => building.name);
  const duplicateNames = names.filter((name, index) => names.indexOf(name) !== index);
  if (duplicateNames.length > 0) problems.push(`building names repeat: ${[...new Set(duplicateNames)].join(", ")}`);
  if (problems.length > 0) throw new ScenarioError(problems);
  return { buildings };
}

export function levyReference(unit: UnitPlan): string {
  return `UNIT${unit.unit}`.replace(/\s/g, "").slice(0, MAX_REFERENCE_LENGTH).toUpperCase();
}

export function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function sum(amounts: string[]): number {
  return amounts.reduce((total, value) => total + Number(value), 0);
}
