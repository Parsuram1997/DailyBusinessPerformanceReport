// mab-app.js — Controller for Manage MAB (Monthly Average Balance Management)

import {
    BANK_CATALOG, escapeHtml, findBankMeta, renderBankLogoHtml, maskAccountNumber, getBankTheme
} from './mab-banks.js';
import {
    round2, formatINR, toLocalISODate, getCurrentMonthStr, formatMonthLabel,
    getDaysInMonth, calculateAccountMAB, simulateWhatIfMab, generateSmartAlerts
} from './mab-engine.js';
import {
    fetchMabAccounts, saveMabAccount, deleteMabAccountCascade, revealAccountNumberForEdit,
    fetchMabDailyBalances, upsertMabDailyBalance, deleteMabDailyBalance, getCurrentActor
} from './mab-db.js';

const isMabAdmin = () => getCurrentActor().role === 'admin';

const state = {
    accounts: [],
    balances: [],
    selectedMonth: getCurrentMonthStr(),
    activeTab: 'overview',
    overviewAccountFilter: 'ALL',
    overviewStatusFilter: 'ALL',
    historyAccountId: 'ALL',
    historyShowMissing: true,
    historySearch: '',
    historyPage: 1,
    historyPageSize: 60,
    calendarAccountId: '',
    alertsExpanded: true,
    charts: {
        comparison: null,
        trend: null
    }
};

function getBalanceMapByAccountMonth(accountId, monthStr) {
    return state.balances.filter(b => b.accountId === accountId && String(b.date || '').startsWith(monthStr + '-'));
}

function getAllCalculatedForMonth(monthStr = state.selectedMonth) {
    const todayStr = toLocalISODate();
    return state.accounts.map(account => {
        const monthEntries = getBalanceMapByAccountMonth(account.id, monthStr);
        // If no entry in target month, also track latest overall available balance strictly for reference note,
        // while keeping month calculations strictly month-specific.
        const metrics = calculateAccountMAB(account, monthEntries, monthStr, todayStr);
        return { account, metrics, monthEntries };
    });
}

function getRecentMonthsList(count = 6, endMonthStr = state.selectedMonth) {
    const [y, m] = endMonthStr.split('-').map(Number);
    const out = [];
    for (let i = count - 1; i >= 0; i--) {
        const dt = new Date(y, m - 1 - i, 1);
        out.push(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`);
    }
    return out;
}

function getAllDistinctMonths() {
    const set = new Set([getCurrentMonthStr(), state.selectedMonth]);
    state.balances.forEach(b => {
        if (b.date && /^\d{4}-\d{2}/.test(b.date)) set.add(b.date.slice(0, 7));
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a));
}

// ─── Data Loading ─────────────────────────────────────────────────────────────
async function loadMabData(showToast = false) {
    try {
        const [accounts, balances] = await Promise.all([
            fetchMabAccounts(),
            fetchMabDailyBalances()
        ]);
        state.accounts = accounts;
        state.balances = balances;

        if (!state.calendarAccountId || !accounts.some(a => a.id === state.calendarAccountId)) {
            state.calendarAccountId = accounts[0]?.id || '';
        }
        if (state.historyAccountId !== 'ALL' && !accounts.some(a => a.id === state.historyAccountId)) {
            state.historyAccountId = 'ALL';
        }

        populateAccountSelects();
        renderAll();

        if (showToast && typeof Swal !== 'undefined') {
            Swal.fire({ icon: 'success', title: 'Refreshed', timer: 900, showConfirmButton: false, toast: true, position: 'top-end' });
        }
    } catch (err) {
        console.error('[MAB Load Error]', err);
        if (typeof Swal !== 'undefined') {
            Swal.fire('Error Loading MAB Data', err.message || 'Please check your connection.', 'error');
        }
    }
}

const _structuredAccountMenus = new Map();

function closeAllStructuredAccountDropdowns(exceptId = null) {
    _structuredAccountMenus.forEach((entry, id) => {
        if (id !== exceptId && entry.menu && !entry.menu.classList.contains('hidden')) {
            entry.menu.classList.add('hidden');
            entry.arrow?.classList.remove('rotate-180');
        }
    });
}

function renderStructuredDropdownTrigger(selectId) {
    const entry = _structuredAccountMenus.get(selectId);
    if (!entry) return;
    const { selectEl, triggerContent, includeAll } = entry;
    const val = selectEl.value;

    if (includeAll && (!val || val === 'ALL')) {
        triggerContent.innerHTML = `
            <div class="size-7 rounded-lg bg-primary/15 text-primary flex items-center justify-center shrink-0">
                <span class="material-symbols-outlined text-base">account_balance</span>
            </div>
            <div class="min-w-0 flex-1">
                <div class="text-xs font-black text-slate-900 dark:text-white truncate">All Bank Accounts</div>
                <div class="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">${state.accounts.length} linked account${state.accounts.length === 1 ? '' : 's'}</div>
            </div>
        `;
        return;
    }

    const acc = state.accounts.find(a => String(a.id) === String(val));
    if (!acc) {
        triggerContent.innerHTML = `
            <div class="size-7 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-400 flex items-center justify-center shrink-0">
                <span class="material-symbols-outlined text-base">account_balance</span>
            </div>
            <div class="min-w-0 flex-1">
                <div class="text-xs font-bold text-slate-400 truncate">${state.accounts.length === 0 ? 'No Bank Accounts Added' : 'Select Bank Account...'}</div>
            </div>
        `;
        return;
    }

    const typePill = acc.accountType === 'Current'
        ? '<span class="shrink-0 px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-500 border border-amber-500/25 text-[9px] font-bold">Current</span>'
        : '<span class="shrink-0 px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-500 border border-emerald-500/25 text-[9px] font-bold">Savings</span>';

    triggerContent.innerHTML = `
        ${renderBankLogoHtml(acc.bankId || acc.bankName, 'size-7', 'rounded-lg')}
        <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 min-w-0">
                <span class="text-xs font-black text-slate-900 dark:text-white truncate">${escapeHtml(acc.bankName)}</span>
                ${typePill}
            </div>
            <div class="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                ${escapeHtml(acc.accountHolder)} &bull; <span class="font-mono">${escapeHtml(acc.accountNumberMasked)}</span>
            </div>
        </div>
    `;
}

function renderStructuredDropdownList(selectId, searchTerm = '') {
    const entry = _structuredAccountMenus.get(selectId);
    if (!entry) return;
    const { selectEl, listEl, menu, arrow, includeAll } = entry;
    const term = String(searchTerm || '').trim().toLowerCase();

    const filtered = term
        ? state.accounts.filter(a => `${a.bankName} ${a.bankShort} ${a.accountHolder} ${a.accountLast4} ${a.accountType}`.toLowerCase().includes(term))
        : state.accounts;

    let html = '';
    if (includeAll && (!term || 'all bank accounts'.includes(term))) {
        const isAllSelected = !selectEl.value || selectEl.value === 'ALL';
        html += `
            <button type="button" data-acc-opt="ALL" class="w-full px-3 py-2 text-left transition-colors flex items-center gap-2.5 ${isAllSelected ? 'bg-primary/15' : 'hover:bg-primary/10'}">
                <div class="size-8 rounded-lg bg-primary/15 text-primary flex items-center justify-center shrink-0">
                    <span class="material-symbols-outlined text-lg">account_balance</span>
                </div>
                <div class="min-w-0 flex-1">
                    <div class="text-xs font-black text-slate-900 dark:text-white">All Bank Accounts</div>
                    <div class="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Show all ${state.accounts.length} bank accounts combined</div>
                </div>
                ${isAllSelected ? '<span class="material-symbols-outlined text-base text-primary shrink-0">check_circle</span>' : ''}
            </button>
        `;
    }

    if (filtered.length === 0) {
        html += `<div class="px-3 py-4 text-center text-xs text-slate-400 font-semibold">No matching bank accounts</div>`;
    } else {
        html += filtered.map(acc => {
            const isSelected = String(selectEl.value) === String(acc.id);
            const typePill = acc.accountType === 'Current'
                ? '<span class="shrink-0 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-500 border border-amber-500/25 text-[9px] font-bold">Current</span>'
                : '<span class="shrink-0 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-500 border border-emerald-500/25 text-[9px] font-bold">Savings</span>';
            return `
                <button type="button" data-acc-opt="${escapeHtml(acc.id)}" class="w-full px-3 py-2 text-left transition-colors flex items-center gap-2.5 ${isSelected ? 'bg-primary/15' : 'hover:bg-primary/10'}">
                    ${renderBankLogoHtml(acc.bankId || acc.bankName, 'size-8', 'rounded-lg')}
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span class="text-xs font-black text-slate-900 dark:text-white truncate">${escapeHtml(acc.bankName)}</span>
                            ${typePill}
                        </div>
                        <div class="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 truncate mt-0.5">
                            ${escapeHtml(acc.accountHolder)} &bull; <span class="font-mono">${escapeHtml(acc.accountNumberMasked)}</span>
                        </div>
                    </div>
                    ${isSelected ? '<span class="material-symbols-outlined text-base text-primary shrink-0">check_circle</span>' : ''}
                </button>
            `;
        }).join('');
    }

    listEl.innerHTML = html;
    listEl.querySelectorAll('button[data-acc-opt]').forEach(btn => {
        btn.onclick = () => {
            const chosen = btn.dataset.accOpt;
            selectEl.value = chosen;
            renderStructuredDropdownTrigger(selectId);
            menu.classList.add('hidden');
            arrow.classList.remove('rotate-180');
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        };
    });
}

function mountStructuredAccountSelect(selectId, { includeAll = false, widthClass = 'w-full sm:w-80' } = {}) {
    const selectEl = document.getElementById(selectId);
    if (!selectEl) return;

    let entry = _structuredAccountMenus.get(selectId);
    if (!entry) {
        const wrapper = document.createElement('div');
        wrapper.className = `relative ${widthClass} min-w-0`;
        wrapper.innerHTML = `
            <button type="button" class="mab-struct-trigger w-full px-3 py-2 rounded-lg border border-primary/25 bg-white dark:bg-[#1f1330] hover:border-primary/50 text-left flex items-center justify-between gap-2 transition-all shadow-sm cursor-pointer">
                <div class="mab-struct-content flex items-center gap-2.5 min-w-0 flex-1"></div>
                <span class="mab-struct-arrow material-symbols-outlined text-lg text-slate-400 shrink-0 transition-transform duration-200">expand_more</span>
            </button>
            <div class="mab-struct-menu hidden absolute left-0 top-full mt-1.5 w-full min-w-[270px] bg-white dark:bg-[#160d24] rounded-lg border border-primary/25 shadow-2xl z-50 overflow-hidden">
                <div class="mab-struct-search-wrap p-2 border-b border-primary/15 hidden">
                    <input type="text" placeholder="Search bank, holder or last 4..." class="mab-struct-search w-full px-2.5 py-1.5 rounded-md border border-primary/20 bg-slate-50 dark:bg-[#0d0814] text-xs font-semibold text-slate-800 dark:text-white outline-none focus:border-primary" />
                </div>
                <div class="mab-struct-list max-h-64 overflow-y-auto divide-y divide-primary/10"></div>
            </div>
        `;
        selectEl.parentNode.insertBefore(wrapper, selectEl.nextSibling);

        const trigger = wrapper.querySelector('.mab-struct-trigger');
        const triggerContent = wrapper.querySelector('.mab-struct-content');
        const arrow = wrapper.querySelector('.mab-struct-arrow');
        const menu = wrapper.querySelector('.mab-struct-menu');
        const searchWrap = wrapper.querySelector('.mab-struct-search-wrap');
        const searchInput = wrapper.querySelector('.mab-struct-search');
        const listEl = wrapper.querySelector('.mab-struct-list');

        entry = { selectEl, wrapper, trigger, triggerContent, arrow, menu, searchWrap, searchInput, listEl, includeAll };
        _structuredAccountMenus.set(selectId, entry);

        trigger.onclick = (e) => {
            e.stopPropagation();
            const isHidden = menu.classList.contains('hidden');
            closeAllStructuredAccountDropdowns(selectId);
            if (isHidden) {
                if (searchWrap) searchWrap.classList.toggle('hidden', state.accounts.length < 4);
                if (searchInput) searchInput.value = '';
                renderStructuredDropdownList(selectId, '');
                menu.classList.remove('hidden');
                arrow.classList.add('rotate-180');
                if (searchInput && state.accounts.length >= 4) setTimeout(() => searchInput.focus(), 40);
            } else {
                menu.classList.add('hidden');
                arrow.classList.remove('rotate-180');
            }
        };

        menu.onclick = (e) => e.stopPropagation();
        if (searchInput) {
            searchInput.oninput = () => renderStructuredDropdownList(selectId, searchInput.value);
        }
        selectEl.addEventListener('change', () => renderStructuredDropdownTrigger(selectId));
    }

    renderStructuredDropdownTrigger(selectId);
}

function populateAccountSelects() {
    const optsAll = ['<option value="ALL">All Bank Accounts</option>']
        .concat(state.accounts.map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.bankName)} · ${escapeHtml(a.accountNumberMasked)} (${escapeHtml(a.accountHolder)})</option>`))
        .join('');

    const optsSingle = state.accounts.length === 0
        ? '<option value="">No Bank Accounts Added</option>'
        : state.accounts.map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.bankName)} · ${escapeHtml(a.accountNumberMasked)} (${escapeHtml(a.accountHolder)})</option>`).join('');

    const ovSel = document.getElementById('mab-overview-account-filter');
    if (ovSel) {
        ovSel.innerHTML = optsAll;
        ovSel.value = state.overviewAccountFilter;
    }

    const histSel = document.getElementById('mab-history-account');
    if (histSel) {
        histSel.innerHTML = optsAll;
        histSel.value = state.historyAccountId;
        mountStructuredAccountSelect('mab-history-account', { includeAll: true, widthClass: 'w-full sm:w-80' });
    }

    const calSel = document.getElementById('mab-cal-account');
    if (calSel) {
        calSel.innerHTML = optsSingle;
        if (state.calendarAccountId) calSel.value = state.calendarAccountId;
        mountStructuredAccountSelect('mab-cal-account', { includeAll: false, widthClass: 'w-full lg:w-[26rem]' });
    }

    const modalSel = document.getElementById('mab-bal-account');
    if (modalSel) {
        const prev = modalSel.value;
        modalSel.innerHTML = optsSingle;
        if (prev && state.accounts.some(a => a.id === prev)) modalSel.value = prev;
        mountStructuredAccountSelect('mab-bal-account', { includeAll: false, widthClass: 'w-full' });
    }
}

// ─── Render Pipeline ──────────────────────────────────────────────────────────
function renderAll() {
    const calculated = getAllCalculatedForMonth(state.selectedMonth);

    if (state.activeTab === 'overview') {
        renderOverviewKPIs(calculated);
        renderSmartAlerts(calculated);
        renderOverviewSummaryTable(calculated);
        renderCharts(calculated);
    } else if (state.activeTab === 'accounts') {
        renderAccountCards(calculated);
    } else if (state.activeTab === 'history') {
        renderHistoryTab(calculated);
    } else if (state.activeTab === 'calendar') {
        renderCalendarTab(calculated);
    } else if (state.activeTab === 'reports') {
        renderReportsTab(calculated);
    }
}

function renderOverviewSummaryTable(calculated) {
    const wrap = document.getElementById('mab-overview-summary-wrap');
    const tbody = document.getElementById('mab-overview-summary-tbody');
    if (!wrap || !tbody) return;
    if (calculated.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-8 text-center text-slate-400 font-bold">No bank accounts added yet. Click "Add Bank Account" to get started.</td></tr>`;
        return;
    }
    tbody.innerHTML = calculated.map(({ account, metrics }) => {
        const badgeStyles = metrics.status === 'ACHIEVED'
            ? 'bg-emerald-500/15 text-emerald-500'
            : (metrics.status === 'AT_RISK' ? 'bg-amber-500/15 text-amber-500' : 'bg-rose-500/15 text-rose-500');
        const maintainTxt = metrics.remainingRequiredTotal <= 0.01
            ? 'Secured ✓'
            : (metrics.isMathematicallyImpossible ? 'Impossible' : `${formatINR(metrics.requiredRemainingDailyAvg)}/d`);
        return `
            <tr class="hover:bg-primary/5 transition-colors cursor-pointer whitespace-nowrap" onclick="window.openAccountCardTab('${escapeHtml(account.id)}')">
                <td class="px-4 py-3 whitespace-nowrap">
                    <div class="flex items-center gap-2.5">
                        ${renderBankLogoHtml(account.bankId || account.bankName, 'size-8', 'rounded-xl')}
                        <div class="whitespace-nowrap">
                            <div class="font-bold text-slate-900 dark:text-white">${escapeHtml(account.bankName)}</div>
                            <div class="text-[10px] font-mono text-slate-400">${escapeHtml(account.accountNumberMasked)} · ${escapeHtml(account.accountHolder)}</div>
                        </div>
                    </div>
                </td>
                <td class="px-4 py-3 text-right font-mono font-bold">${formatINR(metrics.requiredMab)}</td>
                <td class="px-4 py-3 text-right font-mono font-black text-primary">${formatINR(metrics.currentActualMab)}</td>
                <td class="px-4 py-3 text-right font-mono font-bold">${formatINR(metrics.currentAvailableBalance)}</td>
                <td class="px-4 py-3 text-right font-mono font-black ${metrics.isMathematicallyImpossible ? 'text-rose-500' : 'text-slate-900 dark:text-white'}">${escapeHtml(maintainTxt)}</td>
                <td class="px-4 py-3 text-center"><span class="px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${badgeStyles}">${escapeHtml(metrics.statusLabel)}</span></td>
            </tr>
        `;
    }).join('');
}

