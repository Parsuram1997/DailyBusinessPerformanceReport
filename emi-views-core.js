// emi-views-core.js - Views 1 to 6: Dashboard, Unified Add Customer + Product + Finance, All Customers, EMI Schedule
import {
    MIN_DOWN_PAYMENT_PERCENT,
    round2,
    formatINR,
    getMinDownPayment,
    validateDownPayment,
    buildNextInvoiceNumber,
    addFrequencyDate,
    calculateEmiSchedule,
    calculateEarlySettlement,
    calculateBorrowerRiskScore,
    formatDateISO
} from './emi-calc.js';
import {
    getCurrentUserContext,
    maskPAN,
    maskAadhaar,
    decryptSensitive,
    validateMobile,
    validatePAN,
    validateAadhaar
} from './emi-security.js';
import {
    EMI_ONLINE_ACCOUNTS,
    saveCustomerWithKyc,
    getCustomerKycDecrypted,
    saveProduct,
    collectUpfrontProcessingFeeNow,
    createFinanceAccount,
    updateFinanceAccount,
    adjustInstallmentScheduleRow,
    updateFinanceDeviceLockStatus,
    generateAndSaveAgreementForAccount,
    adminDeleteCustomer,
    adminDeleteFinanceAccount
} from './emi-db.js?v=318';
import {
    INDIA_STATES_DISTRICTS,
    findStateByDistrict,
    matchIndiaStateName,
    matchDistrictInState
} from './india-locations.js';
import {
    triggerDataUriDownload,
    printPdfDataUri
} from './emi-agreement.js?v=318';

