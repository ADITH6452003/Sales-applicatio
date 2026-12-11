const state = {
  user: null,
  branches: [],
  products: [],
  activeView: 'dashboard',
  branchId: 'all',
  dashboard: null,
  sales: [],
  payments: [],
  notifications: [],
  assistantMode: 'local'
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const response = await fetch(`/api${path}`, { ...options, headers, credentials: 'same-origin' });
  const body = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== '/auth/login') {
    signOut();
    throw new Error(body.error || 'Please sign in again.');
  }
  if (!response.ok) throw new Error(body.error || 'The request could not be completed.');
  return body;
}

function money(value) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value || 0));
}

function dateTime(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value));
}

function shortDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(value));
}

function safe(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function paymentLabel(sale) {
  const total = Number(sale.total);
  const collected = Number(sale.collected);
  const pending = Number(sale.pending);
  if (sale.status === 'refunded') return ['Refunded', 'refunded'];
  if (collected >= total && total > 0) return ['Paid', 'paid'];
  if (collected > 0) return ['Part-paid', 'pending'];
  if (pending > 0) return ['Awaiting', 'pending'];
  return ['Unpaid', 'unpaid'];
}

function statusPill(label, status) {
  return `<span class="status-pill status-${status}">${safe(label)}</span>`;
}

function currentBranchQuery() {
  return state.branchId === 'all' ? '' : `?branchId=${encodeURIComponent(state.branchId)}`;
}

function visibleBranches() {
  return state.branchId === 'all' ? state.dashboard?.branches || [] :
    (state.dashboard?.branches || []).filter((branch) => String(branch.id) === state.branchId);
}

async function loadViewData() {
  const query = currentBranchQuery();
  if (state.activeView === 'dashboard' || state.activeView === 'branches') {
    state.dashboard = await api(`/dashboard${query}`);
    renderDashboard();
  }
  if (state.activeView === 'sales' || state.activeView === 'dashboard') {
    const search = state.activeView === 'sales' ? $('#sales-search')?.value.trim() : '';
    const searchQuery = search ? `${query ? `${query}&` : '?'}search=${encodeURIComponent(search)}` : query;
    const result = await api(`/sales${searchQuery}`);
    state.sales = result.sales;
    renderSales();
    if (state.activeView === 'dashboard') renderRecentSales();
  }
  if (state.activeView === 'payments') {
    const result = await api(`/payments${query}`);
    state.payments = result.payments;
    renderPayments();
  }
  if (state.activeView === 'notifications') await loadNotifications();
}

function renderDashboard() {
  const summary = state.dashboard?.summary || {};
  $('#metric-gross').textContent = money(summary.grossSales);
  $('#metric-collected').textContent = money(summary.collected);
  $('#metric-pending').textContent = money(summary.pendingPayments);
  $('#metric-today').textContent = money(summary.todaySales);
  $('#metric-sales-count').textContent = Number(summary.salesCount || 0).toLocaleString();
  const branches = visibleBranches();
  const maxSales = Math.max(...branches.map((branch) => Number(branch.grossSales)), 1);
  $('#branch-chart').innerHTML = branches.length ? branches.map((branch) => `
    <div class="chart-row">
      <span class="chart-label" title="${safe(branch.name)}">${safe(branch.name)}</span>
      <span class="chart-track"><span class="chart-bar" style="width:${Math.max(3, Number(branch.grossSales) / maxSales * 100)}%"></span></span>
      <span class="chart-value">${money(branch.grossSales)}</span>
    </div>`).join('') : '<div class="empty-state">No branch data available.</div>';
  const methods = state.dashboard?.paymentMethods || [];
  const maxTender = Math.max(...methods.map((method) => Number(method.amount)), 1);
  $('#payment-methods').innerHTML = methods.length ? methods.map((method) => `
    <div class="method-row">
      <span>${safe(method.method.replaceAll('_', ' '))}</span>
      <span class="method-bar"><span class="method-fill" style="display:block;width:${Math.max(3, Number(method.amount) / maxTender * 100)}%"></span></span>
      <span class="method-amount">${money(method.amount)}</span>
    </div>`).join('') : '<div class="empty-state">No completed payments yet.</div>';
  renderBranchCards();
}

function saleRow(sale) {
  const [label, status] = paymentLabel(sale);
  const customer = safe(sale.customerName);
  return `<tr data-sale-id="${safe(sale.id)}">
    <td class="invoice-cell">${safe(sale.invoiceNumber)}</td>
    <td class="customer-cell">${customer}</td>
    <td>${safe(sale.branchName)}</td>
    <td>${shortDate(sale.createdAt)}</td>
    <td>${statusPill(label, status)}</td>
    <td class="align-right amount-cell">${money(sale.total)}</td>
  </tr>`;
}

function renderRecentSales() {
  const sales = state.dashboard?.recentSales || [];
  $('#recent-sales-body').innerHTML = sales.length ? sales.map(saleRow).join('') :
    '<tr><td class="empty-state" colspan="6">No sales recorded yet.</td></tr>';
}

function renderSales() {
  const rows = state.sales || [];
  $('#sales-record-count').textContent = `${rows.length} ${rows.length === 1 ? 'sale' : 'sales'}`;
  $('#sales-nav-count').textContent = rows.length ? rows.length : '';
  $('#sales-table-body').innerHTML = rows.length ? rows.map(saleRow).join('') :
    '<tr><td class="empty-state" colspan="6">No sales match this view.</td></tr>';
}

function renderBranchCards() {
  const branches = visibleBranches();
  $('#branch-cards').innerHTML = branches.length ? branches.map((branch) => `
    <article class="branch-card">
      <div class="branch-card-head">
        <div class="branch-monogram">${safe(branch.code)}</div>
        <div><h3>${safe(branch.name)}</h3><div class="branch-city">${safe(branch.city)}</div></div>
      </div>
      <div class="branch-card-stats">
        <div><span>Gross sales</span><strong>${money(branch.grossSales)}</strong></div>
        <div><span>Collected</span><strong>${money(branch.collected)}</strong></div>
        <div><span>Invoices</span><strong>${Number(branch.salesCount).toLocaleString()}</strong></div>
        <div><span>Collection rate</span><strong>${Number(branch.grossSales) ? `${Math.round(Number(branch.collected) / Number(branch.grossSales) * 100)}%` : '—'}</strong></div>
      </div>
    </article>`).join('') : '<div class="panel empty-state">No branch data available.</div>';
}

function renderPayments() {
  const payments = state.payments || [];
  $('#payments-table-body').innerHTML = payments.length ? payments.map((payment) => `
    <tr data-sale-id="${safe(payment.saleId)}">
      <td class="invoice-cell">#${safe(payment.id)}</td>
      <td>${safe(payment.invoiceNumber)}</td>
      <td>${safe(payment.branchName)}</td>
      <td>${safe(payment.method.replaceAll('_', ' '))}</td>
      <td>${safe(payment.reference || '—')}</td>
      <td>${statusPill(payment.status === 'succeeded' ? 'Collected' : payment.status === 'pending' ? 'Pending' : safe(payment.status), payment.status === 'succeeded' ? 'paid' : payment.status === 'pending' ? 'pending' : 'unpaid')}</td>
      <td class="align-right amount-cell">${money(payment.amount)}</td>
    </tr>`).join('') : '<tr><td class="empty-state" colspan="7">No payments recorded for this branch.</td></tr>';
}

async function loadNotifications() {
  const result = await api(`/notifications${currentBranchQuery()}`);
  state.notifications = result.notifications;
  const unread = state.notifications.filter((item) => !item.readAt).length;
  $('#notification-dot').textContent = unread ? ' ' : '';
  $('#top-notification-dot').textContent = unread ? ' ' : '';
  $('#notification-list').innerHTML = state.notifications.length ? state.notifications.map((item) => `
    <article class="notification-item ${item.readAt ? '' : 'unread'}" data-notification-id="${safe(item.id)}">
      <span class="notification-badge">${item.type.startsWith('payment') ? '◈' : '▤'}</span>
      <div class="notification-copy"><strong>${safe(item.title)}</strong><p>${safe(item.message)}</p>
        <span class="notification-meta">${safe(item.branchName)} · ${dateTime(item.createdAt)}</span>
      </div>
      ${item.readAt ? '' : '<button class="text-button mark-read" type="button">Mark read</button>'}
    </article>`).join('') : '<div class="empty-state">You’re all caught up. New activity will appear here.</div>';
}

async function showSale(id) {
  try {
    const { sale, items, payments, refunds } = await api(`/sales/${encodeURIComponent(id)}`);
    const canReview = ['admin', 'manager'].includes(state.user.role);
    const refundRows = refunds.length ? refunds.map((refund) => `
      <div class="detail-payment"><span>Refund #${safe(refund.id)} · ${safe(refund.method)}</span><span>${money(refund.amount)}</span>
        <small>${safe(refund.status)} · ${safe(refund.reason)}</small>
        ${refund.status === 'requested' && canReview ? `<span class="refund-review">
          <button type="button" class="button button-quiet button-small" data-refund-review="${safe(refund.id)}" data-decision="rejected">Decline</button>
          <button type="button" class="button button-primary button-small" data-refund-review="${safe(refund.id)}" data-decision="approved">Approve</button>
        </span>` : ''}
      ${refund.status === 'approved' && state.user.role === 'admin' ? `<button type="button" class="text-button complete-refund" data-refund-id="${safe(refund.id)}">Confirm external refund →</button>` : ''}
      </div>`).join('') : '<div class="empty-state">No refund requests.</div>';
    $('#sale-detail').innerHTML = `
      <div class="dialog-heading"><div><p class="eyebrow">${safe(sale.branchName)} · ${safe(sale.invoiceNumber)}</p><h2>${safe(sale.customerName)}</h2></div><button type="button" class="dialog-close" data-close="detail-dialog" aria-label="Close">×</button></div>
      <div class="detail-meta">${safe(sale.customerEmail || 'Walk-in customer')} · ${dateTime(sale.createdAt)}</div>
      <div class="detail-amount">${money(sale.total)}</div>
      <div class="detail-meta">Invoice total · ${safe(sale.currency)} · Taxes not configured</div>
      <section class="detail-section"><h3>ITEMS</h3>${items.map((item) => `<div class="detail-line"><span>${safe(item.name)} <span class="secondary-cell">${safe(item.sku)} · Qty ${safe(item.quantity)} × ${money(item.unitPrice)}</span></span><strong>${money(item.lineTotal)}</strong></div>`).join('')}</section>
      <section class="detail-section"><h3>PAYMENT HISTORY</h3>${payments.length ? payments.map((payment) => `
        <div class="detail-payment"><span>${safe(payment.method.replaceAll('_', ' '))} · ${statusPill(payment.status === 'succeeded' ? 'Collected' : safe(payment.status), payment.status === 'succeeded' ? 'paid' : payment.status === 'pending' ? 'pending' : 'unpaid')}</span><span>${money(payment.amount)}</span>
          <small>${safe(payment.reference || 'No reference')} · ${dateTime(payment.createdAt)}</small>
          ${payment.status === 'succeeded' ? `<button type="button" class="text-button request-refund" data-payment-id="${safe(payment.id)}">Request refund →</button>` : ''}
          ${payment.status === 'pending' && payment.method === 'bank_transfer' && canReview ? `<button type="button" class="text-button verify-transfer" data-payment-id="${safe(payment.id)}">Verify bank receipt →</button>` : ''}
        </div>`).join('') : '<div class="empty-state">No payment recorded.</div>'}</section>
      <section class="detail-section"><h3>REFUND REQUESTS</h3>${refundRows}</section>
      <div class="detail-actions"><button type="button" class="button button-quiet" data-close="detail-dialog">Close</button></div>`;
    $('#detail-dialog').showModal();
  } catch (error) {
    notify(error.message, true);
  }
}
function notify(message, error = false) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.style.color = error ? '#9a4e4e' : '';
  toast.style.background = error ? '#fff3f1' : '';
  toast.classList.add('visible');
  clearTimeout(notify.timeout);
  notify.timeout = setTimeout(() => toast.classList.remove('visible'), 3200);
}