function renderOverviewKPIs(calculated) {
    const totalAcc = calculated.length;
    let totalMab = 0;
    let totalRequired = 0;
    let totalShortfall = 0;
    let totalMonthlyCumShortfall = 0;
    let meetingCount = 0;
    let belowCount = 0;
    let savingsCount = 0;
    let currentCount = 0;

    calculated.forEach(({ account, metrics }) => {
        if (account.accountType === 'Current') currentCount++;
        else savingsCount++;

        totalMab += metrics.currentActualMab;
        totalRequired += metrics.requiredMab;
        totalShortfall += metrics.mabShortfall;
        totalMonthlyCumShortfall += metrics.remainingRequiredTotal;

        if (metrics.status === 'ACHIEVED') meetingCount++;
        else belowCount++;
    });

    const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setText('kpi-total-accounts', String(totalAcc));
    setText('kpi-accounts-sub', `${savingsCount} Savings · ${currentCount} Current`);
    setText('kpi-total-mab', formatINR(totalMab));
    setText('kpi-total-mab-sub', `${formatMonthLabel(state.selectedMonth)} (${getDaysInMonth(state.selectedMonth)} days)`);
    setText('kpi-meeting-mab', String(meetingCount));
    setText('kpi-meeting-sub', totalAcc > 0 ? `${Math.round((meetingCount / totalAcc) * 100)}% meeting MAB` : 'No accounts');
    setText('kpi-below-mab', String(belowCount));
    const atRiskCount = calculated.filter(x => x.metrics.status === 'AT_RISK').length;
    const criticalCount = calculated.filter(x => x.metrics.status === 'NOT_ACHIEVED').length;
    setText('kpi-below-sub', `${atRiskCount} at risk · ${criticalCount} critical`);
    setText('kpi-total-required', formatINR(totalRequired));
    setText('kpi-total-required-sub', `Monthly sum: ${formatINR(totalRequired * getDaysInMonth(state.selectedMonth))}`);
    setText('kpi-total-shortfall', formatINR(totalShortfall));
    setText('kpi-total-shortfall-sub', `Cum. day bal needed: ${formatINR(totalMonthlyCumShortfall)}`);
}

function renderSmartAlerts(calculated) {
    const section = document.getElementById('mab-alerts-section');
    const listEl = document.getElementById('mab-alerts-list');
    const subEl = document.getElementById('mab-alerts-subtitle');
    if (!section || !listEl) return;

    if (calculated.length === 0) {
        section.classList.add('hidden');
        return;
    }

    const alerts = generateSmartAlerts(calculated, state.selectedMonth, toLocalISODate());
    if (alerts.length === 0) {
        section.classList.add('hidden');
        return;
    }

    section.classList.remove('hidden');
    if (subEl) subEl.textContent = `${alerts.length} active alert(s) for ${formatMonthLabel(state.selectedMonth)}`;

    if (!state.alertsExpanded) {
        listEl.classList.add('hidden');
        return;
    }
    listEl.classList.remove('hidden');

    listEl.innerHTML = alerts.map(al => {
        const tone = al.severity === 'critical'
            ? 'bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-300'
            : (al.severity === 'warning'
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300'
                : 'bg-blue-500/10 border-blue-500/30 text-blue-700 dark:text-blue-300');
        const icon = al.severity === 'critical' ? 'error' : (al.severity === 'warning' ? 'warning' : 'schedule');
        return `
            <div class="rounded-xl border p-3 ${tone} flex flex-col justify-between gap-2">
                <div class="flex items-start gap-2">
                    <span class="material-symbols-outlined text-base shrink-0 mt-0.5">${icon}</span>
                    <div class="min-w-0">
                        <p class="text-xs font-extrabold leading-snug">${escapeHtml(al.title)}</p>
                        <p class="text-[11px] opacity-90 mt-0.5 leading-snug">${escapeHtml(al.message)}</p>
                    </div>
                </div>
                <div class="flex items-center justify-end gap-2">
                    <button onclick="window.openMabBalanceModal('${escapeHtml(al.accountId)}', '${toLocalISODate()}')" class="px-2.5 py-1 rounded-lg bg-white/70 dark:bg-black/25 text-[10px] font-black uppercase tracking-wider hover:opacity-80 transition-opacity">
                        Update Balance
                    </button>
                </div>
            </div>
        `;
    }).join('');
}

