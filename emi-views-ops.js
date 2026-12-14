// emi-views-ops.js - Views 7 to 12: Collection, Overdue, Ledger, Receipts, Reports (Excel/PDF), Settings & Backups
import {
    round2,
    formatINR,
    calculateEarlySettlement,
    allocatePaymentToInstallments,
    formatDateISO
} from './emi-calc.js';
import {
    getCurrentUserContext,
    setVaultPassphrase
} from './emi-security.js';
import {
    EMI_ONLINE_ACCOUNTS,
    recordEmiPayment,
    reverseEmiPayment,
    saveEmiSettings,
    exportFullEmiBackup,
    restoreEmiBackup,
    getAgreementDocument,
    generateAndSaveAgreementForAccount,
    regenerateAgreementCopy,
    updateAgreementStatusAndSignedDoc,
    recordAgreementPrintAudit,
    adminDeleteEmiPayment,
    adminClearAllTrialEmiData,
    triggerAisensyEmiPaidCampaign,
    triggerAisensyLoanApprovedCampaign,
    triggerAisensyLoanDisbursedCampaign
} from './emi-db.js?v=315';
import {
    AGREEMENT_STATUSES,
    AGREEMENT_STATUS_LABELS,
    generateReceiptPdf,
    setAgreementBrandCache,
    triggerDataUriDownload,
    printPdfDataUri
} from './emi-agreement.js?v=315';

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function renderCustomerAvatar(customerObj, fallbackName = '', fallbackPhoto = '', sizeCls = 'size-8 sm:size-9') {
    const src = customerObj?.photoData || fallbackPhoto || '';
    const label = String(customerObj?.name || fallbackName || '?').trim();
    const initial = esc(label.charAt(0).toUpperCase() || '?');
    if (src && src.startsWith('data:image/')) {
        return `<img src="${src}" alt="${esc(label)}" class="${sizeCls} rounded-xl object-cover border border-blue-500/25 shrink-0">`;
    }
    return `<div class="${sizeCls} rounded-xl bg-blue-600/15 text-blue-500 font-black text-xs flex items-center justify-center border border-blue-500/25 shrink-0">${initial}</div>`;
}

function makeClientIdem() {
    const r = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()
        : Math.random().toString(36).slice(2, 12).toUpperCase();
    return `EM${Date.now().toString(36).toUpperCase()}${r}`;
}

export function showReceiptModal(receipt) {
    if (!receipt) return;
    const isDark = document.documentElement.classList.contains('dark');
    let cachedPdf = null;
    const pdfPromise = generateReceiptPdf(receipt)
        .then(p => { cachedPdf = p; return p; })
        .catch(err => { console.error('[Receipt PDF]', err); return null; });

    const allocHtml = Array.isArray(receipt.allocations) && receipt.allocations.length > 0
        ? receipt.allocations.map(a => `
            <tr class="border-b border-slate-200 dark:border-white/10">
                <td class="py-1.5 text-left font-bold">EMI #${a.installmentNo}</td>
                <td class="py-1.5 text-right">${formatINR(a.allocatedPrincipal)}</td>
                <td class="py-1.5 text-right">${formatINR(a.allocatedInterest)}</td>
                <td class="py-1.5 text-right font-black">${formatINR(a.allocatedAmount)}</td>
            </tr>
        `).join('')
        : '';

    const modeBadgeText = [
        receipt.mode || '-',
        receipt.onlineAccount ? `(${receipt.onlineAccount})` : '',
        receipt.referenceNo ? `· ${receipt.referenceNo}` : ''
    ].filter(Boolean).join(' ');

    const html = `
        <div id="emi-receipt-box" class="text-left text-xs space-y-3 font-sans">
            <div class="text-center border-b border-slate-200 dark:border-white/10 pb-3">
                <div class="text-base font-black text-slate-900 dark:text-white">${esc(receipt.businessName || 'BizPerform Electronics & Finance')}</div>
                ${receipt.businessAddress ? `<div class="text-[11px] text-slate-500 dark:text-slate-400">${esc(receipt.businessAddress)}</div>` : ''}
                ${receipt.businessPhone ? `<div class="text-[11px] text-slate-500 dark:text-slate-400">Ph: ${esc(receipt.businessPhone)}</div>` : ''}
                <div class="mt-2 inline-block px-3 py-1 rounded-lg bg-blue-600/15 border border-blue-500/25 text-blue-600 dark:text-blue-400 font-black text-[11px] tracking-wide">PAYMENT RECEIPT · ${esc(receipt.receiptNo)}</div>
            </div>
            <div class="grid grid-cols-2 gap-2 p-3 rounded-xl bg-slate-100 dark:bg-slate-800/70 border border-slate-200 dark:border-white/10 text-[11px]">
                <div><span class="text-slate-500 dark:text-slate-400 block text-[10px] uppercase font-bold">Customer</span> <b class="text-slate-900 dark:text-white">${esc(receipt.customerName)}</b></div>
                <div><span class="text-slate-500 dark:text-slate-400 block text-[10px] uppercase font-bold">Date</span> <b class="font-mono text-slate-900 dark:text-white">${esc(receipt.paymentDate)}</b></div>
                <div><span class="text-slate-500 dark:text-slate-400 block text-[10px] uppercase font-bold">Account</span> <b class="font-mono text-blue-600 dark:text-blue-400">${esc(receipt.accountCode)}</b></div>
                <div><span class="text-slate-500 dark:text-slate-400 block text-[10px] uppercase font-bold">Mode</span> <b class="text-slate-900 dark:text-white">${esc(modeBadgeText)}</b></div>
                <div class="col-span-2"><span class="text-slate-500 dark:text-slate-400">Product:</span> <b class="text-slate-900 dark:text-white">${esc(receipt.productName || '-')}</b></div>
            </div>
            ${allocHtml ? `
                <table class="w-full text-[11px] font-mono border-t border-slate-200 dark:border-white/10">
                    <thead><tr class="text-[10px] uppercase text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-white/10"><th class="py-1.5 text-left">Installment</th><th class="py-1.5 text-right">Prin</th><th class="py-1.5 text-right">Int</th><th class="py-1.5 text-right">Paid</th></tr></thead>
                    <tbody>${allocHtml}</tbody>
                </table>
            ` : ''}
            <div class="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex justify-between items-center">
                <span class="font-black text-emerald-600 dark:text-emerald-400 tracking-wide">TOTAL PAID</span>
                <span class="text-lg font-black font-mono text-emerald-600 dark:text-emerald-400">${formatINR(receipt.amount)}</span>
            </div>
            <div class="flex justify-between text-[11px] font-bold px-1">
                <span class="text-slate-500 dark:text-slate-400">Remaining Balance After Payment:</span>
                <span class="font-mono text-slate-900 dark:text-white">${formatINR(receipt.outstandingAfter)}</span>
            </div>
            ${receipt.whatsappStatus ? (
                receipt.whatsappStatus.sent
                    ? `<div class="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 text-[11px] font-bold flex items-center gap-2"><span class="material-symbols-outlined text-base shrink-0">mark_chat_read</span><span>WhatsApp receipt sent via AiSensy (${esc(receipt.whatsappStatus.destination || '')})</span></div>`
                    : (!receipt.whatsappStatus.skipped
                        ? `<div class="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-600 dark:text-amber-300 text-[11px] font-bold flex items-center gap-2"><span class="material-symbols-outlined text-base shrink-0">warning</span><span>WhatsApp not sent: ${esc(receipt.whatsappStatus.error || 'Failed')}</span></div>`
                        : '')
            ) : ''}
            <div class="text-center text-[10px] text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-200 dark:border-white/10">
                ${esc(receipt.receiptFooter || 'Thank you for your payment.')} · Issued by ${esc(receipt.issuedBy || 'Staff')}
            </div>
        </div>
    `;

    Swal.fire({
        width: 500,
        background: isDark ? '#0f172a' : '#ffffff',
        color: isDark ? '#f8fafc' : '#0f172a',
        buttonsStyling: false,
        customClass: {
            popup: 'rounded-2xl border border-blue-500/25 shadow-2xl',
            actions: 'flex flex-wrap justify-center gap-2.5 w-full pt-2',
            confirmButton: 'px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black tracking-wide shadow-lg shadow-emerald-600/25 transition-all cursor-pointer focus:outline-none',
            denyButton: 'px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black tracking-wide shadow-lg shadow-blue-600/25 transition-all cursor-pointer focus:outline-none',
            cancelButton: 'px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black tracking-wide border border-slate-300 dark:border-white/10 transition-all cursor-pointer focus:outline-none'
        },
        html,
        showCancelButton: true,
        showDenyButton: true,
        confirmButtonText: 'Download PDF',
        denyButtonText: 'Print Receipt',
        cancelButtonText: 'Close',
        preConfirm: async () => {
            try {
                const pdf = cachedPdf || await pdfPromise || await generateReceiptPdf(receipt);
                triggerDataUriDownload(pdf.dataUri, pdf.filename);
            } catch (err) {
                Swal.showValidationMessage(err.message || 'Receipt PDF generation failed.');
            }
            return false;
        },
        preDeny: () => {
            if (cachedPdf) {
                printPdfDataUri(cachedPdf.dataUri, cachedPdf.filename);
                return false;
            }
            pdfPromise.then(pdf => {
                if (!pdf) throw new Error('Receipt PDF generation failed.');
                printPdfDataUri(pdf.dataUri, pdf.filename);
            }).catch(err => {
                Swal.showValidationMessage(err.message || 'Receipt PDF print failed.');
            });
            return false;
        }
    });
}

async function downloadReceiptPdf(r) {
    try {
        const pdf = await generateReceiptPdf(r);
        triggerDataUriDownload(pdf.dataUri, pdf.filename);
    } catch (err) {
        Swal.fire('PDF Error', err.message || 'Failed to generate receipt PDF.', 'error');
    }
}