function setActiveView(view) {
  state.activeView = view;
  $$('.view').forEach((section) => section.classList.toggle('hidden', section.id !== `view-${view}`));
  $$('.nav-link[data-view]').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  const names = { dashboard: 'Overview', sales: 'Sales', payments: 'Payments', branches: 'Branches', notifications: 'Notifications' };
  $('#page-breadcrumb').textContent = names[view] || 'Overview';
  loadViewData().catch((error) => notify(error.message, true));
}

function updateBranches() {
  const select = $('#branch-filter');
  const selected = state.branchId;
  select.innerHTML = `${state.user.role === 'admin' ? '<option value="all">All branches</option>' : ''}${state.branches.map((branch) => `<option value="${safe(branch.id)}">${safe(branch.name)}</option>`).join('')}`;
  if (selected !== 'all' && state.branches.some((branch) => String(branch.id) === selected)) select.value = selected;
  else select.value = state.user.role === 'admin' ? 'all' : String(state.branches[0]?.id || '');
  state.branchId = select.value;
  $('#sale-branch').innerHTML = state.branches.map((branch) => `<option value="${safe(branch.id)}">${safe(branch.name)}</option>`).join('');
  if (state.branchId !== 'all') $('#sale-branch').value = state.branchId;
}

async function startApplication(user) {
  state.user = user;
  state.branches = user.branches || [];
  $('#assistant-dock').classList.remove('hidden');
  $('#login-screen').classList.add('hidden');
  $('#app-shell').classList.remove('hidden');
  $('#user-name').textContent = user.name;
  $('#user-role').textContent = user.role.replaceAll('_', ' ');
  $('#user-avatar').textContent = user.name.split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase();
  $('#greeting-name').textContent = user.name.split(' ')[0];
  $('#today-label').textContent = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date());
  updateBranches();
  const productResult = await api('/products');
  state.products = productResult.products;
  try {
    const assistant = await api('/assistant/status');
    state.assistantMode = assistant.mode;
    $('#assistant-mode').textContent = assistant.mode === 'gemini' ? 'Gemini navigation help' : 'Built-in navigation help';
    $('#assistant-mode').dataset.mode = assistant.mode;
  } catch {
    state.assistantMode = 'local';
    $('#assistant-mode').textContent = 'Built-in navigation help';
  }
  setActiveView('dashboard');
  loadNotifications().catch(() => {});
}