let _dashboardChart = null;

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function compressImageFile(file, maxWidth = 720, quality = 0.72) {
    return new Promise((resolve, reject) => {
        if (!file) return resolve('');
        if (file.type === 'application/pdf') {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(file);
            return;
        }
        const reader = new FileReader();
        reader.onerror = reject;
        reader.onload = (e) => {
            const img = new Image();
            img.onerror = reject;
            img.onload = () => {
                const scale = Math.min(1, maxWidth / img.width);
                const canvas = document.createElement('canvas');
                canvas.width = Math.round(img.width * scale);
                canvas.height = Math.round(img.height * scale);
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/jpeg', quality));
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    });
}

function kpiCard(label, value, icon, color = 'blue', sub = '') {
    const palette = {
        blue: 'from-blue-600/15 to-blue-600/5 border-blue-500/25 text-blue-500',
        emerald: 'from-emerald-600/15 to-emerald-600/5 border-emerald-500/25 text-emerald-500',
        amber: 'from-amber-500/15 to-amber-500/5 border-amber-500/25 text-amber-500',
        rose: 'from-rose-600/15 to-rose-600/5 border-rose-500/25 text-rose-500',
        indigo: 'from-indigo-600/15 to-indigo-600/5 border-indigo-500/25 text-indigo-400',
        cyan: 'from-cyan-600/15 to-cyan-600/5 border-cyan-500/25 text-cyan-400',
        slate: 'from-slate-600/15 to-slate-600/5 border-slate-500/25 text-slate-400'
    }[color] || 'from-blue-600/15 to-blue-600/5 border-blue-500/25 text-blue-500';

    return `
        <div class="p-4 rounded-2xl bg-gradient-to-br ${palette.split(' text-')[0]} bg-white dark:bg-slate-900/90 border shadow-sm flex flex-col justify-between">
            <div class="flex items-center justify-between gap-2 mb-2">
                <span class="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">${esc(label)}</span>
                <div class="size-8 rounded-xl bg-white/60 dark:bg-slate-800/80 flex items-center justify-center ${palette.split(' ').pop()}">
                    <span class="material-symbols-outlined text-lg">${icon}</span>
                </div>
            </div>
            <div class="text-lg md:text-xl font-black text-slate-900 dark:text-white tracking-tight font-mono">${esc(value)}</div>
            ${sub ? `<p class="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mt-1">${esc(sub)}</p>` : ''}
        </div>
    `;
}

// ==================== 1. EMI DASHBOARD ====================
export function renderDashboardView(container, ctx) {
    const { state, navigate } = ctx;
    const today = formatDateISO(new Date());

    const approvedPendingAccounts = state.accounts.filter(a => a.status === 'APPROVED' || a.disbursed === false);
    const disbursedAccounts = state.accounts.filter(a => a.status !== 'APPROVED' && a.disbursed !== false);
    const activeAccounts = state.accounts.filter(a => a.status === 'ACTIVE');
    const closedAccounts = state.accounts.filter(a => a.status === 'CLOSED' || a.status === 'FORECLOSED');
    const validPayments = state.payments.filter(p => !p.isReversal && p.status !== 'REVERSED');

    const totalFinance = round2(disbursedAccounts.reduce((s, a) => s + Number(a.financePrincipal || 0), 0));
    const totalCollection = round2(validPayments.reduce((s, p) => s + Number(p.amount || 0), 0));
    const principalOutstanding = round2(activeAccounts.reduce((s, a) => s + Number(a.outstandingPrincipal || 0), 0));
    const interestOutstanding = round2(activeAccounts.reduce((s, a) => s + Number(a.outstandingInterest || 0), 0));
    const interestEarned = round2(validPayments.reduce((s, p) => s + Number(p.allocatedInterest || 0), 0));
    const todayCollection = round2(validPayments.filter(p => p.paymentDate === today).reduce((s, p) => s + Number(p.amount || 0), 0));

    const activeAccIds = new Set(activeAccounts.map(a => a.id));
    const unpaidInsts = state.installments.filter(i => activeAccIds.has(i.accountId) && Number(i.remainingAmount || 0) > 0.01);
    const todayDue = round2(unpaidInsts.filter(i => i.dueDate === today).reduce((s, i) => s + Number(i.remainingAmount || 0), 0));
    const overdueRows = unpaidInsts.filter(i => i.dueDate && i.dueDate < today);
    const overdueAmount = round2(overdueRows.reduce((s, i) => s + Number(i.remainingAmount || 0), 0));

    const activeCustomerIds = new Set(activeAccounts.map(a => a.customerId));

    // Processing & Setup Fees aggregations across finance accounts
    const totalDocFee = round2(state.accounts.reduce((s, a) => s + Number(a.fees?.documentationFee || 0), 0));
    const totalLockFee = round2(state.accounts.reduce((s, a) => s + Number(a.fees?.deviceLockFee || 0), 0));
    const totalAutoFee = round2(state.accounts.reduce((s, a) => s + Number(a.fees?.autoCollectionFee || 0), 0));
    const totalProcFee = round2(state.accounts.reduce((s, a) => s + Number(a.fees?.financeProcessingFee || 0), 0));
    const totalAllFees = round2(state.accounts.reduce((s, a) => s + Number(a.totalFees ?? a.fees?.totalFees ?? 0), 0));
    const upfrontFees = round2(state.accounts.filter(a => (a.fees?.feeTreatment || 'UPFRONT') === 'UPFRONT').reduce((s, a) => s + Number(a.totalFees ?? a.fees?.totalFees ?? 0), 0));
    const financedFees = round2(state.accounts.filter(a => a.fees?.feeTreatment === 'FINANCE').reduce((s, a) => s + Number(a.totalFees ?? a.fees?.totalFees ?? 0), 0));
    const docFeeCount = state.accounts.filter(a => Number(a.fees?.documentationFee || 0) > 0).length;
    const lockFeeCount = state.accounts.filter(a => Number(a.fees?.deviceLockFee || 0) > 0).length;
    const autoFeeCount = state.accounts.filter(a => Number(a.fees?.autoCollectionFee || 0) > 0).length;
    const procFeeCount = state.accounts.filter(a => Number(a.fees?.financeProcessingFee || 0) > 0).length;

    // Build last 6 months collection series
    const monthBuckets = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const label = d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
        monthBuckets.push({ ym, label, cash: 0, digital: 0 });
    }
    validPayments.forEach(p => {
        const ym = String(p.paymentDate || '').slice(0, 7);
        const b = monthBuckets.find(m => m.ym === ym);
        if (b) {
            if (p.mode === 'CASH') b.cash = round2(b.cash + Number(p.amount || 0));
            else b.digital = round2(b.digital + Number(p.amount || 0));
        }
    });

    const urgentFollowups = unpaidInsts
        .filter(i => i.dueDate && i.dueDate <= today)
        .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))
        .slice(0, 8);

    container.innerHTML = `
        ${approvedPendingAccounts.length > 0 ? `
            <div class="p-3 sm:p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                <div class="flex items-start sm:items-center gap-2.5 min-w-0">
                    <span class="size-8 rounded-xl bg-amber-500/20 text-amber-500 flex items-center justify-center shrink-0">
                        <span class="material-symbols-outlined text-lg">pending_actions</span>
                    </span>
                    <div class="min-w-0">
                        <div class="font-black text-amber-500 uppercase tracking-wide text-[11px]">Phase 1 Approved — Awaiting Signed Agreement (${approvedPendingAccounts.length})</div>
                        <div class="text-[11px] text-slate-600 dark:text-slate-300 truncate">${approvedPendingAccounts.map(a => `${esc(a.accountId)} (${esc(a.customerName)})`).join(' · ')}</div>
                    </div>
                </div>
                <button type="button" onclick="window.emiNavigate('agreements')" class="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-black text-[11px] shrink-0 cursor-pointer">Upload Signed &amp; Disburse →</button>
            </div>
        ` : ''}

        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 md:gap-4">
            ${kpiCard('Total Disbursed', formatINR(totalFinance), 'account_balance', 'blue', `${disbursedAccounts.length} disbursed${approvedPendingAccounts.length ? ` · ${approvedPendingAccounts.length} pending sign` : ''}`)}
            ${kpiCard('Total Collection', formatINR(totalCollection), 'payments', 'emerald', `${validPayments.length} posted receipt(s)`)}
            ${kpiCard('Principal Outstanding', formatINR(principalOutstanding), 'hourglass_top', 'indigo', 'Active loan principal')}
            ${kpiCard('Interest Outstanding', formatINR(interestOutstanding), 'percent', 'cyan', 'Uncollected future interest')}
            ${kpiCard('Interest Earned', formatINR(interestEarned), 'trending_up', 'emerald', 'Realized interest income')}
            ${kpiCard("Today's Collection", formatINR(todayCollection), 'today', 'blue', today)}
            ${kpiCard("Today's Due", formatINR(todayDue), 'event', 'amber', 'Scheduled for today')}
            ${kpiCard('Overdue Amount', formatINR(overdueAmount), 'warning', 'rose', `${overdueRows.length} overdue EMI(s)`)}
            ${kpiCard('Active Customers', String(activeCustomerIds.size), 'group', 'blue', `${state.customers.length} total registered`)}
            ${kpiCard('Closed Accounts', String(closedAccounts.length), 'task_alt', 'slate', `${activeAccounts.length} currently active`)}
            ${kpiCard('Total Processing Fees', formatINR(totalAllFees), 'receipt_long', 'emerald', `Upfront: ${formatINR(upfrontFees)} · Financed: ${formatINR(financedFees)}`)}
            ${kpiCard('Documentation Fee', formatINR(totalDocFee), 'description', 'blue', `${docFeeCount} account(s) · KYC & Agreement`)}
            ${kpiCard('Mobile Lock / Security Fee', formatINR(totalLockFee), 'phonelink_lock', 'indigo', `${lockFeeCount} account(s) · Device Security`)}
            ${kpiCard('Auto Collection Setup Fee', formatINR(totalAutoFee), 'autorenew', 'cyan', `${autoFeeCount} account(s) · eNACH / AutoPay`)}
            ${kpiCard('Finance Processing Fee', formatINR(totalProcFee), 'settings', 'amber', `${procFeeCount} account(s) · Account Setup`)}
        </div>

        <div class="grid grid-cols-1 xl:grid-cols-3 gap-5">
            <!-- Monthly Collection Chart -->
            <div class="xl:col-span-2 p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/15 shadow-sm flex flex-col">
                <div class="flex items-center justify-between gap-3 mb-4">
                    <div>
                        <h3 class="text-sm font-black uppercase tracking-wider text-slate-800 dark:text-white flex items-center gap-2">
                            <span class="material-symbols-outlined text-blue-500">bar_chart</span>
                            Monthly EMI Collection (Cash vs Online)
                        </h3>
                        <p class="text-[11px] text-slate-500 dark:text-slate-400">6-month cashflow breakdown across posted receipts</p>
                    </div>
                    <button onclick="window.emiNavigate('reports')" class="text-xs font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">Full Reports →</button>
                </div>
                <div class="relative h-64 w-full">
                    <canvas id="emi-monthly-chart"></canvas>
                </div>
            </div>

            <!-- Due Today & Overdue Snapshot -->
            <div class="p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/15 shadow-sm flex flex-col">
                <div class="flex items-center justify-between gap-2 mb-3">
                    <h3 class="text-sm font-black uppercase tracking-wider text-slate-800 dark:text-white flex items-center gap-2">
                        <span class="material-symbols-outlined text-rose-500">notification_important</span>
                        Due Today & Overdue
                    </h3>
                    <button onclick="window.emiNavigate('overdue')" class="text-xs font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">View All</button>
                </div>
                ${urgentFollowups.length === 0 ? `
                    <div class="flex-1 flex flex-col items-center justify-center py-10 text-center text-slate-400">
                        <span class="material-symbols-outlined text-4xl text-emerald-500 mb-2">verified</span>
                        <p class="text-xs font-bold">No pending dues for today or earlier!</p>
                    </div>
                ` : `
                    <div class="space-y-2.5 overflow-y-auto max-h-64 pr-1">
                        ${urgentFollowups.map(row => {
                            const isLate = row.dueDate < today;
                            return `
                                <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-white/5 flex items-center justify-between gap-2">
                                    <div class="min-w-0">
                                        <div class="text-xs font-black text-slate-800 dark:text-white truncate">${esc(row.customerName)}</div>
                                        <div class="text-[10px] font-semibold text-slate-500 dark:text-slate-400">${esc(row.accountCode)} · EMI #${row.installmentNo} · Due ${esc(row.dueDate)}</div>
                                    </div>
                                    <div class="flex items-center gap-2 shrink-0">
                                        <span class="text-xs font-black font-mono ${isLate ? 'text-rose-500' : 'text-amber-500'}">${formatINR(row.remainingAmount)}</span>
                                        <button onclick="window.emiQuickCollect('${esc(row.accountId)}')" class="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-black cursor-pointer">Collect</button>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                `}
            </div>
        </div>
    `;

    if (typeof Chart !== 'undefined') {
        const canvas = document.getElementById('emi-monthly-chart');
        if (canvas) {
            if (_dashboardChart) {
                _dashboardChart.destroy();
                _dashboardChart = null;
            }
            const isDark = document.documentElement.classList.contains('dark');
            _dashboardChart = new Chart(canvas.getContext('2d'), {
                type: 'bar',
                data: {
                    labels: monthBuckets.map(m => m.label),
                    datasets: [
                        {
                            label: 'Cash (Daily Record Linked)',
                            data: monthBuckets.map(m => m.cash),
                            backgroundColor: 'rgba(16, 185, 129, 0.8)',
                            borderRadius: 6
                        },
                        {
                            label: 'Online',
                            data: monthBuckets.map(m => m.digital),
                            backgroundColor: 'rgba(37, 99, 235, 0.85)',
                            borderRadius: 6
                        }
                    ]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: {
                        legend: {
                            labels: { color: isDark ? '#cbd5e1' : '#334155', font: { size: 11, weight: 'bold' } }
                        }
                    },
                    scales: {
                        x: {
                            stacked: true,
                            ticks: { color: isDark ? '#94a3b8' : '#64748b', font: { size: 11 } },
                            grid: { display: false }
                        },
                        y: {
                            stacked: true,
                            ticks: {
                                color: isDark ? '#94a3b8' : '#64748b',
                                callback: (v) => '₹' + Number(v).toLocaleString('en-IN')
                            },
                            grid: { color: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.06)' }
                        }
                    }
                }
            });
        }
    }
}

// ==================== 2. UNIFIED ADD CUSTOMER + PRODUCT + FINANCE ====================
export function renderAddCustomerView(container, ctx) {
    const { state, settings, editingCustomer, navigate, reloadAll } = ctx;
    const userCtxNow = getCurrentUserContext();
    const isAdmin = userCtxNow.isAdmin;
    const partner1Label = String(settings?.partner1Name || 'Parsuram Naik').trim();
    const partner2Label = String(settings?.partner2Name || 'Ramesh Kumar Dalai').trim();
    const partnerChoices = [partner1Label, partner2Label].filter((v, idx, arr) => v && arr.indexOf(v) === idx);
    const c = editingCustomer || null;
    const occupationOptions = (() => {
        const defaults = [
            'Business / Shopkeeper',
            'Farmer / Agriculture',
            'Government Job',
            'Private Job',
            'Self-Employed',
            'Daily Wage / Labour',
            'Driver / Transport',
            'Student',
            'Homemaker',
            'Retired / Pensioner',
            'Other'
        ];
        const cur = String(c?.occupation || '').trim();
        if (cur && !defaults.some(o => o.toLowerCase() === cur.toLowerCase())) {
            defaults.unshift(cur);
        }
        return defaults;
    })();
    const defaultDistrictVal = c ? (c.city || 'Sukma') : 'Sukma';
    const defaultStateVal = c
        ? (matchIndiaStateName(c.state) || findStateByDistrict(defaultDistrictVal) || 'Chhattisgarh')
        : 'Chhattisgarh';
    const initialDistrictOptions = (() => {
        const list = [...(INDIA_STATES_DISTRICTS[defaultStateVal] || [])];
        if (defaultDistrictVal && !list.some(d => d.toLowerCase() === defaultDistrictVal.toLowerCase())) {
            list.unshift(defaultDistrictVal);
        }
        return list;
    })();
    const nextCustCode = c ? c.customerId : `EMI-C-${String(state.customers.length + 1).padStart(4, '0')}`;
    const availableProducts = state.products.filter(p => p.status === 'AVAILABLE');
    const today = formatDateISO(new Date());
    const nextInvoiceNo = buildNextInvoiceNumber(state.products, today);
    const defaultFirstDue = addFrequencyDate(today, 1, settings.defaultFrequency || 'MONTHLY');

    let photoBase64 = c ? (c.photoData || '') : '';
    let signatureBase64 = c ? (c.signatureData || '') : '';
    let idDocBase64 = '';
    let addressDocBase64 = '';
    let addressDocBackBase64 = '';
    let passbookDocBase64 = '';
    const partyPhotos = {
        'cust-cb1': c?.coBorrower1?.photoData || '',
        'cust-cb2': c?.coBorrower2?.photoData || '',
        'cust-guar': c?.guarantor?.photoData || '',
        'cust-wit1': c?.witness1?.photoData || '',
        'cust-wit2': c?.witness2?.photoData || ''
    };

    // Initial workflow modes:
    // - If editingCustomer -> load their linked Finance Account & Product automatically so Customer + Product + Finance all edit together
    // - If preselectCustomerId -> Existing Customer + Product + Finance ON
    // - If preselectProductId -> Product EXISTING + Finance ON
    // - Otherwise (fresh Add Customer) -> New Customer + New Product + Finance ON
    const custAccounts = c ? (state.accounts || []).filter(a => a.customerId === c.id) : [];
    const editingAcc = c
        ? (custAccounts.find(a => a.id === ctx.editingAccountId) || custAccounts.find(a => a.status === 'ACTIVE') || custAccounts[0] || null)
        : null;
    const savedCredit = editingAcc?.creditProfile || c?.creditProfile || {};
    const defaultAuthPerson = (() => {
        const savedAuth = String(editingAcc?.authorizedPerson || '').trim();
        if (savedAuth) return savedAuth;
        const uLow = String(userCtxNow.username || '').toLowerCase();
        if (partner2Label && (uLow.includes(partner2Label.toLowerCase()) || uLow.includes('ramesh') || uLow.includes('dalai'))) {
            return partner2Label;
        }
        return partner1Label;
    })();
    const editingAccPaidTotal = editingAcc ? Number(editingAcc.paidTotal || 0) : 0;
    const editingAccHasPayments = editingAccPaidTotal > 0.009;
    let custMode = (!c && ctx.preselectCustomerId) ? 'EXISTING' : 'NEW';
    let prdMode = (!editingAcc && ctx.preselectProductId && availableProducts.some(p => p.id === ctx.preselectProductId)) ? 'EXISTING' : 'NEW';
    let editingProd = editingAcc ? (state.products.find(p => p.id === editingAcc.productId) || null) : null;
    let createFinanceEnabled = !c || Boolean(editingAcc);
    let includeProductEnabled = !c || Boolean(editingAcc || editingProd);

    // Session cache prevents orphan duplicate customer/product/account creation if user retries after downstream error
    let sessionSavedCustomerId = null;
    let sessionSavedProductId = null;
    let sessionCreatedAccount = null;
    let sessionGeneratedAgreement = null;
    let isUnifiedSubmitting = false;
    let collectedUpfrontFeeInfo = (editingAcc?.fees?.upfrontFeeCollected && editingAcc?.fees?.upfrontFeeTxnId)
        ? { ...editingAcc.fees }
        : ((editingAcc && editingAcc.disbursed !== false && editingAcc.status !== 'APPROVED' && (editingAcc.fees?.feeTreatment || 'UPFRONT') === 'UPFRONT' && Number(editingAcc.totalFees ?? editingAcc.fees?.totalFees ?? 0) > 0)
            ? {
                ...editingAcc.fees,
                totalFees: Number(editingAcc.totalFees ?? editingAcc.fees?.totalFees ?? 0),
                upfrontFeeCollected: true,
                upfrontFeeTxnId: `emi_fee_${editingAcc.id}`,
                upfrontFeeLinkId: `link_fee_${editingAcc.id}`
            }
            : null);

    // Calculator state
    let customDueDates = [];
    let customAmounts = [];
    let isVariableMode = false;
    let lastPreview = null;

    const custBtnCls = (active) => active
        ? 'bg-blue-600 text-white shadow-sm'
        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-blue-500/10';

    const renderPartyPhotoBox = (prefix, label, data = {}) => {
        const photoSrc = String(data?.photoData || '').trim();
        return `
            <div class="pt-2 border-t border-slate-200/70 dark:border-white/10 space-y-2">
                <label class="block text-[9px] font-bold uppercase text-slate-400">Photograph (Opt.)</label>
                <label for="${prefix}-photo" class="cursor-pointer w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-blue-600/15 hover:bg-blue-600/25 border border-blue-500/35 text-xs font-bold text-blue-400 transition">
                    <span class="material-symbols-outlined text-base">add_a_photo</span>
                    <span>${photoSrc ? 'Change Photo' : 'Upload Photo (Opt.)'}</span>
                </label>
                <input id="${prefix}-photo" data-party-photo="${prefix}" type="file" accept="image/*" class="hidden">
                <div id="${prefix}-photo-wrap" class="${photoSrc ? 'block' : 'hidden'} relative group rounded-xl border border-blue-500/35 bg-white dark:bg-slate-950 p-1.5">
                    <img id="${prefix}-photo-preview" src="${esc(photoSrc)}" onclick="window.previewKycZoom && window.previewKycZoom(this.src, '${esc(label)} Photograph')" class="w-full h-36 sm:h-40 rounded-lg object-contain cursor-zoom-in" title="Click to Zoom">
                    <span class="absolute bottom-2.5 right-2.5 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[10px] font-bold inline-flex items-center gap-1 pointer-events-none"><span class="material-symbols-outlined text-[13px]">zoom_in</span> Click to Zoom</span>
                    <button type="button" data-party-photo-clear="${prefix}" class="absolute top-2.5 right-2.5 size-7 rounded-lg bg-rose-600/90 text-white hover:bg-rose-600 flex items-center justify-center shadow transition cursor-pointer" title="Remove photo">
                        <span class="material-symbols-outlined text-sm">close</span>
                    </button>
                </div>
            </div>
        `;
    };
    const renderMiniPartyCard = (prefix, label, data = {}) => `
        <div class="p-3 rounded-xl bg-slate-50/80 dark:bg-slate-800/50 border border-slate-200 dark:border-white/10 space-y-2">
            <div class="text-[10px] font-black uppercase tracking-wider text-blue-500">${label}</div>
            <div>
                <label class="block text-[9px] font-bold uppercase text-slate-400 mb-0.5">Full Name</label>
                <input id="${prefix}-name" type="text" value="${esc(data?.name || '')}" placeholder="Optional full name" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold">
            </div>
            <div>
                <label class="block text-[9px] font-bold uppercase text-slate-400 mb-0.5">Mobile No (Opt.)</label>
                <input id="${prefix}-mobile" type="tel" maxlength="10" value="${esc(data?.mobile || '')}" placeholder="10-digit mobile" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold">
            </div>
            ${renderPartyPhotoBox(prefix, label, data)}
        </div>
    `;
    const renderWitnessCard = (prefix, label, data = {}, isMandatory = false) => {
        const star = isMandatory ? ' <span class="text-rose-500 font-black">*</span>' : '';
        return `
        <div class="p-3 rounded-xl bg-slate-50/80 dark:bg-slate-800/50 border ${isMandatory ? 'border-amber-500/35' : 'border-slate-200 dark:border-white/10'} space-y-2">
            <div class="flex items-center justify-between gap-2">
                <span class="text-[10px] font-black uppercase tracking-wider text-indigo-400">${label}</span>
                ${isMandatory ? '<span class="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-400 border border-rose-500/25 text-[9px] font-black uppercase">Required</span>' : ''}
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                    <label class="block text-[9px] font-bold uppercase text-slate-400 mb-0.5">Full Name${star}</label>
                    <input id="${prefix}-name" type="text" value="${esc(data?.name || '')}" placeholder="Witness name" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold">
                </div>
                <div>
                    <label class="block text-[9px] font-bold uppercase text-slate-400 mb-0.5">Father's Name (Opt.)</label>
                    <input id="${prefix}-father" type="text" value="${esc(data?.fatherName || '')}" placeholder="Father / Husband name" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold">
                </div>
                <div>
                    <label class="block text-[9px] font-bold uppercase text-slate-400 mb-0.5">Mobile${star}</label>
                    <input id="${prefix}-mobile" type="tel" maxlength="10" value="${esc(data?.mobile || '')}" placeholder="10-digit mobile" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold">
                </div>
                <div>
                    <label class="block text-[9px] font-bold uppercase text-slate-400 mb-0.5">PIN Code</label>
                    <input id="${prefix}-pin" type="text" maxlength="6" value="${esc(data?.pin || '')}" placeholder="6-digit PIN" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold">
                </div>
            </div>
            <div>
                <label class="block text-[9px] font-bold uppercase text-slate-400 mb-0.5">Full Address${star}</label>
                <input id="${prefix}-addr" type="text" value="${esc(data?.address || '')}" placeholder="Village / Post / Dist" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold">
            </div>
            ${renderPartyPhotoBox(prefix, label, data)}
        </div>
    `;
    };
    const hasExistingWitness = Boolean(c?.cannotSign || c?.witness1?.name || c?.witness2?.name);

    container.innerHTML = `
        <form id="emi-unified-form" class="w-full space-y-5">
            <!-- SECTION 1: CUSTOMER BASIC & ADDRESS DETAILS -->
            <section id="sec-customer-card" class="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/20 shadow-sm space-y-4">
                <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 border-b border-slate-200 dark:border-white/10 pb-3">
                    <div class="flex items-start gap-2.5 min-w-0">
                        <span class="size-7 shrink-0 rounded-lg bg-blue-600 text-white text-xs font-black flex items-center justify-center mt-0.5">1</span>
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-1.5 flex-wrap">
                                <span class="material-symbols-outlined text-blue-500 text-lg shrink-0">person_add</span>
                                <h2 class="text-sm sm:text-base font-black text-slate-900 dark:text-white leading-tight">
                                    ${c ? (editingAcc ? 'Edit Customer, Product &amp; Finance' : 'Edit Customer') : 'Customer &amp; Address Details'}
                                </h2>
                                <span class="px-2 py-0.5 rounded-lg bg-blue-600/15 border border-blue-500/30 text-blue-600 dark:text-blue-400 text-[10px] font-black font-mono whitespace-nowrap">ID: ${esc(nextCustCode)}${editingAcc ? ` · ${esc(editingAcc.accountId)}` : ''}</span>
                                <span class="px-2 py-0.5 rounded-lg bg-rose-500/10 border border-rose-500/25 text-rose-500 text-[10px] font-black whitespace-nowrap">* Compulsory fields</span>
                            </div>
                            <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Customer profile, mobile numbers &amp; residential address.</p>
                        </div>
                    </div>
                    <div class="flex flex-wrap items-center gap-2 shrink-0">
                        ${c && custAccounts.length > 1 ? `
                            <div class="flex items-center gap-1.5 w-full sm:w-auto">
                                <span class="text-[10px] font-black uppercase text-amber-500 shrink-0">Account:</span>
                                <select id="edit-acc-switcher" class="flex-1 sm:flex-initial rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400 px-2.5 py-1.5 text-xs font-black">
                                    ${custAccounts.map(a => `<option value="${esc(a.id)}" ${editingAcc && editingAcc.id === a.id ? 'selected' : ''}>${esc(a.accountId)} · ${esc(a.productName)} (${esc(a.status)})</option>`).join('')}
                                </select>
                            </div>
                        ` : ''}
                        ${!c ? `
                            <div class="grid grid-cols-2 sm:flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10 w-full sm:w-auto">
                                <button type="button" id="cust-mode-new" class="px-3 py-1.5 rounded-lg text-[11px] font-black transition-all cursor-pointer text-center whitespace-nowrap ${custBtnCls(custMode === 'NEW')}">+ New Customer</button>
                                <button type="button" id="cust-mode-existing" class="px-3 py-1.5 rounded-lg text-[11px] font-black transition-all cursor-pointer text-center whitespace-nowrap ${custBtnCls(custMode === 'EXISTING')}">Existing (${state.customers.length})</button>
                            </div>
                        ` : ''}
                    </div>
                </div>

                <!-- Existing Customer Selector -->
                <div id="cust-existing-wrap" class="${custMode === 'EXISTING' ? '' : 'hidden'} space-y-3">
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
                        <div>
                            <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Select Existing Customer <span class="text-rose-500 font-black">*</span></label>
                            <select id="cust-existing-select" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/80 px-3 py-2.5 text-sm font-semibold">
                                <option value="">-- Select Customer --</option>
                                ${state.customers.map(x => `<option value="${esc(x.id)}" ${ctx.preselectCustomerId === x.id ? 'selected' : ''}>${esc(x.name)} (${esc(x.customerId)} · ${esc(x.mobile)})</option>`).join('')}
                            </select>
                        </div>
                        <div id="cust-existing-summary" class="p-3 rounded-xl bg-blue-500/5 border border-blue-500/20 text-xs">
                            Select an existing customer to attach a new Product & Finance account below.
                        </div>
                    </div>
                </div>

                <!-- New / Edit Customer Form Fields -->
                <div id="cust-new-wrap" class="${custMode === 'NEW' ? '' : 'hidden'} space-y-5">
                    <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                            <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Full Name <span class="text-rose-500 font-black">*</span></label>
                            <input id="cust-name" type="text" value="${esc(c?.name || '')}" placeholder="Customer full name" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/80 px-3 py-2 text-sm font-semibold focus:border-blue-500 focus:ring-blue-500">
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Mobile Number <span class="text-rose-500 font-black">*</span></label>
                            <input id="cust-mobile" type="tel" maxlength="10" value="${esc(c?.mobile || '')}" placeholder="10-digit mobile" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/80 px-3 py-2 text-sm font-semibold">
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Alternate Mobile</label>
                            <input id="cust-alt-mobile" type="tel" maxlength="10" value="${esc(c?.altMobile || '')}" placeholder="Optional" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/80 px-3 py-2 text-sm font-semibold">
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Father / Guardian Name</label>
                            <input id="cust-guardian" type="text" value="${esc(c?.guardianName || '')}" placeholder="S/O or W/O" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/80 px-3 py-2 text-sm font-semibold">
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Occupation</label>
                            <select id="cust-occupation" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/80 px-3 py-2 text-sm font-semibold">
                                <option value="">-- Select Occupation --</option>
                                ${occupationOptions.map(occ => `<option value="${esc(occ)}" ${(c?.occupation || '').trim().toLowerCase() === occ.toLowerCase() ? 'selected' : ''}>${esc(occ)}</option>`).join('')}
                            </select>
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Monthly Income (₹)</label>
                            <input id="cust-income" type="number" min="0" step="100" value="${esc(c?.monthlyIncome || '')}" placeholder="0" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/80 px-3 py-2 text-sm font-semibold">
                        </div>
                    </div>

                    <div class="grid grid-cols-1 md:grid-cols-12 gap-3">
                        <div class="md:col-span-5">
                            <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Full Residential Address <span class="text-rose-500 font-black">*</span></label>
                            <input id="cust-address" type="text" value="${esc(c?.address || '')}" placeholder="House No, Street / Village, Post" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/80 px-3 py-2 text-sm font-semibold">
                        </div>
                        <div class="md:col-span-3">
                            <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">State (India)</label>
                            <select id="cust-state" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/80 px-3 py-2 text-sm font-semibold">
                                ${Object.keys(INDIA_STATES_DISTRICTS).sort().map(st => `<option value="${esc(st)}" ${st === defaultStateVal ? 'selected' : ''}>${esc(st)}</option>`).join('')}
                            </select>
                        </div>
                        <div class="md:col-span-2">
                            <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">District</label>
                            <select id="cust-city" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/80 px-3 py-2 text-sm font-semibold">
                                ${initialDistrictOptions.map(d => `<option value="${esc(d)}" ${d.toLowerCase() === defaultDistrictVal.toLowerCase() ? 'selected' : ''}>${esc(d)}</option>`).join('')}
                            </select>
                        </div>
                        <div class="md:col-span-2">
                            <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">PIN Code <span id="cust-pin-status" class="text-[9px] text-blue-400 normal-case font-bold"></span></label>
                            <input id="cust-pincode" type="text" maxlength="6" value="${esc(c ? (c.pincode || '494115') : '494115')}" placeholder="6-digit PIN" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/80 px-3 py-2 text-sm font-semibold font-mono">
                        </div>
                    </div>
                </div>
            </section>

            <!-- SECTION 2: SECURE KYC VAULT, PHOTO, SIGNATURE & PASSBOOK -->
            <section id="sec-kyc-card" class="${custMode === 'NEW' ? '' : 'hidden'} p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-cyan-500/25 shadow-sm space-y-4">
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 dark:border-white/10 pb-3">
                    <div class="flex items-start gap-2.5 min-w-0">
                        <span class="size-7 shrink-0 rounded-lg bg-cyan-600 text-white text-xs font-black flex items-center justify-center mt-0.5">2</span>
                        <div class="min-w-0 flex-1">
                            <h2 class="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-1.5 leading-tight">
                                <span class="material-symbols-outlined text-cyan-500 text-lg shrink-0">enhanced_encryption</span>
                                <span class="truncate">Secure KYC Vault, Photo, Sign &amp; Passbook</span>
                            </h2>
                            <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">PAN, Aadhaar, Borrower photo, signature &amp; passbook (AES-GCM encrypted).</p>
                        </div>
                    </div>
                    <span class="px-2.5 py-1 rounded-lg bg-cyan-500/10 border border-cyan-500/25 text-cyan-500 text-[10px] font-black uppercase tracking-wider shrink-0 self-start sm:self-center">Encrypted Vault</span>
                </div>
                <div class="space-y-4">
                        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                            <div>
                                <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">PAN Number ${c?.maskedPan ? `(Current: ${esc(c.maskedPan)})` : ''}</label>
                                <input id="cust-pan" type="text" maxlength="10" placeholder="ABCDE1234F (Leave blank to keep)" class="uppercase w-full rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-3 py-2 text-sm font-mono font-bold">
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">Aadhaar Number ${c?.maskedAadhaar ? `(Current: ${esc(c.maskedAadhaar)})` : ''}</label>
                                <input id="cust-aadhaar" type="text" maxlength="12" placeholder="12-digit Aadhaar (Leave blank to keep)" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-3 py-2 text-sm font-mono font-bold">
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1">KYC Reference ID</label>
                                <input id="cust-kyc-ref" type="text" value="${esc(c?.kycRefId || '')}" placeholder="Auto-generated if blank" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-3 py-2 text-sm font-semibold">
                            </div>
                        </div>

                        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 items-start">
                            <div class="p-3.5 rounded-xl bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200/80 dark:border-white/10">
                                <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1.5">Customer Photograph <span class="text-rose-500 font-black">*</span> <span class="text-[9px] text-blue-500 normal-case font-bold">(Required · Printed on PDF)</span></label>
                                <input id="cust-photo-file" type="file" accept="image/*" class="text-xs w-full file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-blue-600 file:text-white file:font-bold cursor-pointer">
                                <div id="cust-photo-preview-wrap" onclick="window.previewKycZoom && window.previewKycZoom(document.getElementById('cust-photo-preview')?.src, 'Customer Photograph')" class="${photoBase64 ? '' : 'hidden'} mt-2.5 relative group cursor-zoom-in rounded-xl border border-blue-500/30 bg-white dark:bg-slate-950 p-1.5">
                                    <img id="cust-photo-preview" src="${esc(photoBase64)}" class="w-full h-44 sm:h-48 rounded-lg object-contain">
                                    <span class="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[10px] font-bold inline-flex items-center gap-1 pointer-events-none"><span class="material-symbols-outlined text-[13px]">zoom_in</span> Click to Zoom</span>
                                </div>
                            </div>
                            <div class="p-3.5 rounded-xl bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200/80 dark:border-white/10">
                                <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1.5">Borrower Signature (Opt.) <span class="text-[9px] text-purple-400 normal-case font-bold">(Customer Copy only)</span></label>
                                <input id="cust-sig-file" type="file" accept="image/*" class="text-xs w-full file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-purple-600 file:text-white file:font-bold cursor-pointer">
                                <p id="cust-sig-status" class="text-[11px] text-emerald-500 font-bold mt-1.5">${signatureBase64 ? 'Signature loaded ✓ (choose file to replace)' : ''}</p>
                                <div id="cust-sig-preview-wrap" onclick="window.previewKycZoom && window.previewKycZoom(document.getElementById('cust-sig-preview')?.src, 'Borrower Signature')" class="${signatureBase64 ? '' : 'hidden'} mt-2 relative group cursor-zoom-in rounded-xl border border-purple-500/30 bg-white p-1.5">
                                    <img id="cust-sig-preview" src="${esc(signatureBase64)}" class="w-full h-44 sm:h-48 rounded-lg object-contain">
                                    <span class="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[10px] font-bold inline-flex items-center gap-1 pointer-events-none"><span class="material-symbols-outlined text-[13px]">zoom_in</span> Click to Zoom</span>
                                </div>
                            </div>
                            <div class="p-3.5 rounded-xl bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200/80 dark:border-white/10">
                                <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1.5">ID Proof (PAN Card)</label>
                                <input id="cust-id-file" type="file" accept="image/*,.pdf" class="text-xs w-full file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-indigo-600 file:text-white file:font-bold cursor-pointer">
                                <p id="cust-id-status" class="text-[11px] text-emerald-500 font-bold mt-1.5"></p>
                                <div id="cust-id-preview-wrap" onclick="window.previewKycZoom && window.previewKycZoom(document.getElementById('cust-id-preview')?.src, 'ID Proof — PAN Card')" class="hidden mt-2 relative group cursor-zoom-in rounded-xl border border-indigo-500/30 bg-white dark:bg-slate-950 p-1.5">
                                    <img id="cust-id-preview" class="w-full h-44 sm:h-48 rounded-lg object-contain">
                                    <span class="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[10px] font-bold inline-flex items-center gap-1 pointer-events-none"><span class="material-symbols-outlined text-[13px]">zoom_in</span> Click to Zoom</span>
                                </div>
                            </div>
                            <div class="p-3.5 rounded-xl bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200/80 dark:border-white/10">
                                <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1.5">Address Proof — Aadhaar Front</label>
                                <input id="cust-addr-file" type="file" accept="image/*,.pdf" class="text-xs w-full file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-emerald-600 file:text-white file:font-bold cursor-pointer">
                                <p id="cust-addr-status" class="text-[11px] text-emerald-500 font-bold mt-1.5"></p>
                                <div id="cust-addr-preview-wrap" onclick="window.previewKycZoom && window.previewKycZoom(document.getElementById('cust-addr-preview')?.src, 'Address Proof — Aadhaar Front')" class="hidden mt-2 relative group cursor-zoom-in rounded-xl border border-emerald-500/30 bg-white dark:bg-slate-950 p-1.5">
                                    <img id="cust-addr-preview" class="w-full h-44 sm:h-48 rounded-lg object-contain">
                                    <span class="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[10px] font-bold inline-flex items-center gap-1 pointer-events-none"><span class="material-symbols-outlined text-[13px]">zoom_in</span> Click to Zoom</span>
                                </div>
                            </div>
                            <div class="p-3.5 rounded-xl bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200/80 dark:border-white/10">
                                <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1.5">Address Proof — Aadhaar Back</label>
                                <input id="cust-addr-back-file" type="file" accept="image/*,.pdf" class="text-xs w-full file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-emerald-700 file:text-white file:font-bold cursor-pointer">
                                <p id="cust-addr-back-status" class="text-[11px] text-emerald-500 font-bold mt-1.5"></p>
                                <p id="cust-addr-dup-warn" class="hidden text-[11px] font-bold text-amber-500 mt-1">⚠ Same image selected on Front &amp; Back — please verify both sides!</p>
                                <div id="cust-addr-back-preview-wrap" onclick="window.previewKycZoom && window.previewKycZoom(document.getElementById('cust-addr-back-preview')?.src, 'Address Proof — Aadhaar Back')" class="hidden mt-2 relative group cursor-zoom-in rounded-xl border border-emerald-500/30 bg-white dark:bg-slate-950 p-1.5">
                                    <img id="cust-addr-back-preview" class="w-full h-44 sm:h-48 rounded-lg object-contain">
                                    <span class="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[10px] font-bold inline-flex items-center gap-1 pointer-events-none"><span class="material-symbols-outlined text-[13px]">zoom_in</span> Click to Zoom</span>
                                </div>
                            </div>
                            <div class="p-3.5 rounded-xl bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200/80 dark:border-white/10">
                                <label class="block text-[10px] font-black uppercase tracking-wider text-slate-500 mb-1.5">Bank Passbook / Cancelled Cheque <span class="text-[9px] text-cyan-500 normal-case font-bold">(Opt. · Agreement End)</span></label>
                                <input id="cust-passbook-file" type="file" accept="image/*,.pdf" class="text-xs w-full file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-cyan-600 file:text-white file:font-bold cursor-pointer">
                                <p id="cust-passbook-status" class="text-[11px] text-emerald-500 font-bold mt-1.5"></p>
                                <div id="cust-passbook-preview-wrap" onclick="window.previewKycZoom && window.previewKycZoom(document.getElementById('cust-passbook-preview')?.src, 'Bank Passbook / Account Proof')" class="hidden mt-2 relative group cursor-zoom-in rounded-xl border border-cyan-500/30 bg-white dark:bg-slate-950 p-1.5">
                                    <img id="cust-passbook-preview" class="w-full h-44 sm:h-48 rounded-lg object-contain">
                                    <span class="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/80 text-white text-[10px] font-bold inline-flex items-center gap-1 pointer-events-none"><span class="material-symbols-outlined text-[13px]">zoom_in</span> Click to Zoom</span>
                                </div>
                            </div>
                        </div>
                </div>
            </section>

            <!-- SECTION 3: CO-BORROWERS, GUARANTOR & WITNESSES -->
            <section id="sec-parties-card" class="${custMode === 'NEW' ? '' : 'hidden'} p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-purple-500/25 shadow-sm space-y-4">
                <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 border-b border-slate-200 dark:border-white/10 pb-3">
                    <div class="flex items-start gap-2.5 min-w-0">
                        <span class="size-7 shrink-0 rounded-lg bg-purple-600 text-white text-xs font-black flex items-center justify-center mt-0.5">3</span>
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-1.5 flex-wrap">
                                <span class="material-symbols-outlined text-purple-500 text-lg shrink-0">groups</span>
                                <h2 class="text-sm sm:text-base font-black text-slate-900 dark:text-white leading-tight">Co-Borrowers, Guarantor &amp; Witnesses</h2>
                                <span class="px-2 py-0.5 rounded-[4px] bg-amber-500/15 text-amber-400 border border-amber-500/25 text-[10px] font-black uppercase">Optional</span>
                            </div>
                            <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Filled details &amp; optional photos auto-print on Agreement PDF. Enable Witness if customer cannot sign.</p>
                        </div>
                    </div>
                    <label class="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs font-black text-amber-400 cursor-pointer shrink-0">
                        <input id="cust-cannot-sign-chk" type="checkbox" ${hasExistingWitness ? 'checked' : ''} class="rounded text-amber-500">
                        <span>Customer Cannot Sign (Add Witness)</span>
                    </label>
                </div>
                <div id="cust-parties-details" class="space-y-3">
                    <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                        ${renderMiniPartyCard('cust-cb1', 'Co-Borrower 1 (Opt.)', c?.coBorrower1)}
                        ${renderMiniPartyCard('cust-cb2', 'Co-Borrower 2 (Opt.)', c?.coBorrower2)}
                        ${renderMiniPartyCard('cust-guar', 'Guarantor / Signatory (Opt.)', c?.guarantor)}
                    </div>
                    <div id="cust-witness-wrap" class="${hasExistingWitness ? '' : 'hidden'} space-y-2.5 pt-2.5 border-t border-slate-200/70 dark:border-white/10">
                        <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] font-bold text-amber-400">
                            <span class="flex items-center gap-1.5">
                                <span class="material-symbols-outlined text-sm shrink-0">fingerprint</span>
                                <span>Thumbprint / Cannot-Sign Mode: Witness 1 details (Full Name, Mobile &amp; Address) are compulsory.</span>
                            </span>
                        </div>
                        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                            ${renderWitnessCard('cust-wit1', 'Witness 1 Details', c?.witness1, true)}
                            ${renderWitnessCard('cust-wit2', 'Witness 2 Details (Opt.)', c?.witness2, false)}
                        </div>
                    </div>
                </div>
            </section>

            <!-- SECTION 4: PRODUCT DETAILS -->
            <section id="sec-product-card" class="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-indigo-500/25 shadow-sm space-y-4">
                <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 border-b border-slate-200 dark:border-white/10 pb-3">
                    <div class="flex items-start gap-2.5 min-w-0">
                        <span class="size-7 shrink-0 rounded-lg bg-indigo-600 text-white text-xs font-black flex items-center justify-center mt-0.5">4</span>
                        <div class="min-w-0 flex-1">
                            <h2 id="prd-sec-title" class="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-1.5 leading-tight">
                                <span class="material-symbols-outlined text-indigo-400 text-lg shrink-0">devices</span>
                                <span class="truncate">Product Details (Mobile / Electronics)</span>
                            </h2>
                            <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Category, Brand, Model, IMEI, Serial &amp; Invoice details.</p>
                        </div>
                    </div>
                    <div class="flex flex-wrap items-center gap-2">
                        <div class="flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10">
                            <button type="button" id="prd-mode-new" class="px-3 py-1.5 rounded-lg text-[11px] font-black transition-all cursor-pointer ${custBtnCls(prdMode === 'NEW')}">+ New Product</button>
                            <button type="button" id="prd-mode-existing" class="px-3 py-1.5 rounded-lg text-[11px] font-black transition-all cursor-pointer ${custBtnCls(prdMode === 'EXISTING')}">Available Stock (${availableProducts.length})</button>
                        </div>
                        <button type="button" id="prd-inv-toggle-btn" class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-blue-500/15 border border-slate-200 dark:border-white/10 text-[11px] font-bold cursor-pointer">Inventory (${state.products.length})</button>
                        ${c ? `
                            <label class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-xs font-bold cursor-pointer">
                                <input id="prd-enable-toggle" type="checkbox" ${includeProductEnabled ? 'checked' : ''} class="rounded text-indigo-600">
                                <span>Add Product & Loan</span>
                            </label>
                        ` : ''}
                    </div>
                </div>

                <div id="prd-section-body" class="${includeProductEnabled ? '' : 'hidden'} space-y-4 text-xs">
                    <!-- Select Available Existing Product -->
                    <div id="prd-existing-wrap" class="${prdMode === 'EXISTING' ? '' : 'hidden'} space-y-2">
                        <label class="block text-[10px] font-black uppercase text-slate-500">Select Available Product <span class="text-rose-500 font-black">*</span></label>
                        <select id="prd-existing-select" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2.5 text-sm font-semibold">
                            <option value="">-- Select Available Product --</option>
                            ${availableProducts.map(p => `<option value="${esc(p.id)}" data-price="${p.sellingPrice || p.purchasePrice}" ${ctx.preselectProductId === p.id ? 'selected' : ''}>${esc(p.brand)} ${esc(p.model)} (${esc(p.productId)} · ₹${p.sellingPrice || p.purchasePrice})</option>`).join('')}
                        </select>
                    </div>

                    <!-- New / Edit Product Inputs -->
                    <div id="prd-new-wrap" class="${prdMode === 'NEW' ? '' : 'hidden'} space-y-3">
                        <div id="prd-edit-banner" class="hidden items-center justify-between p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-500 font-bold">
                            <span id="prd-edit-label">Editing Existing Product</span>
                            <div class="flex items-center gap-2">
                                <button type="button" id="prd-save-edit-only-btn" class="px-3 py-1 rounded-lg bg-amber-500 text-white text-[11px] font-black cursor-pointer">Save Product Edit Only</button>
                                <button type="button" id="prd-cancel-edit-btn" class="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 text-[11px] font-bold cursor-pointer">Cancel</button>
                            </div>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Category <span class="text-rose-500 font-black">*</span></label>
                                <select id="prd-category" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm font-semibold">
                                    <option value="Mobile">Mobile Phone</option>
                                    <option value="Laptop">Laptop / PC</option>
                                    <option value="TV">Smart TV / LED</option>
                                    <option value="Refrigerator">Refrigerator</option>
                                    <option value="AC">Air Conditioner</option>
                                    <option value="Washing Machine">Washing Machine</option>
                                    <option value="Tablet">Tablet</option>
                                    <option value="Audio">Home Theatre / Audio</option>
                                    <option value="Electronics">Other Electronics</option>
                                </select>
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Brand <span class="text-rose-500 font-black">*</span></label>
                                <input id="prd-brand" type="text" placeholder="e.g. Samsung, Vivo" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm font-semibold">
                            </div>
                            <div class="sm:col-span-2">
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Model Name / Variant <span class="text-rose-500 font-black">*</span></label>
                                <input id="prd-model" type="text" placeholder="e.g. Galaxy A55 5G 8/256" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm font-semibold">
                            </div>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">IMEI Number</label>
                                <input id="prd-imei" type="text" placeholder="15-digit IMEI" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm font-mono font-semibold">
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Serial Number</label>
                                <input id="prd-serial" type="text" placeholder="Device Serial No" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm font-mono font-semibold">
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Invoice Number (Auto)</label>
                                <input id="prd-invoice" type="text" value="${esc(nextInvoiceNo)}" placeholder="Auto-generated if blank" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm font-mono font-semibold">
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Purchase Date <span class="text-rose-500 font-black">*</span></label>
                                <input id="prd-date" type="date" value="${today}" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm font-semibold">
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Collapsible Product Inventory Drawer -->
                <div id="prd-inventory-drawer" class="hidden pt-3 border-t border-slate-200 dark:border-white/10 space-y-3 text-xs">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <h3 class="text-sm font-black text-slate-900 dark:text-white">Product Inventory (${state.products.length})</h3>
                        <input id="prd-search-inp" type="search" placeholder="Search brand, model, IMEI, serial..." class="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 text-xs font-semibold w-64">
                    </div>
                    <div class="overflow-x-auto max-h-72 overflow-y-auto">
                        <table class="w-full text-left text-xs border-collapse">
                            <thead class="sticky top-0 bg-slate-100 dark:bg-slate-800 text-[10px] uppercase text-slate-500">
                                <tr>
                                    <th class="py-2 px-3">Product</th>
                                    <th class="py-2 px-3">IMEI / Serial / Invoice</th>
                                    <th class="py-2 px-3 text-right">Cost / Sale</th>
                                    <th class="py-2 px-3 text-center">Status</th>
                                    <th class="py-2 px-3 text-right">Action</th>
                                </tr>
                            </thead>
                            <tbody id="emi-prd-tbody" class="divide-y divide-slate-100 dark:divide-white/5"></tbody>
                        </table>
                    </div>
                </div>
            </section>

            <!-- SECTION 5: FINANCE ACCOUNT & EMI SCHEDULE -->
            <section id="sec-finance-card" class="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-emerald-500/25 shadow-sm space-y-4">
                <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 border-b border-slate-200 dark:border-white/10 pb-3">
                    <div class="flex items-start gap-2.5 min-w-0">
                        <span class="size-7 shrink-0 rounded-lg bg-emerald-600 text-white text-xs font-black flex items-center justify-center mt-0.5">5</span>
                        <div class="min-w-0 flex-1">
                            <h2 class="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-1.5 leading-tight">
                                <span class="material-symbols-outlined text-emerald-500 text-lg shrink-0">calculate</span>
                                <span class="truncate">Finance Account &amp; EMI Calculator</span>
                            </h2>
                            <p class="text-[11px] text-slate-500 mt-0.5 truncate">Flat/Reducing interest, Processing Fees &amp; Custom schedules.</p>
                        </div>
                    </div>
                    <label class="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs font-black text-emerald-500 cursor-pointer shrink-0">
                        <input id="fin-enable-toggle" type="checkbox" ${createFinanceEnabled ? 'checked' : ''} class="rounded text-emerald-600">
                        <span>Create Finance Account & Schedule</span>
                    </label>
                </div>

                <div id="fin-section-body" class="${createFinanceEnabled ? '' : 'hidden'} grid grid-cols-1 xl:grid-cols-12 gap-5">
                    <div class="xl:col-span-5 space-y-3 text-xs">
                        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Product Price (₹) <span class="text-rose-500 font-black">*</span></label>
                                <input id="fin-price" type="number" min="1" step="0.01" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono font-bold">
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Down Payment (₹) <span class="text-rose-500 font-black">*</span></label>
                                <div class="relative">
                                    <input id="fin-dp" type="number" min="0" step="0.01" value="0" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 pl-2.5 pr-16 py-1.5 text-xs font-mono font-bold">
                                    <span id="fin-dp-hint" title="Minimum ${MIN_DOWN_PAYMENT_PERCENT}% of Product Price required" class="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-900/90 text-[9.5px] font-black text-slate-400 whitespace-nowrap">Min ${MIN_DOWN_PAYMENT_PERCENT}%</span>
                                </div>
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Finance Principal</label>
                                <input id="fin-principal" type="number" readonly class="w-full rounded-lg border border-blue-500/30 bg-blue-500/10 text-blue-600 dark:text-blue-400 px-2.5 py-1.5 text-xs font-mono font-black">
                            </div>
                        </div>

                        <!-- Processing & Setup Fees Breakdown -->
                        <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-blue-500/20 space-y-2.5">
                            <div class="flex items-center justify-between">
                                <span class="text-[10px] font-black uppercase tracking-wider text-blue-500 flex items-center gap-1">
                                    <span class="material-symbols-outlined text-sm">receipt_long</span>
                                    Processing & Setup Fees (Optional)
                                </span>
                                <span id="fin-total-fees-badge" class="text-[11px] font-mono font-black text-emerald-500">Total: ₹0.00</span>
                            </div>
                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <label class="flex items-center justify-between gap-2 p-2 rounded-lg bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-white/10">
                                    <span class="flex items-center gap-1.5 min-w-0">
                                        <input id="fee-chk-doc" type="checkbox" ${(settings.defaultDocumentationFee || 0) > 0 ? 'checked' : ''} class="rounded text-blue-600 shrink-0">
                                        <span class="truncate"><b class="block text-[11px]">1. Documentation Fee</b><span class="text-[9px] text-slate-400 block truncate">KYC, PAN, Agreement</span></span>
                                    </span>
                                    <input id="fee-amt-doc" type="number" min="0" step="1" value="${esc(settings.defaultDocumentationFee || 0)}" placeholder="100-200" class="w-20 text-right rounded border border-slate-200 dark:border-white/15 bg-transparent px-1.5 py-1 font-mono text-[11px] font-bold">
                                </label>
                                <label class="flex items-center justify-between gap-2 p-2 rounded-lg bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-white/10">
                                    <span class="flex items-center gap-1.5 min-w-0">
                                        <input id="fee-chk-lock" type="checkbox" ${(settings.defaultDeviceLockFee || 0) > 0 ? 'checked' : ''} class="rounded text-blue-600 shrink-0">
                                        <span class="truncate"><b class="block text-[11px]">2. Mobile Lock / Security</b><span class="text-[9px] text-slate-400 block truncate">Device Lock & Reg.</span></span>
                                    </span>
                                    <input id="fee-amt-lock" type="number" min="0" step="1" value="${esc(settings.defaultDeviceLockFee || 0)}" placeholder="100-200" class="w-20 text-right rounded border border-slate-200 dark:border-white/15 bg-transparent px-1.5 py-1 font-mono text-[11px] font-bold">
                                </label>
                                <label class="flex items-center justify-between gap-2 p-2 rounded-lg bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-white/10">
                                    <span class="flex items-center gap-1.5 min-w-0">
                                        <input id="fee-chk-auto" type="checkbox" ${(settings.defaultAutoCollectionFee || 0) > 0 ? 'checked' : ''} class="rounded text-blue-600 shrink-0">
                                        <span class="truncate"><b class="block text-[11px]">3. Auto Collection Setup</b><span class="text-[9px] text-slate-400 block truncate">eNACH / UPI AutoPay</span></span>
                                    </span>
                                    <input id="fee-amt-auto" type="number" min="0" step="1" value="${esc(settings.defaultAutoCollectionFee || 0)}" placeholder="50-100" class="w-20 text-right rounded border border-slate-200 dark:border-white/15 bg-transparent px-1.5 py-1 font-mono text-[11px] font-bold">
                                </label>
                                <label class="flex items-center justify-between gap-2 p-2 rounded-lg bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-white/10">
                                    <span class="flex items-center gap-1.5 min-w-0">
                                        <input id="fee-chk-proc" type="checkbox" ${(settings.defaultFinanceProcessingFee || 0) > 0 ? 'checked' : ''} class="rounded text-blue-600 shrink-0">
                                        <span class="truncate"><b class="block text-[11px]">4. Finance Processing Fee</b><span class="text-[9px] text-slate-400 block truncate">Review & Account Setup</span></span>
                                    </span>
                                    <input id="fee-amt-proc" type="number" min="0" step="1" value="${esc(settings.defaultFinanceProcessingFee || 0)}" placeholder="100-200" class="w-20 text-right rounded border border-slate-200 dark:border-white/15 bg-transparent px-1.5 py-1 font-mono text-[11px] font-bold">
                                </label>
                            </div>
                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                                <div>
                                    <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Fee Treatment</label>
                                    <select id="fee-treatment" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-bold">
                                        <option value="UPFRONT" ${(settings.defaultFeeTreatment || 'UPFRONT') === 'UPFRONT' ? 'selected' : ''}>Collect Upfront</option>
                                        <option value="FINANCE" ${settings.defaultFeeTreatment === 'FINANCE' ? 'selected' : ''}>Add to Loan Principal</option>
                                    </select>
                                </div>
                                <div id="fee-mode-wrap">
                                    <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Fee Paid Via</label>
                                    <select id="fee-pay-mode" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-bold">
                                        <option value="CASH">Cash (Daily Cash)</option>
                                        <option value="ONLINE">Online (Select Account)</option>
                                    </select>
                                </div>
                                <div id="fee-online-acct-wrap" class="hidden">
                                    <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Online Account <span class="text-rose-500 font-black">*</span></label>
                                    <select id="fee-online-account" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-bold">
                                        ${EMI_ONLINE_ACCOUNTS.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join('')}
                                    </select>
                                </div>
                                <div id="fee-ref-wrap" class="hidden">
                                    <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Fee Ref / UTR</label>
                                    <input id="fee-pay-ref" type="text" placeholder="Optional UTR / Ref" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-mono">
                                </div>
                            </div>
                            <!-- Collect Upfront Fees Action Bar -->
                            <div id="upfront-fee-collect-bar" class="pt-2 border-t border-slate-200/80 dark:border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <div id="upfront-fee-collect-status" class="text-[11px] font-bold text-amber-500 flex items-center gap-1.5">
                                    <span class="material-symbols-outlined text-sm shrink-0">pending_actions</span>
                                    <span>Collect Upfront Fees in Daily Txn before creating Finance Account.</span>
                                </div>
                                <button type="button" id="btn-collect-upfront-fees" class="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-black shadow-sm shadow-amber-500/20 inline-flex items-center justify-center gap-1.5 cursor-pointer transition-all shrink-0 whitespace-nowrap">
                                    <span class="material-symbols-outlined text-sm">payments</span>
                                    <span id="btn-collect-upfront-fees-lbl">Collect Fees (₹0.00)</span>
                                </button>
                            </div>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Interest Method <span class="text-rose-500 font-black">*</span></label>
                                <select id="fin-int-type" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold">
                                    <option value="REDUCING" ${settings.defaultInterestType === 'REDUCING' ? 'selected' : ''}>Reducing Balance</option>
                                    <option value="FLAT" ${settings.defaultInterestType === 'FLAT' ? 'selected' : ''}>Flat Interest</option>
                                </select>
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Rate Mode & Interest % <span class="text-rose-500 font-black">*</span></label>
                                <div class="flex gap-1.5">
                                    <select id="fin-rate-mode" class="w-30 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2 py-1.5 text-xs font-semibold">
                                        <option value="ANNUAL" ${settings.defaultRateMode === 'ANNUAL' ? 'selected' : ''}>Annual %</option>
                                        <option value="MONTHLY" ${settings.defaultRateMode === 'MONTHLY' ? 'selected' : ''}>Monthly %</option>
                                    </select>
                                    <input id="fin-rate" type="number" min="0" step="0.01" value="${esc(settings.defaultInterestRate)}" class="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono font-bold">
                                </div>
                            </div>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Installments <span class="text-rose-500 font-black">*</span></label>
                                <input id="fin-tenure" type="number" min="1" max="360" value="${esc(settings.defaultTenure)}" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono font-bold">
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Frequency <span class="text-rose-500 font-black">*</span></label>
                                <select id="fin-freq" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2 py-1.5 text-xs font-semibold">
                                    <option value="MONTHLY">Monthly</option>
                                    <option value="WEEKLY">Weekly</option>
                                    <option value="BIWEEKLY">Bi-Weekly</option>
                                    <option value="QUARTERLY">Quarterly</option>
                                    <option value="CUSTOM">Custom Schedule</option>
                                </select>
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Due Day (1-31)</label>
                                <input id="fin-due-day" type="number" min="1" max="31" placeholder="Auto" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono font-bold">
                            </div>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Agreement Date <span class="text-rose-500 font-black">*</span></label>
                                <input id="fin-start-date" type="date" value="${today}" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2 py-1.5 text-xs font-semibold">
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">First EMI Due Date <span class="text-rose-500 font-black">*</span></label>
                                <input id="fin-first-due" type="date" value="${defaultFirstDue}" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2 py-1.5 text-xs font-semibold">
                            </div>
                            <div>
                                <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Authorized Signatory <span class="text-rose-500 font-black">*</span></label>
                                <select id="fin-authorized-person" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold">
                                    ${partnerChoices.map(pName => `<option value="${esc(pName)}" ${defaultAuthPerson === pName ? 'selected' : ''}>${esc(pName)}</option>`).join('')}
                                </select>
                            </div>
                        </div>

                        <label class="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-white/10 cursor-pointer">
                            <input id="fin-variable-toggle" type="checkbox" class="rounded text-blue-600">
                            <span class="text-[11px] font-bold text-slate-700 dark:text-slate-200">Enable Custom Due Dates & Variable Installment Amounts</span>
                        </label>
                    </div>

                    <!-- Live Schedule Preview -->
                    <div class="xl:col-span-7 p-4 rounded-2xl bg-slate-50/70 dark:bg-slate-800/40 border border-blue-500/15 flex flex-col space-y-3">
                        <div class="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 dark:border-white/10 pb-3">
                            <h3 class="text-base sm:text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
                                <span class="material-symbols-outlined text-emerald-500">preview</span>
                                Live Schedule Preview
                            </h3>
                            <div id="fin-preview-summary" class="flex flex-wrap gap-2 text-xs sm:text-sm font-mono"></div>
                        </div>
                        <div id="fin-preview-table-wrap" class="overflow-x-auto flex-1 max-h-[380px] overflow-y-auto"></div>

                        <!-- Credit Profile & Live Borrower Risk Assessment -->
                        <div class="p-3.5 rounded-xl bg-white dark:bg-slate-900/90 border border-slate-200 dark:border-white/10 space-y-3">
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <div class="flex items-center gap-2">
                                    <span class="material-symbols-outlined text-base text-purple-500">shield_person</span>
                                    <h4 class="text-xs font-black text-slate-900 dark:text-white tracking-tight">Credit Profile &amp; Risk Assessment</h4>
                                </div>
                                <span id="risk-internal-history-badge" class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-500">Shop History: Checking...</span>
                            </div>

                            <div class="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
                                <div>
                                    <label class="block text-[9.5px] font-black uppercase text-slate-500 mb-1">CIBIL Score</label>
                                    <input id="risk-cibil-score" type="number" min="300" max="900" step="1" value="${esc(savedCredit?.cibilScore ?? '')}" placeholder="300-900 / NTC" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono font-bold">
                                </div>
                                <div>
                                    <label class="block text-[9.5px] font-black uppercase text-slate-500 mb-1">Active Loans</label>
                                    <input id="risk-active-loans" type="number" min="0" max="50" step="1" value="${esc(savedCredit?.activeLoans ?? '')}" placeholder="0" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono font-bold">
                                </div>
                                <div>
                                    <label class="block text-[9.5px] font-black uppercase text-slate-500 mb-1">Loan Amount (₹)</label>
                                    <input id="risk-active-amount" type="number" min="0" step="500" value="${esc(savedCredit?.activeLoanAmount ?? '')}" placeholder="0" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono font-bold">
                                </div>
                                <div>
                                    <label class="block text-[9.5px] font-black uppercase text-slate-500 mb-1">Existing EMI (₹/mo)</label>
                                    <input id="risk-existing-emi" type="number" min="0" step="100" value="${esc(savedCredit?.existingMonthlyEmi ?? '')}" placeholder="0" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono font-bold">
                                </div>
                                <div class="col-span-2 sm:col-span-1">
                                    <label class="block text-[9.5px] font-black uppercase text-slate-500 mb-1">Shop Dist (km)</label>
                                    <input id="risk-shop-distance" type="number" min="0" max="2000" step="0.5" value="${esc(savedCredit?.shopDistanceKm ?? '')}" placeholder="e.g. 5" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-mono font-bold">
                                </div>
                            </div>

                            <!-- Live Risk Meter -->
                            <div id="risk-meter-card" class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-white/10 space-y-2">
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                    <div class="flex items-center gap-2">
                                        <span id="risk-level-badge" class="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500/15 text-emerald-500 border border-emerald-500/30">Low Risk</span>
                                        <span id="risk-score-text" class="text-xs font-mono font-black text-slate-700 dark:text-slate-200">0 / 100</span>
                                    </div>
                                    <span id="risk-foir-text" class="text-[11px] font-mono font-bold text-slate-500 dark:text-slate-400">FOIR: --</span>
                                </div>
                                <div class="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                                    <div id="risk-progress-bar" class="h-full rounded-full bg-emerald-500 transition-all duration-300" style="width: 15%"></div>
                                </div>
                                <div id="risk-factors-wrap" class="flex flex-wrap gap-1.5 pt-0.5"></div>
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            <!-- SECTION 6: AUTOPAY MANDATE, SECURITY LOCKER & DEALER PAYOUT -->
            <section id="sec-controls-card" class="${createFinanceEnabled ? '' : 'hidden'} p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-amber-500/25 shadow-sm space-y-4">
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 dark:border-white/10 pb-3">
                    <div class="flex items-start gap-2.5 min-w-0">
                        <span class="size-7 shrink-0 rounded-lg bg-amber-600 text-white text-xs font-black flex items-center justify-center mt-0.5">6</span>
                        <div class="min-w-0 flex-1">
                            <h2 class="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-1.5 leading-tight">
                                <span class="material-symbols-outlined text-amber-500 text-lg shrink-0">verified_user</span>
                                <span class="truncate">AutoPay Mandate, Security Locker &amp; Dealer Payout</span>
                            </h2>
                            <p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">UPI AutoPay / eNACH bank mandate, Safe EMI Locker key &amp; Shop disbursement.</p>
                        </div>
                    </div>
                </div>

                <div class="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch text-xs">
                        <!-- Customer AutoPay Mandate (UPI AutoPay / eNACH) -->
                        <div class="h-full flex flex-col p-3.5 rounded-xl bg-indigo-500/5 border border-indigo-500/20 space-y-2.5">
                            <div class="flex items-center justify-between gap-2">
                                <label class="flex items-center gap-2 font-black text-indigo-400 cursor-pointer">
                                    <input id="fin-autopay-enabled" type="checkbox" checked class="rounded text-indigo-600">
                                    <span class="material-symbols-outlined text-sm">autorenew</span>
                                    <span class="text-[11px] uppercase tracking-wider">AutoPay Mandate (UPI / eNACH)</span>
                                </label>
                            </div>
                            <div id="fin-autopay-fields" class="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                                <div>
                                    <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">AutoPay Mode <span class="text-rose-500 font-black">*</span></label>
                                    <select id="fin-autopay-type" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-bold">
                                        <option value="UPI_AUTOPAY">UPI AutoPay</option>
                                        <option value="ENACH">eNACH (Bank Mandate)</option>
                                    </select>
                                </div>
                                <div>
                                    <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Mandate Status</label>
                                    <select id="fin-autopay-status" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-bold">
                                        <option value="REGISTERED">Registered</option>
                                        <option value="ACTIVE">Active / Verified</option>
                                        <option value="PENDING">Pending Activation</option>
                                    </select>
                                </div>
                                <div>
                                    <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Account Number <span class="text-rose-500 font-black">*</span></label>
                                    <input id="fin-autopay-acct-no" type="text" placeholder="Bank Account No (masked & encrypted)" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-mono font-bold">
                                </div>
                                <div>
                                    <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Account Holder Name <span class="text-rose-500 font-black">*</span></label>
                                    <input id="fin-autopay-holder" type="text" placeholder="A/C Holder Full Name" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-semibold">
                                </div>
                                <div>
                                    <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Bank Name / IFSC</label>
                                    <input id="fin-autopay-ifsc" type="text" placeholder="e.g. SBI / SBIN0001234" class="uppercase w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-mono">
                                </div>
                                <div id="fin-autopay-upi-wrap">
                                    <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">UPI ID / VPA</label>
                                    <input id="fin-autopay-upi-id" type="text" placeholder="mobile@ybl / okaxis" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-mono">
                                </div>
                                <div class="sm:col-span-2">
                                    <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Mandate / UMRN Reference</label>
                                    <input id="fin-autopay-ref" type="text" placeholder="Optional UMRN / AutoPay Reference ID" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-mono">
                                </div>
                            </div>
                        </div>

                        <!-- Safe EMI Locker Registration -->
                        <div class="h-full flex flex-col p-3.5 rounded-xl bg-amber-500/5 border border-amber-500/20 space-y-2.5">
                            <div class="flex items-center justify-between gap-2">
                                <label class="flex items-center gap-2 font-black text-amber-500 cursor-pointer">
                                    <input id="fin-locker-enabled" type="checkbox" ${(settings.lockerEnabled !== false && settings.lockerWarnBeforeDisburse !== false) ? 'checked' : ''} class="rounded text-amber-500">
                                    <span class="material-symbols-outlined text-sm">phonelink_lock</span>
                                    <span class="text-[11px] uppercase tracking-wider">${esc(settings.lockerProvider || 'Safe EMI Locker')}</span>
                                </label>
                                ${settings.lockerPortalUrl ? `<a href="${esc(settings.lockerPortalUrl)}" target="_blank" rel="noopener" class="text-[10px] font-bold text-amber-400 hover:underline">Open Locker →</a>` : `<button type="button" onclick="window.emiNavigate('settings')" class="text-[10px] font-bold text-slate-400 hover:text-amber-400 cursor-pointer">Settings ⚙</button>`}
                            </div>
                            <div id="fin-locker-fields" class="${(settings.lockerEnabled !== false && settings.lockerWarnBeforeDisburse !== false) ? '' : 'hidden'} flex-1 flex flex-col justify-between gap-2.5 pt-1">
                                <div class="space-y-2.5">
                                    <div>
                                        <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Locker Device / Key ID</label>
                                        <input id="fin-locker-device-id" type="text" placeholder="Auto-fills IMEI or enter Locker ID" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-mono font-bold">
                                    </div>
                                    <div>
                                        <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Device Lock Status</label>
                                        <select id="fin-locker-status" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-bold">
                                            <option value="REGISTERED">Registered (Ready)</option>
                                            <option value="UNLOCKED">Unlocked</option>
                                            <option value="LOCKED">Locked</option>
                                        </select>
                                    </div>
                                </div>
                                <div class="p-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[10px] font-bold text-amber-400">
                                    Links device IMEI / Locker key to this account (Auto-lock after ${esc(settings.lockerAutoLockOverdueDays ?? 5)} overdue days).
                                </div>
                            </div>
                        </div>

                        <!-- Shop / Dealer Payout (Debit Finance Amount to Daily Txn) -->
                        <div class="h-full flex flex-col p-3.5 rounded-xl bg-rose-500/5 border border-rose-500/20 space-y-2.5">
                            <div class="flex items-center justify-between gap-2">
                                <label class="flex items-center gap-2 font-black text-rose-400 cursor-pointer">
                                    <input id="fin-dealer-pay-chk" type="checkbox" checked class="rounded text-rose-500">
                                    <span class="material-symbols-outlined text-sm">storefront</span>
                                    <span class="text-[11px] uppercase tracking-wider">Shop / Dealer Payout</span>
                                </label>
                                <span class="text-[10px] font-bold text-slate-400">Daily Txn Debit</span>
                            </div>
                            <div id="fin-dealer-pay-fields" class="flex-1 flex flex-col justify-between gap-2.5 pt-1">
                                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    <div>
                                        <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Finance Payout Amount (₹) <span class="text-rose-500 font-black">*</span></label>
                                        <input id="fin-dealer-pay-amt" type="number" min="1" step="0.01" placeholder="Enter payout amount" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-mono font-black text-rose-400">
                                    </div>
                                    <div>
                                        <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Paid To Shop Via <span class="text-rose-500 font-black">*</span></label>
                                        <select id="fin-dealer-pay-mode" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-bold">
                                            <option value="">-- Select Mode --</option>
                                            <option value="CASH">Cash (Debit Daily Cash)</option>
                                            <option value="ONLINE">Online (Select Account)</option>
                                        </select>
                                    </div>
                                    <div id="fin-dealer-online-wrap" class="hidden">
                                        <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Online Account (Debit) <span class="text-rose-500 font-black">*</span></label>
                                        <select id="fin-dealer-online-account" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-bold">
                                            <option value="">-- Select Online Account --</option>
                                            ${EMI_ONLINE_ACCOUNTS.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join('')}
                                        </select>
                                    </div>
                                    <div id="fin-dealer-ref-wrap" class="hidden">
                                        <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Payout UTR / Ref</label>
                                        <input id="fin-dealer-ref" type="text" placeholder="Optional UTR / Ref" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-mono">
                                    </div>
                                    <div class="sm:col-span-2">
                                        <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Shop / Dealer Name</label>
                                        <input id="fin-dealer-name" type="text" placeholder="e.g. ABC Mobile Store (Optional)" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1.5 text-[11px] font-semibold">
                                    </div>
                                </div>
                                <div id="fin-dealer-note" class="p-2 rounded-lg bg-rose-500/10 border border-rose-500/20 text-[10px] font-bold text-rose-400">
                                    Debits ₹0.00 from Daily Cash & logs an EMI Disbursement row on Daily Transactions page.
                                </div>
                            </div>
                        </div>
                </div>
            </section>

            <!-- UNIFIED ACTION BAR -->
            <div class="p-4 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/20 shadow-sm flex flex-wrap items-center justify-between gap-3">
                <p id="unified-flow-hint" class="text-xs font-semibold text-slate-500 dark:text-slate-400">All 6 sections save cleanly in one click: Customer → KYC → Parties → Product → EMI → Controls.</p>
                <div class="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2.5 w-full sm:w-auto sm:ml-auto">
                    <button type="button" id="unified-cancel-btn" class="w-full sm:w-auto justify-center px-4 py-2.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-bold flex items-center cursor-pointer">Cancel</button>
                    ${!c ? `<button type="button" id="emi-clear-draft-btn" class="hidden w-full sm:w-auto justify-center px-3.5 py-2.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/25 text-rose-400 text-xs font-black items-center gap-1 cursor-pointer transition-all"><span class="material-symbols-outlined text-sm">delete_sweep</span><span>Clear Draft</span></button><button type="button" id="unified-save-draft-btn" class="w-full sm:w-auto justify-center px-4 py-2.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-400 text-xs font-black flex items-center gap-1.5 cursor-pointer transition-all"><span class="material-symbols-outlined text-sm">bookmark_added</span><span>Save Draft</span></button>` : ''}
                    <button type="submit" id="unified-submit-btn" class="relative overflow-hidden w-full sm:w-auto justify-center ${!c ? 'col-span-2 sm:col-span-1' : ''} px-6 py-2.5 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-90 disabled:cursor-wait text-white text-xs font-black shadow-lg shadow-emerald-600/25 flex items-center gap-2 cursor-pointer transition-all">
                        <span id="unified-submit-progress" class="absolute inset-y-0 left-0 w-0 bg-white/25 transition-all duration-300 pointer-events-none"></span>
                        <span id="unified-submit-icon" class="material-symbols-outlined text-base relative z-10">check_circle</span>
                        <span id="unified-submit-label" class="relative z-10">Approve</span>
                    </button>
                </div>
            </div>
        </form>
    `;

    // ---------- Section 1 DOM Refs & Listeners ----------
    const custNewWrap = document.getElementById('cust-new-wrap');
    const custExistWrap = document.getElementById('cust-existing-wrap');
    const custExistSel = document.getElementById('cust-existing-select');
    const custExistSum = document.getElementById('cust-existing-summary');
    const custModeNewBtn = document.getElementById('cust-mode-new');
    const custModeExistBtn = document.getElementById('cust-mode-existing');

    const renderExistingCustSummary = () => {
        if (!custExistSum) return;
        const found = state.customers.find(x => x.id === custExistSel?.value);
        if (!found) {
            custExistSum.innerHTML = 'Select an existing customer to attach a new Product & Finance account below.';
            return;
        }
        const loans = state.accounts.filter(a => a.customerId === found.id);
        custExistSum.innerHTML = `
            <div class="flex items-center justify-between gap-2">
                <div>
                    <div class="font-black text-slate-900 dark:text-white">${esc(found.name)} <span class="text-blue-500 font-mono">(${esc(found.customerId)})</span></div>
                    <div class="text-[11px] text-slate-500">Mobile: ${esc(found.mobile)} · PAN: ${esc(found.maskedPan || 'N/A')} · ${esc(found.city || found.address || '')}</div>
                </div>
                <span class="px-2.5 py-1 rounded-lg bg-blue-600/15 text-blue-500 font-black whitespace-nowrap">${loans.length} Existing Loan(s)</span>
            </div>
        `;
    };
    custExistSel?.addEventListener('change', () => { renderExistingCustSummary(); refreshRiskAssessment(); });

    // ---------- Indian State <-> District Cascading Dropdowns & PIN Auto-Lookup ----------
    const custStateSel = document.getElementById('cust-state');
    const custCitySel = document.getElementById('cust-city');
    const custPinInp = document.getElementById('cust-pincode');
    const custPinStEl = document.getElementById('cust-pin-status');

    function populateDistrictDropdown(stateName, preferredDistrict = '') {
        if (!custCitySel) return;
        const list = [...(INDIA_STATES_DISTRICTS[stateName] || [])];
        const pref = String(preferredDistrict || '').trim();
        const matched = pref ? (matchDistrictInState(stateName, pref) || pref) : '';
        if (matched && !list.some(d => d.toLowerCase() === matched.toLowerCase())) {
            list.unshift(matched);
        }
        custCitySel.innerHTML = list.map(d => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
        if (matched) custCitySel.value = matched;
    }

    custStateSel?.addEventListener('change', () => {
        populateDistrictDropdown(custStateSel.value);
    });

    let pinLookupTimer = null;
    custPinInp?.addEventListener('input', () => {
        const pin = custPinInp.value.replace(/\D/g, '').slice(0, 6);
        if (custPinInp.value !== pin) custPinInp.value = pin;
        clearTimeout(pinLookupTimer);
        if (pin.length !== 6) {
            if (custPinStEl) custPinStEl.textContent = '';
            return;
        }
        if (custPinStEl) custPinStEl.textContent = 'Checking...';
        pinLookupTimer = setTimeout(async () => {
            try {
                const res = await fetch(`https://api.postalpincode.in/pincode/${pin}`);
                if (!res.ok) throw new Error('Network error');
                const json = await res.json();
                const po = json?.[0]?.Status === 'Success' ? json[0]?.PostOffice?.[0] : null;
                if (po && document.contains(custStateSel)) {
                    const matchedState = matchIndiaStateName(po.State);
                    if (matchedState) {
                        custStateSel.value = matchedState;
                        const matchedDist = matchDistrictInState(matchedState, po.District) || po.District;
                        populateDistrictDropdown(matchedState, matchedDist);
                        if (custPinStEl) custPinStEl.textContent = 'Auto-filled ✓';
                        scheduleDraftSave();
                        return;
                    }
                }
                if (custPinStEl) custPinStEl.textContent = '';
            } catch {
                if (custPinStEl) custPinStEl.textContent = '';
            }
        }, 280);
    });

    if (!window.previewKycZoom) {
        window.previewKycZoom = (src, title = 'Document Preview') => {
            if (!src || !String(src).startsWith('data:image')) return;
            Swal.fire({
                title: esc(title),
                width: 'min(94vw, 820px)',
                html: `<div class="bg-white dark:bg-slate-950 rounded-2xl border border-slate-200 dark:border-white/10 p-2"><img src="${src}" class="w-full max-h-[72vh] object-contain rounded-xl mx-auto"></div>`,
                confirmButtonText: 'Close Preview',
                showCloseButton: true
            });
        };
    }

    document.getElementById('cust-photo-file')?.addEventListener('change', async (e) => {
        const f = e.target.files?.[0];
        if (f) {
            photoBase64 = await compressImageFile(f, 360, 0.72);
            const prev = document.getElementById('cust-photo-preview');
            const wrap = document.getElementById('cust-photo-preview-wrap');
            if (prev) prev.src = photoBase64;
            if (wrap) wrap.classList.remove('hidden');
            syncSectionVisibility();
            document.getElementById('emi-unified-form')?.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });
    const checkDuplicateAadhaarSides = () => {
        const dupWarn = document.getElementById('cust-addr-dup-warn');
        if (!dupWarn) return;
        const same = Boolean(addressDocBase64 && addressDocBackBase64 && addressDocBase64 === addressDocBackBase64);
        dupWarn.classList.toggle('hidden', !same);
    };
    const bindKycDocUpload = (inputId, statusId, wrapId, previewId, onEncoded) => {
        document.getElementById(inputId)?.addEventListener('change', async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const dataUrl = await compressImageFile(f, 680, 0.68);
            onEncoded(dataUrl);
            const st = document.getElementById(statusId);
            if (st) st.textContent = `Encrypted doc ready (${Math.round(dataUrl.length / 1024)} KB)`;
            const wrap = document.getElementById(wrapId);
            const prev = document.getElementById(previewId);
            if (wrap && prev) {
                if (String(dataUrl).startsWith('data:image/')) {
                    prev.src = dataUrl;
                    wrap.classList.remove('hidden');
                } else {
                    wrap.classList.add('hidden');
                }
            }
            checkDuplicateAadhaarSides();
            refreshRiskAssessment();
            document.getElementById('emi-unified-form')?.dispatchEvent(new Event('input', { bubbles: true }));
        });
    };
    bindKycDocUpload('cust-sig-file', 'cust-sig-status', 'cust-sig-preview-wrap', 'cust-sig-preview', (v) => { signatureBase64 = v; });
    bindKycDocUpload('cust-id-file', 'cust-id-status', 'cust-id-preview-wrap', 'cust-id-preview', (v) => { idDocBase64 = v; });
    bindKycDocUpload('cust-addr-file', 'cust-addr-status', 'cust-addr-preview-wrap', 'cust-addr-preview', (v) => { addressDocBase64 = v; });
    bindKycDocUpload('cust-addr-back-file', 'cust-addr-back-status', 'cust-addr-back-preview-wrap', 'cust-addr-back-preview', (v) => { addressDocBackBase64 = v; });
    bindKycDocUpload('cust-passbook-file', 'cust-passbook-status', 'cust-passbook-preview-wrap', 'cust-passbook-preview', (v) => { passbookDocBase64 = v; });

    document.querySelectorAll('input[data-party-photo]').forEach((inp) => {
        inp.addEventListener('change', async (e) => {
            const prefix = inp.getAttribute('data-party-photo');
            const f = e.target.files?.[0];
            if (!prefix || !f) return;
            const encoded = await compressImageFile(f, 480, 0.78);
            partyPhotos[prefix] = encoded;
            const prev = document.getElementById(`${prefix}-photo-preview`);
            const wrap = document.getElementById(`${prefix}-photo-wrap`);
            if (prev) prev.src = encoded;
            if (wrap) { wrap.classList.remove('hidden'); wrap.classList.add('block'); }
            document.getElementById('emi-unified-form')?.dispatchEvent(new Event('input', { bubbles: true }));
        });
    });
    document.querySelectorAll('button[data-party-photo-clear]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const prefix = btn.getAttribute('data-party-photo-clear');
            if (!prefix) return;
            partyPhotos[prefix] = '';
            const inp = document.getElementById(`${prefix}-photo`);
            const prev = document.getElementById(`${prefix}-photo-preview`);
            const wrap = document.getElementById(`${prefix}-photo-wrap`);
            if (inp) inp.value = '';
            if (prev) prev.removeAttribute('src');
            if (wrap) { wrap.classList.add('hidden'); wrap.classList.remove('block'); }
        });
    });

    // ---------- Section 2 DOM Refs & Product Inventory ----------
    const prdEnableChk = document.getElementById('prd-enable-toggle');
    const prdBody = document.getElementById('prd-section-body');
    const prdNewWrap = document.getElementById('prd-new-wrap');
    const prdExistWrap = document.getElementById('prd-existing-wrap');
    const prdExistSel = document.getElementById('prd-existing-select');
    const prdModeNewBtn = document.getElementById('prd-mode-new');
    const prdModeExistBtn = document.getElementById('prd-mode-existing');
    const prdEditBanner = document.getElementById('prd-edit-banner');

    const drawInventory = (q = '') => {
        const tbody = document.getElementById('emi-prd-tbody');
        if (!tbody) return;
        const term = q.trim().toLowerCase();
        const rows = state.products.filter(p =>
            !term || `${p.productId} ${p.brand} ${p.model} ${p.category} ${p.imei} ${p.serialNumber} ${p.invoiceNumber}`.toLowerCase().includes(term)
        );
        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="5" class="py-8 text-center text-slate-400 font-bold">No products found.</td></tr>`;
            return;
        }
        tbody.innerHTML = rows.map(p => `
            <tr class="hover:bg-blue-500/5">
                <td class="py-2 px-3">
                    <div class="font-black text-slate-900 dark:text-white">${esc(p.brand)} ${esc(p.model)}</div>
                    <div class="text-[10px] text-slate-500 font-semibold">${esc(p.productId)} · ${esc(p.category)} · ${esc(p.purchaseDate)}</div>
                </td>
                <td class="py-2 px-3 font-mono text-[11px]">
                    <div>IMEI: ${esc(p.imei || '-')}</div>
                    <div class="text-slate-500">SN: ${esc(p.serialNumber || '-')} | Inv: ${esc(p.invoiceNumber || '-')}</div>
                </td>
                <td class="py-2 px-3 text-right font-mono">
                    <div class="text-slate-500 text-[10px]">Cost: ${formatINR(p.purchasePrice)}</div>
                    <div class="font-black text-slate-900 dark:text-white">${formatINR(p.sellingPrice || p.purchasePrice)}</div>
                </td>
                <td class="py-2 px-3 text-center">
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-black ${p.status === 'FINANCED' ? 'bg-amber-500/15 text-amber-500' : 'bg-emerald-500/15 text-emerald-500'}">${esc(p.status)}</span>
                </td>
                <td class="py-2 px-3 text-right whitespace-nowrap space-x-1">
                    ${p.status === 'AVAILABLE' ? `<button type="button" data-use-prd="${esc(p.id)}" class="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold cursor-pointer">Use for Finance</button>` : ''}
                    ${isAdmin ? `<button type="button" data-edit-prd="${esc(p.id)}" class="px-2 py-1 rounded-lg bg-blue-600/15 text-blue-500 text-[11px] font-bold cursor-pointer">Edit</button>` : ''}
                </td>
            </tr>
        `).join('');

        tbody.querySelectorAll('[data-use-prd]').forEach(b => {
            b.onclick = () => {
                prdMode = 'EXISTING';
                includeProductEnabled = true;
                if (prdEnableChk) prdEnableChk.checked = true;
                if (prdExistSel) prdExistSel.value = b.dataset.usePrd;
                syncSectionVisibility();
                syncPriceFromProduct();
            };
        });
        tbody.querySelectorAll('[data-edit-prd]').forEach(b => {
            b.onclick = () => {
                editingProd = state.products.find(x => x.id === b.dataset.editPrd);
                if (!editingProd) return;
                prdMode = 'NEW';
                includeProductEnabled = true;
                if (prdEnableChk) prdEnableChk.checked = true;
                document.getElementById('prd-category').value = editingProd.category;
                document.getElementById('prd-brand').value = editingProd.brand;
                document.getElementById('prd-model').value = editingProd.model;
                document.getElementById('prd-imei').value = editingProd.imei || '';
                document.getElementById('prd-serial').value = editingProd.serialNumber || '';
                document.getElementById('prd-invoice').value = editingProd.invoiceNumber || '';
                document.getElementById('prd-date').value = editingProd.purchaseDate || today;
                document.getElementById('prd-edit-label').textContent = `Editing Product ${editingProd.productId} (${editingProd.brand} ${editingProd.model})`;
                prdEditBanner.classList.remove('hidden');
                prdEditBanner.classList.add('flex');
                syncSectionVisibility();
            };
        });
    };
    drawInventory();
    document.getElementById('prd-search-inp')?.addEventListener('input', (e) => drawInventory(e.target.value));
    document.getElementById('prd-inv-toggle-btn')?.addEventListener('click', () => {
        document.getElementById('prd-inventory-drawer')?.classList.toggle('hidden');
    });
    document.getElementById('prd-cancel-edit-btn')?.addEventListener('click', () => {
        editingProd = null;
        prdEditBanner.classList.add('hidden');
        prdEditBanner.classList.remove('flex');
        const invEl = document.getElementById('prd-invoice');
        if (invEl) invEl.value = nextInvoiceNo;
    });
    document.getElementById('prd-save-edit-only-btn')?.addEventListener('click', async () => {
        if (!editingProd) return;
        try {
            const saved = await saveProduct({
                category: document.getElementById('prd-category').value,
                brand: document.getElementById('prd-brand').value,
                model: document.getElementById('prd-model').value,
                purchasePrice: editingProd.purchasePrice || 0,
                sellingPrice: editingProd.sellingPrice || editingProd.purchasePrice || 0,
                imei: document.getElementById('prd-imei').value,
                serialNumber: document.getElementById('prd-serial').value,
                invoiceNumber: document.getElementById('prd-invoice').value,
                purchaseDate: document.getElementById('prd-date').value,
                status: editingProd.status || 'AVAILABLE',
                linkedAccountId: editingProd.linkedAccountId || ''
            }, editingProd.id);
            editingProd = null;
            await reloadAll();
            Swal.fire({ icon: 'success', title: 'Product Updated!', text: `${saved.productId} — ${saved.brand} ${saved.model}`, timer: 1400, showConfirmButton: false });
            renderAddCustomerView(container, ctx);
        } catch (err) {
            Swal.fire('Product Update Error', err.message, 'error');
        }
    });

    // ---------- Section 3 DOM Refs & Calculator ----------
    const finEnableChk = document.getElementById('fin-enable-toggle');
    const finBody = document.getElementById('fin-section-body');
    const priceInp = document.getElementById('fin-price');
    const dpInp = document.getElementById('fin-dp');
    const dpHintEl = document.getElementById('fin-dp-hint');
    const prinInp = document.getElementById('fin-principal');
    const intTypeSel = document.getElementById('fin-int-type');
    const rateModeSel = document.getElementById('fin-rate-mode');
    const rateInp = document.getElementById('fin-rate');
    const tenureInp = document.getElementById('fin-tenure');
    const freqSel = document.getElementById('fin-freq');
    const dueDayInp = document.getElementById('fin-due-day');
    const startInp = document.getElementById('fin-start-date');
    const firstDueInp = document.getElementById('fin-first-due');
    const varToggle = document.getElementById('fin-variable-toggle');

    // AutoPay, Locker & Shop Payout DOM refs
    const apEnabledChk = document.getElementById('fin-autopay-enabled');
    const apFieldsWrap = document.getElementById('fin-autopay-fields');
    const apTypeSel = document.getElementById('fin-autopay-type');
    const apUpiWrap = document.getElementById('fin-autopay-upi-wrap');
    const apAcctInp = document.getElementById('fin-autopay-acct-no');
    const apHolderInp = document.getElementById('fin-autopay-holder');
    const lockerEnabledChk = document.getElementById('fin-locker-enabled');
    const lockerFieldsWrap = document.getElementById('fin-locker-fields');
    const lockerDevInp = document.getElementById('fin-locker-device-id');
    const dealerChk = document.getElementById('fin-dealer-pay-chk');
    const dealerFieldsWrap = document.getElementById('fin-dealer-pay-fields');
    const dealerAmtInp = document.getElementById('fin-dealer-pay-amt');
    const dealerModeSel = document.getElementById('fin-dealer-pay-mode');
    const dealerOnlineWrap = document.getElementById('fin-dealer-online-wrap');
    const dealerOnlineSel = document.getElementById('fin-dealer-online-account');
    const dealerRefWrap = document.getElementById('fin-dealer-ref-wrap');
    const dealerNoteEl = document.getElementById('fin-dealer-note');
    let dealerAmtTouched = false;
    let dpTouched = false;
    let apHolderTouched = false;
    let lockerDevTouched = false;

    const getAutoPayValues = () => ({
        enabled: Boolean(apEnabledChk?.checked),
        mandateType: apTypeSel?.value || 'UPI_AUTOPAY',
        status: document.getElementById('fin-autopay-status')?.value || 'REGISTERED',
        accountNumber: apAcctInp?.value || '',
        accountHolderName: apHolderInp?.value || '',
        bankIfsc: document.getElementById('fin-autopay-ifsc')?.value || '',
        upiId: document.getElementById('fin-autopay-upi-id')?.value || '',
        mandateRef: document.getElementById('fin-autopay-ref')?.value || ''
    });

    const getLockerValues = () => ({
        enabled: Boolean(lockerEnabledChk?.checked),
        provider: settings.lockerProvider || 'Safe EMI Locker',
        deviceId: lockerDevInp?.value || '',
        status: document.getElementById('fin-locker-status')?.value || 'REGISTERED',
        autoLockOverdueDays: settings.lockerAutoLockOverdueDays ?? 5
    });

    const getDealerPayoutValues = () => {
        const modeVal = dealerModeSel?.value || '';
        return {
            enabled: Boolean(dealerChk?.checked),
            amount: round2(dealerAmtInp?.value || 0),
            mode: modeVal,
            onlineAccount: modeVal === 'ONLINE' ? (dealerOnlineSel?.value || '') : '',
            referenceNo: document.getElementById('fin-dealer-ref')?.value || '',
            dealerName: document.getElementById('fin-dealer-name')?.value || ''
        };
    };

    const syncAuxiliaryFields = () => {
        // Customer name -> AutoPay holder name hint
        if (!apHolderTouched && apHolderInp) {
            if (custMode === 'EXISTING') {
                const found = state.customers.find(x => x.id === custExistSel?.value);
                if (found?.name) apHolderInp.value = found.name;
            } else {
                const cname = document.getElementById('cust-name')?.value?.trim() || '';
                if (cname) apHolderInp.value = cname;
            }
        }
        // Product IMEI -> Locker device ID hint
        if (!lockerDevTouched && lockerDevInp) {
            if (prdMode === 'EXISTING') {
                const found = state.products.find(x => x.id === prdExistSel?.value);
                if (found) lockerDevInp.value = found.imei || found.serialNumber || found.productId || '';
            } else {
                const imei = document.getElementById('prd-imei')?.value?.trim() || document.getElementById('prd-serial')?.value?.trim() || '';
                if (imei) lockerDevInp.value = imei;
            }
        }
        // Refresh Dealer payout note & strict required constraints (no accidental Approve with unreviewed/autofilled values)
        if (dealerNoteEl && dealerAmtInp && dealerModeSel) {
            const dAmt = round2(dealerAmtInp.value || 0);
            const dMode = dealerModeSel.value || '';
            const isOnline = dMode === 'ONLINE';
            const payoutActive = Boolean(createFinanceEnabled && dealerChk?.checked);
            if (dealerOnlineWrap) dealerOnlineWrap.classList.toggle('hidden', !isOnline);
            if (dealerRefWrap) dealerRefWrap.classList.toggle('hidden', !isOnline);
            dealerAmtInp.required = payoutActive;
            dealerModeSel.required = payoutActive;
            if (dealerOnlineSel) dealerOnlineSel.required = Boolean(payoutActive && isOnline);
            const acctLabel = dealerOnlineSel?.value || '';
            if (dAmt <= 0 || !dMode) {
                dealerNoteEl.textContent = 'Enter Finance Payout Amount & Paid To Shop Via manually before clicking Approve (or uncheck Shop / Dealer Payout).';
            } else if (isOnline && !acctLabel) {
                dealerNoteEl.textContent = `Select Online Account (Debit) before clicking Approve to debit ${formatINR(dAmt)}.`;
            } else {
                dealerNoteEl.textContent = isOnline
                    ? `Debits ${formatINR(dAmt)} from ${acctLabel} and logs an EMI Disbursement entry in Daily Transactions (Daily Cash remains unchanged).`
                    : `Debits ${formatINR(dAmt)} from Daily Cash and logs an EMI Disbursement entry in Daily Transactions.`;
            }
        }
    };

    const feeItems = [
        { chk: document.getElementById('fee-chk-doc'), amt: document.getElementById('fee-amt-doc'), def: 150 },
        { chk: document.getElementById('fee-chk-lock'), amt: document.getElementById('fee-amt-lock'), def: 150 },
        { chk: document.getElementById('fee-chk-auto'), amt: document.getElementById('fee-amt-auto'), def: 100 },
        { chk: document.getElementById('fee-chk-proc'), amt: document.getElementById('fee-amt-proc'), def: 150 }
    ];
    const feeTreatSel = document.getElementById('fee-treatment');
    const feeModeSel = document.getElementById('fee-pay-mode');
    const feeModeWrap = document.getElementById('fee-mode-wrap');
    const feeOnlineWrap = document.getElementById('fee-online-acct-wrap');
    const feeOnlineSel = document.getElementById('fee-online-account');
    const feeRefWrap = document.getElementById('fee-ref-wrap');
    const feeRefInp = document.getElementById('fee-pay-ref');
    const upfrontFeeBar = document.getElementById('upfront-fee-collect-bar');
    const upfrontFeeStatusEl = document.getElementById('upfront-fee-collect-status');
    const btnCollectUpfrontFees = document.getElementById('btn-collect-upfront-fees');

    const getFeeValues = () => {
        const documentationFee = feeItems[0].chk?.checked ? round2(feeItems[0].amt?.value || 0) : 0;
        const deviceLockFee = feeItems[1].chk?.checked ? round2(feeItems[1].amt?.value || 0) : 0;
        const autoCollectionFee = feeItems[2].chk?.checked ? round2(feeItems[2].amt?.value || 0) : 0;
        const financeProcessingFee = feeItems[3].chk?.checked ? round2(feeItems[3].amt?.value || 0) : 0;
        const totalFees = round2(documentationFee + deviceLockFee + autoCollectionFee + financeProcessingFee);
        const modeVal = feeModeSel?.value || 'CASH';
        return {
            documentationFee,
            deviceLockFee,
            autoCollectionFee,
            financeProcessingFee,
            totalFees,
            feeTreatment: feeTreatSel?.value || 'UPFRONT',
            feePaymentMode: modeVal,
            feeOnlineAccount: modeVal === 'ONLINE' ? (feeOnlineSel?.value || '') : '',
            feeReferenceNo: feeRefInp?.value || '',
            ...(collectedUpfrontFeeInfo ? {
                upfrontFeeCollected: true,
                upfrontFeeTxnId: collectedUpfrontFeeInfo.upfrontFeeTxnId || '',
                upfrontFeeLinkId: collectedUpfrontFeeInfo.upfrontFeeLinkId || '',
                upfrontFeeCollectedAt: collectedUpfrontFeeInfo.upfrontFeeCollectedAt || ''
            } : {})
        };
    };

    const syncUpfrontCollectBarAndGate = (feesObj) => {
        const fees = feesObj || getFeeValues();
        const isUpfront = fees.feeTreatment === 'UPFRONT';
        const hasAmount = fees.totalFees > 0;
        const isCollected = Boolean(collectedUpfrontFeeInfo && collectedUpfrontFeeInfo.upfrontFeeTxnId);
        const needsUpfrontCollect = Boolean(!editingAcc && createFinanceEnabled && isUpfront && hasAmount && !isCollected);

        if (upfrontFeeBar) {
            upfrontFeeBar.classList.toggle('hidden', !isUpfront || (!hasAmount && !isCollected));
        }

        feeItems.forEach(item => {
            if (item.chk) item.chk.disabled = isCollected;
            if (item.amt) item.amt.readOnly = isCollected;
        });
        if (feeTreatSel) feeTreatSel.disabled = isCollected;
        if (feeModeSel) feeModeSel.disabled = isCollected;
        if (feeOnlineSel) feeOnlineSel.disabled = isCollected;
        if (feeRefInp) feeRefInp.readOnly = isCollected;

        if (upfrontFeeStatusEl && btnCollectUpfrontFees) {
            if (isCollected) {
                const modeLbl = collectedUpfrontFeeInfo.feePaymentMode === 'ONLINE'
                    ? collectedUpfrontFeeInfo.feeOnlineAccount
                    : (collectedUpfrontFeeInfo.feePaymentMode || 'Daily Cash');
                upfrontFeeStatusEl.className = 'text-[11px] font-bold text-emerald-500 flex items-center gap-1.5';
                upfrontFeeStatusEl.innerHTML = `<span class="material-symbols-outlined text-sm shrink-0">check_circle</span><span>Fees Collected (${formatINR(collectedUpfrontFeeInfo.totalFees || fees.totalFees)} via ${esc(modeLbl)}) · Daily Txn Added ✓</span>`;
                btnCollectUpfrontFees.disabled = true;
                btnCollectUpfrontFees.className = 'px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-[11px] font-black inline-flex items-center justify-center gap-1.5 opacity-90 cursor-default shrink-0 whitespace-nowrap';
                btnCollectUpfrontFees.innerHTML = '<span class="material-symbols-outlined text-sm">task_alt</span><span id="btn-collect-upfront-fees-lbl">Fees Collected ✓</span>';
            } else {
                upfrontFeeStatusEl.className = 'text-[11px] font-bold text-amber-500 flex items-center gap-1.5';
                upfrontFeeStatusEl.innerHTML = '<span class="material-symbols-outlined text-sm shrink-0">pending_actions</span><span>Collect Upfront Fees into Daily Txn before creating Finance Account.</span>';
                btnCollectUpfrontFees.disabled = !hasAmount;
                btnCollectUpfrontFees.className = hasAmount
                    ? 'px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-black shadow-sm shadow-amber-500/20 inline-flex items-center justify-center gap-1.5 cursor-pointer transition-all shrink-0 whitespace-nowrap'
                    : 'px-3.5 py-2 rounded-xl bg-slate-300 dark:bg-slate-800 text-slate-400 text-[11px] font-black inline-flex items-center justify-center gap-1.5 cursor-not-allowed shrink-0 whitespace-nowrap';
                btnCollectUpfrontFees.innerHTML = `<span class="material-symbols-outlined text-sm">payments</span><span id="btn-collect-upfront-fees-lbl">Collect Fees (${formatINR(fees.totalFees)})</span>`;
            }
        }

        const submitBtn = document.getElementById('unified-submit-btn');
        const clrDraftBtn = document.getElementById('emi-clear-draft-btn');
        const mobileSpanCls = (!c && (!clrDraftBtn || clrDraftBtn.classList.contains('hidden'))) ? 'col-span-2 sm:col-span-1' : '';
        const hintEl = document.getElementById('unified-flow-hint');
        if (submitBtn && !isUnifiedSubmitting) {
            if (needsUpfrontCollect) {
                submitBtn.disabled = true;
                submitBtn.className = `relative overflow-hidden w-full sm:w-auto justify-center ${mobileSpanCls} px-6 py-2.5 rounded-md bg-slate-300 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-300 dark:border-white/10 text-xs font-black flex items-center gap-2 cursor-not-allowed transition-all`;
                submitBtn.title = `Please collect ${formatINR(fees.totalFees)} Upfront Fees first`;
                if (hintEl) hintEl.textContent = `Step Required: Click "Collect Fees (${formatINR(fees.totalFees)})" in Processing & Setup Fees above before saving.`;
            } else {
                submitBtn.disabled = false;
                submitBtn.className = `relative overflow-hidden w-full sm:w-auto justify-center ${mobileSpanCls} px-6 py-2.5 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-90 disabled:cursor-wait text-white text-xs font-black shadow-lg shadow-emerald-600/25 flex items-center gap-2 cursor-pointer transition-all`;
                submitBtn.title = '';
            }
        }
    };

    btnCollectUpfrontFees?.addEventListener('click', async () => {
        if (collectedUpfrontFeeInfo && collectedUpfrontFeeInfo.upfrontFeeTxnId) return;
        const fees = getFeeValues();
        if (fees.feeTreatment !== 'UPFRONT' || fees.totalFees <= 0) {
            Swal.fire('No Upfront Fees', 'Select Collect Upfront and enter a fee amount greater than ₹0.', 'warning');
            return;
        }
        if (fees.feePaymentMode === 'ONLINE' && !EMI_ONLINE_ACCOUNTS.includes(fees.feeOnlineAccount)) {
            Swal.fire('Select Online Account', 'Please choose an Online account (online(parsu), online(dalai), online(shop)) under Fee Paid Via.', 'warning');
            return;
        }
        const rawCustName = custMode === 'EXISTING'
            ? (state.customers.find(x => x.id === custExistSel?.value)?.name || '')
            : (document.getElementById('cust-name')?.value?.trim() || '');
        if (!rawCustName || rawCustName.length < 2) {
            Swal.fire('Customer Name Required', 'Please enter or select the Customer Name in Section 1 before collecting upfront fees.', 'warning');
            return;
        }
        const rawPrdName = prdMode === 'EXISTING'
            ? (prdExistSel?.options[prdExistSel.selectedIndex]?.text || '')
            : `${document.getElementById('prd-brand')?.value?.trim() || ''} ${document.getElementById('prd-model')?.value?.trim() || ''}`.trim();
        const feeDate = startInp?.value || today;
        const modeTxt = fees.feePaymentMode === 'ONLINE' ? fees.feeOnlineAccount : 'Daily Cash';

        const feeCustObj = custMode === 'EXISTING' ? state.customers.find(x => x.id === custExistSel?.value) : null;
        const feeCustPic = custMode === 'EXISTING' ? (feeCustObj?.photoData || '') : (photoBase64 || '');
        const feeCustInit = (rawCustName || 'C').trim()[0]?.toUpperCase() || 'C';
        const feeDateDisp = /^\d{4}-\d{2}-\d{2}$/.test(feeDate) ? `${feeDate.slice(8, 10)}-${feeDate.slice(5, 7)}-${feeDate.slice(0, 4)}` : feeDate;
        const feeRows = [
            { label: 'Documentation Fee', amt: fees.documentationFee },
            { label: 'Mobile Lock / Security', amt: fees.deviceLockFee },
            { label: 'Auto Collection Setup', amt: fees.autoCollectionFee },
            { label: 'Finance Processing Fee', amt: fees.financeProcessingFee }
        ].filter(r => r.amt > 0);

        const isDarkFee = document.documentElement.classList.contains('dark');
        const ask = await Swal.fire({
            width: 480,
            background: isDarkFee ? '#0f172a' : '#ffffff',
            color: isDarkFee ? '#f8fafc' : '#0f172a',
            buttonsStyling: false,
            customClass: {
                popup: '!p-4 sm:!p-5 rounded-2xl border border-emerald-500/30 shadow-2xl',
                htmlContainer: '!m-0 !p-0 !text-left',
                actions: 'grid grid-cols-2 sm:flex sm:justify-end gap-2 w-full !mt-3 !pt-0',
                cancelButton: 'w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black tracking-wide border border-slate-300 dark:border-white/10 transition-all cursor-pointer focus:outline-none order-1',
                confirmButton: 'w-full sm:w-auto px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-xs font-black tracking-wide shadow-lg shadow-emerald-600/25 transition-all cursor-pointer focus:outline-none order-2'
            },
            html: `
                <div class="text-left space-y-2.5">
                    <!-- Top Header Strip -->
                    <div class="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-white/10">
                        <div class="flex items-center gap-2 min-w-0">
                            <span class="size-8 rounded-xl bg-emerald-500/15 text-emerald-500 border border-emerald-500/30 flex items-center justify-center shrink-0">
                                <span class="material-symbols-outlined text-lg">payments</span>
                            </span>
                            <div class="min-w-0">
                                <h3 class="text-sm sm:text-base font-black tracking-tight text-slate-900 dark:text-white truncate">Collect Upfront Fees</h3>
                                <p class="text-[10.5px] font-medium text-slate-400 truncate">Immediate Daily Txn &amp; Cash/Online receipt</p>
                            </div>
                        </div>
                        <span class="px-2.5 py-1 rounded-xl bg-emerald-500/15 border border-emerald-500/30 font-mono font-black text-xs text-emerald-500 shrink-0">${formatINR(fees.totalFees)}</span>
                    </div>

                    <!-- Customer Profile Card with Photo -->
                    <div class="p-2.5 rounded-xl bg-gradient-to-r from-emerald-500/8 via-slate-100/80 to-blue-500/8 dark:from-emerald-500/12 dark:via-slate-800/80 dark:to-blue-500/12 border border-slate-200 dark:border-white/10 flex items-center gap-3">
                        ${feeCustPic
                            ? `<img src="${esc(feeCustPic)}" class="size-11 rounded-xl object-cover border-2 border-emerald-500/45 shrink-0">`
                            : `<div class="size-11 rounded-xl bg-emerald-500/20 text-emerald-500 border-2 border-emerald-500/40 flex items-center justify-center font-black text-base shrink-0">${esc(feeCustInit)}</div>`}
                        <div class="min-w-0 flex-1">
                            <div class="text-xs sm:text-sm font-black text-slate-900 dark:text-white truncate">${esc(rawCustName)}</div>
                            <div class="flex items-center gap-1.5 flex-wrap mt-0.5 text-[10.5px]">
                                <span class="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-500 font-bold">${esc(modeTxt)}</span>
                                <span class="font-mono font-semibold text-slate-400">${esc(feeDateDisp)}</span>
                            </div>
                        </div>
                    </div>

                    <!-- Fee Breakdown Table -->
                    <div class="rounded-xl bg-slate-100/80 dark:bg-slate-800/60 border border-slate-200 dark:border-white/10 divide-y divide-slate-200 dark:divide-white/10 text-xs">
                        ${feeRows.map(r => `
                            <div class="px-3 py-1.5 flex items-center justify-between gap-2">
                                <span class="text-[11px] font-semibold text-slate-600 dark:text-slate-300">${esc(r.label)}</span>
                                <span class="font-mono font-bold text-slate-900 dark:text-white">${formatINR(r.amt)}</span>
                            </div>
                        `).join('')}
                        <div class="px-3 py-2 flex items-center justify-between gap-2 bg-emerald-500/10">
                            <span class="text-[11px] font-black uppercase tracking-wider text-emerald-500">Total Collecting Now</span>
                            <span class="font-mono font-black text-sm text-emerald-500">${formatINR(fees.totalFees)}</span>
                        </div>
                    </div>

                    <div class="px-3 py-2 rounded-xl bg-blue-500/10 border border-blue-500/25 flex items-start gap-2 text-[10.5px] font-semibold text-blue-500">
                        <span class="material-symbols-outlined text-sm shrink-0 mt-0.5">receipt_long</span>
                        <span>Posts a <b>PROCESSING_FEE</b> entry in Daily Transactions and updates <b>${esc(modeTxt)}</b> balance immediately.</span>
                    </div>
                </div>
            `,
            showCancelButton: true,
            cancelButtonText: 'Cancel',
            confirmButtonText: `Collect ${formatINR(fees.totalFees)} & Post Txn`
        });
        if (!ask.isConfirmed) return;

        btnCollectUpfrontFees.disabled = true;
        btnCollectUpfrontFees.innerHTML = '<span class="material-symbols-outlined text-sm animate-spin">sync</span><span>Collecting...</span>';
        try {
            const res = await collectUpfrontProcessingFeeNow({
                customerName: rawCustName,
                productName: rawPrdName,
                date: feeDate,
                fees
            });
            collectedUpfrontFeeInfo = res;
            syncSectionVisibility();
            document.getElementById('emi-unified-form')?.dispatchEvent(new Event('input', { bubbles: true }));
            Swal.fire({
                width: 400,
                background: isDarkFee ? '#0f172a' : '#ffffff',
                color: isDarkFee ? '#f8fafc' : '#0f172a',
                buttonsStyling: false,
                customClass: { popup: '!p-4 rounded-2xl border border-emerald-500/35 shadow-2xl' },
                showConfirmButton: false,
                timer: 2000,
                html: `
                    <div class="flex flex-col items-center text-center gap-2 py-2">
                        <span class="size-12 rounded-2xl bg-emerald-500/15 text-emerald-500 border border-emerald-500/30 flex items-center justify-center">
                            <span class="material-symbols-outlined text-3xl">task_alt</span>
                        </span>
                        <h3 class="text-base font-black text-slate-900 dark:text-white">Upfront Fees Collected!</h3>
                        <p class="text-xs font-semibold text-slate-400"><b>${formatINR(res.totalFees)}</b> posted to Daily Transactions (${esc(modeTxt)}). Save &amp; Create Finance is now unlocked.</p>
                    </div>
                `
            });
        } catch (err) {
            syncUpfrontCollectBarAndGate(getFeeValues());
            Swal.fire('Collect Fees Failed', err.message, 'error');
        }
    });

    const syncPriceFromProduct = () => {
        if (!includeProductEnabled || prdMode !== 'EXISTING') return;
        const opt = prdExistSel?.options[prdExistSel.selectedIndex];
        const nextPrice = opt?.dataset?.price ? Number(opt.dataset.price) : 0;
        if (nextPrice > 0) {
            priceInp.value = nextPrice;
            if (!dpTouched && dpInp) {
                dpInp.value = getMinDownPayment(nextPrice);
            }
            refreshPreview(true);
        }
    };

    prdExistSel?.addEventListener('change', syncPriceFromProduct);

    feeItems.forEach(item => {
        item.chk?.addEventListener('change', () => {
            if (item.chk.checked && round2(item.amt?.value || 0) === 0) {
                item.amt.value = String(item.def);
            }
            refreshPreview(true);
        });
        item.amt?.addEventListener('input', () => {
            if (round2(item.amt.value || 0) > 0 && item.chk && !item.chk.checked) {
                item.chk.checked = true;
            }
            refreshPreview(true);
        });
    });

    function refreshPreview(resetCustom = false) {
        const fees = getFeeValues();
        const feeBadge = document.getElementById('fin-total-fees-badge');
        if (feeBadge) feeBadge.textContent = `Total: ${formatINR(fees.totalFees)}`;

        const showUpfront = fees.feeTreatment === 'UPFRONT' && fees.totalFees > 0;
        const isOnlineFee = showUpfront && fees.feePaymentMode === 'ONLINE';
        if (feeModeWrap) feeModeWrap.classList.toggle('hidden', !showUpfront);
        if (feeOnlineWrap) feeOnlineWrap.classList.toggle('hidden', !isOnlineFee);
        if (feeOnlineSel) feeOnlineSel.required = createFinanceEnabled && isOnlineFee;
        if (feeRefWrap) {
            feeRefWrap.classList.toggle('hidden', !isOnlineFee);
            if (feeRefInp) feeRefInp.required = false;
        }
        syncUpfrontCollectBarAndGate(fees);

        const price = round2(priceInp.value || 0);
        if (!dpTouched && dpInp) {
            dpInp.value = price > 0 ? getMinDownPayment(price) : '0';
        }
        const dp = round2(dpInp.value || 0);
        const minDp = getMinDownPayment(price);
        const dpCheck = validateDownPayment(price, dp);
        if (dpInp) {
            dpInp.min = minDp > 0 ? String(minDp) : '0';
            dpInp.setCustomValidity(createFinanceEnabled && price > 0 && !dpCheck.valid ? dpCheck.error : '');
            dpInp.classList.toggle('border-rose-500', price > 0 && !dpCheck.valid);
            dpInp.classList.toggle('text-rose-500', price > 0 && !dpCheck.valid);
        }
        if (dpHintEl) {
            if (price <= 0) {
                dpHintEl.className = 'pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-900/90 text-[9.5px] font-black text-slate-400 whitespace-nowrap';
                dpHintEl.textContent = `Min ${MIN_DOWN_PAYMENT_PERCENT}%`;
                dpHintEl.title = `Min ${MIN_DOWN_PAYMENT_PERCENT}% of Product Price`;
            } else if (!dpCheck.valid) {
                dpHintEl.className = 'pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded-md bg-rose-500/15 text-[9.5px] font-black text-rose-500 whitespace-nowrap';
                dpHintEl.textContent = `${dpCheck.percent}% (<${MIN_DOWN_PAYMENT_PERCENT}%)`;
                dpHintEl.title = `Min ${MIN_DOWN_PAYMENT_PERCENT}% = ${formatINR(minDp)} (now ${dpCheck.percent}%)`;
            } else {
                dpHintEl.className = 'pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-[9.5px] font-black text-emerald-500 whitespace-nowrap';
                dpHintEl.textContent = `${dpCheck.percent}% OK`;
                dpHintEl.title = `${dpCheck.percent}% (Min ${formatINR(minDp)} OK)`;
            }
        }
        const basePrincipal = round2(Math.max(0, price - dp));
        const principal = fees.feeTreatment === 'FINANCE' ? round2(basePrincipal + fees.totalFees) : basePrincipal;
        prinInp.value = principal > 0 ? principal : '';
        syncAuxiliaryFields();

        const wrap = document.getElementById('fin-preview-table-wrap');
        const sumEl = document.getElementById('fin-preview-summary');
        if (!wrap || !sumEl) return;

        if (principal <= 0) {
            lastPreview = null;
            sumEl.innerHTML = '';
            wrap.innerHTML = `<div class="py-12 text-center text-sm text-slate-400 font-bold">Enter Product Price in Finance Section 5 to preview complete EMI schedule.</div>`;
            refreshRiskAssessment();
            return;
        }

        if (resetCustom) {
            customDueDates = [];
            customAmounts = [];
        }

        try {
            const calc = calculateEmiSchedule({
                productPrice: price,
                downPayment: dp,
                financePrincipal: principal,
                interestType: intTypeSel.value,
                rateMode: rateModeSel.value,
                interestRate: rateInp.value,
                tenure: tenureInp.value,
                frequency: freqSel.value,
                startDate: startInp.value,
                firstDueDate: firstDueInp.value,
                customDueDay: dueDayInp.value || null,
                ...(isVariableMode && customDueDates.length === Number(tenureInp.value) ? { customDueDates } : {}),
                ...(isVariableMode && customAmounts.length === Number(tenureInp.value) ? { customAmounts } : {})
            });
            lastPreview = calc;
            if (isVariableMode && customDueDates.length !== calc.schedule.length) {
                customDueDates = calc.schedule.map(r => r.dueDate);
                customAmounts = calc.schedule.map(r => r.totalInstallment);
            }

            sumEl.innerHTML = `
                <span class="px-2.5 py-1 rounded-lg bg-blue-500/15 text-blue-600 dark:text-blue-400 text-[11px] sm:text-xs font-black whitespace-nowrap">EMI: ${formatINR(calc.installmentAmount)}</span>
                <span class="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[11px] sm:text-xs font-black whitespace-nowrap">Interest: ${formatINR(calc.totalInterest)}</span>
                ${fees.totalFees > 0 ? `<span class="px-2.5 py-1 rounded-lg bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 text-[11px] sm:text-xs font-black whitespace-nowrap">Fees (${fees.feeTreatment}): ${formatINR(fees.totalFees)}</span>` : ''}
                <span class="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[11px] sm:text-xs font-black whitespace-nowrap">Total Payable: ${formatINR(calc.totalPayable)}</span>
            `;

            wrap.innerHTML = `
                <table class="w-full text-left text-[11px] sm:text-xs border-collapse whitespace-nowrap">
                    <thead class="sticky top-0 bg-slate-100 dark:bg-slate-800 text-[10px] font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                        <tr>
                            <th class="py-1.5 px-2">#</th>
                            <th class="py-1.5 px-2">Due Date</th>
                            <th class="py-1.5 px-2 text-right">Principal</th>
                            <th class="py-1.5 px-2 text-right">Interest</th>
                            <th class="py-1.5 px-2 text-right">Installment</th>
                            <th class="py-1.5 px-2 text-right">Bal. Prin</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100 dark:divide-white/5 font-mono">
                        <tr class="bg-blue-500/5 hover:bg-blue-500/10" data-start-row="0">
                            <td class="py-1.5 px-2 font-black text-blue-600 dark:text-blue-400">0</td>
                            <td class="py-1.5 px-2 font-semibold">
                                ${esc(startInp.value || formatDateISO(new Date()))}
                                <span class="ml-1 px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-600 dark:text-blue-400 font-sans text-[9px] font-black uppercase">Start</span>
                            </td>
                            <td class="py-1.5 px-2 text-right text-slate-400">₹0.00</td>
                            <td class="py-1.5 px-2 text-right text-slate-400">₹0.00</td>
                            <td class="py-1.5 px-2 text-right font-bold text-emerald-600 dark:text-emerald-400">
                                DP: ${formatINR(dp)}${fees.feeTreatment === 'UPFRONT' && fees.totalFees > 0 ? ` <span class="text-[10px] font-semibold text-cyan-500">(+Fees ${formatINR(fees.totalFees)})</span>` : ''}
                            </td>
                            <td class="py-1.5 px-2 text-right font-black text-blue-600 dark:text-blue-400">${formatINR(calc.financePrincipal)}</td>
                        </tr>
                        ${calc.schedule.map((row, idx) => `
                            <tr class="hover:bg-blue-500/5">
                                <td class="py-1.5 px-2 font-black">${row.installmentNo}</td>
                                <td class="py-1.5 px-2">
                                    ${isVariableMode
                                        ? `<input type="date" data-var-date="${idx}" value="${row.dueDate}" class="rounded border border-slate-300 dark:border-white/15 bg-transparent px-1.5 py-0.5 text-[11px]">`
                                        : esc(row.dueDate)}
                                </td>
                                <td class="py-1.5 px-2 text-right font-semibold">${formatINR(row.principalComponent)}</td>
                                <td class="py-1.5 px-2 text-right font-semibold text-amber-600 dark:text-amber-400">${formatINR(row.interestComponent)}</td>
                                <td class="py-1.5 px-2 text-right font-black">
                                    ${isVariableMode
                                        ? `<input type="number" step="0.01" data-var-amt="${idx}" value="${row.totalInstallment}" class="w-24 text-right rounded border border-slate-300 dark:border-white/15 bg-transparent px-1.5 py-0.5 text-[11px] font-black">`
                                        : formatINR(row.totalInstallment)}
                                </td>
                                <td class="py-1.5 px-2 text-right font-semibold text-slate-600 dark:text-slate-300">${formatINR(row.closingPrincipal)}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            `;

            if (isVariableMode) {
                wrap.querySelectorAll('[data-var-date]').forEach(el => {
                    el.onchange = () => {
                        customDueDates[Number(el.dataset.varDate)] = el.value;
                        refreshPreview(false);
                    };
                });
                wrap.querySelectorAll('[data-var-amt]').forEach(el => {
                    el.onchange = () => {
                        customAmounts[Number(el.dataset.varAmt)] = round2(el.value);
                        refreshPreview(false);
                    };
                });
            }
            refreshRiskAssessment();
        } catch (err) {
            lastPreview = null;
            sumEl.innerHTML = '';
            wrap.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 font-bold text-xs">${esc(err.message)}</div>`;
        }
    }

    // ---------- Unified Section Visibility & Dynamic Validation Rules ----------
    function setBtnToggle(btn, active) {
        if (!btn) return;
        btn.className = `px-3 py-1.5 rounded-lg text-[11px] font-black transition-all cursor-pointer ${custBtnCls(active)}`;
    }

    function getCreditProfileValues() {
        const rawCibil = String(document.getElementById('risk-cibil-score')?.value ?? '').trim();
        const rawDist = String(document.getElementById('risk-shop-distance')?.value ?? '').trim();
        return {
            cibilScore: rawCibil === '' ? null : Math.round(Number(rawCibil)),
            activeLoans: Math.max(0, Math.floor(Number(document.getElementById('risk-active-loans')?.value || 0) || 0)),
            activeLoanAmount: round2(Math.max(0, Number(document.getElementById('risk-active-amount')?.value || 0) || 0)),
            existingMonthlyEmi: round2(Math.max(0, Number(document.getElementById('risk-existing-emi')?.value || 0) || 0)),
            shopDistanceKm: rawDist === '' ? null : round2(Math.max(0, Number(rawDist) || 0))
        };
    }

    function getInternalCreditHistory() {
        let matchedCust = null;
        if (custMode === 'EXISTING') {
            matchedCust = state.customers.find(x => x.id === custExistSel?.value) || null;
        } else if (c) {
            matchedCust = c;
        } else {
            const typedMob = (document.getElementById('cust-mobile')?.value || '').replace(/\D/g, '');
            if (typedMob.length === 10) {
                matchedCust = state.customers.find(x => String(x.mobile || '').replace(/\D/g, '') === typedMob) || null;
            }
        }
        if (!matchedCust) {
            return { matchedCustomerId: null, activeLoans: 0, closedLoans: 0, overdueCount: 0, outstanding: 0 };
        }
        const custAccList = (state.accounts || []).filter(a => a.customerId === matchedCust.id && (!editingAcc || a.id !== editingAcc.id));
        const activeAccs = custAccList.filter(a => ['ACTIVE', 'APPROVED', 'PENDING'].includes(String(a.status || '').toUpperCase()));
        const closedAccs = custAccList.filter(a => ['CLOSED', 'SETTLED'].includes(String(a.status || '').toUpperCase()));
        const todayIso = formatDateISO(new Date());
        const activeIds = new Set(activeAccs.map(a => a.id));
        const overdueCount = (state.installments || []).filter(i =>
            activeIds.has(i.accountId) &&
            Number(i.remainingAmount || 0) > 0.01 &&
            (String(i.status || '').toUpperCase() === 'OVERDUE' || (i.dueDate && i.dueDate < todayIso))
        ).length;
        const outstanding = round2(activeAccs.reduce((s, a) => s + Number(a.outstandingTotal || a.outstandingPrincipal || 0), 0));
        return {
            matchedCustomerId: matchedCust.id,
            activeLoans: activeAccs.length,
            closedLoans: closedAccs.length,
            overdueCount,
            outstanding
        };
    }

    function evaluateCurrentFormRisk() {
        const cp = getCreditProfileValues();
        const hist = getInternalCreditHistory();
        const existingCust = custMode === 'EXISTING' ? state.customers.find(x => x.id === custExistSel?.value) : null;
        const monthlyIncome = existingCust
            ? round2(existingCust.monthlyIncome || 0)
            : round2(document.getElementById('cust-income')?.value || 0);
        const occupation = existingCust
            ? String(existingCust.occupation || '').trim()
            : String(document.getElementById('cust-occupation')?.value || '').trim();
        const hasAadhaar = existingCust
            ? Boolean(existingCust.maskedAadhaar || addressDocBase64 || addressDocBackBase64)
            : Boolean(
                (document.getElementById('cust-aadhaar')?.value || '').replace(/\D/g, '').length === 12 ||
                c?.maskedAadhaar || addressDocBase64 || addressDocBackBase64
            );
        const hasPan = existingCust
            ? Boolean(existingCust.maskedPan || idDocBase64)
            : Boolean((document.getElementById('cust-pan')?.value || '').trim().length === 10 || c?.maskedPan || idDocBase64);
        const hasPassbook = existingCust ? true : Boolean(passbookDocBase64 || c?.kycVerified);
        const hasAltMobile = existingCust
            ? Boolean(existingCust.altMobile)
            : Boolean((document.getElementById('cust-alt-mobile')?.value || '').replace(/\D/g, '').length >= 10);
        const hasGuarantorOrCoBorrower = existingCust
            ? Boolean(existingCust.coBorrower1?.name || existingCust.coBorrower2?.name || existingCust.guarantor?.name)
            : Boolean(
                document.getElementById('cust-cb1-name')?.value?.trim() ||
                document.getElementById('cust-cb2-name')?.value?.trim() ||
                document.getElementById('cust-guar-name')?.value?.trim()
            );

        return calculateBorrowerRiskScore({
            cibilScore: cp.cibilScore,
            externalActiveLoans: cp.activeLoans,
            externalLoanAmount: cp.activeLoanAmount,
            externalMonthlyEmi: cp.existingMonthlyEmi,
            shopDistanceKm: cp.shopDistanceKm,
            occupation,
            internalActiveLoans: hist.activeLoans,
            internalClosedLoans: hist.closedLoans,
            internalOverdueCount: hist.overdueCount,
            internalOutstanding: hist.outstanding,
            monthlyIncome,
            productPrice: priceInp?.value || 0,
            downPayment: dpInp?.value || 0,
            installmentAmount: lastPreview?.installmentAmount || 0,
            frequency: freqSel?.value || 'MONTHLY',
            tenure: tenureInp?.value || 0,
            hasFinancePlan: createFinanceEnabled,
            hasAadhaar,
            hasPan,
            hasPassbook,
            hasAltMobile,
            hasGuarantorOrCoBorrower,
            autoPayEnabled: Boolean(apEnabledChk?.checked),
            lockerEnabled: Boolean(lockerEnabledChk?.checked)
        });
    }

    function refreshRiskAssessment() {
        const badgeEl = document.getElementById('risk-level-badge');
        const scoreEl = document.getElementById('risk-score-text');
        const foirEl = document.getElementById('risk-foir-text');
        const barEl = document.getElementById('risk-progress-bar');
        const factorsEl = document.getElementById('risk-factors-wrap');
        const histEl = document.getElementById('risk-internal-history-badge');
        if (!badgeEl || !scoreEl || !barEl || !factorsEl) return null;

        const r = evaluateCurrentFormRisk();
        if (histEl) {
            if (r.internalOverdueCount > 0) {
                histEl.className = 'px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/30 text-[10px] font-black text-rose-500';
                histEl.textContent = `Shop History: ${r.internalActiveLoans} Active · ${r.internalOverdueCount} Overdue!`;
            } else if (r.internalActiveLoans > 0 || r.internalClosedLoans > 0) {
                histEl.className = 'px-2 py-0.5 rounded-md bg-blue-500/15 border border-blue-500/30 text-[10px] font-bold text-blue-500';
                histEl.textContent = `Shop History: ${r.internalActiveLoans} Active · ${r.internalClosedLoans} Closed`;
            } else {
                histEl.className = 'px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-500';
                histEl.textContent = 'Shop History: Fresh Customer';
            }
        }

        const levelTone = r.level === 'HIGH'
            ? {
                badge: 'px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-rose-500/15 text-rose-500 border border-rose-500/30',
                bar: 'h-full rounded-full bg-rose-500 transition-all duration-300'
            }
            : (r.level === 'MEDIUM'
                ? {
                    badge: 'px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-500/15 text-amber-500 border border-amber-500/30',
                    bar: 'h-full rounded-full bg-amber-500 transition-all duration-300'
                }
                : {
                    badge: 'px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500/15 text-emerald-500 border border-emerald-500/30',
                    bar: 'h-full rounded-full bg-emerald-500 transition-all duration-300'
                });

        badgeEl.className = levelTone.badge;
        badgeEl.textContent = r.label;
        scoreEl.textContent = `${r.score} / 100`;
        barEl.className = levelTone.bar;
        barEl.style.width = `${Math.max(4, r.score)}%`;

        if (foirEl) {
            foirEl.textContent = r.monthlyIncome > 0
                ? `Total EMI ${formatINR(r.totalMonthlyEmi)} / ${formatINR(r.monthlyIncome)} (${r.foirPercent}% FOIR)`
                : `Total EMI: ${formatINR(r.totalMonthlyEmi)} (Income blank)`;
        }

        factorsEl.innerHTML = r.factors.map(f => {
            const cls = f.tone === 'good'
                ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/25'
                : (f.tone === 'risk'
                    ? 'bg-rose-500/10 text-rose-400 border-rose-500/25'
                    : 'bg-amber-500/10 text-amber-500 border-amber-500/25');
            const deltaStr = f.delta === 0 ? '0' : (f.delta > 0 ? `+${f.delta}` : `${f.delta}`);
            return `<span class="px-2 py-0.5 rounded-md border text-[10px] font-bold ${cls}">${deltaStr} ${esc(f.label)}</span>`;
        }).join('');
        return r;
    }

    ['risk-cibil-score', 'risk-active-loans', 'risk-active-amount', 'risk-existing-emi', 'risk-shop-distance', 'cust-income', 'cust-mobile', 'cust-alt-mobile', 'cust-pan', 'cust-aadhaar', 'cust-cb1-name', 'cust-cb2-name', 'cust-guar-name'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', () => refreshRiskAssessment());
    });
    document.getElementById('cust-occupation')?.addEventListener('change', () => refreshRiskAssessment());
    apEnabledChk?.addEventListener('change', () => refreshRiskAssessment());
    lockerEnabledChk?.addEventListener('change', () => refreshRiskAssessment());

    function syncSectionVisibility() {
        // Sections 1, 2 & 3: Customer, KYC Vault & Parties
        custNewWrap?.classList.toggle('hidden', custMode !== 'NEW');
        custExistWrap?.classList.toggle('hidden', custMode !== 'EXISTING');
        document.getElementById('sec-kyc-card')?.classList.toggle('hidden', custMode !== 'NEW');
        document.getElementById('sec-parties-card')?.classList.toggle('hidden', custMode !== 'NEW');
        setBtnToggle(custModeNewBtn, custMode === 'NEW');
        setBtnToggle(custModeExistBtn, custMode === 'EXISTING');
        const setReq = (id, req) => { const el = document.getElementById(id); if (el) el.required = Boolean(req); };
        const cannotSignChecked = Boolean(document.getElementById('cust-cannot-sign-chk')?.checked);
        const witReq = custMode === 'NEW' && cannotSignChecked;
        document.getElementById('cust-witness-wrap')?.classList.toggle('hidden', !cannotSignChecked);
        setReq('cust-name', custMode === 'NEW');
        setReq('cust-mobile', custMode === 'NEW');
        setReq('cust-address', custMode === 'NEW');
        setReq('cust-photo-file', custMode === 'NEW' && !photoBase64);
        setReq('cust-wit1-name', witReq);
        setReq('cust-wit1-mobile', witReq);
        setReq('cust-wit1-addr', witReq);
        setReq('cust-existing-select', custMode === 'EXISTING');
        if (custMode === 'EXISTING') renderExistingCustSummary();

        // Section 4: Product (Finance requires a product)
        if (createFinanceEnabled && !includeProductEnabled) {
            includeProductEnabled = true;
            if (prdEnableChk) prdEnableChk.checked = true;
        }
        prdBody?.classList.toggle('hidden', !includeProductEnabled);
        prdNewWrap?.classList.toggle('hidden', !includeProductEnabled || prdMode !== 'NEW');
        prdExistWrap?.classList.toggle('hidden', !includeProductEnabled || prdMode !== 'EXISTING');
        setBtnToggle(prdModeNewBtn, prdMode === 'NEW');
        setBtnToggle(prdModeExistBtn, prdMode === 'EXISTING');

        const newPrdReq = includeProductEnabled && prdMode === 'NEW';
        setReq('prd-category', newPrdReq);
        setReq('prd-brand', newPrdReq);
        setReq('prd-model', newPrdReq);
        setReq('prd-date', newPrdReq);
        setReq('prd-existing-select', includeProductEnabled && prdMode === 'EXISTING');

        // Sections 5 & 6: Finance Calculator & AutoPay / Locker / Payout Controls
        finBody?.classList.toggle('hidden', !createFinanceEnabled);
        document.getElementById('sec-controls-card')?.classList.toggle('hidden', !createFinanceEnabled);
        setReq('fin-price', createFinanceEnabled);
        setReq('fin-dp', createFinanceEnabled);
        setReq('fin-first-due', createFinanceEnabled);
        if (!createFinanceEnabled) dpInp?.setCustomValidity('');
        const apActive = Boolean(createFinanceEnabled && apEnabledChk?.checked);
        const hasPrevApAcct = Boolean(editingAcc?.autoPay?.accountNumberEncrypted || editingAcc?.autoPay?.maskedAccountNumber);
        apFieldsWrap?.classList.toggle('hidden', !apEnabledChk?.checked);
        apUpiWrap?.classList.toggle('hidden', apTypeSel?.value === 'ENACH');
        setReq('fin-autopay-acct-no', apActive && !hasPrevApAcct);
        setReq('fin-autopay-holder', apActive);
        lockerFieldsWrap?.classList.toggle('hidden', !lockerEnabledChk?.checked);
        dealerFieldsWrap?.classList.toggle('hidden', !dealerChk?.checked);
        syncAuxiliaryFields();

        // Submit button label & hint
        const submitLbl = document.getElementById('unified-submit-label');
        const hintEl = document.getElementById('unified-flow-hint');
        if (c && !includeProductEnabled && !createFinanceEnabled) {
            if (submitLbl) submitLbl.textContent = 'Update Customer & KYC';
            if (hintEl) hintEl.textContent = 'Updates customer profile and encrypted KYC documents.';
        } else if (c && editingAcc) {
            if (submitLbl) submitLbl.textContent = 'Approve';
            if (hintEl) hintEl.textContent = editingAccHasPayments
                ? `₹${editingAccPaidTotal.toLocaleString('en-IN')} EMI paid — Customer, Product, AutoPay & Locker update directly.`
                : 'Updates Customer KYC, Product details, and Finance Schedule in one click.';
        } else if (createFinanceEnabled && custMode === 'NEW' && prdMode === 'NEW') {
            if (submitLbl) submitLbl.textContent = 'Approve';
            if (hintEl) hintEl.textContent = 'All 6 sections save together in one click: Customer → KYC → Parties → Product → EMI → Controls.';
        } else if (createFinanceEnabled) {
            if (submitLbl) submitLbl.textContent = 'Approve';
            if (hintEl) hintEl.textContent = 'Links selected Customer & Product directly into the EMI Finance Schedule.';
        } else {
            if (submitLbl) submitLbl.textContent = custMode === 'NEW' ? 'Save Customer & Product' : 'Save Product';
            if (hintEl) hintEl.textContent = 'Saves Customer / Product into EMI catalog without creating a loan yet.';
        }

        if (createFinanceEnabled) refreshPreview(false);
        else { syncUpfrontCollectBarAndGate(); refreshRiskAssessment(); }
    }

    custModeNewBtn?.addEventListener('click', () => { custMode = 'NEW'; syncSectionVisibility(); });
    custModeExistBtn?.addEventListener('click', () => { custMode = 'EXISTING'; syncSectionVisibility(); });
    document.getElementById('cust-cannot-sign-chk')?.addEventListener('change', () => { syncSectionVisibility(); });
    prdModeNewBtn?.addEventListener('click', () => { prdMode = 'NEW'; syncSectionVisibility(); });
    prdModeExistBtn?.addEventListener('click', () => { prdMode = 'EXISTING'; syncSectionVisibility(); syncPriceFromProduct(); });
    prdEnableChk?.addEventListener('change', () => {
        includeProductEnabled = prdEnableChk.checked;
        if (!includeProductEnabled && createFinanceEnabled) {
            createFinanceEnabled = false;
            if (finEnableChk) finEnableChk.checked = false;
        }
        syncSectionVisibility();
    });
    finEnableChk?.addEventListener('change', () => {
        createFinanceEnabled = finEnableChk.checked;
        if (createFinanceEnabled && !includeProductEnabled) {
            includeProductEnabled = true;
            if (prdEnableChk) prdEnableChk.checked = true;
        }
        syncSectionVisibility();
        if (createFinanceEnabled) syncPriceFromProduct();
    });

    varToggle?.addEventListener('change', () => {
        isVariableMode = varToggle.checked;
        refreshPreview(true);
    });
    dpInp?.addEventListener('input', () => { dpTouched = dpInp.value !== ''; });
    [priceInp, dpInp, intTypeSel, rateModeSel, rateInp, tenureInp, freqSel, dueDayInp, startInp, firstDueInp, feeTreatSel, feeModeSel].forEach(el => {
        el?.addEventListener('input', () => refreshPreview(true));
        el?.addEventListener('change', () => refreshPreview(true));
    });

    apHolderInp?.addEventListener('input', () => { apHolderTouched = Boolean(apHolderInp.value); });
    lockerDevInp?.addEventListener('input', () => { lockerDevTouched = Boolean(lockerDevInp.value); });
    dealerAmtInp?.addEventListener('input', () => { dealerAmtTouched = Boolean(dealerAmtInp.value); syncAuxiliaryFields(); });
    document.getElementById('cust-name')?.addEventListener('input', syncAuxiliaryFields);
    custExistSel?.addEventListener('change', syncAuxiliaryFields);
    document.getElementById('prd-imei')?.addEventListener('input', syncAuxiliaryFields);
    document.getElementById('prd-serial')?.addEventListener('input', syncAuxiliaryFields);
    prdExistSel?.addEventListener('change', syncAuxiliaryFields);
    [apEnabledChk, apTypeSel, lockerEnabledChk, dealerChk, dealerModeSel, dealerOnlineSel].forEach(el => {
        el?.addEventListener('change', syncSectionVisibility);
    });

    document.getElementById('unified-cancel-btn')?.addEventListener('click', () => {
        ctx.editingCustomer = null;
        ctx.editingAccountId = null;
        ctx.preselectCustomerId = null;
        ctx.preselectProductId = null;
        navigate('customers');
    });

    document.getElementById('edit-acc-switcher')?.addEventListener('change', (e) => {
        ctx.editingAccountId = e.target.value;
        renderAddCustomerView(container, ctx);
    });

    // Pre-fill Section 2 (Product) & Section 3 (Finance Account) when editing existing customer + loan
    if (c && editingAcc) {
        // Section 2 Product fields
        const catSel = document.getElementById('prd-category');
        const brandInp = document.getElementById('prd-brand');
        const modelInp = document.getElementById('prd-model');
        const imeiInp = document.getElementById('prd-imei');
        const serialInp = document.getElementById('prd-serial');
        const invInp = document.getElementById('prd-invoice');
        const prdDateInp = document.getElementById('prd-date');
        if (editingProd) {
            if (catSel && editingProd.category) catSel.value = editingProd.category;
            if (brandInp) brandInp.value = editingProd.brand || '';
            if (modelInp) modelInp.value = editingProd.model || '';
            if (imeiInp) imeiInp.value = editingProd.imei || '';
            if (serialInp) serialInp.value = editingProd.serialNumber || '';
            if (invInp) invInp.value = editingProd.invoiceNumber || '';
            if (prdDateInp && editingProd.purchaseDate) prdDateInp.value = editingProd.purchaseDate;
        } else if (editingAcc.productName) {
            const parts = String(editingAcc.productName || '').trim().split(/\s+/);
            if (catSel && editingAcc.productCategory) catSel.value = editingAcc.productCategory;
            if (brandInp) brandInp.value = parts[0] || '';
            if (modelInp) modelInp.value = parts.slice(1).join(' ') || parts[0] || '';
            if (imeiInp) imeiInp.value = editingAcc.productImei || '';
        }

        // Section 3 Finance fields
        dpTouched = true;
        dealerAmtTouched = true;
        apHolderTouched = Boolean(editingAcc.autoPay?.accountHolderName);
        lockerDevTouched = Boolean(editingAcc.locker?.deviceId);

        if (priceInp) priceInp.value = editingAcc.productPrice ?? '';
        if (dpInp) dpInp.value = editingAcc.downPayment ?? '0';
        if (intTypeSel && editingAcc.interestType) intTypeSel.value = editingAcc.interestType;
        if (rateModeSel && editingAcc.rateMode) rateModeSel.value = editingAcc.rateMode;
        if (rateInp && editingAcc.interestRate !== undefined) rateInp.value = editingAcc.interestRate;
        if (tenureInp && editingAcc.tenure !== undefined) tenureInp.value = editingAcc.tenure;
        if (freqSel && editingAcc.frequency) freqSel.value = editingAcc.frequency;
        if (startInp && editingAcc.startDate) startInp.value = editingAcc.startDate;
        if (firstDueInp && editingAcc.firstDueDate) firstDueInp.value = editingAcc.firstDueDate;
        if (dueDayInp) dueDayInp.value = editingAcc.customDueDay || '';
        const authPersonSelEdit = document.getElementById('fin-authorized-person');
        if (authPersonSelEdit && editingAcc.authorizedPerson) {
            if (![...authPersonSelEdit.options].some(o => o.value === editingAcc.authorizedPerson)) {
                const opt = document.createElement('option');
                opt.value = editingAcc.authorizedPerson;
                opt.textContent = editingAcc.authorizedPerson;
                authPersonSelEdit.appendChild(opt);
            }
            authPersonSelEdit.value = editingAcc.authorizedPerson;
        }

        // Fees
        const f = editingAcc.fees || {};
        const feePairs = [
            [feeItems[0], f.documentationFee],
            [feeItems[1], f.deviceLockFee],
            [feeItems[2], f.autoCollectionFee],
            [feeItems[3], f.financeProcessingFee]
        ];
        feePairs.forEach(([item, val]) => {
            const num = round2(val || 0);
            if (item?.chk) item.chk.checked = num > 0;
            if (item?.amt) item.amt.value = String(num);
        });
        if (feeTreatSel && f.feeTreatment) feeTreatSel.value = f.feeTreatment;
        if (feeModeSel && f.feePaymentMode) feeModeSel.value = f.feePaymentMode;
        if (feeOnlineSel && f.feeOnlineAccount) feeOnlineSel.value = f.feeOnlineAccount;
        if (feeRefInp) feeRefInp.value = f.feeReferenceNo || '';

        // Variable schedule
        if (editingAcc.isVariable && varToggle) {
            isVariableMode = true;
            varToggle.checked = true;
            const existingRows = (state.installments || [])
                .filter(i => i.accountId === editingAcc.id)
                .sort((a, b) => (a.installmentNo || 0) - (b.installmentNo || 0));
            if (existingRows.length > 0) {
                customDueDates = existingRows.map(r => r.dueDate);
                customAmounts = existingRows.map(r => r.totalInstallment);
            }
        }

        // AutoPay
        const ap = editingAcc.autoPay || {};
        if (apEnabledChk) apEnabledChk.checked = Boolean(ap.enabled);
        if (apTypeSel && ap.mandateType) apTypeSel.value = ap.mandateType;
        const apStSel = document.getElementById('fin-autopay-status');
        if (apStSel && ap.status && ap.status !== 'NONE') apStSel.value = ap.status;
        if (apAcctInp) {
            apAcctInp.value = '';
            if (ap.maskedAccountNumber) {
                apAcctInp.placeholder = `${ap.maskedAccountNumber} (Leave blank to keep)`;
            }
        }
        if (apHolderInp) apHolderInp.value = ap.accountHolderName || c.name || '';
        const apIfscInp = document.getElementById('fin-autopay-ifsc');
        if (apIfscInp) apIfscInp.value = ap.bankIfsc || '';
        const apUpiInp = document.getElementById('fin-autopay-upi-id');
        if (apUpiInp) apUpiInp.value = ap.upiId || '';
        const apRefInp = document.getElementById('fin-autopay-ref');
        if (apRefInp) apRefInp.value = ap.mandateRef || '';

        // Locker
        const lk = editingAcc.locker || {};
        if (lockerEnabledChk) lockerEnabledChk.checked = Boolean(lk.enabled);
        if (lockerDevInp) lockerDevInp.value = lk.deviceId || editingProd?.imei || '';
        const lkStSel = document.getElementById('fin-locker-status');
        if (lkStSel && lk.status && lk.status !== 'DISABLED') lkStSel.value = lk.status;

        // Dealer Payout
        const dpObj = editingAcc.dealerPayout || {};
        if (dealerChk) dealerChk.checked = Boolean(dpObj.enabled);
        if (dealerAmtInp) dealerAmtInp.value = dpObj.enabled ? (dpObj.amount ?? '') : '';
        if (dealerModeSel) dealerModeSel.value = dpObj.enabled ? (dpObj.mode || '') : '';
        if (dealerOnlineSel) dealerOnlineSel.value = (dpObj.enabled && dpObj.mode === 'ONLINE') ? (dpObj.onlineAccount || '') : '';
        const dealerRefInp = document.getElementById('fin-dealer-ref');
        if (dealerRefInp) dealerRefInp.value = dpObj.referenceNo || '';
        const dealerNameInp = document.getElementById('fin-dealer-name');
        if (dealerNameInp) dealerNameInp.value = dpObj.dealerName || '';

        // Inline banner if payments already posted
        if (editingAccHasPayments && finBody) {
            const noteBanner = document.createElement('div');
            noteBanner.className = 'xl:col-span-12 p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs font-bold text-amber-400 flex items-center gap-2';
            noteBanner.innerHTML = `<span class="material-symbols-outlined text-base shrink-0">info</span><span>${formatINR(editingAccPaidTotal)} EMI payment(s) already posted on ${esc(editingAcc.accountId)}. Customer, Product, AutoPay, Safe Locker & Dealer Name/Ref can be edited directly; reverse payments first if you need to change Price, Interest Rate, Tenure, or Dealer Payout amount.</span>`;
            finBody.prepend(noteBanner);
        }

        // Decrypt AutoPay account number for admin editing
        if (isAdmin && ap.accountNumberEncrypted && apAcctInp) {
            decryptSensitive(ap.accountNumberEncrypted).then(plainAcct => {
                if (plainAcct && document.contains(apAcctInp) && !apAcctInp.value) {
                    apAcctInp.value = plainAcct;
                }
            }).catch(() => {});
        }
    }

    // Decrypt PAN, Aadhaar & KYC status into Section 1 fields when Admin edits a Customer
    if (c && isAdmin) {
        const panInp = document.getElementById('cust-pan');
        const aadhaarInp = document.getElementById('cust-aadhaar');
        const sigStEl = document.getElementById('cust-sig-status');
        const idStEl = document.getElementById('cust-id-status');
        const addrStEl = document.getElementById('cust-addr-status');
        const addrBackStEl = document.getElementById('cust-addr-back-status');
        const passbookStEl = document.getElementById('cust-passbook-status');
        const showExistingKycDoc = (statusEl, wrapId, previewId, dataUrl, localOverride, label) => {
            if (!statusEl || !document.contains(statusEl) || !dataUrl || localOverride) return;
            statusEl.textContent = `Existing ${label} archived ✓ (choose file to replace)`;
            const wrap = document.getElementById(wrapId);
            const prev = document.getElementById(previewId);
            if (wrap && prev && String(dataUrl).startsWith('data:image/')) {
                prev.src = dataUrl;
                wrap.classList.remove('hidden');
            }
        };
        getCustomerKycDecrypted(c.id).then(kyc => {
            if (!kyc) return;
            if (panInp && document.contains(panInp) && !panInp.value && kyc.pan) {
                panInp.value = kyc.pan;
            }
            if (aadhaarInp && document.contains(aadhaarInp) && !aadhaarInp.value && kyc.aadhaar) {
                aadhaarInp.value = kyc.aadhaar;
            }
            if (!signatureBase64 && kyc.signatureData) signatureBase64 = kyc.signatureData;
            showExistingKycDoc(sigStEl, 'cust-sig-preview-wrap', 'cust-sig-preview', kyc.signatureData || c?.signatureData, '', 'Borrower Signature');
            showExistingKycDoc(idStEl, 'cust-id-preview-wrap', 'cust-id-preview', kyc.idDocData, idDocBase64, 'PAN Card');
            showExistingKycDoc(addrStEl, 'cust-addr-preview-wrap', 'cust-addr-preview', kyc.addressDocData, addressDocBase64, 'Aadhaar Front');
            showExistingKycDoc(addrBackStEl, 'cust-addr-back-preview-wrap', 'cust-addr-back-preview', kyc.addressDocBackData, addressDocBackBase64, 'Aadhaar Back');
            showExistingKycDoc(passbookStEl, 'cust-passbook-preview-wrap', 'cust-passbook-preview', kyc.passbookDocData, passbookDocBase64, 'Bank Passbook');
        }).catch(err => console.warn('[KYC Auto-Fill]', err));
    }

    syncSectionVisibility();
    if (prdMode === 'EXISTING') syncPriceFromProduct();

    // ---------- Auto-Save Draft Engine (survives page refresh in New Entry mode) ----------
    const DRAFT_STORAGE_KEY = 'bizperform_emi_new_finance_draft_v1';
    let isRestoringDraft = false;
    let draftSaveTimer = null;
    const fmtDraftTime = (ts) => {
        try { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
        catch { return ''; }
    };
    const showDraftBanner = (_msg, visible = true) => {
        const clrBtn = document.getElementById('emi-clear-draft-btn');
        if (clrBtn) {
            clrBtn.classList.toggle('hidden', !visible);
            clrBtn.classList.toggle('inline-flex', visible);
        }
        const subBtn = document.getElementById('unified-submit-btn');
        if (subBtn && !c) {
            subBtn.classList.toggle('col-span-2', !visible);
            subBtn.classList.toggle('sm:col-span-1', !visible);
        }
    };
    const clearNewFinanceDraft = () => {
        try { localStorage.removeItem(DRAFT_STORAGE_KEY); } catch {}
        showDraftBanner('', false);
    };
    const collectDraftSnapshot = (includeMedia = true) => {
        const form = document.getElementById('emi-unified-form');
        const fields = {};
        if (form) {
            form.querySelectorAll('input[id], select[id], textarea[id]').forEach((el) => {
                if (!el.id || el.type === 'file' || el.id === 'prd-search-inp') return;
                fields[el.id] = el.type === 'checkbox' ? { chk: Boolean(el.checked) } : { val: String(el.value ?? '') };
            });
        }
        return {
            v: 1,
            savedAt: Date.now(),
            custMode,
            prdMode,
            includeProductEnabled,
            createFinanceEnabled,
            isVariableMode,
            dpTouched,
            dealerAmtTouched,
            apHolderTouched,
            lockerDevTouched,
            customDueDates,
            customAmounts,
            collectedUpfrontFeeInfo,
            fields,
            media: includeMedia ? {
                photoBase64,
                signatureBase64,
                idDocBase64,
                addressDocBase64,
                addressDocBackBase64,
                passbookDocBase64,
                partyPhotos: { ...partyPhotos }
            } : null
        };
    };
    const saveNewFinanceDraft = (isManual = false) => {
        if (c || isRestoringDraft) return;
        const form = document.getElementById('emi-unified-form');
        if (!form || !document.contains(form)) return;
        let savedTextOnly = false;
        try {
            localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(collectDraftSnapshot(true)));
        } catch {
            try {
                localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(collectDraftSnapshot(false)));
                savedTextOnly = true;
            } catch {
                return;
            }
        }
        const tStr = fmtDraftTime(Date.now());
        showDraftBanner(
            savedTextOnly
                ? `Text Draft Auto-Saved (${tStr} · Images too large for browser draft)`
                : `Draft Auto-Saved ✓ (${tStr} · Refresh karne par data safe rahega)`,
            true
        );
        if (isManual) {
            Swal.fire({
                toast: true,
                position: 'top-end',
                icon: 'success',
                title: savedTextOnly ? 'Text Draft Saved (re-attach large files later)' : 'Draft Saved! Refresh karne par bhi safe rahega.',
                timer: 2200,
                showConfirmButton: false
            });
        }
    };
    const scheduleDraftSave = () => {
        if (c || isRestoringDraft) return;
        clearTimeout(draftSaveTimer);
        draftSaveTimer = setTimeout(() => saveNewFinanceDraft(false), 250);
    };
    const restoreNewFinanceDraft = () => {
        if (c || ctx.preselectCustomerId || ctx.preselectProductId) return;
        let raw = '';
        try { raw = localStorage.getItem(DRAFT_STORAGE_KEY) || ''; } catch {}
        if (!raw) return;
        let draft = null;
        try { draft = JSON.parse(raw); } catch { return; }
        if (!draft || !draft.fields) return;

        isRestoringDraft = true;
        try {
            if (draft.custMode === 'NEW' || draft.custMode === 'EXISTING') custMode = draft.custMode;
            if (draft.prdMode === 'NEW' || draft.prdMode === 'EXISTING') prdMode = draft.prdMode;
            if (typeof draft.includeProductEnabled === 'boolean') includeProductEnabled = draft.includeProductEnabled;
            if (typeof draft.createFinanceEnabled === 'boolean') createFinanceEnabled = draft.createFinanceEnabled;
            if (typeof draft.isVariableMode === 'boolean') isVariableMode = draft.isVariableMode;
            if (typeof draft.dpTouched === 'boolean') dpTouched = draft.dpTouched;
            if (typeof draft.dealerAmtTouched === 'boolean') dealerAmtTouched = draft.dealerAmtTouched;
            if (typeof draft.apHolderTouched === 'boolean') apHolderTouched = draft.apHolderTouched;
            if (typeof draft.lockerDevTouched === 'boolean') lockerDevTouched = draft.lockerDevTouched;
            if (Array.isArray(draft.customDueDates)) customDueDates = draft.customDueDates;
            if (Array.isArray(draft.customAmounts)) customAmounts = draft.customAmounts;
            if (draft.collectedUpfrontFeeInfo && typeof draft.collectedUpfrontFeeInfo === 'object') {
                collectedUpfrontFeeInfo = draft.collectedUpfrontFeeInfo;
            }
            if (prdEnableChk) prdEnableChk.checked = includeProductEnabled;
            if (finEnableChk) finEnableChk.checked = createFinanceEnabled;
            if (varToggle) varToggle.checked = isVariableMode;

            Object.entries(draft.fields).forEach(([id, entry]) => {
                const el = document.getElementById(id);
                if (!el || !entry) return;
                if (el.type === 'checkbox') el.checked = Boolean(entry.chk);
                else if (typeof entry.val === 'string') el.value = entry.val;
            });
            if (draft.fields['cust-state']?.val && custStateSel) {
                custStateSel.value = draft.fields['cust-state'].val;
                populateDistrictDropdown(custStateSel.value, draft.fields['cust-city']?.val || '');
            }

            const m = draft.media || {};
            const setMediaPreview = (dataUrl, wrapId, imgId, statusId, label, cb) => {
                if (!dataUrl) return;
                cb(dataUrl);
                const wrap = document.getElementById(wrapId);
                const img = document.getElementById(imgId);
                const st = statusId ? document.getElementById(statusId) : null;
                if (st) st.textContent = `${label} restored from draft ✓`;
                if (wrap && img && String(dataUrl).startsWith('data:image/')) {
                    img.src = dataUrl;
                    wrap.classList.remove('hidden');
                }
            };
            setMediaPreview(m.photoBase64, 'cust-photo-preview-wrap', 'cust-photo-preview', '', 'Customer Photo', (v) => { photoBase64 = v; });
            setMediaPreview(m.signatureBase64, 'cust-sig-preview-wrap', 'cust-sig-preview', 'cust-sig-status', 'Borrower Signature', (v) => { signatureBase64 = v; });
            setMediaPreview(m.idDocBase64, 'cust-id-preview-wrap', 'cust-id-preview', 'cust-id-status', 'PAN Card', (v) => { idDocBase64 = v; });
            setMediaPreview(m.addressDocBase64, 'cust-addr-preview-wrap', 'cust-addr-preview', 'cust-addr-status', 'Aadhaar Front', (v) => { addressDocBase64 = v; });
            setMediaPreview(m.addressDocBackBase64, 'cust-addr-back-preview-wrap', 'cust-addr-back-preview', 'cust-addr-back-status', 'Aadhaar Back', (v) => { addressDocBackBase64 = v; });
            setMediaPreview(m.passbookDocBase64, 'cust-passbook-preview-wrap', 'cust-passbook-preview', 'cust-passbook-status', 'Bank Passbook', (v) => { passbookDocBase64 = v; });
            if (m.partyPhotos && typeof m.partyPhotos === 'object') {
                Object.entries(m.partyPhotos).forEach(([prefix, dataUrl]) => {
                    if (!dataUrl) return;
                    partyPhotos[prefix] = dataUrl;
                    const wrap = document.getElementById(`${prefix}-photo-wrap`);
                    const prev = document.getElementById(`${prefix}-photo-preview`);
                    if (prev) prev.src = dataUrl;
                    if (wrap) { wrap.classList.remove('hidden'); wrap.classList.add('block'); }
                });
            }

            syncSectionVisibility();
            ['fin-dp', 'fin-dealer-pay-amt', 'fin-autopay-holder', 'fin-locker-device-id'].forEach((id) => {
                const entry = draft.fields[id];
                const el = document.getElementById(id);
                if (el && entry && typeof entry.val === 'string' && entry.val !== '') {
                    el.value = entry.val;
                }
            });
            refreshPreview(false);
            const tStr = draft.savedAt ? fmtDraftTime(draft.savedAt) : '';
            showDraftBanner(`Draft Restored ✓${tStr ? ` (Saved ${tStr})` : ''} — Adha bhara form yahin se continue karein.`, true);
        } finally {
            isRestoringDraft = false;
        }
    };

    if (!c) {
        restoreNewFinanceDraft();
        const unifiedFormEl = document.getElementById('emi-unified-form');
        unifiedFormEl?.addEventListener('input', scheduleDraftSave);
        unifiedFormEl?.addEventListener('change', () => setTimeout(() => saveNewFinanceDraft(false), 120));
        [custModeNewBtn, custModeExistBtn, prdModeNewBtn, prdModeExistBtn].forEach(b => {
            b?.addEventListener('click', () => setTimeout(() => saveNewFinanceDraft(false), 60));
        });
        document.querySelectorAll('button[data-party-photo-clear]').forEach(btn => {
            btn.addEventListener('click', () => setTimeout(() => saveNewFinanceDraft(false), 60));
        });
        document.getElementById('unified-save-draft-btn')?.addEventListener('click', () => saveNewFinanceDraft(true));
        document.getElementById('emi-clear-draft-btn')?.addEventListener('click', async () => {
            const conf = await Swal.fire({
                icon: 'warning',
                title: 'Clear Saved Draft?',
                text: 'Adhe bhare hue form ka draft hata kar naya blank form khulega.',
                showCancelButton: true,
                confirmButtonText: 'Yes, Clear Draft',
                cancelButtonText: 'Keep Draft'
            });
            if (!conf.isConfirmed) return;
            clearNewFinanceDraft();
            renderAddCustomerView(container, ctx);
        });
        const onPageHideDraft = () => {
            if (!document.getElementById('emi-unified-form')) {
                window.removeEventListener('pagehide', onPageHideDraft);
                return;
            }
            saveNewFinanceDraft(false);
        };
        window.addEventListener('pagehide', onPageHideDraft);
    }

    if (ctx.focusSection === 'product') {
        document.getElementById('sec-product-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (ctx.focusSection === 'finance') {
        document.getElementById('sec-finance-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // ---------- Unified Submit Flow (Pre-validate all -> Atomic sequential save -> Navigate) ----------
    document.getElementById('emi-unified-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (isUnifiedSubmitting) return;
        const btn = document.getElementById('unified-submit-btn');
        const btnProg = document.getElementById('unified-submit-progress');
        const btnIcon = document.getElementById('unified-submit-icon');
        const btnLabel = document.getElementById('unified-submit-label');
        const hintEl = document.getElementById('unified-flow-hint');
        const origLabel = btnLabel ? btnLabel.textContent : 'Approve';
        const origHint = hintEl ? hintEl.textContent : '';
        const setSubmitProgress = (pct, text) => {
            if (btnProg) btnProg.style.width = `${Math.max(0, Math.min(100, pct))}%`;
            if (btnIcon) {
                btnIcon.textContent = pct >= 100 ? 'check_circle' : 'progress_activity';
                btnIcon.classList.toggle('animate-spin', pct < 100);
            }
            if (btnLabel) btnLabel.textContent = `${text} (${pct}%)`;
            if (hintEl) hintEl.textContent = `${text} (${pct}%)`;
        };
        if (btn?.disabled) return;
        isUnifiedSubmitting = true;
        if (btn) btn.disabled = true;
        try {
            // 1. Pre-validate Section 1 (Customer) before writing anything
            let custPayload = null;
            let resolvedCustId = sessionSavedCustomerId || c?.id || null;
            if (custMode === 'EXISTING') {
                resolvedCustId = custExistSel?.value || '';
                if (!resolvedCustId) throw new Error('Please select an existing customer in Section 1.');
            } else {
                const name = document.getElementById('cust-name').value.trim();
                const mobile = document.getElementById('cust-mobile').value.replace(/\D/g, '');
                const address = document.getElementById('cust-address').value.trim();
                const pan = document.getElementById('cust-pan').value.trim().toUpperCase();
                const aadhaar = document.getElementById('cust-aadhaar').value.replace(/\D/g, '');
                if (!name || name.length < 2) throw new Error('Valid customer full name is required.');
                if (!validateMobile(mobile)) throw new Error('Valid 10-digit mobile number starting with 6-9 is required.');
                if (!address) throw new Error('Customer address is required.');
                if (!photoBase64 || !String(photoBase64).startsWith('data:image/')) {
                    throw new Error('Customer Photograph is mandatory. Please upload a photo.');
                }
                const cannotSign = Boolean(document.getElementById('cust-cannot-sign-chk')?.checked);
                const w1Name = document.getElementById('cust-wit1-name')?.value?.trim() || '';
                const w1Mobile = (document.getElementById('cust-wit1-mobile')?.value || '').replace(/\D/g, '');
                const w1Addr = document.getElementById('cust-wit1-addr')?.value?.trim() || '';
                if (cannotSign) {
                    if (!w1Name || w1Name.length < 2) throw new Error('Witness 1 Full Name is required when customer cannot sign.');
                    if (!validateMobile(w1Mobile)) throw new Error('Valid 10-digit Mobile Number for Witness 1 is required.');
                    if (!w1Addr) throw new Error('Witness 1 Full Address is required when customer cannot sign.');
                }
                if (pan && !validatePAN(pan)) throw new Error('Invalid PAN format (expected e.g. ABCDE1234F).');
                if (aadhaar && !validateAadhaar(aadhaar)) throw new Error('Invalid Aadhaar format (must be 12 digits).');
                custPayload = {
                    name,
                    mobile,
                    cannotSign,
                    altMobile: document.getElementById('cust-alt-mobile').value,
                    guardianName: document.getElementById('cust-guardian').value,
                    occupation: document.getElementById('cust-occupation').value,
                    monthlyIncome: document.getElementById('cust-income').value,
                    coBorrower1: {
                        name: document.getElementById('cust-cb1-name')?.value || '',
                        mobile: document.getElementById('cust-cb1-mobile')?.value || '',
                        photoData: partyPhotos['cust-cb1'] || ''
                    },
                    coBorrower2: {
                        name: document.getElementById('cust-cb2-name')?.value || '',
                        mobile: document.getElementById('cust-cb2-mobile')?.value || '',
                        photoData: partyPhotos['cust-cb2'] || ''
                    },
                    guarantor: {
                        name: document.getElementById('cust-guar-name')?.value || '',
                        mobile: document.getElementById('cust-guar-mobile')?.value || '',
                        photoData: partyPhotos['cust-guar'] || ''
                    },
                    witness1: cannotSign ? {
                        name: w1Name,
                        fatherName: document.getElementById('cust-wit1-father')?.value || '',
                        mobile: w1Mobile,
                        pin: document.getElementById('cust-wit1-pin')?.value || '',
                        address: w1Addr,
                        photoData: partyPhotos['cust-wit1'] || ''
                    } : {},
                    witness2: cannotSign ? {
                        name: document.getElementById('cust-wit2-name')?.value || '',
                        fatherName: document.getElementById('cust-wit2-father')?.value || '',
                        mobile: document.getElementById('cust-wit2-mobile')?.value || '',
                        pin: document.getElementById('cust-wit2-pin')?.value || '',
                        address: document.getElementById('cust-wit2-addr')?.value || '',
                        photoData: partyPhotos['cust-wit2'] || ''
                    } : {},
                    address,
                    state: document.getElementById('cust-state')?.value || '',
                    city: document.getElementById('cust-city')?.value || '',
                    pincode: document.getElementById('cust-pincode').value,
                    pan,
                    aadhaar,
                    kycRefId: document.getElementById('cust-kyc-ref').value,
                    photoBase64,
                    existingPhotoData: c?.photoData || '',
                    signatureBase64,
                    existingSignatureData: c?.signatureData || '',
                    existingMaskedPan: c?.maskedPan || '',
                    existingMaskedAadhaar: c?.maskedAadhaar || '',
                    idDocBase64,
                    addressDocBase64,
                    addressDocBackBase64,
                    passbookDocBase64
                };
            }

            // 2. Pre-validate Section 2 (Product)
            let prdPayload = null;
            let resolvedPrdId = sessionSavedProductId || null;
            if (includeProductEnabled) {
                if (prdMode === 'EXISTING') {
                    resolvedPrdId = prdExistSel?.value || '';
                    if (!resolvedPrdId) throw new Error('Please select an available product in Section 4.');
                } else {
                    const category = document.getElementById('prd-category').value;
                    const brand = document.getElementById('prd-brand').value.trim();
                    const model = document.getElementById('prd-model').value.trim();
                    const finProductPrice = createFinanceEnabled ? round2(priceInp.value || 0) : round2(editingProd?.sellingPrice || editingProd?.purchasePrice || 0);
                    if (!brand || !model || !category) throw new Error('Product Category, Brand, and Model are required.');
                    prdPayload = {
                        category,
                        brand,
                        model,
                        purchasePrice: finProductPrice,
                        sellingPrice: finProductPrice,
                        imei: document.getElementById('prd-imei').value.trim(),
                        serialNumber: document.getElementById('prd-serial').value.trim(),
                        invoiceNumber: document.getElementById('prd-invoice').value.trim(),
                        purchaseDate: document.getElementById('prd-date').value,
                        status: editingProd?.status || 'AVAILABLE',
                        linkedAccountId: editingProd?.linkedAccountId || ''
                    };
                }
            }

            // 3. Pre-validate Section 3 (Finance, Fees, AutoPay & Shop Payout) BEFORE any DB writes!
            let financeFees = null;
            let autoPayPayload = null;
            let lockerPayload = null;
            let dealerPayload = null;
            let previewCalc = null;
            const creditProfilePayload = getCreditProfileValues();
            if (creditProfilePayload.cibilScore !== null && (creditProfilePayload.cibilScore < 300 || creditProfilePayload.cibilScore > 900 || isNaN(creditProfilePayload.cibilScore))) {
                throw new Error('CIBIL Score must be between 300 and 900 (or leave blank for NTC).');
            }
            if (createFinanceEnabled) {
                const finPrice = round2(priceInp.value || 0);
                const finDp = round2(dpInp.value || 0);
                financeFees = getFeeValues();
                autoPayPayload = getAutoPayValues();
                lockerPayload = getLockerValues();
                dealerPayload = getDealerPayoutValues();
                if (finPrice <= 0) throw new Error('Finance Product Price must be greater than 0.');
                const dpCheck = validateDownPayment(finPrice, finDp);
                if (!dpCheck.valid) throw new Error(dpCheck.error);
                if (financeFees.feeTreatment === 'UPFRONT' && financeFees.totalFees > 0 && financeFees.feePaymentMode === 'ONLINE' && !EMI_ONLINE_ACCOUNTS.includes(financeFees.feeOnlineAccount)) {
                    throw new Error('Please select a valid Online account (online(parsu), online(dalai), online(shop)) for upfront fees.');
                }
                if (!editingAcc && financeFees.feeTreatment === 'UPFRONT' && financeFees.totalFees > 0 && !collectedUpfrontFeeInfo?.upfrontFeeTxnId) {
                    throw new Error(`Please collect ${formatINR(financeFees.totalFees)} Upfront Fees using the "Collect Fees" button in Section 5 before proceeding.`);
                }
                if (autoPayPayload.enabled) {
                    const hasExistingApAcct = Boolean(editingAcc?.autoPay?.accountNumberEncrypted || editingAcc?.autoPay?.maskedAccountNumber);
                    if (!autoPayPayload.accountHolderName.trim()) throw new Error('Account Holder Name is required when AutoPay is enabled.');
                    if (autoPayPayload.accountNumber.replace(/\s+/g, '').length < 4 && !(editingAcc && hasExistingApAcct && !autoPayPayload.accountNumber.trim())) {
                        throw new Error('Valid Bank Account Number is required when AutoPay is enabled.');
                    }
                }
                if (dealerPayload.enabled) {
                    if (!dealerPayload.amount || dealerPayload.amount <= 0) {
                        throw new Error('Please enter Finance Payout Amount for Shop / Dealer Payout (or uncheck Shop / Dealer Payout).');
                    }
                    if (!['CASH', 'ONLINE'].includes(dealerPayload.mode)) {
                        throw new Error('Please select Paid To Shop Via (Cash or Online) for Shop / Dealer Payout.');
                    }
                    if (dealerPayload.mode === 'ONLINE' && !EMI_ONLINE_ACCOUNTS.includes(dealerPayload.onlineAccount)) {
                        throw new Error('Please select a valid Online account (online(parsu), online(dalai), online(shop)) for Shop/Dealer payout.');
                    }
                }
                const calcPrincipal = financeFees.feeTreatment === 'FINANCE'
                    ? round2(finPrice - finDp + financeFees.totalFees)
                    : round2(finPrice - finDp);
                previewCalc = calculateEmiSchedule({
                    productPrice: finPrice,
                    downPayment: finDp,
                    financePrincipal: calcPrincipal,
                    interestType: intTypeSel.value,
                    rateMode: rateModeSel.value,
                    interestRate: rateInp.value,
                    tenure: tenureInp.value,
                    frequency: freqSel.value,
                    startDate: startInp.value,
                    firstDueDate: firstDueInp.value,
                    customDueDay: dueDayInp.value || null,
                    ...(isVariableMode ? { customDueDates, customAmounts } : {})
                });
            }

            // 3b. Confirmation Modal before writing anything to database
            const isDark = document.documentElement.classList.contains('dark');
            const selectedCustObj = custMode === 'EXISTING' ? state.customers.find(x => x.id === resolvedCustId) : custPayload;
            const selectedPrdObj = includeProductEnabled ? (prdMode === 'EXISTING' ? state.products.find(x => x.id === resolvedPrdId) : prdPayload) : null;
            const confBrand = (selectedPrdObj?.brand || '').trim();
            const confModel = (selectedPrdObj?.model || '').trim();
            const cleanPrdLabel = selectedPrdObj
                ? (confBrand && confModel && confModel.toLowerCase().startsWith(confBrand.toLowerCase()) ? confModel : `${confBrand} ${confModel}`.trim())
                : 'No Product Linked';
            const confCustName = selectedCustObj?.name || 'Customer';
            const confCustMob = selectedCustObj?.mobile || '';
            const confCustPic = selectedCustObj?.photoData || '';
            const confCustInit = confCustName.trim()[0]?.toUpperCase() || 'C';
            const confCustTag = c ? 'Edit Record' : (custMode === 'NEW' ? 'New + KYC' : 'Existing');
            const dealerChannel = dealerPayload?.enabled
                ? (dealerPayload.mode === 'ONLINE' ? dealerPayload.onlineAccount : 'Daily Cash')
                : 'Not Disbursed';
            const evaluatedRisk = evaluateCurrentFormRisk();
            const riskSummaryObj = {
                score: evaluatedRisk.score,
                level: evaluatedRisk.level,
                label: evaluatedRisk.label,
                foirPercent: evaluatedRisk.foirPercent,
                totalMonthlyEmi: evaluatedRisk.totalMonthlyEmi,
                totalActiveLoans: evaluatedRisk.totalActiveLoans,
                reasons: evaluatedRisk.factors.slice(0, 6).map(f => `${f.delta >= 0 ? `+${f.delta}` : f.delta} ${f.label}`),
                evaluatedAt: new Date().toISOString()
            };
            if (custPayload) {
                custPayload.creditProfile = creditProfilePayload;
                custPayload.riskAssessment = riskSummaryObj;
            }
            const confRiskColor = evaluatedRisk.level === 'HIGH' ? 'text-rose-500 bg-rose-500/15 border-rose-500/30' : (evaluatedRisk.level === 'MEDIUM' ? 'text-amber-500 bg-amber-500/15 border-amber-500/30' : 'text-emerald-500 bg-emerald-500/15 border-emerald-500/30');

            const confSave = await Swal.fire({
                width: 540,
                background: isDark ? '#0f172a' : '#ffffff',
                color: isDark ? '#f8fafc' : '#0f172a',
                buttonsStyling: false,
                customClass: {
                    popup: '!p-4 sm:!p-5 rounded-2xl border border-emerald-500/30 shadow-2xl',
                    htmlContainer: '!m-0 !p-0 !text-left',
                    actions: 'grid grid-cols-2 sm:flex sm:justify-end gap-2 w-full !mt-3 !pt-0',
                    cancelButton: 'w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black tracking-wide border border-slate-300 dark:border-white/10 transition-all cursor-pointer focus:outline-none order-1',
                    confirmButton: 'w-full sm:w-auto px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-xs font-black tracking-wide shadow-lg shadow-emerald-600/25 transition-all cursor-pointer focus:outline-none order-2'
                },
                html: `
                    <div class="text-left space-y-2.5">
                        <!-- Compact Top Title Strip -->
                        <div class="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-white/10">
                            <div class="flex items-center gap-2 min-w-0">
                                <span class="size-8 rounded-xl bg-emerald-500/15 text-emerald-500 border border-emerald-500/30 flex items-center justify-center shrink-0">
                                    <span class="material-symbols-outlined text-lg">task_alt</span>
                                </span>
                                <div class="min-w-0">
                                    <h3 class="text-sm sm:text-base font-black tracking-tight text-slate-900 dark:text-white truncate">
                                        ${editingAcc ? 'Confirm Finance Update' : (createFinanceEnabled ? 'Confirm Finance Creation' : 'Confirm Save')}
                                    </h3>
                                    <p class="text-[10.5px] font-medium text-slate-400 truncate">Verify customer, product &amp; Phase 1 approval summary</p>
                                </div>
                            </div>
                            <span class="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-emerald-500/15 text-emerald-500 border border-emerald-500/30 shrink-0">${esc(confCustTag)}</span>
                        </div>

                        <!-- Unified Customer + Product Profile Strip -->
                        <div class="p-2.5 rounded-xl bg-gradient-to-r from-emerald-500/8 via-slate-100/80 to-blue-500/8 dark:from-emerald-500/12 dark:via-slate-800/80 dark:to-blue-500/12 border border-slate-200 dark:border-white/10 flex items-center gap-3">
                            ${confCustPic
                                ? `<img src="${esc(confCustPic)}" class="size-11 rounded-xl object-cover border-2 border-emerald-500/45 shrink-0">`
                                : `<div class="size-11 rounded-xl bg-emerald-500/20 text-emerald-500 border-2 border-emerald-500/40 flex items-center justify-center font-black text-base shrink-0">${esc(confCustInit)}</div>`}
                            <div class="min-w-0 flex-1 space-y-0.5">
                                <div class="flex items-center gap-1.5 flex-wrap">
                                    <span class="text-xs sm:text-sm font-black text-slate-900 dark:text-white truncate">${esc(confCustName)}</span>
                                    ${confCustMob ? `<span class="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-900/80 text-[10px] font-mono font-bold text-slate-600 dark:text-slate-300">Ph: ${esc(confCustMob)}</span>` : ''}
                                </div>
                                <div class="flex items-center gap-1.5 text-[11px] font-bold text-blue-500 truncate">
                                    <span class="material-symbols-outlined text-xs shrink-0">smartphone</span>
                                    <span class="truncate">${esc(cleanPrdLabel)}</span>
                                </div>
                            </div>
                            <span class="px-2.5 py-1 rounded-xl border text-[10px] font-black uppercase tracking-wide shrink-0 ${confRiskColor}">${esc(evaluatedRisk.label)} · ${evaluatedRisk.score}/100</span>
                        </div>
                        ${evaluatedRisk.level === 'HIGH' ? `
                            <div class="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-500 text-[11px] font-bold flex items-start gap-2">
                                <span class="material-symbols-outlined text-base shrink-0 mt-0.5">gpp_maybe</span>
                                <div>
                                    <div class="font-black">High Risk Alert (${evaluatedRisk.score}/100${evaluatedRisk.foirPercent !== null ? ` · FOIR ${evaluatedRisk.foirPercent}%` : ''})</div>
                                    <div class="text-[10px] opacity-90">${evaluatedRisk.factors.filter(f => f.delta > 0).slice(0, 3).map(f => esc(f.label)).join(' · ')}</div>
                                </div>
                            </div>
                        ` : ''}

                        ${previewCalc ? `
                            <!-- Structured 3-Metric Strip -->
                            <div class="grid grid-cols-3 gap-1.5">
                                <div class="p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10 min-w-0">
                                    <span class="block text-[9px] font-black uppercase text-slate-400">Price</span>
                                    <span class="block text-xs sm:text-sm font-mono font-black text-slate-900 dark:text-white truncate mt-0.5">${formatINR(previewCalc.productPrice)}</span>
                                    <span class="block text-[9.5px] font-semibold text-emerald-500 truncate">DP: ${formatINR(previewCalc.downPayment)}</span>
                                </div>
                                <div class="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/25 min-w-0">
                                    <span class="block text-[9px] font-black uppercase text-blue-500">Principal</span>
                                    <span class="block text-xs sm:text-sm font-mono font-black text-blue-500 truncate mt-0.5">${formatINR(dealerPayload?.enabled ? dealerPayload.amount : previewCalc.financePrincipal)}</span>
                                    <span class="block text-[9.5px] text-slate-400 truncate">${esc(dealerChannel)}</span>
                                </div>
                                <div class="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 min-w-0">
                                    <span class="block text-[9px] font-black uppercase text-amber-500">EMI Plan</span>
                                    <span class="block text-xs sm:text-sm font-mono font-black text-amber-500 truncate mt-0.5">${formatINR(previewCalc.installmentAmount)}×${previewCalc.tenure}</span>
                                    <span class="block text-[9.5px] text-slate-400 truncate">Int: ${formatINR(previewCalc.totalInterest)}</span>
                                </div>
                            </div>

                            <!-- Structured Summary Ledger Box -->
                            <div class="rounded-xl bg-slate-100/80 dark:bg-slate-800/60 border border-emerald-500/25 divide-y divide-slate-200 dark:divide-white/10 text-[11px]">
                                <div class="px-3 py-2 flex items-center justify-between gap-2">
                                    <span class="font-bold text-slate-600 dark:text-slate-300">Total Payable (${previewCalc.tenure} EMIs)</span>
                                    <span class="font-mono font-black text-emerald-500 text-xs sm:text-sm">${formatINR(previewCalc.totalPayable)}</span>
                                </div>
                                ${financeFees?.feeTreatment === 'UPFRONT' && financeFees?.totalFees > 0 ? `
                                    <div class="px-3 py-1.5 flex items-center justify-between gap-2">
                                        <span class="font-semibold text-cyan-500">Upfront Processing Fee (${esc(financeFees.feePaymentMode === 'ONLINE' ? financeFees.feeOnlineAccount : 'Daily Cash')}) · ${financeFees.upfrontFeeCollected ? 'Collected in Daily Txn ✓' : 'Pending'}</span>
                                        <span class="font-mono font-black text-cyan-400">+${formatINR(financeFees.totalFees)}</span>
                                    </div>
                                ` : ''}
                                <div class="px-3 py-2 flex items-start gap-2 bg-emerald-500/8 text-emerald-600 dark:text-emerald-400">
                                    <span class="material-symbols-outlined text-sm shrink-0 mt-0.5">verified_user</span>
                                    <span class="text-[10.5px] font-semibold leading-snug">
                                        ${editingAcc
                                            ? `Updates ${esc(editingAcc.accountId)} (${esc(dealerChannel)}) &amp; syncs Mobile Finance Pending.`
                                            : (dealerPayload?.enabled && dealerPayload.amount > 0
                                                ? `<b>Phase 1:</b> Approves Loan &amp; creates A4 Agreements. Debits ${formatINR(dealerPayload.amount)} (${esc(dealerChannel)}) in <b>Phase 2</b> after Fully Signed.`
                                                : '<b>Phase 1:</b> Marks Loan APPROVED &amp; creates A4 Agreements. Disburses in <b>Phase 2</b> after Fully Signed.')}
                                    </span>
                                </div>
                            </div>
                        ` : ''}
                    </div>
                `,
                showCancelButton: true,
                confirmButtonText: editingAcc ? 'Confirm & Update All' : (createFinanceEnabled ? 'Confirm & Create Finance' : 'Confirm & Save'),
                cancelButtonText: 'Cancel'
            });
            if (!confSave.isConfirmed) return;

            setSubmitProgress(15, 'Preparing transaction');

            // 4. Persist Customer -> Product -> Finance cleanly
            let savedCust = null;
            if (custMode === 'NEW' && !sessionSavedCustomerId) {
                setSubmitProgress(35, 'Saving Customer & Encrypting KYC');
                await new Promise(r => setTimeout(r, 16));
                savedCust = await saveCustomerWithKyc(custPayload, c?.id || null);
                resolvedCustId = savedCust.id;
                sessionSavedCustomerId = resolvedCustId;
            }

            let savedPrd = null;
            if (includeProductEnabled && prdMode === 'NEW' && !sessionSavedProductId) {
                setSubmitProgress(55, 'Saving Product Details');
                savedPrd = await saveProduct(prdPayload, editingProd?.id || null);
                resolvedPrdId = savedPrd.id;
                sessionSavedProductId = resolvedPrdId;
            }

            let createdAcc = sessionCreatedAccount;
            let generatedAgr = sessionGeneratedAgreement;
            let agrGenError = null;
            if (createFinanceEnabled) {
                if (!createdAcc) {
                    const selectedAuthPerson = document.getElementById('fin-authorized-person')?.value || partner1Label;
                    const finPayload = {
                        customerId: resolvedCustId,
                        productId: resolvedPrdId,
                        productPrice: priceInp.value,
                        downPayment: dpInp.value,
                        financePrincipal: prinInp.value,
                        authorizedPerson: selectedAuthPerson,
                        fees: financeFees,
                        autoPay: autoPayPayload,
                        locker: lockerPayload,
                        dealerPayout: dealerPayload,
                        creditProfile: creditProfilePayload,
                        riskAssessment: riskSummaryObj,
                        interestType: intTypeSel.value,
                        rateMode: rateModeSel.value,
                        interestRate: rateInp.value,
                        tenure: tenureInp.value,
                        frequency: freqSel.value,
                        startDate: startInp.value,
                        firstDueDate: firstDueInp.value,
                        customDueDay: dueDayInp.value || null,
                        ...(isVariableMode ? { customDueDates, customAmounts } : {})
                    };
                    if (editingAcc) {
                        setSubmitProgress(72, 'Updating Finance Account & Schedule');
                        createdAcc = await updateFinanceAccount(editingAcc.id, finPayload);
                    } else {
                        setSubmitProgress(72, 'Creating Finance Account & Schedule');
                        createdAcc = await createFinanceAccount(finPayload);
                    }
                    sessionCreatedAccount = createdAcc;
                }
                ctx.selectedAccountId = createdAcc.id;
                if (!editingAcc && !generatedAgr) {
                    try {
                        setSubmitProgress(88, 'Generating A4 PDF Agreements');
                        await new Promise(r => setTimeout(r, 16));
                        generatedAgr = await generateAndSaveAgreementForAccount(createdAcc.id, {
                            kycDocs: {
                                idDocData: custPayload?.idDocBase64 || custPayload?.existingIdDocData || '',
                                addressDocData: custPayload?.addressDocBase64 || custPayload?.existingAddressDocData || '',
                                addressDocBackData: custPayload?.addressDocBackBase64 || custPayload?.existingAddressDocBackData || '',
                                passbookDocData: custPayload?.passbookDocBase64 || custPayload?.existingPassbookDocData || '',
                                customerSignatureData: custPayload?.signatureBase64 || custPayload?.existingSignatureData || ''
                            }
                        });
                        sessionGeneratedAgreement = generatedAgr;
                        ctx.selectedAgreementId = generatedAgr.agreement.id;
                    } catch (gErr) {
                        console.error('[Agreement Auto-Gen]', gErr);
                        agrGenError = gErr.message;
                    }
                }
            }

            const wasEditingFinance = Boolean(editingAcc);
            if (!c) clearNewFinanceDraft();
            ctx.editingCustomer = null;
            ctx.editingAccountId = null;
            ctx.preselectCustomerId = null;
            ctx.preselectProductId = null;
            ctx.focusSection = null;
            setSubmitProgress(96, 'Refreshing balances & view');
            await reloadAll();
            setSubmitProgress(100, 'Completed');

            if (createdAcc) {
                if (wasEditingFinance) {
                    const isDarkUpd = document.documentElement.classList.contains('dark');
                    await Swal.fire({
                        icon: 'success',
                        title: 'Customer, Product & Finance Updated!',
                        text: `${createdAcc.accountId} (${createdAcc.scheduleCount} EMIs) updated cleanly.`,
                        background: isDarkUpd ? '#0f172a' : '#ffffff',
                        color: isDarkUpd ? '#f8fafc' : '#0f172a',
                        timer: 1800,
                        showConfirmButton: false
                    });
                    navigate('schedule');
                } else if (generatedAgr) {
                    const agrNo = generatedAgr.agreement.agreementNumber;
                    const waApp = createdAcc.approvedWhatsappStatus;
                    const waBadgeHtml = waApp?.sent
                        ? `<div class="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-bold text-emerald-600 dark:text-emerald-400"><span class="material-symbols-outlined text-base shrink-0">mark_chat_read</span><span>Phase 1 Loan Approved WhatsApp sent to ${esc(waApp.destination || '')}</span></div>`
                        : (waApp?.error && !waApp?.skipped
                            ? `<div class="flex items-center gap-2 px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/25 text-[11px] font-semibold text-rose-500"><span class="material-symbols-outlined text-base shrink-0">sms_failed</span><span>Loan Approved WhatsApp not sent: ${esc(waApp.error)}</span></div>`
                            : `<div class="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800/70 border border-slate-200 dark:border-white/10 text-[11px] font-semibold text-slate-500"><span class="material-symbols-outlined text-base shrink-0">chat</span><span>Loan Approved WhatsApp skipped (configure Loan Approved Campaign in EMI Settings).</span></div>`);
                    const isDark = document.documentElement.classList.contains('dark');
                    const res = await Swal.fire({
                        icon: 'success',
                        title: '<span class="text-lg sm:text-xl font-black tracking-tight">Phase 1: Loan Approved &amp; Agreement Ready!</span>',
                        width: 580,
                        background: isDark ? '#0f172a' : '#ffffff',
                        color: isDark ? '#f8fafc' : '#0f172a',
                        buttonsStyling: false,
                        customClass: {
                            popup: 'rounded-2xl border border-blue-500/25 shadow-2xl',
                            actions: 'flex flex-wrap justify-center gap-3 w-full pt-2',
                            confirmButton: 'px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black tracking-wide shadow-lg shadow-blue-600/25 transition-all cursor-pointer focus:outline-none',
                            cancelButton: 'px-5 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black tracking-wide border border-slate-300 dark:border-white/10 transition-all cursor-pointer focus:outline-none'
                        },
                        html: `
                            <div class="text-left space-y-3 mt-1">
                                <div class="grid grid-cols-2 gap-2.5">
                                    <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10">
                                        <span class="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">Loan Approved</span>
                                        <span class="block text-sm font-black text-slate-900 dark:text-white mt-0.5">${esc(createdAcc.accountId)} <span class="text-xs font-bold text-amber-500">(${createdAcc.scheduleCount} EMIs)</span></span>
                                    </div>
                                    <div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10">
                                        <span class="block text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">Agreement Number</span>
                                        <span class="block text-sm font-mono font-black text-blue-600 dark:text-blue-400 mt-0.5">${esc(agrNo)}</span>
                                    </div>
                                </div>

                                ${waBadgeHtml}

                                <div class="flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] font-semibold text-amber-500">
                                    <span class="material-symbols-outlined text-base shrink-0">draw</span>
                                    <span><b>Phase 2 Next:</b> Print &amp; get Customer Signatures, then upload Signed Copy in <b>EMI Agreements → Sign / Status</b> to <b>Disburse Loan</b> &amp; send Disbursement WhatsApp.</span>
                                </div>

                                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                                    <div class="p-3 rounded-xl bg-emerald-500/5 border border-emerald-500/25 space-y-2">
                                        <div class="text-[10px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                                            <span class="material-symbols-outlined text-sm">description</span>
                                            Office Copy PDF
                                        </div>
                                        <div class="grid grid-cols-2 gap-2">
                                            <button type="button" id="sw-dl-office" class="flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all cursor-pointer">
                                                <span class="material-symbols-outlined text-sm">download</span>
                                                Download
                                            </button>
                                            <button type="button" id="sw-prn-office" class="flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-800 dark:text-white text-xs font-bold transition-all cursor-pointer">
                                                <span class="material-symbols-outlined text-sm">print</span>
                                                Print
                                            </button>
                                        </div>
                                    </div>

                                    <div class="p-3 rounded-xl bg-blue-500/5 border border-blue-500/25 space-y-2">
                                        <div class="text-[10px] font-black uppercase tracking-wider text-blue-600 dark:text-blue-400 flex items-center gap-1.5">
                                            <span class="material-symbols-outlined text-sm">badge</span>
                                            Customer Copy PDF
                                        </div>
                                        <div class="grid grid-cols-2 gap-2">
                                            <button type="button" id="sw-dl-cust" class="flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-all cursor-pointer">
                                                <span class="material-symbols-outlined text-sm">download</span>
                                                Download
                                            </button>
                                            <button type="button" id="sw-prn-cust" class="flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-all cursor-pointer">
                                                <span class="material-symbols-outlined text-sm">print</span>
                                                Print
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        `,
                        showCancelButton: true,
                        confirmButtonText: 'Open EMI Agreements',
                        cancelButtonText: 'View EMI Schedule',
                        didOpen: () => {
                            document.getElementById('sw-dl-office').onclick = () => triggerDataUriDownload(generatedAgr.officePdf.dataUri, generatedAgr.officePdf.filename);
                            document.getElementById('sw-dl-cust').onclick = () => triggerDataUriDownload(generatedAgr.customerPdf.dataUri, generatedAgr.customerPdf.filename);
                            document.getElementById('sw-prn-office').onclick = () => printPdfDataUri(generatedAgr.officePdf.dataUri);
                            document.getElementById('sw-prn-cust').onclick = () => printPdfDataUri(generatedAgr.customerPdf.dataUri);
                        }
                    });
                    navigate(res.isConfirmed ? 'agreements' : 'schedule');
                } else {
                    await Swal.fire({
                        icon: 'warning',
                        title: 'Finance Account Created',
                        text: `${createdAcc.accountId} saved cleanly, but auto-agreement failed (${agrGenError}). You can generate it from EMI Schedule or EMI Agreements.`
                    });
                    navigate('schedule');
                }
            } else {
                Swal.fire({
                    icon: 'success',
                    title: c ? 'Customer Updated!' : 'Saved Successfully!',
                    text: `${savedCust?.customerId || ''} ${savedPrd ? `· ${savedPrd.productId}` : ''} saved.`,
                    timer: 1600,
                    showConfirmButton: false
                });
                navigate('customers');
            }
        } catch (err) {
            Swal.fire('Validation / Save Error', err.message, 'error');
        } finally {
            isUnifiedSubmitting = false;
            if (btn) btn.disabled = false;
            if (btnProg) btnProg.style.width = '0%';
            if (btnIcon) {
                btnIcon.textContent = 'check_circle';
                btnIcon.classList.remove('animate-spin');
            }
            if (btnLabel) btnLabel.textContent = origLabel;
            if (hintEl) hintEl.textContent = origHint;
        }
    });
}

// ==================== 3. ALL CUSTOMERS ====================
export function renderAllCustomersView(container, ctx) {
    const { state, navigate } = ctx;
    const isAdmin = getCurrentUserContext().isAdmin;

    const accByCustomer = new Map();
    state.accounts.forEach(a => {
        if (!accByCustomer.has(a.customerId)) accByCustomer.set(a.customerId, []);
        accByCustomer.get(a.customerId).push(a);
    });

    container.innerHTML = `
        <div class="p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/15 shadow-sm space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h2 class="text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
                        <span class="material-symbols-outlined text-blue-500">groups</span>
                        All EMI Customers (${state.customers.length})
                    </h2>
                    <p class="text-xs text-slate-500 dark:text-slate-400">PAN & Aadhaar remain masked until decrypted by Admin.</p>
                </div>
                <div class="flex items-center gap-2">
                    <input id="cust-search-inp" type="search" placeholder="Search name, ID, mobile..." class="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold w-56">
                    <button onclick="window.emiNavigate('add-customer')" class="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black cursor-pointer">+ Add Customer</button>
                </div>
            </div>

            <div class="overflow-x-auto">
                <table class="w-full text-left border-collapse text-xs">
                    <thead>
                        <tr class="border-b border-slate-200 dark:border-white/10 text-[10px] uppercase tracking-wider text-slate-500 whitespace-nowrap">
                            <th class="py-2.5 px-3 w-12 text-center">#</th>
                            <th class="py-2.5 px-3">Customer</th>
                            <th class="py-2.5 px-3">Mobile & City</th>
                            <th class="py-2.5 px-3">Masked KYC</th>
                            <th class="py-2.5 px-3 text-center">Finance Accounts</th>
                            <th class="py-2.5 px-3 text-right">Finance Amount</th>
                            <th class="py-2.5 px-3 text-right">Actions</th>
                        </tr>
                    </thead>
                    <tbody id="emi-cust-tbody" class="divide-y divide-slate-100 dark:divide-white/5"></tbody>
                </table>
            </div>
        </div>
    `;

    const drawRows = (filterText = '') => {
        const tbody = document.getElementById('emi-cust-tbody');
        const q = filterText.trim().toLowerCase();
        const rows = state.customers.filter(c =>
            !q ||
            (c.name || '').toLowerCase().includes(q) ||
            (c.customerId || '').toLowerCase().includes(q) ||
            (c.mobile || '').includes(q)
        );
        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" class="py-10 text-center text-slate-400 font-bold">No customers found.</td></tr>`;
            return;
        }
        tbody.innerHTML = rows.map((c, idx) => {
            const custAccs = accByCustomer.get(c.id) || [];
            const activeCnt = custAccs.filter(a => a.status === 'ACTIVE').length;
            const totalFinanceAmt = round2(custAccs.reduce((s, a) => s + Number(a.dealerPayout?.enabled ? (a.dealerPayout.amount || 0) : (a.financePrincipal || 0)), 0));
            const totalPendingAmt = round2(custAccs.filter(a => a.status === 'ACTIVE').reduce((s, a) => {
                const base = Number(a.dealerPayout?.enabled ? (a.dealerPayout.amount || 0) : (a.basePrincipal || a.financePrincipal || 0));
                return s + Math.max(0, round2(base - Number(a.paidPrincipal || 0)));
            }, 0));
            return `
                <tr class="hover:bg-blue-500/5 transition-colors">
                    <td class="py-3 px-3 text-center font-mono font-bold text-slate-400 whitespace-nowrap">${idx + 1}</td>
                    <td class="py-3 px-3 whitespace-nowrap">
                        <div class="flex items-center gap-2.5">
                            ${c.photoData
                                ? `<img src="${esc(c.photoData)}" class="size-9 rounded-xl object-cover border border-blue-500/20 shrink-0">`
                                : `<div class="size-9 rounded-xl bg-blue-600/15 text-blue-500 font-black flex items-center justify-center shrink-0">${esc((c.name || '?').slice(0, 1).toUpperCase())}</div>`}
                            <div>
                                <div class="flex items-center gap-1.5">
                                    <span class="font-black text-slate-900 dark:text-white leading-tight">${esc(c.name)}</span>
                                    ${(() => {
                                        const rObj = custAccs[0]?.riskAssessment || c.riskAssessment;
                                        if (!rObj || rObj.score === undefined) return '';
                                        const rCls = rObj.level === 'HIGH' ? 'bg-rose-500/15 text-rose-500 border-rose-500/30' : (rObj.level === 'MEDIUM' ? 'bg-amber-500/15 text-amber-500 border-amber-500/30' : 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30');
                                        return `<span class="px-1.5 py-0.5 rounded border text-[9px] font-black uppercase ${rCls}">${esc(rObj.level || 'LOW')} ${rObj.score}</span>`;
                                    })()}
                                </div>
                                <div class="text-[10px] font-mono text-blue-500 font-bold leading-tight mt-0.5">${esc(c.customerId)}</div>
                            </div>
                        </div>
                    </td>
                    <td class="py-3 px-3 whitespace-nowrap">
                        <div class="font-bold text-slate-700 dark:text-slate-200 leading-tight">${esc(c.mobile)}</div>
                        <div class="text-[10px] text-slate-500 leading-tight mt-0.5">${esc(c.city || c.address || '-')}</div>
                    </td>
                    <td class="py-3 px-3 font-mono text-[11px] whitespace-nowrap">
                        <div class="leading-tight">PAN: <span class="font-bold">${esc(c.maskedPan || 'N/A')}</span></div>
                        <div class="leading-tight mt-0.5">UID: <span class="font-bold">${esc(c.maskedAadhaar || 'N/A')}</span></div>
                    </td>
                    <td class="py-3 px-3 text-center whitespace-nowrap">
                        <button data-cust-accounts="${esc(c.id)}" class="px-3 h-[28px] inline-flex items-center justify-center rounded-[4px] bg-slate-100 dark:bg-slate-800 hover:bg-blue-500/15 text-xs font-black cursor-pointer">
                            ${custAccs.length} Loan(s) · ${activeCnt} Active
                        </button>
                    </td>
                    <td class="py-3 px-3 text-right font-mono whitespace-nowrap">
                        ${custAccs.length > 0 ? `
                            <div class="font-black text-amber-500 leading-tight">${formatINR(totalFinanceAmt)}</div>
                            <div class="text-[10px] font-bold leading-tight mt-0.5 ${totalPendingAmt > 0.01 ? 'text-rose-400' : 'text-emerald-500'}">
                                ${totalPendingAmt > 0.01 ? `Pending: ${formatINR(totalPendingAmt)}` : 'Settled ✓'}
                            </div>
                        ` : `<span class="text-slate-400 font-bold">₹0.00</span>`}
                    </td>
                    <td class="py-3 px-3 text-right whitespace-nowrap">
                        <div class="inline-grid ${isAdmin ? 'grid-cols-2 xl:grid-cols-4 min-w-[182px] xl:min-w-0' : 'grid-cols-1'} gap-1.5">
                            <button data-new-fin="${esc(c.id)}" class="w-[88px] h-[28px] inline-flex items-center justify-center rounded-[4px] bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition-colors cursor-pointer">+ Finance</button>
                            ${isAdmin ? `<button data-kyc-view="${esc(c.id)}" class="w-[88px] h-[28px] inline-flex items-center justify-center rounded-[4px] bg-blue-600/15 text-blue-500 hover:bg-blue-600 hover:text-white text-[11px] font-bold transition-colors cursor-pointer">Decrypt KYC</button>` : ''}
                            ${isAdmin ? `<button data-cust-edit="${esc(c.id)}" class="w-[88px] h-[28px] inline-flex items-center justify-center rounded-[4px] bg-amber-500/15 text-amber-500 hover:bg-amber-500 hover:text-white text-[11px] font-bold transition-colors cursor-pointer">Edit</button>` : ''}
                            ${isAdmin ? `<button data-cust-del="${esc(c.id)}" class="w-[88px] h-[28px] inline-flex items-center justify-center rounded-[4px] bg-rose-500/15 text-rose-500 hover:bg-rose-600 hover:text-white text-[11px] font-bold transition-colors cursor-pointer">Delete</button>` : ''}
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        tbody.querySelectorAll('[data-new-fin]').forEach(b => {
            b.onclick = () => {
                ctx.preselectCustomerId = b.dataset.newFin;
                ctx.focusSection = 'product';
                navigate('add-customer');
            };
        });
        tbody.querySelectorAll('[data-cust-edit]').forEach(b => {
            b.onclick = () => {
                ctx.editingCustomer = state.customers.find(x => x.id === b.dataset.custEdit) || null;
                ctx.editingAccountId = null;
                ctx.focusSection = null;
                navigate('add-customer');
            };
        });
        tbody.querySelectorAll('[data-kyc-view]').forEach(b => {
            b.onclick = async () => {
                try {
                    const kyc = await getCustomerKycDecrypted(b.dataset.kycView);
                    const cust = state.customers.find(x => x.id === b.dataset.kycView);
                    const isDark = document.documentElement.classList.contains('dark');
                    const panText = kyc?.pan || 'Not Provided';
                    const aadhaarRaw = String(kyc?.aadhaar || '').replace(/\D/g, '');
                    const aadhaarText = aadhaarRaw.length === 12
                        ? `${aadhaarRaw.slice(0, 4)} ${aadhaarRaw.slice(4, 8)} ${aadhaarRaw.slice(8, 12)}`
                        : (kyc?.aadhaar || 'Not Provided');
                    const initials = (cust?.name || 'C').trim()[0].toUpperCase();
                    Swal.fire({
                        width: 560,
                        background: isDark ? '#0f172a' : '#ffffff',
                        color: isDark ? '#f8fafc' : '#0f172a',
                        buttonsStyling: false,
                        customClass: {
                            popup: '!p-4 sm:!p-5 rounded-2xl border border-blue-500/30 shadow-2xl',
                            htmlContainer: '!m-0 !p-0 !text-left',
                            actions: 'flex justify-end sm:justify-center w-full !mt-3 !pt-0',
                            confirmButton: 'w-full sm:w-auto px-6 py-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-xs font-black tracking-wide shadow-lg shadow-blue-600/25 transition-all cursor-pointer focus:outline-none'
                        },
                        html: `
                            <div class="text-left space-y-3">
                                <!-- Structured Header -->
                                <div class="flex items-center gap-3 pb-3 border-b border-slate-200 dark:border-white/10">
                                    ${cust?.photoData
                                        ? `<img src="${esc(cust.photoData)}" class="size-12 rounded-xl object-cover border-2 border-blue-500/40 shrink-0">`
                                        : `<div class="size-12 rounded-xl bg-blue-500/15 text-blue-500 border border-blue-500/30 flex items-center justify-center font-black text-lg shrink-0">${esc(initials)}</div>`}
                                    <div class="flex-1 min-w-0">
                                        <div class="flex items-center justify-between gap-2">
                                            <h3 class="text-base sm:text-lg font-black tracking-tight text-slate-900 dark:text-white truncate">${esc(cust?.name || 'Customer')}</h3>
                                            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] sm:text-[10px] font-black uppercase bg-emerald-500/15 text-emerald-500 border border-emerald-500/30 shrink-0 whitespace-nowrap">
                                                <span class="material-symbols-outlined text-[11px]">verified_user</span>
                                                AES-GCM Unlocked
                                            </span>
                                        </div>
                                        <p class="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 mt-0.5 truncate">${cust?.mobile ? `Ph: ${esc(cust.mobile)} · ` : ''}${esc(cust?.city || cust?.address || 'Verified Customer')}</p>
                                    </div>
                                </div>

                                <!-- Structured 2x2 Info Grid -->
                                <div class="grid grid-cols-2 gap-2">
                                    <div class="p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10 flex flex-col justify-between min-w-0">
                                        <span class="block text-[9px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">Customer ID</span>
                                        <span class="block text-xs sm:text-sm font-mono font-black text-blue-600 dark:text-blue-400 mt-1 truncate">${esc(cust?.customerId || '-')}</span>
                                    </div>
                                    <div class="p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10 flex flex-col justify-between min-w-0">
                                        <span class="block text-[9px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">KYC Vault Ref</span>
                                        <span class="block text-[11px] sm:text-xs font-mono font-bold text-slate-900 dark:text-white mt-1 truncate" title="${esc(kyc?.kycRefCode || '-')}">${esc(kyc?.kycRefCode || '-')}</span>
                                    </div>
                                    <div class="p-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/25 flex flex-col justify-between min-w-0">
                                        <div class="flex items-center justify-between gap-1">
                                            <span class="text-[9px] font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400 truncate">Decrypted PAN</span>
                                            <span class="material-symbols-outlined text-sm text-indigo-500 shrink-0">badge</span>
                                        </div>
                                        <span class="block text-xs sm:text-sm font-mono font-black tracking-wide text-slate-900 dark:text-white mt-1 truncate">${esc(panText)}</span>
                                    </div>
                                    <div class="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex flex-col justify-between min-w-0">
                                        <div class="flex items-center justify-between gap-1">
                                            <span class="text-[9px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400 truncate">Decrypted Aadhaar</span>
                                            <span class="material-symbols-outlined text-sm text-emerald-500 shrink-0">fingerprint</span>
                                        </div>
                                        <span class="block text-xs sm:text-sm font-mono font-black tracking-wide text-slate-900 dark:text-white mt-1 truncate">${esc(aadhaarText)}</span>
                                    </div>
                                </div>

                                ${(() => {
                                    const vaultDocs = [
                                        { title: 'PAN Card (ID Proof)', icon: 'credit_card', iconCls: 'text-indigo-500', btnCls: 'bg-indigo-600', data: kyc?.idDocData, file: 'pan-card.pdf' },
                                        { title: 'Aadhaar — Front', icon: 'badge', iconCls: 'text-emerald-500', btnCls: 'bg-emerald-600', data: kyc?.addressDocData, file: 'aadhaar-front.pdf' },
                                        { title: 'Aadhaar — Back', icon: 'home_pin', iconCls: 'text-teal-500', btnCls: 'bg-teal-600', data: kyc?.addressDocBackData, file: 'aadhaar-back.pdf' }
                                    ].filter(d => Boolean(d.data));
                                    if (!vaultDocs.length) {
                                        return `
                                            <div class="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-white/10 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                                <span class="material-symbols-outlined text-sm shrink-0">lock</span>
                                                <span>PAN &amp; Aadhaar are encrypted in Firestore vault and decrypted in-memory only for Admin viewing.</span>
                                            </div>`;
                                    }
                                    const gridCols = vaultDocs.length >= 3 ? 'sm:grid-cols-3' : (vaultDocs.length === 2 ? 'sm:grid-cols-2' : '');
                                    return `
                                        <div class="grid grid-cols-1 ${gridCols} gap-2">
                                            ${vaultDocs.map(d => `
                                                <div class="p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/70 border border-slate-200 dark:border-white/10 space-y-2">
                                                    <div class="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                                                        <span class="material-symbols-outlined text-sm ${d.iconCls} shrink-0">${d.icon}</span>
                                                        <span class="truncate">${d.title}</span>
                                                    </div>
                                                    ${d.data.startsWith('data:image')
                                                        ? `<img src="${d.data}" class="w-full h-36 object-contain rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-950 p-1">`
                                                        : `<a href="${d.data}" download="${d.file}" class="inline-flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-lg ${d.btnCls} text-white text-xs font-bold"><span class="material-symbols-outlined text-sm">download</span>Download PDF</a>`}
                                                </div>
                                            `).join('')}
                                        </div>`;
                                })()}
                            </div>
                        `,
                        confirmButtonText: 'Close Vault'
                    });
                } catch (err) {
                    Swal.fire('KYC Decrypt Error', err.message, 'error');
                }
            };
        });
        tbody.querySelectorAll('[data-cust-accounts]').forEach(b => {
            b.onclick = () => {
                const cust = state.customers.find(x => x.id === b.dataset.custAccounts);
                const list = accByCustomer.get(b.dataset.custAccounts) || [];
                const isDarkAcc = document.documentElement.classList.contains('dark');
                const accInitials = (cust?.name || 'C').trim()[0].toUpperCase();
                Swal.fire({
                    width: 560,
                    background: isDarkAcc ? '#0f172a' : '#ffffff',
                    color: isDarkAcc ? '#f8fafc' : '#0f172a',
                    buttonsStyling: false,
                    confirmButtonText: 'Close',
                    customClass: {
                        popup: '!p-4 sm:!p-5 rounded-2xl border border-blue-500/25 shadow-2xl',
                        htmlContainer: '!m-0 !p-0 !text-left',
                        actions: 'flex justify-end w-full !mt-3 !pt-0',
                        confirmButton: 'px-5 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black tracking-wide border border-slate-300 dark:border-white/10 transition-all cursor-pointer focus:outline-none'
                    },
                    html: `
                        <div class="text-left space-y-3">
                            <!-- Customer Profile Header with Photo -->
                            <div class="p-3 rounded-xl bg-gradient-to-r from-blue-600/12 via-indigo-500/10 to-emerald-500/10 border border-blue-500/25 flex items-center gap-3">
                                <div class="relative shrink-0">
                                    ${cust?.photoData
                                        ? `<img src="${esc(cust.photoData)}" class="size-14 rounded-2xl object-cover border-2 border-blue-500/50 shadow-md">`
                                        : `<div class="size-14 rounded-2xl bg-blue-500/20 text-blue-500 border-2 border-blue-500/40 flex items-center justify-center font-black text-xl shadow-inner">${esc(accInitials)}</div>`}
                                    <span class="absolute -bottom-1 -right-1 size-5 rounded-full bg-blue-600 text-white flex items-center justify-center border-2 border-white dark:border-slate-900">
                                        <span class="material-symbols-outlined text-[11px]">account_balance_wallet</span>
                                    </span>
                                </div>
                                <div class="min-w-0 flex-1">
                                    <div class="flex items-center justify-between gap-2">
                                        <h3 class="text-sm sm:text-base font-black text-slate-900 dark:text-white truncate">${esc(cust?.name || 'Customer')}</h3>
                                        <span class="px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-500 border border-blue-500/30 text-[10px] font-black shrink-0">${list.length} ${list.length === 1 ? 'Account' : 'Accounts'}</span>
                                    </div>
                                    <div class="flex items-center gap-2 flex-wrap mt-0.5 text-[11px]">
                                        ${cust?.customerId ? `<span class="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-blue-500 font-mono font-black text-[10px]">${esc(cust.customerId)}</span>` : ''}
                                        ${cust?.mobile ? `<span class="font-semibold text-slate-500 dark:text-slate-400">Ph: ${esc(cust.mobile)}</span>` : ''}
                                        ${(cust?.city || cust?.address) ? `<span class="text-slate-400 truncate">· ${esc(cust.city || cust.address)}</span>` : ''}
                                    </div>
                                </div>
                            </div>

                            <!-- Finance Accounts List -->
                            <div class="space-y-2.5 max-h-[55vh] overflow-y-auto pr-0.5">
                                ${list.length === 0 ? `
                                    <div class="p-6 rounded-xl bg-slate-100/80 dark:bg-slate-800/50 border border-dashed border-slate-300 dark:border-white/10 text-center text-xs text-slate-400 font-bold">
                                        No finance accounts created yet for this customer.
                                    </div>
                                ` : list.map(a => {
                                    const isApproved = a.status === 'APPROVED' || a.disbursed === false;
                                    const isClosed = a.status === 'CLOSED';
                                    const stBadge = isApproved
                                        ? 'bg-amber-500/15 text-amber-500 border-amber-500/30'
                                        : isClosed
                                            ? 'bg-slate-500/15 text-slate-400 border-slate-500/30'
                                            : 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30';
                                    const stLabel = isApproved ? 'APPROVED · SIGN REQ.' : (a.status || 'ACTIVE');
                                    const prod = (state.products || []).find(p => p.id === a.productId);
                                    const rawBrand = (prod?.brand || '').trim();
                                    const rawModel = (prod?.model || '').trim();
                                    const cleanProduct = prod
                                        ? (rawBrand && rawModel && rawModel.toLowerCase().startsWith(rawBrand.toLowerCase())
                                            ? rawModel
                                            : `${rawBrand} ${rawModel}`.trim())
                                        : (a.productName || 'Product');
                                    const totalEmis = a.tenure || (a.installments || []).length || 0;
                                    const paidEmis = (a.installments || []).filter(i => i.status === 'PAID').length;
                                    return `
                                        <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/75 border border-slate-200 dark:border-white/10 space-y-2.5">
                                            <!-- Top Row: Product Pic Icon + Title + Status -->
                                            <div class="flex items-start justify-between gap-2">
                                                <div class="flex items-center gap-2.5 min-w-0">
                                                    <div class="size-9 rounded-xl bg-indigo-500/15 text-indigo-400 border border-indigo-500/25 flex items-center justify-center shrink-0">
                                                        <span class="material-symbols-outlined text-lg">smartphone</span>
                                                    </div>
                                                    <div class="min-w-0">
                                                        <div class="flex items-center gap-1.5 flex-wrap">
                                                            <span class="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-500 font-mono font-black text-[10px]">${esc(a.accountId)}</span>
                                                            <span class="text-xs sm:text-sm font-black text-slate-900 dark:text-white truncate">${esc(cleanProduct)}</span>
                                                        </div>
                                                        <div class="text-[10px] text-slate-400 font-semibold mt-0.5">
                                                            ${totalEmis ? `${paidEmis}/${totalEmis} EMIs Paid · ` : ''}EMI ${formatINR(a.emiAmount || 0)} (${esc(a.frequency || 'MONTHLY')})
                                                        </div>
                                                    </div>
                                                </div>
                                                <span class="px-2 py-0.5 rounded-full border text-[9.5px] font-black uppercase tracking-wider shrink-0 ${stBadge}">${esc(stLabel)}</span>
                                            </div>

                                            <!-- Structured 3-Metric Row -->
                                            <div class="grid grid-cols-3 gap-1.5">
                                                <div class="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-white/10 min-w-0">
                                                    <span class="block text-[8.5px] font-black uppercase tracking-wider text-slate-400">Principal</span>
                                                    <span class="block text-[11px] sm:text-xs font-mono font-black text-slate-900 dark:text-white truncate">${formatINR(a.financePrincipal || 0)}</span>
                                                </div>
                                                <div class="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-white/10 min-w-0">
                                                    <span class="block text-[8.5px] font-black uppercase tracking-wider text-slate-400">Paid</span>
                                                    <span class="block text-[11px] sm:text-xs font-mono font-black text-emerald-500 truncate">${formatINR(a.paidTotal || 0)}</span>
                                                </div>
                                                <div class="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-white/10 min-w-0">
                                                    <span class="block text-[8.5px] font-black uppercase tracking-wider text-slate-400">Outstanding</span>
                                                    <span class="block text-[11px] sm:text-xs font-mono font-black text-rose-500 truncate">${formatINR(a.outstandingTotal || 0)}</span>
                                                </div>
                                            </div>

                                            <!-- Action Buttons Row -->
                                            <div class="flex flex-wrap items-center justify-end gap-1.5 pt-1 border-t border-slate-200 dark:border-white/10">
                                                <button type="button" onclick="Swal.close(); window.emiOpenSchedule('${esc(a.id)}')" class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold transition-colors cursor-pointer">
                                                    <span class="material-symbols-outlined text-sm">calendar_month</span>Schedule
                                                </button>
                                                ${isApproved ? `
                                                    <button type="button" data-popup-sign-acc="${esc(a.id)}" class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-bold transition-colors cursor-pointer">
                                                        <span class="material-symbols-outlined text-sm">draw</span>Sign &amp; Disburse
                                                    </button>
                                                ` : (!isClosed ? `
                                                    <button type="button" data-popup-collect-acc="${esc(a.id)}" class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition-colors cursor-pointer">
                                                        <span class="material-symbols-outlined text-sm">payments</span>Collect
                                                    </button>
                                                ` : '')}
                                                ${isAdmin ? `
                                                    <button type="button" data-popup-del-acc="${esc(a.id)}" class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold transition-colors cursor-pointer">
                                                        <span class="material-symbols-outlined text-sm">delete</span>Delete
                                                    </button>
                                                ` : ''}
                                            </div>
                                        </div>
                                    `;
                                }).join('')}
                            </div>
                        </div>
                    `,
                    didOpen: () => {
                        document.querySelectorAll('[data-popup-sign-acc]').forEach(sBtn => {
                            sBtn.onclick = () => {
                                Swal.close();
                                if (typeof window.emiOpenAgreement === 'function') {
                                    window.emiOpenAgreement(sBtn.dataset.popupSignAcc);
                                } else {
                                    navigate('agreements');
                                }
                            };
                        });
                        document.querySelectorAll('[data-popup-collect-acc]').forEach(cBtn => {
                            cBtn.onclick = () => {
                                Swal.close();
                                if (typeof window.emiQuickCollect === 'function') {
                                    window.emiQuickCollect(cBtn.dataset.popupCollectAcc);
                                } else {
                                    window.emiOpenSchedule(cBtn.dataset.popupCollectAcc);
                                }
                            };
                        });
                        document.querySelectorAll('[data-popup-del-acc]').forEach(delBtn => {
                            delBtn.onclick = async () => {
                                const accId = delBtn.dataset.popupDelAcc;
                                const acc = list.find(x => x.id === accId);
                                const conf = await Swal.fire({
                                    icon: 'warning',
                                    title: `Delete Finance Account ${acc?.accountId || ''}?`,
                                    text: 'Removes loan schedule, payments, receipts, agreements AND linked Daily Txn + Cash/Online entries.',
                                    showCancelButton: true,
                                    confirmButtonColor: '#e11d48',
                                    confirmButtonText: 'Yes, Delete Loan & Daily Txns'
                                });
                                if (!conf.isConfirmed) return;
                                try {
                                    await adminDeleteFinanceAccount(accId, 'Admin trial cleanup', { deleteLinkedProduct: false });
                                    await ctx.reloadAll();
                                    Swal.fire({ icon: 'success', title: 'Finance Account Deleted', timer: 1400, showConfirmButton: false });
                                    renderAllCustomersView(container, ctx);
                                } catch (err) {
                                    Swal.fire('Delete Failed', err.message, 'error');
                                }
                            };
                        });
                    }
                });
            };
        });
        tbody.querySelectorAll('[data-cust-del]').forEach(b => {
            b.onclick = async () => {
                const cust = state.customers.find(x => x.id === b.dataset.custDel);
                if (!cust) return;
                const custAccs = accByCustomer.get(cust.id) || [];
                const isDarkDel = document.documentElement.classList.contains('dark');
                const delInitials = (cust.name || 'C').trim()[0].toUpperCase();
                const { value: formVals } = await Swal.fire({
                    width: 480,
                    background: isDarkDel ? '#0f172a' : '#ffffff',
                    color: isDarkDel ? '#f8fafc' : '#0f172a',
                    buttonsStyling: false,
                    customClass: {
                        popup: '!p-4 sm:!p-5 rounded-2xl border border-rose-500/35 shadow-2xl',
                        htmlContainer: '!m-0 !p-0 !text-left',
                        actions: 'grid grid-cols-2 sm:flex sm:justify-end gap-2 w-full !mt-3 !pt-0',
                        cancelButton: 'w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black tracking-wide border border-slate-300 dark:border-white/10 transition-all cursor-pointer focus:outline-none order-1',
                        confirmButton: 'w-full sm:w-auto px-4 py-2.5 rounded-xl bg-gradient-to-r from-rose-600 to-red-600 hover:from-rose-700 hover:to-red-700 text-white text-xs font-black tracking-wide shadow-lg shadow-rose-600/25 transition-all cursor-pointer focus:outline-none order-2'
                    },
                    html: `
                        <div class="text-left space-y-2.5">
                            <!-- Top Danger Header -->
                            <div class="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-white/10">
                                <div class="flex items-center gap-2">
                                    <span class="size-8 rounded-xl bg-rose-500/15 text-rose-500 border border-rose-500/30 flex items-center justify-center shrink-0">
                                        <span class="material-symbols-outlined text-lg">delete_forever</span>
                                    </span>
                                    <h3 class="text-sm sm:text-base font-black tracking-tight text-slate-900 dark:text-white">Delete Customer?</h3>
                                </div>
                                <span class="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-rose-500/15 text-rose-500 border border-rose-500/30 shrink-0">Irreversible</span>
                            </div>

                            <!-- Customer Profile Card with Photo -->
                            <div class="p-3 rounded-xl bg-gradient-to-r from-rose-500/10 via-slate-100/80 to-indigo-500/10 dark:from-rose-500/15 dark:via-slate-800/80 dark:to-indigo-500/10 border border-rose-500/25 flex items-center gap-3">
                                <div class="relative shrink-0">
                                    ${cust.photoData
                                        ? `<img src="${esc(cust.photoData)}" class="size-14 rounded-2xl object-cover border-2 border-rose-500/50 shadow-md">`
                                        : `<div class="size-14 rounded-2xl bg-rose-500/20 text-rose-500 border-2 border-rose-500/40 flex items-center justify-center font-black text-xl shadow-inner">${esc(delInitials)}</div>`}
                                    <span class="absolute -bottom-1 -right-1 size-5 rounded-full bg-rose-600 text-white flex items-center justify-center border-2 border-white dark:border-slate-900">
                                        <span class="material-symbols-outlined text-[11px]">warning</span>
                                    </span>
                                </div>
                                <div class="min-w-0 flex-1">
                                    <div class="text-sm sm:text-base font-black text-slate-900 dark:text-white truncate">${esc(cust.name)}</div>
                                    <div class="flex items-center gap-1.5 flex-wrap mt-0.5">
                                        <span class="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-500 text-[10px] font-mono font-black">${esc(cust.customerId)}</span>
                                        ${cust.mobile ? `<span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Ph: ${esc(cust.mobile)}</span>` : ''}
                                    </div>
                                    ${(cust.city || cust.address) ? `<div class="text-[10px] text-slate-400 truncate mt-0.5">${esc(cust.city || cust.address)}</div>` : ''}
                                </div>
                            </div>

                            <!-- Impact Summary Grid -->
                            <div class="grid grid-cols-2 gap-2">
                                <div class="p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/75 border border-slate-200 dark:border-white/10">
                                    <span class="block text-[9px] font-black uppercase tracking-wider text-slate-500">Finance Accounts</span>
                                    <span class="block text-sm font-mono font-black text-rose-500 mt-0.5">${custAccs.length} Account(s)</span>
                                    <span class="block text-[10px] text-slate-400 truncate">Schedules &amp; Receipts</span>
                                </div>
                                <div class="p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/75 border border-slate-200 dark:border-white/10">
                                    <span class="block text-[9px] font-black uppercase tracking-wider text-slate-500">Ledger &amp; Vault</span>
                                    <span class="block text-sm font-mono font-black text-amber-500 mt-0.5">KYC + Daily Txns</span>
                                    <span class="block text-[10px] text-slate-400 truncate">Reverts Cash / Online</span>
                                </div>
                            </div>

                            <!-- Linked Product Checkbox -->
                            <label class="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 flex items-center gap-2.5 cursor-pointer select-none">
                                <input id="del-cust-prods" type="checkbox" checked class="size-4 rounded accent-rose-600 shrink-0">
                                <span class="text-[11px] font-bold text-slate-700 dark:text-slate-200 leading-snug">Also delete linked Product(s) created for this customer</span>
                            </label>
                        </div>
                    `,
                    showCancelButton: true,
                    reverseButtons: true,
                    confirmButtonText: 'Delete Customer',
                    cancelButtonText: 'Cancel',
                    preConfirm: () => ({ deleteProducts: Boolean(document.getElementById('del-cust-prods')?.checked) })
                });
                if (!formVals) return;
                try {
                    await adminDeleteCustomer(cust.id, 'Admin customer & trial data deletion', { deleteProducts: formVals.deleteProducts });
                    await ctx.reloadAll();
                    Swal.fire({ icon: 'success', title: 'Customer & Daily Txns Deleted', timer: 1500, showConfirmButton: false });
                    renderAllCustomersView(container, ctx);
                } catch (err) {
                    Swal.fire('Delete Customer Failed', err.message, 'error');
                }
            };
        });
    };

    drawRows();
    document.getElementById('cust-search-inp')?.addEventListener('input', (e) => drawRows(e.target.value));
}

// Backward-compatible route aliases (now unified inside renderAddCustomerView)
export function renderProductsView(container, ctx) {
    ctx.focusSection = 'product';
    return renderAddCustomerView(container, ctx);
}

export function renderCreateFinanceView(container, ctx) {
    ctx.focusSection = 'finance';
    return renderAddCustomerView(container, ctx);
}

// ==================== 6. EMI SCHEDULE & ADJUSTMENTS ====================
export function renderScheduleView(container, ctx) {
    const { state, settings, navigate, reloadAll } = ctx;
    const isAdmin = getCurrentUserContext().isAdmin;
    const today = formatDateISO(new Date());

    if (state.accounts.length === 0) {
        container.innerHTML = `<div class="p-10 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/15 text-center space-y-3"><p class="text-sm font-bold text-slate-400">No Finance Accounts created yet.</p><button onclick="window.emiNavigate('add-customer')" class="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-black cursor-pointer">+ Add Customer & Finance</button></div>`;
        return;
    }

    const selId = ctx.selectedAccountId && state.accounts.some(a => a.id === ctx.selectedAccountId)
        ? ctx.selectedAccountId
        : state.accounts[0].id;
    ctx.selectedAccountId = selId;
    const acc = state.accounts.find(a => a.id === selId);
    const rows = state.installments.filter(i => i.accountId === selId).sort((a, b) => (a.installmentNo || 0) - (b.installmentNo || 0));
    const linkedAgr = (state.agreements || []).find(a => a.accountId === acc.id && a.status !== 'CANCELLED');
    const custPhotoMap = new Map((state.customers || []).map(x => [x.id, x]));
    const cleanPrdName = (raw) => String(raw || '').trim().replace(/^(\S+)\s+\1\b/i, '$1');
    const getAccCustPhoto = (a) => custPhotoMap.get(a.customerId)?.photoData || '';
    const renderSchAvatar = (a, sz = 'size-7') => {
        const pic = getAccCustPhoto(a);
        const init = (a.customerName || 'C').trim()[0]?.toUpperCase() || 'C';
        return pic
            ? `<img src="${esc(pic)}" class="${sz} rounded-lg object-cover border border-blue-500/30 shrink-0">`
            : `<div class="${sz} rounded-lg bg-blue-500/15 text-blue-500 border border-blue-500/25 flex items-center justify-center font-black text-[11px] shrink-0">${esc(init)}</div>`;
    };
    const statusBadgeMeta = (st) => st === 'ACTIVE'
        ? { cls: 'bg-blue-500/15 text-blue-500 border-blue-500/25', lbl: 'ACTIVE' }
        : (st === 'APPROVED'
            ? { cls: 'bg-amber-500/15 text-amber-500 border-amber-500/25', lbl: 'PENDING SIGN' }
            : { cls: 'bg-emerald-500/15 text-emerald-500 border-emerald-500/25', lbl: st || 'CLOSED' });
    const renderPickerOptionsHtml = (filterText = '') => {
        const q = String(filterText || '').trim().toLowerCase();
        const filtered = q
            ? state.accounts.filter(a => `${a.accountId} ${a.customerName} ${a.customerMobile || ''} ${cleanPrdName(a.productName)}`.toLowerCase().includes(q))
            : state.accounts;
        if (filtered.length === 0) {
            return `<div class="py-5 text-center text-[11px] font-bold text-slate-400">No matching loan account found.</div>`;
        }
        return filtered.map(a => {
            const isSel = a.id === selId;
            const st = statusBadgeMeta(a.status);
            const prdTxt = cleanPrdName(a.productName);
            const bal = Number(a.outstandingTotal || 0);
            return `
                <button type="button" data-sch-pick="${esc(a.id)}" class="w-full text-left px-2.5 py-2 rounded-xl flex items-center gap-2.5 transition-all cursor-pointer ${isSel ? 'bg-blue-600/12 border border-blue-500/40' : 'hover:bg-slate-100 dark:hover:bg-slate-800/80 border border-transparent'}">
                    ${renderSchAvatar(a, 'size-8')}
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span class="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-500 text-[9.5px] font-mono font-black shrink-0">${esc(a.accountId)}</span>
                            <span class="text-xs font-black text-slate-900 dark:text-white truncate">${esc(a.customerName)}</span>
                            <span class="ml-auto px-1.5 py-0.5 rounded-full border text-[8.5px] font-black shrink-0 ${st.cls}">${esc(st.lbl)}</span>
                        </div>
                        <div class="flex items-center justify-between gap-2 mt-0.5 text-[10px]">
                            <span class="text-slate-500 dark:text-slate-400 font-semibold truncate">${esc(prdTxt)}${a.customerMobile ? ` · ${esc(a.customerMobile)}` : ''}</span>
                            <span class="font-mono font-black shrink-0 ${bal > 0.01 ? 'text-rose-500' : 'text-emerald-500'}">${bal > 0.01 ? `Bal: ${formatINR(bal)}` : 'Settled ✓'}</span>
                        </div>
                    </div>
                </button>
            `;
        }).join('');
    };

    container.innerHTML = `
        <div class="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/15 shadow-sm space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex flex-wrap items-center gap-2 sm:gap-2.5 w-full lg:w-auto min-w-0">
                    <!-- Structured Searchable Account Dropdown -->
                    <div id="sch-acc-picker" class="relative w-full sm:w-auto sm:min-w-[300px] sm:max-w-[430px] min-w-0">
                        <input type="hidden" id="sch-account-select" value="${esc(selId)}">
                        <button type="button" id="sch-acc-picker-btn" aria-expanded="false" class="w-full rounded-xl border border-slate-200 dark:border-white/15 bg-slate-50 dark:bg-slate-800/90 hover:border-blue-500/40 px-2.5 py-1.5 flex items-center gap-2 text-left transition-all cursor-pointer">
                            ${renderSchAvatar(acc, 'size-7')}
                            <div class="flex-1 min-w-0">
                                <div class="flex items-center gap-1.5 min-w-0">
                                    <span class="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-500 text-[9.5px] font-mono font-black shrink-0">${esc(acc.accountId)}</span>
                                    <span class="text-xs font-black text-slate-900 dark:text-white truncate">${esc(acc.customerName)}</span>
                                </div>
                                <div class="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate leading-tight">${esc(cleanPrdName(acc.productName) || 'Finance Account')}</div>
                            </div>
                            <span id="sch-acc-picker-arrow" class="material-symbols-outlined text-slate-400 text-lg shrink-0 transition-transform">expand_more</span>
                        </button>
                        <div id="sch-acc-picker-menu" class="hidden absolute left-0 top-full mt-1.5 w-full sm:w-[410px] rounded-2xl bg-white dark:bg-slate-900 border border-blue-500/30 shadow-2xl z-50 overflow-hidden">
                            <div class="p-2 border-b border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/60">
                                <div class="relative flex items-center">
                                    <span class="material-symbols-outlined text-slate-400 text-sm absolute left-2.5 pointer-events-none">search</span>
                                    <input id="sch-acc-picker-search" type="search" data-no-autocap="true" placeholder="Search loan #, name, mobile, product..." class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 pl-8 pr-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-blue-500">
                                </div>
                            </div>
                            <div id="sch-acc-picker-list" class="p-1.5 max-h-72 overflow-y-auto space-y-1">${renderPickerOptionsHtml()}</div>
                        </div>
                    </div>
                    <span class="px-2.5 py-1 rounded-lg text-[10px] font-black ${acc.status === 'ACTIVE' ? 'bg-blue-500/15 text-blue-500' : (acc.status === 'APPROVED' ? 'bg-amber-500/15 text-amber-500' : 'bg-emerald-500/15 text-emerald-500')}">${acc.status === 'APPROVED' ? 'APPROVED · PENDING SIGN' : esc(acc.status)}</span>
                    ${linkedAgr
                        ? `<button type="button" onclick="window.emiOpenAgreement('${esc(linkedAgr.id)}')" class="px-2.5 py-1 rounded-lg bg-indigo-500/15 border border-indigo-500/25 text-indigo-400 text-[10px] font-black cursor-pointer hover:bg-indigo-600 hover:text-white">Agreement: ${esc(linkedAgr.agreementNumber)} (${esc(linkedAgr.status)})</button>`
                        : `<button type="button" id="sch-gen-agr-btn" class="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/25 text-emerald-500 text-[10px] font-black cursor-pointer hover:bg-emerald-600 hover:text-white">+ Generate Agreement PDF</button>`}
                </div>
                <div class="flex flex-nowrap items-center gap-1.5 sm:gap-2 w-full sm:w-auto">
                    ${acc.status === 'ACTIVE' ? `
                        <button id="sch-foreclose-btn" class="flex-1 sm:flex-initial px-2 sm:px-3 py-2 rounded-xl bg-amber-500/15 text-amber-500 hover:bg-amber-500 hover:text-white text-[10px] sm:text-xs font-black cursor-pointer whitespace-nowrap text-center"><span class="sm:hidden">Settle Quote</span><span class="hidden sm:inline">Early Settlement Quote</span></button>
                        <button onclick="window.emiQuickCollect('${esc(acc.id)}')" class="flex-1 sm:flex-initial px-2 sm:px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[10px] sm:text-xs font-black cursor-pointer whitespace-nowrap text-center"><span class="sm:hidden">Collect Pay</span><span class="hidden sm:inline">Collect Payment</span></button>
                    ` : ''}
                    ${acc.status === 'APPROVED' && linkedAgr ? `<button type="button" onclick="window.emiOpenAgreement('${esc(linkedAgr.id)}')" class="flex-1 sm:flex-initial px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-[10px] sm:text-xs font-black cursor-pointer whitespace-nowrap text-center">Sign &amp; Disburse Loan</button>` : ''}
                    ${isAdmin ? `<button id="sch-delete-acc-btn" class="flex-1 sm:flex-initial px-2 sm:px-3 py-2 rounded-xl bg-rose-500/15 text-rose-500 hover:bg-rose-600 hover:text-white text-[10px] sm:text-xs font-black cursor-pointer whitespace-nowrap text-center"><span class="sm:hidden">Delete</span><span class="hidden sm:inline">Delete Account</span></button>` : ''}
                </div>
            </div>

            ${acc.status === 'APPROVED' ? `
                <div class="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-500 text-xs font-bold flex items-center justify-between gap-2">
                    <span>Phase 1 Approved — Loan is awaiting Fully Signed Agreement before Cash/Online Disbursement &amp; EMI Collection.</span>
                </div>
            ` : ''}

            <div class="grid grid-cols-3 lg:grid-cols-6 gap-1.5 sm:gap-2 text-xs">
                <div class="px-2 py-1.5 sm:p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-white/5 min-w-0"><div class="text-[8.5px] sm:text-[9.5px] text-slate-500 font-bold truncate">PRINCIPAL</div><div class="font-black font-mono text-xs sm:text-sm truncate">${formatINR(acc.financePrincipal)}</div></div>
                <div class="px-2 py-1.5 sm:p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-white/5 min-w-0"><div class="text-[8.5px] sm:text-[9.5px] text-slate-500 font-bold truncate">INTEREST</div><div class="font-black font-mono text-xs sm:text-sm text-amber-500 truncate">${formatINR(acc.totalInterest)}</div></div>
                <div class="px-2 py-1.5 sm:p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-white/5 min-w-0"><div class="text-[8.5px] sm:text-[9.5px] text-slate-500 font-bold truncate">FEES (${esc(acc.fees?.feeTreatment || 'NONE')})</div><div class="font-black font-mono text-xs sm:text-sm text-cyan-400 truncate">${formatINR(acc.totalFees || 0)}</div></div>
                <div class="px-2 py-1.5 sm:p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-white/5 min-w-0"><div class="text-[8.5px] sm:text-[9.5px] text-slate-500 font-bold truncate">PAYABLE</div><div class="font-black font-mono text-xs sm:text-sm truncate">${formatINR(acc.totalPayable)}</div></div>
                <div class="px-2 py-1.5 sm:p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-white/5 min-w-0"><div class="text-[8.5px] sm:text-[9.5px] text-slate-500 font-bold truncate">PAID</div><div class="font-black font-mono text-xs sm:text-sm text-emerald-500 truncate">${formatINR(acc.paidTotal)}</div></div>
                <div class="px-2 py-1.5 sm:p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-white/5 min-w-0"><div class="text-[8.5px] sm:text-[9.5px] text-slate-500 font-bold truncate">OUTSTANDING</div><div class="font-black font-mono text-xs sm:text-sm text-rose-500 truncate">${formatINR(acc.outstandingTotal)}</div></div>
            </div>

            ${(acc.autoPay?.enabled || acc.locker?.enabled || acc.dealerPayout?.enabled) ? `
                <div class="w-full grid grid-cols-1 ${((acc.autoPay?.enabled ? 1 : 0) + (acc.locker?.enabled ? 1 : 0) + (acc.dealerPayout?.enabled ? 1 : 0)) === 1 ? 'md:grid-cols-1' : (((acc.autoPay?.enabled ? 1 : 0) + (acc.locker?.enabled ? 1 : 0) + (acc.dealerPayout?.enabled ? 1 : 0)) === 2 ? 'md:grid-cols-2' : 'lg:grid-cols-3')} gap-1.5 sm:gap-2 text-xs">
                    ${acc.autoPay?.enabled ? `
                        <div class="w-full px-2.5 py-1.5 rounded-lg bg-indigo-500/10 border border-indigo-500/25 text-indigo-400 flex items-center justify-between gap-2">
                            <div class="flex items-center gap-2 min-w-0">
                                <span class="size-7 rounded-md bg-indigo-500/15 text-indigo-400 flex items-center justify-center shrink-0">
                                    <span class="material-symbols-outlined text-sm">autorenew</span>
                                </span>
                                <div class="min-w-0 leading-tight">
                                    <div class="text-[9px] font-black uppercase tracking-wider text-indigo-300 truncate">${esc(acc.autoPay.mandateType === 'ENACH' ? 'eNACH AutoPay' : 'UPI AutoPay')}</div>
                                    <div class="font-bold text-[11px] text-slate-800 dark:text-slate-100 truncate">${esc(acc.autoPay.accountHolderName)} · ${esc(acc.autoPay.maskedAccountNumber)}${acc.autoPay.upiId ? ` (${esc(acc.autoPay.upiId)})` : ''}</div>
                                </div>
                            </div>
                            <span class="px-1.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 text-[9px] font-black shrink-0">${esc(acc.autoPay.status)}</span>
                        </div>
                    ` : ''}
                    ${acc.locker?.enabled ? `
                        <div class="w-full px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-400 flex items-center justify-between gap-2">
                            <div class="flex items-center gap-2 min-w-0">
                                <span class="size-7 rounded-md bg-amber-500/15 text-amber-400 flex items-center justify-center shrink-0">
                                    <span class="material-symbols-outlined text-sm">phonelink_lock</span>
                                </span>
                                <div class="min-w-0 leading-tight">
                                    <div class="text-[9px] font-black uppercase tracking-wider text-amber-400 truncate">${esc(acc.locker.provider || 'Safe EMI Locker')} · <b>${esc(acc.locker.status)}</b></div>
                                    <div class="font-bold font-mono text-[11px] text-slate-800 dark:text-slate-100 truncate">${acc.locker.deviceId ? `Device ID: ${esc(acc.locker.deviceId)}` : 'Locker Active'}</div>
                                </div>
                            </div>
                            <div class="flex items-center gap-1.5 shrink-0">
                                ${isAdmin ? `<button type="button" id="sch-toggle-lock-btn" class="px-2 py-1 rounded-md bg-amber-500 hover:bg-amber-600 text-white text-[9.5px] font-black cursor-pointer transition-colors">${acc.locker.status === 'LOCKED' ? 'Unlock Device' : 'Lock Device'}</button>` : ''}
                                ${settings.lockerPortalUrl ? `<a href="${esc(settings.lockerPortalUrl)}" target="_blank" rel="noopener" class="underline text-[9.5px] font-bold hover:text-amber-300">Portal</a>` : ''}
                            </div>
                        </div>
                    ` : ''}
                    ${acc.dealerPayout?.enabled ? `
                        <div class="w-full px-2.5 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/25 text-rose-400 flex items-center justify-between gap-2">
                            <div class="flex items-center gap-2 min-w-0">
                                <span class="size-7 rounded-md bg-rose-500/15 text-rose-400 flex items-center justify-center shrink-0">
                                    <span class="material-symbols-outlined text-sm">storefront</span>
                                </span>
                                <div class="min-w-0 leading-tight">
                                    <div class="text-[9px] font-black uppercase tracking-wider text-rose-400 truncate">Shop / Dealer Paid</div>
                                    <div class="font-black font-mono text-[11px] text-slate-800 dark:text-slate-100 truncate">${formatINR(acc.dealerPayout.amount)} via ${esc(acc.dealerPayout.mode === 'ONLINE' ? acc.dealerPayout.onlineAccount : 'Cash')}${acc.dealerPayout.dealerName ? ` (${esc(acc.dealerPayout.dealerName)})` : ''}</div>
                                </div>
                            </div>
                            <span class="px-1.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 text-[9px] font-black uppercase shrink-0">${esc(acc.dealerPayout.mode || 'CASH')}</span>
                        </div>
                    ` : ''}
                </div>
            ` : ''}

            <div class="overflow-x-auto">
                <table class="w-full text-left text-[11px] sm:text-xs border-collapse whitespace-nowrap">
                    <thead>
                        <tr class="border-b border-slate-200 dark:border-white/10 text-[10px] uppercase text-slate-500">
                            <th class="py-1.5 px-2">#</th>
                            <th class="py-1.5 px-2">Due Date</th>
                            <th class="py-1.5 px-2 text-right">Principal</th>
                            <th class="py-1.5 px-2 text-right">Interest</th>
                            <th class="py-1.5 px-2 text-right">Total EMI</th>
                            <th class="py-1.5 px-2 text-right">Paid</th>
                            <th class="py-1.5 px-2 text-right">Remaining</th>
                            <th class="py-1.5 px-2 text-center">Status</th>
                            ${isAdmin && acc.status === 'ACTIVE' ? '<th class="py-1.5 px-2 text-right">Adjust</th>' : ''}
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100 dark:divide-white/5 font-mono">
                        <tr class="bg-blue-500/5 hover:bg-blue-500/10" data-start-row="0">
                            <td class="py-1.5 px-2 font-black text-blue-600 dark:text-blue-400">0</td>
                            <td class="py-1.5 px-2 font-semibold">
                                ${esc(acc.startDate || formatDateISO(new Date()))}
                                <span class="ml-1 px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-500 font-sans text-[9px] font-black uppercase">Start</span>
                            </td>
                            <td class="py-1.5 px-2 text-right text-slate-400">₹0.00</td>
                            <td class="py-1.5 px-2 text-right text-slate-400">₹0.00</td>
                            <td class="py-1.5 px-2 text-right font-bold text-emerald-500">DP: ${formatINR(acc.downPayment || 0)}</td>
                            <td class="py-1.5 px-2 text-right text-emerald-500">${formatINR(acc.downPayment || 0)}</td>
                            <td class="py-1.5 px-2 text-right font-black text-blue-500">${formatINR(acc.financePrincipal || 0)}</td>
                            <td class="py-1.5 px-2 text-center"><span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-blue-500/15 text-blue-500">START / DP</span></td>
                            ${isAdmin && acc.status === 'ACTIVE' ? '<td class="py-1.5 px-2 text-right"></td>' : ''}
                        </tr>
                        ${rows.map(r => {
                            const isLate = Number(r.remainingAmount || 0) > 0.01 && r.dueDate < today;
                            const st = isLate ? 'OVERDUE' : r.status;
                            const badge = st === 'PAID' || st === 'FORECLOSED'
                                ? 'bg-emerald-500/15 text-emerald-500'
                                : st === 'PARTIAL' ? 'bg-amber-500/15 text-amber-500'
                                : st === 'OVERDUE' ? 'bg-rose-500/15 text-rose-500'
                                : 'bg-slate-500/15 text-slate-400';
                            return `
                                <tr class="hover:bg-blue-500/5">
                                    <td class="py-1.5 px-2 font-black">${r.installmentNo}${r.adjusted ? ' <span class="text-[9px] text-amber-500" title="Adjusted">*</span>' : ''}</td>
                                    <td class="py-1.5 px-2">${esc(r.dueDate)}</td>
                                    <td class="py-1.5 px-2 text-right">${formatINR(r.principalComponent)}</td>
                                    <td class="py-1.5 px-2 text-right text-amber-500">${formatINR(r.interestComponent)}</td>
                                    <td class="py-1.5 px-2 text-right font-black">${formatINR(r.totalInstallment)}</td>
                                    <td class="py-1.5 px-2 text-right text-emerald-500">${formatINR(r.paidAmount)}</td>
                                    <td class="py-1.5 px-2 text-right font-black">${formatINR(r.remainingAmount)}</td>
                                    <td class="py-1.5 px-2 text-center"><span class="px-2 py-0.5 rounded-full text-[10px] font-black ${badge}">${esc(st)}</span></td>
                                    ${isAdmin && acc.status === 'ACTIVE' ? `<td class="py-1.5 px-2 text-right"><button data-adj-inst="${esc(r.id)}" class="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-amber-500 hover:text-white text-[10px] font-sans font-bold cursor-pointer">Edit</button></td>` : ''}
                                </tr>
                            `;
                        }).join('')}
                    </tbody>
                </table>
            </div>
        </div>
    `;

    // Structured Searchable Account Picker Events
    const pickerWrap = document.getElementById('sch-acc-picker');
    const pickerBtn = document.getElementById('sch-acc-picker-btn');
    const pickerMenu = document.getElementById('sch-acc-picker-menu');
    const pickerArrow = document.getElementById('sch-acc-picker-arrow');
    const pickerSearch = document.getElementById('sch-acc-picker-search');
    const pickerList = document.getElementById('sch-acc-picker-list');
    const closePicker = () => {
        if (!pickerMenu) return;
        pickerMenu.classList.add('hidden');
        pickerBtn?.setAttribute('aria-expanded', 'false');
        pickerArrow?.classList.remove('rotate-180');
        document.removeEventListener('click', onDocClick);
        document.removeEventListener('keydown', onDocEsc);
    };
    const bindPickerRowClicks = () => {
        pickerList?.querySelectorAll('[data-sch-pick]').forEach(rowBtn => {
            rowBtn.onclick = () => {
                const pickedId = rowBtn.dataset.schPick;
                closePicker();
                if (pickedId && pickedId !== ctx.selectedAccountId) {
                    ctx.selectedAccountId = pickedId;
                    renderScheduleView(container, ctx);
                }
            };
        });
    };
    const onDocClick = (ev) => {
        if (!pickerWrap || !pickerWrap.contains(ev.target)) closePicker();
    };
    const onDocEsc = (ev) => {
        if (ev.key === 'Escape') {
            ev.stopPropagation();
            closePicker();
        }
    };
    pickerBtn?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const isClosed = pickerMenu?.classList.contains('hidden');
        if (isClosed) {
            pickerMenu.classList.remove('hidden');
            pickerBtn.setAttribute('aria-expanded', 'true');
            pickerArrow?.classList.add('rotate-180');
            if (pickerSearch) pickerSearch.value = '';
            if (pickerList) pickerList.innerHTML = renderPickerOptionsHtml('');
            bindPickerRowClicks();
            document.addEventListener('click', onDocClick);
            document.addEventListener('keydown', onDocEsc);
            setTimeout(() => pickerSearch?.focus(), 20);
        } else {
            closePicker();
        }
    });
    pickerSearch?.addEventListener('input', () => {
        if (pickerList) pickerList.innerHTML = renderPickerOptionsHtml(pickerSearch.value);
        bindPickerRowClicks();
    });
    bindPickerRowClicks();

    document.getElementById('sch-toggle-lock-btn')?.addEventListener('click', async () => {
        const nextSt = acc.locker?.status === 'LOCKED' ? 'UNLOCKED' : 'LOCKED';
        try {
            await updateFinanceDeviceLockStatus(acc.id, nextSt, 'Toggled from EMI Schedule');
            await reloadAll();
            Swal.fire({ icon: 'success', title: `Device ${nextSt}`, timer: 1300, showConfirmButton: false });
            renderScheduleView(container, ctx);
        } catch (err) {
            Swal.fire('Locker Error', err.message, 'error');
        }
    });

    document.getElementById('sch-gen-agr-btn')?.addEventListener('click', async () => {
        const b = document.getElementById('sch-gen-agr-btn');
        if (b) b.disabled = true;
        try {
            const res = await generateAndSaveAgreementForAccount(acc.id);
            ctx.selectedAgreementId = res.agreement.id;
            await reloadAll();
            Swal.fire({ icon: 'success', title: 'Agreement Generated!', text: `${res.agreement.agreementNumber} (Office & Customer Copy saved)`, timer: 1600, showConfirmButton: false });
            navigate('agreements');
        } catch (err) {
            Swal.fire('Agreement Error', err.message, 'error');
        } finally {
            if (b) b.disabled = false;
        }
    });

    document.getElementById('sch-foreclose-btn')?.addEventListener('click', async () => {
        const quote = calculateEarlySettlement(acc, rows, {
            foreclosureFeePercent: settings.foreclosureFeePercent || 0,
            includeNextPeriodInterest: true
        });
        const isDark = document.documentElement.classList.contains('dark');
        const settleCust = (state.customers || []).find(x => x.id === acc.customerId);
        const cleanSettlePrd = String(acc.productName || '').trim().replace(/^(\S+)\s+\1\b/i, '$1');
        const settlePic = settleCust?.photoData || '';
        const settleInit = (acc.customerName || 'C').trim()[0]?.toUpperCase() || 'C';
        const res = await Swal.fire({
            width: 500,
            background: isDark ? '#0f172a' : '#ffffff',
            color: isDark ? '#f8fafc' : '#0f172a',
            buttonsStyling: false,
            customClass: {
                popup: '!p-4 sm:!p-5 rounded-2xl border border-amber-500/30 shadow-2xl',
                htmlContainer: '!m-0 !p-0 !text-left',
                actions: 'grid grid-cols-2 sm:flex sm:justify-end gap-2 w-full !mt-3 !pt-0',
                cancelButton: 'w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black tracking-wide border border-slate-300 dark:border-white/10 transition-all cursor-pointer focus:outline-none order-1',
                confirmButton: 'w-full sm:w-auto px-4 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white text-xs font-black tracking-wide shadow-lg shadow-amber-500/25 transition-all cursor-pointer focus:outline-none order-2'
            },
            html: `
                <div class="text-left space-y-2.5">
                    <!-- Compact Header -->
                    <div class="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-white/10">
                        <div class="flex items-center gap-2 min-w-0">
                            <span class="size-8 rounded-xl bg-amber-500/15 text-amber-500 border border-amber-500/30 flex items-center justify-center shrink-0">
                                <span class="material-symbols-outlined text-lg">bolt</span>
                            </span>
                            <div class="min-w-0">
                                <h3 class="text-sm sm:text-base font-black tracking-tight text-slate-900 dark:text-white truncate">Early Settlement Quote</h3>
                                <p class="text-[10px] font-medium text-slate-400 truncate">Pre-closure calculation &amp; interest rebate</p>
                            </div>
                        </div>
                        <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-black bg-blue-500/15 text-blue-500 border border-blue-500/30 shrink-0">${esc(acc.accountId)}</span>
                    </div>

                    <!-- Customer + Product Profile Strip -->
                    <div class="p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10 flex items-center gap-2.5">
                        ${settlePic
                            ? `<img src="${esc(settlePic)}" class="size-9 sm:size-10 rounded-xl object-cover border border-amber-500/40 shrink-0">`
                            : `<div class="size-9 sm:size-10 rounded-xl bg-amber-500/15 text-amber-500 border border-amber-500/30 flex items-center justify-center font-black text-sm shrink-0">${esc(settleInit)}</div>`}
                        <div class="min-w-0 flex-1">
                            <div class="text-xs sm:text-sm font-black text-slate-900 dark:text-white truncate">${esc(acc.customerName || 'Customer')}</div>
                            <div class="text-[10.5px] font-semibold text-blue-500 truncate">${esc(cleanSettlePrd || 'Finance Account')}</div>
                        </div>
                    </div>

                    <!-- Compact 2x2 Breakdown Grid -->
                    <div class="grid grid-cols-2 gap-2">
                        <div class="p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10 min-w-0">
                            <span class="block text-[9px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">Outstanding Principal</span>
                            <span class="block text-sm sm:text-base font-mono font-black text-slate-900 dark:text-white mt-0.5 truncate">${formatINR(quote.outstandingPrincipal)}</span>
                            <span class="block text-[9.5px] text-slate-400 truncate">Remaining principal</span>
                        </div>
                        <div class="p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10 min-w-0">
                            <span class="block text-[9px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">Current Interest</span>
                            <span class="block text-sm sm:text-base font-mono font-black text-amber-600 dark:text-amber-400 mt-0.5 truncate">${formatINR(quote.chargeableInterest)}</span>
                            <span class="block text-[9.5px] text-slate-400 truncate">Accrued installment</span>
                        </div>
                        <div class="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 min-w-0">
                            <div class="flex items-center justify-between gap-1">
                                <span class="text-[9px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400 truncate">Interest Saved</span>
                                <span class="px-1 py-0.5 rounded bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-[8.5px] font-black uppercase shrink-0">Rebate</span>
                            </div>
                            <span class="block text-sm sm:text-base font-mono font-black text-emerald-600 dark:text-emerald-400 mt-0.5 truncate">${formatINR(quote.interestRebate)}</span>
                            <span class="block text-[9.5px] text-emerald-600/80 dark:text-emerald-400/80 truncate">Waived on closure</span>
                        </div>
                        <div class="p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10 min-w-0">
                            <div class="flex items-center justify-between gap-1">
                                <span class="text-[9px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">Foreclosure Fee</span>
                                <span class="px-1 py-0.5 rounded bg-rose-500/15 text-rose-500 text-[8.5px] font-mono font-black shrink-0">${quote.foreclosureFeePercent}%</span>
                            </div>
                            <span class="block text-sm sm:text-base font-mono font-black text-slate-900 dark:text-white mt-0.5 truncate">${formatINR(quote.foreclosureFee)}</span>
                            <span class="block text-[9.5px] text-slate-400 truncate">Pre-closure charge</span>
                        </div>
                    </div>

                    <!-- Net Settlement Payable Strip -->
                    <div class="p-3 rounded-xl bg-gradient-to-r from-blue-600/15 via-indigo-500/10 to-emerald-500/15 border border-blue-500/30 flex items-center justify-between gap-2">
                        <div class="min-w-0">
                            <span class="block text-[9.5px] font-black uppercase tracking-wider text-blue-600 dark:text-blue-400 truncate">Net Settlement Payable</span>
                            <span class="block text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 truncate">Closes all ${quote.unpaidInstallmentsCount} remaining installment(s)</span>
                        </div>
                        <span class="text-lg sm:text-2xl font-mono font-black text-slate-900 dark:text-white tracking-tight shrink-0">${formatINR(quote.settlementPayable)}</span>
                    </div>
                </div>
            `,
            showCancelButton: true,
            reverseButtons: true,
            confirmButtonText: 'Proceed to Collect',
            cancelButtonText: 'Cancel'
        });
        if (res.isConfirmed) {
            ctx.preselectForeclosure = { accountId: acc.id, amount: quote.settlementPayable };
            ctx.selectedAccountId = acc.id;
            navigate('collection');
        }
    });

    document.getElementById('sch-delete-acc-btn')?.addEventListener('click', async () => {
        const { value: formVals } = await Swal.fire({
            icon: 'warning',
            title: `Delete Finance Account ${acc.accountId}?`,
            html: `
                <div class="text-left text-xs space-y-2.5">
                    <p>Deletes <b>${esc(acc.accountId)} (${esc(acc.customerName)})</b>, its EMI schedule, receipts, payments, agreements, and <b>reverts linked Daily Txn + Cash/Online entries</b>.</p>
                    <label class="flex items-center gap-2 font-bold pt-1">
                        <input id="del-acc-prod" type="checkbox" class="rounded text-rose-600">
                        Also delete linked Product (${esc(acc.productName || '-')})
                    </label>
                </div>
            `,
            showCancelButton: true,
            confirmButtonColor: '#e11d48',
            confirmButtonText: 'Delete Finance Account',
            preConfirm: () => ({ deleteLinkedProduct: Boolean(document.getElementById('del-acc-prod')?.checked) })
        });
        if (!formVals) return;
        try {
            await adminDeleteFinanceAccount(acc.id, 'Admin finance account deletion', formVals);
            ctx.selectedAccountId = null;
            await reloadAll();
            Swal.fire({ icon: 'success', title: 'Finance Account & Daily Txns Deleted', timer: 1500, showConfirmButton: false });
            renderScheduleView(container, ctx);
        } catch (err) {
            Swal.fire('Delete Failed', err.message, 'error');
        }
    });

    container.querySelectorAll('[data-adj-inst]').forEach(btn => {
        btn.onclick = async () => {
            const inst = rows.find(r => r.id === btn.dataset.adjInst);
            if (!inst) return;
            const isDarkAdj = document.documentElement.classList.contains('dark');
            const origTotal = round2(Number(inst.principalComponent || 0) + Number(inst.interestComponent || 0));
            const adjCust = (state.customers || []).find(x => x.id === acc.customerId);
            const adjPic = adjCust?.photoData || '';
            const adjInit = (acc.customerName || 'C').trim()[0]?.toUpperCase() || 'C';
            const cleanAdjPrd = String(acc.productName || '').trim().replace(/^(\S+)\s+\1\b/i, '$1');

            const { value } = await Swal.fire({
                width: 490,
                background: isDarkAdj ? '#0f172a' : '#ffffff',
                color: isDarkAdj ? '#f8fafc' : '#0f172a',
                buttonsStyling: false,
                customClass: {
                    popup: '!p-4 sm:!p-5 rounded-2xl border border-blue-500/30 shadow-2xl',
                    htmlContainer: '!m-0 !p-0 !text-left',
                    actions: 'grid grid-cols-2 sm:flex sm:justify-end gap-2 w-full !mt-3 !pt-0',
                    cancelButton: 'w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black tracking-wide border border-slate-300 dark:border-white/10 transition-all cursor-pointer focus:outline-none order-1',
                    confirmButton: 'w-full sm:w-auto px-4 py-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-xs font-black tracking-wide shadow-lg shadow-blue-600/25 transition-all cursor-pointer focus:outline-none order-2'
                },
                html: `
                    <div class="text-left space-y-2.5">
                        <!-- Header -->
                        <div class="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-white/10">
                            <div class="flex items-center gap-2 min-w-0">
                                <span class="size-8 rounded-xl bg-blue-500/15 text-blue-500 border border-blue-500/30 flex items-center justify-center shrink-0">
                                    <span class="material-symbols-outlined text-lg">edit_calendar</span>
                                </span>
                                <div class="min-w-0">
                                    <h3 class="text-sm sm:text-base font-black tracking-tight text-slate-900 dark:text-white truncate">Adjust EMI #${inst.installmentNo}</h3>
                                    <p class="text-[10px] font-medium text-slate-400 truncate">Modify due date or installment split with audit log</p>
                                </div>
                            </div>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-black bg-blue-500/15 text-blue-500 border border-blue-500/30 shrink-0">${esc(acc.accountId)}</span>
                        </div>

                        <!-- Compact Customer Strip -->
                        <div class="p-2 rounded-xl bg-slate-100/90 dark:bg-slate-800/75 border border-slate-200 dark:border-white/10 flex items-center justify-between gap-2.5">
                            <div class="flex items-center gap-2 min-w-0">
                                ${adjPic
                                    ? `<img src="${esc(adjPic)}" class="size-8 rounded-lg object-cover border border-blue-500/30 shrink-0">`
                                    : `<div class="size-8 rounded-lg bg-blue-500/15 text-blue-500 border border-blue-500/25 flex items-center justify-center font-black text-xs shrink-0">${esc(adjInit)}</div>`}
                                <div class="min-w-0">
                                    <div class="text-xs font-black text-slate-900 dark:text-white truncate">${esc(acc.customerName || 'Customer')}</div>
                                    <div class="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">${esc(cleanAdjPrd || 'Finance Account')}</div>
                                </div>
                            </div>
                            <div class="text-right shrink-0">
                                <span class="block text-[8.5px] font-black uppercase text-slate-400">Original EMI</span>
                                <span class="block text-xs font-mono font-black text-slate-700 dark:text-slate-200">${formatINR(origTotal)}</span>
                            </div>
                        </div>

                        <!-- Structured Inputs -->
                        <div class="grid grid-cols-2 gap-2">
                            <div class="min-w-0">
                                <label class="block text-[9.5px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Due Date *</label>
                                <input id="adj-date" type="date" value="${esc(inst.dueDate)}" class="w-full rounded-xl border border-slate-300 dark:border-white/15 bg-slate-50 dark:bg-slate-800 px-2.5 py-2 text-xs font-semibold text-slate-900 dark:text-white focus:border-blue-500 focus:outline-none">
                            </div>
                            <div class="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex flex-col justify-center min-w-0">
                                <span class="block text-[9px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400 truncate">New EMI Total</span>
                                <span id="adj-live-total" class="block text-sm sm:text-base font-mono font-black text-emerald-600 dark:text-emerald-400 truncate mt-0.5">${formatINR(origTotal)}</span>
                            </div>
                        </div>

                        <div class="grid grid-cols-2 gap-2">
                            <div class="min-w-0">
                                <label class="block text-[9.5px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Principal Component (₹)</label>
                                <input id="adj-prin" type="number" step="0.01" min="0" value="${esc(inst.principalComponent)}" class="w-full rounded-xl border border-slate-300 dark:border-white/15 bg-slate-50 dark:bg-slate-800 px-2.5 py-2 text-xs sm:text-sm font-mono font-black text-slate-900 dark:text-white focus:border-blue-500 focus:outline-none">
                            </div>
                            <div class="min-w-0">
                                <label class="block text-[9.5px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Interest Component (₹)</label>
                                <input id="adj-int" type="number" step="0.01" min="0" value="${esc(inst.interestComponent)}" class="w-full rounded-xl border border-slate-300 dark:border-white/15 bg-slate-50 dark:bg-slate-800 px-2.5 py-2 text-xs sm:text-sm font-mono font-black text-amber-600 dark:text-amber-400 focus:border-blue-500 focus:outline-none">
                            </div>
                        </div>

                        <div class="space-y-1.5">
                            <label class="block text-[9.5px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">Audit Reason *</label>
                            <input id="adj-reason" type="text" placeholder="Why is this schedule being adjusted?" class="w-full rounded-xl border border-slate-300 dark:border-white/15 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white focus:border-blue-500 focus:outline-none">
                            <div class="flex flex-wrap gap-1 pt-0.5">
                                ${['Customer Date Request', 'Grace Extension', 'Interest Waiver', 'Amount Rescheduled'].map(chip => `
                                    <button type="button" data-adj-chip="${esc(chip)}" class="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-blue-500/15 text-slate-600 dark:text-slate-300 hover:text-blue-500 border border-slate-200 dark:border-white/10 text-[9.5px] font-bold cursor-pointer transition-colors">${esc(chip)}</button>
                                `).join('')}
                            </div>
                        </div>
                    </div>
                `,
                showCancelButton: true,
                reverseButtons: true,
                confirmButtonText: 'Save Adjustment',
                cancelButtonText: 'Cancel',
                didOpen: () => {
                    const pInp = document.getElementById('adj-prin');
                    const iInp = document.getElementById('adj-int');
                    const totEl = document.getElementById('adj-live-total');
                    const reasonEl = document.getElementById('adj-reason');
                    const syncTot = () => {
                        if (!totEl) return;
                        const t = round2(Number(pInp?.value || 0) + Number(iInp?.value || 0));
                        totEl.textContent = formatINR(t);
                    };
                    pInp?.addEventListener('input', syncTot);
                    iInp?.addEventListener('input', syncTot);
                    document.querySelectorAll('[data-adj-chip]').forEach(cb => {
                        cb.addEventListener('click', () => {
                            if (reasonEl) {
                                reasonEl.value = cb.dataset.adjChip || '';
                                reasonEl.focus();
                            }
                        });
                    });
                },
                preConfirm: () => {
                    const dueDate = document.getElementById('adj-date')?.value || '';
                    const principalComponent = document.getElementById('adj-prin')?.value;
                    const interestComponent = document.getElementById('adj-int')?.value;
                    const reason = (document.getElementById('adj-reason')?.value || '').trim();
                    if (!dueDate) {
                        Swal.showValidationMessage('Please enter a valid Due Date.');
                        return false;
                    }
                    if (!reason || reason.length < 3) {
                        Swal.showValidationMessage('Please enter an Audit Reason (at least 3 chars).');
                        return false;
                    }
                    return { dueDate, principalComponent, interestComponent, reason };
                }
            });
            if (!value) return;
            try {
                await adjustInstallmentScheduleRow(inst.id, value, value.reason);
                await reloadAll();
                Swal.fire({ icon: 'success', title: 'Schedule Adjusted', timer: 1400, showConfirmButton: false });
                renderScheduleView(container, ctx);
            } catch (err) {
                Swal.fire('Adjustment Failed', err.message, 'error');
            }
        };
    });
}