// ==================== 7. EMI COLLECTION ====================
export function renderCollectionView(container, ctx) {
    const { state, settings, reloadAll } = ctx;
    const isAdmin = getCurrentUserContext().isAdmin;
    const activeAccounts = state.accounts.filter(a => a.status === 'ACTIVE');
    const today = formatDateISO(new Date());

    const preFore = ctx.preselectForeclosure;
    let selectedId = (preFore?.accountId && activeAccounts.some(a => a.id === preFore.accountId))
        ? preFore.accountId
        : (ctx.selectedAccountId && activeAccounts.some(a => a.id === ctx.selectedAccountId))
            ? ctx.selectedAccountId
            : (activeAccounts[0]?.id || '');

    let idempotencyKey = makeClientIdem();
    let isCollecting = false;
    const activePayCount = state.payments.filter(p => p.status === 'POSTED' && !p.isReversal).length;
    let payHistoryFilter = activePayCount > 0 ? 'ACTIVE' : 'ALL';

    container.innerHTML = `
        <div class="grid grid-cols-1 xl:grid-cols-12 gap-5">
            <!-- Collect Form -->
            <form id="emi-collect-form" class="xl:col-span-5 p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/20 shadow-sm space-y-4 text-xs">
                <div class="border-b border-slate-200 dark:border-white/10 pb-3 flex items-center justify-between">
                    <div>
                        <h2 class="text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                            <span class="material-symbols-outlined text-blue-500">payments</span>
                            Collect EMI Payment
                        </h2>
                        <p class="text-[11px] text-slate-500">Full, partial, advance & foreclosure with automatic receipt</p>
                    </div>
                </div>

                ${activeAccounts.length === 0 ? `
                    <div class="p-6 text-center text-slate-400 font-bold">No active finance accounts pending collection.</div>
                ` : `
                    <div>
                        <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Active Finance Account *</label>
                        <select id="col-account" required class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-bold">
                            ${activeAccounts.map(a => `<option value="${esc(a.id)}" ${a.id === selectedId ? 'selected' : ''}>${esc(a.accountId)} · ${esc(a.customerName)} (Bal: ${formatINR(a.outstandingTotal)})</option>`).join('')}
                        </select>
                    </div>

                    <div id="col-account-snapshot" class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-white/10 space-y-1"></div>

                    <div class="grid grid-cols-2 gap-2 sm:gap-3">
                        <div class="min-w-0">
                            <label class="block text-[9px] sm:text-[10px] font-black uppercase text-slate-500 mb-1 truncate">Collection Amount (₹) *</label>
                            <input id="col-amount" type="number" step="any" min="1" required class="w-full rounded-xl border border-blue-500/30 bg-blue-500/5 px-2.5 sm:px-3 py-2 text-xs sm:text-sm font-mono font-black text-blue-600 dark:text-blue-400">
                        </div>
                        <div class="min-w-0">
                            <label class="block text-[9px] sm:text-[10px] font-black uppercase text-slate-500 mb-1 truncate">Payment Date *</label>
                            <input id="col-date" type="date" required value="${today}" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2 sm:px-3 py-2 text-xs sm:text-sm font-semibold">
                        </div>
                    </div>

                    <div id="col-quick-presets" class="flex flex-nowrap sm:flex-wrap gap-1 sm:gap-1.5"></div>

                    <div class="grid grid-cols-2 gap-2">
                        <label class="p-2.5 rounded-xl border cursor-pointer flex items-center justify-center gap-1.5 font-black has-[:checked]:bg-emerald-600/15 has-[:checked]:border-emerald-500 has-[:checked]:text-emerald-500 border-slate-200 dark:border-white/10">
                            <input type="radio" name="col-mode" value="CASH" checked class="sr-only"> Cash
                        </label>
                        <label class="p-2.5 rounded-xl border cursor-pointer flex items-center justify-center gap-1.5 font-black has-[:checked]:bg-blue-600/15 has-[:checked]:border-blue-500 has-[:checked]:text-blue-500 border-slate-200 dark:border-white/10">
                            <input type="radio" name="col-mode" value="ONLINE" class="sr-only"> Online
                        </label>
                    </div>

                    <div id="col-cash-note" class="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-[11px] font-bold flex items-center gap-2">
                        <span class="material-symbols-outlined text-base">link</span>
                        <span>Cash mode auto-increases Daily Record Cash & creates one linked Daily Txn atomically.</span>
                    </div>

                    <div id="col-online-fields" class="hidden grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                            <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Online Account *</label>
                            <select id="col-online-account" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-bold">
                                ${EMI_ONLINE_ACCOUNTS.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join('')}
                            </select>
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">UTR / Txn Reference</label>
                            <input id="col-ref" type="text" placeholder="Optional UTR / Ref" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-mono font-semibold">
                        </div>
                        <div class="sm:col-span-2 p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-600 dark:text-blue-400 text-[11px] font-bold flex items-center gap-2">
                            <span class="material-symbols-outlined text-base">account_balance_wallet</span>
                            <span>Online mode updates the selected Daily Record Online account & Txn — Daily Cash stays untouched.</span>
                        </div>
                    </div>

                    <label class="flex items-center gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 cursor-pointer">
                        <input id="col-foreclose" type="checkbox" ${preFore ? 'checked' : ''} class="rounded text-amber-500">
                        <span class="font-bold text-amber-600 dark:text-amber-400">Early Settlement / Foreclosure Closure</span>
                    </label>

                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                            <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Issued By / Receiver *</label>
                            <select id="col-issued-by" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-semibold">
                                ${[settings?.partner1Name || 'Parsuram Naik', settings?.partner2Name || 'Ramesh Kumar Dalai']
                                    .filter((v, i, a) => v && a.indexOf(v) === i)
                                    .map(pName => {
                                        const uLow = String(getCurrentUserContext().username || '').toLowerCase();
                                        const p2Low = String(settings?.partner2Name || 'Ramesh Kumar Dalai').toLowerCase();
                                        const isP2User = uLow.includes(p2Low) || uLow.includes('ramesh') || uLow.includes('dalai');
                                        const sel = (isP2User ? pName === (settings?.partner2Name || 'Ramesh Kumar Dalai') : pName === (settings?.partner1Name || 'Parsuram Naik')) ? 'selected' : '';
                                        return `<option value="${esc(pName)}" ${sel}>${esc(pName)}</option>`;
                                    }).join('')}
                            </select>
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Notes / Remarks</label>
                            <input id="col-notes" type="text" placeholder="Optional collection note" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-semibold">
                        </div>
                    </div>

                    <button type="submit" id="col-submit-btn" class="relative overflow-hidden w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-95 disabled:cursor-wait text-white font-black shadow-lg shadow-blue-600/25 flex items-center justify-center gap-2 cursor-pointer transition-all">
                        <span id="col-submit-progress" class="absolute inset-y-0 left-0 w-0 bg-emerald-400/35 transition-all duration-300 pointer-events-none"></span>
                        <span id="col-submit-bar" class="absolute bottom-0 left-0 h-1 w-0 bg-emerald-300 transition-all duration-300 pointer-events-none"></span>
                        <span id="col-submit-icon" class="material-symbols-outlined relative z-10">verified</span>
                        <span id="col-submit-label" class="relative z-10">Record Collection & Generate Receipt</span>
                    </button>
                `}
            </form>

            <!-- Recent Payments & Protected Reversal Table -->
            <div class="xl:col-span-7 p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/15 shadow-sm space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h3 class="text-base font-black text-slate-900 dark:text-white">Payment Transactions (${state.payments.length})</h3>
                        <span class="text-[10px] font-bold text-slate-400">Payments are immutable; reversed rows are dimmed for audit traceability</span>
                    </div>
                    <div class="flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10">
                        <button type="button" id="col-flt-active" class="px-2.5 py-1 rounded-lg text-[10px] font-black cursor-pointer ${payHistoryFilter === 'ACTIVE' ? 'bg-blue-600 text-white' : 'text-slate-500'}">Active Only (${activePayCount})</button>
                        <button type="button" id="col-flt-all" class="px-2.5 py-1 rounded-lg text-[10px] font-black cursor-pointer ${payHistoryFilter === 'ALL' ? 'bg-blue-600 text-white' : 'text-slate-500'}">All History (${state.payments.length})</button>
                    </div>
                </div>
                <div class="overflow-x-auto max-h-[540px] overflow-y-auto">
                    <table class="w-full text-left text-[11px] sm:text-xs border-collapse whitespace-nowrap">
                        <thead class="sticky top-0 bg-slate-100 dark:bg-slate-800 text-[10px] uppercase text-slate-500">
                            <tr>
                                <th class="py-1.5 px-2 w-8 text-center">#</th>
                                <th class="py-1.5 px-2">Date / Receipt</th>
                                <th class="py-1.5 px-2">Customer / Loan</th>
                                <th class="py-1.5 px-2">Mode / Link</th>
                                <th class="py-1.5 px-2 text-right">Amount</th>
                                <th class="py-1.5 px-2 text-center">Status</th>
                                <th class="py-1.5 px-2 text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody id="col-history-tbody" class="divide-y divide-slate-100 dark:divide-white/5"></tbody>
                    </table>
                </div>
            </div>
        </div>
    `;

    const accSel = document.getElementById('col-account');
    const amtInp = document.getElementById('col-amount');
    const foreChk = document.getElementById('col-foreclose');

    const updateAccountContext = () => {
        if (!accSel || activeAccounts.length === 0) return;
        const acc = activeAccounts.find(a => a.id === accSel.value);
        if (!acc) return;
        const insts = state.installments.filter(i => i.accountId === acc.id && Number(i.remainingAmount || 0) > 0.01)
            .sort((a, b) => (a.installmentNo || 0) - (b.installmentNo || 0));
        const nextInst = insts[0];
        const twoEmiAmt = round2(insts.slice(0, 2).reduce((s, r) => s + Number(r.remainingAmount || 0), 0));
        const quote = calculateEarlySettlement(acc, insts, {
            foreclosureFeePercent: settings.foreclosureFeePercent || 0,
            includeNextPeriodInterest: true
        });

        const snapEl = document.getElementById('col-account-snapshot');
        snapEl.innerHTML = `
            <div class="flex justify-between font-bold"><span>${esc(acc.productName)}</span><span class="font-mono text-rose-500">Out: ${formatINR(acc.outstandingTotal)}</span></div>
            <div class="text-[11px] text-slate-500">${nextInst ? `Next Due: <b>EMI #${nextInst.installmentNo}</b> on <b>${nextInst.dueDate}</b> (${formatINR(nextInst.remainingAmount)})` : 'All EMIs cleared'}</div>
        `;

        const presets = document.getElementById('col-quick-presets');
        presets.innerHTML = `
            ${nextInst ? `<button type="button" data-amt="${nextInst.remainingAmount}" data-fore="0" class="flex-1 sm:flex-initial min-w-0 px-1.5 sm:px-2.5 py-1.5 sm:py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-blue-500/15 font-bold cursor-pointer text-[9.5px] sm:text-[11px] whitespace-nowrap truncate text-center"><span class="sm:hidden">1 EMI</span><span class="hidden sm:inline">Next EMI</span> (${formatINR(nextInst.remainingAmount)})</button>` : ''}
            ${insts.length >= 2 ? `<button type="button" data-amt="${twoEmiAmt}" data-fore="0" class="flex-1 sm:flex-initial min-w-0 px-1.5 sm:px-2.5 py-1.5 sm:py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-blue-500/15 font-bold cursor-pointer text-[9.5px] sm:text-[11px] whitespace-nowrap truncate text-center"><span class="sm:hidden">2 EMI</span><span class="hidden sm:inline">2 EMIs</span> (${formatINR(twoEmiAmt)})</button>` : ''}
            <button type="button" data-amt="${acc.outstandingTotal}" data-fore="0" class="flex-1 sm:flex-initial min-w-0 px-1.5 sm:px-2.5 py-1.5 sm:py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-blue-500/15 font-bold cursor-pointer text-[9.5px] sm:text-[11px] whitespace-nowrap truncate text-center"><span class="sm:hidden">Full</span><span class="hidden sm:inline">Full Balance</span> (${formatINR(acc.outstandingTotal)})</button>
        `;
        presets.querySelectorAll('button').forEach(b => {
            b.onclick = () => {
                foreChk.checked = b.dataset.fore === '1';
                amtInp.value = b.dataset.amt;
            };
        });

        if (preFore && preFore.accountId === acc.id) {
            amtInp.value = preFore.amount;
            ctx.preselectForeclosure = null;
        } else if (foreChk.checked) {
            amtInp.value = quote.settlementPayable;
        } else if (nextInst) {
            amtInp.value = nextInst.remainingAmount;
        }
    };

    updateAccountContext();
    accSel?.addEventListener('change', updateAccountContext);
    foreChk?.addEventListener('change', updateAccountContext);

    document.querySelectorAll('input[name="col-mode"]').forEach(r => {
        r.addEventListener('change', () => {
            const mode = document.querySelector('input[name="col-mode"]:checked')?.value || 'CASH';
            const cashNote = document.getElementById('col-cash-note');
            const onlineFields = document.getElementById('col-online-fields');
            const onlineSel = document.getElementById('col-online-account');
            if (mode === 'CASH') {
                cashNote.classList.remove('hidden');
                onlineFields.classList.add('hidden');
                onlineFields.classList.remove('grid');
                if (onlineSel) onlineSel.required = false;
            } else {
                cashNote.classList.add('hidden');
                onlineFields.classList.remove('hidden');
                onlineFields.classList.add('grid');
                if (onlineSel) onlineSel.required = true;
            }
        });
    });

    const drawHistoryTable = () => {
        const tbody = document.getElementById('col-history-tbody');
        const fltActive = document.getElementById('col-flt-active');
        const fltAll = document.getElementById('col-flt-all');
        if (fltActive) fltActive.className = `px-2.5 py-1 rounded-lg text-[10px] font-black cursor-pointer ${payHistoryFilter === 'ACTIVE' ? 'bg-blue-600 text-white' : 'text-slate-500'}`;
        if (fltAll) fltAll.className = `px-2.5 py-1 rounded-lg text-[10px] font-black cursor-pointer ${payHistoryFilter === 'ALL' ? 'bg-blue-600 text-white' : 'text-slate-500'}`;
        if (!tbody) return;

        const visiblePayments = payHistoryFilter === 'ACTIVE'
            ? state.payments.filter(p => p.status === 'POSTED' && !p.isReversal)
            : state.payments;

        if (visiblePayments.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" class="py-10 text-center text-slate-400 font-bold">${payHistoryFilter === 'ACTIVE' ? 'No active posted EMI payments. Switch to "All History" to view reversed records.' : 'No EMI payments collected yet.'}</td></tr>`;
            return;
        }

        const payCustomerMap = new Map((state.customers || []).map(c => [c.id, c]));
        tbody.innerHTML = visiblePayments.map((p, idx) => {
            const isRev = p.status === 'REVERSED' || p.isReversal;
            const custObj = payCustomerMap.get(p.customerId);
            return `
                <tr class="${isRev ? 'opacity-60 hover:opacity-100' : ''} hover:bg-blue-500/5 transition-opacity">
                    <td class="py-1.5 px-2 text-center font-mono font-bold text-slate-400">${idx + 1}</td>
                    <td class="py-1.5 px-2 leading-tight">
                        <div class="font-bold text-slate-900 dark:text-white">${esc(p.paymentDate)}</div>
                        <div class="text-[10px] font-mono text-blue-500">${esc(p.receiptNo || p.paymentId)}</div>
                    </td>
                    <td class="py-1.5 px-2 leading-tight">
                        <div class="flex items-center gap-2">
                            ${renderCustomerAvatar(custObj, p.customerName, '', 'size-7')}
                            <div class="min-w-0">
                                <div class="font-black text-slate-900 dark:text-white truncate">${esc(p.customerName)}</div>
                                <div class="text-[10px] text-slate-500 truncate">${esc(p.accountCode)}${p.isReversal && p.notes ? ` · <span class="text-rose-400">${esc(p.notes)}</span>` : ''}</div>
                            </div>
                        </div>
                    </td>
                    <td class="py-1.5 px-2 leading-tight">
                        <div>
                            <span class="px-1.5 py-0.5 rounded text-[9px] font-black ${p.mode === 'CASH' ? 'bg-emerald-500/15 text-emerald-500' : 'bg-blue-500/15 text-blue-500'}">${esc(p.mode)}${p.onlineAccount ? ` · ${esc(p.onlineAccount)}` : ''}</span>
                        </div>
                        ${(p.dailyCashLinkId || p.referenceNo) ? `<div class="text-[9px] ${p.mode === 'CASH' ? 'text-emerald-500' : 'text-blue-400'} font-bold mt-0.5">${p.dailyCashLinkId ? (p.mode === 'CASH' ? 'Daily Cash Linked' : 'Daily Online Linked') : ''}${p.dailyCashLinkId && p.referenceNo ? ' · ' : ''}${p.referenceNo ? esc(p.referenceNo) : ''}</div>` : ''}
                    </td>
                    <td class="py-1.5 px-2 text-right font-mono font-black ${p.amount < 0 ? 'text-rose-500' : 'text-emerald-500'}">${formatINR(p.amount)}</td>
                    <td class="py-1.5 px-2 text-center">
                        <span class="px-2 py-0.5 rounded-full text-[9px] font-black ${isRev ? 'bg-rose-500/15 text-rose-500' : 'bg-emerald-500/15 text-emerald-500'}">${p.isReversal ? 'REV ENTRY' : esc(p.status)}</span>
                    </td>
                    <td class="py-1.5 px-2 text-right space-x-1 whitespace-nowrap">
                        ${p.receiptNo ? `<button data-view-rcpt="${esc(p.receiptNo)}" class="px-2 py-1 rounded bg-blue-600/15 text-blue-500 text-[10px] font-bold cursor-pointer">Receipt</button>` : ''}
                        ${isAdmin && p.status === 'POSTED' && !p.isReversal ? `<button data-rev-pay="${esc(p.id)}" class="px-2 py-1 rounded bg-amber-500/15 text-amber-500 hover:bg-amber-500 hover:text-white text-[10px] font-bold cursor-pointer">Reverse</button>` : ''}
                        ${isAdmin ? `<button data-del-pay="${esc(p.id)}" class="px-2 py-1 rounded bg-rose-500/15 text-rose-500 hover:bg-rose-600 hover:text-white text-[10px] font-bold cursor-pointer">Delete</button>` : ''}
                    </td>
                </tr>
            `;
        }).join('');

        tbody.querySelectorAll('[data-view-rcpt]').forEach(b => {
            b.onclick = () => {
                const rcpt = state.receipts.find(x => x.receiptNo === b.dataset.viewRcpt);
                if (rcpt) showReceiptModal(rcpt);
            };
        });

        tbody.querySelectorAll('[data-rev-pay]').forEach(b => {
            b.onclick = async () => {
                if (b.disabled) return;
                const { value: reason } = await Swal.fire({
                    title: 'Reverse EMI Payment?',
                    text: 'This creates an accounting reversal entry and also reverses Daily Cash / Online if linked.',
                    input: 'text',
                    inputPlaceholder: 'Enter mandatory reversal reason...',
                    icon: 'warning',
                    showCancelButton: true,
                    confirmButtonColor: '#e11d48',
                    inputValidator: (v) => (!v || v.trim().length < 4) ? 'Reason (min 4 chars) is required.' : null
                });
                if (!reason) return;
                b.disabled = true;
                try {
                    await reverseEmiPayment(b.dataset.revPay, reason);
                    await reloadAll();
                    Swal.fire({ icon: 'success', title: 'Payment Reversed', timer: 1500, showConfirmButton: false });
                    renderCollectionView(container, ctx);
                } catch (err) {
                    b.disabled = false;
                    Swal.fire('Reversal Error', err.message, 'error');
                }
            };
        });

        tbody.querySelectorAll('[data-del-pay]').forEach(b => {
            b.onclick = async () => {
                if (b.disabled) return;
                const conf = await Swal.fire({
                    icon: 'warning',
                    title: 'Delete Transaction Permanently?',
                    text: 'Deletes this EMI payment, its receipt, ledger entry, any linked reversal AND removes its Daily Txn + Cash/Online balance adjustment.',
                    showCancelButton: true,
                    confirmButtonColor: '#e11d48',
                    confirmButtonText: 'Yes, Delete & Clean Daily Txn'
                });
                if (!conf.isConfirmed) return;
                b.disabled = true;
                try {
                    await adminDeleteEmiPayment(b.dataset.delPay, 'Admin trial transaction deletion');
                    await reloadAll();
                    Swal.fire({ icon: 'success', title: 'Transaction & Daily Txn Deleted', timer: 1400, showConfirmButton: false });
                    renderCollectionView(container, ctx);
                } catch (err) {
                    b.disabled = false;
                    Swal.fire('Delete Failed', err.message, 'error');
                }
            };
        });
    };

    document.getElementById('col-flt-active')?.addEventListener('click', () => { payHistoryFilter = 'ACTIVE'; drawHistoryTable(); });
    document.getElementById('col-flt-all')?.addEventListener('click', () => { payHistoryFilter = 'ALL'; drawHistoryTable(); });
    drawHistoryTable();

    document.getElementById('emi-collect-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (isCollecting) return;
        const btn = document.getElementById('col-submit-btn');
        if (btn?.disabled) return;

        const mode = document.querySelector('input[name="col-mode"]:checked')?.value || 'CASH';
        const onlineAccount = mode === 'ONLINE' ? (document.getElementById('col-online-account')?.value || '') : '';
        const paymentDate = document.getElementById('col-date').value;
        const amtVal = round2(amtInp.value);
        const selAcc = activeAccounts.find(a => a.id === accSel.value);
        if (!selAcc) {
            Swal.fire('Collection Error', 'Please select an active Finance Account.', 'error');
            return;
        }
        if (!Number.isFinite(amtVal) || amtVal <= 0) {
            Swal.fire('Collection Error', 'Collection amount must be greater than 0.', 'error');
            return;
        }
        if (mode === 'ONLINE' && !EMI_ONLINE_ACCOUNTS.includes(onlineAccount)) {
            Swal.fire('Collection Error', 'Please select an Online account (online(parsu), online(dalai), or online(shop)).', 'error');
            return;
        }

        // Compute Principal vs Interest preview for confirmation modal
        const unpaidInsts = state.installments
            .filter(i => i.accountId === selAcc.id && Number(i.remainingAmount || 0) > 0.009)
            .sort((a, b) => (a.installmentNo || 0) - (b.installmentNo || 0));
        let prevPrin = 0;
        let prevInt = 0;
        try {
            if (foreChk.checked) {
                const quote = calculateEarlySettlement(selAcc, unpaidInsts, {
                    foreclosureFeePercent: settings.foreclosureFeePercent || 0,
                    includeNextPeriodInterest: true
                });
                prevPrin = round2(quote.outstandingPrincipal || 0);
                prevInt = round2(Math.max(0, round2(amtVal - prevPrin)));
            } else if (unpaidInsts.length > 0) {
                const allocPrev = allocatePaymentToInstallments(amtVal, unpaidInsts);
                prevPrin = round2(allocPrev.totalAllocatedPrincipal || 0);
                prevInt = round2(Math.max(0, round2(amtVal - prevPrin)));
            }
        } catch {
            prevPrin = amtVal;
            prevInt = 0;
        }

        // Check same-day identical active payment BEFORE showing confirmation modal
        let allowDuplicateSameDay = false;
        const existingDup = state.payments.find(p =>
            !p.isReversal && p.status === 'POSTED' &&
            p.accountId === accSel.value &&
            p.paymentDate === paymentDate &&
            round2(p.amount) === amtVal &&
            p.mode === mode
        );
        if (existingDup) allowDuplicateSameDay = true;

        const isDarkCol = document.documentElement.classList.contains('dark');
        const channelText = mode === 'ONLINE' ? `ONLINE · ${onlineAccount}` : 'CASH (Daily Cash)';
        const confCol = await Swal.fire({
            width: 520,
            background: isDarkCol ? '#0f172a' : '#ffffff',
            color: isDarkCol ? '#f8fafc' : '#0f172a',
            buttonsStyling: false,
            customClass: {
                popup: '!p-4 sm:!p-5 rounded-2xl border border-blue-500/30 shadow-2xl',
                htmlContainer: '!m-0 !p-0 !text-left',
                actions: 'grid grid-cols-2 sm:flex sm:justify-end gap-2 w-full !mt-3 !pt-0',
                cancelButton: 'w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black tracking-wide border border-slate-300 dark:border-white/10 transition-all cursor-pointer focus:outline-none order-1',
                confirmButton: `w-full sm:w-auto px-4 py-2.5 rounded-xl bg-gradient-to-r ${existingDup ? 'from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 shadow-amber-500/25' : 'from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 shadow-blue-600/25'} text-white text-xs font-black tracking-wide shadow-lg transition-all cursor-pointer focus:outline-none order-2`
            },
            html: `
                <div class="text-left space-y-2.5">
                    <!-- Structured Header -->
                    <div class="flex items-center gap-3 pb-2.5 border-b border-slate-200 dark:border-white/10">
                        <span class="size-10 rounded-xl ${existingDup ? 'bg-amber-500/15 text-amber-500 border-amber-500/30' : 'bg-blue-500/15 text-blue-500 border-blue-500/30'} flex items-center justify-center border shrink-0">
                            <span class="material-symbols-outlined text-xl">${existingDup ? 'warning' : 'payments'}</span>
                        </span>
                        <div class="min-w-0 flex-1">
                            <h3 class="text-base sm:text-lg font-black tracking-tight text-slate-900 dark:text-white leading-tight truncate">${existingDup ? 'Repeat Payment Warning' : 'Confirm EMI Collection'}</h3>
                            <p class="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 mt-0.5 truncate">${esc(selAcc.customerName)} · ${esc(selAcc.accountId)}${selAcc.productName ? ` (${esc(selAcc.productName)})` : ''}</p>
                        </div>
                    </div>

                    ${existingDup ? `
                        <div class="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-[11px] font-bold text-amber-500 flex items-center gap-2">
                            <span class="material-symbols-outlined text-base shrink-0">warning</span>
                            <span>${formatINR(amtVal)} (${esc(mode)}) already posted on ${esc(paymentDate)} (${esc(existingDup.receiptNo)}). Confirm only if recording a second payment.</span>
                        </div>
                    ` : ''}

                    <!-- Total Amount Hero Card -->
                    <div class="p-3 rounded-xl bg-gradient-to-r from-blue-600/15 via-indigo-500/10 to-emerald-500/15 border border-blue-500/30 flex items-center justify-between gap-2">
                        <div class="min-w-0">
                            <span class="block text-[9px] sm:text-[10px] font-black uppercase tracking-widest text-blue-500 truncate">${foreChk.checked ? 'Early Settlement / Foreclosure' : 'Total EMI Collection'}</span>
                            <span class="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5 truncate">${esc(channelText)} · ${esc(paymentDate)}</span>
                        </div>
                        <span class="text-xl sm:text-2xl font-mono font-black text-slate-900 dark:text-white shrink-0">${formatINR(amtVal)}</span>
                    </div>

                    <!-- Side-by-Side Principal & Interest Cards -->
                    <div class="grid grid-cols-2 gap-2">
                        <div class="p-2.5 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 border border-slate-200 dark:border-white/10 min-w-0">
                            <span class="block text-[9px] font-black uppercase tracking-wider text-slate-500 truncate">Principal (Pending -)</span>
                            <span class="block text-sm sm:text-base font-mono font-black text-blue-600 dark:text-blue-400 mt-0.5 truncate">${formatINR(prevPrin)}</span>
                            <span class="block text-[10px] text-slate-400 truncate">EMI Collection</span>
                        </div>
                        <div class="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 min-w-0">
                            <span class="block text-[9px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400 truncate">Interest Income</span>
                            <span class="block text-sm sm:text-base font-mono font-black text-emerald-600 dark:text-emerald-400 mt-0.5 truncate">${formatINR(prevInt)}</span>
                            <span class="block text-[10px] text-emerald-600/80 dark:text-emerald-400/80 truncate">Daily Txn Entry</span>
                        </div>
                    </div>
                </div>
            `,
            showCancelButton: true,
            reverseButtons: true,
            confirmButtonText: existingDup ? 'Record 2nd Payment' : 'Confirm & Collect',
            cancelButtonText: 'Cancel'
        });
        if (!confCol.isConfirmed) return;

        const colProg = document.getElementById('col-submit-progress');
        const colBar = document.getElementById('col-submit-bar');
        const colIcon = document.getElementById('col-submit-icon');
        const colLabel = document.getElementById('col-submit-label');
        const setColProgress = (pct, text) => {
            if (colProg) colProg.style.width = `${pct}%`;
            if (colBar) colBar.style.width = `${pct}%`;
            if (colIcon) {
                colIcon.textContent = pct >= 100 ? 'verified' : 'progress_activity';
                colIcon.classList.toggle('animate-spin', pct < 100);
            }
            if (colLabel) colLabel.textContent = `${text} (${pct}%)`;
        };
        isCollecting = true;
        if (btn) btn.disabled = true;
        setColProgress(25, 'Validating & Preparing Payment');
        await new Promise(r => setTimeout(r, 16));
        setColProgress(45, 'Recording Payment & Updating Pending');
        try {
            const receipt = await recordEmiPayment({
                idempotencyKey,
                accountId: accSel.value,
                amount: amtVal,
                mode,
                onlineAccount,
                paymentDate,
                referenceNo: document.getElementById('col-ref')?.value || '',
                bankOrUpiName: onlineAccount,
                notes: document.getElementById('col-notes')?.value || '',
                issuedBy: document.getElementById('col-issued-by')?.value || '',
                isForeclosure: foreChk.checked,
                foreclosureFeePercent: settings.foreclosureFeePercent || 0,
                allowDuplicateSameDay
            });
            setColProgress(80, 'Syncing Daily Txn & Interest Income');
            await new Promise(r => setTimeout(r, 16));
            idempotencyKey = makeClientIdem();
            await reloadAll();
            setColProgress(100, 'Completed');
            await new Promise(r => setTimeout(r, 150));
            renderCollectionView(container, ctx);
            showReceiptModal(receipt);
        } catch (err) {
            Swal.fire('Collection Error', err.message, 'error');
        } finally {
            isCollecting = false;
            if (btn) btn.disabled = false;
            if (colProg) colProg.style.width = '0%';
            if (colBar) colBar.style.width = '0%';
            if (colIcon) {
                colIcon.textContent = 'verified';
                colIcon.classList.remove('animate-spin');
            }
            if (colLabel) colLabel.textContent = 'Record Collection & Generate Receipt';
        }
    });
}