function signOut() {
  state.user = null;
  fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  $('#app-shell').classList.add('hidden');
  $('#login-screen').classList.remove('hidden');
  $('#assistant-dock').classList.add('hidden');
  closeAssistant();
}

const assistantDestinations = new Set(['dashboard', 'sales', 'payments', 'branches', 'notifications', 'new_sale']);

function appendAssistantMessage(text, { isUser = false, destination = null, error = false } = {}) {
  const message = document.createElement('div');
  message.className = `assistant-message ${isUser ? 'assistant-message-user' : 'assistant-message-bot'}${error ? ' assistant-error' : ''}`;
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  message.append(paragraph);
  if (!isUser && destination && assistantDestinations.has(destination)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'assistant-destination';
    button.dataset.assistantDestination = destination;
    button.textContent = `Go to ${destination === 'new_sale' ? 'New sale' : destination[0].toUpperCase() + destination.slice(1)}`;
    message.append(button);
  }
  $('#assistant-messages').append(message);
  while ($('#assistant-messages').children.length > 16) {
    $('#assistant-messages').firstElementChild.remove();
  }
  $('#assistant-messages').scrollTop = $('#assistant-messages').scrollHeight;
}

function openAssistant() {
  $('#assistant-panel').classList.remove('hidden');
  $('#assistant-toggle').setAttribute('aria-expanded', 'true');
  $('#assistant-input').focus();
}

