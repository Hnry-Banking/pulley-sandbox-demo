import {
  type AccountTransaction,
  type BankAccount,
  type CopNotification,
  type Payee,
  type Ping,
  PulleyApiError,
  type RequestLogEntry,
  onRequestLogged,
  pulley,
  unwrap,
} from "./api";

type BodyCorporate = { id: string; legal_name: string | null };

type State = {
  tenant?: Ping;
  bodies: BodyCorporate[];
  selectedBodyId?: string;
  account?: BankAccount;
  transactions: AccountTransaction[];
  payees: Payee[];
  copNotice?: { payeeName: string; notification: CopNotification };
  error?: string;
  busy: boolean;
};

const state: State = { bodies: [], transactions: [], payees: [], busy: false };

const tenantEl = element("tenant");
const bodiesPanel = element("bodies-panel");
const accountPanel = element("account-panel");
const logEl = element("log");

function element(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing #${id}`);
  return found;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function money(value: string | null | undefined): string {
  if (value === null || value === undefined) return "-";
  return Number(value).toLocaleString("en-NZ", { style: "currency", currency: "NZD" });
}

function selectedBody(): BodyCorporate | undefined {
  return state.bodies.find((body) => body.id === state.selectedBodyId);
}

function displayName(body: BodyCorporate): string {
  return body.legal_name ?? `Unnamed ${body.id.slice(0, 8)}`;
}

async function run(action: () => Promise<void>) {
  state.busy = true;
  state.error = undefined;
  render();
  try {
    await action();
  } catch (error) {
    state.error = error instanceof Error ? error.message : String(error);
  } finally {
    state.busy = false;
    render();
  }
}

async function loadTenant() {
  const { data } = await unwrap(pulley.GET("/api/v1/ping"));
  state.tenant = data;
}

async function loadBodies() {
  const { data } = await unwrap(pulley.GET("/api/v1/customers", { params: { query: { limit: 100 } } }));
  state.bodies = data;
}

async function createBody(legalName: string) {
  const { data: created } = await unwrap(
    pulley.POST("/api/v1/customers", { body: { customer: { external_id: crypto.randomUUID() } } }),
  );
  await unwrap(
    pulley.PATCH("/api/v1/customers/{id}", {
      params: { path: { id: created.id } },
      body: { customer: { legal_name: legalName } },
    }),
  );
  await loadBodies();
  await selectBody(created.id);
}

async function selectBody(bodyId: string) {
  state.selectedBodyId = bodyId;
  state.account = undefined;
  state.transactions = [];
  state.payees = [];
  state.copNotice = undefined;
  const { data: accounts } = await unwrap(
    pulley.GET("/api/v1/customers/{customer_id}/accounts", { params: { path: { customer_id: bodyId } } }),
  );
  state.account = accounts[0];
  await loadPayees();
  await loadTransactions();
}

async function loadPayees() {
  const body = selectedBody();
  if (!body) return;
  const { data } = await unwrap(
    pulley.GET("/api/v1/customers/{customer_id}/payees", {
      params: { path: { customer_id: body.id }, query: { limit: 100 } },
    }),
  );
  state.payees = data;
}

async function addPayee(form: FormData) {
  const body = selectedBody();
  if (!body) return;
  const payeeName = String(form.get("account_name"));
  state.copNotice = undefined;
  try {
    const { data } = await unwrap(
      pulley.POST("/api/v1/customers/{customer_id}/payees", {
        params: { path: { customer_id: body.id } },
        body: {
          account_name: payeeName,
          account_number: String(form.get("account_number")).replaceAll("-", ""),
          account_type: String(form.get("account_type")),
        },
      }),
    );
    if (data.cop) state.copNotice = { payeeName, notification: data.cop.notification };
  } catch (error) {
    if (error instanceof PulleyApiError && error.copNotification) {
      state.copNotice = { payeeName, notification: error.copNotification };
    }
    throw error;
  }
  await loadPayees();
}

async function acknowledgePayee(payeeId: string) {
  const body = selectedBody();
  if (!body) return;
  await unwrap(
    pulley.POST("/api/v1/customers/{customer_id}/payees/{id}/acknowledgement", {
      params: { path: { customer_id: body.id, id: payeeId } },
      body: {},
    }),
  );
  state.copNotice = undefined;
  await loadPayees();
}

async function assignAccount(bodyId: string) {
  const { data } = await unwrap(
    pulley.POST("/api/v1/customers/{customer_id}/accounts", { params: { path: { customer_id: bodyId } }, body: {} }),
  );
  state.account = data;
  await loadTransactions();
}

async function refreshAccount() {
  const body = selectedBody();
  if (!body || !state.account) return;
  const { data } = await unwrap(
    pulley.GET("/api/v1/customers/{customer_id}/accounts/{id}", {
      params: { path: { customer_id: body.id, id: state.account.id } },
    }),
  );
  state.account = data;
  await loadTransactions();
}

async function loadTransactions() {
  if (!state.account) return;
  const { data } = await unwrap(
    pulley.GET("/api/v1/accounts/{account_id}/transactions", {
      params: { path: { account_id: state.account.id }, query: { limit: 50 } },
    }),
  );
  state.transactions = data;
}

async function simulateLevy(form: FormData) {
  if (!state.account) return;
  await unwrap(
    pulley.POST("/api/v1/sandbox/inbound_transactions", {
      body: {
        bank_account_id: state.account.id,
        amount: String(form.get("amount")),
        payor_name: String(form.get("payor_name")),
        payor_account_number: String(form.get("payor_account_number")),
        from_reference: String(form.get("from_reference")),
      },
    }),
  );
  await refreshAccount();
}

async function payContractor(form: FormData) {
  const body = selectedBody();
  if (!body || !state.account) return;
  await unwrap(
    pulley.POST("/api/v1/payments", {
      body: {
        bank_account_id: state.account.id,
        payee_id: String(form.get("payee_id")),
        amount: String(form.get("amount")),
        idempotency_key: crypto.randomUUID(),
        details: {
          payor_account_name: displayName(body),
          reference: String(form.get("reference")),
        },
      },
    }),
  );
  await refreshAccount();
}

function renderTenant() {
  if (!state.tenant) {
    tenantEl.textContent = state.error ? "Not connected" : "Connecting…";
    return;
  }
  tenantEl.innerHTML = `
    <strong>${escapeHtml(state.tenant.tenant_name)}</strong><br />
    <code>${escapeHtml(state.tenant.scopes.join(" "))}</code>`;
}

function renderBodies() {
  const items = state.bodies
    .map(
      (body) => `
        <li><button data-body-id="${escapeHtml(body.id)}" aria-current="${body.id === state.selectedBodyId}">
          ${escapeHtml(displayName(body))}
        </button></li>`,
    )
    .join("");
  bodiesPanel.innerHTML = `
    <h2>Body corporates</h2>
    ${items ? `<ul class="list">${items}</ul>` : `<p class="muted">No body corporates yet.</p>`}
    <h3>Add a body corporate</h3>
    <form id="create-body">
      <input name="legal_name" required maxlength="140" placeholder="Body Corporate 512345" />
      <button class="primary" ${state.busy ? "disabled" : ""}>Create</button>
    </form>`;
}

function renderTransactions(): string {
  if (state.transactions.length === 0) return `<p class="muted">No transactions yet.</p>`;
  const rows = state.transactions
    .map(
      (txn) => `
        <tr>
          <td>${escapeHtml(new Date(txn.occurred_at).toLocaleString("en-NZ"))}</td>
          <td>${escapeHtml(txn.status)}</td>
          <td>${escapeHtml(transactionReference(txn))}</td>
          <td class="amount ${txn.direction === "credit" ? "credit" : "debit"}">
            ${txn.direction === "credit" ? "+" : "-"}${escapeHtml(money(txn.amount))}
          </td>
          <td class="amount">${escapeHtml(money(txn.running_balance))}</td>
        </tr>`,
    )
    .join("");
  return `
    <table>
      <thead><tr><th>When</th><th>Status</th><th>Reference</th><th class="amount">Amount</th><th class="amount">Balance</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function transactionReference(txn: AccountTransaction): string {
  const details = txn.details as { from_reference?: string; reference?: string };
  return details.from_reference ?? details.reference ?? "";
}

function renderCopNotice(): string {
  if (!state.copNotice) return "";
  const { payeeName, notification } = state.copNotice;
  return `
    <div class="cop cop-${escapeHtml(notification.colour)}">
      <strong>${escapeHtml(notification.heading)}</strong>
      <span class="muted">${escapeHtml(payeeName)} · ${escapeHtml(notification.key)}</span>
    </div>`;
}

function renderPayees(): string {
  const items = state.payees
    .map((payee) => {
      const acknowledge =
        payee.status === "pending_acknowledgement"
          ? `<button class="primary" data-acknowledge-id="${escapeHtml(payee.id)}" ${state.busy ? "disabled" : ""}>Acknowledge</button>`
          : "";
      return `
        <li>${escapeHtml(payee.account_name)} <span class="muted">${escapeHtml(payee.account_number)} · ${escapeHtml(payee.status)}</span> ${acknowledge}</li>`;
    })
    .join("");
  return `
    <h3>Payees</h3>
    ${items ? `<ul class="payees">${items}</ul>` : `<p class="muted">No payees yet.</p>`}
    ${renderCopNotice()}
    <form id="payee">
      <div class="row">
        <input name="account_name" required placeholder="Payee name" value="Kiwi Lifts Ltd" />
        <select name="account_type">
          <option>Business</option>
          <option>Personal</option>
        </select>
      </div>
      <input name="account_number" required placeholder="Payee account number" value="12-3009-1234560-00" />
      <button class="primary" ${state.busy ? "disabled" : ""}>Add payee (runs CoP)</button>
    </form>`;
}

function renderPaymentForm(): string {
  const activePayees = state.payees.filter((payee) => payee.status === "active");
  if (activePayees.length === 0) return `<h3>Pay a contractor</h3><p class="muted">Add an active payee first.</p>`;
  const options = activePayees
    .map((payee) => `<option value="${escapeHtml(payee.id)}">${escapeHtml(payee.account_name)}</option>`)
    .join("");
  return `
    <h3>Pay a contractor</h3>
    <form id="payment">
      <div class="row">
        <select name="payee_id" required>${options}</select>
        <input name="amount" required inputmode="decimal" placeholder="Amount" value="320.00" />
      </div>
      <input name="reference" required maxlength="12" placeholder="Reference" value="LIFTSVC" />
      <button class="primary" ${state.busy ? "disabled" : ""}>Send payment</button>
    </form>`;
}

function renderAccount() {
  const body = selectedBody();
  const errorHtml = state.error ? `<p class="error">${escapeHtml(state.error)}</p>` : "";
  if (!body) {
    accountPanel.innerHTML = `<h2>Trust account</h2><p class="muted">Pick a body corporate.</p>${errorHtml}`;
    return;
  }
  if (!state.account) {
    accountPanel.innerHTML = `
      <h2>${escapeHtml(displayName(body))}</h2>
      <p class="muted">This body corporate has no trust account yet.</p>
      <form id="assign-account"><button class="primary" ${state.busy ? "disabled" : ""}>Open trust account</button></form>
      ${errorHtml}`;
    return;
  }
  const account = state.account;
  accountPanel.innerHTML = `
    <h2>${escapeHtml(displayName(body))}</h2>
    <p class="muted">Account ${escapeHtml(account.account_number)} · ${escapeHtml(account.account_status)}</p>
    ${errorHtml}
    <h3>Balances</h3>
    <div class="balances">
      <div class="balance"><span class="muted">Balance</span><strong>${money(account.balance)}</strong></div>
      <div class="balance"><span class="muted">Pending out</span><strong>${money(account.pending_outbound)}</strong></div>
      <div class="balance"><span class="muted">Available</span><strong>${money(account.available_balance)}</strong></div>
    </div>
    <h3>Owner pays a levy (sandbox)</h3>
    <form id="levy">
      <div class="row">
        <input name="payor_name" required placeholder="Owner name" value="Unit 4 Owner" />
        <input name="amount" required inputmode="decimal" placeholder="Amount" value="850.00" />
      </div>
      <div class="row">
        <input name="payor_account_number" required placeholder="Owner account number" value="12-3009-9999999-00" />
        <input name="from_reference" required maxlength="12" placeholder="Reference" value="UNIT4-Q1" />
      </div>
      <button class="primary" ${state.busy ? "disabled" : ""}>Simulate levy payment</button>
    </form>
    ${renderPayees()}
    ${renderPaymentForm()}
    <h3>Transactions <button class="primary" id="refresh" ${state.busy ? "disabled" : ""}>Refresh</button></h3>
    ${renderTransactions()}`;
}

function render() {
  renderTenant();
  renderBodies();
  renderAccount();
}

function appendLog(entry: RequestLogEntry) {
  const item = document.createElement("li");
  const statusClass = entry.status < 400 ? "status-ok" : "status-fail";
  item.innerHTML = `
    <details>
      <summary><span class="${statusClass}">${entry.status}</span> ${escapeHtml(entry.method)} ${escapeHtml(entry.path)} <span class="muted">${entry.durationMs} ms</span></summary>
      <pre>${escapeHtml(entry.body)}</pre>
    </details>`;
  logEl.prepend(item);
}

bodiesPanel.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-body-id]");
  if (!button?.dataset.bodyId) return;
  const bodyId = button.dataset.bodyId;
  void run(() => selectBody(bodyId));
});

document.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target as HTMLFormElement;
  const data = new FormData(form);
  const handlers: Record<string, () => Promise<void>> = {
    "create-body": () => createBody(String(data.get("legal_name"))),
    "assign-account": async () => {
      const body = selectedBody();
      if (body) await assignAccount(body.id);
    },
    levy: () => simulateLevy(data),
    payee: () => addPayee(data),
    payment: () => payContractor(data),
  };
  const handler = handlers[form.id];
  if (handler) void run(handler);
});

accountPanel.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  const acknowledgeId = target.closest<HTMLButtonElement>("button[data-acknowledge-id]")?.dataset.acknowledgeId;
  if (acknowledgeId) {
    void run(() => acknowledgePayee(acknowledgeId));
    return;
  }
  if (target.id !== "refresh") return;
  void run(refreshAccount);
});

onRequestLogged(appendLog);
void run(async () => {
  await loadTenant();
  await loadBodies();
});