function renderAccountCards(calculated) {
    const grid = document.getElementById('mab-account-cards-grid');
    if (!grid) return;

    if (state.accounts.length === 0) {
        grid.innerHTML = `
            <div class="lg:col-span-2 glass-card rounded-3xl p-8 sm:p-12 text-center flex flex-col items-center justify-center gap-4">
                <div class="size-16 rounded-3xl bg-primary/15 text-primary flex items-center justify-center border border-primary/25 shadow-lg shadow-primary/15">
                    <span class="material-symbols-outlined text-4xl">assured_workload</span>
                </div>
                <div class="max-w-md space-y-1.5">
                    <h3 class="text-lg font-black text-slate-900 dark:text-white">No Bank Accounts Added Yet</h3>
                    <p class="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                        Add your Savings or Current bank accounts with their Monthly Average Balance (MAB) targets, then enter daily closing balances to track exact MAB, projections, shortfall & daily targets.
                    </p>
                </div>
                ${isMabAdmin() ? `
                <button onclick="window.openMabAccountModal()" class="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-gradient-to-r from-primary to-purple-600 text-white font-black text-xs uppercase tracking-wider shadow-xl shadow-primary/25 hover:opacity-95 transition-all">
                    <span class="material-symbols-outlined text-lg">add_business</span>
                    <span>Add Your First Bank Account</span>
                </button>` : '<p class="text-xs font-bold text-amber-500">Admin access required to add bank accounts.</p>'}
            </div>
        `;
        return;
    }

    const filtered = calculated.filter(({ account, metrics }) => {
        if (state.overviewAccountFilter !== 'ALL' && account.id !== state.overviewAccountFilter) return false;
        if (state.overviewStatusFilter !== 'ALL' && metrics.status !== state.overviewStatusFilter) return false;
        return true;
    });

    if (filtered.length === 0) {
        grid.innerHTML = `
            <div class="lg:col-span-2 glass-card rounded-2xl p-8 text-center text-xs font-bold text-slate-500 dark:text-slate-400">
                No bank accounts match the selected filter criteria.
            </div>
        `;
        return;
    }

    grid.innerHTML = filtered.map(({ account, metrics }) => {
        const bankTheme = getBankTheme(account.bankId || account.bankName);
        const badgeStyles = metrics.status === 'ACHIEVED'
            ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30'
            : (metrics.status === 'AT_RISK'
                ? 'bg-amber-500/15 text-amber-500 border-amber-500/30'
                : 'bg-rose-500/15 text-rose-500 border-rose-500/30');
        const barColor = metrics.status === 'ACHIEVED'
            ? 'bg-emerald-500'
            : (metrics.status === 'AT_RISK' ? 'bg-amber-500' : 'bg-rose-500');

        const isSurplus = metrics.mabSurplus > 0.01;
        const shortSurplusLabel = isSurplus ? 'Surplus' : 'Shortfall';
        const shortSurplusVal = isSurplus ? `+${formatINR(metrics.mabSurplus)}` : `-${formatINR(metrics.mabShortfall)}`;
        const shortSurplusColor = isSurplus ? 'text-emerald-500' : 'text-rose-500';
        const barWidth = Math.min(100, Math.max(0, metrics.achievementPct));

        let calcHeadlineHtml = '';
        if (metrics.remainingRequiredTotal <= 0.01) {
            calcHeadlineHtml = `
                <div class="rounded-xl bg-emerald-500/15 border border-emerald-500/30 p-3 text-emerald-600 dark:text-emerald-300 flex items-center gap-2.5">
                    <span class="material-symbols-outlined text-xl shrink-0">verified</span>
                    <div>
                        <p class="text-xs font-black">Monthly Target Already Secured!</p>
                        <p class="text-[11px] opacity-90">Required balance total (${formatINR(metrics.totalRequiredMonthlyBalance)}) is already covered by accumulated closing balances (${formatINR(metrics.accumulatedBalanceTotal)}).</p>
                    </div>
                </div>
            `;
        } else if (metrics.isMathematicallyImpossible) {
            calcHeadlineHtml = `
                <div class="rounded-xl bg-rose-500/15 border border-rose-500/35 p-3 text-rose-600 dark:text-rose-300 flex items-center gap-2.5">
                    <span class="material-symbols-outlined text-xl shrink-0">block</span>
                    <div>
                        <p class="text-xs font-black">Target Mathematically Impossible for ${escapeHtml(formatMonthLabel(metrics.monthStr))}</p>
                        <p class="text-[11px] opacity-90">0 remaining days left in this month. Shortfall total: ${formatINR(metrics.remainingRequiredTotal)} (${formatINR(metrics.mabShortfall)} MAB short).</p>
                    </div>
                </div>
            `;
        } else {
            const highWarn = metrics.isUnusuallyHighDailyReq
                ? `<span class="ml-1.5 px-1.5 py-0.5 rounded-md bg-rose-500/20 text-rose-400 text-[9.5px] font-bold">High</span>`
                : '';
            calcHeadlineHtml = `
                <div class="mab-bank-headline rounded-xl p-3 flex items-center justify-between gap-3">
                    <div class="min-w-0 flex-1">
                        <p class="mab-bank-text text-[11px] font-bold flex items-center flex-wrap leading-tight">Required daily closing balance (${metrics.remainingDays}d left) ${highWarn}</p>
                        <p class="text-[10.5px] text-slate-600 dark:text-slate-300 mt-1 leading-snug">Maintain daily from today to hit ${formatINR(metrics.requiredMab)} MAB.</p>
                    </div>
                    <div class="text-right shrink-0 pl-2 border-l" style="border-color: rgba(${bankTheme.rgb}, 0.25);">
                        <p class="text-base sm:text-xl font-black text-slate-900 dark:text-white leading-none">${formatINR(metrics.requiredRemainingDailyAvg)}</p>
                        <p class="text-[10px] font-bold text-slate-400 mt-0.5">per day</p>
                    </div>
                </div>
            `;
        }

        const defaultSimAmt = Math.round(metrics.currentAvailableBalance || metrics.requiredMab || 0);
        const initialSim = simulateWhatIfMab(metrics, defaultSimAmt);

        return `
            <article class="mab-themed-card rounded-3xl p-4 sm:p-5 flex flex-col gap-4" style="--bank-rgb: ${bankTheme.rgb}; --bank-color: ${bankTheme.color};">
                <!-- Card Header -->
                <div class="flex flex-col gap-2.5">
                    <div class="flex items-center justify-between gap-2.5">
                        <div class="flex items-center gap-3 min-w-0 flex-1">
                            ${renderBankLogoHtml(account.bankId || account.bankName, 'size-11', 'rounded-2xl')}
                            <div class="min-w-0 flex-1">
                                <h3 class="text-sm sm:text-base font-black text-slate-900 dark:text-white truncate">${escapeHtml(account.bankName)}</h3>
                                <p class="text-xs font-bold text-slate-500 dark:text-slate-300 truncate">${escapeHtml(account.accountHolder)}</p>
                            </div>
                        </div>
                        <span class="px-2.5 py-1 rounded-full text-[10.5px] font-bold border shrink-0 whitespace-nowrap ${badgeStyles}">
                            ${escapeHtml(metrics.statusLabel)}
                        </span>
                    </div>

                    <div class="mab-bank-meta-strip flex items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-[11px]">
                        <div class="flex items-center gap-2 min-w-0">
                            <span class="mab-bank-pill px-2 py-0.5 rounded-md text-[10px] font-bold shrink-0">${escapeHtml(account.accountType)}</span>
                            <span class="font-mono font-bold text-slate-600 dark:text-slate-200 flex items-center gap-1 truncate">
                                <span class="mab-bank-text material-symbols-outlined text-[13px] shrink-0">lock</span>
                                <span>${escapeHtml(account.accountNumberMasked)}</span>
                            </span>
                        </div>
                        <span class="font-bold text-slate-400 whitespace-nowrap shrink-0">${metrics.remainingDays} / ${metrics.daysInMonth} days left</span>
                    </div>
                </div>

                <!-- Primary Metrics Grid -->
                <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    <div class="rounded-2xl bg-slate-50/90 dark:bg-white/[0.04] border p-2.5" style="border-color: rgba(${bankTheme.rgb}, 0.18);">
                        <p class="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">Required MAB</p>
                        <p class="text-sm sm:text-base font-black text-slate-900 dark:text-white mt-0.5">${formatINR(metrics.requiredMab)}</p>
                        <p class="text-[9.5px] text-slate-400">Min: ${formatINR(metrics.minMabRequirement)}</p>
                    </div>

                    <div class="rounded-2xl bg-slate-50/90 dark:bg-white/[0.04] border p-2.5" style="border-color: rgba(${bankTheme.rgb}, 0.25);">
                        <p class="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">Current actual MAB</p>
                        <p class="mab-bank-text text-sm sm:text-base font-black mt-0.5">${formatINR(metrics.currentActualMab)}</p>
                        <p class="text-[9.5px] text-slate-400">${metrics.recordedDaysCount}/${metrics.daysInMonth} days (missing = ₹0)</p>
                    </div>

                    <div class="rounded-2xl bg-slate-50 dark:bg-white/[0.04] border border-primary/10 p-2.5">
                        <p class="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">Available balance</p>
                        <p class="text-sm sm:text-base font-black text-slate-900 dark:text-white mt-0.5">${formatINR(metrics.currentAvailableBalance)}</p>
                        <p class="text-[9.5px] text-slate-400">${metrics.latestEntryDate ? `Closing on ${metrics.latestEntryDate}` : 'No entry this month'}</p>
                    </div>

                    <div class="rounded-2xl bg-slate-50 dark:bg-white/[0.04] border border-primary/10 p-2.5">
                        <p class="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">${shortSurplusLabel}</p>
                        <p class="text-sm sm:text-base font-black ${shortSurplusColor} mt-0.5">${shortSurplusVal}</p>
                        <p class="text-[9.5px] text-slate-400">Avg pace: ${formatINR(metrics.mabPaceToDate)}</p>
                    </div>

                    <div class="rounded-2xl bg-slate-50 dark:bg-white/[0.04] border border-primary/10 p-2.5">
                        <p class="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">Projected MAB <span class="text-[9px] px-1 py-0.2 rounded bg-purple-500/20 text-purple-400">Est.</span></p>
                        <p class="text-sm sm:text-base font-black text-slate-900 dark:text-white mt-0.5">${formatINR(metrics.projectedMonthEndMab)}</p>
                        <p class="text-[9.5px] text-slate-400">Assumes latest bal stays</p>
                    </div>

                    <div class="rounded-2xl bg-slate-50 dark:bg-white/[0.04] border border-primary/10 p-2.5">
                        <p class="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">MAB achievement</p>
                        <p class="text-sm sm:text-base font-black text-slate-900 dark:text-white mt-0.5">${metrics.achievementPct.toFixed(1)}%</p>
                        <p class="text-[9.5px] text-slate-400">Est. EOM: ${metrics.projectedAchievementPct.toFixed(1)}%</p>
                    </div>
                </div>

                <!-- Progress Bar -->
                <div>
                    <div class="relative h-5 w-full rounded-full bg-slate-200 dark:bg-white/10 overflow-hidden flex items-center justify-center">
                        <div class="absolute left-0 top-0 bottom-0 ${barColor} rounded-full transition-all duration-500" style="width:${barWidth}%"></div>
                        <span class="relative z-10 px-2 py-0.5 rounded-full text-[10px] font-black tracking-wide leading-none ${barWidth >= 60 ? 'text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.65)]' : 'bg-slate-900/65 text-white'}">${metrics.achievementPct.toFixed(1)}%${metrics.achievementPct >= 100 ? ' · Achieved' : ''}</span>
                    </div>
                </div>

                <!-- Smart "How Much Should I Maintain?" Calculator -->
                <div class="rounded-2xl bg-slate-100/80 dark:bg-[#12091e] border border-primary/20 p-3.5 space-y-2.5">
                    <div class="flex items-center justify-between gap-2 pb-1 border-b border-primary/10">
                        <h4 class="text-xs font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                            <span class="material-symbols-outlined text-base text-primary">calculate</span>
                            <span>How much should I maintain?</span>
                        </h4>
                        <span class="px-2 py-0.5 rounded-lg bg-primary/10 text-primary text-[10px] font-bold whitespace-nowrap">
                            ${metrics.daysInMonth}d target: ${formatINR(metrics.totalRequiredMonthlyBalance)}
                        </span>
                    </div>

                    <div class="grid grid-cols-3 gap-2 text-[11px]">
                        <div class="rounded-xl bg-white dark:bg-white/[0.04] px-2.5 py-2 border border-primary/10 flex flex-col justify-between">
                            <span class="text-[10px] text-slate-400 font-semibold whitespace-nowrap truncate">Accumulated</span>
                            <span class="font-black text-slate-900 dark:text-white text-xs sm:text-[13px] mt-0.5">${formatINR(metrics.accumulatedBalanceTotal)}</span>
                        </div>
                        <div class="rounded-xl bg-white dark:bg-white/[0.04] px-2.5 py-2 border border-primary/10 flex flex-col justify-between">
                            <span class="text-[10px] text-slate-400 font-semibold whitespace-nowrap truncate">Remaining req.</span>
                            <span class="font-black text-amber-500 text-xs sm:text-[13px] mt-0.5">${formatINR(metrics.remainingRequiredTotal)}</span>
                        </div>
                        <div class="rounded-xl bg-white dark:bg-white/[0.04] px-2.5 py-2 border border-primary/10 flex flex-col justify-between">
                            <span class="text-[10px] text-slate-400 font-semibold whitespace-nowrap truncate">Days left</span>
                            <span class="font-black text-slate-900 dark:text-white text-xs sm:text-[13px] mt-0.5">${metrics.remainingDays} days</span>
                        </div>
                    </div>

                    ${calcHeadlineHtml}

                    <!-- Interactive What-If Check -->
                    <div class="rounded-xl bg-white dark:bg-white/[0.04] border border-primary/15 px-3 py-2 flex items-center justify-between gap-2">
                        <div class="flex items-center gap-1.5 shrink-0">
                            <label class="text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap">If I keep ₹</label>
                            <input type="number" min="0" value="${defaultSimAmt}" data-sim-account="${escapeHtml(account.id)}" class="mab-whatif-input w-20 sm:w-24 h-7 px-2 rounded-lg border border-primary/30 bg-slate-50 dark:bg-[#1f1330] text-xs font-black text-slate-900 dark:text-white focus:ring-primary text-right" />
                            <span class="text-[10.5px] text-slate-400 font-semibold">/day</span>
                        </div>
                        <div id="mab-whatif-result-${escapeHtml(account.id)}" class="text-[10.5px] sm:text-[11px] font-bold text-right truncate ${initialSim.willAchieve ? 'text-emerald-500' : 'text-rose-500'}">
                            Proj: ${formatINR(initialSim.projectedMab)} (${initialSim.willAchieve ? 'Achievable ✓' : 'Below target ✗'})
                        </div>
                    </div>
                </div>

                <!-- Card Actions -->
                <div class="flex flex-col gap-2 pt-2 border-t border-primary/10">
                    <div class="text-[10px] text-slate-400 font-medium truncate" title="${escapeHtml(account.notes || account.calculationCycle)}">
                        ${escapeHtml(account.calculationCycle || 'Calendar Month')}
                    </div>
                    <div class="grid grid-cols-4 gap-1.5 sm:gap-2 w-full">
                        <button onclick="window.openMabBalanceModal('${escapeHtml(account.id)}', '${toLocalISODate()}')" class="w-full h-9 inline-flex items-center justify-center gap-1 px-1.5 rounded-xl bg-emerald-600/15 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-600 hover:text-white text-[10.5px] sm:text-[11px] font-bold transition-colors whitespace-nowrap">
                            <span class="material-symbols-outlined text-[15px] shrink-0">add_chart</span>
                            <span class="truncate">Update Bal</span>
                        </button>
                        <button onclick="window.jumpToAccountCalendar('${escapeHtml(account.id)}')" class="w-full h-9 inline-flex items-center justify-center gap-1 px-1.5 rounded-xl bg-primary/15 text-primary hover:bg-primary hover:text-white text-[10.5px] sm:text-[11px] font-bold transition-colors whitespace-nowrap">
                            <span class="material-symbols-outlined text-[15px] shrink-0">calendar_month</span>
                            <span class="truncate">Calendar</span>
                        </button>
                        <button onclick="window.openMabAccountModal('${escapeHtml(account.id)}')" class="w-full h-9 inline-flex items-center justify-center gap-1 px-1.5 rounded-xl bg-slate-100 dark:bg-white/10 text-slate-600 dark:text-slate-200 hover:bg-primary hover:text-white text-[10.5px] sm:text-[11px] font-bold transition-colors whitespace-nowrap" title="Edit Account">
                            <span class="material-symbols-outlined text-[15px] shrink-0">edit</span>
                            <span class="truncate">Edit</span>
                        </button>
                        <button onclick="window.confirmDeleteMabAccount('${escapeHtml(account.id)}')" class="w-full h-9 inline-flex items-center justify-center gap-1 px-1.5 rounded-xl bg-rose-500/10 text-rose-500 hover:bg-rose-500 hover:text-white text-[10.5px] sm:text-[11px] font-bold transition-colors whitespace-nowrap" title="Delete Account">
                            <span class="material-symbols-outlined text-[15px] shrink-0">delete</span>
                            <span class="truncate">Delete</span>
                        </button>
                    </div>
                </div>
            </article>
        `;
    }).join('');

    // Wire interactive What-If inputs inside cards
    grid.querySelectorAll('.mab-whatif-input').forEach(inp => {
        inp.addEventListener('input', () => {
            const accId = inp.dataset.simAccount;
            const item = calculated.find(x => x.account.id === accId);
            const resEl = document.getElementById(`mab-whatif-result-${accId}`);
            if (!item || !resEl) return;
            const sim = simulateWhatIfMab(item.metrics, inp.value);
            resEl.className = `text-[10.5px] sm:text-[11px] font-bold text-right truncate ${sim.willAchieve ? 'text-emerald-500' : 'text-rose-500'}`;
            resEl.textContent = `Proj: ${formatINR(sim.projectedMab)} (${sim.willAchieve ? 'Achievable ✓' : 'Below target ✗'})`;
        });
    });
}