// ==================== 8. PENDING / OVERDUE EMI ====================
export function renderOverdueView(container, ctx) {
    const { state } = ctx;
    const today = formatDateISO(new Date());
    const activeIds = new Set(state.accounts.filter(a => a.status === 'ACTIVE').map(a => a.id));
    const customerMap = new Map((state.customers || []).map(c => [c.id, c]));
    const unpaid = state.installments.filter(i => activeIds.has(i.accountId) && Number(i.remainingAmount || 0) > 0.01)
        .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));

    let filterMode = 'ALL';

    const ovTabBaseCls = 'ov-btn px-1 sm:px-2.5 py-1.5 rounded-lg sm:rounded-xl font-bold cursor-pointer whitespace-nowrap truncate text-center';
    container.innerHTML = `
        <div class="p-3 sm:p-4 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/15 shadow-sm space-y-2.5 sm:space-y-3">
            <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                <h2 class="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-1.5 leading-tight">
                    <span class="material-symbols-outlined text-rose-500 text-lg shrink-0">warning</span>
                    <span>Pending &amp; Overdue Installments (${unpaid.length})</span>
                </h2>
                <div class="flex flex-col sm:flex-row sm:items-center gap-2 w-full lg:w-auto">
                    <div class="grid grid-cols-5 sm:flex gap-1 sm:gap-1.5 w-full sm:w-auto text-[10px] sm:text-xs">
                        <button data-ov-filter="ALL" class="${ovTabBaseCls} bg-blue-600 text-white"><span class="sm:hidden">All</span><span class="hidden sm:inline">All Pending</span></button>
                        <button data-ov-filter="OVERDUE" class="${ovTabBaseCls} bg-slate-100 dark:bg-slate-800">Overdue</button>
                        <button data-ov-filter="TODAY" class="${ovTabBaseCls} bg-slate-100 dark:bg-slate-800"><span class="sm:hidden">Today</span><span class="hidden sm:inline">Due Today</span></button>
                        <button data-ov-filter="TOMORROW" class="${ovTabBaseCls} bg-slate-100 dark:bg-slate-800"><span class="sm:hidden">Tmrw</span><span class="hidden sm:inline">Due Tomorrow</span></button>
                        <button data-ov-filter="WEEK" class="${ovTabBaseCls} bg-slate-100 dark:bg-slate-800"><span class="sm:hidden">7 Days</span><span class="hidden sm:inline">Next 7 Days</span></button>
                    </div>
                    <input id="ov-search" type="search" placeholder="Search customer/loan..." class="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold w-full sm:w-52">
                </div>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-left text-[11px] sm:text-xs border-collapse whitespace-nowrap">
                    <thead>
                        <tr class="border-b border-slate-200 dark:border-white/10 text-[10px] uppercase text-slate-500">
                            <th class="py-1.5 px-2 w-8 text-center">#</th>
                            <th class="py-1.5 px-2">Customer</th>
                            <th class="py-1.5 px-2">Loan / EMI #</th>
                            <th class="py-1.5 px-2">Due Date</th>
                            <th class="py-1.5 px-2">Aging</th>
                            <th class="py-1.5 px-2 text-right">Due Amount</th>
                            <th class="py-1.5 px-2 text-right">Action</th>
                        </tr>
                    </thead>
                    <tbody id="ov-tbody" class="divide-y divide-slate-100 dark:divide-white/5"></tbody>
                </table>
            </div>
        </div>
    `;

    const draw = () => {
        const q = (document.getElementById('ov-search')?.value || '').trim().toLowerCase();
        const [ty, tm, td] = today.split('-').map(Number);
        const todayLocalMs = new Date(ty, tm - 1, td).getTime();
        const tomorrowIso = formatDateISO(new Date(ty, tm - 1, td + 1));
        const weekIso = formatDateISO(new Date(ty, tm - 1, td + 7));
        const list = unpaid.filter(r => {
            if (filterMode === 'OVERDUE' && !(r.dueDate < today)) return false;
            if (filterMode === 'TODAY' && r.dueDate !== today) return false;
            if (filterMode === 'TOMORROW' && r.dueDate !== tomorrowIso) return false;
            if (filterMode === 'WEEK' && !(r.dueDate >= today && r.dueDate <= weekIso)) return false;
            if (q && !`${r.customerName} ${r.customerMobile} ${r.accountCode}`.toLowerCase().includes(q)) return false;
            return true;
        });
        const tbody = document.getElementById('ov-tbody');
        if (list.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" class="py-10 text-center text-slate-400 font-bold">No matching pending/overdue EMIs.</td></tr>`;
            return;
        }
        tbody.innerHTML = list.map((r, idx) => {
            const custObj = customerMap.get(r.customerId);
            const avatarHtml = renderCustomerAvatar(custObj, r.customerName, '', 'size-7');
            const [ry, rm, rd] = String(r.dueDate || today).split('-').map(Number);
            const dueLocalMs = new Date(ry, rm - 1, rd).getTime();
            const diffDays = Math.round((todayLocalMs - dueLocalMs) / 86400000);
            const aging = diffDays > 0
                ? `<span class="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-500 text-[10px] font-black">${diffDays}d Overdue</span>`
                : diffDays === 0
                    ? `<span class="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-500 text-[10px] font-black">Due Today</span>`
                    : diffDays === -1
                        ? `<span class="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-500 text-[10px] font-black">Due Tomorrow</span>`
                        : `<span class="px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-500 text-[10px] font-black">In ${Math.abs(diffDays)}d</span>`;
            return `
                <tr class="hover:bg-blue-500/5">
                    <td class="py-1.5 px-2 text-center font-mono font-bold text-slate-400">${idx + 1}</td>
                    <td class="py-1.5 px-2 leading-tight">
                        <div class="flex items-center gap-2">
                            ${avatarHtml}
                            <div class="min-w-0">
                                <div class="font-black truncate">${esc(r.customerName)}</div>
                                <div class="text-[10px] text-slate-500 truncate">${esc(r.customerMobile)}</div>
                            </div>
                        </div>
                    </td>
                    <td class="py-1.5 px-2 font-mono font-bold">${esc(r.accountCode)} · #${r.installmentNo}</td>
                    <td class="py-1.5 px-2 font-mono">${esc(r.dueDate)}</td>
                    <td class="py-1.5 px-2">${aging}</td>
                    <td class="py-1.5 px-2 text-right font-mono font-black">${formatINR(r.remainingAmount)}</td>
                    <td class="py-1.5 px-2 text-right"><button onclick="window.emiQuickCollect('${esc(r.accountId)}')" class="px-2.5 py-1 rounded-lg bg-blue-600 text-white font-bold text-[10px] cursor-pointer">Collect</button></td>
                </tr>
            `;
        }).join('');
    };

    draw();
    container.querySelectorAll('.ov-btn').forEach(b => {
        b.onclick = () => {
            filterMode = b.dataset.ovFilter;
            container.querySelectorAll('.ov-btn').forEach(x => x.className = `${ovTabBaseCls} bg-slate-100 dark:bg-slate-800`);
            b.className = `${ovTabBaseCls} bg-blue-600 text-white`;
            draw();
        };
    });
    document.getElementById('ov-search')?.addEventListener('input', draw);
}

// ==================== 9. CUSTOMER EMI LEDGER ====================
function formatLedgerEntryBadge(type = '') {
    const t = String(type || '').toUpperCase();
    if (t.includes('DISBURSE')) return 'bg-amber-500/15 text-amber-500 border border-amber-500/25';
    if (t.includes('REVERS') || t.includes('PENAL') || t.includes('DELET')) return 'bg-rose-500/15 text-rose-500 border border-rose-500/25';
    if (t.includes('FORECLOS')) return 'bg-indigo-500/15 text-indigo-400 border border-indigo-500/25';
    if (t.includes('PAY') || t.includes('COL') || t.includes('RECEIPT') || t.includes('CREDIT')) return 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/25';
    return 'bg-slate-500/15 text-slate-400 border border-slate-500/25';
}

function splitCompactLedgerDescription(rawDesc = '', ref = '') {
    const s = String(rawDesc || '').trim();
    const parenMatch = s.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
    if (parenMatch) {
        const title = parenMatch[1].trim().replace(/\b(\w+)\s+\1\b/gi, '$1');
        const sub = parenMatch[2].replace(/,\s*/g, ' · ').trim();
        return { title: title || '-', sub };
    }
    return {
        title: s.replace(/\b(\w+)\s+\1\b/gi, '$1') || '-',
        sub: String(ref || '').trim()
    };
}

