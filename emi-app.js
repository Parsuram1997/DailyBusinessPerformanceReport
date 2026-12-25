// emi-app.js - Central Manage EMI Portal Controller & Router
import {
    getEmiSettings,
    listCustomers,
    listProducts,
    listFinanceAccounts,
    listAllInstallments,
    listPayments,
    listReceipts,
    listLedgerEntries,
    listAgreements,
    listAuditLogs
} from './emi-db.js?v=318';
import { getCurrentUserContext } from './emi-security.js';
import { setAgreementBrandCache } from './emi-agreement.js?v=318';
import {
    renderDashboardView,
    renderAddCustomerView,
    renderAllCustomersView,
    renderScheduleView
} from './emi-views-core.js?v=318';

export const EMI_TABS = [
    { id: 'dashboard', label: 'EMI Dashboard', icon: 'dashboard' },
    { id: 'customers', label: 'All Customers', icon: 'groups' },
    { id: 'schedule', label: 'EMI Schedule', icon: 'calendar_month' },
    { id: 'agreements', label: 'EMI Agreements', icon: 'description' },
    { id: 'overdue', label: 'Pending / Overdue', icon: 'warning' },
    { id: 'ledger', label: 'Customer Ledger', icon: 'menu_book' },
    { id: 'receipts', label: 'Receipts', icon: 'receipt' },
    { id: 'reports', label: 'EMI Reports', icon: 'bar_chart' },
    { id: 'settings', label: 'EMI Settings', icon: 'settings' }
];
const ALL_EMI_VIEWS = new Set([...EMI_TABS.map(t => t.id), 'add-customer', 'collection']);

const ctx = {
    activeView: 'dashboard',
    selectedAccountId: null,
    selectedAgreementId: null,
    selectedCustomerId: null,
    preselectCustomerId: null,
    preselectProductId: null,
    preselectForeclosure: null,
    editingCustomer: null,
    settings: null,
    state: {
        customers: [],
        products: [],
        accounts: [],
        installments: [],
        payments: [],
        receipts: [],
        ledger: [],
        agreements: [],
        auditLogs: []
    },
    navigate: null,
    reloadAll: null
};

function applyPortalBrandLogo(settings) {
    const customLogo = String(settings?.financeLogoData || '').trim();
    const sidebarImg = document.getElementById('emi-sidebar-brand-img');
    if (sidebarImg) {
        sidebarImg.src = customLogo.startsWith('data:image/') ? customLogo : 'assets/brand-logo.png';
    }
    const headerBox = document.getElementById('emi-portal-brand-box');
    if (headerBox) {
        if (customLogo.startsWith('data:image/')) {
            headerBox.innerHTML = `<img src="${customLogo}" alt="Finance Logo" class="w-full h-full object-contain bg-white p-0.5">`;
        } else {
            headerBox.innerHTML = `<span class="material-symbols-outlined text-xl sm:text-2xl">credit_score</span>`;
        }
    }
}

async function reloadAll() {
    const [settings, customers, products, accounts, installments, payments, receipts, ledger, agreements, auditLogs] = await Promise.all([
        getEmiSettings(),
        listCustomers(),
        listProducts(),
        listFinanceAccounts(),
        listAllInstallments(),
        listPayments(),
        listReceipts(),
        listLedgerEntries(),
        listAgreements().catch(() => []),
        listAuditLogs(200).catch(() => [])
    ]);
    ctx.settings = settings;
    ctx.state = { customers, products, accounts, installments, payments, receipts, ledger, agreements, auditLogs };
    setAgreementBrandCache(settings);
    applyPortalBrandLogo(settings);
}