function renderCharts(calculated) {
    const wrapper = document.getElementById('mab-charts-wrapper');
    if (!wrapper) return;
    if (calculated.length === 0) {
        wrapper.classList.add('hidden');
        return;
    }
    wrapper.classList.remove('hidden');

    if (typeof Chart === 'undefined') return;
    const isDark = document.documentElement.classList.contains('dark');
    const tickColor = isDark ? '#cbd5e1' : '#475569';
    const gridColor = isDark ? 'rgba(168, 85, 247, 0.12)' : 'rgba(127, 19, 236, 0.08)';

    // Chart 1: Comparison Bar Chart
    const compCtx = document.getElementById('mab-comparison-chart')?.getContext('2d');
    if (compCtx) {
        if (state.charts.comparison) state.charts.comparison.destroy();
        state.charts.comparison = new Chart(compCtx, {
            type: 'bar',
            data: {
                labels: calculated.map(x => `${x.account.bankShort || x.account.bankName} (${x.account.accountLast4 || 'XXXX'})`),
                datasets: [
                    {
                        label: 'Actual MAB',
                        data: calculated.map(x => x.metrics.currentActualMab),
                        backgroundColor: '#7f13ec',
                        borderRadius: 6
                    },
                    {
                        label: 'Projected Est.',
                        data: calculated.map(x => x.metrics.projectedMonthEndMab),
                        backgroundColor: '#10b981',
                        borderRadius: 6
                    },
                    {
                        label: 'Required MAB',
                        data: calculated.map(x => x.metrics.requiredMab),
                        backgroundColor: '#f59e0b',
                        borderRadius: 6
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { labels: { color: tickColor, boxWidth: 12, boxHeight: 8, padding: 10, font: { weight: 'bold', size: 10 } } } },
                scales: {
                    x: { ticks: { color: tickColor, font: { size: 10 } }, grid: { display: false } },
                    y: { ticks: { color: tickColor, font: { size: 10 }, callback: v => '₹' + Number(v).toLocaleString('en-IN') }, grid: { color: gridColor } }
                }
            }
        });
    }

    // Chart 2: 6-Month Portfolio Actual vs Required MAB Trend
    const trendCtx = document.getElementById('mab-trend-chart')?.getContext('2d');
    if (trendCtx) {
        if (state.charts.trend) state.charts.trend.destroy();
        const months = getRecentMonthsList(6, state.selectedMonth);
        const todayStr = toLocalISODate();
        const actualSeries = [];
        const targetSeries = [];

        months.forEach(mStr => {
            let sumActual = 0;
            let sumReq = 0;
            state.accounts.forEach(acc => {
                const mRes = calculateAccountMAB(acc, getBalanceMapByAccountMonth(acc.id, mStr), mStr, todayStr);
                sumActual += mRes.currentActualMab;
                sumReq += mRes.requiredMab;
            });
            actualSeries.push(round2(sumActual));
            targetSeries.push(round2(sumReq));
        });

        state.charts.trend = new Chart(trendCtx, {
            type: 'line',
            data: {
                labels: months.map(m => formatMonthLabel(m)),
                datasets: [
                    {
                        label: 'Combined Actual MAB',
                        data: actualSeries,
                        borderColor: '#a855f7',
                        backgroundColor: 'rgba(168, 85, 247, 0.16)',
                        fill: true,
                        tension: 0.35,
                        borderWidth: 2.5,
                        pointRadius: 4
                    },
                    {
                        label: 'Combined Target MAB',
                        data: targetSeries,
                        borderColor: '#f59e0b',
                        borderDash: [5, 5],
                        fill: false,
                        tension: 0.2,
                        borderWidth: 2,
                        pointRadius: 3
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { labels: { color: tickColor, boxWidth: 12, boxHeight: 8, padding: 10, font: { weight: 'bold', size: 10 } } } },
                scales: {
                    x: { ticks: { color: tickColor, font: { size: 10 } }, grid: { display: false } },
                    y: { ticks: { color: tickColor, font: { size: 10 }, callback: v => '₹' + Number(v).toLocaleString('en-IN') }, grid: { color: gridColor } }
                }
            }
        });
    }
}

// ─── TAB 2: DAILY BALANCE HISTORY ─────────────────────────────────────────────
function renderHistoryTab(calculated) {
    const tbody = document.getElementById('mab-history-tbody');
    const statsBar = document.getElementById('mab-history-stats-bar');
    if (!tbody || !statsBar) return;

    const targetList = state.historyAccountId === 'ALL'
        ? calculated
        : calculated.filter(x => x.account.id === state.historyAccountId);

    const rows = [];
    let totalRecordedDays = 0;
    let totalMissingDays = 0;
    let totalAccumulated = 0;
    let totalReqSum = 0;

    targetList.forEach(({ account, metrics }) => {
        totalRecordedDays += metrics.recordedDaysCount;
        totalMissingDays += metrics.missingPassedDaysCount;
        totalAccumulated += metrics.accumulatedBalanceTotal;
        totalReqSum += metrics.requiredMab;

        let runningSum = 0;
        metrics.dailyGrid.forEach((cell, idx) => {
            runningSum += cell.closingBalance;
            const paceAvg = round2(runningSum / (idx + 1));

            if (!cell.hasEntry && (!state.historyShowMissing || cell.isFuture)) return;
            rows.push({
                account,
                metrics,
                cell,
                runningSum: round2(runningSum),
                paceAvg
            });
        });
    });

    const search = state.historySearch.trim().toLowerCase();
    const visibleRows = search
        ? rows.filter(r =>
            r.cell.date.includes(search) ||
            r.account.bankName.toLowerCase().includes(search) ||
            String(r.account.accountNumberMasked || '').toLowerCase().includes(search) ||
            r.account.accountHolder.toLowerCase().includes(search) ||
            String(r.cell.entry?.remarks || '').toLowerCase().includes(search))
        : rows;

    // Sort newest date first
    visibleRows.sort((a, b) => b.cell.date.localeCompare(a.cell.date) || a.account.bankName.localeCompare(b.account.bankName));

    statsBar.innerHTML = `
        <div class="glass-card rounded-xl px-3 py-2 flex items-center justify-between gap-2">
            <span class="text-[10px] font-black uppercase text-slate-400">Recorded Days</span>
            <p class="text-sm font-black text-emerald-500">${totalRecordedDays}</p>
        </div>
        <div class="glass-card rounded-xl px-3 py-2 flex items-center justify-between gap-2">
            <span class="text-[10px] font-black uppercase text-slate-400">Missing Days (₹0)</span>
            <p class="text-sm font-black text-rose-500">${totalMissingDays}</p>
        </div>
        <div class="glass-card rounded-xl px-3 py-2 flex items-center justify-between gap-2">
            <span class="text-[10px] font-black uppercase text-slate-400">Accumulated Total</span>
            <p class="text-sm font-black text-slate-900 dark:text-white">${formatINR(totalAccumulated)}</p>
        </div>
        <div class="glass-card rounded-xl px-3 py-2 flex items-center justify-between gap-2">
            <span class="text-[10px] font-black uppercase text-slate-400">Combined Target MAB</span>
            <p class="text-sm font-black text-primary">${formatINR(totalReqSum)}</p>
        </div>
    `;

    const pageInfoEl = document.getElementById('mab-history-page-info');
    const pageCtrlEl = document.getElementById('mab-history-page-controls');
    const totalRows = visibleRows.length;

    if (totalRows === 0) {
        tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400 font-bold">No daily balance records match this view.</td></tr>`;
        if (pageInfoEl) pageInfoEl.textContent = 'Showing 0 entries';
        if (pageCtrlEl) pageCtrlEl.innerHTML = '';
        return;
    }

    const pageSize = state.historyPageSize || 60;
    const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
    if (state.historyPage > totalPages) state.historyPage = totalPages;
    if (state.historyPage < 1) state.historyPage = 1;
    const startIdx = (state.historyPage - 1) * pageSize;
    const endIdx = Math.min(startIdx + pageSize, totalRows);
    const pagedRows = visibleRows.slice(startIdx, endIdx);

    tbody.innerHTML = pagedRows.map(({ account, metrics, cell, runningSum, paceAvg }) => {
        const balBadge = cell.hasEntry
            ? (cell.closingBalance >= metrics.requiredMab
                ? '<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-black bg-emerald-500/15 text-emerald-500">≥ Target</span>'
                : '<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-black bg-amber-500/15 text-amber-500">&lt; Target</span>')
            : '<span class="px-1.5 py-0.5 rounded-full text-[9.5px] font-black bg-rose-500/15 text-rose-500">Missing (₹0)</span>';

        const rawRemark = String(cell.entry?.remarks || '').trim();
        const shortStatus = !cell.hasEntry
            ? 'Missing'
            : (rawRemark.toLowerCase().includes('add entry') ? 'Add Entry Sync' : (rawRemark || 'Recorded'));

        return `
            <tr class="hover:bg-primary/5 transition-colors whitespace-nowrap">
                <td class="px-2.5 py-1.5 font-mono font-bold text-slate-800 dark:text-slate-200">
                    ${escapeHtml(cell.date)}${cell.isToday ? '<span class="ml-1.5 px-1.5 py-0.2 rounded bg-primary/20 text-primary text-[9px] font-black">TODAY</span>' : ''}
                </td>
                <td class="px-2.5 py-1.5">
                    <div class="flex items-center gap-2 whitespace-nowrap">
                        ${renderBankLogoHtml(account.bankId || account.bankName, 'size-5', 'rounded-md')}
                        <span class="font-bold text-slate-900 dark:text-white">${escapeHtml(account.bankName)}</span>
                    </div>
                </td>
                <td class="px-2.5 py-1.5 font-mono text-[11px] font-semibold text-slate-500 dark:text-slate-300">
                    ${escapeHtml(account.accountNumberMasked || '—')}
                </td>
                <td class="px-2.5 py-1.5 font-semibold text-slate-700 dark:text-slate-200">
                    ${escapeHtml(account.accountHolder || '—')}
                </td>
                <td class="px-2.5 py-1.5 text-right font-mono font-black ${cell.hasEntry ? 'text-slate-900 dark:text-white' : 'text-rose-500'}">
                    ${formatINR(cell.closingBalance)}
                </td>
                <td class="px-2.5 py-1.5 text-right font-mono font-bold text-slate-600 dark:text-slate-300">${formatINR(runningSum)}</td>
                <td class="px-2.5 py-1.5 text-right font-mono font-bold text-primary">${formatINR(paceAvg)}</td>
                <td class="px-2.5 py-1.5">
                    <div class="flex items-center gap-1.5 whitespace-nowrap">
                        ${balBadge}
                        <span class="text-[11px] text-slate-500 dark:text-slate-400">${escapeHtml(shortStatus)}</span>
                    </div>
                </td>
            </tr>
        `;
    }).join('');

    if (pageInfoEl) {
        pageInfoEl.textContent = `Showing ${startIdx + 1}–${endIdx} of ${totalRows} entries (Page ${state.historyPage} / ${totalPages})`;
    }
    if (pageCtrlEl) {
        if (totalPages <= 1) {
            pageCtrlEl.innerHTML = '';
        } else {
            const pages = [];
            for (let p = 1; p <= totalPages; p++) {
                if (p === 1 || p === totalPages || Math.abs(p - state.historyPage) <= 1) {
                    pages.push(p);
                } else if (pages[pages.length - 1] !== '...') {
                    pages.push('...');
                }
            }
            const btnBase = 'px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors';
            const btns = [];
            btns.push(`<button type="button" data-mab-page="${state.historyPage - 1}" ${state.historyPage <= 1 ? 'disabled' : ''} class="${btnBase} border border-primary/20 bg-white dark:bg-[#1f1330] text-slate-600 dark:text-slate-300 disabled:opacity-40 cursor-pointer">Prev</button>`);
            pages.forEach(p => {
                if (p === '...') {
                    btns.push(`<span class="px-1.5 text-slate-400">...</span>`);
                } else {
                    const active = p === state.historyPage;
                    btns.push(`<button type="button" data-mab-page="${p}" class="${btnBase} ${active ? 'bg-primary text-white shadow-sm shadow-primary/25' : 'border border-primary/20 bg-white dark:bg-[#1f1330] text-slate-700 dark:text-slate-200 hover:bg-primary/10'} cursor-pointer">${p}</button>`);
                }
            });
            btns.push(`<button type="button" data-mab-page="${state.historyPage + 1}" ${state.historyPage >= totalPages ? 'disabled' : ''} class="${btnBase} border border-primary/20 bg-white dark:bg-[#1f1330] text-slate-600 dark:text-slate-300 disabled:opacity-40 cursor-pointer">Next</button>`);
            pageCtrlEl.innerHTML = btns.join('');
            pageCtrlEl.querySelectorAll('button[data-mab-page]').forEach(btn => {
                btn.onclick = () => {
                    const nextP = Number(btn.dataset.mabPage);
                    if (nextP >= 1 && nextP <= totalPages && nextP !== state.historyPage) {
                        state.historyPage = nextP;
                        renderHistoryTab(calculated);
                        document.getElementById('mab-panel-history')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }
                };
            });
        }
    }
}

// ─── TAB 3: MAB CALENDAR ──────────────────────────────────────────────────────
function renderCalendarTab(calculated) {
    const grid = document.getElementById('mab-calendar-grid');
    const badge = document.getElementById('mab-cal-account-badge');
    if (!grid) return;

    const item = calculated.find(x => x.account.id === state.calendarAccountId) || calculated[0];
    if (!item) {
        if (badge) badge.innerHTML = '';
        grid.innerHTML = `<div class="col-span-7 py-10 text-center text-xs font-bold text-slate-400">Add a bank account first to inspect its MAB Calendar.</div>`;
        return;
    }

    const { account, metrics } = item;
    if (badge) {
        badge.innerHTML = `
            ${renderBankLogoHtml(account.bankId || account.bankName, 'size-8', 'rounded-xl')}
            <div class="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-center sm:gap-2">
                <span class="text-xs font-black text-slate-900 dark:text-white truncate">${escapeHtml(account.bankName)}</span>
                <span class="text-[11px] font-bold text-primary whitespace-nowrap">Actual MAB: ${formatINR(metrics.currentActualMab)} / ${formatINR(metrics.requiredMab)}</span>
            </div>
        `;
    }

    const [y, m] = state.selectedMonth.split('-').map(Number);
    const firstWeekday = new Date(y, m - 1, 1).getDay(); // 0=Sun..6=Sat

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const cellsHtml = [];
    for (let i = 0; i < firstWeekday; i++) {
        cellsHtml.push(`<div class="hidden md:block rounded-[4px] md:min-h-[94px] bg-slate-100/40 dark:bg-white/[0.02]"></div>`);
    }

    metrics.dailyGrid.forEach(cell => {
        let cellTone = 'bg-slate-50 dark:bg-white/[0.03] border-primary/10 text-slate-500';
        let dotTone = 'bg-slate-400';
        let statusText = cell.isFuture ? 'Upcoming' : 'Missing (₹0)';
        let balText = cell.isFuture ? '—' : '₹0';

        if (cell.hasEntry) {
            balText = formatINR(cell.closingBalance);
            if (cell.closingBalance >= metrics.requiredMab) {
                cellTone = 'bg-emerald-500/12 border-emerald-500/35 text-emerald-700 dark:text-emerald-300';
                dotTone = 'bg-emerald-500';
                statusText = '≥ Target';
            } else {
                cellTone = 'bg-amber-500/12 border-amber-500/35 text-amber-700 dark:text-amber-300';
                dotTone = 'bg-amber-500';
                statusText = '< Target';
            }
        } else if (cell.isPastOrToday) {
            cellTone = 'bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-300';
            dotTone = 'bg-rose-500';
            statusText = 'Missing (₹0)';
        }

        const weekdayLabel = dayNames[(firstWeekday + cell.day - 1) % 7];
        const todayRing = cell.isToday ? 'ring-2 ring-primary ring-offset-1 dark:ring-offset-[#140c20]' : '';
        const desktopLabel = cell.hasEntry ? balText : (cell.isFuture ? 'Upcoming' : 'Missing ₹0');
        cellsHtml.push(`
            <button type="button" onclick="window.openMabBalanceModal('${escapeHtml(account.id)}', '${escapeHtml(cell.date)}')" class="rounded-[4px] md:min-h-[94px] border px-3 py-2.5 md:p-2 flex flex-row md:flex-col items-center md:items-stretch justify-between gap-3 md:gap-2 text-left hover:border-primary transition-all ${cellTone} ${todayRing}">
                <div class="flex items-center md:justify-between gap-2.5 md:w-full shrink-0">
                    <div class="flex items-center gap-2">
                        <span class="size-7 md:size-auto rounded-[4px] bg-black/5 dark:bg-white/10 md:bg-transparent md:dark:bg-transparent flex items-center justify-center text-xs font-black leading-none">${cell.day}</span>
                        <span class="md:hidden text-[11px] font-extrabold uppercase tracking-wide opacity-80">${weekdayLabel}</span>
                    </div>
                    <span class="size-2 rounded-full shrink-0 ${dotTone}"></span>
                </div>
                <div class="md:hidden flex-1 min-w-0 text-[11px] font-semibold opacity-85 truncate">
                    ${escapeHtml(cell.entry?.remarks || statusText)}
                </div>
                <div class="md:w-full min-w-0 text-right md:text-left shrink-0 md:shrink">
                    <p class="md:hidden text-sm font-black font-mono whitespace-nowrap">${escapeHtml(balText)}</p>
                    <p class="hidden md:block text-xs font-black font-mono break-words whitespace-normal leading-tight">${escapeHtml(desktopLabel)}</p>
                    ${cell.entry?.remarks ? `<p class="hidden md:block text-[9px] opacity-75 truncate mt-0.5">${escapeHtml(cell.entry.remarks)}</p>` : ''}
                </div>
            </button>
        `);
    });

    grid.innerHTML = cellsHtml.join('');
}

// ─── TAB 4: MONTH-WISE & HISTORICAL REPORTS ───────────────────────────────────
function renderReportsTab(calculated) {
    const monthlyTbody = document.getElementById('mab-monthly-report-tbody');
    const accTbody = document.getElementById('mab-account-report-tbody');
    const accTitle = document.getElementById('mab-acc-report-title');
    if (accTitle) accTitle.textContent = `Account-wise MAB Breakdown — ${formatMonthLabel(state.selectedMonth)}`;

    if (monthlyTbody) {
        const months = getAllDistinctMonths();
        const todayStr = toLocalISODate();
        if (state.accounts.length === 0) {
            monthlyTbody.innerHTML = `<tr><td colspan="6" class="px-4 py-8 text-center text-slate-400 font-bold">No bank accounts added yet.</td></tr>`;
        } else {
            monthlyTbody.innerHTML = months.map(mStr => {
                let sumActual = 0;
                let sumReq = 0;
                let achieved = 0;
                let below = 0;
                state.accounts.forEach(acc => {
                    const res = calculateAccountMAB(acc, getBalanceMapByAccountMonth(acc.id, mStr), mStr, todayStr);
                    sumActual += res.currentActualMab;
                    sumReq += res.requiredMab;
                    if (res.status === 'ACHIEVED') achieved++;
                    else below++;
                });
                const diff = round2(sumActual - sumReq);
                const diffCls = diff >= 0 ? 'text-emerald-500' : 'text-rose-500';
                return `
                    <tr class="hover:bg-primary/5 transition-colors cursor-pointer" onclick="window.selectMabMonth('${escapeHtml(mStr)}')">
                        <td class="px-4 py-3 font-black text-slate-900 dark:text-white">${escapeHtml(formatMonthLabel(mStr))}</td>
                        <td class="px-4 py-3 text-center font-bold">${state.accounts.length}</td>
                        <td class="px-4 py-3 text-right font-mono font-black text-primary">${formatINR(sumActual)}</td>
                        <td class="px-4 py-3 text-right font-mono font-bold">${formatINR(sumReq)}</td>
                        <td class="px-4 py-3 text-right font-mono font-black ${diffCls}">${diff >= 0 ? '+' : ''}${formatINR(diff)}</td>
                        <td class="px-4 py-3 text-center">
                            <span class="text-emerald-500 font-black">${achieved}</span>
                            <span class="text-slate-400 mx-1">/</span>
                            <span class="text-rose-500 font-black">${below}</span>
                        </td>
                    </tr>
                `;
            }).join('');
        }
    }

    if (accTbody) {
        if (calculated.length === 0) {
            accTbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400 font-bold">No bank accounts added yet.</td></tr>`;
        } else {
            accTbody.innerHTML = calculated.map(({ account, metrics }) => {
                const diff = round2(metrics.currentActualMab - metrics.requiredMab);
                const diffCls = diff >= 0 ? 'text-emerald-500' : 'text-rose-500';
                const statusBadge = metrics.status === 'ACHIEVED'
                    ? 'bg-emerald-500/15 text-emerald-500'
                    : (metrics.status === 'AT_RISK' ? 'bg-amber-500/15 text-amber-500' : 'bg-rose-500/15 text-rose-500');
                return `
                    <tr class="hover:bg-primary/5 transition-colors whitespace-nowrap">
                        <td class="px-4 py-3 whitespace-nowrap">
                            <div class="flex items-center gap-2.5">
                                ${renderBankLogoHtml(account.bankId || account.bankName, 'size-7', 'rounded-lg')}
                                <div class="whitespace-nowrap">
                                    <div class="font-bold text-slate-900 dark:text-white">${escapeHtml(account.bankName)}</div>
                                    <div class="text-[10px] font-mono text-slate-400">${escapeHtml(account.accountNumberMasked)} · ${escapeHtml(account.accountHolder)}</div>
                                </div>
                            </div>
                        </td>
                        <td class="px-4 py-3 text-right font-mono font-bold">${formatINR(metrics.requiredMab)}</td>
                        <td class="px-4 py-3 text-right font-mono font-black text-primary">${formatINR(metrics.currentActualMab)}</td>
                        <td class="px-4 py-3 text-right font-mono font-bold">${formatINR(metrics.projectedMonthEndMab)}</td>
                        <td class="px-4 py-3 text-right font-mono font-bold">${formatINR(metrics.currentAvailableBalance)}</td>
                        <td class="px-4 py-3 text-center font-bold">${metrics.recordedDaysCount}/${metrics.daysInMonth}</td>
                        <td class="px-4 py-3 text-right font-mono font-black ${diffCls}">${diff >= 0 ? '+' : ''}${formatINR(diff)}</td>
                        <td class="px-4 py-3 text-center"><span class="px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${statusBadge}">${escapeHtml(metrics.statusLabel)}</span></td>
                    </tr>
                `;
            }).join('');
        }
    }
}

// ─── Excel & PDF Export (Account Numbers Strictly Masked) ──────────────────────
function exportMonthlyExcel() {
    if (typeof XLSX === 'undefined') {
        Swal.fire('Library Loading', 'Excel library is still loading. Please try again.', 'warning');
        return;
    }
    const calculated = getAllCalculatedForMonth(state.selectedMonth);
    if (calculated.length === 0) {
        Swal.fire('No Accounts', 'Add at least one bank account before exporting.', 'info');
        return;
    }

    const summaryRows = calculated.map(({ account, metrics }, idx) => ({
        'S.No': idx + 1,
        'Bank Name': account.bankName,
        'Account Holder': account.accountHolder,
        'Account Type': account.accountType,
        'Account Number': account.accountNumberMasked,
        'Month': formatMonthLabel(state.selectedMonth),
        'Days in Month': metrics.daysInMonth,
        'Recorded Days': metrics.recordedDaysCount,
        'Required MAB (Rs)': metrics.requiredMab,
        'Actual MAB (Rs)': metrics.currentActualMab,
        'Projected Est. MAB (Rs)': metrics.projectedMonthEndMab,
        'Latest Available Balance (Rs)': metrics.currentAvailableBalance,
        'Accumulated Balance Total (Rs)': metrics.accumulatedBalanceTotal,
        'Required Daily Remaining Avg (Rs)': metrics.isMathematicallyImpossible ? 'Impossible' : (metrics.requiredRemainingDailyAvg ?? 0),
        'Shortfall (Rs)': metrics.mabShortfall,
        'Surplus (Rs)': metrics.mabSurplus,
        'Achievement %': `${metrics.achievementPct.toFixed(1)}%`,
        'Status': metrics.statusLabel
    }));

    const dailyRows = [];
    calculated.forEach(({ account, metrics }) => {
        metrics.dailyGrid.forEach(cell => {
            if (!cell.hasEntry && cell.isFuture) return;
            dailyRows.push({
                'Date': cell.date,
                'Bank Name': account.bankName,
                'Account Number': account.accountNumberMasked,
                'Account Holder': account.accountHolder,
                'Closing Balance (Rs)': cell.closingBalance,
                'Entry Status': cell.hasEntry ? 'Recorded' : 'Missing (Counted as 0)',
                'Remarks': cell.entry?.remarks || ''
            });
        });
    });

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'MAB_Summary');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(dailyRows), 'Daily_Closing_Balances');
    XLSX.writeFile(wb, `BizPerform_MAB_Report_${state.selectedMonth}.xlsx`);
}