function closeAssistant() {
  $('#assistant-panel').classList.add('hidden');
  $('#assistant-toggle').setAttribute('aria-expanded', 'false');
}

function navigateFromAssistant(destination) {
  if (!assistantDestinations.has(destination)) return;
  closeAssistant();
  if (destination === 'new_sale') {
    openSaleDialog();
    return;
  }
  setActiveView(destination);
}

async function askNavigationAssistant(question) {
  const message = question.trim().slice(0, 500);
  if (!message) return;
  appendAssistantMessage(message, { isUser: true });
  $('#assistant-input').value = '';
  $('#assistant-form').dataset.started = 'true';
  $('#assistant-panel').classList.add('assistant-started');
  $('#assistant-send').disabled = true;
  $('#assistant-status').textContent = 'Finding the right screen…';
  const loading = document.createElement('div');
  loading.className = 'assistant-message assistant-message-bot assistant-message-loading';
  loading.textContent = 'Looking through your workspace…';
  $('#assistant-messages').append(loading);
  $('#assistant-messages').scrollTop = $('#assistant-messages').scrollHeight;
  try {
    const result = await api('/assistant/navigation', {
      method: 'POST',
      body: JSON.stringify({ message })
    });
    loading.remove();
    appendAssistantMessage(result.reply, { destination: result.destination });
    $('#assistant-status').textContent = result.mode === 'gemini'
      ? 'Gemini navigation help · You choose before moving screens'
      : 'Built-in navigation help · Add a Gemini key for natural-language guidance';
  } catch (error) {
    loading.remove();
    appendAssistantMessage(error.message, { error: true });
    $('#assistant-status').textContent = 'Could not get a suggestion. Check the key or try again.';
  } finally {
    $('#assistant-send').disabled = false;
    $('#assistant-input').focus();
  }
}