export function renderLedgerView(container, ctx) {
    const { state } = ctx;
    let selectedCust = ctx.selectedCustomerId || 'ALL';

    container.innerHTML = `
        <div class="p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/15 shadow-sm space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h2 class="text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
                        <span class="material-symbols-outlined text-blue-500">menu_book</span>
                        Customer EMI Ledger
                        <span id="ldg-count-badge" class="px-2 py-0.5 rounded-[4px] bg-blue-500/15 text-blue-500 text-[11px] font-mono font-bold"></span>
                    </h2>
                    <p id="ldg-totals-line" class="text-[11px] text-slate-500 font-semibold mt-0.5"></p>
                </div>
                <select id="ldg-cust-sel" class="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-bold w-full sm:w-auto sm:min-w-[240px] max-w-full min-w-0">
                    <option value="ALL">All Customers & Accounts</option>
                    ${state.customers.map(c => `<option value="${esc(c.id)}" ${c.id === selectedCust ? 'selected' : ''}>${esc(c.name)} (${esc(c.customerId)})</option>`).join('')}
                </select>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-left text-xs border-collapse">
                    <thead>
                        <tr class="border-b border-slate-200 dark:border-white/10 text-[10px] uppercase text-slate-500 whitespace-nowrap">
                            <th class="py-2.5 px-2.5 w-10 text-center">#</th>
                            <th class="py-2.5 px-2.5">Date</th>
                            <th class="py-2.5 px-2.5">Customer / Loan</th>
                            <th class="py-2.5 px-2.5 text-center">Entry Type</th>
                            <th class="py-2.5 px-2.5">Description / Ref</th>
                            <th class="py-2.5 px-2.5 text-right">Debit</th>
                            <th class="py-2.5 px-2.5 text-right">Credit</th>
                            <th class="py-2.5 px-2.5 text-right">Balance</th>
                        </tr>
                    </thead>
                    <tbody id="ldg-tbody" class="divide-y divide-slate-100 dark:divide-white/5 font-mono"></tbody>
                </table>
            </div>
        </div>
    `;

    const customerMap = new Map((state.customers || []).map(c => [c.id, c]));
    const draw = () => {
        const custId = document.getElementById('ldg-cust-sel').value;
        const rows = state.ledger.filter(l => custId === 'ALL' || l.customerId === custId);
        const totalDebit = rows.reduce((s, r) => s + Number(r.debit || 0), 0);
        const totalCredit = rows.reduce((s, r) => s + Number(r.credit || 0), 0);

        const countEl = document.getElementById('ldg-count-badge');
        const totalsEl = document.getElementById('ldg-totals-line');
        if (countEl) countEl.textContent = `${rows.length}`;
        if (totalsEl) {
            totalsEl.innerHTML = `Total Debit: <span class="text-rose-500 font-mono font-bold">${formatINR(totalDebit)}</span> · Total Credit: <span class="text-emerald-500 font-mono font-bold">${formatINR(totalCredit)}</span>`;
        }

        const tbody = document.getElementById('ldg-tbody');
        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="8" class="py-10 text-center text-slate-400 font-sans font-bold">No ledger entries recorded.</td></tr>`;
            return;
        }
        tbody.innerHTML = rows.map((l, idx) => {
            const custObj = customerMap.get(l.customerId);
            const { title: descTitle, sub: descSub } = splitCompactLedgerDescription(l.description, l.referenceNo || l.receiptNo || '');
            return `
            <tr class="hover:bg-blue-500/5 transition-colors">
                <td class="py-2.5 px-2.5 text-center font-mono font-bold text-slate-400 whitespace-nowrap">${idx + 1}</td>
                <td class="py-2.5 px-2.5 whitespace-nowrap font-mono">${esc(l.date)}</td>
                <td class="py-2.5 px-2.5 font-sans whitespace-nowrap">
                    <div class="flex items-center gap-2.5">
                        ${renderCustomerAvatar(custObj, l.customerName)}
                        <div>
                            <div class="font-bold text-slate-900 dark:text-white leading-tight">${esc(l.customerName)}</div>
                            <div class="text-[10px] text-slate-500 leading-tight mt-0.5 font-mono">${esc(l.accountCode)}</div>
                        </div>
                    </div>
                </td>
                <td class="py-2.5 px-2.5 text-center whitespace-nowrap">
                    <span class="w-[116px] h-[26px] inline-flex items-center justify-center rounded-[4px] text-[10px] font-black tracking-wide ${formatLedgerEntryBadge(l.type)}">${esc(l.type)}</span>
                </td>
                <td class="py-2.5 px-2.5 font-sans whitespace-nowrap">
                    <div class="text-xs font-semibold text-slate-800 dark:text-slate-100 leading-tight max-w-[380px] truncate" title="${esc(l.description)}">${esc(descTitle)}</div>
                    ${descSub ? `<div class="text-[10px] text-slate-500 dark:text-slate-400 font-mono leading-tight mt-0.5 max-w-[380px] truncate" title="${esc(descSub)}">${esc(descSub)}</div>` : ''}
                </td>
                <td class="py-2.5 px-2.5 text-right text-rose-500 font-bold whitespace-nowrap">${l.debit ? formatINR(l.debit) : '-'}</td>
                <td class="py-2.5 px-2.5 text-right text-emerald-500 font-bold whitespace-nowrap">${l.credit ? formatINR(l.credit) : '-'}</td>
                <td class="py-2.5 px-2.5 text-right font-black whitespace-nowrap">${formatINR(l.runningBalance)}</td>
            </tr>
        `;
        }).join('');
    };
    draw();
    document.getElementById('ldg-cust-sel')?.addEventListener('change', draw);
}

// ==================== 10. PAYMENT RECEIPTS ====================
export function renderReceiptsView(container, ctx) {
    const { state, reloadAll } = ctx;
    const isAdmin = getCurrentUserContext().isAdmin;
    container.innerHTML = `
        <div class="p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/15 shadow-sm space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <h2 class="text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
                    <span class="material-symbols-outlined text-blue-500">receipt</span>
                    Payment Receipts (${state.receipts.length})
                </h2>
                <input id="rcpt-search" type="search" placeholder="Search receipt #, customer, loan..." class="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-semibold w-full sm:w-60">
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-left text-[11px] sm:text-xs border-collapse whitespace-nowrap">
                    <thead>
                        <tr class="border-b border-slate-200 dark:border-white/10 text-[10px] uppercase text-slate-500">
                            <th class="py-1.5 px-2 w-8 text-center">#</th>
                            <th class="py-1.5 px-2">Receipt / Date</th>
                            <th class="py-1.5 px-2">Customer / Account</th>
                            <th class="py-1.5 px-2">Mode</th>
                            <th class="py-1.5 px-2 text-right">Amount Paid</th>
                            <th class="py-1.5 px-2 text-right">Actions</th>
                        </tr>
                    </thead>
                    <tbody id="rcpt-tbody" class="divide-y divide-slate-100 dark:divide-white/5"></tbody>
                </table>
            </div>
        </div>
    `;

    const rcptCustomerMap = new Map((state.customers || []).map(c => [c.id, c]));
    const draw = (q = '') => {
        const term = q.trim().toLowerCase();
        const rows = state.receipts.filter(r => !term || `${r.receiptNo} ${r.customerName} ${r.accountCode} ${r.mode}`.toLowerCase().includes(term));
        const tbody = document.getElementById('rcpt-tbody');
        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="6" class="py-8 text-center text-slate-400 font-bold">No receipts issued yet.</td></tr>`;
            return;
        }
        tbody.innerHTML = rows.map((r, idx) => {
            const custObj = rcptCustomerMap.get(r.customerId);
            return `
            <tr class="hover:bg-blue-500/5">
                <td class="py-1.5 px-2 text-center font-mono font-bold text-slate-400">${idx + 1}</td>
                <td class="py-1.5 px-2 leading-tight">
                    <div class="font-mono font-black text-blue-500">${esc(r.receiptNo)}</div>
                    <div class="text-[10px] font-mono text-slate-500">${esc(r.paymentDate)}</div>
                </td>
                <td class="py-1.5 px-2 leading-tight">
                    <div class="flex items-center gap-2">
                        ${renderCustomerAvatar(custObj, r.customerName, '', 'size-7')}
                        <div class="min-w-0">
                            <div class="font-bold truncate">${esc(r.customerName)}</div>
                            <div class="text-[10px] text-slate-500 truncate">${esc(r.accountCode)} · ${esc(r.productName)}</div>
                        </div>
                    </div>
                </td>
                <td class="py-1.5 px-2"><span class="px-2 py-0.5 rounded text-[10px] font-black bg-slate-100 dark:bg-slate-800">${esc(r.mode)}${r.onlineAccount ? ` · ${esc(r.onlineAccount)}` : ''}</span></td>
                <td class="py-1.5 px-2 text-right font-mono font-black text-emerald-500">${formatINR(r.amount)}</td>
                <td class="py-1.5 px-2 text-right space-x-1 whitespace-nowrap">
                    <button data-open-rcpt="${esc(r.receiptNo)}" class="px-2 py-1 rounded-lg bg-blue-600 text-white text-[10px] font-bold cursor-pointer">View / Print</button>
                    <button data-dl-rcpt="${esc(r.receiptNo)}" class="px-2 py-1 rounded-lg bg-emerald-600 text-white text-[10px] font-bold cursor-pointer">PDF</button>
                    ${isAdmin && r.paymentId ? `<button data-del-rcpt-pay="${esc(r.paymentId)}" class="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-500 hover:bg-rose-600 hover:text-white text-[10px] font-bold cursor-pointer">Delete</button>` : ''}
                </td>
            </tr>
        `;
        }).join('');

        tbody.querySelectorAll('[data-open-rcpt]').forEach(b => {
            b.onclick = () => {
                const rcpt = state.receipts.find(x => x.receiptNo === b.dataset.openRcpt);
                if (rcpt) showReceiptModal(rcpt);
            };
        });
        tbody.querySelectorAll('[data-dl-rcpt]').forEach(b => {
            b.onclick = () => {
                const rcpt = state.receipts.find(x => x.receiptNo === b.dataset.dlRcpt);
                if (rcpt) downloadReceiptPdf(rcpt);
            };
        });
        tbody.querySelectorAll('[data-del-rcpt-pay]').forEach(b => {
            b.onclick = async () => {
                const conf = await Swal.fire({
                    icon: 'warning',
                    title: 'Delete Receipt & Payment?',
                    text: 'Deletes this receipt, its payment record, ledger entry, AND rolls back the Daily Txn + Cash/Online balance.',
                    showCancelButton: true,
                    confirmButtonColor: '#e11d48',
                    confirmButtonText: 'Delete Receipt & Daily Txn'
                });
                if (!conf.isConfirmed) return;
                b.disabled = true;
                try {
                    await adminDeleteEmiPayment(b.dataset.delRcptPay, 'Admin deleted receipt & trial payment');
                    await reloadAll();
                    Swal.fire({ icon: 'success', title: 'Receipt & Daily Txn Deleted', timer: 1400, showConfirmButton: false });
                    renderReceiptsView(container, ctx);
                } catch (err) {
                    b.disabled = false;
                    Swal.fire('Delete Failed', err.message, 'error');
                }
            };
        });
    };
    draw();
    document.getElementById('rcpt-search')?.addEventListener('input', (e) => draw(e.target.value));
}

// ==================== 11. EMI REPORTS (EXCEL & PDF) ====================
export function renderReportsView(container, ctx) {
    const { state } = ctx;
    const today = formatDateISO(new Date());
    const monthStart = today.slice(0, 7) + '-01';
    let reportTab = 'DAILY';
    let currentRows = [];
    let currentCols = [];

    const repTabBaseCls = 'rep-tab-btn px-1.5 sm:px-3 py-1.5 rounded-lg sm:rounded-xl font-bold cursor-pointer whitespace-nowrap truncate text-center';
    container.innerHTML = `
        <div class="p-3 sm:p-4 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/15 shadow-sm space-y-2.5 sm:space-y-3">
            <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                <div class="grid grid-cols-4 sm:flex gap-1 sm:gap-1.5 w-full lg:w-auto text-[10px] sm:text-xs">
                    <button data-rep-tab="DAILY" class="${repTabBaseCls} bg-blue-600 text-white"><span class="sm:hidden">Daily</span><span class="hidden sm:inline">Daily Report</span></button>
                    <button data-rep-tab="MONTHLY" class="${repTabBaseCls} bg-slate-100 dark:bg-slate-800"><span class="sm:hidden">Monthly</span><span class="hidden sm:inline">Monthly Report</span></button>
                    <button data-rep-tab="CUSTOMER" class="${repTabBaseCls} bg-slate-100 dark:bg-slate-800"><span class="sm:hidden">Customer</span><span class="hidden sm:inline">Customer-wise</span></button>
                    <button data-rep-tab="PRODUCT" class="${repTabBaseCls} bg-slate-100 dark:bg-slate-800"><span class="sm:hidden">Product</span><span class="hidden sm:inline">Product-wise</span></button>
                </div>
                <div class="flex flex-nowrap items-center gap-1.5 w-full lg:w-auto text-[11px] sm:text-xs">
                    <input id="rep-from" type="date" value="${monthStart}" class="flex-1 min-w-0 sm:w-auto rounded-lg sm:rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2 py-1.5 text-[11px] sm:text-xs font-semibold">
                    <span class="text-slate-400 text-[10px] shrink-0">to</span>
                    <input id="rep-to" type="date" value="${today}" class="flex-1 min-w-0 sm:w-auto rounded-lg sm:rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2 py-1.5 text-[11px] sm:text-xs font-semibold">
                </div>
            </div>
            <div class="flex items-center justify-between gap-2">
                <div id="rep-summary" class="flex flex-wrap gap-2 text-[11px] sm:text-xs font-mono min-w-0"></div>
                <div class="flex items-center gap-1.5 shrink-0 text-xs">
                    <button id="rep-excel-btn" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer">Excel</button>
                    <button id="rep-pdf-btn" class="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold cursor-pointer">Pdf</button>
                </div>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-left text-[11px] sm:text-xs border-collapse whitespace-nowrap">
                    <thead id="rep-thead"></thead>
                    <tbody id="rep-tbody" class="divide-y divide-slate-100 dark:divide-white/5"></tbody>
                </table>
            </div>
        </div>
    `;

    const build = () => {
        const from = document.getElementById('rep-from').value;
        const to = document.getElementById('rep-to').value;
        const validPays = state.payments.filter(p => !p.isReversal && p.status !== 'REVERSED' && (!from || p.paymentDate >= from) && (!to || p.paymentDate <= to));

        if (reportTab === 'DAILY') {
            currentCols = ['Receipt No', 'Date', 'Account', 'Customer', 'Mode', 'Principal', 'Interest', 'Total'];
            currentRows = validPays.map(p => [p.receiptNo || p.paymentId, p.paymentDate, p.accountCode, p.customerName, p.mode, round2(p.allocatedPrincipal), round2(p.allocatedInterest), round2(p.amount)]);
            const totalAmt = round2(validPays.reduce((s, p) => s + Number(p.amount || 0), 0));
            document.getElementById('rep-summary').innerHTML = `<span class="px-3 py-1 rounded-lg bg-emerald-500/15 text-emerald-500 font-black">Collections (${validPays.length}): ${formatINR(totalAmt)}</span>`;
        } else if (reportTab === 'MONTHLY') {
            const byMonth = new Map();
            state.payments.filter(p => !p.isReversal && p.status !== 'REVERSED').forEach(p => {
                const m = String(p.paymentDate || '').slice(0, 7) || 'Unknown';
                if (!byMonth.has(m)) byMonth.set(m, { month: m, count: 0, cash: 0, digital: 0, prin: 0, int: 0, total: 0 });
                const g = byMonth.get(m);
                g.count++;
                if (p.mode === 'CASH') g.cash = round2(g.cash + p.amount);
                else g.digital = round2(g.digital + p.amount);
                g.prin = round2(g.prin + (p.allocatedPrincipal || 0));
                g.int = round2(g.int + (p.allocatedInterest || 0));
                g.total = round2(g.total + p.amount);
            });
            currentCols = ['Month', 'Receipts', 'Cash', 'Online', 'Principal', 'Interest', 'Total Collected'];
            currentRows = Array.from(byMonth.values()).sort((a, b) => b.month.localeCompare(a.month))
                .map(g => [g.month, g.count, g.cash, g.digital, g.prin, g.int, g.total]);
            document.getElementById('rep-summary').innerHTML = `<span class="px-3 py-1 rounded-lg bg-blue-500/15 text-blue-500 font-black">Months Covered: ${currentRows.length}</span>`;
        } else if (reportTab === 'CUSTOMER') {
            const byCust = new Map();
            state.accounts.forEach(a => {
                if (!byCust.has(a.customerId)) byCust.set(a.customerId, { code: a.customerCode, name: a.customerName, mobile: a.customerMobile, loans: 0, financed: 0, paid: 0, outstanding: 0 });
                const g = byCust.get(a.customerId);
                g.loans++;
                g.financed = round2(g.financed + Number(a.financePrincipal || 0));
                g.paid = round2(g.paid + Number(a.paidTotal || 0));
                g.outstanding = round2(g.outstanding + Number(a.outstandingTotal || 0));
            });
            currentCols = ['Customer ID', 'Customer Name', 'Mobile', 'Loans', 'Financed Principal', 'Paid Total', 'Outstanding'];
            currentRows = Array.from(byCust.values()).map(g => [g.code, g.name, g.mobile, g.loans, g.financed, g.paid, g.outstanding]);
            document.getElementById('rep-summary').innerHTML = `<span class="px-3 py-1 rounded-lg bg-blue-500/15 text-blue-500 font-black">Financed Customers: ${currentRows.length}</span>`;
        } else {
            currentCols = ['Account', 'Product', 'IMEI / Serial', 'Customer', 'Financed Principal', 'Total Payable', 'Paid', 'Status'];
            currentRows = state.accounts.map(a => [a.accountId, a.productName, a.productImei || '-', a.customerName, round2(a.financePrincipal), round2(a.totalPayable), round2(a.paidTotal), a.status]);
            document.getElementById('rep-summary').innerHTML = `<span class="px-3 py-1 rounded-lg bg-indigo-500/15 text-indigo-400 font-black">Financed Products: ${currentRows.length}</span>`;
        }

        document.getElementById('rep-thead').innerHTML = `<tr class="border-b border-slate-200 dark:border-white/10 text-[10px] uppercase text-slate-500">${currentCols.map(c => `<th class="py-1.5 px-2">${esc(c)}</th>`).join('')}</tr>`;
        document.getElementById('rep-tbody').innerHTML = currentRows.length === 0
            ? `<tr><td colspan="${currentCols.length}" class="py-8 text-center text-slate-400 font-bold">No records in selected filter range.</td></tr>`
            : currentRows.map(r => `<tr class="hover:bg-blue-500/5">${r.map(v => `<td class="py-1.5 px-2">${esc(v)}</td>`).join('')}</tr>`).join('');
    };

    build();
    container.querySelectorAll('.rep-tab-btn').forEach(b => {
        b.onclick = () => {
            reportTab = b.dataset.repTab;
            container.querySelectorAll('.rep-tab-btn').forEach(x => x.className = `${repTabBaseCls} bg-slate-100 dark:bg-slate-800`);
            b.className = `${repTabBaseCls} bg-blue-600 text-white`;
            build();
        };
    });
    document.getElementById('rep-from')?.addEventListener('change', build);
    document.getElementById('rep-to')?.addEventListener('change', build);

    document.getElementById('rep-excel-btn')?.addEventListener('click', () => {
        if (!window.XLSX) return Swal.fire('Excel Error', 'SheetJS XLSX library unavailable.', 'error');
        const ws = window.XLSX.utils.aoa_to_sheet([currentCols, ...currentRows]);
        const wb = window.XLSX.utils.book_new();
        window.XLSX.utils.book_append_sheet(wb, ws, reportTab);
        window.XLSX.writeFile(wb, `EMI_${reportTab}_Report_${today}.xlsx`);
    });

    document.getElementById('rep-pdf-btn')?.addEventListener('click', () => {
        if (!window.jspdf || !window.jspdf.jsPDF) return Swal.fire('PDF Error', 'jsPDF unavailable.', 'error');
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ orientation: 'landscape' });
        doc.setFontSize(14);
        doc.text(`BizPerform EMI ${reportTab} Report (${today})`, 14, 18);
        doc.autoTable({ startY: 26, head: [currentCols], body: currentRows, styles: { fontSize: 8 } });
        doc.save(`EMI_${reportTab}_Report_${today}.pdf`);
    });
}