function exportMonthlyPDF() {
    if (!window.jspdf || !window.jspdf.jsPDF) {
        Swal.fire('Library Loading', 'PDF generator is still loading. Please try again.', 'warning');
        return;
    }
    const calculated = getAllCalculatedForMonth(state.selectedMonth);
    if (calculated.length === 0) {
        Swal.fire('No Accounts', 'Add at least one bank account before exporting.', 'info');
        return;
    }

    const { jsPDF } = window.jspdf;
    const docPdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    docPdf.setFillColor(127, 19, 236);
    docPdf.rect(0, 0, 297, 22, 'F');
    docPdf.setTextColor(255, 255, 255);
    docPdf.setFontSize(14);
    docPdf.setFont('helvetica', 'bold');
    docPdf.text(`BizPerform — Monthly Average Balance (MAB) Report (${formatMonthLabel(state.selectedMonth)})`, 14, 13.5);

    docPdf.setTextColor(60, 60, 70);
    docPdf.setFontSize(9);
    docPdf.text(`Generated: ${toLocalISODate()}  |  Denominator: ${getDaysInMonth(state.selectedMonth)} Calendar Days (Missing Days = Rs. 0)`, 14, 29);

    const head = [['Bank Name', 'Holder', 'A/C (Masked)', 'Type', 'Req MAB', 'Actual MAB', 'Proj. Est.', 'Latest Bal', 'Days', 'Shortfall/Surplus', 'Status']];
    const body = calculated.map(({ account, metrics }) => {
        const diff = metrics.mabSurplus > 0 ? `+Rs.${metrics.mabSurplus.toLocaleString('en-IN')}` : `-Rs.${metrics.mabShortfall.toLocaleString('en-IN')}`;
        return [
            account.bankName,
            account.accountHolder,
            account.accountNumberMasked,
            account.accountType,
            `Rs.${metrics.requiredMab.toLocaleString('en-IN')}`,
            `Rs.${metrics.currentActualMab.toLocaleString('en-IN')}`,
            `Rs.${metrics.projectedMonthEndMab.toLocaleString('en-IN')}`,
            `Rs.${metrics.currentAvailableBalance.toLocaleString('en-IN')}`,
            `${metrics.recordedDaysCount}/${metrics.daysInMonth}`,
            diff,
            metrics.statusLabel
        ];
    });

    docPdf.autoTable({
        startY: 34,
        head,
        body,
        theme: 'grid',
        headStyles: { fillColor: [127, 19, 236], textColor: 255, fontSize: 8 },
        bodyStyles: { fontSize: 8 },
        alternateRowStyles: { fillColor: [248, 245, 252] }
    });

    docPdf.save(`BizPerform_MAB_Report_${state.selectedMonth}.pdf`);
}

