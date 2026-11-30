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
type Tab = "activity" | "levies" | "contractors";
type ModalOutcome = "close" | "keep-open";

type State = {
  tenant?: Ping;
  bodies: BodyCorporate[];
  selectedBodyId?: string;
  account?: BankAccount;
  transactions: AccountTransaction[];
  payees: Payee[];
  activeTab: Tab;
  error?: string;
  busy: boolean;
  logCount: number;
};

const state: State = { bodies: [], transactions: [], payees: [], activeTab: "activity", busy: false, logCount: 0 };

const COP_BODY_TEXT: Record<CopNotification["key"], string> = {
  match: "The name and account number match. Go ahead if you know and trust this contractor.",
  partial_match:
    "The name is close but not exact. It may be a short name or a typo. Fix the name, or confirm if you know and trust this contractor.",
  no_match:
    "The name and account number do not match. Money sent here may go to the wrong person and may not come back. Check the name and number before you go on.",
  account_type_cant_be_checked: "We cannot check this account type. Go on only if you know the details are right.",
  cant_check_payee_details:
    "This contractor's bank does not offer name checks. Go on only if you know and trust this contractor.",
  cant_check_payee_details_right_now:
    "A temporary problem stops the name check. Try again later, or go on only if you trust this contractor.",
};

const tenantEl = element("tenant");
const buildingsPanel = element("buildings-panel");
const buildingPanel = element("building-panel");
const logEl = element("log");
const logCountEl = element("log-count");

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing #${id}`);
  return found as T;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function money(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "-";
  return Number(value).toLocaleString("en-NZ", { style: "currency", currency: "NZD" });
}