function productOptions(selectedId = '') {
  return `<option value="">Select a product</option>${state.products.map((product) =>
    `<option value="${safe(product.id)}" ${String(product.id) === String(selectedId) ? 'selected' : ''}>${safe(product.name)} · ${money(product.unitPrice)}</option>`
  ).join('')}`;
}

function addItemRow() {
  const row = document.createElement('div');
  row.className = 'sale-item-row';
  row.innerHTML = `<select class="item-product" aria-label="Product">${productOptions()}</select>
    <input class="item-quantity" aria-label="Quantity" type="number" min="1" max="99" value="1">
    <span class="sale-item-price">$0.00</span>
    <button class="remove-item" type="button" aria-label="Remove item">×</button>`;
  $('#sale-items').append(row);
  updateSaleTotal();
}

function updateSaleTotal() {
  let total = 0;
  $$('.sale-item-row').forEach((row) => {
    const product = state.products.find((item) => String(item.id) === $('.item-product', row).value);
    const quantity = Math.min(99, Math.max(1, Number($('.item-quantity', row).value) || 1));
    const line = product ? Number(product.unitPrice) * quantity : 0;
    $('.sale-item-price', row).textContent = money(line);
    total += line;
  });
  $('#sale-total').textContent = money(total);
}

function openSaleDialog() {
  $('#sale-form').reset();
  $('#sale-error').textContent = '';
  $('#sale-items').innerHTML = '';
  updateBranches();
  if (state.branchId !== 'all') $('#sale-branch').value = state.branchId;
  addItemRow();
  $('#sale-dialog').showModal();
}

async function submitSale(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const formData = new FormData(form);
  const items = $$('.sale-item-row').map((row) => ({
    productId: Number($('.item-product', row).value),
    quantity: Number($('.item-quantity', row).value)
  }));
  if (items.some((item) => !item.productId)) {
    $('#sale-error').textContent = 'Choose a product for every line item.';
    return;
  }
  const body = {
    branchId: Number(formData.get('branchId')),
    customerName: formData.get('customerName'),
    customerEmail: formData.get('customerEmail'),
    items
  };
  const amount = String(formData.get('paymentAmount') || '').trim();
  const method = formData.get('paymentMethod');
  if (amount) {
    if (method === 'none') {
      $('#sale-error').textContent = 'Choose a payment method or leave the payment amount blank.';
      return;
    }
    body.payment = { amount, method, reference: formData.get('paymentReference') };
  }
  $('#save-sale').disabled = true;
  $('#sale-error').textContent = '';
  try {
    const idempotencyKey = form.dataset.idempotencyKey || crypto.randomUUID();
    form.dataset.idempotencyKey = idempotencyKey;
    const result = await api('/sales', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(body)
    });
    delete form.dataset.idempotencyKey;
    $('#sale-dialog').close();
    notify(`Sale ${result.invoiceNumber} recorded.`);
    await loadViewData();
    loadNotifications().catch(() => {});
  } catch (error) {
    $('#sale-error').textContent = error.message;
  } finally {
    $('#save-sale').disabled = false;
  }
}

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#login-error').textContent = '';
  const data = new FormData(event.currentTarget);
  try {
    const result = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email: data.get('email'), password: data.get('password') }) });
    await startApplication(result.user);
  } catch (error) {
    $('#login-error').textContent = error.message;
  }
});