// ─── Searchable Bank Picker & Modals ──────────────────────────────────────────
let reqMabManuallyEdited = false;

function renderBankDropdown(filterText = '') {
    const dd = document.getElementById('mab-bank-dropdown');
    if (!dd) return;
    const q = String(filterText || '').trim().toLowerCase();
    const matches = BANK_CATALOG.filter(b =>
        !q || b.name.toLowerCase().includes(q) || b.short.toLowerCase().includes(q) || b.id.includes(q)
    );

    if (matches.length === 0) {
        dd.innerHTML = `
            <button type="button" data-bank-id="other" class="mab-bank-opt w-full px-3.5 py-2.5 flex items-center gap-3 hover:bg-primary/10 text-left">
                ${renderBankLogoHtml('other', 'size-8', 'rounded-xl')}
                <div>
                    <div class="text-xs font-extrabold text-slate-900 dark:text-white">Use Custom Bank: "${escapeHtml(filterText)}"</div>
                    <div class="text-[10px] text-slate-400">Select to enter a custom bank name</div>
                </div>
            </button>
        `;
    } else {
        dd.innerHTML = matches.map(b => `
            <button type="button" data-bank-id="${escapeHtml(b.id)}" class="mab-bank-opt w-full px-3.5 py-2.5 flex items-center gap-3 hover:bg-primary/10 text-left transition-colors">
                ${renderBankLogoHtml(b.id, 'size-8', 'rounded-xl')}
                <div class="min-w-0">
                    <div class="text-xs font-extrabold text-slate-900 dark:text-white truncate">${escapeHtml(b.name)}</div>
                    <div class="text-[10px] text-slate-400 font-semibold">${escapeHtml(b.short)}</div>
                </div>
            </button>
        `).join('');
    }

    dd.querySelectorAll('.mab-bank-opt').forEach(btn => {
        btn.addEventListener('click', () => {
            const bid = btn.dataset.bankId;
            selectBankOption(bid, filterText);
            dd.classList.add('hidden');
        });
    });
}