function shortDate(value: string): string {
  return new Date(value).toLocaleString("en-NZ", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

function formatAccountNumber(digits: string): string {
  if (!/^\d{16}$/.test(digits)) return digits;
  return `${digits.slice(0, 2)}-${digits.slice(2, 6)}-${digits.slice(6, 13)}-${digits.slice(13)}`;
}

function selectedBody(): BodyCorporate | undefined {
  return state.bodies.find((body) => body.id === state.selectedBodyId);
}

function displayName(body: BodyCorporate): string {
  return body.legal_name ?? `Unnamed ${body.id.slice(0, 8)}`;
}

function activePayees(): Payee[] {
  return state.payees.filter((payee) => payee.status === "active");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function run(action: () => Promise<void>) {
  state.busy = true;
  state.error = undefined;
  render();
  try {
    await action();
  } catch (error) {
    state.error = errorText(error);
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

async function createBody(legalName: string, openAccount: boolean) {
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
  if (openAccount) await assignAccount(created.id);
}

async function selectBody(bodyId: string) {
  state.selectedBodyId = bodyId;
  state.account = undefined;
  state.transactions = [];
  state.payees = [];
  state.activeTab = "activity";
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

async function addPayee(form: FormData): Promise<Payee> {
  const body = selectedBody();
  if (!body) throw new Error("Pick a building first.");
  const { data } = await unwrap(
    pulley.POST("/api/v1/customers/{customer_id}/payees", {
      params: { path: { customer_id: body.id } },
      body: {
        account_name: String(form.get("account_name")),
        account_number: String(form.get("account_number")).replaceAll("-", ""),
        account_type: String(form.get("account_type")) as Payee["account_type"],
      },
    }),
  );
  await loadPayees();
  return data;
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
    <span class="tenant-badge">Sandbox</span>
    <strong>${escapeHtml(state.tenant.tenant_name)}</strong>`;
  tenantEl.title = state.tenant.scopes.join(" ");
}

function renderBuildings() {
  const items = state.bodies
    .map(
      (body) => `
        <button class="nav-item" data-body-id="${escapeHtml(body.id)}" aria-current="${body.id === state.selectedBodyId}">
          ${escapeHtml(displayName(body))}
          <span class="sub">${escapeHtml(body.id.slice(0, 8))}</span>
        </button>`,
    )
    .join("");
  buildingsPanel.innerHTML = `
    <div class="spread">
      <h2>Buildings</h2>
      <button class="btn small" data-open="modal-building">+ Add</button>
    </div>
    <nav class="nav">${items || `<p class="muted">No buildings yet. Add one to start.</p>`}</nav>`;
}

function renderStats(account: BankAccount): string {
  return `
    <div class="stats">
      <div class="stat"><small>Balance</small><strong>${money(account.balance)}</strong><small>Cleared money in the account</small></div>
      <div class="stat"><small>Waiting to go out</small><strong>${money(account.pending_outbound)}</strong><small>Payments sent, not yet settled</small></div>
      <div class="stat"><small>Free to spend</small><strong>${money(account.available_balance)}</strong><small>Balance minus payments waiting</small></div>
    </div>`;
}

function transactionReference(txn: AccountTransaction): string {
  const details = txn.details as { from_reference?: string; reference?: string; particulars?: string };
  return details.from_reference ?? details.reference ?? details.particulars ?? "";
}

function transactionLabel(txn: AccountTransaction): string {
  const details = txn.details as { payor_name?: string; payee_account_name?: string };
  if (txn.direction === "credit") return details.payor_name ? `Levy from ${details.payor_name}` : "Levy payment";
  return details.payee_account_name ? `Paid ${details.payee_account_name}` : "Payment out";
}

function statusPill(status: string): string {
  const tone = status === "completed" ? "ok" : status === "rejected" || status === "cancelled" ? "bad" : "warn";
  const label = status === "completed" ? "Done" : status.replaceAll("_", " ");
  return `<span class="pill ${tone}">${escapeHtml(label)}</span>`;
}

function renderTransactionTable(transactions: AccountTransaction[], emptyText: string): string {
  if (transactions.length === 0) return `<p class="empty">${escapeHtml(emptyText)}</p>`;
  const rows = transactions
    .map(
      (txn) => `
        <tr>
          <td>${escapeHtml(shortDate(txn.occurred_at))}</td>
          <td>${escapeHtml(transactionLabel(txn))}</td>
          <td>${escapeHtml(transactionReference(txn))}</td>
          <td>${statusPill(txn.status)}</td>
          <td class="num ${txn.direction === "credit" ? "credit" : "debit"}">${txn.direction === "credit" ? "+" : "−"}${escapeHtml(money(txn.amount))}</td>
          <td class="num">${escapeHtml(money(txn.running_balance))}</td>
        </tr>`,
    )
    .join("");
  return `
    <table>
      <thead><tr><th>Date</th><th>What</th><th>Reference</th><th>Status</th><th class="num">Amount</th><th class="num">Balance</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function renderContractors(): string {
  if (state.payees.length === 0) {
    return `<p class="empty">No contractors yet. <button class="link" data-open="modal-payee">Add a contractor</button> to pay them.</p>`;
  }
  const rows = state.payees
    .map((payee) => {
      const status =
        payee.status === "active"
          ? `<span class="pill ok">Ready to pay</span>`
          : `<span class="pill warn">Confirm name</span>`;
      const action =
        payee.status === "pending_acknowledgement"
          ? `<button class="btn small" data-acknowledge-id="${escapeHtml(payee.id)}" ${state.busy ? "disabled" : ""}>Confirm</button>`
          : "";
      return `
        <tr>
          <td>${escapeHtml(payee.account_name)}</td>
          <td>${escapeHtml(formatAccountNumber(payee.account_number))}</td>
          <td>${escapeHtml(payee.account_type)}</td>
          <td>${status}</td>
          <td class="num">${action}</td>
        </tr>`;
    })
    .join("");
  return `
    <table>
      <thead><tr><th>Name</th><th>Account</th><th>Type</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function renderTabContent(): string {
  if (state.activeTab === "levies") {
    return renderTransactionTable(
      state.transactions.filter((txn) => txn.direction === "credit"),
      "No levies yet. Record a levy to see it here.",
    );
  }
  if (state.activeTab === "contractors") return renderContractors();
  return renderTransactionTable(state.transactions, "No money in or out yet. Record a levy to start.");
}

function renderTabs(): string {
  const tabs: Array<[Tab, string]> = [
    ["activity", `Activity (${state.transactions.length})`],
    ["levies", `Levies (${state.transactions.filter((txn) => txn.direction === "credit").length})`],
    ["contractors", `Contractors (${state.payees.length})`],
  ];
  return `
    <div class="tabs" role="tablist">
      ${tabs.map(([tab, label]) => `<button role="tab" data-tab="${tab}" aria-selected="${state.activeTab === tab}">${label}</button>`).join("")}
      <button class="btn small ghost refresh" id="refresh" ${state.busy ? "disabled" : ""}>Refresh</button>
    </div>`;
}

function renderBuilding() {
  const body = selectedBody();
  const errorHtml = state.error ? `<p class="error">${escapeHtml(state.error)}</p>` : "";
  if (!body) {
    buildingPanel.innerHTML = `
      <div class="empty-state">
        <h2>Pick a building</h2>
        <p class="muted">Choose a building on the left, or add a new one.</p>
        <button class="btn primary" data-open="modal-building">Add a building</button>
      </div>${errorHtml}`;
    return;
  }
  if (!state.account) {
    buildingPanel.innerHTML = `
      <h1>${escapeHtml(displayName(body))}</h1>
      <div class="empty-state">
        <p class="muted">This building has no bank account yet. Open one to collect levies and pay contractors.</p>
        <button class="btn primary" id="open-account" ${state.busy ? "disabled" : ""}>Open bank account</button>
      </div>${errorHtml}`;
    return;
  }
  const account = state.account;
  const canPay = activePayees().length > 0;
  buildingPanel.innerHTML = `
    <div class="spread">
      <div>
        <h1>${escapeHtml(displayName(body))}</h1>
        <p class="muted">Bank account ${escapeHtml(account.account_number)} · <span class="pill ${account.account_status === "active" ? "ok" : "bad"}">${escapeHtml(account.account_status)}</span></p>
      </div>
      <div class="row">
        <button class="btn" data-open="modal-levy">Record levy</button>
        <button class="btn" data-open="modal-payee">Add contractor</button>
        <button class="btn primary" data-open="modal-pay" ${canPay ? "" : "disabled"} title="${canPay ? "" : "Add a contractor first"}">Pay contractor</button>
      </div>
    </div>
    ${errorHtml}
    ${renderStats(account)}
    ${renderTabs()}
    ${renderTabContent()}`;
}

function render() {
  renderTenant();
  renderBuildings();
  renderBuilding();
}

function prettyJson(raw: string): string {
  if (raw.trim() === "") return `<span class="muted">(empty body)</span>`;
  try {
    return highlightJson(JSON.stringify(JSON.parse(raw), null, 2));
  } catch {
    return escapeHtml(raw);
  }
}

function highlightJson(json: string): string {
  return escapeHtml(json).replace(
    /(&quot;(?:\\.|[^&]|&(?!quot;))*?&quot;)(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
    (match, text: string | undefined, colon: string | undefined, literal: string | undefined) => {
      if (text) return colon ? `<span class="j-key">${text}</span>${colon}` : `<span class="j-str">${text}</span>`;
      if (literal) return `<span class="j-lit">${literal}</span>`;
      return `<span class="j-num">${match}</span>`;
    },
  );
}

function appendLog(entry: RequestLogEntry) {
  state.logCount += 1;
  logCountEl.textContent = `(${state.logCount})`;
  const item = document.createElement("li");
  const statusClass = entry.status < 400 ? "status-ok" : "status-fail";
  const requestSection = entry.requestBody
    ? `<h4>Request body</h4><pre class="json">${prettyJson(entry.requestBody)}</pre>`
    : "";
  item.innerHTML = `
    <details>
      <summary>
        <span class="status ${statusClass}">${entry.status}</span>
        <span class="method">${escapeHtml(entry.method)}</span>
        <span class="path">${escapeHtml(entry.path)}</span>
        <span class="muted time">${entry.durationMs} ms</span>
      </summary>
      <div class="log-detail">
        ${entry.requestId ? `<p class="muted">Request ID <code>${escapeHtml(entry.requestId)}</code></p>` : ""}
        ${requestSection}
        <h4>Response</h4>
        <pre class="json">${prettyJson(entry.body)}</pre>
      </div>
    </details>`;
  logEl.prepend(item);
}

function modalError(dialog: HTMLDialogElement, message?: string) {
  const errorEl = dialog.querySelector<HTMLElement>(".modal-error");
  if (!errorEl) return;
  errorEl.hidden = !message;
  errorEl.textContent = message ?? "";
}

function setModalBusy(dialog: HTMLDialogElement, busy: boolean) {
  dialog.querySelectorAll<HTMLButtonElement>("button:not([data-close])").forEach((button) => {
    button.disabled = busy;
  });
}

async function submitModal(dialog: HTMLDialogElement, action: () => Promise<ModalOutcome>) {
  modalError(dialog);
  setModalBusy(dialog, true);
  state.busy = true;
  try {
    const outcome = await action();
    if (outcome === "close") dialog.close();
  } catch (error) {
    modalError(dialog, errorText(error));
  } finally {
    setModalBusy(dialog, false);
    state.busy = false;
    render();
  }
}

function renderCopNotice(notification: CopNotification, pendingPayeeId?: string): string {
  const confirm = pendingPayeeId
    ? `<div class="row cop-actions"><button type="button" class="btn small primary" data-confirm-payee="${escapeHtml(pendingPayeeId)}">I trust this contractor, confirm</button></div>`
    : `<div class="row cop-actions"><button type="button" class="btn small" data-close>Done</button></div>`;
  return `
    <div class="cop cop-${escapeHtml(notification.colour)}">
      <strong>${escapeHtml(notification.heading)}</strong>
      <span>${escapeHtml(COP_BODY_TEXT[notification.key])}</span>
      ${confirm}
    </div>`;
}

function preparePayeeModal() {
  element("payee-cop").innerHTML = "";
}

function preparePayModal() {
  const account = state.account;
  const body = selectedBody();
  if (!account || !body) return;
  element("pay-subtitle").textContent = `From ${displayName(body)} · ${money(account.available_balance)} free to spend`;
  element<HTMLSelectElement>("pay-payee").innerHTML = activePayees()
    .map(
      (payee) =>
        `<option value="${escapeHtml(payee.id)}">${escapeHtml(payee.account_name)} · ${escapeHtml(formatAccountNumber(payee.account_number))}</option>`,
    )
    .join("");
  updatePaySummary();
}

function updatePaySummary() {
  const account = state.account;
  if (!account) return;
  const amount = Number(element<HTMLInputElement>("pay-amount").value) || 0;
  const select = element<HTMLSelectElement>("pay-payee");
  const payeeName = select.selectedOptions[0]?.textContent?.split(" · ")[0] ?? "";
  const remaining = Number(account.available_balance) - amount;
  element("pay-summary").innerHTML = `
    <div><span>Pay</span><strong>${money(amount)} to ${escapeHtml(payeeName)}</strong></div>
    <div><span>Free to spend after</span><strong class="${remaining < 0 ? "debit" : ""}">${money(remaining)}</strong></div>`;
  element("pay-submit").textContent = `Send ${money(amount)}`;
}

const modalPreparers: Record<string, () => void> = {
  "modal-payee": preparePayeeModal,
  "modal-pay": preparePayModal,
};

function openModal(id: string) {
  const dialog = element<HTMLDialogElement>(id);
  modalError(dialog);
  modalPreparers[id]?.();
  dialog.showModal();
}

document.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;

  const opener = target.closest<HTMLElement>("[data-open]");
  if (opener?.dataset.open) {
    openModal(opener.dataset.open);
    return;
  }

  const closer = target.closest<HTMLElement>("[data-close]");
  if (closer) {
    closer.closest("dialog")?.close();
    return;
  }

  if (target instanceof HTMLDialogElement) {
    target.close();
    return;
  }

  const confirmId = target.closest<HTMLElement>("[data-confirm-payee]")?.dataset.confirmPayee;
  if (confirmId) {
    void submitModal(element<HTMLDialogElement>("modal-payee"), async () => {
      await acknowledgePayee(confirmId);
      return "close";
    });
    return;
  }

  const bodyId = target.closest<HTMLElement>("[data-body-id]")?.dataset.bodyId;
  if (bodyId) {
    void run(() => selectBody(bodyId));
    return;
  }

  const tab = target.closest<HTMLElement>("[data-tab]")?.dataset.tab as Tab | undefined;
  if (tab) {
    state.activeTab = tab;
    render();
    return;
  }

  const acknowledgeId = target.closest<HTMLElement>("[data-acknowledge-id]")?.dataset.acknowledgeId;
  if (acknowledgeId) {
    void run(() => acknowledgePayee(acknowledgeId));
    return;
  }

  if (target.id === "refresh") {
    void run(refreshAccount);
    return;
  }

  if (target.id === "open-account") {
    const body = selectedBody();
    if (body) void run(() => assignAccount(body.id));
  }
});

element("form-building").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = new FormData(event.target as HTMLFormElement);
  void submitModal(element<HTMLDialogElement>("modal-building"), async () => {
    await createBody(String(form.get("legal_name")), form.get("open_account") === "on");
    return "close";
  });
});

element("form-levy").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = new FormData(event.target as HTMLFormElement);
  void submitModal(element<HTMLDialogElement>("modal-levy"), async () => {
    await simulateLevy(form);
    state.activeTab = "activity";
    return "close";
  });
});

element("form-payee").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = new FormData(event.target as HTMLFormElement);
  const copEl = element("payee-cop");
  copEl.innerHTML = "";
  void submitModal(element<HTMLDialogElement>("modal-payee"), async () => {
    try {
      const payee = await addPayee(form);
      state.activeTab = "contractors";
      if (!payee.cop) return "close";
      const pendingId = payee.status === "pending_acknowledgement" ? payee.id : undefined;
      copEl.innerHTML = renderCopNotice(payee.cop.notification, pendingId);
      return "keep-open";
    } catch (error) {
      if (error instanceof PulleyApiError && error.copNotification) {
        copEl.innerHTML = renderCopNotice(error.copNotification);
      }
      throw error;
    }
  });
});

element("form-pay").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = new FormData(event.target as HTMLFormElement);
  void submitModal(element<HTMLDialogElement>("modal-pay"), async () => {
    await payContractor(form);
    state.activeTab = "activity";
    return "close";
  });
});

element("pay-amount").addEventListener("input", updatePaySummary);
element("pay-payee").addEventListener("change", updatePaySummary);

onRequestLogged(appendLog);
void run(async () => {
  await loadTenant();
  await loadBodies();
});