$$('.nav-link[data-view]').forEach((button) => button.addEventListener('click', () => setActiveView(button.dataset.view)));
$$('[data-view]').filter((button) => !button.classList.contains('nav-link')).forEach((button) => button.addEventListener('click', () => setActiveView(button.dataset.view)));
$$('[data-action="new-sale"]').forEach((button) => button.addEventListener('click', openSaleDialog));
$('#branch-filter').addEventListener('change', () => {
  state.branchId = $('#branch-filter').value;
  updateBranches();
  loadViewData().catch((error) => notify(error.message, true));
});
$('#logout-button').addEventListener('click', signOut);
$('#top-notifications').addEventListener('click', () => setActiveView('notifications'));
$('#assistant-toggle').addEventListener('click', () => {
  if ($('#assistant-panel').classList.contains('hidden')) openAssistant();
  else closeAssistant();
});
$('#assistant-close').addEventListener('click', closeAssistant);
$('#assistant-form').addEventListener('submit', (event) => {
  event.preventDefault();
  askNavigationAssistant($('#assistant-input').value);
});
$('.assistant-suggestions').addEventListener('click', (event) => {
  const suggestion = event.target.closest('[data-assistant-prompt]');
  if (suggestion) askNavigationAssistant(suggestion.dataset.assistantPrompt);
});
$('#assistant-messages').addEventListener('click', (event) => {
  const destination = event.target.closest('[data-assistant-destination]');
  if (destination) navigateFromAssistant(destination.dataset.assistantDestination);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('#assistant-panel').classList.contains('hidden')) {
    closeAssistant();
    $('#assistant-toggle').focus();
  }
});
$('#add-sale-item').addEventListener('click', addItemRow);
$('#sale-items').addEventListener('input', updateSaleTotal);
$('#sale-items').addEventListener('change', updateSaleTotal);
$('#sale-items').addEventListener('click', (event) => {
  const button = event.target.closest('.remove-item');
  if (!button) return;
  if ($$('.sale-item-row').length > 1) button.closest('.sale-item-row').remove();
  updateSaleTotal();
});
$('#sale-form').addEventListener('submit', submitSale);
$('#sales-search').addEventListener('input', () => {
  clearTimeout(state.searchTimeout);
  state.searchTimeout = setTimeout(() => {
    if (state.activeView === 'sales') loadViewData().catch((error) => notify(error.message, true));
  }, 250);
});
document.body.addEventListener('click', async (event) => {
  const saleRow = event.target.closest('[data-sale-id]');
  if (saleRow && !event.target.closest('button')) return showSale(saleRow.dataset.saleId);
  const closeButton = event.target.closest('[data-close]');
  if (closeButton) return $(`#${closeButton.dataset.close}`).close();
  const notification = event.target.closest('.notification-item');
  if (notification && event.target.closest('.mark-read')) {
    try {
      await api(`/notifications/${notification.dataset.notificationId}/read`, { method: 'PATCH' });
      await loadNotifications();
    } catch (error) {
      notify(error.message, true);
    }
  }
  const refundButton = event.target.closest('.request-refund');
  if (refundButton) {
    const amount = window.prompt('Refund amount in USD (up to the captured amount):');
    if (amount === null) return;
    const reason = window.prompt('Reason for refund:');
    if (reason === null) return;
    try {
      await api(`/payments/${refundButton.dataset.paymentId}/refunds`, {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ amount, reason })
      });
      notify('Refund request submitted for approval.');
      await showSale(state.selectedSaleId);
    } catch (error) {
      notify(error.message, true);
    }
  }
  const review = event.target.closest('[data-refund-review]');
  if (review) {
    try {
      await api(`/refunds/${review.dataset.refundReview}/review`, { method: 'POST', body: JSON.stringify({ decision: review.dataset.decision }) });
      notify(`Refund ${review.dataset.decision}.`);
      await showSale(state.selectedSaleId);
    } catch (error) {
      notify(error.message, true);
    }
  }
  const verifyTransfer = event.target.closest('.verify-transfer');
  if (verifyTransfer) {
    const reference = window.prompt('Enter the verified bank transaction reference:');
    if (!reference) return;
    try {
      await api(`/payments/${verifyTransfer.dataset.paymentId}/verify-bank-transfer`, { method: 'POST', body: JSON.stringify({ reference }) });
      notify('Bank transfer verified and recorded.');
      await showSale(state.selectedSaleId);
      if (state.activeView === 'dashboard' || state.activeView === 'payments') await loadViewData();
    } catch (error) {
      notify(error.message, true);
    }
  }
  const completeRefund = event.target.closest('.complete-refund');
  if (completeRefund) {
    const reference = window.prompt('Confirm the external refund reference after the money has been returned:');
    if (!reference) return;
    try {
      await api(`/refunds/${completeRefund.dataset.refundId}/complete`, { method: 'POST', body: JSON.stringify({ reference }) });
      notify('Refund completion recorded.');
      await showSale(state.selectedSaleId);
    } catch (error) {
      notify(error.message, true);
    }
  }
});
const dateLabel = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
$('#today-label').textContent = dateLabel.format(new Date());

localStorage.removeItem('branchline.token');
api('/auth/me')
  .then(({ user }) => startApplication(user))
  .catch(() => {
  $('#login-screen').classList.remove('hidden');
  });

const originalShowSale = showSale;
showSale = async function (id) {
  state.selectedSaleId = id;
  await originalShowSale(id);
};