function renderSubnav() {
    const nav = document.getElementById('emi-subnav');
    if (!nav) return;
    nav.innerHTML = EMI_TABS.map(t => {
        const active = ctx.activeView === t.id;
        return `
            <button data-emi-tab="${t.id}" class="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all shrink-0 lg:shrink lg:flex-1 cursor-pointer ${
                active
                    ? 'bg-blue-600 text-white shadow-md shadow-blue-600/25'
                    : 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-blue-500/10 hover:text-blue-500 border border-slate-200/80 dark:border-white/5'
            }">
                <span class="material-symbols-outlined text-[16px]">${t.icon}</span>
                <span>${t.label}</span>
            </button>
        `;
    }).join('');

    nav.querySelectorAll('[data-emi-tab]').forEach(btn => {
        btn.onclick = () => navigate(btn.dataset.emiTab);
    });

    const hdrCol = document.querySelector('header button[onclick*="collection"]');
    const hdrAdd = document.querySelector('header button[onclick*="add-customer"]');
    if (hdrCol) hdrCol.classList.toggle('ring-2', ctx.activeView === 'collection');
    if (hdrCol) hdrCol.classList.toggle('ring-white/60', ctx.activeView === 'collection');
    if (hdrAdd) hdrAdd.classList.toggle('ring-2', ctx.activeView === 'add-customer');
    if (hdrAdd) hdrAdd.classList.toggle('ring-white/60', ctx.activeView === 'add-customer');
}

async function renderActiveView() {
    const container = document.getElementById('emi-view-container');
    if (!container) return;
    renderSubnav();

    try {
        switch (ctx.activeView) {
            case 'dashboard': return await renderDashboardView(container, ctx);
            case 'add-customer': return await renderAddCustomerView(container, ctx);
            case 'customers': return await renderAllCustomersView(container, ctx);
            case 'schedule': return await renderScheduleView(container, ctx);
            default: {
                const ops = await import('./emi-views-ops.js?v=318');
                if (ctx.activeView === 'agreements') return await ops.renderAgreementsView(container, ctx);
                if (ctx.activeView === 'collection') return await ops.renderCollectionView(container, ctx);
                if (ctx.activeView === 'overdue') return await ops.renderOverdueView(container, ctx);
                if (ctx.activeView === 'ledger') return await ops.renderLedgerView(container, ctx);
                if (ctx.activeView === 'receipts') return await ops.renderReceiptsView(container, ctx);
                if (ctx.activeView === 'reports') return await ops.renderReportsView(container, ctx);
                if (ctx.activeView === 'settings') return await ops.renderSettingsView(container, ctx);
            }
        }
    } catch (e) {
        console.error('[ManageEMI] View render error:', ctx.activeView, e);
        container.innerHTML = `<div class="p-6 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-xs font-bold">Error rendering view "${ctx.activeView}": ${e?.message || e}</div>`;
    }
}

function resolveAliasedView(viewId) {
    if (viewId === 'products') { ctx.focusSection = 'product'; return 'add-customer'; }
    if (viewId === 'create-finance') { ctx.focusSection = 'finance'; return 'add-customer'; }
    ctx.focusSection = null;
    return ALL_EMI_VIEWS.has(viewId) ? viewId : 'dashboard';
}

function navigate(viewId) {
    viewId = resolveAliasedView(viewId);
    ctx.activeView = viewId;
    if (viewId !== 'add-customer') {
        ctx.editingCustomer = null;
        ctx.preselectCustomerId = null;
        ctx.preselectProductId = null;
    }
    if (window.location.hash !== `#${viewId}`) {
        window.history.replaceState(null, '', `#${viewId}`);
    }
    renderActiveView();
}

ctx.navigate = navigate;
ctx.reloadAll = reloadAll;

window.emiNavigate = navigate;
window.emiQuickCollect = (accountId) => {
    ctx.selectedAccountId = accountId;
    navigate('collection');
};
window.emiOpenSchedule = (accountId) => {
    ctx.selectedAccountId = accountId;
    navigate('schedule');
};
window.emiOpenAgreement = (agreementIdOrAccountId) => {
    const match = (ctx.state.agreements || []).find(a => a.id === agreementIdOrAccountId || a.accountId === agreementIdOrAccountId);
    ctx.selectedAgreementId = match ? match.id : null;
    navigate('agreements');
};

const AUTO_CAP_SKIP_ID_RE = /(pan|aadhaar|pincode|pin|kyc-ref|imei|serial|invoice|upi|vpa|ifsc|acct|phone|phone2|mobile|web|website|email|gstin|campaign|merchant-key|key|ref|url|search|code)$/i;