function selectBankOption(bankId, fallbackCustomName = '') {
    const meta = findBankMeta(bankId) || BANK_CATALOG[BANK_CATALOG.length - 1];
    const hiddenId = document.getElementById('mab-bank-id');
    const searchInput = document.getElementById('mab-bank-search');
    const customWrap = document.getElementById('mab-custom-bank-wrap');
    const customInput = document.getElementById('mab-custom-bank-name');
    const preview = document.getElementById('mab-modal-logo-preview');

    if (hiddenId) hiddenId.value = meta.id;
    if (searchInput) searchInput.value = meta.name;
    if (preview) preview.innerHTML = renderBankLogoHtml(meta.id, 'size-10', 'rounded-2xl');

    if (meta.id === 'other') {
        customWrap?.classList.remove('hidden');
        if (customInput) {
            customInput.required = true;
            if (fallbackCustomName && !customInput.value) customInput.value = fallbackCustomName;
        }
    } else {
        customWrap?.classList.add('hidden');
        if (customInput) { customInput.required = false; customInput.value = ''; }
    }
}

window.openMabAccountModal = (accountId = null) => {
    if (!accountId && !isMabAdmin()) {
        if (typeof Swal !== 'undefined') {
            Swal.fire('Admin Only', 'Only Admin can add new bank accounts.', 'warning');
        } else {
            alert('Only Admin can add new bank accounts.');
        }
        return;
    }
    const modal = document.getElementById('mab-account-modal');
    const form = document.getElementById('mab-account-form');
    if (!modal || !form) return;

    form.reset();
    reqMabManuallyEdited = false;
    document.getElementById('mab-edit-account-id').value = accountId || '';
    document.getElementById('mab-account-modal-title').textContent = accountId ? 'Edit Bank Account' : 'Add Bank Account';
    document.getElementById('mab-account-submit-btn').textContent = accountId ? 'Update Bank Account' : 'Save Bank Account';
    document.getElementById('mab-bank-dropdown')?.classList.add('hidden');

    if (accountId) {
        const acc = state.accounts.find(a => a.id === accountId);
        if (acc) {
            const meta = findBankMeta(acc.bankId || acc.bankName);
            selectBankOption(meta ? meta.id : 'other', acc.bankName);
            if (!meta || meta.id === 'other') {
                document.getElementById('mab-custom-bank-name').value = acc.bankName;
                document.getElementById('mab-bank-search').value = acc.bankName;
            }
            document.getElementById('mab-acc-holder').value = acc.accountHolder || '';
            document.getElementById('mab-acc-number').value = revealAccountNumberForEdit(acc);
            document.getElementById('mab-acc-type').value = acc.accountType === 'Current' ? 'Current' : 'Savings';
            document.getElementById('mab-opening-date').value = acc.openingDate || '';
            const minVal = Number(acc.minMabRequirement ?? 0);
            const reqVal = Number(acc.requiredMabAmount ?? acc.minMabRequirement ?? 0);
            document.getElementById('mab-min-mab').value = minVal;
            document.getElementById('mab-req-mab').value = reqVal > 0 ? reqVal : minVal;
            document.getElementById('mab-calc-cycle').value = acc.calculationCycle || 'Calendar Month (1st to End of Month)';
            document.getElementById('mab-alert-threshold').value = acc.alertThreshold ?? 85;
            document.getElementById('mab-acc-notes').value = acc.notes || '';
            // Keep Required MAB synced when user edits Minimum MAB unless they override Required MAB during this edit
            reqMabManuallyEdited = false;
        }
    } else {
        selectBankOption('sbi');
        document.getElementById('mab-bank-search').value = '';
        document.getElementById('mab-alert-threshold').value = '85';
    }

    modal.classList.remove('hidden');
};

window.closeMabAccountModal = () => {
    document.getElementById('mab-account-modal')?.classList.add('hidden');
};

function syncBalanceModalExistingState() {
    const accId = document.getElementById('mab-bal-account')?.value;
    const date = document.getElementById('mab-bal-date')?.value;
    const banner = document.getElementById('mab-bal-existing-banner');
    const bannerText = document.getElementById('mab-bal-existing-text');
    const amtInput = document.getElementById('mab-bal-amount');
    const submitBtn = document.getElementById('mab-bal-submit-btn');

    const existing = state.balances.find(b => b.accountId === accId && b.date === date);
    if (existing) {
        banner?.classList.remove('hidden');
        if (bannerText) bannerText.textContent = `Existing closing balance (${formatINR(existing.closingBalance)}) found for ${date}. Editing updates this single record without creating duplicates.`;
        if (amtInput) amtInput.value = existing.closingBalance;
        if (submitBtn) submitBtn.textContent = 'Update Existing Balance';
    } else {
        banner?.classList.add('hidden');
        if (amtInput) amtInput.value = '';
        if (submitBtn) submitBtn.textContent = 'Save Balance';
    }
}

window.prefillMabDate = (dateStr) => {
    const dEl = document.getElementById('mab-bal-date');
    if (dEl) {
        dEl.value = dateStr;
        syncBalanceModalExistingState();
    }
};

window.openMabBalanceModal = (accountId = null, dateStr = toLocalISODate()) => {
    if (state.accounts.length === 0) {
        if (isMabAdmin()) {
            Swal.fire({
                icon: 'info',
                title: 'Add a Bank Account First',
                text: 'Please add at least one bank account before recording daily closing balances.',
                confirmButtonText: 'Add Bank Account'
            }).then(r => { if (r.isConfirmed) window.openMabAccountModal(); });
        } else {
            Swal.fire({
                icon: 'info',
                title: 'No Bank Accounts',
                text: 'No bank accounts have been added yet. Ask an Admin to add bank accounts first.'
            });
        }
        return;
    }

    const modal = document.getElementById('mab-balance-modal');
    if (!modal) return;
    populateAccountSelects();

    const accSel = document.getElementById('mab-bal-account');
    const dateEl = document.getElementById('mab-bal-date');
    if (accSel) {
        accSel.value = (accountId && state.accounts.some(a => a.id === accountId)) ? accountId : state.accounts[0].id;
        renderStructuredDropdownTrigger('mab-bal-account');
    }
    if (dateEl) dateEl.value = dateStr || toLocalISODate();

    syncBalanceModalExistingState();
    modal.classList.remove('hidden');
};

window.closeMabBalanceModal = () => {
    document.getElementById('mab-balance-modal')?.classList.add('hidden');
};

window.confirmDeleteMabAccount = async (accountId) => {
    const acc = state.accounts.find(a => a.id === accountId);
    if (!acc) return;
    const count = state.balances.filter(b => b.accountId === accountId).length;
    const res = await Swal.fire({
        icon: 'warning',
        title: `Delete ${acc.bankName}?`,
        html: `This permanently deletes <b>${escapeHtml(acc.bankName)} (${escapeHtml(acc.accountNumberMasked)})</b> and its <b>${count}</b> daily closing balance record(s).<br><br>Type <b>DELETE</b> below to confirm:`,
        input: 'text',
        inputPlaceholder: 'Type DELETE',
        showCancelButton: true,
        confirmButtonColor: '#e11d48',
        confirmButtonText: 'Delete Permanently',
        preConfirm: (val) => {
            if (String(val || '').trim().toUpperCase() !== 'DELETE') {
                Swal.showValidationMessage('Please type DELETE to confirm.');
                return false;
            }
            return true;
        }
    });
    if (!res.isConfirmed) return;
    try {
        await deleteMabAccountCascade(accountId);
        await loadMabData();
        Swal.fire({ icon: 'success', title: 'Account Deleted', timer: 1400, showConfirmButton: false });
    } catch (e) {
        Swal.fire('Delete Failed', e.message, 'error');
    }
};