// ==================== 12. EMI SETTINGS, AUDIT LOGS & BACKUP ====================
async function compressBrandingUpload(file, maxSide = 420) {
    if (!file) return '';
    const isPng = String(file.type || '').toLowerCase().includes('png');
    const rawDataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
    if (!rawDataUrl.startsWith('data:image/')) {
        throw new Error('Please upload a valid PNG/JPG image file.');
    }
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
            try {
                const nw = img.naturalWidth || img.width || maxSide;
                const nh = img.naturalHeight || img.height || maxSide;
                const ratio = Math.min(1, maxSide / Math.max(nw, nh));
                const w = Math.max(1, Math.round(nw * ratio));
                const h = Math.max(1, Math.round(nh * ratio));
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const c2d = canvas.getContext('2d');
                if (!isPng) {
                    c2d.fillStyle = '#ffffff';
                    c2d.fillRect(0, 0, w, h);
                }
                c2d.drawImage(img, 0, 0, w, h);
                resolve(isPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.86));
            } catch (e) {
                reject(e);
            }
        };
        img.onerror = () => reject(new Error('Selected branding image could not be decoded.'));
        img.src = rawDataUrl;
    });
}

export function renderSettingsView(container, ctx) {
    const { state, settings, reloadAll } = ctx;
    const isAdmin = getCurrentUserContext().isAdmin;
    const brandState = {
        financeLogoData: String(settings.financeLogoData || ''),
        financeSealData: String(settings.financeSealData || ''),
        financeSignatureData: String(settings.financeSignatureData || ''),
        financeSignatureDataPartner2: String(settings.financeSignatureDataPartner2 || ''),
        financePhotoDataPartner1: String(settings.financePhotoDataPartner1 || ''),
        financePhotoDataPartner2: String(settings.financePhotoDataPartner2 || '')
    };
    const renderBrandCard = (key, title, hint, fileId, prevId, clearBtnId) => {
        const currentVal = brandState[key];
        return `
            <div class="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 space-y-2">
                <div class="flex items-center justify-between gap-1">
                    <span class="text-[10px] font-black uppercase text-slate-700 dark:text-slate-200">${title}</span>
                    <span class="text-[9px] text-slate-400 font-semibold">${hint}</span>
                </div>
                <div id="${prevId}" class="h-24 rounded-lg border border-dashed border-slate-300 dark:border-white/20 bg-white flex items-center justify-center overflow-hidden p-1.5">
                    ${currentVal
                        ? `<img src="${esc(currentVal)}" alt="${esc(title)}" class="max-h-full max-w-full object-contain">`
                        : `<span class="text-[10px] text-slate-500 font-bold text-center">Not Uploaded (Default Used)</span>`}
                </div>
                <div class="grid grid-cols-2 gap-1.5">
                    <label class="h-[28px] inline-flex items-center justify-center rounded-[4px] bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-bold transition-colors ${isAdmin ? 'cursor-pointer' : 'opacity-50 pointer-events-none'}">
                        Upload
                        <input id="${fileId}" type="file" accept="image/*" ${isAdmin ? '' : 'disabled'} class="hidden">
                    </label>
                    <button type="button" id="${clearBtnId}" ${isAdmin ? '' : 'disabled'} class="h-[28px] inline-flex items-center justify-center rounded-[4px] bg-rose-500/15 text-rose-500 hover:bg-rose-600 hover:text-white text-[10px] font-bold transition-colors cursor-pointer">
                        Remove
                    </button>
                </div>
            </div>
        `;
    };

    container.innerHTML = `
        <div class="grid grid-cols-1 xl:grid-cols-12 gap-5">
            <form id="emi-settings-form" class="xl:col-span-6 p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/20 shadow-sm space-y-4 text-xs">
                <h2 class="text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                    <span class="material-symbols-outlined text-blue-500">settings</span>
                    EMI Configuration & Financial Rules
                </h2>
                ${!isAdmin ? `<div class="p-3 rounded-xl bg-amber-500/10 text-amber-500 font-bold">Read-only view: Admin permission required to modify settings.</div>` : ''}
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Business Name</label><input id="set-biz-name" type="text" value="${esc(settings.businessName)}" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-semibold"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Primary Mobile</label><input id="set-biz-phone" type="text" value="${esc(settings.businessPhone)}" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-semibold"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">2nd Mobile Number</label><input id="set-biz-phone2" type="text" value="${esc(settings.businessPhone2 ?? '7008422103')}" placeholder="7008422103" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-semibold"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Website</label><input id="set-biz-web" type="text" value="${esc(settings.businessWebsite ?? 'www.dnmobile.com')}" placeholder="www.dnmobile.com" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-semibold"></div>
                    <div class="sm:col-span-2"><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Business Email</label><input id="set-biz-email" type="email" value="${esc(settings.businessEmail ?? 'business@dnmobilefinance.com')}" placeholder="business@dnmobilefinance.com" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-semibold"></div>
                    <div class="sm:col-span-2"><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Business Address</label><input id="set-biz-addr" type="text" value="${esc(settings.businessAddress)}" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-semibold"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Shop GSTIN Number (15-Digit · Shown on GST Bill)</label><input id="set-gstin" type="text" value="${esc(settings.gstin || settings.regNumber || '')}" placeholder="e.g. 22ABCDE1234F1Z5" class="w-full rounded-xl border border-blue-500/30 dark:border-blue-400/30 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-mono font-bold uppercase"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">GST Bill Rate (% Incl.)</label><input id="set-gst-rate" type="number" min="0" max="28" step="0.1" value="${esc(settings.gstRate ?? 18)}" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-mono font-bold"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Default Interest Method</label><select id="set-int-type" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-semibold"><option value="REDUCING" ${settings.defaultInterestType==='REDUCING'?'selected':''}>Reducing Balance</option><option value="FLAT" ${settings.defaultInterestType==='FLAT'?'selected':''}>Flat Interest</option></select></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Default Rate Mode</label><select id="set-rate-mode" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-semibold"><option value="ANNUAL" ${settings.defaultRateMode==='ANNUAL'?'selected':''}>Annual %</option><option value="MONTHLY" ${settings.defaultRateMode==='MONTHLY'?'selected':''}>Monthly %</option></select></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Default Interest %</label><input id="set-rate" type="number" step="0.01" value="${esc(settings.defaultInterestRate)}" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-mono font-bold"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Default Tenure</label><input id="set-tenure" type="number" value="${esc(settings.defaultTenure)}" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-mono font-bold"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Foreclosure Fee %</label><input id="set-fore-pct" type="number" step="0.01" value="${esc(settings.foreclosureFeePercent)}" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-mono font-bold"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Grace Days</label><input id="set-grace" type="number" value="${esc(settings.graceDays)}" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-mono font-bold"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Default Documentation Fee (₹)</label><input id="set-fee-doc" type="number" min="0" step="1" value="${esc(settings.defaultDocumentationFee || 0)}" placeholder="100-200" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-mono font-bold"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Default Mobile Lock Fee (₹)</label><input id="set-fee-lock" type="number" min="0" step="1" value="${esc(settings.defaultDeviceLockFee || 0)}" placeholder="100-200" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-mono font-bold"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Default AutoPay Setup Fee (₹)</label><input id="set-fee-auto" type="number" min="0" step="1" value="${esc(settings.defaultAutoCollectionFee || 0)}" placeholder="50-100" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-mono font-bold"></div>
                    <div><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Default Processing Fee (₹)</label><input id="set-fee-proc" type="number" min="0" step="1" value="${esc(settings.defaultFinanceProcessingFee || 0)}" placeholder="100-200" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-mono font-bold"></div>
                    <div class="sm:col-span-2"><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Default Fee Collection Mode</label><select id="set-fee-treat" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-semibold"><option value="UPFRONT" ${(settings.defaultFeeTreatment || 'UPFRONT') === 'UPFRONT' ? 'selected' : ''}>Collect Upfront (Separate from Loan)</option><option value="FINANCE" ${settings.defaultFeeTreatment === 'FINANCE' ? 'selected' : ''}>Add to Finance Principal</option></select></div>
                    <div class="sm:col-span-2"><label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Receipt Footer Note</label><input id="set-footer" type="text" value="${esc(settings.receiptFooter)}" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-semibold"></div>
                </div>
                <div class="space-y-2">
                    <label class="flex items-center gap-2 font-bold"><input id="set-auto-cash" type="checkbox" ${settings.autoLinkDailyCash !== false ? 'checked' : ''} class="rounded text-blue-600"> Auto-link Cash EMI Collections & Payouts with Daily Record</label>
                    <label class="flex items-center gap-2 font-bold"><input id="set-staff-col" type="checkbox" ${settings.allowStaffCollection !== false ? 'checked' : ''} class="rounded text-blue-600"> Allow Staff users to record EMI collections</label>
                </div>

                <!-- Finance Branding: Custom Logo, Official Seal & Partner Signatures + Photos -->
                <div class="p-3.5 rounded-xl bg-blue-500/5 border border-blue-500/20 space-y-3">
                    <div class="flex flex-wrap items-center justify-between gap-1">
                        <span class="text-[11px] font-black uppercase tracking-wider text-blue-500 flex items-center gap-1.5">
                            <span class="material-symbols-outlined text-base">verified</span>
                            Finance PDF Branding (Logo, Seal, Signatures &amp; Photos)
                        </span>
                        <span class="text-[10px] text-slate-400 font-semibold">Signature &amp; photo match selected Authorized Signatory on Agreement &amp; Receipts</span>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                            <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Partner 1 Name (Authorized Signatory)</label>
                            <input id="set-partner1-name" type="text" value="${esc(settings.partner1Name || 'Parsuram Naik')}" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold">
                        </div>
                        <div>
                            <label class="block text-[9px] font-black uppercase text-slate-500 mb-0.5">Partner 2 Name (Authorized Signatory)</label>
                            <input id="set-partner2-name" type="text" value="${esc(settings.partner2Name || 'Ramesh Kumar Dalai')}" class="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold">
                        </div>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        ${renderBrandCard('financeLogoData', 'Finance Logo', 'Replaces DN', 'set-brand-logo-inp', 'set-brand-logo-prev', 'set-brand-logo-clr')}
                        ${renderBrandCard('financeSealData', 'Official Seal', 'Stamp PNG', 'set-brand-seal-inp', 'set-brand-seal-prev', 'set-brand-seal-clr')}
                        ${renderBrandCard('financeSignatureData', 'Partner 1 Sign', esc(settings.partner1Name || 'Parsuram Naik'), 'set-brand-sig-inp', 'set-brand-sig-prev', 'set-brand-sig-clr')}
                        ${renderBrandCard('financePhotoDataPartner1', 'Partner 1 Photo', esc(settings.partner1Name || 'Parsuram Naik'), 'set-brand-photo1-inp', 'set-brand-photo1-prev', 'set-brand-photo1-clr')}
                        ${renderBrandCard('financeSignatureDataPartner2', 'Partner 2 Sign', esc(settings.partner2Name || 'Ramesh Kumar Dalai'), 'set-brand-sig2-inp', 'set-brand-sig2-prev', 'set-brand-sig2-clr')}
                        ${renderBrandCard('financePhotoDataPartner2', 'Partner 2 Photo', esc(settings.partner2Name || 'Ramesh Kumar Dalai'), 'set-brand-photo2-inp', 'set-brand-photo2-prev', 'set-brand-photo2-clr')}
                    </div>
                </div>

                <!-- Safe EMI Locker Configuration -->
                <div class="p-3.5 rounded-xl bg-amber-500/5 border border-amber-500/20 space-y-3">
                    <div class="flex items-center justify-between">
                        <span class="text-[11px] font-black uppercase tracking-wider text-amber-500 flex items-center gap-1.5">
                            <span class="material-symbols-outlined text-base">phonelink_lock</span>
                            Safe EMI Locker Settings
                        </span>
                        <label class="flex items-center gap-1.5 font-bold cursor-pointer">
                            <input id="set-locker-enabled" type="checkbox" ${settings.lockerEnabled !== false ? 'checked' : ''} class="rounded text-amber-500">
                            <span>Enabled</span>
                        </label>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                            <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Locker App / Provider Name</label>
                            <input id="set-locker-provider" type="text" value="${esc(settings.lockerProvider || 'Safe EMI Locker')}" placeholder="Safe EMI Locker" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-3 py-2 font-semibold">
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Auto-Lock Overdue Grace (Days)</label>
                            <input id="set-locker-auto-days" type="number" min="0" value="${esc(settings.lockerAutoLockOverdueDays ?? 5)}" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-3 py-2 font-mono font-bold">
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Locker Panel / Portal URL</label>
                            <input id="set-locker-portal-url" type="url" value="${esc(settings.lockerPortalUrl || '')}" placeholder="https://locker-panel.example.com" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-3 py-2 font-mono">
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Merchant / License Key</label>
                            <input id="set-locker-merchant-key" type="text" value="${esc(settings.lockerMerchantKey || '')}" placeholder="Optional Merchant Key" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-3 py-2 font-mono">
                        </div>
                    </div>
                    <label class="flex items-center gap-2 font-bold">
                        <input id="set-locker-warn" type="checkbox" ${settings.lockerWarnBeforeDisburse !== false ? 'checked' : ''} class="rounded text-amber-500">
                        Auto-check Safe EMI Locker registration during Finance creation
                    </label>
                </div>
                <!-- WhatsApp Notification (AiSensy API Campaign) -->
                <div class="p-3.5 rounded-xl bg-emerald-500/5 border border-emerald-500/25 space-y-3">
                    <div class="flex items-center justify-between gap-2">
                        <span class="text-[11px] font-black uppercase tracking-wider text-emerald-500 flex items-center gap-1.5">
                            <span class="material-symbols-outlined text-base">chat</span>
                            WhatsApp Notification (AiSensy Campaign)
                        </span>
                        <label class="flex items-center gap-1.5 font-bold cursor-pointer">
                            <input id="set-aisensy-enabled" type="checkbox" ${settings.aisensyEnabled ? 'checked' : ''} ${!isAdmin ? 'disabled' : ''} class="rounded text-emerald-500">
                            <span>Auto-Send Campaigns</span>
                        </label>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                            <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">AiSensy API Key</label>
                            <div class="relative">
                                <input id="set-aisensy-key" type="password" value="${isAdmin ? esc(settings.aisensyApiKey || '') : (settings.aisensyApiKey ? '••••••••••••' : '')}" ${!isAdmin ? 'disabled' : ''} placeholder="Paste AiSensy API Key" autocomplete="off" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 pl-3 pr-9 py-2 font-mono">
                                ${isAdmin ? `<button type="button" id="set-aisensy-key-toggle" class="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-emerald-500 flex items-center justify-center" title="Show/Hide Key"><span class="material-symbols-outlined text-base">visibility</span></button>` : ''}
                            </div>
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Phase 1: Loan Approved Campaign</label>
                            <input id="set-aisensy-approved-campaign" type="text" value="${esc(settings.aisensyApprovedCampaignName || '')}" ${!isAdmin ? 'disabled' : ''} placeholder="e.g. loan_approved" autocomplete="off" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-3 py-2 font-mono font-semibold">
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">Phase 2: Loan Disbursed Campaign</label>
                            <input id="set-aisensy-disbursed-campaign" type="text" value="${esc(settings.aisensyDisbursedCampaignName || '')}" ${!isAdmin ? 'disabled' : ''} placeholder="e.g. loan_disbursed" autocomplete="off" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-3 py-2 font-mono font-semibold">
                        </div>
                        <div>
                            <label class="block text-[10px] font-black uppercase text-slate-500 mb-1">EMI Paid Campaign</label>
                            <input id="set-aisensy-campaign" type="text" value="${esc(settings.aisensyCampaignName || '')}" ${!isAdmin ? 'disabled' : ''} placeholder="e.g. emi_payment_successful" autocomplete="off" class="w-full rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-3 py-2 font-mono font-semibold">
                        </div>
                    </div>
                    <div class="px-2.5 py-2 rounded-lg bg-slate-100/80 dark:bg-slate-800/70 border border-slate-200 dark:border-white/10 text-[10px] font-mono text-slate-500 dark:text-slate-400 space-y-0.5">
                        <div><b class="text-amber-500">Approved {{1..5}}:</b> Name · Amount · Loan ID · Product &amp; EMI Plan · Approval Date</div>
                        <div><b class="text-blue-400">Disbursed {{1..5}}:</b> Name · Disbursed Amt · Disbursed Date · Loan ID · 1st EMI Due</div>
                        <div><b class="text-emerald-500">EMI Paid {{1..5}}:</b> Name · Paid Amt · Payment Date · Loan ID · Remaining EMIs</div>
                    </div>
                    ${isAdmin ? `
                        <div class="flex flex-wrap items-center gap-2 pt-1">
                            <select id="set-aisensy-test-type" class="rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs font-bold">
                                <option value="LOAN_APPROVED">Test: Loan Approved</option>
                                <option value="LOAN_DISBURSED">Test: Loan Disbursed</option>
                                <option value="EMI_PAID" selected>Test: EMI Paid</option>
                            </select>
                            <input id="set-aisensy-test-phone" type="tel" placeholder="Test Mobile (e.g. 7008422103)" class="flex-1 min-w-[160px] rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-xs font-semibold">
                            <button type="button" id="set-aisensy-test-btn" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                                <span class="material-symbols-outlined text-sm">send</span>
                                <span>Send Test WhatsApp</span>
                            </button>
                        </div>
                    ` : ''}
                </div>
                ${isAdmin ? `<button type="submit" class="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black cursor-pointer">Save EMI Settings</button>` : ''}
            </form>

            <!-- Security Vault, Database Backup & Audit Logs -->
            <div class="xl:col-span-6 flex flex-col space-y-5 text-xs">
                <div class="p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/20 shadow-sm space-y-3">
                    <h3 class="text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                        <span class="material-symbols-outlined text-emerald-500">backup</span>
                        Security Vault & Database Backups
                    </h3>
                    <div class="flex flex-wrap gap-2">
                        <button id="emi-backup-btn" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black cursor-pointer">Download Full EMI Backup (JSON)</button>
                        <label class="px-4 py-2 rounded-xl bg-amber-500/15 text-amber-500 hover:bg-amber-500 hover:text-white font-black cursor-pointer">
                            Restore Backup JSON
                            <input id="emi-restore-inp" type="file" accept=".json" class="hidden">
                        </label>
                    </div>
                    <div class="pt-2 border-t border-slate-200 dark:border-white/10 flex gap-2">
                        <input id="emi-vault-key-inp" type="password" placeholder="Local Encryption Vault Key (min 6 chars)" class="flex-1 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 font-mono">
                        <button id="emi-vault-key-btn" class="px-4 py-2 rounded-xl bg-slate-800 text-white font-bold cursor-pointer">Set Vault Key</button>
                    </div>
                    ${isAdmin ? `
                        <div class="pt-3 border-t border-rose-500/20 flex flex-wrap items-center justify-between gap-2">
                            <div class="text-[11px] text-rose-500 font-bold">Trial Cleanup (Admin): Wipes all test Customers, Loans, Receipts & linked Daily Txns.</div>
                            <button id="emi-clear-trial-btn" type="button" class="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black cursor-pointer">Clear All Trial EMI Data</button>
                        </div>
                    ` : ''}
                </div>

                <div class="p-5 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/15 shadow-sm space-y-3 flex-1 flex flex-col min-h-0">
                    <h3 class="text-sm font-black uppercase text-slate-900 dark:text-white shrink-0">Audit Trail (Latest ${state.auditLogs.length})</h3>
                    <div class="flex-1 min-h-[520px] max-h-[820px] overflow-y-auto space-y-2 pr-1">
                        ${state.auditLogs.length === 0 ? '<p class="text-slate-400">No audit events recorded yet.</p>' : state.auditLogs.map(a => `
                            <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-white/5">
                                <div class="flex justify-between font-bold"><span class="text-blue-500">${esc(a.action)}</span><span class="text-[10px] text-slate-400 font-mono">${esc(String(a.timestamp || '').slice(0, 19).replace('T', ' '))}</span></div>
                                <div class="text-[11px] text-slate-700 dark:text-slate-200">${esc(a.summary)}</div>
                                <div class="text-[10px] text-slate-500">By: ${esc(a.actor)} (${esc(a.actorRole)})</div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            </div>
        </div>
    `;

    const wireBrandPicker = (key, title, fileId, prevId, clearBtnId) => {
        const refreshPrev = () => {
            const box = document.getElementById(prevId);
            if (!box) return;
            box.innerHTML = brandState[key]
                ? `<img src="${esc(brandState[key])}" alt="${esc(title)}" class="max-h-full max-w-full object-contain">`
                : `<span class="text-[10px] text-slate-500 font-bold text-center">Not Uploaded (Default Used)</span>`;
        };
        document.getElementById(fileId)?.addEventListener('change', async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            try {
                brandState[key] = await compressBrandingUpload(f, 420);
                refreshPrev();
            } catch (err) {
                Swal.fire('Image Error', err.message, 'error');
            }
        });
        document.getElementById(clearBtnId)?.addEventListener('click', () => {
            brandState[key] = '';
            const inp = document.getElementById(fileId);
            if (inp) inp.value = '';
            refreshPrev();
        });
    };
    wireBrandPicker('financeLogoData', 'Finance Logo', 'set-brand-logo-inp', 'set-brand-logo-prev', 'set-brand-logo-clr');
    wireBrandPicker('financeSealData', 'Business Seal / Stamp', 'set-brand-seal-inp', 'set-brand-seal-prev', 'set-brand-seal-clr');
    wireBrandPicker('financeSignatureData', 'Partner 1 Signature', 'set-brand-sig-inp', 'set-brand-sig-prev', 'set-brand-sig-clr');
    wireBrandPicker('financePhotoDataPartner1', 'Partner 1 Photo', 'set-brand-photo1-inp', 'set-brand-photo1-prev', 'set-brand-photo1-clr');
    wireBrandPicker('financeSignatureDataPartner2', 'Partner 2 Signature', 'set-brand-sig2-inp', 'set-brand-sig2-prev', 'set-brand-sig2-clr');
    wireBrandPicker('financePhotoDataPartner2', 'Partner 2 Photo', 'set-brand-photo2-inp', 'set-brand-photo2-prev', 'set-brand-photo2-clr');

    document.getElementById('emi-settings-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            const savedSettings = await saveEmiSettings({
                businessName: document.getElementById('set-biz-name').value.trim(),
                businessPhone: document.getElementById('set-biz-phone').value.trim(),
                businessPhone2: (document.getElementById('set-biz-phone2')?.value || '').trim(),
                businessWebsite: (document.getElementById('set-biz-web')?.value || '').trim(),
                businessEmail: (document.getElementById('set-biz-email')?.value || '').trim(),
                businessAddress: document.getElementById('set-biz-addr').value.trim(),
                gstin: (document.getElementById('set-gstin')?.value || '').trim().toUpperCase(),
                gstRate: Number(document.getElementById('set-gst-rate')?.value ?? 18),
                defaultInterestType: document.getElementById('set-int-type').value,
                defaultRateMode: document.getElementById('set-rate-mode').value,
                defaultInterestRate: Number(document.getElementById('set-rate').value || 0),
                defaultTenure: parseInt(document.getElementById('set-tenure').value || 12, 10),
                foreclosureFeePercent: Number(document.getElementById('set-fore-pct').value || 0),
                graceDays: parseInt(document.getElementById('set-grace').value || 0, 10),
                defaultDocumentationFee: Number(document.getElementById('set-fee-doc').value || 0),
                defaultDeviceLockFee: Number(document.getElementById('set-fee-lock').value || 0),
                defaultAutoCollectionFee: Number(document.getElementById('set-fee-auto').value || 0),
                defaultFinanceProcessingFee: Number(document.getElementById('set-fee-proc').value || 0),
                defaultFeeTreatment: document.getElementById('set-fee-treat').value,
                receiptFooter: document.getElementById('set-footer').value.trim(),
                autoLinkDailyCash: document.getElementById('set-auto-cash').checked,
                allowStaffCollection: document.getElementById('set-staff-col').checked,
                lockerEnabled: document.getElementById('set-locker-enabled').checked,
                lockerProvider: document.getElementById('set-locker-provider').value.trim() || 'Safe EMI Locker',
                lockerAutoLockOverdueDays: parseInt(document.getElementById('set-locker-auto-days').value || 5, 10),
                lockerPortalUrl: document.getElementById('set-locker-portal-url').value.trim(),
                lockerMerchantKey: document.getElementById('set-locker-merchant-key').value.trim(),
                lockerWarnBeforeDisburse: document.getElementById('set-locker-warn').checked,
                aisensyEnabled: Boolean(document.getElementById('set-aisensy-enabled')?.checked),
                ...(isAdmin ? {
                    aisensyApiKey: (document.getElementById('set-aisensy-key')?.value || '').trim(),
                    aisensyCampaignName: (document.getElementById('set-aisensy-campaign')?.value || '').trim(),
                    aisensyApprovedCampaignName: (document.getElementById('set-aisensy-approved-campaign')?.value || '').trim(),
                    aisensyDisbursedCampaignName: (document.getElementById('set-aisensy-disbursed-campaign')?.value || '').trim()
                } : {}),
                partner1Name: (document.getElementById('set-partner1-name')?.value || 'Parsuram Naik').trim(),
                partner2Name: (document.getElementById('set-partner2-name')?.value || 'Ramesh Kumar Dalai').trim(),
                financeLogoData: brandState.financeLogoData,
                financeSealData: brandState.financeSealData,
                financeSignatureData: brandState.financeSignatureData,
                financeSignatureDataPartner2: brandState.financeSignatureDataPartner2,
                financePhotoDataPartner1: brandState.financePhotoDataPartner1,
                financePhotoDataPartner2: brandState.financePhotoDataPartner2
            });
            setAgreementBrandCache(savedSettings);
            await reloadAll();
            Swal.fire({
                icon: 'success',
                title: 'Settings & Branding Saved',
                text: 'New Agreements, Receipts & Reprinted Agreements will automatically use your uploaded Logo, Seal & Signature.',
                timer: 2000,
                showConfirmButton: false
            });
        } catch (err) {
            Swal.fire('Settings Error', err.message, 'error');
        }
    });

    const keyToggleBtn = document.getElementById('set-aisensy-key-toggle');
    if (keyToggleBtn) {
        keyToggleBtn.addEventListener('click', () => {
            const inp = document.getElementById('set-aisensy-key');
            if (!inp) return;
            const show = inp.type === 'password';
            inp.type = show ? 'text' : 'password';
            const icon = keyToggleBtn.querySelector('.material-symbols-outlined');
            if (icon) icon.textContent = show ? 'visibility_off' : 'visibility';
        });
    }

    const testWaBtn = document.getElementById('set-aisensy-test-btn');
    if (testWaBtn) {
        testWaBtn.addEventListener('click', async () => {
            const testType = document.getElementById('set-aisensy-test-type')?.value || 'EMI_PAID';
            const phone = (document.getElementById('set-aisensy-test-phone')?.value || '').trim();
            const apiKey = (document.getElementById('set-aisensy-key')?.value || '').trim();
            const campaignName = testType === 'LOAN_APPROVED'
                ? (document.getElementById('set-aisensy-approved-campaign')?.value || '').trim()
                : (testType === 'LOAN_DISBURSED'
                    ? (document.getElementById('set-aisensy-disbursed-campaign')?.value || '').trim()
                    : (document.getElementById('set-aisensy-campaign')?.value || '').trim());
            if (!apiKey || !campaignName) {
                Swal.fire('Missing Details', 'Enter both AiSensy API Key and the selected Campaign Name first.', 'warning');
                return;
            }
            if (!phone) {
                Swal.fire('Missing Mobile', 'Enter a test WhatsApp mobile number (e.g. 7008422103).', 'warning');
                return;
            }
            const orig = testWaBtn.innerHTML;
            testWaBtn.disabled = true;
            testWaBtn.innerHTML = '<span class="material-symbols-outlined text-sm animate-spin">sync</span><span>Sending...</span>';
            try {
                const todayIso = formatDateISO(new Date());
                let res;
                if (testType === 'LOAN_APPROVED') {
                    res = await triggerAisensyLoanApprovedCampaign({
                        customerName: 'Test Customer',
                        customerMobile: phone,
                        financePrincipal: 12000,
                        accountId: 'FIN-TEST-01',
                        productName: 'Realme 14 Lite',
                        tenure: 4,
                        installmentAmount: 3300,
                        approvedDate: todayIso
                    }, { isTest: true, aisensyEnabled: true, aisensyApiKey: apiKey, aisensyApprovedCampaignName: campaignName });
                } else if (testType === 'LOAN_DISBURSED') {
                    res = await triggerAisensyLoanDisbursedCampaign({
                        customerName: 'Test Customer',
                        customerMobile: phone,
                        financePrincipal: 12000,
                        accountId: 'FIN-TEST-01',
                        disbursedDate: todayIso,
                        firstDueDate: todayIso,
                        installmentAmount: 3300
                    }, { isTest: true, aisensyEnabled: true, aisensyApiKey: apiKey, aisensyDisbursedCampaignName: campaignName });
                } else {
                    res = await triggerAisensyEmiPaidCampaign({
                        customerName: 'Test Customer',
                        customerMobile: phone,
                        amount: 1500,
                        paymentDate: todayIso,
                        accountCode: 'FIN-TEST-01',
                        remainingEmisCount: 5
                    }, { isTest: true, aisensyEnabled: true, aisensyApiKey: apiKey, aisensyCampaignName: campaignName });
                }
                if (res.sent) {
                    Swal.fire({
                        icon: 'success',
                        title: 'Test Campaign Sent!',
                        text: `Triggered "${campaignName}" to ${res.destination} with sample values.`
                    });
                } else {
                    Swal.fire('Send Failed', res.error || 'AiSensy rejected the request. Check API Key and Campaign Name.', 'error');
                }
            } finally {
                testWaBtn.disabled = false;
                testWaBtn.innerHTML = orig;
            }
        });
    }

    document.getElementById('emi-backup-btn')?.addEventListener('click', async () => {
        try {
            const payload = await exportFullEmiBackup();
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `BizPerform_EMI_Backup_${formatDateISO(new Date())}.json`;
            a.click();
            URL.revokeObjectURL(url);
        } catch (err) {
            Swal.fire('Backup Error', err.message, 'error');
        }
    });

    document.getElementById('emi-restore-inp')?.addEventListener('change', async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        try {
            const json = JSON.parse(await f.text());
            const res = await restoreEmiBackup(json);
            await reloadAll();
            Swal.fire({ icon: 'success', title: 'Backup Restored', text: `${res.restoredCount} documents restored cleanly.` });
            renderSettingsView(container, ctx);
        } catch (err) {
            Swal.fire('Restore Error', err.message, 'error');
        }
    });

    document.getElementById('emi-vault-key-btn')?.addEventListener('click', () => {
        const val = document.getElementById('emi-vault-key-inp').value;
        if (setVaultPassphrase(val)) {
            Swal.fire({ icon: 'success', title: 'Vault Key Updated', timer: 1300, showConfirmButton: false });
            document.getElementById('emi-vault-key-inp').value = '';
        } else {
            Swal.fire('Invalid Key', 'Passphrase must be at least 6 characters.', 'warning');
        }
    });

    document.getElementById('emi-clear-trial-btn')?.addEventListener('click', async () => {
        const { value: confirmTxt } = await Swal.fire({
            icon: 'warning',
            title: 'Clear ALL Trial EMI Data?',
            html: 'Deletes <b>ALL Customers, Products, Finance Accounts, Schedules, Payments, Receipts, Agreements</b> and removes every <b>EMI Daily Txn & Cash/Online adjustment</b>.<br><br>Type <b>DELETE TRIAL</b> to confirm:',
            input: 'text',
            inputPlaceholder: 'Type DELETE TRIAL',
            showCancelButton: true,
            confirmButtonColor: '#e11d48',
            confirmButtonText: 'Clear All Trial Data',
            inputValidator: (v) => v === 'DELETE TRIAL' ? null : 'Please type DELETE TRIAL exactly.'
        });
        if (confirmTxt !== 'DELETE TRIAL') return;
        try {
            const res = await adminClearAllTrialEmiData('Admin complete trial reset');
            await reloadAll();
            Swal.fire({
                icon: 'success',
                title: 'All Trial Data Cleared',
                text: `Removed ${res.totalDeletedDocs} EMI docs and ${res.deletedDailyTxns} linked Daily Txns.`
            });
            renderSettingsView(container, ctx);
        } catch (err) {
            Swal.fire('Trial Cleanup Failed', err.message, 'error');
        }
    });
}

// ==================== 13. EMI AGREEMENTS MANAGEMENT DASHBOARD ====================
export function renderAgreementsView(container, ctx) {
    const { state, reloadAll } = ctx;
    const isAdmin = getCurrentUserContext().isAdmin;
    const agreements = state.agreements || [];

    const existingAgrAccIds = new Set(agreements.filter(a => a.status !== 'CANCELLED').map(a => a.accountId));
    const accountsWithoutAgr = state.accounts.filter(a => !existingAgrAccIds.has(a.id));

    const totalCount = agreements.length;
    const signedCount = agreements.filter(a => a.status === 'FULLY_SIGNED').length;
    const pendingCount = agreements.filter(a => ['GENERATED', 'PENDING_SIGNATURE', 'PARTIALLY_SIGNED'].includes(a.status)).length;

    const statusBadge = (st) => {
        if (st === 'FULLY_SIGNED') return 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/25';
        if (st === 'PARTIALLY_SIGNED') return 'bg-cyan-500/15 text-cyan-400 border border-cyan-500/25';
        if (st === 'PENDING_SIGNATURE') return 'bg-amber-500/15 text-amber-500 border border-amber-500/25';
        if (st === 'CANCELLED') return 'bg-rose-500/15 text-rose-500 border border-rose-500/25';
        return 'bg-blue-500/15 text-blue-400 border border-blue-500/25';
    };

    container.innerHTML = `
        <div class="space-y-5 text-xs">
            <!-- Summary KPIs -->
            <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div class="p-4 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/20">
                    <div class="text-[10px] font-black uppercase text-slate-500">All Agreements</div>
                    <div class="text-2xl font-black text-slate-900 dark:text-white mt-1">${totalCount}</div>
                    <div class="text-[10px] text-slate-400">Versioned Office + Customer PDFs</div>
                </div>
                <div class="p-4 rounded-2xl bg-white dark:bg-slate-900/90 border border-emerald-500/20">
                    <div class="text-[10px] font-black uppercase text-slate-500">Fully Signed</div>
                    <div class="text-2xl font-black text-emerald-500 mt-1">${signedCount}</div>
                    <div class="text-[10px] text-slate-400">Protected & Locked Originals</div>
                </div>
                <div class="p-4 rounded-2xl bg-white dark:bg-slate-900/90 border border-amber-500/20">
                    <div class="text-[10px] font-black uppercase text-slate-500">Pending / Partial Sign</div>
                    <div class="text-2xl font-black text-amber-500 mt-1">${pendingCount}</div>
                    <div class="text-[10px] text-slate-400">Awaiting Borrower / Witness sign</div>
                </div>
                <div class="p-4 rounded-2xl bg-white dark:bg-slate-900/90 border border-indigo-500/20">
                    <div class="text-[10px] font-black uppercase text-slate-500">Accounts Without Agreement</div>
                    <div class="text-2xl font-black text-indigo-400 mt-1">${accountsWithoutAgr.length}</div>
                    <div class="text-[10px] text-slate-400">Generate 1-click from saved data</div>
                </div>
            </div>

            ${accountsWithoutAgr.length > 0 ? `
                <div class="p-4 rounded-2xl bg-blue-500/5 border border-blue-500/20 flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <div class="font-black text-slate-900 dark:text-white">Generate Agreement for Existing Finance Account</div>
                        <div class="text-[11px] text-slate-500">Creates unique EMI-AGR-YYYY-NNNNNN with Office Copy & Customer Copy from saved records.</div>
                    </div>
                    <div class="flex flex-wrap items-center gap-2 w-full lg:w-auto min-w-0">
                        <select id="agr-missing-acc-sel" class="rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 px-3 py-2 font-semibold w-full sm:w-auto sm:min-w-[260px] max-w-full min-w-0">
                            ${accountsWithoutAgr.map(a => `<option value="${esc(a.id)}">${esc(a.accountId)} · ${esc(a.customerName)} (${esc(a.productName)})</option>`).join('')}
                        </select>
                        <button type="button" id="agr-generate-btn" class="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black cursor-pointer flex items-center gap-1.5">
                            <span class="material-symbols-outlined text-base">post_add</span>
                            <span>Generate Agreement PDFs</span>
                        </button>
                    </div>
                </div>
            ` : ''}

            <!-- Agreements List Table -->
            <div class="p-3 sm:p-4 rounded-2xl bg-white dark:bg-slate-900/90 border border-blue-500/15 shadow-sm space-y-2.5 sm:space-y-3">
                <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                    <div class="min-w-0">
                        <h2 class="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-1.5 leading-tight">
                            <span class="material-symbols-outlined text-blue-500 text-lg shrink-0">description</span>
                            <span class="truncate">EMI Finance Agreements Registry</span>
                        </h2>
                        <p class="text-[10px] sm:text-[11px] text-slate-500 truncate mt-0.5">Generated → Print Copies → Signatures → Upload Signed → Locked</p>
                    </div>
                    <div class="flex flex-nowrap items-center gap-2 w-full lg:w-auto">
                        <select id="agr-status-filter" class="w-[125px] sm:w-auto shrink-0 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-bold">
                            <option value="ALL">All Statuses</option>
                            ${AGREEMENT_STATUSES.map(st => `<option value="${esc(st)}">${esc(AGREEMENT_STATUS_LABELS[st] || st)}</option>`).join('')}
                        </select>
                        <input id="agr-search-inp" type="search" placeholder="Search Agreement #, FIN #, Customer..." class="flex-1 min-w-0 sm:w-56 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-semibold">
                    </div>
                </div>

                <div class="overflow-x-auto">
                    <table class="w-full text-left text-[11px] sm:text-xs border-collapse whitespace-nowrap">
                        <thead>
                            <tr class="border-b border-slate-200 dark:border-white/10 text-[10px] uppercase text-slate-500">
                                <th class="py-1.5 px-2 w-8 text-center">#</th>
                                <th class="py-1.5 px-2">Agreement # / Ver</th>
                                <th class="py-1.5 px-2">Customer / Finance A/C</th>
                                <th class="py-1.5 px-2">Date &amp; Financials</th>
                                <th class="py-1.5 px-2 text-center">Status</th>
                                <th class="py-1.5 px-2 text-center">PDF Copies (A4)</th>
                                <th class="py-1.5 px-2 text-right">Workflow Actions</th>
                            </tr>
                        </thead>
                        <tbody id="agr-tbody" class="divide-y divide-slate-100 dark:divide-white/5"></tbody>
                    </table>
                </div>
            </div>
        </div>
    `;

    const handleDocAction = async (agrId, docId, copyType, mode) => {
        try {
            if (!docId) throw new Error(`${copyType} document is not stored for this agreement.`);
            const docRec = await getAgreementDocument(docId);
            if (!docRec || !docRec.pdfDataUri) throw new Error('Stored PDF document could not be loaded.');

            if (mode === 'PRINT') {
                printPdfDataUri(docRec.pdfDataUri);
                await recordAgreementPrintAudit(agrId, copyType, 'PRINT_AGREEMENT');
            } else {
                triggerDataUriDownload(docRec.pdfDataUri, docRec.filename || `${copyType}.pdf`);
                await recordAgreementPrintAudit(agrId, copyType, 'DOWNLOAD_AGREEMENT');
            }
            await reloadAll();
            drawRows();
        } catch (err) {
            Swal.fire('Document Error', err.message, 'error');
        }
    };

    const drawRows = () => {
        const tbody = document.getElementById('agr-tbody');
        if (!tbody) return;
        const term = (document.getElementById('agr-search-inp')?.value || '').trim().toLowerCase();
        const stFilter = document.getElementById('agr-status-filter')?.value || 'ALL';

        const rows = agreements.filter(a => {
            if (stFilter !== 'ALL' && a.status !== stFilter) return false;
            if (!term) return true;
            return `${a.agreementNumber} ${a.accountCode} ${a.customerName} ${a.productName}`.toLowerCase().includes(term);
        });

        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" class="py-12 text-center text-slate-400 font-bold">No EMI Agreements match the selected filter. Create a Finance Account or click Generate above.</td></tr>`;
            return;
        }

        tbody.innerHTML = rows.map((a, idx) => {
            const snapFin = a.snapshot?.finance || {};
            const custObj = (state.customers || []).find(c => c.id === a.customerId);
            const avatarHtml = renderCustomerAvatar(custObj, a.customerName, a.snapshot?.customer?.photoData || '', 'size-9');
            const highlightCls = ctx.selectedAgreementId === a.id ? 'bg-blue-500/10' : 'hover:bg-blue-500/5';
            return `
                <tr class="${highlightCls} transition-colors">
                    <td class="py-2.5 px-2 text-center font-mono font-bold text-slate-400">${idx + 1}</td>
                    <td class="py-2.5 px-2.5 whitespace-nowrap">
                        <div class="font-mono font-black text-blue-500 leading-tight">${esc(a.agreementNumber)}</div>
                        <div class="text-[10px] text-slate-400 font-bold leading-tight mt-0.5">v${esc(a.version || 1)} · Prints: ${esc(a.reprintCount || 0)} · ${esc(a.generatedBy || '-')}</div>
                    </td>
                    <td class="py-2.5 px-2.5">
                        <div class="flex items-center gap-2">
                            ${avatarHtml}
                            <div class="min-w-0">
                                <div class="font-black text-slate-900 dark:text-white truncate leading-tight">${esc(a.customerName)}</div>
                                <div class="text-[10px] text-slate-500 font-semibold truncate leading-tight mt-0.5">${esc(a.accountCode)} · ${esc(a.productName)}</div>
                            </div>
                        </div>
                    </td>
                    <td class="py-2.5 px-2.5 whitespace-nowrap">
                        <div class="font-mono font-bold leading-tight">${esc(a.agreementDate)}</div>
                        <div class="text-[10px] text-slate-400 leading-tight mt-0.5">Prin: ${formatINR(snapFin.financePrincipal || 0)} | Payable: <b class="text-emerald-500">${formatINR(snapFin.totalPayable || 0)}</b></div>
                    </td>
                    <td class="py-2.5 px-2 text-center whitespace-nowrap">
                        <span class="min-w-[88px] px-2.5 h-[28px] inline-flex items-center justify-center rounded-[4px] text-[10px] font-black whitespace-nowrap ${statusBadge(a.status)}">${esc(AGREEMENT_STATUS_LABELS[a.status] || a.status)}</span>
                        ${a.signedAt ? `<div class="text-[9px] text-emerald-500 font-bold mt-0.5">Signed: ${esc(String(a.signedAt).slice(0, 10))}</div>` : ''}
                    </td>
                    <td class="py-2.5 px-2 text-center whitespace-nowrap">
                        <div class="inline-flex flex-col items-center gap-1">
                            <div class="inline-flex items-center justify-center gap-1">
                                <button type="button" data-agr-dl-office="${esc(a.id)}" class="min-w-[106px] px-2.5 h-[28px] inline-flex items-center justify-center rounded-[4px] bg-emerald-600/15 text-emerald-500 hover:bg-emerald-600 hover:text-white text-[10px] font-black transition-colors cursor-pointer">Office Copy PDF</button>
                                <button type="button" data-agr-dl-cust="${esc(a.id)}" class="min-w-[106px] px-2.5 h-[28px] inline-flex items-center justify-center rounded-[4px] bg-blue-600/15 text-blue-500 hover:bg-blue-600 hover:text-white text-[10px] font-black transition-colors cursor-pointer">Customer Copy PDF</button>
                            </div>
                            ${a.signedDocId ? `
                                <button type="button" data-agr-dl-signed="${esc(a.id)}" class="min-w-[216px] px-2.5 h-[24px] inline-flex items-center justify-center rounded-[4px] bg-emerald-600 hover:bg-emerald-700 text-white text-[9px] font-black transition-colors cursor-pointer">Signed Original Scan ↓</button>
                            ` : ''}
                            ${a.physicalCopyKept ? `
                                <span class="min-w-[216px] max-w-[260px] px-2 h-[22px] inline-flex items-center justify-center gap-1 rounded-[4px] bg-teal-500/15 text-teal-400 border border-teal-500/30 text-[9px] font-black" title="${esc(a.physicalStorageNote || 'Physical Signed Original Kept in Office File')}">
                                    <span class="material-symbols-outlined text-[11px] shrink-0">folder_check</span><span class="truncate">Physical File Kept${a.physicalStorageNote ? ` · ${esc(a.physicalStorageNote)}` : ''}</span>
                                </span>
                            ` : ''}
                        </div>
                    </td>
                    <td class="py-2.5 px-2 text-right whitespace-nowrap">
                        <div class="inline-flex items-center justify-end gap-1">
                            <button type="button" data-agr-print="${esc(a.id)}" class="min-w-[72px] px-2.5 h-[28px] inline-flex items-center justify-center rounded-[4px] bg-slate-800 hover:bg-blue-600 text-white text-[10px] font-bold transition-colors cursor-pointer">Print</button>
                            ${a.status !== 'CANCELLED' ? `<button type="button" data-agr-regen="${esc(a.id)}" class="min-w-[96px] px-2.5 h-[28px] inline-flex items-center justify-center rounded-[4px] bg-indigo-500/15 text-indigo-400 hover:bg-indigo-600 hover:text-white text-[10px] font-bold transition-colors cursor-pointer" title="Create new version printable copy without overwriting signed original">Reprint / New Ver</button>` : ''}
                            <button type="button" data-agr-status="${esc(a.id)}" class="min-w-[96px] px-2.5 h-[28px] inline-flex items-center justify-center rounded-[4px] bg-amber-500/15 text-amber-500 hover:bg-amber-500 hover:text-white text-[10px] font-bold transition-colors cursor-pointer">${a.status === 'FULLY_SIGNED' ? 'View Sign Status' : 'Sign / Status'}</button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        tbody.querySelectorAll('[data-agr-dl-office]').forEach(btn => {
            btn.onclick = () => {
                const a = agreements.find(x => x.id === btn.dataset.agrDlOffice);
                if (a) handleDocAction(a.id, a.officeDocId, 'OFFICE_COPY', 'DOWNLOAD');
            };
        });
        tbody.querySelectorAll('[data-agr-dl-cust]').forEach(btn => {
            btn.onclick = () => {
                const a = agreements.find(x => x.id === btn.dataset.agrDlCust);
                if (a) handleDocAction(a.id, a.customerDocId, 'CUSTOMER_COPY', 'DOWNLOAD');
            };
        });
        tbody.querySelectorAll('[data-agr-dl-signed]').forEach(btn => {
            btn.onclick = () => {
                const a = agreements.find(x => x.id === btn.dataset.agrDlSigned);
                if (a) handleDocAction(a.id, a.signedDocId, 'SIGNED_ORIGINAL', 'DOWNLOAD');
            };
        });
        tbody.querySelectorAll('[data-agr-print]').forEach(btn => {
            btn.onclick = async () => {
                const a = agreements.find(x => x.id === btn.dataset.agrPrint);
                if (!a) return;
                const choice = await Swal.fire({
                    title: `Print ${a.agreementNumber}`,
                    text: 'Select which A4 Agreement copy to print:',
                    showCancelButton: true,
                    showDenyButton: true,
                    confirmButtonText: 'Print Office Copy',
                    denyButtonText: 'Print Customer Copy',
                    confirmButtonColor: '#059669',
                    denyButtonColor: '#2563eb'
                });
                if (choice.isConfirmed) await handleDocAction(a.id, a.officeDocId, 'OFFICE_COPY', 'PRINT');
                else if (choice.isDenied) await handleDocAction(a.id, a.customerDocId, 'CUSTOMER_COPY', 'PRINT');
            };
        });
        tbody.querySelectorAll('[data-agr-regen]').forEach(btn => {
            btn.onclick = async () => {
                const a = agreements.find(x => x.id === btn.dataset.agrRegen);
                if (!a) return;
                const ok = await Swal.fire({
                    icon: 'question',
                    title: `Regenerate Printable Copy (${a.agreementNumber})?`,
                    text: a.signedDocId
                        ? 'Creates a new version printable PDF copy while preserving your uploaded Signed Original untouched.'
                        : `Generates Version ${Number(a.version || 1) + 1} Office & Customer Copy PDFs from saved account data.`,
                    showCancelButton: true,
                    confirmButtonText: 'Generate New Version'
                });
                if (!ok.isConfirmed) return;
                try {
                    const res = await regenerateAgreementCopy(a.id);
                    await reloadAll();
                    Swal.fire({ icon: 'success', title: `Version ${res.agreement.version} Ready`, timer: 1400, showConfirmButton: false });
                    renderAgreementsView(container, ctx);
                } catch (err) {
                    Swal.fire('Regenerate Error', err.message, 'error');
                }
            };
        });
        tbody.querySelectorAll('[data-agr-status]').forEach(btn => {
            btn.onclick = async () => {
                const a = agreements.find(x => x.id === btn.dataset.agrStatus);
                if (!a) return;
                let uploadedDataUri = '';
                let uploadedName = '';
                let uploadedMime = '';
                let uploadedSize = 0;

                const isLocked = a.status === 'FULLY_SIGNED';
                const linkedAcc = (state.accounts || []).find(acc => acc.id === a.accountId);
                const linkedCust = (state.customers || []).find(cust => cust.id === (linkedAcc?.customerId || a.customerId));
                const custInitial = (a.customerName || linkedCust?.name || 'C').trim()[0].toUpperCase();
                const isDarkAgr = document.documentElement.classList.contains('dark');
                const needsPhase2Disb = Boolean(linkedAcc && (linkedAcc.status === 'APPROVED' || linkedAcc.disbursed === false));
                const statusMeta = {
                    GENERATED: {
                        icon: 'description',
                        color: 'blue',
                        desc: 'PDF ready hai — print karke customer ko sign ke liye dein.'
                    },
                    PENDING_SIGNATURE: {
                        icon: 'pending_actions',
                        color: 'amber',
                        desc: 'Print issue ho gaya hai — customer / witness signature baki hai.'
                    },
                    PARTIALLY_SIGNED: {
                        icon: 'edit_note',
                        color: 'cyan',
                        desc: 'Kuch sign ho gaye hain — baki signatures complete karne hain.'
                    },
                    FULLY_SIGNED: {
                        icon: 'verified',
                        color: 'emerald',
                        desc: needsPhase2Disb
                            ? 'Upload Scan ya Keep Physical confirm → Loan DISBURSE, Daily Txn & WhatsApp!'
                            : 'Upload Scan ya Keep Physical confirm karke agreement lock karein.'
                    },
                    CANCELLED: {
                        icon: 'cancel',
                        color: 'rose',
                        desc: 'Admin only: sign upload hone se pehle cancel (reason mandatory).'
                    }
                };
                const colorStyles = {
                    blue: 'border-blue-500 bg-blue-500/15 text-blue-500',
                    amber: 'border-amber-500 bg-amber-500/15 text-amber-500',
                    cyan: 'border-cyan-500 bg-cyan-500/15 text-cyan-400',
                    emerald: 'border-emerald-500 bg-emerald-500/15 text-emerald-500',
                    rose: 'border-rose-500 bg-rose-500/15 text-rose-500'
                };
                const { value: formVals } = await Swal.fire({
                    width: 560,
                    background: isDarkAgr ? '#0f172a' : '#ffffff',
                    color: isDarkAgr ? '#f8fafc' : '#0f172a',
                    buttonsStyling: false,
                    customClass: {
                        popup: '!p-4 sm:!p-5 rounded-2xl border border-blue-500/25 shadow-2xl',
                        htmlContainer: '!m-0 !p-0 !text-left',
                        actions: 'grid grid-cols-2 sm:flex sm:justify-end gap-2 w-full !mt-3 !pt-0',
                        cancelButton: 'w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black tracking-wide border border-slate-300 dark:border-white/10 transition-all cursor-pointer focus:outline-none order-1',
                        confirmButton: 'w-full sm:w-auto px-5 py-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-xs font-black tracking-wide shadow-lg shadow-blue-600/25 transition-all cursor-pointer focus:outline-none order-2'
                    },
                    html: `
                        <div class="text-left space-y-3">
                            <!-- Modal Header + Customer Photo Card -->
                            <div class="p-3 rounded-xl bg-gradient-to-r from-blue-600/12 via-indigo-500/10 to-emerald-500/10 border border-blue-500/25 flex items-center gap-3">
                                <div class="relative shrink-0">
                                    ${linkedCust?.photoData
                                        ? `<img src="${esc(linkedCust.photoData)}" class="size-12 rounded-xl object-cover border-2 border-blue-500/50 shadow">`
                                        : `<div class="size-12 rounded-xl bg-blue-500/20 text-blue-500 border-2 border-blue-500/40 flex items-center justify-center font-black text-lg">${esc(custInitial)}</div>`}
                                    <span class="absolute -bottom-1 -right-1 size-4 rounded-full bg-indigo-600 text-white flex items-center justify-center border border-white dark:border-slate-900">
                                        <span class="material-symbols-outlined text-[10px]">description</span>
                                    </span>
                                </div>
                                <div class="min-w-0 flex-1">
                                    <div class="flex items-center justify-between gap-2">
                                        <span class="text-xs sm:text-sm font-black text-slate-900 dark:text-white truncate">${esc(a.customerName)}</span>
                                        <span class="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider shrink-0 ${statusBadge(a.status)}">${esc(AGREEMENT_STATUS_LABELS[a.status] || a.status)}</span>
                                    </div>
                                    <div class="flex items-center gap-1.5 flex-wrap mt-0.5 text-[10.5px]">
                                        <span class="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-blue-500 font-mono font-black">${esc(a.accountCode)}</span>
                                        <span class="font-mono font-bold text-slate-500 dark:text-slate-400 truncate">${esc(a.agreementNumber)}</span>
                                    </div>
                                </div>
                            </div>

                            ${isLocked ? `
                                <div class="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-500 text-[11px] font-bold flex items-center gap-2">
                                    <span class="material-symbols-outlined text-base shrink-0">lock</span>
                                    <span>Agreement FULLY SIGNED hai — permanently locked &amp; loan disbursed hai.</span>
                                </div>
                            ` : ''}

                            ${needsPhase2Disb && !isLocked ? `
                                <div class="p-2.5 rounded-xl bg-amber-500/12 border border-amber-500/30 text-amber-500 text-[11px] font-semibold flex items-start gap-2">
                                    <span class="material-symbols-outlined text-base shrink-0 mt-0.5">bolt</span>
                                    <span><b>Phase 2 Trigger:</b> <b>Fully Signed</b> choose karke scan upload karte hi Loan <b>${esc(a.accountCode)}</b> Disburse ho jayega + Daily Txn &amp; WhatsApp send hoga.</span>
                                </div>
                            ` : ''}

                            <!-- Structured Status Option Cards -->
                            <input type="hidden" id="agr-st-sel" value="${esc(a.status)}">
                            <div>
                                <div class="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">Select Agreement Stage</div>
                                <div class="space-y-1.5 max-h-[34vh] overflow-y-auto pr-0.5">
                                    ${AGREEMENT_STATUSES.map(st => {
                                        if (st === 'CANCELLED' && (!isAdmin || a.signedDocId || a.physicalCopyKept)) return '';
                                        const meta = statusMeta[st] || { icon: 'info', color: 'blue', desc: '' };
                                        const isSel = a.status === st;
                                        return `
                                            <button type="button" data-agr-opt="${st}" ${isLocked ? 'disabled' : ''}
                                                class="agr-opt-card w-full text-left p-2.5 rounded-xl border transition-all flex items-start gap-2.5 ${isLocked ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer hover:border-blue-500/50'} ${isSel ? `${colorStyles[meta.color]} ring-1 ring-current` : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200'}">
                                                <span class="size-7 rounded-lg bg-slate-200/70 dark:bg-slate-900/80 flex items-center justify-center shrink-0 mt-0.5">
                                                    <span class="material-symbols-outlined text-base">${meta.icon}</span>
                                                </span>
                                                <div class="min-w-0 flex-1">
                                                    <div class="flex items-center justify-between gap-2">
                                                        <span class="text-xs font-black tracking-tight">${esc(AGREEMENT_STATUS_LABELS[st])}</span>
                                                        <span class="agr-opt-check text-[9.5px] font-black uppercase ${isSel ? 'inline-flex items-center gap-0.5' : 'hidden'}">
                                                            <span class="material-symbols-outlined text-xs">check_circle</span>Selected
                                                        </span>
                                                    </div>
                                                    <p class="text-[10.5px] opacity-80 leading-snug mt-0.5">${meta.desc}</p>
                                                </div>
                                            </button>
                                        `;
                                    }).join('')}
                                </div>
                            </div>

                            <!-- 2-Option Proof Box: Upload Scan OR Keep Physical Document -->
                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <!-- Option 1: Upload Signed Scan -->
                                <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-dashed border-blue-500/35 space-y-1.5 flex flex-col justify-between">
                                    <div class="space-y-1">
                                        <div class="flex items-center justify-between gap-2">
                                            <label for="agr-signed-file" class="text-[10px] font-black uppercase tracking-wider text-slate-600 dark:text-slate-200 flex items-center gap-1">
                                                <span class="material-symbols-outlined text-sm text-blue-500">upload_file</span>
                                                Upload Agreement Scan
                                            </label>
                                        </div>
                                        <div id="agr-signed-file-st" class="text-[10.5px] font-semibold leading-snug ${a.signedDocId ? 'text-emerald-500' : 'text-slate-400'}">
                                            ${a.signedDocId ? 'Signed scan already archived safely.' : 'PDF ya Photo upload karein (optional agar physical file rakhi ho).'}
                                        </div>
                                    </div>
                                    <input id="agr-signed-file" type="file" accept=".pdf,image/*" ${isLocked ? 'disabled' : ''} class="hidden">
                                    ${!isLocked ? `
                                        <label for="agr-signed-file" class="w-full py-1.5 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[10.5px] font-bold cursor-pointer transition-colors inline-flex items-center justify-center gap-1">
                                            <span class="material-symbols-outlined text-sm">attach_file</span>Choose Scan / PDF
                                        </label>
                                    ` : ''}
                                </div>

                                <!-- Option 2: Keep Physical Document -->
                                <div id="agr-physical-card" class="p-3 rounded-xl border transition-all flex flex-col justify-between space-y-1.5 ${a.physicalCopyKept ? 'bg-emerald-500/12 border-emerald-500/45' : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-white/15'}">
                                    <label class="flex items-start gap-2 ${isLocked ? 'cursor-default' : 'cursor-pointer'} select-none">
                                        <input id="agr-keep-physical" type="checkbox" ${a.physicalCopyKept ? 'checked' : ''} ${isLocked ? 'disabled' : ''} class="mt-0.5 size-4 rounded accent-emerald-600 shrink-0">
                                        <div class="min-w-0">
                                            <div class="text-[10px] font-black uppercase tracking-wider text-slate-700 dark:text-slate-100 flex items-center gap-1">
                                                <span class="material-symbols-outlined text-sm text-emerald-500">folder_special</span>
                                                Keep Physical Copy
                                            </div>
                                            <p class="text-[10px] text-slate-400 leading-snug mt-0.5">Signed paper office file me safely rakha hai (no scan needed).</p>
                                        </div>
                                    </label>
                                    <input id="agr-physical-note" type="text" value="${esc(a.physicalStorageNote || '')}" ${isLocked ? 'disabled' : ''} placeholder="File / Shelf Ref (Opt. e.g. Box-1)" class="w-full rounded-lg border border-slate-300 dark:border-white/10 bg-white dark:bg-slate-900 px-2 py-1 text-[10.5px] font-semibold text-slate-800 dark:text-slate-100 focus:outline-none">
                                </div>
                            </div>

                            <!-- Mandatory Cancel Reason (only shown if Cancelled chosen) -->
                            <div id="agr-cancel-reason-wrap" class="${a.status === 'CANCELLED' ? '' : 'hidden'} p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30">
                                <label class="block text-[10px] font-black uppercase tracking-wider text-rose-500 mb-1">Cancellation Reason *</label>
                                <input id="agr-cancel-reason" type="text" placeholder="Mandatory audit reason (min 4 chars)" class="w-full rounded-lg border border-rose-500/30 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none">
                            </div>
                        </div>
                    `,
                    showCancelButton: true,
                    cancelButtonText: isLocked ? 'Close' : 'Cancel',
                    showConfirmButton: !isLocked,
                    confirmButtonText: needsPhase2Disb ? 'Save & Disburse Loan' : 'Save Agreement Status',
                    didOpen: () => {
                        const stInput = document.getElementById('agr-st-sel');
                        const cWrap = document.getElementById('agr-cancel-reason-wrap');
                        const applySelection = (nextVal) => {
                            if (!stInput || isLocked) return;
                            stInput.value = nextVal;
                            cWrap?.classList.toggle('hidden', nextVal !== 'CANCELLED');
                            document.querySelectorAll('.agr-opt-card').forEach(card => {
                                const code = card.dataset.agrOpt;
                                const meta = statusMeta[code] || { color: 'blue' };
                                const active = code === nextVal;
                                const activeCls = (colorStyles[meta.color] || '').split(' ');
                                card.classList.remove('ring-1', 'ring-current', ...Object.values(colorStyles).flatMap(s => s.split(' ')));
                                card.classList.remove('bg-slate-50', 'dark:bg-slate-800/70', 'border-slate-200', 'dark:border-white/10', 'text-slate-700', 'dark:text-slate-200');
                                if (active) {
                                    card.classList.add(...activeCls, 'ring-1', 'ring-current');
                                } else {
                                    card.classList.add('bg-slate-50', 'dark:bg-slate-800/70', 'border-slate-200', 'dark:border-white/10', 'text-slate-700', 'dark:text-slate-200');
                                }
                                const chk = card.querySelector('.agr-opt-check');
                                if (chk) {
                                    chk.classList.toggle('hidden', !active);
                                    chk.classList.toggle('inline-flex', active);
                                    chk.classList.toggle('items-center', active);
                                    chk.classList.toggle('gap-0.5', active);
                                }
                            });
                            const confBtn = Swal.getConfirmButton();
                            if (confBtn) {
                                confBtn.textContent = (needsPhase2Disb && nextVal === 'FULLY_SIGNED')
                                    ? 'Save & Disburse Loan'
                                    : 'Save Agreement Status';
                            }
                        };
                        document.querySelectorAll('.agr-opt-card').forEach(card => {
                            card.addEventListener('click', () => applySelection(card.dataset.agrOpt));
                        });
                        if (!isLocked) applySelection(stInput?.value || a.status);
                        document.getElementById('agr-keep-physical')?.addEventListener('change', (ev) => {
                            const physCard = document.getElementById('agr-physical-card');
                            const checked = Boolean(ev.target?.checked);
                            if (physCard) {
                                physCard.classList.toggle('bg-emerald-500/12', checked);
                                physCard.classList.toggle('border-emerald-500/45', checked);
                                physCard.classList.toggle('bg-slate-50', !checked);
                                physCard.classList.toggle('dark:bg-slate-800/70', !checked);
                                physCard.classList.toggle('border-slate-200', !checked);
                                physCard.classList.toggle('dark:border-white/15', !checked);
                            }
                            if (checked) applySelection('FULLY_SIGNED');
                        });
                        document.getElementById('agr-signed-file')?.addEventListener('change', (ev) => {
                            const f = ev.target.files?.[0];
                            if (!f) return;
                            const reader = new FileReader();
                            reader.onload = () => {
                                uploadedDataUri = String(reader.result || '');
                                uploadedName = f.name;
                                uploadedMime = f.type || 'application/pdf';
                                uploadedSize = f.size;
                                const el = document.getElementById('agr-signed-file-st');
                                if (el) {
                                    el.className = 'text-[11px] font-bold text-emerald-500';
                                    el.textContent = `Ready: ${f.name} (${Math.round(f.size / 1024)} KB)`;
                                }
                                applySelection('FULLY_SIGNED');
                            };
                            reader.readAsDataURL(f);
                        });
                    },
                    preConfirm: () => ({
                        status: document.getElementById('agr-st-sel')?.value || a.status,
                        reason: document.getElementById('agr-cancel-reason')?.value || '',
                        physicalCopyKept: Boolean(document.getElementById('agr-keep-physical')?.checked),
                        physicalStorageNote: document.getElementById('agr-physical-note')?.value || '',
                        signedFileDataUri: uploadedDataUri,
                        signedFilename: uploadedName,
                        signedMimeType: uploadedMime,
                        signedSizeBytes: uploadedSize
                    })
                });
                if (!formVals || isLocked) return;
                try {
                    const updRes = await updateAgreementStatusAndSignedDoc(a.id, formVals);
                    await reloadAll();
                    if (updRes?.disbursementExecuted) {
                        const wa = updRes.disbursedWhatsappStatus;
                        const waTxt = wa?.sent
                            ? `Disbursement WhatsApp sent to ${wa.destination}.`
                            : (wa?.error && !wa?.skipped ? `Disbursement WhatsApp error: ${wa.error}` : 'Disbursement WhatsApp skipped (set Loan Disbursed Campaign in EMI Settings).');
                        await Swal.fire({
                            icon: 'success',
                            title: 'Phase 2 Complete: Loan Disbursed!',
                            html: `<div class="text-xs space-y-1.5"><p><b>${esc(a.accountCode)}</b> is now <b>ACTIVE</b> &amp; Daily Txn posted.</p><p class="text-emerald-500 font-semibold">${esc(waTxt)}</p></div>`
                        });
                    } else {
                        Swal.fire({ icon: 'success', title: 'Agreement Status Updated', timer: 1400, showConfirmButton: false });
                    }
                    renderAgreementsView(container, ctx);
                } catch (err) {
                    Swal.fire('Update Failed', err.message, 'error');
                }
            };
        });
    };

    drawRows();
    document.getElementById('agr-search-inp')?.addEventListener('input', drawRows);
    document.getElementById('agr-status-filter')?.addEventListener('change', drawRows);

    document.getElementById('agr-generate-btn')?.addEventListener('click', async () => {
        const sel = document.getElementById('agr-missing-acc-sel');
        const btn = document.getElementById('agr-generate-btn');
        if (!sel?.value) return;
        btn.disabled = true;
        try {
            const res = await generateAndSaveAgreementForAccount(sel.value);
            ctx.selectedAgreementId = res.agreement.id;
            await reloadAll();
            Swal.fire({ icon: 'success', title: 'Agreement Generated!', text: `${res.agreement.agreementNumber} saved with Office & Customer Copy PDFs.`, timer: 1600, showConfirmButton: false });
            renderAgreementsView(container, ctx);
        } catch (err) {
            Swal.fire('Agreement Error', err.message, 'error');
        } finally {
            btn.disabled = false;
        }
    });
}