function isAutoCapitalizeTarget(el) {
    if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) return false;
    if (el.readOnly || el.disabled || el.dataset?.noAutocap === 'true') return false;
    if (el.tagName === 'INPUT') {
        const type = String(el.type || 'text').toLowerCase();
        if (type !== 'text') return false;
    }
    if (el.classList.contains('font-mono') || el.classList.contains('uppercase')) return false;
    if (el.id && AUTO_CAP_SKIP_ID_RE.test(el.id)) return false;
    return true;
}

function capitalizeEachWord(val, normalizeUpperWords = false) {
    let str = String(val || '');
    if (normalizeUpperWords) {
        str = str.replace(/\b[A-Z]{4,}\b/g, (w) => w.charAt(0) + w.slice(1).toLowerCase());
    }
    return str.replace(/(^|[\s\/\-.,(&]+)([a-z])/g, (_, pre, ch) => pre + ch.toUpperCase());
}

function applyAutoCapitalize(el, normalizeUpperWords = false) {
    if (!isAutoCapitalizeTarget(el)) return;
    const orig = el.value;
    if (!orig) return;
    const next = capitalizeEachWord(orig, normalizeUpperWords);
    if (next === orig) return;
    const selStart = typeof el.selectionStart === 'number' ? el.selectionStart : null;
    const selEnd = typeof el.selectionEnd === 'number' ? el.selectionEnd : null;
    el.value = next;
    if (selStart !== null && selEnd !== null && document.activeElement === el) {
        try {
            el.setSelectionRange(selStart, selEnd);
        } catch {
            // Skip if input type rejects selection range
        }
    }
}

document.addEventListener('DOMContentLoaded', async () => {
    // Auto-capitalize each word across all Customer / Product / Party / Note text inputs
    document.addEventListener('focusin', (e) => {
        if (isAutoCapitalizeTarget(e.target) && !e.target.hasAttribute('autocapitalize')) {
            e.target.setAttribute('autocapitalize', 'words');
        }
    }, true);
    document.addEventListener('input', (e) => applyAutoCapitalize(e.target, false), true);
    document.addEventListener('change', (e) => applyAutoCapitalize(e.target, true), true);

    // Prevent accidental +/- value changes on all number inputs via Up/Down keys or mouse wheel
    document.addEventListener('keydown', (e) => {
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target?.tagName === 'INPUT' && e.target.type === 'number') {
            e.preventDefault();
        }
    });
    document.addEventListener('wheel', () => {
        const active = document.activeElement;
        if (active?.tagName === 'INPUT' && active.type === 'number') {
            active.blur();
        }
    }, { passive: true });

    const userCtx = getCurrentUserContext();
    const roleBadge = document.getElementById('emi-role-badge');
    if (roleBadge) {
        roleBadge.textContent = userCtx.isAdmin ? `ADMIN · ${userCtx.username}` : `STAFF · ${userCtx.username}`;
    }

    const hashView = window.location.hash.replace(/^#/, '');
    if (hashView) {
        ctx.activeView = resolveAliasedView(hashView);
    }

    const themeIcon = document.getElementById('theme-icon');
    const themeLabel = document.getElementById('theme-label');
    const isDark = document.documentElement.classList.contains('dark');
    if (themeIcon) themeIcon.textContent = isDark ? 'light_mode' : 'dark_mode';
    if (themeLabel) themeLabel.textContent = isDark ? 'Light Mode' : 'Dark Mode';

    document.getElementById('emi-refresh-btn')?.addEventListener('click', async () => {
        const btn = document.getElementById('emi-refresh-btn');
        if (btn) btn.disabled = true;
        try {
            await reloadAll();
            await renderActiveView();
        } finally {
            if (btn) btn.disabled = false;
        }
    });

    try {
        await reloadAll();
        await renderActiveView();
    } catch (err) {
        console.error('[ManageEMI] Init error:', err);
        const container = document.getElementById('emi-view-container');
        if (container) {
            container.innerHTML = `<div class="p-6 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm font-bold">Failed to load EMI data: ${err.message}</div>`;
        }
    }
});