window.confirmDeleteMabBalance = async (docId, dateStr) => {
    const res = await Swal.fire({
        icon: 'warning',
        title: `Delete balance entry for ${dateStr}?`,
        text: 'Missing day will count as ₹0 toward Actual MAB until re-entered.',
        showCancelButton: true,
        confirmButtonColor: '#e11d48',
        confirmButtonText: 'Yes, Delete'
    });
    if (!res.isConfirmed) return;
    try {
        await deleteMabDailyBalance(docId);
        await loadMabData();
        Swal.fire({ icon: 'success', title: 'Entry Deleted', timer: 1100, showConfirmButton: false });
    } catch (e) {
        Swal.fire('Delete Failed', e.message, 'error');
    }
};

window.jumpToAccountCalendar = (accountId) => {
    state.calendarAccountId = accountId;
    const calSel = document.getElementById('mab-cal-account');
    if (calSel) {
        calSel.value = accountId;
        renderStructuredDropdownTrigger('mab-cal-account');
    }
    switchMabTab('calendar');
};

window.selectMabMonth = (monthStr) => {
    state.selectedMonth = monthStr;
    state.historyPage = 1;
    const mp = document.getElementById('mab-month-picker');
    if (mp) mp.value = monthStr;
    renderAll();
};

window.openAccountCardTab = () => {
    state.overviewAccountFilter = 'ALL';
    state.overviewStatusFilter = 'ALL';
    switchMabTab('accounts');
};

window.switchMabTab = switchMabTab;

function switchMabTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.mab-tab-btn').forEach(btn => {
        const isActive = btn.dataset.mabTab === tabName;
        btn.className = isActive
            ? 'mab-tab-btn focus:outline-none px-4 md:px-3 py-2.5 rounded-xl text-xs font-extrabold whitespace-nowrap flex items-center justify-center gap-1.5 bg-primary text-white shadow-md shadow-primary/25 transition-all'
            : 'mab-tab-btn focus:outline-none px-4 md:px-3 py-2.5 rounded-xl text-xs font-bold whitespace-nowrap flex items-center justify-center gap-1.5 bg-slate-100 dark:bg-[#1f1330] text-slate-600 dark:text-slate-300 hover:bg-primary/10 transition-all';
        if (isActive && typeof btn.scrollIntoView === 'function') {
            btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        }
    });

    ['overview', 'accounts', 'history', 'calendar', 'reports'].forEach(p => {
        document.getElementById(`mab-panel-${p}`)?.classList.toggle('hidden', p !== tabName);
    });

    renderAll();
}

// ─── Event Wiring ─────────────────────────────────────────────────────────────
function initEvents() {
    const monthPicker = document.getElementById('mab-month-picker');
    if (monthPicker) {
        monthPicker.value = state.selectedMonth;
        monthPicker.addEventListener('change', () => {
            if (monthPicker.value) {
                state.selectedMonth = monthPicker.value;
                renderAll();
            }
        });
    }

    const shiftMonth = (delta) => {
        const [y, m] = state.selectedMonth.split('-').map(Number);
        const dt = new Date(y, m - 1 + delta, 1);
        window.selectMabMonth(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`);
    };
    document.getElementById('mab-prev-month')?.addEventListener('click', () => shiftMonth(-1));
    document.getElementById('mab-next-month')?.addEventListener('click', () => shiftMonth(1));

    const addAccountBtn = document.getElementById('open-account-modal-btn');
    const headerActionsBar = document.getElementById('mab-header-actions-bar');
    if (isMabAdmin()) {
        addAccountBtn?.classList.remove('hidden');
        if (headerActionsBar) {
            headerActionsBar.classList.remove('grid-cols-2');
            headerActionsBar.classList.add('grid-cols-3');
        }
    } else {
        addAccountBtn?.classList.add('hidden');
        if (headerActionsBar) {
            headerActionsBar.classList.remove('grid-cols-3');
            headerActionsBar.classList.add('grid-cols-2');
        }
    }

    addAccountBtn?.addEventListener('click', () => window.openMabAccountModal());
    document.getElementById('open-balance-modal-btn')?.addEventListener('click', () => window.openMabBalanceModal());
    document.getElementById('mab-export-excel-btn')?.addEventListener('click', exportMonthlyExcel);
    document.getElementById('mab-export-pdf-btn')?.addEventListener('click', exportMonthlyPDF);

    document.getElementById('mab-toggle-alerts-btn')?.addEventListener('click', () => {
        state.alertsExpanded = !state.alertsExpanded;
        document.getElementById('mab-toggle-alerts-btn').textContent = state.alertsExpanded ? 'Hide' : 'Show';
        renderSmartAlerts(getAllCalculatedForMonth(state.selectedMonth));
    });

    document.querySelectorAll('.mab-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => switchMabTab(btn.dataset.mabTab));
    });

    document.getElementById('mab-history-account')?.addEventListener('change', e => {
        state.historyAccountId = e.target.value;
        state.historyPage = 1;
        renderAll();
    });
    document.getElementById('mab-history-show-missing')?.addEventListener('change', e => {
        state.historyShowMissing = e.target.checked;
        state.historyPage = 1;
        renderAll();
    });
    document.getElementById('mab-history-search')?.addEventListener('input', e => {
        state.historySearch = e.target.value;
        state.historyPage = 1;
        renderAll();
    });

    document.getElementById('mab-cal-account')?.addEventListener('change', e => {
        state.calendarAccountId = e.target.value;
        renderAll();
    });

    // Searchable Bank Dropdown behavior
    const bankSearch = document.getElementById('mab-bank-search');
    const bankDropdown = document.getElementById('mab-bank-dropdown');
    const bankToggle = document.getElementById('mab-bank-dropdown-toggle');
    if (bankSearch && bankDropdown) {
        bankSearch.addEventListener('focus', () => {
            renderBankDropdown(bankSearch.value);
            bankDropdown.classList.remove('hidden');
        });
        bankSearch.addEventListener('input', () => {
            renderBankDropdown(bankSearch.value);
            bankDropdown.classList.remove('hidden');
            const meta = findBankMeta(bankSearch.value);
            if (meta) {
                document.getElementById('mab-bank-id').value = meta.id;
                document.getElementById('mab-modal-logo-preview').innerHTML = renderBankLogoHtml(meta.id, 'size-10', 'rounded-2xl');
            } else {
                document.getElementById('mab-bank-id').value = 'other';
                document.getElementById('mab-modal-logo-preview').innerHTML = renderBankLogoHtml('other', 'size-10', 'rounded-2xl');
            }
        });
        bankToggle?.addEventListener('click', () => {
            renderBankDropdown('');
            bankDropdown.classList.toggle('hidden');
        });
        document.addEventListener('click', (ev) => {
            if (!bankSearch.contains(ev.target) && !bankDropdown.contains(ev.target) && !bankToggle?.contains(ev.target)) {
                bankDropdown.classList.add('hidden');
            }
        });
    }

    // Auto-sync Minimum MAB -> Required MAB unless user customized Required MAB
    const minMabEl = document.getElementById('mab-min-mab');
    const reqMabEl = document.getElementById('mab-req-mab');
    minMabEl?.addEventListener('input', () => {
        if (!reqMabManuallyEdited && reqMabEl) reqMabEl.value = minMabEl.value;
    });
    reqMabEl?.addEventListener('input', () => { reqMabManuallyEdited = true; });

    // Submit Add/Edit Account
    document.getElementById('mab-account-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('mab-account-submit-btn');
        if (btn) btn.disabled = true;
        try {
            const editId = document.getElementById('mab-edit-account-id').value || null;
            const bankId = document.getElementById('mab-bank-id').value || 'other';
            const customName = document.getElementById('mab-custom-bank-name').value.trim();
            const searchName = document.getElementById('mab-bank-search').value.trim();
            const bankName = bankId === 'other' ? (customName || searchName) : (findBankMeta(bankId)?.name || searchName);
            const accountHolder = document.getElementById('mab-acc-holder').value.trim();
            const accountNumber = document.getElementById('mab-acc-number').value.trim();
            const minMabRaw = document.getElementById('mab-min-mab').value;
            const reqMabRaw = document.getElementById('mab-req-mab').value;

            if (!bankName) throw new Error('Please select or enter a Bank Name.');
            if (!accountHolder) throw new Error('Please enter Account Holder Name.');
            if (!accountNumber && !editId) throw new Error('Please enter Account Number.');
            if (minMabRaw === '' || Number(minMabRaw) < 0) throw new Error('Please enter a valid Minimum MAB Requirement.');

            const finalReqMab = (reqMabRaw !== '' && Number(reqMabRaw) >= 0) ? reqMabRaw : minMabRaw;

            await saveMabAccount({
                bankId,
                bankName,
                accountHolder,
                accountNumber,
                accountType: document.getElementById('mab-acc-type').value,
                openingDate: document.getElementById('mab-opening-date').value,
                minMabRequirement: minMabRaw,
                requiredMabAmount: finalReqMab,
                calculationCycle: document.getElementById('mab-calc-cycle').value,
                alertThreshold: document.getElementById('mab-alert-threshold').value,
                notes: document.getElementById('mab-acc-notes').value
            }, editId);

            window.closeMabAccountModal();
            await loadMabData();
            Swal.fire({ icon: 'success', title: editId ? 'Account Updated!' : 'Bank Account Added!', timer: 1400, showConfirmButton: false });
        } catch (err) {
            console.error('[MAB Account Save Error]', err);
            Swal.fire('Validation Error', err.message || 'Could not save account details.', 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    });

    // Balance modal account/date changes -> Duplicate Guard
    document.getElementById('mab-bal-account')?.addEventListener('change', syncBalanceModalExistingState);
    document.getElementById('mab-bal-date')?.addEventListener('change', syncBalanceModalExistingState);

    // Submit Update Daily Balance
    document.getElementById('mab-balance-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('mab-bal-submit-btn');
        if (btn) btn.disabled = true;
        try {
            const accountId = document.getElementById('mab-bal-account').value;
            const date = document.getElementById('mab-bal-date').value;
            const closingBalance = document.getElementById('mab-bal-amount').value;
            const existingEntry = state.balances.find(b => b.accountId === accountId && b.date === date);
            const remarks = existingEntry?.remarks || '';

            const { isEdit } = await upsertMabDailyBalance({ accountId, date, closingBalance, remarks });
            window.closeMabBalanceModal();
            if (date && date.slice(0, 7) !== state.selectedMonth) {
                state.selectedMonth = date.slice(0, 7);
                const mp = document.getElementById('mab-month-picker');
                if (mp) mp.value = state.selectedMonth;
            }
            await loadMabData();
            Swal.fire({
                icon: 'success',
                title: isEdit ? 'Daily Balance Updated!' : 'Daily Balance Saved!',
                text: `Closing balance ${formatINR(closingBalance)} recorded for ${date}.`,
                timer: 1500,
                showConfirmButton: false
            });
        } catch (err) {
            Swal.fire('Save Failed', err.message, 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    });

    window.addEventListener('mab-theme-changed', () => {
        if (state.activeTab === 'overview') renderCharts(getAllCalculatedForMonth(state.selectedMonth));
    });

    window.addEventListener('storage', (e) => {
        if (e.key === 'mab_last_sync') {
            loadMabData(false);
        }
    });

    document.addEventListener('click', () => {
        closeAllStructuredAccountDropdowns();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeAllStructuredAccountDropdowns();
            window.closeMabAccountModal();
            window.closeMabBalanceModal();
        }
    });
}

document.addEventListener('DOMContentLoaded', () => {
    initEvents();
    loadMabData();
});
