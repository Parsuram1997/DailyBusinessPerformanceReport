// emi-db.js - Normalized Firestore Persistence, Atomic Transactions, Daily Cash Link & Audit Engine
import { app, db } from './firebase-config.js';
import {
    collection,
    doc,
    getDoc,
    getDocs,
    setDoc,
    updateDoc,
    query,
    where,
    orderBy,
    limit,
    runTransaction,
    writeBatch,
    serverTimestamp
} from 'https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js';

import {
    round2,
    validateDownPayment,
    buildNextInvoiceNumber,
    calculateEmiSchedule,
    calculateEarlySettlement,
    allocatePaymentToInstallments,
    formatDateISO
} from './emi-calc.js';
import {
    maskPAN,
    maskAadhaar,
    validateMobile,
    validatePAN,
    validateAadhaar,
    encryptSensitive,
    decryptSensitive,
    getCurrentUserContext,
    requireAdminPermission
} from './emi-security.js';

import {
    AGREEMENT_STATUSES,
    buildAgreementSnapshot,
    generateBothAgreementCopies
} from './emi-agreement.js?v=318';

export const EMI_COLLECTIONS = {
    customers: 'emi_customers',
    kyc: 'emi_kyc',
    products: 'emi_products',
    accounts: 'emi_finance_accounts',
    installments: 'emi_installments',
    payments: 'emi_payments',
    allocations: 'emi_payment_allocations',
    ledger: 'emi_ledger',
    receipts: 'emi_receipts',
    agreements: 'emi_agreements',
    agreementDocuments: 'emi_agreement_documents',
    adjustments: 'emi_adjustments',
    dailyCashLinks: 'emi_daily_cash_links',
    auditLogs: 'emi_audit_logs',
    settings: 'emi_settings'
};

export const EMI_ONLINE_ACCOUNTS = ['online(parsu)', 'online(dalai)', 'online(shop)'];

export const DEFAULT_EMI_SETTINGS = {
    businessName: 'BizPerform Electronics & Finance',
    businessPhone: '',
    businessAddress: '',
    regNumber: '',
    gstin: '',
    gstRate: 18,
    receiptFooter: 'Thank you for your timely EMI payment. Keep this receipt for future reference.',
    defaultInterestType: 'REDUCING',
    defaultRateMode: 'ANNUAL',
    defaultInterestRate: 18,
    defaultTenure: 12,
    defaultFrequency: 'MONTHLY',
    graceDays: 3,
    lateFeePerDay: 0,
    foreclosureFeePercent: 2,
    defaultDocumentationFee: 0,
    defaultDeviceLockFee: 0,
    defaultAutoCollectionFee: 0,
    defaultFinanceProcessingFee: 0,
    defaultFeeTreatment: 'UPFRONT',
    autoLinkDailyCash: true,
    allowStaffCollection: true,
    allowedModes: ['CASH', 'ONLINE'],
    lockerEnabled: true,
    lockerProvider: 'Safe EMI Locker',
    lockerPortalUrl: '',
    lockerMerchantKey: '',
    lockerAutoLockOverdueDays: 5,
    lockerWarnBeforeDisburse: true,
    businessPhone2: '7008422103',
    businessWebsite: 'www.dnmobile.com',
    businessEmail: 'business@dnmobilefinance.com',
    financeLogoData: '',
    financeSealData: '',
    financeSignatureData: '',
    financeSignatureDataPartner2: '',
    financePhotoDataPartner1: '',
    financePhotoDataPartner2: '',
    partner1Name: 'Parsuram Naik',
    partner2Name: 'Ramesh Kumar Dalai',
    aisensyEnabled: false,
    aisensyApiKey: '',
    aisensyCampaignName: '',
    aisensyApprovedCampaignName: '',
    aisensyDisbursedCampaignName: '',
    backupScheduleHint: 'Manual + Local JSON Export'
};

function maskAccountNumber(acct) {
    const clean = String(acct || '').replace(/\s+/g, '');
    if (!clean) return '';
    if (clean.length <= 4) return 'X'.repeat(clean.length);
    return 'X'.repeat(clean.length - 4) + clean.slice(-4);
}

function resolveOnlineSubKey(accountName) {
    const s = String(accountName || '').trim().toLowerCase();
    if (!s) return null;
    if (s.includes('parsu')) return 'online_p1';
    if (s.includes('shop')) return 'online_p2';
    if (s.includes('dalai')) return 'online_p3';
    return null;
}

function applyMultiDailyEntryDeltas(tx, entrySnap, entryRef, movements) {
    if (!entrySnap || !entrySnap.exists() || !entryRef || !Array.isArray(movements) || movements.length === 0) {
        return false;
    }
    const ed = entrySnap.data();
    const nextDetails = { ...(ed.details || {}) };
    let incomeDelta = 0;
    let netDelta = 0;
    let tcfDelta = 0;
    let anyApplied = false;

    for (const m of movements) {
        const delta = round2(m.delta || 0);
        if (!delta) continue;
        if (m.mode === 'CASH') {
            nextDetails.cash = round2(Number(nextDetails.cash || 0) + delta);
        } else if (m.mode === 'ONLINE') {
            nextDetails.online = round2(Number(nextDetails.online || 0) + delta);
            const subKey = resolveOnlineSubKey(m.onlineAccount);
            if (subKey) {
                nextDetails[subKey] = round2(Number(nextDetails[subKey] || 0) + delta);
            }
        } else {
            continue;
        }
        if (m.affectIncome !== false) {
            incomeDelta = round2(incomeDelta + delta);
            netDelta = round2(netDelta + delta);
        }
        tcfDelta = round2(tcfDelta + delta);
        anyApplied = true;
    }

    if (!anyApplied) return false;
    tx.update(entryRef, {
        income: round2(Number(ed.income || 0) + incomeDelta),
        net: round2(Number(ed.net || 0) + netDelta),
        totalCashFlow: round2(Number(ed.totalCashFlow || 0) + tcfDelta),
        details: nextDetails
    });
    return true;
}

function shouldApplyRollbackToEntry(entrySnap, linkCreatedAt) {
    if (!entrySnap || !entrySnap.exists()) return false;
    const entryData = entrySnap.data() || {};
    if (entryData.lastManualSaveAt && linkCreatedAt && String(linkCreatedAt) < String(entryData.lastManualSaveAt)) {
        return false;
    }
    return true;
}

function applyDailyEntryDelta(tx, entrySnap, entryRef, delta, mode, onlineAccount) {
    return applyMultiDailyEntryDeltas(tx, entrySnap, entryRef, [{ delta, mode, onlineAccount, affectIncome: true }]);
}

function buildDailyTxnRecord({ type, amount, mode, onlineAccount, referenceNo, note, remark, branch, date, tsSec, nowIso, extraFields }) {
    const isOnline = mode === 'ONLINE';
    const actorName = (typeof localStorage !== 'undefined' && localStorage.getItem('auth_username'))
        || (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('username'))
        || 'Unknown';
    const actorRoleRaw = String((typeof localStorage !== 'undefined' && localStorage.getItem('auth_userRole'))
        || (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('userRole'))
        || 'user').toLowerCase();
    const actorRole = actorRoleRaw === 'admin' ? 'admin' : 'user';
    return {
        type,
        amount: round2(amount),
        charges: 0,
        chargesType: isOnline ? 'Online' : 'Cash',
        provider: isOnline ? 'Online' : 'cash',
        depositBy: isOnline ? onlineAccount : 'Cash',
        bankName: isOnline ? onlineAccount : '',
        ...(referenceNo ? { extraDetails: referenceNo } : {}),
        note,
        remark,
        ...(extraFields || {}),
        branch: branch || localStorage.getItem('selected_branch') || 'Branch-1',
        enteredBy: actorName,
        enteredRole: actorRole,
        date,
        timestamp: { seconds: tsSec, nanoseconds: 0 },
        createdAt: nowIso
    };
}

function todayISO() {
    return formatDateISO(new Date());
}

function getPossibleDateFormats(dateStr) {
    if (!dateStr) return [];
    const formats = new Set([dateStr]);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        const [y, m, d] = dateStr.split('-').map(Number);
        const dt = new Date(y, m - 1, d);
        formats.add(dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }));
        formats.add(`${String(d).padStart(2, '0')}-${String(m).padStart(2, '0')}-${y}`);
    }
    return Array.from(formats);
}

function makeShortUid(prefix = 'ID') {
    const rand = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()
        : Math.random().toString(36).slice(2, 10).toUpperCase();
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    return `${prefix}-${stamp}-${rand}`;
}

async function generateSequentialCode(colName, prefix) {
    const snap = await getDocs(collection(db, colName));
    const count = snap.size + 1;
    const randSuffix = String(Math.floor(100 + Math.random() * 900));
    return `${prefix}-${String(count).padStart(4, '0')}`;
}

// Optional Express server-side validation hook (runs automatically if Express backend is active on localhost, skipped cleanly on static hosting)
let _expressBackendActive = null;
async function checkExpressBackend() {
    if (_expressBackendActive !== null) return _expressBackendActive;
    if (typeof window === 'undefined' || !['localhost', '127.0.0.1'].includes(window.location.hostname)) {
        _expressBackendActive = false;
        return false;
    }
    try {
        const res = await fetch('/api/emi/health', { method: 'GET' });
        _expressBackendActive = res.ok;
    } catch {
        _expressBackendActive = false;
    }
    return _expressBackendActive;
}

async function callServerValidation(endpoint, payload) {
    const active = await checkExpressBackend();
    if (!active) return { validated: true, mode: 'firestore-transaction' };
    const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
        throw new Error(data.error || 'Server validation failed.');
    }
    return data;
}

// ==================== SETTINGS ====================
export async function getEmiSettings() {
    const ref = doc(db, EMI_COLLECTIONS.settings, 'config');
    const snap = await getDoc(ref);
    if (snap.exists()) {
        return { ...DEFAULT_EMI_SETTINGS, ...snap.data() };
    }
    return { ...DEFAULT_EMI_SETTINGS };
}

export async function saveEmiSettings(newSettings) {
    const actor = requireAdminPermission('update EMI settings');
    const ref = doc(db, EMI_COLLECTIONS.settings, 'config');
    const prevSnap = await getDoc(ref);
    const prev = prevSnap.exists() ? prevSnap.data() : {};
    const merged = {
        ...DEFAULT_EMI_SETTINGS,
        ...prev,
        ...newSettings,
        updatedBy: actor.username,
        updatedAt: new Date().toISOString()
    };
    await setDoc(ref, merged, { merge: true });
    const sanitizeForAudit = (obj) => {
        if (!obj || typeof obj !== 'object') return obj;
        const copy = { ...obj };
        if (copy.aisensyApiKey) copy.aisensyApiKey = '[REDACTED]';
        return copy;
    };
    await writeAuditLog('UPDATE_SETTINGS', 'emi_settings', 'config', 'Updated EMI module configuration', sanitizeForAudit(prev), sanitizeForAudit(merged));
    return merged;
}

// ==================== AISENSY WHATSAPP CAMPAIGN INTEGRATION ====================
export function normalizeWhatsAppDestination(rawPhone) {
    const clean = String(rawPhone || '').trim();
    if (!clean) return '';
    let digits = clean.replace(/[^\d]/g, '');
    if (digits.length === 11 && digits.startsWith('0')) {
        digits = digits.slice(1);
    }
    if (digits.length === 10) {
        return `+91${digits}`;
    }
    if (digits.length >= 11) {
        return `+${digits}`;
    }
    return '';
}

function formatAisensyDateDDMMYYYY(isoDate) {
    const str = String(isoDate || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
        const [y, m, d] = str.split('-');
        return `${d}-${m}-${y}`;
    }
    return str || todayISO();
}

function formatAisensyAmount(amt) {
    const n = round2(amt || 0);
    return n.toLocaleString('en-IN', {
        minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
        maximumFractionDigits: 2
    });
}

async function sendAisensyCampaign({
    customerMobile,
    customerName = 'Customer',
    campaignName = '',
    templateParams = [],
    entityType = 'emi_payments',
    entityId = '',
    auditSummary = '',
    overrideConfig = null
}) {
    try {
        const settings = overrideConfig ? { ...DEFAULT_EMI_SETTINGS, ...overrideConfig } : await getEmiSettings();
        const isTest = Boolean(overrideConfig && overrideConfig.isTest);

        if (!isTest && !settings.aisensyEnabled) {
            return { sent: false, skipped: true, reason: 'AiSensy auto-notification is disabled in EMI Settings.' };
        }

        const apiKey = String(settings.aisensyApiKey || '').trim();
        const resolvedCampaign = String(campaignName || '').trim();
        if (!apiKey || !resolvedCampaign) {
            return { sent: false, skipped: !isTest, error: 'Missing AiSensy API Key or Campaign Name in EMI Settings.' };
        }

        const destination = normalizeWhatsAppDestination(customerMobile);
        if (!destination) {
            return { sent: false, skipped: false, error: 'Customer mobile number is missing or invalid.' };
        }

        const cleanName = String(customerName || 'Customer').trim() || 'Customer';
        const payload = {
            apiKey,
            campaignName: resolvedCampaign,
            destination,
            userName: cleanName,
            source: 'D.N. Mobile Finance Portal',
            templateParams: templateParams.map(v => String(v ?? ''))
        };

        const useExpress = await checkExpressBackend();
        const targetUrl = useExpress ? '/api/aisensy/send-campaign' : 'https://backend.aisensy.com/campaign/t1/api/v2';

        const resp = await fetch(targetUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        let respBody = {};
        try {
            respBody = await resp.json();
        } catch {
            respBody = {};
        }

        if (!resp.ok || respBody?.success === false || respBody?.success === 'false') {
            const errMsg = respBody?.message || respBody?.error || `AiSensy HTTP ${resp.status}`;
            if (!isTest) {
                try {
                    await writeAuditLog('WHATSAPP_AISENSY_FAILED', entityType, entityId, `AiSensy "${resolvedCampaign}" failed for ${destination}: ${errMsg}`);
                } catch {}
            }
            return { sent: false, destination, campaignName: resolvedCampaign, error: errMsg, response: respBody };
        }

        if (!isTest) {
            try {
                await writeAuditLog('WHATSAPP_AISENSY_SENT', entityType, entityId, auditSummary || `Sent AiSensy "${resolvedCampaign}" to ${destination}`);
            } catch {}
        }
        return { sent: true, destination, campaignName: resolvedCampaign, templateParams: payload.templateParams, response: respBody };
    } catch (err) {
        return { sent: false, error: err?.message || 'Network error calling AiSensy API' };
    }
}

/**
 * Triggers the AiSensy v2 WhatsApp API Campaign for an EMI payment receipt.
 * Template parameters:
 *  {{1}} Customer Name
 *  {{2}} Amount Received (without ₹ sign since template includes ₹{{2}})
 *  {{3}} Payment Date (DD-MM-YYYY)
 *  {{4}} Loan ID (e.g. FIN-0001)
 *  {{5}} Remaining EMIs count
 */
export async function triggerAisensyEmiPaidCampaign(receiptData, overrideConfig = null) {
    const settings = overrideConfig ? { ...DEFAULT_EMI_SETTINGS, ...overrideConfig } : await getEmiSettings();
    const campaignName = String(settings.aisensyCampaignName || '').trim();
    const amountStr = formatAisensyAmount(receiptData?.amount || 0);
    const dateStr = formatAisensyDateDDMMYYYY(receiptData?.paymentDate || todayISO());
    const loanId = String(receiptData?.accountCode || receiptData?.accountId || '').trim() || '-';
    const remainingEmisStr = String(Math.max(0, Number(receiptData?.remainingEmisCount ?? 0)));
    const customerName = String(receiptData?.customerName || 'Customer').trim() || 'Customer';

    return sendAisensyCampaign({
        customerMobile: receiptData?.customerMobile,
        customerName,
        campaignName,
        templateParams: [customerName, amountStr, dateStr, loanId, remainingEmisStr],
        entityType: 'emi_payments',
        entityId: receiptData?.paymentId || receiptData?.receiptNo || loanId,
        auditSummary: `Sent EMI Paid WhatsApp "${campaignName}" (₹${amountStr}, Loan ${loanId})`,
        overrideConfig
    });
}

/**
 * Phase 1: Triggers AiSensy Campaign when New Finance is Approved (awaiting agreement signature).
 * Template parameters:
 *  {{1}} Customer Name
 *  {{2}} Approved Loan Amount (without ₹ sign)
 *  {{3}} Loan ID (e.g. FIN-0001)
 *  {{4}} Product & EMI Plan (e.g. Realme 14 Lite | 4 x ₹3,581.10)
 *  {{5}} Approval Date (DD-MM-YYYY)
 */
export async function triggerAisensyLoanApprovedCampaign(accData, overrideConfig = null) {
    const settings = overrideConfig ? { ...DEFAULT_EMI_SETTINGS, ...overrideConfig } : await getEmiSettings();
    const campaignName = String(overrideConfig?.aisensyApprovedCampaignName ?? settings.aisensyApprovedCampaignName ?? '').trim();
    const customerName = String(accData?.customerName || 'Customer').trim() || 'Customer';
    const loanAmtStr = formatAisensyAmount(accData?.financePrincipal || 0);
    const loanId = String(accData?.accountId || accData?.accountCode || accData?.id || '').trim() || '-';
    const emiAmtStr = formatAisensyAmount(accData?.installmentAmount || 0);
    const productPlan = `${String(accData?.productName || 'Product').trim()} | ${Number(accData?.tenure || 0)} x ₹${emiAmtStr}`;
    const approvalDateStr = formatAisensyDateDDMMYYYY(accData?.approvedDate || accData?.startDate || todayISO());

    return sendAisensyCampaign({
        customerMobile: accData?.customerMobile,
        customerName,
        campaignName,
        templateParams: [customerName, loanAmtStr, loanId, productPlan, approvalDateStr],
        entityType: 'emi_finance_accounts',
        entityId: accData?.id || loanId,
        auditSummary: `Sent Loan Approved WhatsApp "${campaignName}" (₹${loanAmtStr}, Loan ${loanId})`,
        overrideConfig
    });
}

/**
 * Phase 2: Triggers AiSensy Campaign when Signed Agreement is Locked & Loan is Disbursed.
 * Template parameters:
 *  {{1}} Customer Name
 *  {{2}} Disbursed Amount (without ₹ sign)
 *  {{3}} Disbursement Date (DD-MM-YYYY)
 *  {{4}} Loan ID (e.g. FIN-0001)
 *  {{5}} First EMI Due Date & Amount (e.g. 05-01-2027 (₹3,581.10))
 */
export async function triggerAisensyLoanDisbursedCampaign(accData, overrideConfig = null) {
    const settings = overrideConfig ? { ...DEFAULT_EMI_SETTINGS, ...overrideConfig } : await getEmiSettings();
    const campaignName = String(overrideConfig?.aisensyDisbursedCampaignName ?? settings.aisensyDisbursedCampaignName ?? '').trim();
    const customerName = String(accData?.customerName || 'Customer').trim() || 'Customer';
    const rawDisbAmt = accData?.dealerPayout?.enabled && Number(accData?.dealerPayout?.amount || 0) > 0
        ? accData.dealerPayout.amount
        : (accData?.financePrincipal || 0);
    const disbAmtStr = formatAisensyAmount(rawDisbAmt);
    const disbDateStr = formatAisensyDateDDMMYYYY(accData?.disbursedDate || todayISO());
    const loanId = String(accData?.accountId || accData?.accountCode || accData?.id || '').trim() || '-';
    const firstDueStr = `${formatAisensyDateDDMMYYYY(accData?.firstDueDate || accData?.startDate || todayISO())} (₹${formatAisensyAmount(accData?.installmentAmount || 0)})`;

    return sendAisensyCampaign({
        customerMobile: accData?.customerMobile,
        customerName,
        campaignName,
        templateParams: [customerName, disbAmtStr, disbDateStr, loanId, firstDueStr],
        entityType: 'emi_finance_accounts',
        entityId: accData?.id || loanId,
        auditSummary: `Sent Loan Disbursed WhatsApp "${campaignName}" (₹${disbAmtStr}, Loan ${loanId})`,
        overrideConfig
    });
}

// ==================== AUDIT LOGS ====================
export async function writeAuditLog(action, entityType, entityId, summary, before = null, after = null) {
    const actor = getCurrentUserContext();
    const logId = makeShortUid('AUD');
    await setDoc(doc(db, EMI_COLLECTIONS.auditLogs, logId), {
        id: logId,
        action,
        entityType,
        entityId: String(entityId),
        summary,
        actor: actor.username,
        actorEmail: actor.email || '',
        actorRole: actor.role,
        before,
        after,
        timestamp: new Date().toISOString(),
        tsSeconds: Math.floor(Date.now() / 1000)
    });
}

export async function listAuditLogs(maxCount = 200) {
    const q = query(collection(db, EMI_COLLECTIONS.auditLogs), orderBy('tsSeconds', 'desc'), limit(maxCount));
    const snap = await getDocs(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

// ==================== CUSTOMERS & KYC ====================
export async function listCustomers() {
    const snap = await getDocs(collection(db, EMI_COLLECTIONS.customers));
    return snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function getCustomerKycDecrypted(customerId) {
    requireAdminPermission('decrypt sensitive customer KYC data');
    const kycSnap = await getDoc(doc(db, EMI_COLLECTIONS.kyc, `kyc_${customerId}`));
    if (!kycSnap.exists()) return null;
    const raw = kycSnap.data();
    return {
        ...raw,
        pan: raw.panEncrypted ? await decryptSensitive(raw.panEncrypted) : '',
        aadhaar: raw.aadhaarEncrypted ? await decryptSensitive(raw.aadhaarEncrypted) : '',
        idDocData: raw.idDocEncrypted ? await decryptSensitive(raw.idDocEncrypted) : '',
        addressDocData: raw.addressDocEncrypted ? await decryptSensitive(raw.addressDocEncrypted) : '',
        addressDocBackData: raw.addressDocBackEncrypted ? await decryptSensitive(raw.addressDocBackEncrypted) : '',
        passbookDocData: raw.passbookDocEncrypted ? await decryptSensitive(raw.passbookDocEncrypted) : '',
        signatureData: raw.signatureEncrypted ? await decryptSensitive(raw.signatureEncrypted) : ''
    };
}

/**
 * Resolve KYC document scans (PAN, Aadhaar Front, Aadhaar Back, Passbook, Customer Signature) for Agreement PDF Annexures.
 * Merges any newly uploaded in-memory base64 scans with encrypted Firestore KYC vault records cleanly.
 */
async function getCustomerKycDocsForAgreement(customerId, providedDocs = null) {
    const pickValid = (val) => {
        const s = String(val || '').trim();
        return s.startsWith('data:') ? s : '';
    };
    const out = {
        idDocData: pickValid(providedDocs?.idDocData),
        addressDocData: pickValid(providedDocs?.addressDocData),
        addressDocBackData: pickValid(providedDocs?.addressDocBackData),
        passbookDocData: pickValid(providedDocs?.passbookDocData),
        customerSignatureData: pickValid(providedDocs?.customerSignatureData)
    };
    if (!customerId || (out.idDocData && out.addressDocData && out.addressDocBackData && out.passbookDocData && out.customerSignatureData)) {
        return out;
    }
    try {
        const kycSnap = await getDoc(doc(db, EMI_COLLECTIONS.kyc, `kyc_${customerId}`));
        if (!kycSnap.exists()) return out;
        const raw = kycSnap.data();
        const [decId, decFront, decBack, decPassbook, decSig] = await Promise.all([
            (!out.idDocData && raw.idDocEncrypted) ? decryptSensitive(raw.idDocEncrypted) : '',
            (!out.addressDocData && raw.addressDocEncrypted) ? decryptSensitive(raw.addressDocEncrypted) : '',
            (!out.addressDocBackData && raw.addressDocBackEncrypted) ? decryptSensitive(raw.addressDocBackEncrypted) : '',
            (!out.passbookDocData && raw.passbookDocEncrypted) ? decryptSensitive(raw.passbookDocEncrypted) : '',
            (!out.customerSignatureData && raw.signatureEncrypted) ? decryptSensitive(raw.signatureEncrypted) : ''
        ]);
        if (!out.idDocData) out.idDocData = pickValid(decId);
        if (!out.addressDocData) out.addressDocData = pickValid(decFront);
        if (!out.addressDocBackData) out.addressDocBackData = pickValid(decBack);
        if (!out.passbookDocData) out.passbookDocData = pickValid(decPassbook);
        if (!out.customerSignatureData) out.customerSignatureData = pickValid(decSig);
    } catch {
        // Fallback gracefully with available KYC docs
    }
    return out;
}

export async function saveCustomerWithKyc(payload, existingId = null) {
    const actor = getCurrentUserContext();
    const name = String(payload.name || '').trim();
    const mobile = String(payload.mobile || '').replace(/\D/g, '');
    const altMobile = String(payload.altMobile || '').replace(/\D/g, '');
    const address = String(payload.address || '').trim();
    const panRaw = String(payload.pan || '').trim().toUpperCase();
    const aadhaarRaw = String(payload.aadhaar || '').replace(/\D/g, '');

    if (!name || name.length < 2) throw new Error('Valid customer full name is required.');
    if (!validateMobile(mobile)) throw new Error('Valid 10-digit mobile number starting with 6-9 is required.');
    if (!address) throw new Error('Customer address is required.');
    const resolvedPhoto = String(payload.photoBase64 || payload.existingPhotoData || '').trim();
    if (!resolvedPhoto || !resolvedPhoto.startsWith('data:image/')) {
        throw new Error('Customer Photograph is mandatory.');
    }
    if (panRaw && !validatePAN(panRaw)) throw new Error('Invalid PAN format (expected e.g. ABCDE1234F).');
    if (aadhaarRaw && !validateAadhaar(aadhaarRaw)) throw new Error('Invalid Aadhaar format (must be 12 digits).');

    if (existingId && !actor.isAdmin) {
        throw new Error('Permission Denied: Only administrators can modify existing customer records.');
    }

    const existingList = await listCustomers();
    const dupMobile = existingList.find(c => c.mobile === mobile && c.id !== existingId);
    if (dupMobile) {
        throw new Error(`A customer (${dupMobile.customerId} - ${dupMobile.name}) already exists with mobile ${mobile}.`);
    }

    const customerDocId = existingId || makeShortUid('CUST');
    const customerCode = existingId
        ? (existingList.find(c => c.id === existingId)?.customerId || await generateSequentialCode(EMI_COLLECTIONS.customers, 'EMI-C'))
        : await generateSequentialCode(EMI_COLLECTIONS.customers, 'EMI-C');

    const maskedPan = panRaw ? maskPAN(panRaw) : (payload.existingMaskedPan || '');
    const maskedAadhaar = aadhaarRaw ? maskAadhaar(aadhaarRaw) : (payload.existingMaskedAadhaar || '');
    const kycId = `kyc_${customerDocId}`;

    const cleanParty = (p = {}) => ({
        name: String(p?.name || '').trim(),
        mobile: String(p?.mobile || '').replace(/\D/g, '').slice(0, 10),
        photoData: String(p?.photoData || '').trim()
    });
    const cleanWitness = (w = {}) => ({
        name: String(w?.name || '').trim(),
        fatherName: String(w?.fatherName || '').trim(),
        mobile: String(w?.mobile || '').replace(/\D/g, '').slice(0, 10),
        pin: String(w?.pin || '').replace(/\D/g, '').slice(0, 6),
        address: String(w?.address || '').trim(),
        photoData: String(w?.photoData || '').trim()
    });

    const customerDoc = {
        id: customerDocId,
        customerId: customerCode,
        name,
        mobile,
        cannotSign: Boolean(payload.cannotSign),
        altMobile,
        email: String(payload.email || '').trim(),
        address,
        state: String(payload.state || '').trim(),
        city: String(payload.city || '').trim(),
        pincode: String(payload.pincode || '').trim(),
        occupation: String(payload.occupation || '').trim(),
        monthlyIncome: round2(payload.monthlyIncome || 0),
        guardianName: String(payload.guardianName || '').trim(),
        coBorrower1: cleanParty(payload.coBorrower1),
        coBorrower2: cleanParty(payload.coBorrower2),
        guarantor: cleanParty(payload.guarantor),
        witness1: cleanWitness(payload.witness1),
        witness2: cleanWitness(payload.witness2),
        maskedPan,
        maskedAadhaar,
        kycRefId: payload.kycRefId || kycId,
        kycVerified: Boolean(maskedPan || maskedAadhaar || payload.idDocBase64 || payload.addressDocBase64 || payload.addressDocBackBase64 || payload.passbookDocBase64),
        ...(payload.creditProfile ? { creditProfile: payload.creditProfile } : {}),
        ...(payload.riskAssessment ? { riskAssessment: payload.riskAssessment } : {}),
        photoData: payload.photoBase64 || payload.existingPhotoData || '',
        signatureData: payload.signatureBase64 || payload.existingSignatureData || '',
        status: payload.status || 'ACTIVE',
        updatedBy: actor.username,
        updatedAt: new Date().toISOString()
    };
    if (!existingId) {
        customerDoc.createdBy = actor.username;
        customerDoc.createdAt = new Date().toISOString();
    }

    const existingKycSnap = existingId ? await getDoc(doc(db, EMI_COLLECTIONS.kyc, kycId)) : null;
    const prevKyc = existingKycSnap && existingKycSnap.exists() ? existingKycSnap.data() : {};

    const kycDoc = {
        id: kycId,
        customerId: customerDocId,
        customerCode,
        kycRefCode: payload.kycRefId || `KYC-${customerCode}`,
        maskedPan,
        maskedAadhaar,
        panEncrypted: panRaw ? await encryptSensitive(panRaw) : (prevKyc.panEncrypted || ''),
        aadhaarEncrypted: aadhaarRaw ? await encryptSensitive(aadhaarRaw) : (prevKyc.aadhaarEncrypted || ''),
        idDocEncrypted: payload.idDocBase64 ? await encryptSensitive(payload.idDocBase64) : (prevKyc.idDocEncrypted || ''),
        addressDocEncrypted: payload.addressDocBase64 ? await encryptSensitive(payload.addressDocBase64) : (prevKyc.addressDocEncrypted || ''),
        addressDocBackEncrypted: payload.addressDocBackBase64 ? await encryptSensitive(payload.addressDocBackBase64) : (prevKyc.addressDocBackEncrypted || ''),
        passbookDocEncrypted: payload.passbookDocBase64 ? await encryptSensitive(payload.passbookDocBase64) : (prevKyc.passbookDocEncrypted || ''),
        signatureEncrypted: payload.signatureBase64 ? await encryptSensitive(payload.signatureBase64) : (prevKyc.signatureEncrypted || ''),
        hasIdDoc: Boolean(payload.idDocBase64 || prevKyc.hasIdDoc),
        hasAddressDoc: Boolean(payload.addressDocBase64 || prevKyc.hasAddressDoc),
        hasAddressDocBack: Boolean(payload.addressDocBackBase64 || prevKyc.hasAddressDocBack),
        hasPassbookDoc: Boolean(payload.passbookDocBase64 || prevKyc.hasPassbookDoc),
        hasSignatureDoc: Boolean(payload.signatureBase64 || prevKyc.hasSignatureDoc),
        verifiedBy: actor.username,
        updatedAt: new Date().toISOString()
    };

    const batch = writeBatch(db);
    batch.set(doc(db, EMI_COLLECTIONS.customers, customerDocId), customerDoc, { merge: true });
    batch.set(doc(db, EMI_COLLECTIONS.kyc, kycId), kycDoc, { merge: true });
    await batch.commit();

    await writeAuditLog(
        existingId ? 'UPDATE_CUSTOMER' : 'CREATE_CUSTOMER',
        'emi_customers',
        customerDocId,
        `${existingId ? 'Updated' : 'Registered'} customer ${customerCode} (${name})`,
        null,
        { customerId: customerCode, name, mobile, maskedPan, maskedAadhaar }
    );

    return customerDoc;
}

// ==================== PRODUCTS ====================
export async function listProducts() {
    const snap = await getDocs(collection(db, EMI_COLLECTIONS.products));
    return snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function saveProduct(payload, existingId = null) {
    const actor = getCurrentUserContext();
    if (existingId && !actor.isAdmin) {
        throw new Error('Permission Denied: Only administrators can edit existing products.');
    }

    const brand = String(payload.brand || '').trim();
    const model = String(payload.model || '').trim();
    const category = String(payload.category || '').trim();
    const purchasePrice = round2(payload.purchasePrice || 0);
    const sellingPrice = round2(payload.sellingPrice || purchasePrice);
    const imei = String(payload.imei || '').trim();
    const serialNumber = String(payload.serialNumber || '').trim();
    let invoiceNumber = String(payload.invoiceNumber || '').trim();

    if (!brand || !model || !category) throw new Error('Category, Brand, and Model are required.');
    if (purchasePrice < 0 || sellingPrice < 0) throw new Error('Product price cannot be negative.');

    const allProducts = await listProducts();
    if (!invoiceNumber) {
        invoiceNumber = buildNextInvoiceNumber(allProducts, payload.purchaseDate || todayISO());
    }
    if (imei) {
        const dupImei = allProducts.find(p => p.imei && p.imei.toLowerCase() === imei.toLowerCase() && p.id !== existingId);
        if (dupImei) throw new Error(`Product ${dupImei.productId} (${dupImei.brand} ${dupImei.model}) already uses IMEI ${imei}.`);
    }
    if (serialNumber) {
        const dupSer = allProducts.find(p => p.serialNumber && p.serialNumber.toLowerCase() === serialNumber.toLowerCase() && p.id !== existingId);
        if (dupSer) throw new Error(`Product ${dupSer.productId} already uses Serial Number ${serialNumber}.`);
    }

    const id = existingId || makeShortUid('PRD');
    const productCode = existingId
        ? (allProducts.find(p => p.id === existingId)?.productId || await generateSequentialCode(EMI_COLLECTIONS.products, 'PRD'))
        : await generateSequentialCode(EMI_COLLECTIONS.products, 'PRD');

    const docData = {
        id,
        productId: productCode,
        category,
        brand,
        model,
        purchasePrice,
        sellingPrice,
        serialNumber,
        imei,
        invoiceNumber,
        purchaseDate: payload.purchaseDate || todayISO(),
        warrantyMonths: parseInt(payload.warrantyMonths || 12, 10) || 0,
        notes: String(payload.notes || '').trim(),
        status: payload.status || 'AVAILABLE',
        linkedAccountId: payload.linkedAccountId || '',
        updatedBy: actor.username,
        updatedAt: new Date().toISOString()
    };
    if (!existingId) {
        docData.createdBy = actor.username;
        docData.createdAt = new Date().toISOString();
    }

    await setDoc(doc(db, EMI_COLLECTIONS.products, id), docData, { merge: true });
    await writeAuditLog(
        existingId ? 'UPDATE_PRODUCT' : 'CREATE_PRODUCT',
        'emi_products',
        id,
        `${existingId ? 'Updated' : 'Added'} product ${productCode}: ${brand} ${model} (${category})`,
        null,
        docData
    );
    return docData;
}

// ==================== FINANCE ACCOUNTS & SCHEDULE ====================
export async function listFinanceAccounts() {
    const snap = await getDocs(collection(db, EMI_COLLECTIONS.accounts));
    return snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function listInstallmentsByAccount(accountId) {
    const q = query(collection(db, EMI_COLLECTIONS.installments), where('accountId', '==', accountId));
    const snap = await getDocs(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.installmentNo || 0) - (b.installmentNo || 0));
}

export async function listAllInstallments() {
    const snap = await getDocs(collection(db, EMI_COLLECTIONS.installments));
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

/**
 * Collects Upfront Processing & Setup Fees immediately into Daily Transactions (+ Daily Cash/Online balance)
 * BEFORE Phase 1 Finance Account creation so the user can proceed once recorded.
 */
export async function collectUpfrontProcessingFeeNow(params = {}) {
    const actor = getCurrentUserContext();
    const settings = await getEmiSettings();
    const rawFees = params.fees || {};
    const documentationFee = round2(Math.max(0, Number(rawFees.documentationFee || 0)));
    const deviceLockFee = round2(Math.max(0, Number(rawFees.deviceLockFee || 0)));
    const autoCollectionFee = round2(Math.max(0, Number(rawFees.autoCollectionFee || 0)));
    const financeProcessingFee = round2(Math.max(0, Number(rawFees.financeProcessingFee || 0)));
    const totalFees = round2(documentationFee + deviceLockFee + autoCollectionFee + financeProcessingFee);
    if (totalFees <= 0) {
        throw new Error('Total Upfront Processing & Setup Fees must be greater than ₹0.');
    }

    const rawMode = String(rawFees.feePaymentMode || 'CASH').toUpperCase();
    const feePaymentMode = ['CASH', 'ONLINE', 'UPI', 'BANK'].includes(rawMode) ? rawMode : 'CASH';
    const feeOnlineAccount = feePaymentMode === 'ONLINE' ? String(rawFees.feeOnlineAccount || '').trim() : '';
    const feeReferenceNo = String(rawFees.feeReferenceNo || '').trim();
    if (feePaymentMode === 'ONLINE' && !EMI_ONLINE_ACCOUNTS.includes(feeOnlineAccount)) {
        throw new Error('Please select a valid Online account (online(parsu), online(dalai), online(shop)) for upfront fees.');
    }
    if ((feePaymentMode === 'UPI' || feePaymentMode === 'BANK') && !feeReferenceNo) {
        throw new Error(`Reference / UTR Number is required when collecting upfront fees via ${feePaymentMode}.`);
    }

    const collectDate = String(params.date || todayISO()).trim() || todayISO();
    const custLabel = String(params.customerName || 'EMI Customer').trim() || 'EMI Customer';
    const prodLabel = String(params.productName || '').trim();
    const nowIso = new Date().toISOString();
    const tsSec = Math.floor(Date.now() / 1000);
    const feeTxnId = feePaymentMode === 'ONLINE'
        ? `emi_fee_online_upfront_${makeShortUid('UF')}`
        : `emi_fee_upfront_${makeShortUid('UF')}`;
    const linkId = `link_fee_upfront_${makeShortUid('LNK')}`;

    const shouldLinkDaily = ['CASH', 'ONLINE'].includes(feePaymentMode) && settings.autoLinkDailyCash !== false;
    const existingEntryDocId = shouldLinkDaily ? await findDailyEntryDocIdForDate(collectDate) : null;

    await runTransaction(db, async (tx) => {
        let entryRef = null;
        let entrySnap = null;
        if (existingEntryDocId) {
            entryRef = doc(db, 'entries', existingEntryDocId);
            entrySnap = await tx.get(entryRef);
        }

        tx.set(doc(db, 'daily_transactions', feeTxnId), buildDailyTxnRecord({
            type: 'PROCESSING_FEE',
            amount: totalFees,
            mode: feePaymentMode,
            onlineAccount: feeOnlineAccount,
            referenceNo: feeReferenceNo,
            note: custLabel,
            remark: `Upfront EMI Fees${prodLabel ? ` | ${prodLabel}` : ''} (Doc ₹${documentationFee}, Lock ₹${deviceLockFee}, AutoPay ₹${autoCollectionFee}, Proc ₹${financeProcessingFee})`,
            extraFields: {
                emiComponent: 'PROCESSING_FEE',
                upfrontPreCollected: true,
                customerName: custLabel
            },
            date: collectDate,
            tsSec,
            nowIso
        }));

        if (shouldLinkDaily) {
            if (entrySnap && entrySnap.exists()) {
                applyMultiDailyEntryDeltas(tx, entrySnap, entryRef, [
                    { delta: totalFees, mode: feePaymentMode, onlineAccount: feeOnlineAccount, affectIncome: true }
                ]);
            }
            tx.set(doc(db, EMI_COLLECTIONS.dailyCashLinks, linkId), {
                id: linkId,
                paymentId: feeTxnId,
                accountId: '',
                direction: 'IN',
                mode: feePaymentMode,
                onlineAccount: feeOnlineAccount,
                amount: totalFees,
                date: collectDate,
                dailyTxnDocId: feeTxnId,
                linkedEntryDocId: existingEntryDocId || null,
                entryUpdated: Boolean(entrySnap && entrySnap.exists()),
                createdBy: actor.username,
                createdAt: nowIso
            });
        }

        const auditId = makeShortUid('AUD');
        tx.set(doc(db, EMI_COLLECTIONS.auditLogs, auditId), {
            id: auditId,
            action: 'COLLECT_UPFRONT_PROCESSING_FEE',
            entityType: 'daily_transactions',
            entityId: feeTxnId,
            summary: `Collected ₹${totalFees} Upfront Fees (${feePaymentMode}${feeOnlineAccount ? ` - ${feeOnlineAccount}` : ''}) for ${custLabel}`,
            actor: actor.username,
            actorRole: actor.role,
            after: { feeTxnId, linkId, totalFees, feePaymentMode, feeOnlineAccount, date: collectDate },
            timestamp: nowIso,
            tsSeconds: tsSec
        });
    });

    return {
        upfrontFeeCollected: true,
        upfrontFeeTxnId: feeTxnId,
        upfrontFeeLinkId: shouldLinkDaily ? linkId : '',
        upfrontFeeCollectedAt: nowIso,
        totalFees,
        feePaymentMode,
        feeOnlineAccount,
        feeReferenceNo,
        date: collectDate
    };
}

export async function createFinanceAccount(params) {
    const actor = getCurrentUserContext();
    const settings = await getEmiSettings();

    const rawFees = params.fees || {};
    const documentationFee = round2(Math.max(0, Number(rawFees.documentationFee || 0)));
    const deviceLockFee = round2(Math.max(0, Number(rawFees.deviceLockFee || 0)));
    const autoCollectionFee = round2(Math.max(0, Number(rawFees.autoCollectionFee || 0)));
    const financeProcessingFee = round2(Math.max(0, Number(rawFees.financeProcessingFee || 0)));
    const totalFees = round2(documentationFee + deviceLockFee + autoCollectionFee + financeProcessingFee);
    const feeTreatment = (rawFees.feeTreatment || 'UPFRONT').toUpperCase() === 'FINANCE' ? 'FINANCE' : 'UPFRONT';
    const rawFeeMode = String(rawFees.feePaymentMode || 'CASH').toUpperCase();
    const feePaymentMode = ['CASH', 'ONLINE', 'UPI', 'BANK'].includes(rawFeeMode) ? rawFeeMode : 'CASH';
    const feeOnlineAccount = feePaymentMode === 'ONLINE' ? String(rawFees.feeOnlineAccount || '').trim() : '';
    const feeReferenceNo = String(rawFees.feeReferenceNo || '').trim();
    const prevFeesObj = prevAcc.fees || {};
    const keepPrevUpfront = feeTreatment === 'UPFRONT' && totalFees > 0 && Boolean(prevFeesObj.upfrontFeeCollected && prevFeesObj.upfrontFeeTxnId);
    const upfrontFeeCollected = Boolean((rawFees.upfrontFeeCollected && rawFees.upfrontFeeTxnId) || keepPrevUpfront);
    const upfrontFeeTxnId = upfrontFeeCollected ? String(rawFees.upfrontFeeTxnId || prevFeesObj.upfrontFeeTxnId || '').trim() : '';
    const upfrontFeeLinkId = upfrontFeeCollected ? String(rawFees.upfrontFeeLinkId || prevFeesObj.upfrontFeeLinkId || '').trim() : '';
    const upfrontFeeCollectedAt = upfrontFeeCollected ? String(rawFees.upfrontFeeCollectedAt || prevFeesObj.upfrontFeeCollectedAt || '').trim() : '';

    if (feeTreatment === 'UPFRONT' && totalFees > 0) {
        if (feePaymentMode === 'ONLINE' && !EMI_ONLINE_ACCOUNTS.includes(feeOnlineAccount)) {
            throw new Error('Please select a valid Online account (online(parsu), online(dalai), online(shop)) for upfront fees.');
        }
        if ((feePaymentMode === 'UPI' || feePaymentMode === 'BANK') && !feeReferenceNo) {
            throw new Error(`Reference / UTR Number is required when collecting upfront fees via ${feePaymentMode}.`);
        }
    }

    const prodPrice = round2(params.productPrice || 0);
    const downPay = round2(params.downPayment || 0);
    if (prodPrice <= 0) {
        throw new Error('Product Price must be greater than 0.');
    }
    const dpCheck = validateDownPayment(prodPrice, downPay);
    if (!dpCheck.valid) {
        throw new Error(dpCheck.error);
    }

    const basePrincipal = round2(Math.max(0, prodPrice - downPay));
    const computedPrincipal = feeTreatment === 'FINANCE' ? round2(basePrincipal + totalFees) : basePrincipal;
    const calcInput = { ...params, financePrincipal: computedPrincipal };

    // AutoPay Mandate validation & encryption
    const rawAp = params.autoPay || {};
    const autoPayEnabled = Boolean(rawAp.enabled);
    const apMandateType = ['UPI_AUTOPAY', 'ENACH'].includes(String(rawAp.mandateType || 'UPI_AUTOPAY').toUpperCase())
        ? String(rawAp.mandateType || 'UPI_AUTOPAY').toUpperCase()
        : 'UPI_AUTOPAY';
    const apAcctNo = String(rawAp.accountNumber || '').replace(/\s+/g, '');
    const apHolder = String(rawAp.accountHolderName || '').trim();
    const apIfsc = String(rawAp.bankIfsc || '').trim().toUpperCase();
    const apUpiId = String(rawAp.upiId || '').trim();
    const apMandateRef = String(rawAp.mandateRef || '').trim();
    const apStatus = String(rawAp.status || 'REGISTERED').toUpperCase();

    if (autoPayEnabled) {
        if (!apHolder) throw new Error('Account Holder Name is required when AutoPay is enabled.');
        if (!apAcctNo || apAcctNo.length < 4) throw new Error('Valid Bank Account Number is required when AutoPay is enabled.');
    }
    const apAcctEncrypted = (autoPayEnabled && apAcctNo) ? await encryptSensitive(apAcctNo) : '';

    // Safe EMI Locker setup
    const rawLocker = params.locker || {};
    const lockerEnabled = Boolean(rawLocker.enabled);
    const lockerObj = {
        enabled: lockerEnabled,
        provider: String(rawLocker.provider || settings.lockerProvider || 'Safe EMI Locker').trim(),
        deviceId: String(rawLocker.deviceId || '').trim(),
        status: lockerEnabled ? (String(rawLocker.status || 'REGISTERED').toUpperCase()) : 'DISABLED',
        autoLockOverdueDays: Number(rawLocker.autoLockOverdueDays ?? settings.lockerAutoLockOverdueDays ?? 5),
        updatedAt: new Date().toISOString()
    };

    // Dealer / Shop Payout (Debit Finance Amount from Daily Cash / Online Account)
    const rawDealer = params.dealerPayout || {};
    const dealerEnabled = Boolean(rawDealer.enabled);
    const dealerAmount = dealerEnabled ? round2(rawDealer.amount || 0) : 0;
    const rawDealerMode = String(rawDealer.mode || '').toUpperCase();
    const dealerMode = ['CASH', 'ONLINE'].includes(rawDealerMode) ? rawDealerMode : '';
    const dealerOnlineAccount = dealerMode === 'ONLINE' ? String(rawDealer.onlineAccount || '').trim() : '';
    const dealerName = String(rawDealer.dealerName || '').trim();
    const dealerRef = String(rawDealer.referenceNo || '').trim();

    if (dealerEnabled) {
        if (dealerAmount <= 0) {
            throw new Error('Please enter Finance Payout Amount for Shop/Dealer payout.');
        }
        if (!['CASH', 'ONLINE'].includes(dealerMode)) {
            throw new Error('Please select Paid To Shop Via (Cash or Online) for Shop/Dealer payout.');
        }
        if (dealerMode === 'ONLINE' && !EMI_ONLINE_ACCOUNTS.includes(dealerOnlineAccount)) {
            throw new Error('Please select a valid Online account (online(parsu), online(dalai), online(shop)) for Shop/Dealer payout.');
        }
    }

    await callServerValidation('/api/emi/validate-finance', {
        ...params,
        fees: { documentationFee, deviceLockFee, autoCollectionFee, financeProcessingFee, totalFees, feeTreatment, feePaymentMode, feeOnlineAccount },
        dealerPayout: { enabled: dealerEnabled, amount: dealerAmount, mode: dealerMode, onlineAccount: dealerOnlineAccount }
    });

    const calc = calculateEmiSchedule(calcInput);
    if (!params.customerId) throw new Error('Please select a Customer.');
    if (!params.productId) throw new Error('Please select a Product.');

    const accountDocId = makeShortUid('FIN');
    const accountCode = await generateSequentialCode(EMI_COLLECTIONS.accounts, 'FIN');
    const nowIso = new Date().toISOString();
    const startDate = params.startDate || todayISO();

    let createdAccPayload = null;
    await runTransaction(db, async (tx) => {
        const custRef = doc(db, EMI_COLLECTIONS.customers, params.customerId);
        const prodRef = doc(db, EMI_COLLECTIONS.products, params.productId);
        const custSnap = await tx.get(custRef);
        const prodSnap = await tx.get(prodRef);
        const preFeeSnap = upfrontFeeTxnId ? await tx.get(doc(db, 'daily_transactions', upfrontFeeTxnId)) : null;
        const preLinkSnap = upfrontFeeLinkId ? await tx.get(doc(db, EMI_COLLECTIONS.dailyCashLinks, upfrontFeeLinkId)) : null;

        if (!custSnap.exists()) throw new Error('Selected customer record was not found.');
        if (!prodSnap.exists()) throw new Error('Selected product record was not found.');

        const cust = custSnap.data();
        const prod = prodSnap.data();
        if (prod.status === 'FINANCED' && prod.linkedAccountId) {
            throw new Error(`Product ${prod.productId} (${prod.brand} ${prod.model}) is already financed under ${prod.linkedAccountId}.`);
        }

        const feeSummaryObj = {
            documentationFee,
            deviceLockFee,
            autoCollectionFee,
            financeProcessingFee,
            totalFees,
            feeTreatment,
            feePaymentMode: feeTreatment === 'UPFRONT' && totalFees > 0 ? feePaymentMode : '',
            feeOnlineAccount: feeTreatment === 'UPFRONT' && totalFees > 0 && feePaymentMode === 'ONLINE' ? feeOnlineAccount : '',
            feeReferenceNo: feeTreatment === 'UPFRONT' && totalFees > 0 ? feeReferenceNo : '',
            upfrontFeeCollected,
            upfrontFeeTxnId,
            upfrontFeeLinkId,
            upfrontFeeCollectedAt
        };

        const autoPayObj = {
            enabled: autoPayEnabled,
            mandateType: autoPayEnabled ? apMandateType : '',
            accountHolderName: autoPayEnabled ? apHolder : '',
            maskedAccountNumber: autoPayEnabled ? maskAccountNumber(apAcctNo) : '',
            accountNumberLast4: autoPayEnabled ? apAcctNo.slice(-4) : '',
            accountNumberEncrypted: apAcctEncrypted,
            bankIfsc: autoPayEnabled ? apIfsc : '',
            upiId: autoPayEnabled ? apUpiId : '',
            mandateRef: autoPayEnabled ? apMandateRef : '',
            status: autoPayEnabled ? apStatus : 'NONE'
        };

        const dealerPayoutObj = {
            enabled: dealerEnabled,
            amount: dealerEnabled ? dealerAmount : 0,
            mode: dealerEnabled ? dealerMode : '',
            onlineAccount: dealerEnabled ? dealerOnlineAccount : '',
            dealerName: dealerEnabled ? dealerName : '',
            referenceNo: dealerEnabled ? dealerRef : ''
        };

        const accountDoc = {
            id: accountDocId,
            accountId: accountCode,
            customerId: cust.id,
            customerCode: cust.customerId,
            customerName: cust.name,
            customerMobile: cust.mobile,
            productId: prod.id,
            productCode: prod.productId,
            productName: `${prod.brand} ${prod.model}`,
            productCategory: prod.category,
            productImei: prod.imei || prod.serialNumber || '',
            interestType: calc.interestType,
            rateMode: calc.rateMode,
            interestRate: calc.interestRate,
            tenure: calc.tenure,
            frequency: calc.frequency,
            productPrice: calc.productPrice,
            downPayment: calc.downPayment,
            basePrincipal,
            totalFees,
            fees: feeSummaryObj,
            autoPay: autoPayObj,
            locker: lockerObj,
            dealerPayout: dealerPayoutObj,
            ...(params.creditProfile ? { creditProfile: params.creditProfile } : {}),
            ...(params.riskAssessment ? { riskAssessment: params.riskAssessment } : {}),
            financePrincipal: calc.financePrincipal,
            totalInterest: calc.totalInterest,
            totalPayable: calc.totalPayable,
            installmentAmount: calc.installmentAmount,
            paidTotal: 0,
            paidPrincipal: 0,
            paidInterest: 0,
            outstandingPrincipal: calc.financePrincipal,
            outstandingInterest: calc.totalInterest,
            outstandingTotal: calc.totalPayable,
            startDate,
            firstDueDate: calc.schedule[0]?.dueDate || startDate,
            customDueDay: params.customDueDay || null,
            isVariable: calc.isVariable || false,
            notes: String(params.notes || '').trim(),
            authorizedPerson: String(params.authorizedPerson || actor.username || settings?.partner1Name || 'Parsuram Naik').trim(),
            branch: localStorage.getItem('selected_branch') || 'Branch-1',
            status: 'APPROVED',
            disbursed: false,
            approvedAt: nowIso,
            approvedDate: startDate,
            disbursedAt: null,
            disbursedDate: '',
            agreementStatus: 'GENERATED',
            createdBy: actor.username,
            createdAt: nowIso
        };
        createdAccPayload = accountDoc;

        tx.set(doc(db, EMI_COLLECTIONS.accounts, accountDocId), accountDoc);
        tx.update(prodRef, {
            status: 'FINANCED',
            linkedAccountId: accountCode,
            linkedCustomerId: cust.id,
            updatedAt: nowIso
        });

        for (const row of calc.schedule) {
            const instId = `${accountDocId}_inst_${String(row.installmentNo).padStart(3, '0')}`;
            tx.set(doc(db, EMI_COLLECTIONS.installments, instId), {
                id: instId,
                accountId: accountDocId,
                accountCode,
                customerId: cust.id,
                customerName: cust.name,
                customerMobile: cust.mobile,
                ...row,
                lateFee: 0,
                adjusted: false,
                createdAt: nowIso
            });
        }

        // Phase 1 Ledger note (Loan Approved — Disbursement & Cash/Online debit run in Phase 2 once Agreement is Fully Signed)
        const ledgerId = makeShortUid('LDG');
        tx.set(doc(db, EMI_COLLECTIONS.ledger, ledgerId), {
            id: ledgerId,
            accountId: accountDocId,
            accountCode,
            customerId: cust.id,
            customerName: cust.name,
            date: startDate,
            type: 'LOAN_APPROVED',
            debit: 0,
            credit: 0,
            principalDelta: 0,
            interestDelta: 0,
            runningBalance: 0,
            refId: accountCode,
            description: `Phase 1 Approved: ${prod.brand} ${prod.model} (Financed: ₹${calc.financePrincipal}, ${calc.tenure} EMIs). Awaiting Fully Signed Agreement for Phase 2 Disbursement.`,
            createdBy: actor.username,
            createdAt: nowIso,
            tsSeconds: Math.floor(Date.now() / 1000)
        });

        // If upfront fees were collected prior to Phase 1 save, link them cleanly to this new Loan Account
        if (upfrontFeeTxnId) {
            const feeChannelLabel = feePaymentMode === 'ONLINE' ? `ONLINE - ${feeOnlineAccount}` : feePaymentMode;
            const feeLdgId = makeShortUid('LDG');
            tx.set(doc(db, EMI_COLLECTIONS.ledger, feeLdgId), {
                id: feeLdgId,
                accountId: accountDocId,
                accountCode,
                customerId: cust.id,
                customerName: cust.name,
                date: startDate,
                type: 'FEE_COLLECTION',
                debit: 0,
                credit: totalFees,
                principalDelta: 0,
                interestDelta: 0,
                runningBalance: 0,
                refId: upfrontFeeTxnId,
                mode: feePaymentMode,
                onlineAccount: feeOnlineAccount,
                description: `Upfront Fees Collected (${feeChannelLabel}): Doc ₹${documentationFee}, Lock ₹${deviceLockFee}, AutoPay ₹${autoCollectionFee}, Proc ₹${financeProcessingFee}`,
                createdBy: actor.username,
                createdAt: nowIso,
                tsSeconds: Math.floor(Date.now() / 1000) + 1
            });
            if (preFeeSnap && preFeeSnap.exists()) {
                tx.update(doc(db, 'daily_transactions', upfrontFeeTxnId), {
                    emiAccountId: accountDocId,
                    emiAccountCode: accountCode,
                    customerId: cust.id,
                    customerName: cust.name,
                    note: `${cust.name} (${accountCode})`
                });
            }
            if (preLinkSnap && preLinkSnap.exists()) {
                tx.update(doc(db, EMI_COLLECTIONS.dailyCashLinks, upfrontFeeLinkId), {
                    accountId: accountDocId
                });
            }
        }

        const auditId = makeShortUid('AUD');
        tx.set(doc(db, EMI_COLLECTIONS.auditLogs, auditId), {
            id: auditId,
            action: 'APPROVE_FINANCE_ACCOUNT',
            entityType: 'emi_finance_accounts',
            entityId: accountDocId,
            summary: `Phase 1 Loan Approved: ${accountCode} for ${cust.name} — ₹${calc.financePrincipal} (${calc.tenure} EMIs, awaiting signature)`,
            actor: actor.username,
            actorRole: actor.role,
            after: { accountCode, status: 'APPROVED', disbursed: false, financePrincipal: calc.financePrincipal, totalPayable: calc.totalPayable, tenure: calc.tenure },
            timestamp: nowIso,
            tsSeconds: Math.floor(Date.now() / 1000)
        });
    });

    let approvedWhatsappStatus = { sent: false, skipped: true };
    if (createdAccPayload) {
        approvedWhatsappStatus = await triggerAisensyLoanApprovedCampaign(createdAccPayload);
    }

    return {
        id: accountDocId,
        accountId: accountCode,
        status: 'APPROVED',
        disbursed: false,
        scheduleCount: calc.schedule.length,
        totalPayable: calc.totalPayable,
        approvedWhatsappStatus
    };
}

export async function updateFinanceAccount(accountDocId, params) {
    const actor = requireAdminPermission('edit an existing finance account');
    if (!accountDocId) throw new Error('Finance account ID is required for update.');
    const settings = await getEmiSettings();

    const accRefPre = doc(db, EMI_COLLECTIONS.accounts, accountDocId);
    const accSnapPre = await getDoc(accRefPre);
    if (!accSnapPre.exists()) throw new Error('Finance account not found.');
    const prevAcc = accSnapPre.data();
    const accountCode = prevAcc.accountId || accountDocId;

    const rawFees = params.fees || {};
    const documentationFee = round2(Math.max(0, Number(rawFees.documentationFee || 0)));
    const deviceLockFee = round2(Math.max(0, Number(rawFees.deviceLockFee || 0)));
    const autoCollectionFee = round2(Math.max(0, Number(rawFees.autoCollectionFee || 0)));
    const financeProcessingFee = round2(Math.max(0, Number(rawFees.financeProcessingFee || 0)));
    const totalFees = round2(documentationFee + deviceLockFee + autoCollectionFee + financeProcessingFee);
    const feeTreatment = (rawFees.feeTreatment || 'UPFRONT').toUpperCase() === 'FINANCE' ? 'FINANCE' : 'UPFRONT';
    const rawFeeMode = String(rawFees.feePaymentMode || 'CASH').toUpperCase();
    const feePaymentMode = ['CASH', 'ONLINE', 'UPI', 'BANK'].includes(rawFeeMode) ? rawFeeMode : 'CASH';
    const feeOnlineAccount = feePaymentMode === 'ONLINE' ? String(rawFees.feeOnlineAccount || '').trim() : '';
    const feeReferenceNo = String(rawFees.feeReferenceNo || '').trim();
    const prevFeesObj = prevAcc.fees || {};
    const keepPrevUpfront = feeTreatment === 'UPFRONT' && totalFees > 0 && Boolean(prevFeesObj.upfrontFeeCollected && prevFeesObj.upfrontFeeTxnId);
    const upfrontFeeCollected = Boolean((rawFees.upfrontFeeCollected && rawFees.upfrontFeeTxnId) || keepPrevUpfront);
    const upfrontFeeTxnId = upfrontFeeCollected ? String(rawFees.upfrontFeeTxnId || prevFeesObj.upfrontFeeTxnId || '').trim() : '';
    const upfrontFeeLinkId = upfrontFeeCollected ? String(rawFees.upfrontFeeLinkId || prevFeesObj.upfrontFeeLinkId || '').trim() : '';
    const upfrontFeeCollectedAt = upfrontFeeCollected ? String(rawFees.upfrontFeeCollectedAt || prevFeesObj.upfrontFeeCollectedAt || '').trim() : '';

    if (feeTreatment === 'UPFRONT' && totalFees > 0) {
        if (feePaymentMode === 'ONLINE' && !EMI_ONLINE_ACCOUNTS.includes(feeOnlineAccount)) {
            throw new Error('Please select a valid Online account (online(parsu), online(dalai), online(shop)) for upfront fees.');
        }
        if ((feePaymentMode === 'UPI' || feePaymentMode === 'BANK') && !feeReferenceNo) {
            throw new Error(`Reference / UTR Number is required when collecting upfront fees via ${feePaymentMode}.`);
        }
    }

    const prodPrice = round2(params.productPrice || 0);
    const downPay = round2(params.downPayment || 0);
    if (prodPrice <= 0) throw new Error('Product Price must be greater than 0.');
    const dpCheck = validateDownPayment(prodPrice, downPay);
    if (!dpCheck.valid) throw new Error(dpCheck.error);

    const basePrincipal = round2(Math.max(0, prodPrice - downPay));
    const computedPrincipal = feeTreatment === 'FINANCE' ? round2(basePrincipal + totalFees) : basePrincipal;
    const calcInput = { ...params, financePrincipal: computedPrincipal };

    // AutoPay Mandate (keep existing encrypted account no if left blank on edit)
    const rawAp = params.autoPay || {};
    const autoPayEnabled = Boolean(rawAp.enabled);
    const apMandateType = ['UPI_AUTOPAY', 'ENACH'].includes(String(rawAp.mandateType || 'UPI_AUTOPAY').toUpperCase())
        ? String(rawAp.mandateType || 'UPI_AUTOPAY').toUpperCase()
        : 'UPI_AUTOPAY';
    const apAcctNo = String(rawAp.accountNumber || '').replace(/\s+/g, '');
    const apHolder = String(rawAp.accountHolderName || '').trim();
    const apIfsc = String(rawAp.bankIfsc || '').trim().toUpperCase();
    const apUpiId = String(rawAp.upiId || '').trim();
    const apMandateRef = String(rawAp.mandateRef || '').trim();
    const apStatus = String(rawAp.status || 'REGISTERED').toUpperCase();
    const hasPrevApAcct = Boolean(prevAcc.autoPay?.accountNumberEncrypted || prevAcc.autoPay?.maskedAccountNumber);

    if (autoPayEnabled) {
        if (!apHolder) throw new Error('Account Holder Name is required when AutoPay is enabled.');
        if (!apAcctNo && !hasPrevApAcct) throw new Error('Valid Bank Account Number is required when AutoPay is enabled.');
        if (apAcctNo && apAcctNo.length < 4) throw new Error('Valid Bank Account Number is required when AutoPay is enabled.');
    }
    const apAcctEncrypted = (autoPayEnabled && apAcctNo)
        ? await encryptSensitive(apAcctNo)
        : (autoPayEnabled ? (prevAcc.autoPay?.accountNumberEncrypted || '') : '');
    const apMaskedAcct = (autoPayEnabled && apAcctNo)
        ? maskAccountNumber(apAcctNo)
        : (autoPayEnabled ? (prevAcc.autoPay?.maskedAccountNumber || '') : '');
    const apLast4 = (autoPayEnabled && apAcctNo)
        ? apAcctNo.slice(-4)
        : (autoPayEnabled ? (prevAcc.autoPay?.accountNumberLast4 || '') : '');

    // Safe EMI Locker
    const rawLocker = params.locker || {};
    const lockerEnabled = Boolean(rawLocker.enabled);
    const lockerObj = {
        enabled: lockerEnabled,
        provider: String(rawLocker.provider || settings.lockerProvider || 'Safe EMI Locker').trim(),
        deviceId: String(rawLocker.deviceId || '').trim(),
        status: lockerEnabled ? (String(rawLocker.status || 'REGISTERED').toUpperCase()) : 'DISABLED',
        autoLockOverdueDays: Number(rawLocker.autoLockOverdueDays ?? settings.lockerAutoLockOverdueDays ?? 5),
        updatedAt: new Date().toISOString()
    };

    // Dealer / Shop Payout
    const rawDealer = params.dealerPayout || {};
    const dealerEnabled = Boolean(rawDealer.enabled);
    const dealerAmount = dealerEnabled ? round2(rawDealer.amount || 0) : 0;
    const rawDealerMode = String(rawDealer.mode || '').toUpperCase();
    const dealerMode = ['CASH', 'ONLINE'].includes(rawDealerMode) ? rawDealerMode : '';
    const dealerOnlineAccount = dealerMode === 'ONLINE' ? String(rawDealer.onlineAccount || '').trim() : '';
    const dealerName = String(rawDealer.dealerName || '').trim();
    const dealerRef = String(rawDealer.referenceNo || '').trim();

    if (dealerEnabled) {
        if (dealerAmount <= 0) {
            throw new Error('Please enter Finance Payout Amount for Shop/Dealer payout.');
        }
        if (!['CASH', 'ONLINE'].includes(dealerMode)) {
            throw new Error('Please select Paid To Shop Via (Cash or Online) for Shop/Dealer payout.');
        }
        if (dealerMode === 'ONLINE' && !EMI_ONLINE_ACCOUNTS.includes(dealerOnlineAccount)) {
            throw new Error('Please select a valid Online account (online(parsu), online(dalai), online(shop)) for Shop/Dealer payout.');
        }
    }

    const calc = calculateEmiSchedule(calcInput);
    const custIdToUse = params.customerId || prevAcc.customerId;
    const prodIdToUse = params.productId || prevAcc.productId;

    const acctPaySnap = await getDocs(query(collection(db, EMI_COLLECTIONS.payments), where('accountId', '==', accountDocId)));
    const activePayments = acctPaySnap.docs.map(d => d.data()).filter(p => !p.isReversal && p.status !== 'REVERSED');
    const hasPayments = Number(prevAcc.paidTotal || 0) > 0.009 || activePayments.length > 0;

    const priceChanged = round2(prevAcc.productPrice || 0) !== round2(calc.productPrice);
    const dpChanged = round2(prevAcc.downPayment || 0) !== round2(calc.downPayment);
    const rateChanged = round2(prevAcc.interestRate || 0) !== round2(calc.interestRate)
        || (prevAcc.interestType || '') !== calc.interestType
        || (prevAcc.rateMode || '') !== calc.rateMode;
    const tenureChanged = Number(prevAcc.tenure || 0) !== Number(calc.tenure)
        || (prevAcc.frequency || '') !== calc.frequency;
    const feeChanged = round2(prevAcc.totalFees || 0) !== totalFees
        || (prevAcc.fees?.feeTreatment || 'UPFRONT') !== feeTreatment;
    const dealerCoreChanged = Boolean(prevAcc.dealerPayout?.enabled) !== dealerEnabled
        || round2(prevAcc.dealerPayout?.amount || 0) !== (dealerEnabled ? dealerAmount : 0)
        || (prevAcc.dealerPayout?.mode || '') !== (dealerEnabled ? dealerMode : '')
        || (prevAcc.dealerPayout?.onlineAccount || '') !== (dealerEnabled ? dealerOnlineAccount : '');
    const scheduleDateChanged = (params.startDate || prevAcc.startDate) !== prevAcc.startDate
        || (params.firstDueDate || prevAcc.firstDueDate) !== prevAcc.firstDueDate;

    if (hasPayments && (priceChanged || dpChanged || rateChanged || tenureChanged || feeChanged || dealerCoreChanged || scheduleDateChanged)) {
        throw new Error(`EMI payments (${round2(prevAcc.paidTotal || 0)}) are already recorded on ${accountCode}. Reverse payments first to change Price, Down Payment, Rate, Tenure, Dates, or Dealer Payout (Customer, Product, Locker & AutoPay can be saved directly).`);
    }

    const nowIso = new Date().toISOString();
    const startDate = params.startDate || prevAcc.startDate || todayISO();

    const feeSummaryObj = {
        documentationFee,
        deviceLockFee,
        autoCollectionFee,
        financeProcessingFee,
        totalFees,
        feeTreatment,
        feePaymentMode: feeTreatment === 'UPFRONT' && totalFees > 0 ? feePaymentMode : '',
        feeOnlineAccount: feeTreatment === 'UPFRONT' && totalFees > 0 && feePaymentMode === 'ONLINE' ? feeOnlineAccount : '',
        feeReferenceNo: feeTreatment === 'UPFRONT' && totalFees > 0 ? feeReferenceNo : '',
        upfrontFeeCollected,
        upfrontFeeTxnId,
        upfrontFeeLinkId,
        upfrontFeeCollectedAt
    };

    const autoPayObj = {
        enabled: autoPayEnabled,
        mandateType: autoPayEnabled ? apMandateType : '',
        accountHolderName: autoPayEnabled ? apHolder : '',
        maskedAccountNumber: autoPayEnabled ? apMaskedAcct : '',
        accountNumberLast4: autoPayEnabled ? apLast4 : '',
        accountNumberEncrypted: apAcctEncrypted,
        bankIfsc: autoPayEnabled ? apIfsc : '',
        upiId: autoPayEnabled ? apUpiId : '',
        mandateRef: autoPayEnabled ? apMandateRef : '',
        status: autoPayEnabled ? apStatus : 'NONE'
    };

    const dealerPayoutObj = {
        enabled: dealerEnabled,
        amount: dealerEnabled ? dealerAmount : 0,
        mode: dealerEnabled ? dealerMode : '',
        onlineAccount: dealerEnabled ? dealerOnlineAccount : '',
        dealerName: dealerEnabled ? dealerName : '',
        referenceNo: dealerEnabled ? dealerRef : ''
    };

    const existingInsts = await listInstallmentsByAccount(accountDocId);

    if (hasPayments) {
        await runTransaction(db, async (tx) => {
            const custSnap = await tx.get(doc(db, EMI_COLLECTIONS.customers, custIdToUse));
            const prodSnap = await tx.get(doc(db, EMI_COLLECTIONS.products, prodIdToUse));
            const accSnap = await tx.get(accRefPre);
            if (!custSnap.exists()) throw new Error('Customer record not found.');
            if (!prodSnap.exists()) throw new Error('Product record not found.');
            if (!accSnap.exists()) throw new Error('Finance account not found.');
            const cust = custSnap.data();
            const prod = prodSnap.data();

            tx.update(accRefPre, {
                customerName: cust.name,
                customerMobile: cust.mobile,
                productName: `${prod.brand} ${prod.model}`,
                productCategory: prod.category,
                productImei: prod.imei || prod.serialNumber || '',
                autoPay: autoPayObj,
                locker: lockerObj,
                ...(params.creditProfile ? { creditProfile: params.creditProfile } : {}),
                ...(params.riskAssessment ? { riskAssessment: params.riskAssessment } : {}),
                'dealerPayout.dealerName': dealerEnabled ? dealerName : '',
                'dealerPayout.referenceNo': dealerEnabled ? dealerRef : '',
                notes: String(params.notes ?? prevAcc.notes ?? '').trim(),
                ...(params.authorizedPerson ? { authorizedPerson: String(params.authorizedPerson).trim() } : {}),
                updatedBy: actor.username,
                updatedAt: nowIso
            });

            for (const row of existingInsts) {
                tx.update(doc(db, EMI_COLLECTIONS.installments, row.id), {
                    customerName: cust.name,
                    customerMobile: cust.mobile,
                    updatedAt: nowIso
                });
            }

            const auditId = makeShortUid('AUD');
            tx.set(doc(db, EMI_COLLECTIONS.auditLogs, auditId), {
                id: auditId,
                action: 'UPDATE_FINANCE_ACCOUNT',
                entityType: 'emi_finance_accounts',
                entityId: accountDocId,
                summary: `Updated metadata on ${accountCode} (${cust.name} · ${prod.brand} ${prod.model})`,
                actor: actor.username,
                actorRole: actor.role,
                timestamp: nowIso,
                tsSeconds: Math.floor(Date.now() / 1000)
            });
        });
        return { id: accountDocId, accountId: accountCode, scheduleCount: existingInsts.length, totalPayable: prevAcc.totalPayable, metadataOnly: true };
    }

    // Full schedule & daily-cash re-sync (when zero payments recorded yet)
    const alreadyDisbursed = prevAcc.disbursed !== false && prevAcc.status !== 'APPROVED';
    const hasPreCollectedUpfront = Boolean(upfrontFeeCollected && upfrontFeeTxnId);
    const oldLinks = [];
    const linkIdsToCheck = hasPreCollectedUpfront
        ? [`link_disb_${accountDocId}`]
        : [`link_disb_${accountDocId}`, `link_fee_${accountDocId}`];
    for (const lid of linkIdsToCheck) {
        const lSnap = await getDoc(doc(db, EMI_COLLECTIONS.dailyCashLinks, lid));
        if (lSnap.exists()) oldLinks.push({ id: lSnap.id, ...lSnap.data() });
    }
    if (oldLinks.length > 0 || alreadyDisbursed) {
        await revertDailyLinksAndTxns(oldLinks, {
            extraDailyTxnIds: hasPreCollectedUpfront
                ? [`emi_disb_${accountDocId}`]
                : [`emi_disb_${accountDocId}`, `emi_fee_${accountDocId}`, `emi_fee_online_${accountDocId}`]
        });
    }

    const shouldLinkFeeDaily = alreadyDisbursed && !hasPreCollectedUpfront && feeTreatment === 'UPFRONT' && totalFees > 0 && ['CASH', 'ONLINE'].includes(feePaymentMode) && settings.autoLinkDailyCash !== false;
    const shouldLinkDealerDaily = alreadyDisbursed && dealerEnabled && dealerAmount > 0 && settings.autoLinkDailyCash !== false;
    const existingEntryDocId = (shouldLinkFeeDaily || shouldLinkDealerDaily)
        ? await findDailyEntryDocIdForDate(startDate)
        : null;

    await runTransaction(db, async (tx) => {
        const custRef = doc(db, EMI_COLLECTIONS.customers, custIdToUse);
        const prodRef = doc(db, EMI_COLLECTIONS.products, prodIdToUse);
        const custSnap = await tx.get(custRef);
        const prodSnap = await tx.get(prodRef);
        const preFeeSnap = upfrontFeeTxnId ? await tx.get(doc(db, 'daily_transactions', upfrontFeeTxnId)) : null;
        const preLinkSnap = upfrontFeeLinkId ? await tx.get(doc(db, EMI_COLLECTIONS.dailyCashLinks, upfrontFeeLinkId)) : null;
        const accSnap = await tx.get(accRefPre);

        if (!custSnap.exists()) throw new Error('Selected customer record was not found.');
        if (!prodSnap.exists()) throw new Error('Selected product record was not found.');
        if (!accSnap.exists()) throw new Error('Finance account not found.');

        const cust = custSnap.data();
        const prod = prodSnap.data();

        let entryRef = null;
        let entrySnap = null;
        if (existingEntryDocId) {
            entryRef = doc(db, 'entries', existingEntryDocId);
            entrySnap = await tx.get(entryRef);
        }

        if (prevAcc.productId && prevAcc.productId !== prod.id) {
            tx.update(doc(db, EMI_COLLECTIONS.products, prevAcc.productId), {
                status: 'AVAILABLE',
                linkedAccountId: '',
                linkedCustomerId: '',
                updatedAt: nowIso
            });
        }
        tx.update(prodRef, {
            status: 'FINANCED',
            linkedAccountId: accountCode,
            linkedCustomerId: cust.id,
            updatedAt: nowIso
        });

        tx.update(accRefPre, {
            customerId: cust.id,
            customerCode: cust.customerId,
            customerName: cust.name,
            customerMobile: cust.mobile,
            productId: prod.id,
            productCode: prod.productId,
            productName: `${prod.brand} ${prod.model}`,
            productCategory: prod.category,
            productImei: prod.imei || prod.serialNumber || '',
            interestType: calc.interestType,
            rateMode: calc.rateMode,
            interestRate: calc.interestRate,
            tenure: calc.tenure,
            frequency: calc.frequency,
            productPrice: calc.productPrice,
            downPayment: calc.downPayment,
            basePrincipal,
            totalFees,
            fees: feeSummaryObj,
            autoPay: autoPayObj,
            locker: lockerObj,
            dealerPayout: dealerPayoutObj,
            ...(params.creditProfile ? { creditProfile: params.creditProfile } : {}),
            ...(params.riskAssessment ? { riskAssessment: params.riskAssessment } : {}),
            financePrincipal: calc.financePrincipal,
            totalInterest: calc.totalInterest,
            totalPayable: calc.totalPayable,
            installmentAmount: calc.installmentAmount,
            outstandingPrincipal: calc.financePrincipal,
            outstandingInterest: calc.totalInterest,
            outstandingTotal: calc.totalPayable,
            startDate,
            firstDueDate: calc.schedule[0]?.dueDate || startDate,
            customDueDay: params.customDueDay || null,
            isVariable: calc.isVariable || false,
            notes: String(params.notes ?? prevAcc.notes ?? '').trim(),
            ...(params.authorizedPerson ? { authorizedPerson: String(params.authorizedPerson).trim() } : {}),
            updatedBy: actor.username,
            updatedAt: nowIso
        });

        for (const oldRow of existingInsts) {
            tx.delete(doc(db, EMI_COLLECTIONS.installments, oldRow.id));
        }
        for (const row of calc.schedule) {
            const instId = `${accountDocId}_inst_${String(row.installmentNo).padStart(3, '0')}`;
            tx.set(doc(db, EMI_COLLECTIONS.installments, instId), {
                id: instId,
                accountId: accountDocId,
                accountCode,
                customerId: cust.id,
                customerName: cust.name,
                customerMobile: cust.mobile,
                ...row,
                lateFee: 0,
                adjusted: false,
                createdAt: nowIso,
                updatedAt: nowIso
            });
        }

        const entryMovements = [];
        const tsSecBase = Math.floor(Date.now() / 1000);

        if (upfrontFeeTxnId) {
            if (preFeeSnap && preFeeSnap.exists()) {
                tx.update(doc(db, 'daily_transactions', upfrontFeeTxnId), {
                    emiAccountId: accountDocId,
                    emiAccountCode: accountCode,
                    customerId: cust.id,
                    customerName: cust.name,
                    note: `${cust.name} (${accountCode})`
                });
            }
            if (preLinkSnap && preLinkSnap.exists()) {
                tx.update(doc(db, EMI_COLLECTIONS.dailyCashLinks, upfrontFeeLinkId), {
                    accountId: accountDocId
                });
            }
        } else if (shouldLinkFeeDaily) {
            const feeTxnId = feePaymentMode === 'ONLINE' ? `emi_fee_online_${accountDocId}` : `emi_fee_${accountDocId}`;
            tx.set(doc(db, 'daily_transactions', feeTxnId), buildDailyTxnRecord({
                type: 'PROCESSING_FEE',
                amount: totalFees,
                mode: feePaymentMode,
                onlineAccount: feeOnlineAccount,
                referenceNo: feeReferenceNo,
                note: `${cust.name} (${accountCode})`,
                remark: `Upfront EMI Fees | Doc:₹${documentationFee} Lock:₹${deviceLockFee} Auto:₹${autoCollectionFee} Proc:₹${financeProcessingFee}`,
                extraFields: { emiAccountId: accountDocId, emiAccountCode: accountCode, customerName: cust.name, emiComponent: 'PROCESSING_FEE' },
                date: startDate,
                tsSec: tsSecBase + 1,
                nowIso
            }));
            entryMovements.push({ delta: totalFees, mode: feePaymentMode, onlineAccount: feeOnlineAccount, affectIncome: true });
            tx.set(doc(db, EMI_COLLECTIONS.dailyCashLinks, `link_fee_${accountDocId}`), {
                id: `link_fee_${accountDocId}`,
                paymentId: feeTxnId,
                accountId: accountDocId,
                direction: 'IN',
                mode: feePaymentMode,
                onlineAccount: feeOnlineAccount,
                amount: totalFees,
                date: startDate,
                dailyTxnDocId: feeTxnId,
                linkedEntryDocId: existingEntryDocId || null,
                entryUpdated: Boolean(entrySnap && entrySnap.exists()),
                createdBy: actor.username,
                createdAt: nowIso
            });
        }

        if (shouldLinkDealerDaily) {
            const disbTxnId = `emi_disb_${accountDocId}`;
            const shopChannelLabel = dealerMode === 'ONLINE' ? `ONLINE - ${dealerOnlineAccount}` : 'CASH';
            tx.set(doc(db, 'daily_transactions', disbTxnId), buildDailyTxnRecord({
                type: 'EMI_DISBURSEMENT',
                amount: dealerAmount,
                mode: dealerMode,
                onlineAccount: dealerOnlineAccount,
                referenceNo: dealerRef,
                note: `${cust.name} (${accountCode})`,
                remark: `Dealer: ${dealerName || 'Shop'} (${shopChannelLabel}) | ${prod.brand} ${prod.model}`,
                extraFields: { emiAccountId: accountDocId, emiAccountCode: accountCode, customerId: cust.id, customerCode: cust.customerId, customerName: cust.name, dealerName, dealerAmount },
                date: startDate,
                tsSec: tsSecBase + 2,
                nowIso
            }));
            entryMovements.push({ delta: -dealerAmount, mode: dealerMode, onlineAccount: dealerOnlineAccount, affectIncome: false });
            tx.set(doc(db, EMI_COLLECTIONS.dailyCashLinks, `link_disb_${accountDocId}`), {
                id: `link_disb_${accountDocId}`,
                paymentId: disbTxnId,
                accountId: accountDocId,
                direction: 'OUT',
                mode: dealerMode,
                onlineAccount: dealerOnlineAccount,
                amount: -dealerAmount,
                date: startDate,
                dailyTxnDocId: disbTxnId,
                linkedEntryDocId: existingEntryDocId || null,
                entryUpdated: Boolean(entrySnap && entrySnap.exists()),
                createdBy: actor.username,
                createdAt: nowIso
            });
        }

        if (entryMovements.length > 0) {
            applyMultiDailyEntryDeltas(tx, entrySnap, entryRef, entryMovements);
        }

        const auditId = makeShortUid('AUD');
        tx.set(doc(db, EMI_COLLECTIONS.auditLogs, auditId), {
            id: auditId,
            action: 'UPDATE_FINANCE_ACCOUNT',
            entityType: 'emi_finance_accounts',
            entityId: accountDocId,
            summary: `Updated finance ${accountCode} for ${cust.name} — ₹${calc.financePrincipal} (${calc.tenure} EMIs)`,
            actor: actor.username,
            actorRole: actor.role,
            before: { financePrincipal: prevAcc.financePrincipal, totalPayable: prevAcc.totalPayable, tenure: prevAcc.tenure },
            after: { financePrincipal: calc.financePrincipal, totalPayable: calc.totalPayable, tenure: calc.tenure },
            timestamp: nowIso,
            tsSeconds: Math.floor(Date.now() / 1000)
        });
    });

    return { id: accountDocId, accountId: accountCode, scheduleCount: calc.schedule.length, totalPayable: calc.totalPayable, updated: true };
}

export async function updateFinanceDeviceLockStatus(accountId, nextStatus, reason = '') {
    const actor = requireAdminPermission('update Safe EMI Locker status');
    const valid = ['REGISTERED', 'UNLOCKED', 'LOCKED', 'DISABLED'];
    const st = String(nextStatus || '').toUpperCase();
    if (!valid.includes(st)) throw new Error('Invalid Safe EMI Locker status.');

    const accRef = doc(db, EMI_COLLECTIONS.accounts, accountId);
    const snap = await getDoc(accRef);
    if (!snap.exists()) throw new Error('Finance account not found.');
    const acc = snap.data();
    const prevStatus = acc.locker?.status || 'NONE';
    const nowIso = new Date().toISOString();

    const nextLocker = {
        ...(acc.locker || {}),
        enabled: st !== 'DISABLED',
        status: st,
        updatedAt: nowIso,
        updatedBy: actor.username
    };
    await updateDoc(accRef, { locker: nextLocker, updatedAt: nowIso });
    await writeAuditLog(
        'UPDATE_LOCKER_STATUS',
        'emi_finance_accounts',
        accountId,
        `Safe EMI Locker ${prevStatus} → ${st} (${acc.accountId})${reason ? ': ' + reason : ''}`,
        { status: prevStatus },
        { status: st }
    );
    return nextLocker;
}

/**
 * Authorized Manual Schedule Adjustment with Audit Trail
 */
export async function adjustInstallmentScheduleRow(installmentId, updates, reason) {
    const actor = requireAdminPermission('adjust an EMI installment schedule');
    if (!reason || String(reason).trim().length < 4) {
        throw new Error('Adjustment reason (minimum 4 characters) is mandatory for audit compliance.');
    }

    const nowIso = new Date().toISOString();
    await runTransaction(db, async (tx) => {
        const instRef = doc(db, EMI_COLLECTIONS.installments, installmentId);
        const instSnap = await tx.get(instRef);
        if (!instSnap.exists()) throw new Error('Installment not found.');
        const before = instSnap.data();

        const accRef = doc(db, EMI_COLLECTIONS.accounts, before.accountId);
        const accSnap = await tx.get(accRef);
        if (!accSnap.exists()) throw new Error('Linked finance account not found.');
        const acc = accSnap.data();

        const newDueDate = updates.dueDate || before.dueDate;
        const newPrin = updates.principalComponent !== undefined ? round2(updates.principalComponent) : round2(before.principalComponent);
        const newInt = updates.interestComponent !== undefined ? round2(updates.interestComponent) : round2(before.interestComponent);
        const newTotal = round2(newPrin + newInt);
        const paidAmt = round2(before.paidAmount || 0);

        if (newTotal < paidAmt) {
            throw new Error(`New installment amount (₹${newTotal}) cannot be less than already paid amount (₹${paidAmt}).`);
        }

        const newRemaining = round2(newTotal - paidAmt);
        const newStatus = newRemaining <= 0.009 ? 'PAID' : (paidAmt > 0 ? 'PARTIAL' : 'PENDING');

        const prinDiff = round2(newPrin - round2(before.principalComponent));
        const intDiff = round2(newInt - round2(before.interestComponent));
        const totalDiff = round2(prinDiff + intDiff);

        const after = {
            ...before,
            dueDate: newDueDate,
            principalComponent: newPrin,
            interestComponent: newInt,
            totalInstallment: newTotal,
            remainingAmount: newRemaining,
            status: newStatus,
            adjusted: true,
            updatedAt: nowIso
        };

        tx.update(instRef, {
            dueDate: newDueDate,
            principalComponent: newPrin,
            interestComponent: newInt,
            totalInstallment: newTotal,
            remainingAmount: newRemaining,
            status: newStatus,
            adjusted: true,
            updatedAt: nowIso
        });

        tx.update(accRef, {
            financePrincipal: round2((acc.financePrincipal || 0) + prinDiff),
            totalInterest: round2((acc.totalInterest || 0) + intDiff),
            totalPayable: round2((acc.totalPayable || 0) + totalDiff),
            outstandingPrincipal: round2(Math.max(0, (acc.outstandingPrincipal || 0) + prinDiff)),
            outstandingInterest: round2(Math.max(0, (acc.outstandingInterest || 0) + intDiff)),
            outstandingTotal: round2(Math.max(0, (acc.outstandingTotal || 0) + totalDiff)),
            updatedAt: nowIso
        });

        const adjId = makeShortUid('ADJ');
        tx.set(doc(db, EMI_COLLECTIONS.adjustments, adjId), {
            id: adjId,
            accountId: acc.id,
            accountCode: acc.accountId,
            installmentId,
            installmentNo: before.installmentNo,
            reason: String(reason).trim(),
            beforeSnapshot: { dueDate: before.dueDate, principalComponent: before.principalComponent, interestComponent: before.interestComponent, totalInstallment: before.totalInstallment },
            afterSnapshot: { dueDate: newDueDate, principalComponent: newPrin, interestComponent: newInt, totalInstallment: newTotal },
            adjustedBy: actor.username,
            adjustedAt: nowIso
        });

        if (totalDiff !== 0) {
            const ledgerId = makeShortUid('LDG');
            tx.set(doc(db, EMI_COLLECTIONS.ledger, ledgerId), {
                id: ledgerId,
                accountId: acc.id,
                accountCode: acc.accountId,
                customerId: acc.customerId,
                customerName: acc.customerName,
                date: todayISO(),
                type: 'ADJUSTMENT',
                debit: totalDiff > 0 ? totalDiff : 0,
                credit: totalDiff < 0 ? Math.abs(totalDiff) : 0,
                principalDelta: prinDiff,
                interestDelta: intDiff,
                runningBalance: round2(Math.max(0, (acc.outstandingTotal || 0) + totalDiff)),
                refId: adjId,
                description: `Schedule adjustment EMI #${before.installmentNo}: ${String(reason).trim()}`,
                createdBy: actor.username,
                createdAt: nowIso,
                tsSeconds: Math.floor(Date.now() / 1000)
            });
        }

        const auditId = makeShortUid('AUD');
        tx.set(doc(db, EMI_COLLECTIONS.auditLogs, auditId), {
            id: auditId,
            action: 'ADJUST_SCHEDULE',
            entityType: 'emi_installments',
            entityId: installmentId,
            summary: `Adjusted ${acc.accountId} EMI #${before.installmentNo}: ${String(reason).trim()}`,
            actor: actor.username,
            actorRole: actor.role,
            before: { dueDate: before.dueDate, totalInstallment: before.totalInstallment },
            after: { dueDate: newDueDate, totalInstallment: newTotal },
            timestamp: nowIso,
            tsSeconds: Math.floor(Date.now() / 1000)
        });
    });
}

// ==================== PAYMENTS, RECEIPTS & ATOMIC DAILY CASH INTEGRATION ====================
export async function listPayments() {
    const snap = await getDocs(collection(db, EMI_COLLECTIONS.payments));
    return snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (b.tsSeconds || 0) - (a.tsSeconds || 0));
}

export async function listReceipts() {
    const snap = await getDocs(collection(db, EMI_COLLECTIONS.receipts));
    return snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.issuedAt || '').localeCompare(String(a.issuedAt || '')));
}

export async function listLedgerEntries(accountId = null, customerId = null) {
    let qRef = collection(db, EMI_COLLECTIONS.ledger);
    if (accountId) {
        qRef = query(qRef, where('accountId', '==', accountId));
    } else if (customerId) {
        qRef = query(qRef, where('customerId', '==', customerId));
    }
    const snap = await getDocs(qRef);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.tsSeconds || 0) - (b.tsSeconds || 0));
}

/**
 * Find existing Daily Record (`entries`) doc ID for a date (outside transaction; verified inside transaction).
 */
async function findDailyEntryDocIdForDate(dateStr) {
    const formats = getPossibleDateFormats(dateStr);
    if (formats.length === 0) return null;
    const snap = await getDocs(query(collection(db, 'entries'), where('date', 'in', formats), limit(1)));
    if (snap.empty) return null;
    return snap.docs[0].id;
}

/**
 * Atomic EMI Payment Collection:
 * - Prevents duplicates via deterministic paymentId/idempotencyKey & link_${paymentId}
 * - Allocates across unpaid installments (partial, full, advance) or performs Early Settlement foreclosure
 * - Generates immutable Payment, Allocations, Ledger, Receipt & Audit Log
 * - ONLY when mode === 'CASH': atomically links Daily Cash (`daily_transactions` + `emi_daily_cash_links` + `entries.details.cash`)
 * - UPI & BANK never increase Daily Cash!
 */
export async function recordEmiPayment(payload) {
    const actor = getCurrentUserContext();
    const settings = await getEmiSettings();

    if (!actor.isAdmin && settings.allowStaffCollection === false) {
        throw new Error('Permission Denied: EMI collection by staff is currently disabled in EMI Settings.');
    }

    const accountId = String(payload.accountId || '').trim();
    const amount = round2(payload.amount);
    const mode = String(payload.mode || 'CASH').toUpperCase();
    const onlineAccount = mode === 'ONLINE' ? String(payload.onlineAccount || payload.bankOrUpiName || '').trim() : '';
    const paymentDate = payload.paymentDate || todayISO();
    const referenceNo = String(payload.referenceNo || '').trim();
    const bankOrUpiName = mode === 'ONLINE' ? onlineAccount : String(payload.bankOrUpiName || '').trim();
    const notes = String(payload.notes || '').trim();
    const isForeclosure = Boolean(payload.isForeclosure);
    const discountAmount = round2(payload.discountAmount || 0);
    const foreclosureFeePercent = round2(payload.foreclosureFeePercent ?? settings.foreclosureFeePercent ?? 0);

    if (!accountId) throw new Error('Finance Account is required.');
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('Collection amount must be greater than 0.');
    if (!['CASH', 'ONLINE', 'UPI', 'BANK'].includes(mode)) throw new Error('Payment mode must be CASH or ONLINE.');
    if (mode === 'ONLINE' && !EMI_ONLINE_ACCOUNTS.includes(onlineAccount)) {
        throw new Error('Please select an Online account (online(parsu), online(dalai), or online(shop)).');
    }
    if ((mode === 'UPI' || mode === 'BANK') && !referenceNo) {
        throw new Error(`Transaction/UTR Reference Number is required for ${mode} payments.`);
    }

    await callServerValidation('/api/emi/validate-payment', {
        accountId, amount, mode, onlineAccount, paymentDate, referenceNo, isForeclosure
    });

    // Idempotency key prevents accidental double-clicks or network retries creating duplicate payments/Daily Txn entries
    const idempotencyKey = payload.idempotencyKey || makeShortUid('IDEM');
    const paymentId = payload.paymentId || `EMIPAY_${idempotencyKey}`;
    const receiptNo = makeShortUid('RCPT');

    // Pre-fetch installment IDs and matching Daily Entry doc ID for this date so all writes execute inside Firestore Transaction
    const preInsts = await listInstallmentsByAccount(accountId);
    const shouldLinkDaily = ['CASH', 'ONLINE'].includes(mode) && settings.autoLinkDailyCash !== false;
    const existingEntryDocId = shouldLinkDaily
        ? await findDailyEntryDocIdForDate(paymentDate)
        : null;

    // Duplicate UTR guard when a non-empty reference is provided for Online/UPI/Bank
    if (referenceNo && ['ONLINE', 'UPI', 'BANK'].includes(mode)) {
        const dupSnap = await getDocs(query(collection(db, EMI_COLLECTIONS.payments), where('referenceNo', '==', referenceNo)));
        const activeDup = dupSnap.docs.find(d => d.data().status !== 'REVERSED');
        if (activeDup) {
            throw new Error(`Duplicate Reference/UTR: ${referenceNo} is already used by ${activeDup.id}.`);
        }
    }

    // Repeat / rapid double-submit guard on same account
    const acctPaySnap = await getDocs(query(collection(db, EMI_COLLECTIONS.payments), where('accountId', '==', accountId)));
    const activeSameAcct = acctPaySnap.docs
        .map(d => d.data())
        .filter(p => !p.isReversal && p.status === 'POSTED' && round2(p.amount) === amount && p.mode === mode && p.paymentDate === paymentDate);
    if (activeSameAcct.length > 0) {
        const nowMs = Date.now();
        const rapidDup = activeSameAcct.find(p => p.createdAt && (nowMs - Date.parse(p.createdAt)) < 60000);
        if (rapidDup) {
            throw new Error(`Duplicate entry blocked: An identical ₹${amount} (${mode}) payment (${rapidDup.receiptNo}) was just recorded.`);
        }
        if (!payload.allowDuplicateSameDay) {
            throw new Error(`Duplicate entry blocked: ₹${amount} (${mode}) is already posted for ${paymentDate} (${activeSameAcct[0].receiptNo}). Confirm duplicate only if intentional.`);
        }
    }

    const nowIso = new Date().toISOString();
    const tsSec = Math.floor(Date.now() / 1000);
    let receiptData = null;

    await runTransaction(db, async (tx) => {
        const payRef = doc(db, EMI_COLLECTIONS.payments, paymentId);
        const dupPaySnap = await tx.get(payRef);
        if (dupPaySnap.exists()) {
            throw new Error('Duplicate submission blocked: This payment transaction was already recorded.');
        }

        const linkRef = doc(db, EMI_COLLECTIONS.dailyCashLinks, `link_${paymentId}`);
        if (shouldLinkDaily) {
            const dupLinkSnap = await tx.get(linkRef);
            if (dupLinkSnap.exists()) {
                throw new Error('Duplicate Daily Record entry blocked: Daily link already exists for this payment.');
            }
        }

        const accRef = doc(db, EMI_COLLECTIONS.accounts, accountId);
        const accSnap = await tx.get(accRef);
        if (!accSnap.exists()) throw new Error('Finance account not found.');
        const acc = accSnap.data();
        if (acc.status === 'APPROVED' || acc.disbursed === false) {
            throw new Error(`Loan ${acc.accountId} is only APPROVED (awaiting Fully Signed Agreement & Disbursement). Collect EMI after signing.`);
        }
        if (acc.status === 'CLOSED' || acc.status === 'FORECLOSED') {
            throw new Error(`Finance account ${acc.accountId} is already ${acc.status}.`);
        }

        const liveInsts = [];
        for (const r of preInsts) {
            const snap = await tx.get(doc(db, EMI_COLLECTIONS.installments, r.id));
            if (snap.exists()) liveInsts.push(snap.data());
        }

        let entrySnap = null;
        let entryRef = null;
        if (shouldLinkDaily && existingEntryDocId) {
            entryRef = doc(db, 'entries', existingEntryDocId);
            entrySnap = await tx.get(entryRef);
        }

        let allocResult;
        let newAccountStatus = 'ACTIVE';
        let newPaidPrincipal = round2(acc.paidPrincipal || 0);
        let newPaidInterest = round2(acc.paidInterest || 0);
        let newPaidTotal = round2((acc.paidTotal || 0) + amount);
        let newOutPrincipal = round2(acc.outstandingPrincipal || 0);
        let newOutInterest = round2(acc.outstandingInterest || 0);
        let newOutTotal = 0;

        if (isForeclosure) {
            const quote = calculateEarlySettlement(acc, liveInsts, {
                foreclosureFeePercent,
                discountAmount,
                includeNextPeriodInterest: true
            });
            if (Math.abs(amount - quote.settlementPayable) > 1) {
                throw new Error(`Foreclosure requires exact settlement amount ₹${quote.settlementPayable} (received ₹${amount}).`);
            }
            allocResult = {
                allocations: liveInsts.filter(i => round2(i.remainingAmount) > 0).map(i => ({
                    installmentId: i.id,
                    installmentNo: i.installmentNo,
                    allocatedAmount: round2(i.remainingAmount),
                    allocatedPrincipal: round2(Math.max(0, i.principalComponent - (i.paidPrincipal || 0))),
                    allocatedInterest: 0
                })),
                totalAllocatedPrincipal: quote.outstandingPrincipal,
                totalAllocatedInterest: round2(Math.max(0, amount - quote.outstandingPrincipal)),
                unallocatedExcess: 0
            };
            newPaidPrincipal = round2(newPaidPrincipal + quote.outstandingPrincipal);
            newPaidInterest = round2(newPaidInterest + Math.max(0, amount - quote.outstandingPrincipal));
            newOutPrincipal = 0;
            newOutInterest = 0;
            newOutTotal = 0;
            newAccountStatus = 'FORECLOSED';

            for (const row of liveInsts) {
                if (round2(row.remainingAmount) > 0) {
                    tx.update(doc(db, EMI_COLLECTIONS.installments, row.id), {
                        paidAmount: row.totalInstallment,
                        paidPrincipal: row.principalComponent,
                        paidInterest: row.interestComponent,
                        remainingAmount: 0,
                        status: 'FORECLOSED',
                        updatedAt: nowIso
                    });
                }
            }
        } else {
            const maxCollectable = round2(liveInsts.reduce((s, r) => s + round2(r.remainingAmount), 0));
            if (amount > round2(maxCollectable + 0.05)) {
                throw new Error(`Amount ₹${amount} exceeds total remaining balance ₹${maxCollectable}. Use Early Settlement for foreclosure.`);
            }
            allocResult = allocatePaymentToInstallments(amount, liveInsts);

            for (const upd of allocResult.updatedInstallments) {
                const orig = liveInsts.find(r => r.id === upd.id);
                if (!orig || orig.paidAmount !== upd.paidAmount || orig.status !== upd.status) {
                    tx.update(doc(db, EMI_COLLECTIONS.installments, upd.id), {
                        paidAmount: upd.paidAmount,
                        paidPrincipal: upd.paidPrincipal,
                        paidInterest: upd.paidInterest,
                        remainingAmount: upd.remainingAmount,
                        status: upd.status,
                        updatedAt: nowIso
                    });
                }
            }

            newPaidPrincipal = round2(newPaidPrincipal + allocResult.totalAllocatedPrincipal);
            newPaidInterest = round2(newPaidInterest + allocResult.totalAllocatedInterest);
            newOutPrincipal = round2(Math.max(0, (acc.financePrincipal || 0) - newPaidPrincipal));
            newOutInterest = round2(Math.max(0, (acc.totalInterest || 0) - newPaidInterest));
            newOutTotal = round2(Math.max(0, maxCollectable - amount));
            if (newOutTotal <= 0.01) {
                newOutTotal = 0;
                newOutPrincipal = 0;
                newOutInterest = 0;
                newAccountStatus = 'CLOSED';
            }
        }

        // Release product only if account stays active or note closed cleanly (closed keeps history link)
        tx.update(accRef, {
            paidTotal: newPaidTotal,
            paidPrincipal: newPaidPrincipal,
            paidInterest: newPaidInterest,
            outstandingPrincipal: newOutPrincipal,
            outstandingInterest: newOutInterest,
            outstandingTotal: newOutTotal,
            status: newAccountStatus,
            lastPaymentDate: paymentDate,
            ...(newAccountStatus !== 'ACTIVE' ? { closedAt: nowIso } : {}),
            updatedAt: nowIso
        });

        const prinAmt = round2(allocResult.totalAllocatedPrincipal || 0);
        const intAmt = round2(Math.max(0, round2(amount - prinAmt)));
        const prinTxnDocId = (shouldLinkDaily && prinAmt > 0) ? `emi_${mode === 'ONLINE' ? 'online' : 'cash'}_${paymentId}` : '';
        const intTxnDocId = (shouldLinkDaily && intAmt > 0) ? `emi_int_${mode === 'ONLINE' ? 'online' : 'cash'}_${paymentId}` : '';
        const dailyTxnDocId = prinTxnDocId || intTxnDocId;

        const paymentDoc = {
            id: paymentId,
            paymentId,
            idempotencyKey,
            accountId: acc.id,
            accountCode: acc.accountId,
            customerId: acc.customerId,
            customerCode: acc.customerCode || '',
            customerName: acc.customerName,
            customerMobile: acc.customerMobile || '',
            productName: acc.productName || '',
            amount,
            allocatedPrincipal: allocResult.totalAllocatedPrincipal,
            allocatedInterest: allocResult.totalAllocatedInterest,
            mode,
            onlineAccount,
            referenceNo,
            bankOrUpiName,
            paymentDate,
            notes,
            isForeclosure,
            receiptNo,
            dailyCashLinkId: dailyTxnDocId ? `link_${paymentId}` : '',
            dailyTxnDocId,
            isReversal: false,
            reversedPaymentId: '',
            status: 'POSTED',
            branch: acc.branch || localStorage.getItem('selected_branch') || 'Branch-1',
            createdBy: actor.username,
            createdAt: nowIso,
            tsSeconds: tsSec
        };
        tx.set(payRef, paymentDoc);

        for (const al of allocResult.allocations) {
            const allocId = `${paymentId}_${al.installmentNo}`;
            tx.set(doc(db, EMI_COLLECTIONS.allocations, allocId), {
                id: allocId,
                paymentId,
                accountId: acc.id,
                customerId: acc.customerId,
                ...al,
                createdAt: nowIso
            });
        }

        const channelDesc = mode === 'ONLINE'
            ? `ONLINE - ${onlineAccount}${referenceNo ? ' - ' + referenceNo : ''}`
            : `${mode}${referenceNo ? ' - ' + referenceNo : ''}`;
        const ledgerId = makeShortUid('LDG');
        tx.set(doc(db, EMI_COLLECTIONS.ledger, ledgerId), {
            id: ledgerId,
            accountId: acc.id,
            accountCode: acc.accountId,
            customerId: acc.customerId,
            customerName: acc.customerName,
            date: paymentDate,
            type: isForeclosure ? 'FORECLOSURE' : 'COLLECTION',
            debit: 0,
            credit: amount,
            principalDelta: -allocResult.totalAllocatedPrincipal,
            interestDelta: -allocResult.totalAllocatedInterest,
            runningBalance: newOutTotal,
            refId: receiptNo,
            paymentId,
            mode,
            onlineAccount,
            description: `${isForeclosure ? 'Early Settlement' : 'EMI Payment'} (${channelDesc})`,
            createdBy: actor.username,
            createdAt: nowIso,
            tsSeconds: tsSec
        });

        const remainingEmisCount = isForeclosure
            ? 0
            : (allocResult.updatedInstallments || []).filter(u => round2(u.remainingAmount) > 0.01).length;

        receiptData = {
            id: receiptNo,
            receiptNo,
            paymentId,
            accountId: acc.id,
            accountCode: acc.accountId,
            customerId: acc.customerId,
            customerCode: acc.customerCode || '',
            customerName: acc.customerName,
            customerMobile: acc.customerMobile || '',
            productName: acc.productName || '',
            amount,
            allocatedPrincipal: allocResult.totalAllocatedPrincipal,
            allocatedInterest: allocResult.totalAllocatedInterest,
            mode,
            onlineAccount,
            referenceNo,
            bankOrUpiName,
            paymentDate,
            isForeclosure,
            allocations: allocResult.allocations,
            outstandingAfter: newOutTotal,
            remainingEmisCount,
            businessName: settings.businessName,
            businessPhone: settings.businessPhone,
            businessAddress: settings.businessAddress,
            receiptFooter: settings.receiptFooter,
            issuedBy: String(payload.issuedBy || actor.username || settings?.partner1Name || 'Staff').trim(),
            issuedAt: nowIso
        };
        tx.set(doc(db, EMI_COLLECTIONS.receipts, receiptNo), receiptData);

        // Cash EMI collection -> updates Daily Cash ONLY; Online EMI collection -> updates chosen Online sub-account ONLY (never Daily Cash)
        // Principal reduces Mobile Finance Pending (logged as EMI_COLLECTION); Interest is logged separately as INTEREST_INCOME!
        if (shouldLinkDaily) {
            if (prinTxnDocId) {
                tx.set(doc(db, 'daily_transactions', prinTxnDocId), buildDailyTxnRecord({
                    type: 'EMI_COLLECTION',
                    amount: prinAmt,
                    mode,
                    onlineAccount,
                    referenceNo,
                    note: `${acc.customerName} (${acc.accountId})`,
                    remark: `EMI Principal | Receipt: ${receiptNo}${acc.productName ? ' | ' + acc.productName : ''}`,
                    extraFields: {
                        emiPaymentId: paymentId,
                        emiAccountId: acc.id,
                        emiAccountCode: acc.accountId,
                        receiptNo,
                        emiComponent: 'PRINCIPAL',
                        totalPaymentAmount: amount,
                        allocatedPrincipal: prinAmt,
                        allocatedInterest: intAmt
                    },
                    branch: acc.branch,
                    date: paymentDate,
                    tsSec,
                    nowIso
                }));
            }

            if (intTxnDocId) {
                tx.set(doc(db, 'daily_transactions', intTxnDocId), buildDailyTxnRecord({
                    type: 'INTEREST_INCOME',
                    amount: intAmt,
                    mode,
                    onlineAccount,
                    referenceNo,
                    note: `${acc.customerName} (${acc.accountId})`,
                    remark: `Interest Income | Receipt: ${receiptNo}${acc.productName ? ' | ' + acc.productName : ''}`,
                    extraFields: {
                        emiPaymentId: paymentId,
                        emiAccountId: acc.id,
                        emiAccountCode: acc.accountId,
                        receiptNo,
                        emiComponent: 'INTEREST',
                        totalPaymentAmount: amount,
                        allocatedPrincipal: prinAmt,
                        allocatedInterest: intAmt
                    },
                    branch: acc.branch,
                    date: paymentDate,
                    tsSec: tsSec + 1,
                    nowIso
                }));
            }

            const entryUpdated = applyDailyEntryDelta(tx, entrySnap, entryRef, amount, mode, onlineAccount);

            tx.set(linkRef, {
                id: `link_${paymentId}`,
                paymentId,
                accountId: acc.id,
                direction: 'IN',
                mode,
                onlineAccount,
                amount,
                allocatedPrincipal: prinAmt,
                allocatedInterest: intAmt,
                date: paymentDate,
                dailyTxnDocId,
                interestTxnDocId: intTxnDocId,
                allDailyTxnDocIds: [prinTxnDocId, intTxnDocId].filter(Boolean),
                linkedEntryDocId: existingEntryDocId || null,
                cashUpdatedInEntry: mode === 'CASH' && entryUpdated,
                entryUpdated,
                createdBy: actor.username,
                createdAt: nowIso
            });
        }

        const auditId = makeShortUid('AUD');
        tx.set(doc(db, EMI_COLLECTIONS.auditLogs, auditId), {
            id: auditId,
            action: isForeclosure ? 'FORECLOSE_FINANCE' : 'COLLECT_EMI',
            entityType: 'emi_payments',
            entityId: paymentId,
            summary: `Collected ₹${amount} via ${channelDesc} for ${acc.accountId} (${acc.customerName}) | Receipt ${receiptNo}`,
            actor: actor.username,
            actorRole: actor.role,
            after: { paymentId, receiptNo, amount, mode, onlineAccount, newOutTotal, linkedDailyCash: mode === 'CASH', linkedDailyOnline: mode === 'ONLINE' },
            timestamp: nowIso,
            tsSeconds: tsSec
        });
    });

    if (receiptData) {
        receiptData.whatsappStatus = await triggerAisensyEmiPaidCampaign(receiptData);
    }

    return receiptData;
}

/**
 * Protected Payment Reversal (Admin Only):
 * - Marks original payment REVERSED without altering original historical amount
 * - Restores installment & account balances
 * - Creates accounting REVERSAL ledger & reversal payment record
 * - If original was CASH, creates reversal daily_transaction (EMI_REVERSAL) and reverses Daily Record Cash atomically!
 */
export async function reverseEmiPayment(paymentId, reason) {
    const actor = requireAdminPermission('reverse an EMI payment');
    if (!reason || String(reason).trim().length < 4) {
        throw new Error('Reversal reason (minimum 4 characters) is mandatory.');
    }

    const paySnapPre = await getDoc(doc(db, EMI_COLLECTIONS.payments, paymentId));
    if (!paySnapPre.exists()) throw new Error('Payment record not found.');
    const origPay = paySnapPre.data();
    if (origPay.status === 'REVERSED' || origPay.isReversal) {
        throw new Error('This payment is already reversed.');
    }

    const allocSnap = await getDocs(query(collection(db, EMI_COLLECTIONS.allocations), where('paymentId', '==', paymentId)));
    const allocs = allocSnap.docs.map(d => d.data());

    const linkSnapPre = await getDoc(doc(db, EMI_COLLECTIONS.dailyCashLinks, `link_${paymentId}`));
    const cashLinkPre = linkSnapPre.exists() ? linkSnapPre.data() : null;

    const revPaymentId = `REV_${paymentId}`;
    const nowIso = new Date().toISOString();
    const tsSec = Math.floor(Date.now() / 1000);
    const revDate = todayISO();

    await runTransaction(db, async (tx) => {
        const payRef = doc(db, EMI_COLLECTIONS.payments, paymentId);
        const paySnap = await tx.get(payRef);
        if (!paySnap.exists()) throw new Error('Payment missing during transaction.');
        const pay = paySnap.data();
        if (pay.status === 'REVERSED') throw new Error('Payment already reversed.');

        const revRef = doc(db, EMI_COLLECTIONS.payments, revPaymentId);
        const revExist = await tx.get(revRef);
        if (revExist.exists()) throw new Error('Reversal already exists for this payment.');

        const accRef = doc(db, EMI_COLLECTIONS.accounts, pay.accountId);
        const accSnap = await tx.get(accRef);
        if (!accSnap.exists()) throw new Error('Finance account not found.');
        const acc = accSnap.data();

        const instDocs = [];
        for (const al of allocs) {
            const instSnap = await tx.get(doc(db, EMI_COLLECTIONS.installments, al.installmentId));
            if (instSnap.exists()) instDocs.push({ alloc: al, inst: instSnap.data() });
        }

        let entryRef = null;
        let entrySnap = null;
        if (['CASH', 'ONLINE'].includes(pay.mode) && cashLinkPre && (cashLinkPre.entryUpdated || cashLinkPre.cashUpdatedInEntry) && cashLinkPre.linkedEntryDocId) {
            entryRef = doc(db, 'entries', cashLinkPre.linkedEntryDocId);
            entrySnap = await tx.get(entryRef);
        }

        // Reverse installments
        for (const { alloc, inst } of instDocs) {
            const newPaidAmt = round2(Math.max(0, round2(inst.paidAmount || 0) - round2(alloc.allocatedAmount)));
            const newPaidPrin = round2(Math.max(0, round2(inst.paidPrincipal || 0) - round2(alloc.allocatedPrincipal)));
            const newPaidInt = round2(Math.max(0, round2(inst.paidInterest || 0) - round2(alloc.allocatedInterest)));
            const newRem = round2(Math.max(0, round2(inst.totalInstallment) - newPaidAmt));
            const newStatus = newRem <= 0.009 ? 'PAID' : (newPaidAmt > 0 ? 'PARTIAL' : 'PENDING');

            tx.update(doc(db, EMI_COLLECTIONS.installments, inst.id), {
                paidAmount: newPaidAmt,
                paidPrincipal: newPaidPrin,
                paidInterest: newPaidInt,
                remainingAmount: newRem,
                status: newStatus,
                updatedAt: nowIso
            });
        }

        const newPaidTotal = round2(Math.max(0, (acc.paidTotal || 0) - pay.amount));
        const newPaidPrin = round2(Math.max(0, (acc.paidPrincipal || 0) - (pay.allocatedPrincipal || 0)));
        const newPaidInt = round2(Math.max(0, (acc.paidInterest || 0) - (pay.allocatedInterest || 0)));
        const newOutPrin = round2((acc.financePrincipal || 0) - newPaidPrin);
        const newOutInt = round2((acc.totalInterest || 0) - newPaidInt);
        const newOutTotal = round2((acc.totalPayable || 0) - newPaidTotal);

        tx.update(accRef, {
            paidTotal: newPaidTotal,
            paidPrincipal: newPaidPrin,
            paidInterest: newPaidInt,
            outstandingPrincipal: Math.max(0, newOutPrin),
            outstandingInterest: Math.max(0, newOutInt),
            outstandingTotal: Math.max(0, newOutTotal),
            status: 'ACTIVE',
            updatedAt: nowIso
        });

        // Mark original REVERSED without altering original amount
        tx.update(payRef, {
            status: 'REVERSED',
            reversalReason: String(reason).trim(),
            reversedBy: actor.username,
            reversedAt: nowIso,
            reversalPaymentId: revPaymentId
        });

        // Insert immutable negative reversal payment entry
        tx.set(revRef, {
            id: revPaymentId,
            paymentId: revPaymentId,
            accountId: acc.id,
            accountCode: acc.accountId,
            customerId: acc.customerId,
            customerName: acc.customerName,
            amount: -round2(pay.amount),
            allocatedPrincipal: -round2(pay.allocatedPrincipal || 0),
            allocatedInterest: -round2(pay.allocatedInterest || 0),
            mode: pay.mode,
            onlineAccount: pay.onlineAccount || '',
            referenceNo: pay.referenceNo ? `REV-${pay.referenceNo}` : '',
            paymentDate: revDate,
            notes: `Reversal of ${pay.receiptNo}: ${String(reason).trim()}`,
            isReversal: true,
            reversedPaymentId: paymentId,
            status: 'POSTED',
            createdBy: actor.username,
            createdAt: nowIso,
            tsSeconds: tsSec
        });

        const ledgerId = makeShortUid('LDG');
        tx.set(doc(db, EMI_COLLECTIONS.ledger, ledgerId), {
            id: ledgerId,
            accountId: acc.id,
            accountCode: acc.accountId,
            customerId: acc.customerId,
            customerName: acc.customerName,
            date: revDate,
            type: 'REVERSAL',
            debit: round2(pay.amount),
            credit: 0,
            principalDelta: round2(pay.allocatedPrincipal || 0),
            interestDelta: round2(pay.allocatedInterest || 0),
            runningBalance: Math.max(0, newOutTotal),
            refId: pay.receiptNo,
            paymentId: revPaymentId,
            mode: pay.mode,
            description: `Reversal of ${pay.receiptNo} (${pay.mode}): ${String(reason).trim()}`,
            createdBy: actor.username,
            createdAt: nowIso,
            tsSeconds: tsSec
        });

        // Reversal of Cash / Online collection -> generate corresponding Daily Txn + Entry reversal!
        if (['CASH', 'ONLINE'].includes(pay.mode) && cashLinkPre) {
            const revTxnId = `emi_rev_${paymentId}`;
            const revOnlineAcct = pay.onlineAccount || cashLinkPre.onlineAccount || pay.bankOrUpiName || '';
            tx.set(doc(db, 'daily_transactions', revTxnId), buildDailyTxnRecord({
                type: 'EMI_REVERSAL',
                amount: pay.amount,
                mode: pay.mode,
                onlineAccount: revOnlineAcct,
                referenceNo: pay.referenceNo ? `REV-${pay.referenceNo}` : '',
                note: `EMI Reversal: ${acc.customerName} (${acc.accountId})`,
                remark: `Reversal ${pay.receiptNo}: ${String(reason).trim()}`,
                extraFields: {
                    emiPaymentId: revPaymentId,
                    reversedPaymentId: paymentId,
                    emiAccountId: acc.id,
                    receiptNo: pay.receiptNo
                },
                branch: acc.branch,
                date: revDate,
                tsSec,
                nowIso
            }));

            const canRevertEntry = shouldApplyRollbackToEntry(entrySnap, cashLinkPre.createdAt || pay.createdAt);
            const revEntryUpdated = canRevertEntry
                ? applyDailyEntryDelta(tx, entrySnap, entryRef, -round2(pay.amount), pay.mode, revOnlineAcct)
                : false;

            tx.set(doc(db, EMI_COLLECTIONS.dailyCashLinks, `link_${revPaymentId}`), {
                id: `link_${revPaymentId}`,
                paymentId: revPaymentId,
                reversedPaymentId: paymentId,
                accountId: acc.id,
                direction: 'REVERSAL',
                mode: pay.mode,
                onlineAccount: revOnlineAcct,
                amount: -round2(pay.amount),
                date: revDate,
                dailyTxnDocId: revTxnId,
                linkedEntryDocId: cashLinkPre.linkedEntryDocId || null,
                entryUpdated: revEntryUpdated,
                createdBy: actor.username,
                createdAt: nowIso
            });
        }

        const auditId = makeShortUid('AUD');
        tx.set(doc(db, EMI_COLLECTIONS.auditLogs, auditId), {
            id: auditId,
            action: 'REVERSE_EMI_PAYMENT',
            entityType: 'emi_payments',
            entityId: paymentId,
            summary: `Reversed ₹${pay.amount} (${pay.mode}) | Receipt ${pay.receiptNo}: ${String(reason).trim()}`,
            actor: actor.username,
            actorRole: actor.role,
            before: { status: 'POSTED', amount: pay.amount, mode: pay.mode },
            after: { status: 'REVERSED', reversalPaymentId: revPaymentId },
            timestamp: nowIso,
            tsSeconds: tsSec
        });
    });

    return { reversedPaymentId: paymentId, reversalPaymentId: revPaymentId };
}

// ==================== EMI AGREEMENTS & DOCUMENT VAULT ====================
export async function listAgreements() {
    const snap = await getDocs(collection(db, EMI_COLLECTIONS.agreements));
    return snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.generatedAt || '').localeCompare(String(a.generatedAt || '')));
}

export async function getAgreementDocument(docId) {
    if (!docId) return null;
    const snap = await getDoc(doc(db, EMI_COLLECTIONS.agreementDocuments, docId));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function generateAgreementNumber(agreementDate = '') {
    const year = /^\d{4}/.test(String(agreementDate || '')) ? String(agreementDate).slice(0, 4) : String(new Date().getFullYear());
    const prefix = `EMI-AGR-${year}-`;
    const all = await listAgreements();
    let maxSeq = 0;
    all.forEach(a => {
        const numStr = String(a.agreementNumber || '');
        if (numStr.startsWith(prefix)) {
            const seq = parseInt(numStr.slice(prefix.length), 10);
            if (Number.isInteger(seq) && seq > maxSeq) maxSeq = seq;
        }
    });
    return `${prefix}${String(maxSeq + 1).padStart(6, '0')}`;
}

async function syncAgreementToExpressBackend(endpoint, payload) {
    try {
        const active = await checkExpressBackend();
        if (!active) return null;
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        return res.ok ? await res.json() : null;
    } catch {
        return null;
    }
}

/**
 * Generates Agreement record + both permanent OFFICE COPY & CUSTOMER COPY PDFs
 * directly from saved Customer, Product, Finance Account, Installment Schedule & Settings records.
 * Never recalculates or alters saved financial numbers.
 */
export async function generateAndSaveAgreementForAccount(accountDocId, options = {}) {
    const actor = getCurrentUserContext();
    if (!accountDocId) throw new Error('Finance Account ID is required.');

    // If an active non-cancelled agreement already exists for this account -> non-destructive version regenerate
    const existingAll = await listAgreements();
    const existing = existingAll.find(a => a.accountId === accountDocId && a.status !== 'CANCELLED');
    if (existing) {
        return regenerateAgreementCopy(existing.id, options);
    }

    const [accSnap, schedule, settings] = await Promise.all([
        getDoc(doc(db, EMI_COLLECTIONS.accounts, accountDocId)),
        listInstallmentsByAccount(accountDocId),
        getEmiSettings()
    ]);
    if (!accSnap.exists()) throw new Error('Saved Finance Account not found.');
    const account = { id: accSnap.id, ...accSnap.data() };

    const [custSnap, prodSnap] = await Promise.all([
        getDoc(doc(db, EMI_COLLECTIONS.customers, account.customerId)),
        getDoc(doc(db, EMI_COLLECTIONS.products, account.productId))
    ]);
    if (!custSnap.exists()) throw new Error('Saved Customer record not found.');
    if (!prodSnap.exists()) throw new Error('Saved Product record not found.');
    const customer = { id: custSnap.id, ...custSnap.data() };
    const product = { id: prodSnap.id, ...prodSnap.data() };

    const agreementDate = account.startDate || todayISO();
    const agreementNumber = await generateAgreementNumber(agreementDate);
    const agreementId = makeShortUid('AGR');
    const nowIso = new Date().toISOString();
    const version = 1;

    const snapshot = buildAgreementSnapshot({
        account,
        customer,
        product,
        schedule,
        settings,
        agreementNumber,
        agreementDate,
        version,
        actorName: account.authorizedPerson || actor.username
    });

    const kycDocs = await getCustomerKycDocsForAgreement(customer.id, options?.kycDocs || null);
    if (!snapshot.customer.signatureData && kycDocs?.customerSignatureData) {
        snapshot.customer.signatureData = kycDocs.customerSignatureData;
    }
    const { officePdf, customerPdf } = await generateBothAgreementCopies(snapshot, { kycDocs });

    const officeDocId = `AGRDOC_${agreementId}_OFFICE_V${version}`;
    const customerDocId = `AGRDOC_${agreementId}_CUST_V${version}`;

    const officeDocRecord = {
        id: officeDocId,
        agreementId,
        agreementNumber,
        accountId: account.id,
        accountCode: account.accountId,
        copyType: 'OFFICE_COPY',
        label: 'OFFICE COPY',
        filename: officePdf.filename,
        mimeType: 'application/pdf',
        pdfDataUri: officePdf.dataUri,
        sizeBytes: officePdf.sizeBytes,
        pageCount: officePdf.pageCount,
        version,
        isSignedOriginal: false,
        immutable: true,
        createdBy: actor.username,
        createdAt: nowIso
    };

    const customerDocRecord = {
        id: customerDocId,
        agreementId,
        agreementNumber,
        accountId: account.id,
        accountCode: account.accountId,
        copyType: 'CUSTOMER_COPY',
        label: 'CUSTOMER COPY',
        filename: customerPdf.filename,
        mimeType: 'application/pdf',
        pdfDataUri: customerPdf.dataUri,
        sizeBytes: customerPdf.sizeBytes,
        pageCount: customerPdf.pageCount,
        version,
        isSignedOriginal: false,
        immutable: true,
        createdBy: actor.username,
        createdAt: nowIso
    };

    const agreementDoc = {
        id: agreementId,
        agreementNumber,
        accountId: account.id,
        accountCode: account.accountId,
        customerId: customer.id,
        customerCode: customer.customerId,
        customerName: customer.name,
        customerMobile: customer.mobile,
        productName: `${product.brand} ${product.model}`,
        agreementDate,
        status: 'GENERATED',
        version,
        snapshot,
        officeDocId,
        customerDocId,
        signedDocId: '',
        versionHistory: [{ version, officeDocId, customerDocId, generatedBy: actor.username, generatedAt: nowIso }],
        reprintCount: 0,
        generatedBy: actor.username,
        generatedByRole: actor.role,
        generatedAt: nowIso,
        updatedAt: nowIso
    };

    const batch = writeBatch(db);
    batch.set(doc(db, EMI_COLLECTIONS.agreementDocuments, officeDocId), officeDocRecord);
    batch.set(doc(db, EMI_COLLECTIONS.agreementDocuments, customerDocId), customerDocRecord);
    batch.set(doc(db, EMI_COLLECTIONS.agreements, agreementId), agreementDoc);
    batch.update(doc(db, EMI_COLLECTIONS.accounts, account.id), {
        agreementId,
        agreementNumber,
        agreementStatus: 'GENERATED',
        updatedAt: nowIso
    });
    await batch.commit();

    await writeAuditLog(
        'GENERATE_AGREEMENT',
        'emi_agreements',
        agreementId,
        `Generated Agreement ${agreementNumber} (v${version}) with Office & Customer PDF copies for ${account.accountId}`,
        null,
        { agreementNumber, accountCode: account.accountId, version, officeDocId, customerDocId }
    );

    await syncAgreementToExpressBackend('/api/emi/agreements/store', {
        agreement: agreementDoc,
        documents: [officeDocRecord, customerDocRecord],
        audit: {
            id: makeShortUid('AAUD'),
            action: 'GENERATE_AGREEMENT',
            summary: `Generated ${agreementNumber} v${version}`,
            actor: actor.username,
            timestamp: nowIso
        }
    });

    return {
        agreement: agreementDoc,
        officePdf,
        customerPdf
    };
}

/**
 * Non-destructive regeneration: creates a new version of printable Office & Customer PDFs
 * from the saved snapshot WITHOUT overwriting any existing signed original agreement document.
 */
export async function regenerateAgreementCopy(agreementId, options = {}) {
    const actor = getCurrentUserContext();
    const ref = doc(db, EMI_COLLECTIONS.agreements, agreementId);
    const snap = await getDoc(ref);
    if (!snap.exists()) throw new Error('Agreement record not found.');
    const agr = snap.data();
    if (agr.status === 'CANCELLED') {
        throw new Error('Cancelled agreements cannot be regenerated.');
    }

    const nextVersion = Number(agr.version || 1) + 1;
    const nowIso = new Date().toISOString();
    const latestSettings = await getEmiSettings().catch(() => ({}));
    const prevFinancier = agr.snapshot?.financier || {};
    const freshGstin = String(latestSettings?.gstin || latestSettings?.regNumber || prevFinancier.gstin || prevFinancier.regNumber || '').trim();
    const resolvedAuthPerson = String(prevFinancier.authorizedPerson || actor.username || latestSettings?.partner1Name || 'Authorized Signatory').trim();
    const p2Lower = String(latestSettings?.partner2Name || 'Ramesh Kumar Dalai').trim().toLowerCase();
    const isPartner2 = resolvedAuthPerson.toLowerCase().includes(p2Lower) || resolvedAuthPerson.toLowerCase().includes('ramesh') || resolvedAuthPerson.toLowerCase().includes('dalai');
    const resolvedRegenSig = isPartner2
        ? String(latestSettings?.financeSignatureDataPartner2 || prevFinancier.signatureDataPartner2 || '').trim()
        : String(latestSettings?.financeSignatureData || prevFinancier.signatureData || '').trim();
    const resolvedRegenPhoto = isPartner2
        ? String(latestSettings?.financePhotoDataPartner2 || prevFinancier.authPhotoDataPartner2 || '').trim()
        : String(latestSettings?.financePhotoDataPartner1 || prevFinancier.authPhotoData || '').trim();
    const versionedSnapshot = {
        ...agr.snapshot,
        version: nextVersion,
        financier: {
            ...prevFinancier,
            authorizedPerson: resolvedAuthPerson,
            partner2Name: String(latestSettings?.partner2Name || prevFinancier.partner2Name || 'Ramesh Kumar Dalai').trim(),
            businessName: String(latestSettings?.businessName || prevFinancier.businessName || 'BizPerform Electronics & Finance').trim(),
            businessAddress: String(latestSettings?.businessAddress || prevFinancier.businessAddress || '').trim(),
            businessPhone: String(latestSettings?.businessPhone || prevFinancier.businessPhone || '').trim(),
            businessPhone2: String(latestSettings?.businessPhone2 ?? prevFinancier.businessPhone2 ?? '7008422103').trim(),
            businessWebsite: String(latestSettings?.businessWebsite ?? prevFinancier.businessWebsite ?? 'www.dnmobile.com').trim(),
            businessEmail: String(latestSettings?.businessEmail ?? prevFinancier.businessEmail ?? 'business@dnmobilefinance.com').trim(),
            regNumber: String(latestSettings?.regNumber || prevFinancier.regNumber || '').trim(),
            gstin: freshGstin,
            gstRate: Number(latestSettings?.gstRate ?? prevFinancier.gstRate ?? 18),
            logoData: String(latestSettings?.financeLogoData || prevFinancier.logoData || '').trim(),
            sealData: String(latestSettings?.financeSealData || prevFinancier.sealData || '').trim(),
            signatureData: resolvedRegenSig,
            signatureDataPartner2: String(latestSettings?.financeSignatureDataPartner2 || prevFinancier.signatureDataPartner2 || '').trim(),
            authPhotoData: resolvedRegenPhoto,
            authPhotoDataPartner2: String(latestSettings?.financePhotoDataPartner2 || prevFinancier.authPhotoDataPartner2 || '').trim()
        }
    };

    const custId = agr.customerId || versionedSnapshot?.customer?.id || '';
    const [kycDocs, latestCustSnap, latestAccSnap] = await Promise.all([
        getCustomerKycDocsForAgreement(custId, options?.kycDocs || null),
        custId ? getDoc(doc(db, EMI_COLLECTIONS.customers, custId)).catch(() => null) : Promise.resolve(null),
        agr.accountId ? getDoc(doc(db, EMI_COLLECTIONS.accounts, agr.accountId)).catch(() => null) : Promise.resolve(null)
    ]);
    if (latestAccSnap && latestAccSnap.exists()) {
        const la = latestAccSnap.data();
        if (la.authorizedPerson) {
            const p2Now = String(latestSettings?.partner2Name || 'Ramesh Kumar Dalai').trim().toLowerCase();
            const isP2Now = la.authorizedPerson.toLowerCase().includes(p2Now) || la.authorizedPerson.toLowerCase().includes('ramesh') || la.authorizedPerson.toLowerCase().includes('dalai');
            versionedSnapshot.financier.authorizedPerson = String(la.authorizedPerson).trim();
            versionedSnapshot.financier.signatureData = isP2Now
                ? String(latestSettings?.financeSignatureDataPartner2 || versionedSnapshot.financier.signatureDataPartner2 || '').trim()
                : String(latestSettings?.financeSignatureData || versionedSnapshot.financier.signatureData || '').trim();
            versionedSnapshot.financier.authPhotoData = isP2Now
                ? String(latestSettings?.financePhotoDataPartner2 || versionedSnapshot.financier.authPhotoDataPartner2 || '').trim()
                : String(latestSettings?.financePhotoDataPartner1 || versionedSnapshot.financier.authPhotoData || '').trim();
        }
    }
    if (latestCustSnap && latestCustSnap.exists()) {
        const lc = latestCustSnap.data();
        if (!versionedSnapshot.customer) versionedSnapshot.customer = {};
        if (lc.photoData) versionedSnapshot.customer.photoData = lc.photoData;
        if (lc.signatureData || kycDocs?.customerSignatureData) {
            versionedSnapshot.customer.signatureData = lc.signatureData || kycDocs?.customerSignatureData || '';
        }
        versionedSnapshot.parties = {
            coBorrower1: lc.coBorrower1 || versionedSnapshot.parties?.coBorrower1 || {},
            coBorrower2: lc.coBorrower2 || versionedSnapshot.parties?.coBorrower2 || {},
            guarantor: lc.guarantor || versionedSnapshot.parties?.guarantor || {},
            witness1: lc.witness1 || versionedSnapshot.parties?.witness1 || {},
            witness2: lc.witness2 || versionedSnapshot.parties?.witness2 || {}
        };
    } else if (kycDocs?.customerSignatureData && versionedSnapshot.customer) {
        versionedSnapshot.customer.signatureData = kycDocs.customerSignatureData;
    }
    const { officePdf, customerPdf } = await generateBothAgreementCopies(versionedSnapshot, { kycDocs });
    const officeDocId = `AGRDOC_${agreementId}_OFFICE_V${nextVersion}_${Date.now()}`;
    const customerDocId = `AGRDOC_${agreementId}_CUST_V${nextVersion}_${Date.now()}`;

    const officeDocRecord = {
        id: officeDocId,
        agreementId,
        agreementNumber: agr.agreementNumber,
        accountId: agr.accountId,
        accountCode: agr.accountCode,
        copyType: 'OFFICE_COPY',
        label: 'OFFICE COPY',
        filename: officePdf.filename,
        mimeType: 'application/pdf',
        pdfDataUri: officePdf.dataUri,
        sizeBytes: officePdf.sizeBytes,
        pageCount: officePdf.pageCount,
        version: nextVersion,
        isSignedOriginal: false,
        immutable: true,
        createdBy: actor.username,
        createdAt: nowIso
    };
    const customerDocRecord = {
        id: customerDocId,
        agreementId,
        agreementNumber: agr.agreementNumber,
        accountId: agr.accountId,
        accountCode: agr.accountCode,
        copyType: 'CUSTOMER_COPY',
        label: 'CUSTOMER COPY',
        filename: customerPdf.filename,
        mimeType: 'application/pdf',
        pdfDataUri: customerPdf.dataUri,
        sizeBytes: customerPdf.sizeBytes,
        pageCount: customerPdf.pageCount,
        version: nextVersion,
        isSignedOriginal: false,
        immutable: true,
        createdBy: actor.username,
        createdAt: nowIso
    };

    const nextHistory = [
        ...(Array.isArray(agr.versionHistory) ? agr.versionHistory : []),
        { version: nextVersion, officeDocId, customerDocId, generatedBy: actor.username, generatedAt: nowIso, note: agr.signedDocId ? 'Printable copy regenerated; original signed copy preserved' : 'Printable copy regenerated' }
    ];

    const batch = writeBatch(db);
    batch.set(doc(db, EMI_COLLECTIONS.agreementDocuments, officeDocId), officeDocRecord);
    batch.set(doc(db, EMI_COLLECTIONS.agreementDocuments, customerDocId), customerDocRecord);
    batch.update(ref, {
        version: nextVersion,
        snapshot: versionedSnapshot,
        officeDocId,
        customerDocId,
        versionHistory: nextHistory,
        updatedAt: nowIso
    });
    await batch.commit();

    await writeAuditLog(
        'REGENERATE_AGREEMENT',
        'emi_agreements',
        agreementId,
        `Regenerated ${agr.agreementNumber} v${nextVersion} printable copies (original signed document preserved: ${agr.signedDocId || 'none'})`,
        { version: agr.version },
        { version: nextVersion, officeDocId, customerDocId, preservedSignedDocId: agr.signedDocId || '' }
    );

    await syncAgreementToExpressBackend('/api/emi/agreements/store', {
        allowVersionAppend: true,
        agreement: { ...agr, version: nextVersion, officeDocId, customerDocId },
        documents: [officeDocRecord, customerDocRecord],
        audit: {
            id: makeShortUid('AAUD'),
            action: 'REGENERATE_AGREEMENT',
            summary: `Regenerated ${agr.agreementNumber} v${nextVersion}`,
            actor: actor.username,
            timestamp: nowIso
        }
    });

    return {
        agreement: { ...agr, version: nextVersion, officeDocId, customerDocId, versionHistory: nextHistory },
        officePdf,
        customerPdf
    };
}

export async function updateAgreementStatusAndSignedDoc(agreementId, payload = {}) {
    const actor = getCurrentUserContext();
    const ref = doc(db, EMI_COLLECTIONS.agreements, agreementId);
    const snap = await getDoc(ref);
    if (!snap.exists()) throw new Error('Agreement record not found.');
    const agr = snap.data();

    const nextStatus = String(payload.status || agr.status).toUpperCase();
    if (!AGREEMENT_STATUSES.includes(nextStatus)) {
        throw new Error('Invalid agreement status.');
    }

    if (agr.status === 'FULLY_SIGNED' && nextStatus !== 'FULLY_SIGNED') {
        throw new Error('Protected Record: Fully Signed agreements cannot be reverted or cancelled.');
    }
    if (nextStatus === 'CANCELLED') {
        requireAdminPermission('cancel an EMI agreement');
        if (agr.signedDocId || agr.physicalCopyKept) {
            throw new Error('Protected Record: Agreements with an archived digital or physical signed copy cannot be cancelled.');
        }
        if (!payload.reason || String(payload.reason).trim().length < 4) {
            throw new Error('Cancellation reason (min 4 characters) is mandatory.');
        }
    }
    const physicalCopyKept = Boolean(payload.physicalCopyKept || agr.physicalCopyKept);
    const physicalStorageNote = String(payload.physicalStorageNote ?? agr.physicalStorageNote ?? '').trim();
    if (nextStatus === 'FULLY_SIGNED' && !payload.signedFileDataUri && !agr.signedDocId && !physicalCopyKept) {
        throw new Error('Please either Upload Signed Agreement Scan or select "Keep Physical Copy" before marking as Fully Signed.');
    }

    const nowIso = new Date().toISOString();
    let signedDocId = agr.signedDocId || '';
    let signedDocRecord = null;
    if (payload.signedFileDataUri) {
        if (String(payload.signedFileDataUri).length > 900000) {
            throw new Error('Uploaded signed scan is too large (max ~650 KB for cloud vault storage). Please compress PDF/image first.');
        }
        signedDocId = `AGRDOC_${agreementId}_SIGNED_${Date.now()}`;
        signedDocRecord = {
            id: signedDocId,
            agreementId,
            agreementNumber: agr.agreementNumber,
            accountId: agr.accountId,
            accountCode: agr.accountCode,
            copyType: 'SIGNED_ORIGINAL',
            label: 'SIGNED ORIGINAL',
            filename: payload.signedFilename || `${agr.agreementNumber}_SIGNED.pdf`,
            mimeType: payload.signedMimeType || 'application/pdf',
            pdfDataUri: payload.signedFileDataUri,
            sizeBytes: Number(payload.signedSizeBytes || String(payload.signedFileDataUri).length),
            version: agr.version || 1,
            isSignedOriginal: true,
            immutable: true,
            createdBy: actor.username,
            createdAt: nowIso
        };
    }

    const accRef = doc(db, EMI_COLLECTIONS.accounts, agr.accountId);
    const accSnapPre = await getDoc(accRef);
    const accPre = accSnapPre.exists() ? accSnapPre.data() : null;
    const needsDisbursement = nextStatus === 'FULLY_SIGNED' && Boolean(accPre) && (accPre.status === 'APPROVED' || accPre.disbursed === false);

    let disbursementExecuted = false;
    let disbursedAccForMsg = null;

    if (needsDisbursement) {
        const settings = await getEmiSettings();
        const disburseDate = todayISO();
        const feesObj = accPre.fees || {};
        const feeTreatment = String(feesObj.feeTreatment || 'UPFRONT').toUpperCase();
        const totalFees = round2(accPre.totalFees ?? feesObj.totalFees ?? 0);
        const feePaymentMode = String(feesObj.feePaymentMode || 'CASH').toUpperCase();
        const feeOnlineAccount = String(feesObj.feeOnlineAccount || '').trim();
        const feeReferenceNo = String(feesObj.feeReferenceNo || '').trim();
        const dealerObj = accPre.dealerPayout || {};
        const dealerEnabled = Boolean(dealerObj.enabled);
        const dealerAmount = round2(dealerObj.amount || 0);
        const dealerMode = String(dealerObj.mode || 'CASH').toUpperCase() === 'ONLINE' ? 'ONLINE' : 'CASH';
        const dealerOnlineAccount = dealerMode === 'ONLINE' ? String(dealerObj.onlineAccount || '').trim() : '';
        const dealerName = String(dealerObj.dealerName || '').trim();
        const dealerRef = String(dealerObj.referenceNo || '').trim();

        const existingLedgerSnap = await getDocs(query(collection(db, EMI_COLLECTIONS.ledger), where('accountId', '==', accPre.id)));
        const hasExistingFeeLedger = existingLedgerSnap.docs.some(d => d.data()?.type === 'FEE_COLLECTION');
        const hasUpfrontPreCollected = Boolean(feesObj.upfrontFeeCollected || feesObj.upfrontFeeTxnId || hasExistingFeeLedger);

        const shouldLinkFeeDaily = !hasUpfrontPreCollected && feeTreatment === 'UPFRONT' && totalFees > 0 && ['CASH', 'ONLINE'].includes(feePaymentMode) && settings.autoLinkDailyCash !== false;
        const shouldLinkDealerDaily = dealerEnabled && dealerAmount > 0 && settings.autoLinkDailyCash !== false;
        const existingEntryDocId = (shouldLinkFeeDaily || shouldLinkDealerDaily)
            ? await findDailyEntryDocIdForDate(disburseDate)
            : null;

        await runTransaction(db, async (tx) => {
            const liveAgrSnap = await tx.get(ref);
            const liveAccSnap = await tx.get(accRef);
            if (!liveAgrSnap.exists()) throw new Error('Agreement record not found.');
            if (!liveAccSnap.exists()) throw new Error('Linked finance account not found.');
            const liveAcc = liveAccSnap.data();

            let entryRef = null;
            let entrySnap = null;
            if (existingEntryDocId) {
                entryRef = doc(db, 'entries', existingEntryDocId);
                entrySnap = await tx.get(entryRef);
            }

            if (signedDocRecord) {
                tx.set(doc(db, EMI_COLLECTIONS.agreementDocuments, signedDocId), signedDocRecord);
            }
            tx.update(ref, {
                status: nextStatus,
                signedDocId,
                physicalCopyKept,
                physicalStorageNote,
                signedByUser: actor.username,
                signedAt: nowIso,
                updatedAt: nowIso
            });

            if (liveAcc.status === 'APPROVED' || liveAcc.disbursed === false) {
                tx.update(accRef, {
                    status: 'ACTIVE',
                    disbursed: true,
                    disbursedAt: nowIso,
                    disbursedDate: disburseDate,
                    disbursedBy: actor.username,
                    agreementStatus: nextStatus,
                    updatedAt: nowIso
                });

                const tsSecBase = Math.floor(Date.now() / 1000);
                const disbLedgerId = makeShortUid('LDG');
                tx.set(doc(db, EMI_COLLECTIONS.ledger, disbLedgerId), {
                    id: disbLedgerId,
                    accountId: liveAcc.id,
                    accountCode: liveAcc.accountId,
                    customerId: liveAcc.customerId,
                    customerName: liveAcc.customerName,
                    date: disburseDate,
                    type: 'DISBURSEMENT',
                    debit: liveAcc.totalPayable,
                    credit: 0,
                    principalDelta: liveAcc.financePrincipal,
                    interestDelta: liveAcc.totalInterest,
                    runningBalance: liveAcc.totalPayable,
                    refId: agr.agreementNumber,
                    description: `Phase 2 Disbursed after Fully Signed ${agr.agreementNumber} (${liveAcc.productName} | Financed: ₹${liveAcc.financePrincipal})`,
                    createdBy: actor.username,
                    createdAt: nowIso,
                    tsSeconds: tsSecBase
                });

                const entryMovements = [];
                if (!hasUpfrontPreCollected && feeTreatment === 'UPFRONT' && totalFees > 0 && !feesObj.upfrontFeeCollected && !feesObj.upfrontFeeTxnId) {
                    const feeLedgerId = makeShortUid('LDG');
                    const feeChannelLabel = feePaymentMode === 'ONLINE' ? `ONLINE - ${feeOnlineAccount}` : feePaymentMode;
                    tx.set(doc(db, EMI_COLLECTIONS.ledger, feeLedgerId), {
                        id: feeLedgerId,
                        accountId: liveAcc.id,
                        accountCode: liveAcc.accountId,
                        customerId: liveAcc.customerId,
                        customerName: liveAcc.customerName,
                        date: disburseDate,
                        type: 'FEE_COLLECTION',
                        debit: 0,
                        credit: totalFees,
                        principalDelta: 0,
                        interestDelta: 0,
                        runningBalance: liveAcc.totalPayable,
                        refId: feeReferenceNo || liveAcc.accountId,
                        mode: feePaymentMode,
                        onlineAccount: feeOnlineAccount,
                        description: `Upfront Fees (${feeChannelLabel}): Doc ₹${feesObj.documentationFee || 0}, Lock ₹${feesObj.deviceLockFee || 0}, AutoPay ₹${feesObj.autoCollectionFee || 0}, Proc ₹${feesObj.financeProcessingFee || 0}`,
                        createdBy: actor.username,
                        createdAt: nowIso,
                        tsSeconds: tsSecBase + 1
                    });

                    if (shouldLinkFeeDaily) {
                        const feeTxnId = feePaymentMode === 'ONLINE' ? `emi_fee_online_${liveAcc.id}` : `emi_fee_${liveAcc.id}`;
                        tx.set(doc(db, 'daily_transactions', feeTxnId), buildDailyTxnRecord({
                            type: 'PROCESSING_FEE',
                            amount: totalFees,
                            mode: feePaymentMode,
                            onlineAccount: feeOnlineAccount,
                            referenceNo: feeReferenceNo,
                            note: `${liveAcc.customerName} (${liveAcc.accountId})`,
                            remark: `Upfront EMI Fees | ${agr.agreementNumber}`,
                            extraFields: { emiAccountId: liveAcc.id, emiAccountCode: liveAcc.accountId, customerName: liveAcc.customerName, emiComponent: 'PROCESSING_FEE' },
                            date: disburseDate,
                            tsSec: tsSecBase + 1,
                            nowIso
                        }));
                        entryMovements.push({ delta: totalFees, mode: feePaymentMode, onlineAccount: feeOnlineAccount, affectIncome: true });
                        tx.set(doc(db, EMI_COLLECTIONS.dailyCashLinks, `link_fee_${liveAcc.id}`), {
                            id: `link_fee_${liveAcc.id}`,
                            paymentId: feeTxnId,
                            accountId: liveAcc.id,
                            direction: 'IN',
                            mode: feePaymentMode,
                            onlineAccount: feeOnlineAccount,
                            amount: totalFees,
                            date: disburseDate,
                            dailyTxnDocId: feeTxnId,
                            linkedEntryDocId: existingEntryDocId || null,
                            entryUpdated: Boolean(entrySnap && entrySnap.exists()),
                            createdBy: actor.username,
                            createdAt: nowIso
                        });
                    }
                }

                if (shouldLinkDealerDaily) {
                    const disbTxnId = `emi_disb_${liveAcc.id}`;
                    const shopChannelLabel = dealerMode === 'ONLINE' ? `ONLINE - ${dealerOnlineAccount}` : 'CASH';
                    tx.set(doc(db, 'daily_transactions', disbTxnId), buildDailyTxnRecord({
                        type: 'EMI_DISBURSEMENT',
                        amount: dealerAmount,
                        mode: dealerMode,
                        onlineAccount: dealerOnlineAccount,
                        referenceNo: dealerRef,
                        note: `${liveAcc.customerName} (${liveAcc.accountId})`,
                        remark: `Dealer: ${dealerName || 'Shop'} (${shopChannelLabel}) | ${liveAcc.productName}`,
                        extraFields: { emiAccountId: liveAcc.id, emiAccountCode: liveAcc.accountId, customerId: liveAcc.customerId, customerCode: liveAcc.customerCode, customerName: liveAcc.customerName, dealerName, dealerAmount },
                        date: disburseDate,
                        tsSec: tsSecBase + 2,
                        nowIso
                    }));
                    entryMovements.push({ delta: -dealerAmount, mode: dealerMode, onlineAccount: dealerOnlineAccount, affectIncome: false });
                    tx.set(doc(db, EMI_COLLECTIONS.dailyCashLinks, `link_disb_${liveAcc.id}`), {
                        id: `link_disb_${liveAcc.id}`,
                        paymentId: disbTxnId,
                        accountId: liveAcc.id,
                        direction: 'OUT',
                        mode: dealerMode,
                        onlineAccount: dealerOnlineAccount,
                        amount: -dealerAmount,
                        date: disburseDate,
                        dailyTxnDocId: disbTxnId,
                        linkedEntryDocId: existingEntryDocId || null,
                        entryUpdated: Boolean(entrySnap && entrySnap.exists()),
                        createdBy: actor.username,
                        createdAt: nowIso
                    });
                }

                if (entryMovements.length > 0) {
                    applyMultiDailyEntryDeltas(tx, entrySnap, entryRef, entryMovements);
                }

                const disbAuditId = makeShortUid('AUD');
                tx.set(doc(db, EMI_COLLECTIONS.auditLogs, disbAuditId), {
                    id: disbAuditId,
                    action: 'DISBURSE_FINANCE_ACCOUNT',
                    entityType: 'emi_finance_accounts',
                    entityId: liveAcc.id,
                    summary: `Phase 2 Disbursed ${liveAcc.accountId} (${liveAcc.customerName}) on Fully Signed ${agr.agreementNumber}`,
                    actor: actor.username,
                    actorRole: actor.role,
                    after: { accountCode: liveAcc.accountId, status: 'ACTIVE', disbursed: true, disbursedDate: disburseDate },
                    timestamp: nowIso,
                    tsSeconds: tsSecBase + 3
                });

                disbursementExecuted = true;
                disbursedAccForMsg = { ...liveAcc, status: 'ACTIVE', disbursed: true, disbursedDate: disburseDate };
            }
        });
    } else {
        const batch = writeBatch(db);
        if (signedDocRecord) {
            batch.set(doc(db, EMI_COLLECTIONS.agreementDocuments, signedDocId), signedDocRecord);
        }
        batch.update(ref, {
            status: nextStatus,
            signedDocId,
            physicalCopyKept,
            physicalStorageNote,
            ...(nextStatus === 'FULLY_SIGNED' ? { signedByUser: actor.username, signedAt: nowIso } : {}),
            ...(nextStatus === 'CANCELLED' ? { cancelledReason: String(payload.reason || '').trim(), cancelledBy: actor.username, cancelledAt: nowIso } : {}),
            updatedAt: nowIso
        });
        batch.update(accRef, {
            agreementStatus: nextStatus,
            updatedAt: nowIso
        });
        await batch.commit();
    }

    await writeAuditLog(
        'UPDATE_AGREEMENT_STATUS',
        'emi_agreements',
        agreementId,
        `${agr.agreementNumber} status: ${agr.status} → ${nextStatus}${signedDocRecord ? ` (Signed file: ${signedDocRecord.filename})` : (physicalCopyKept ? ' (Physical Signed Original Kept)' : '')}`,
        { status: agr.status, signedDocId: agr.signedDocId || '', physicalCopyKept: Boolean(agr.physicalCopyKept) },
        { status: nextStatus, signedDocId, physicalCopyKept, physicalStorageNote }
    );

    await syncAgreementToExpressBackend(`/api/emi/agreements/${agreementId}/status`, {
        status: nextStatus,
        actor: actor.username,
        reason: payload.reason || '',
        physicalCopyKept,
        physicalStorageNote,
        signedDoc: signedDocRecord
    });

    let disbursedWhatsappStatus = { sent: false, skipped: true };
    if (disbursementExecuted && disbursedAccForMsg) {
        disbursedWhatsappStatus = await triggerAisensyLoanDisbursedCampaign(disbursedAccForMsg);
    }

    return {
        agreementId,
        status: nextStatus,
        signedDocId,
        disbursementExecuted,
        accountCode: agr.accountCode,
        disbursedWhatsappStatus
    };
}

export async function recordAgreementPrintAudit(agreementId, copyType = 'OFFICE_COPY', actionType = 'PRINT_AGREEMENT') {
    const actor = getCurrentUserContext();
    const ref = doc(db, EMI_COLLECTIONS.agreements, agreementId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    const agr = snap.data();
    const nextCount = actionType.includes('PRINT') ? Number(agr.reprintCount || 0) + 1 : Number(agr.reprintCount || 0);
    await updateDoc(ref, {
        reprintCount: nextCount,
        lastPrintedAt: new Date().toISOString(),
        lastPrintedBy: actor.username
    });
    await writeAuditLog(
        actionType,
        'emi_agreements',
        agreementId,
        `${actionType === 'DOWNLOAD_AGREEMENT' ? 'Downloaded' : 'Printed'} ${copyType} of ${agr.agreementNumber} (Reprint count: ${nextCount})`
    );
}

// ==================== DATABASE BACKUP & RESTORE ====================
export async function exportFullEmiBackup() {
    requireAdminPermission('export database backup');
    const payload = {
        exportedAt: new Date().toISOString(),
        portal: 'BizPerform Manage EMI',
        version: 1,
        collections: {}
    };

    for (const [key, colName] of Object.entries(EMI_COLLECTIONS)) {
        const snap = await getDocs(collection(db, colName));
        payload.collections[colName] = snap.docs.map(d => ({ _docId: d.id, ...d.data() }));
    }

    await writeAuditLog('EXPORT_BACKUP', 'emi_database', 'full', 'Exported complete EMI database JSON backup');
    return payload;
}

export async function restoreEmiBackup(backupJson) {
    const actor = requireAdminPermission('restore EMI database backup');
    if (!backupJson || typeof backupJson !== 'object' || !backupJson.collections) {
        throw new Error('Invalid EMI backup file format.');
    }

    let restoredCount = 0;
    for (const colName of Object.values(EMI_COLLECTIONS)) {
        const docs = backupJson.collections[colName];
        if (!Array.isArray(docs) || docs.length === 0) continue;

        // Chunk batches <= 400 writes (Firestore 500 batch limit)
        for (let i = 0; i < docs.length; i += 400) {
            const batch = writeBatch(db);
            const slice = docs.slice(i, i + 400);
            slice.forEach(item => {
                const { _docId, ...fields } = item;
                const docId = String(_docId || fields.id || makeShortUid('RST'));
                batch.set(doc(db, colName, docId), fields, { merge: true });
                restoredCount++;
            });
            await batch.commit();
        }
    }

    await writeAuditLog('RESTORE_BACKUP', 'emi_database', 'full', `Restored ${restoredCount} EMI documents by ${actor.username}`);
    return { restoredCount };
}

// ==================== ADMIN TRIAL CLEANUP & DELETION ENGINE ====================
async function commitBatchDeletes(docRefs) {
    const unique = new Map();
    docRefs.forEach(ref => {
        if (ref && ref.path) unique.set(ref.path, ref);
    });
    const list = Array.from(unique.values());
    for (let i = 0; i < list.length; i += 400) {
        const batch = writeBatch(db);
        list.slice(i, i + 400).forEach(ref => batch.delete(ref));
        await batch.commit();
    }
    return list.length;
}

async function revertDailyLinksAndTxns(links, { extraDailyTxnIds = [], extraQueryAccountId = null, extraQueryPaymentIds = [] } = {}) {
    // Group opposite movements by linked Daily Record (entries) document
    const byEntryId = new Map();
    const deleteRefs = [];

    links.forEach(link => {
        if (link.id) deleteRefs.push(doc(db, EMI_COLLECTIONS.dailyCashLinks, link.id));
        if (link.dailyTxnDocId) deleteRefs.push(doc(db, 'daily_transactions', link.dailyTxnDocId));
        if (link.interestTxnDocId) deleteRefs.push(doc(db, 'daily_transactions', link.interestTxnDocId));
        if (Array.isArray(link.allDailyTxnDocIds)) {
            link.allDailyTxnDocIds.forEach(tid => tid && deleteRefs.push(doc(db, 'daily_transactions', tid)));
        }
        if ((link.entryUpdated || link.cashUpdatedInEntry) && link.linkedEntryDocId && Number(link.amount || 0) !== 0) {
            if (!byEntryId.has(link.linkedEntryDocId)) byEntryId.set(link.linkedEntryDocId, []);
            byEntryId.get(link.linkedEntryDocId).push({
                delta: -round2(link.amount || 0),
                mode: link.mode,
                onlineAccount: link.onlineAccount || '',
                affectIncome: link.direction !== 'OUT',
                createdAt: link.createdAt || ''
            });
        }
    });

    for (const [entryId, movements] of byEntryId.entries()) {
        await runTransaction(db, async (tx) => {
            const entryRef = doc(db, 'entries', entryId);
            const entrySnap = await tx.get(entryRef);
            if (entrySnap.exists()) {
                const eligible = movements.filter(m => shouldApplyRollbackToEntry(entrySnap, m.createdAt));
                if (eligible.length > 0) {
                    applyMultiDailyEntryDeltas(tx, entrySnap, entryRef, eligible);
                }
            }
        });
    }

    extraDailyTxnIds.forEach(tid => {
        if (tid) deleteRefs.push(doc(db, 'daily_transactions', tid));
    });

    if (extraQueryAccountId) {
        const qAcc = await getDocs(query(collection(db, 'daily_transactions'), where('emiAccountId', '==', extraQueryAccountId)));
        qAcc.forEach(d => deleteRefs.push(d.ref));
    }

    for (const pid of extraQueryPaymentIds) {
        if (!pid) continue;
        const qPay = await getDocs(query(collection(db, 'daily_transactions'), where('emiPaymentId', '==', pid)));
        qPay.forEach(d => deleteRefs.push(d.ref));
    }

    return commitBatchDeletes(deleteRefs);
}

/**
 * Core rollback & deletion helper for an EMI payment (installments, account, dailyCashLinks, receipts, ledger, daily_transactions).
 */
async function deleteEmiPaymentCore(paymentId, reason = 'Deleted', auditAction = 'ADMIN_DELETE_EMI_PAYMENT') {
    if (!paymentId) throw new Error('Payment ID is required.');

    const targetSnap = await getDoc(doc(db, EMI_COLLECTIONS.payments, paymentId));
    if (!targetSnap.exists()) return { deletedPaymentIds: [], missing: true };
    const targetPay = { id: targetSnap.id, ...targetSnap.data() };

    const origPayId = targetPay.isReversal && targetPay.reversedPaymentId ? targetPay.reversedPaymentId : targetPay.id;
    const origSnap = origPayId === targetPay.id ? targetSnap : await getDoc(doc(db, EMI_COLLECTIONS.payments, origPayId));
    const origPay = origSnap.exists() ? { id: origSnap.id, ...origSnap.data() } : null;

    const revSnap = await getDocs(query(collection(db, EMI_COLLECTIONS.payments), where('reversedPaymentId', '==', origPayId)));
    const allPayIds = Array.from(new Set([paymentId, origPayId, ...revSnap.docs.map(d => d.id)].filter(Boolean)));

    const allocSnap = await getDocs(query(collection(db, EMI_COLLECTIONS.allocations), where('paymentId', '==', origPayId)));
    const allocs = allocSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Roll back Installment & Account balances ONLY if original payment is still POSTED (not already reversed)
    if (origPay && origPay.status === 'POSTED' && !origPay.isReversal) {
        const nowIso = new Date().toISOString();
        await runTransaction(db, async (tx) => {
            const accRef = doc(db, EMI_COLLECTIONS.accounts, origPay.accountId);
            const accSnap = await tx.get(accRef);
            const instDocs = [];
            for (const al of allocs) {
                const iSnap = await tx.get(doc(db, EMI_COLLECTIONS.installments, al.installmentId));
                if (iSnap.exists()) instDocs.push({ alloc: al, inst: iSnap.data() });
            }

            for (const { alloc, inst } of instDocs) {
                const newPaidAmt = round2(Math.max(0, round2(inst.paidAmount || 0) - round2(alloc.allocatedAmount || 0)));
                const newPaidPrin = round2(Math.max(0, round2(inst.paidPrincipal || 0) - round2(alloc.allocatedPrincipal || 0)));
                const newPaidInt = round2(Math.max(0, round2(inst.paidInterest || 0) - round2(alloc.allocatedInterest || 0)));
                const newRem = round2(Math.max(0, round2(inst.totalInstallment || 0) - newPaidAmt));
                const newStatus = newRem <= 0.009 ? 'PAID' : (newPaidAmt > 0 ? 'PARTIAL' : 'PENDING');
                tx.update(doc(db, EMI_COLLECTIONS.installments, inst.id), {
                    paidAmount: newPaidAmt,
                    paidPrincipal: newPaidPrin,
                    paidInterest: newPaidInt,
                    remainingAmount: newRem,
                    status: newStatus,
                    updatedAt: nowIso
                });
            }

            if (accSnap.exists()) {
                const acc = accSnap.data();
                const newPaidTotal = round2(Math.max(0, round2(acc.paidTotal || 0) - round2(origPay.amount || 0)));
                const newPaidPrin = round2(Math.max(0, round2(acc.paidPrincipal || 0) - round2(origPay.allocatedPrincipal || 0)));
                const newPaidInt = round2(Math.max(0, round2(acc.paidInterest || 0) - round2(origPay.allocatedInterest || 0)));
                const newOutPrin = round2(Math.max(0, round2(acc.financePrincipal || 0) - newPaidPrin));
                const newOutInt = round2(Math.max(0, round2(acc.totalInterest || 0) - newPaidInt));
                const newOutTotal = round2(Math.max(0, round2(acc.totalPayable || 0) - newPaidTotal));
                tx.update(accRef, {
                    paidTotal: newPaidTotal,
                    paidPrincipal: newPaidPrin,
                    paidInterest: newPaidInt,
                    outstandingPrincipal: newOutPrin,
                    outstandingInterest: newOutInt,
                    outstandingTotal: newOutTotal,
                    status: 'ACTIVE',
                    updatedAt: nowIso
                });
            }
        });
    }

    // Gather & revert Daily Cash / Online links + Daily Transactions
    const linkList = [];
    for (const pid of allPayIds) {
        const lSnap = await getDoc(doc(db, EMI_COLLECTIONS.dailyCashLinks, `link_${pid}`));
        if (lSnap.exists()) linkList.push({ id: lSnap.id, ...lSnap.data() });
        const qLinks = await getDocs(query(collection(db, EMI_COLLECTIONS.dailyCashLinks), where('paymentId', '==', pid)));
        qLinks.forEach(d => {
            if (!linkList.some(x => x.id === d.id)) linkList.push({ id: d.id, ...d.data() });
        });
    }
    const extraDailyIds = [];
    allPayIds.forEach(pid => {
        extraDailyIds.push(`emi_${pid}`, `emi_rev_${pid}`);
        if (origPay && origPay.id && !pid.startsWith('REV_')) extraDailyIds.push(`emi_rev_${origPay.id}`);
    });
    await revertDailyLinksAndTxns(linkList, { extraDailyTxnIds: extraDailyIds, extraQueryPaymentIds: allPayIds });

    // Delete EMI payments, allocations, receipts & ledger records
    const toDelete = [];
    allPayIds.forEach(pid => toDelete.push(doc(db, EMI_COLLECTIONS.payments, pid)));
    allocSnap.forEach(d => toDelete.push(d.ref));

    const rcptSnap = await getDocs(query(collection(db, EMI_COLLECTIONS.receipts), where('paymentId', '==', origPayId)));
    rcptSnap.forEach(d => toDelete.push(d.ref));
    if (origPay?.receiptNo) toDelete.push(doc(db, EMI_COLLECTIONS.receipts, origPay.receiptNo));

    for (const pid of allPayIds) {
        const ldgSnap = await getDocs(query(collection(db, EMI_COLLECTIONS.ledger), where('paymentId', '==', pid)));
        ldgSnap.forEach(d => toDelete.push(d.ref));
    }

    await commitBatchDeletes(toDelete);
    await writeAuditLog(
        auditAction,
        'emi_payments',
        origPayId,
        `Deleted EMI payment ${origPay?.receiptNo || origPayId} (₹${origPay?.amount ?? targetPay.amount}) & linked Daily Txns: ${String(reason || 'Cleanup').trim()}`,
        { paymentId: origPayId, amount: origPay?.amount ?? targetPay.amount, accountCode: origPay?.accountCode || targetPay.accountCode },
        null
    );
    return { deletedPaymentIds: allPayIds };
}

/**
 * Admin-only: Delete a Payment / Receipt transaction completely (with linked Daily Txn & Cash/Online rollback).
 */
export async function adminDeleteEmiPayment(paymentId, reason = 'Trial cleanup') {
    requireAdminPermission('delete an EMI payment transaction');
    const res = await deleteEmiPaymentCore(paymentId, reason, 'ADMIN_DELETE_EMI_PAYMENT');
    if (res.missing) throw new Error('Payment record not found.');
    return res;
}

function parseChannelFromDailyTxn(txn = {}) {
    const prov = String(txn?.provider || '').trim().toLowerCase();
    const dep = String(txn?.depositBy || '').trim().toLowerCase();
    const chg = String(txn?.chargesType || '').trim().toLowerCase();
    const isOnline = prov === 'online' || dep.includes('online(') || chg === 'online';
    const rawAcc = String(txn?.depositBy || txn?.bankName || '').trim();
    const onlineAccount = isOnline
        ? (EMI_ONLINE_ACCOUNTS.find(a => a.toLowerCase() === rawAcc.toLowerCase()) || (rawAcc.toLowerCase().includes('online') ? rawAcc : 'online(shop)'))
        : '';
    return { mode: isOnline ? 'ONLINE' : 'CASH', onlineAccount };
}

/**
 * Adjusts `entries` balances cleanly when an EMI-linked Daily Txn is edited (channel, online account, amount, or date).
 */
async function syncDailyEntryDeltaOnEdit({ linkSnap, oldDelta, oldMode, oldOnlineAccount, newDelta, newMode, newOnlineAccount, newDate, affectIncome }) {
    const link = linkSnap && linkSnap.exists() ? linkSnap.data() : null;
    const hadEntryUpdate = Boolean(link && (link.entryUpdated || link.cashUpdatedInEntry));
    if (!hadEntryUpdate) return link?.linkedEntryDocId || null;

    const oldEntryId = link.linkedEntryDocId || null;
    const targetEntryId = (newDate && newDate === link.date && oldEntryId)
        ? oldEntryId
        : (newDate ? await findDailyEntryDocIdForDate(newDate) : oldEntryId);

    const sameEntry = oldEntryId && targetEntryId && oldEntryId === targetEntryId;
    if (sameEntry) {
        const movements = [];
        if (round2(oldDelta) !== 0) movements.push({ delta: -round2(oldDelta), mode: oldMode, onlineAccount: oldOnlineAccount, affectIncome });
        if (round2(newDelta) !== 0) movements.push({ delta: round2(newDelta), mode: newMode, onlineAccount: newOnlineAccount, affectIncome });
        if (movements.length > 0) {
            await runTransaction(db, async (tx) => {
                const ref = doc(db, 'entries', targetEntryId);
                const snap = await tx.get(ref);
                if (snap.exists() && shouldApplyRollbackToEntry(snap, link.createdAt)) {
                    applyMultiDailyEntryDeltas(tx, snap, ref, movements);
                }
            });
        }
    } else {
        if (oldEntryId && round2(oldDelta) !== 0) {
            await runTransaction(db, async (tx) => {
                const ref = doc(db, 'entries', oldEntryId);
                const snap = await tx.get(ref);
                if (snap.exists() && shouldApplyRollbackToEntry(snap, link.createdAt)) {
                    applyMultiDailyEntryDeltas(tx, snap, ref, [{ delta: -round2(oldDelta), mode: oldMode, onlineAccount: oldOnlineAccount, affectIncome }]);
                }
            });
        }
        if (targetEntryId && round2(newDelta) !== 0) {
            await runTransaction(db, async (tx) => {
                const ref = doc(db, 'entries', targetEntryId);
                const snap = await tx.get(ref);
                if (snap.exists()) {
                    applyMultiDailyEntryDeltas(tx, snap, ref, [{ delta: round2(newDelta), mode: newMode, onlineAccount: newOnlineAccount, affectIncome }]);
                }
            });
        }
    }
    return targetEntryId || null;
}

/**
 * Two-way sync: whenever an EMI-linked row in `daily_transactions` is Edited or Deleted on the Daily Txn page,
 * keeps `emi_payments`, `emi_installments`, `emi_finance_accounts`, `emi_receipts`, `emi_ledger`, `emi_daily_cash_links`,
 * sibling Daily Txn rows, and `entries` balances synchronized.
 */
export async function syncEmiFromDailyTxn(txnData, targetTxnId, action = 'UPDATE', prevTxnData = null) {
    if (!txnData && !targetTxnId) return { synced: false };
    const type = String(txnData?.type || prevTxnData?.type || '').toUpperCase();
    const emiTypes = ['EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_DISBURSEMENT', 'EMI_REVERSAL'];
    if (!emiTypes.includes(type)) return { synced: false };

    const nowIso = new Date().toISOString();
    const actor = getCurrentUserContext();

    if (action === 'DELETE') {
        if (type === 'EMI_COLLECTION' || type === 'INTEREST_INCOME') {
            const paymentId = txnData?.emiPaymentId || String(targetTxnId || '').replace(/^emi_(int_)?/, '');
            if (paymentId) {
                const res = await deleteEmiPaymentCore(paymentId, 'Deleted from Daily Txn page', 'SYNC_DELETE_EMI_FROM_DAILY_TXN');
                if (res.missing) {
                    const lSnap = await getDoc(doc(db, EMI_COLLECTIONS.dailyCashLinks, `link_${paymentId}`));
                    const links = lSnap.exists() ? [{ id: lSnap.id, ...lSnap.data() }] : [];
                    await revertDailyLinksAndTxns(links, { extraDailyTxnIds: [`emi_${paymentId}`, `emi_int_${paymentId}`], extraQueryPaymentIds: [paymentId] });
                }
                return { synced: true, action: 'DELETE', paymentId };
            }
        }
        if (type === 'EMI_DISBURSEMENT') {
            const accountId = txnData?.emiAccountId || String(targetTxnId || '').replace(/^emi_disb_/, '');
            if (accountId) {
                const linkId = `link_disb_${accountId}`;
                const lSnap = await getDoc(doc(db, EMI_COLLECTIONS.dailyCashLinks, linkId));
                const links = lSnap.exists() ? [{ id: lSnap.id, ...lSnap.data() }] : [];
                await revertDailyLinksAndTxns(links, { extraDailyTxnIds: [targetTxnId, `emi_disb_${accountId}`] });
                const accRef = doc(db, EMI_COLLECTIONS.accounts, accountId);
                const accSnap = await getDoc(accRef);
                if (accSnap.exists()) {
                    await updateDoc(accRef, {
                        'dealerPayout.enabled': false,
                        'dealerPayout.dailyLinked': false,
                        'dealerPayout.amount': 0,
                        updatedAt: nowIso
                    });
                }
                await writeAuditLog('SYNC_DELETE_DISBURSEMENT_FROM_DAILY_TXN', 'emi_finance_accounts', accountId, `Removed dealer payout ${targetTxnId} via Daily Txn delete by ${actor.username}`);
                return { synced: true, action: 'DELETE', accountId };
            }
        }
        if (type === 'PROCESSING_FEE') {
            const accountId = txnData?.emiAccountId || String(targetTxnId || '').replace(/^emi_fee_(online_)?/, '');
            if (accountId) {
                const linkId = `link_fee_${accountId}`;
                const lSnap = await getDoc(doc(db, EMI_COLLECTIONS.dailyCashLinks, linkId));
                const links = lSnap.exists() ? [{ id: lSnap.id, ...lSnap.data() }] : [];
                await revertDailyLinksAndTxns(links, { extraDailyTxnIds: [targetTxnId, `emi_fee_${accountId}`, `emi_fee_online_${accountId}`] });
                const accRef = doc(db, EMI_COLLECTIONS.accounts, accountId);
                const accSnap = await getDoc(accRef);
                if (accSnap.exists()) {
                    await updateDoc(accRef, { 'fees.dailyLinked': false, updatedAt: nowIso });
                }
                await writeAuditLog('SYNC_DELETE_FEE_FROM_DAILY_TXN', 'emi_finance_accounts', accountId, `Removed fee Daily Txn ${targetTxnId} via Daily Txn delete by ${actor.username}`);
                return { synced: true, action: 'DELETE', accountId };
            }
        }
        if (type === 'EMI_REVERSAL') {
            const paymentId = txnData?.emiPaymentId || String(targetTxnId || '').replace(/^emi_rev_/, '');
            const revLinkSnap = await getDocs(query(collection(db, EMI_COLLECTIONS.dailyCashLinks), where('dailyTxnDocId', '==', targetTxnId)));
            const links = revLinkSnap.docs.map(d => ({ id: d.id, ...d.data() }));
            await revertDailyLinksAndTxns(links, { extraDailyTxnIds: [targetTxnId] });
            await writeAuditLog('SYNC_DELETE_REVERSAL_FROM_DAILY_TXN', 'emi_payments', paymentId || targetTxnId, `Deleted EMI reversal Daily Txn ${targetTxnId} by ${actor.username}`);
            return { synced: true, action: 'DELETE', paymentId };
        }
        return { synced: false };
    }

    // ---------- UPDATE SYNC (Cash <-> Online, Account, Date, Amount where supported) ----------
    const { mode: newMode, onlineAccount: newOnlineAccount } = parseChannelFromDailyTxn(txnData);
    const newDate = String(txnData?.date || todayISO());
    const newAmount = round2(txnData?.amount || 0);
    const channelLabel = newMode === 'ONLINE' ? `ONLINE - ${newOnlineAccount}` : 'CASH';

    if (type === 'EMI_COLLECTION' || type === 'INTEREST_INCOME') {
        const paymentId = txnData?.emiPaymentId || prevTxnData?.emiPaymentId || String(targetTxnId || '').replace(/^emi_(int_)?/, '');
        if (!paymentId) return { synced: false };

        const payRef = doc(db, EMI_COLLECTIONS.payments, paymentId);
        const linkRef = doc(db, EMI_COLLECTIONS.dailyCashLinks, `link_${paymentId}`);
        const [paySnap, linkSnap] = await Promise.all([getDoc(payRef), getDoc(linkRef)]);
        const payData = paySnap.exists() ? paySnap.data() : null;
        const linkData = linkSnap.exists() ? linkSnap.data() : null;

        const oldCh = prevTxnData ? parseChannelFromDailyTxn(prevTxnData) : { mode: linkData?.mode || payData?.mode || newMode, onlineAccount: linkData?.onlineAccount || payData?.onlineAccount || '' };
        const fullPayAmt = round2(payData?.amount ?? linkData?.amount ?? prevTxnData?.totalPaymentAmount ?? newAmount);
        const oldDate = linkData?.date || payData?.paymentDate || prevTxnData?.date || newDate;

        const targetEntryId = (oldCh.mode !== newMode || oldCh.onlineAccount !== newOnlineAccount || oldDate !== newDate)
            ? await syncDailyEntryDeltaOnEdit({
                linkSnap,
                oldDelta: fullPayAmt,
                oldMode: oldCh.mode,
                oldOnlineAccount: oldCh.onlineAccount,
                newDelta: fullPayAmt,
                newMode,
                newOnlineAccount,
                newDate,
                affectIncome: true
            })
            : (linkData?.linkedEntryDocId || null);

        const batch = writeBatch(db);
        if (paySnap.exists()) {
            batch.update(payRef, {
                mode: newMode,
                onlineAccount: newOnlineAccount,
                bankOrUpiName: newOnlineAccount || 'Cash',
                paymentDate: newDate,
                updatedAt: nowIso
            });
        }
        if (linkSnap.exists()) {
            batch.update(linkRef, {
                mode: newMode,
                onlineAccount: newOnlineAccount,
                date: newDate,
                linkedEntryDocId: targetEntryId,
                cashUpdatedInEntry: newMode === 'CASH' && Boolean(linkData?.entryUpdated),
                updatedAt: nowIso
            });
        }
        const rcptId = payData?.receiptNo || txnData?.receiptNo || '';
        if (rcptId) {
            const rcptRef = doc(db, EMI_COLLECTIONS.receipts, rcptId);
            const rcptSnap = await getDoc(rcptRef);
            if (rcptSnap.exists()) {
                batch.update(rcptRef, { mode: newMode, onlineAccount: newOnlineAccount, paymentDate: newDate });
            }
        }
        const ldgSnap = await getDocs(query(collection(db, EMI_COLLECTIONS.ledger), where('paymentId', '==', paymentId)));
        ldgSnap.forEach(d => {
            const l = d.data();
            const updatedDesc = String(l.description || '').replace(/\([^)]*\)\s*$/, `(${channelLabel}${payData?.referenceNo ? ' - ' + payData.referenceNo : ''})`);
            batch.update(d.ref, { mode: newMode, onlineAccount: newOnlineAccount, date: newDate, description: updatedDesc });
        });

        // Mirror channel & date onto sibling Principal / Interest Daily Txn row if present
        const siblingIds = [
            targetTxnId !== `emi_${paymentId}` ? `emi_${paymentId}` : null,
            targetTxnId !== `emi_int_${paymentId}` ? `emi_int_${paymentId}` : null
        ].filter(Boolean);
        for (const sibId of siblingIds) {
            const sibRef = doc(db, 'daily_transactions', sibId);
            const sibSnap = await getDoc(sibRef);
            if (sibSnap.exists()) {
                batch.update(sibRef, {
                    provider: newMode === 'ONLINE' ? 'Online' : 'cash',
                    depositBy: newMode === 'ONLINE' ? newOnlineAccount : 'Cash',
                    chargesType: newMode === 'ONLINE' ? 'Online' : 'Cash',
                    bankName: newMode === 'ONLINE' ? newOnlineAccount : '',
                    date: newDate
                });
            }
        }

        await batch.commit();
        await writeAuditLog('SYNC_EDIT_EMI_FROM_DAILY_TXN', 'emi_payments', paymentId, `Updated payment ${rcptId || paymentId} channel/date to ${channelLabel} (${newDate}) via Daily Txn edit by ${actor.username}`);
        return { synced: true, action: 'UPDATE', paymentId };
    }

    if (type === 'EMI_DISBURSEMENT') {
        const accountId = txnData?.emiAccountId || prevTxnData?.emiAccountId || String(targetTxnId || '').replace(/^emi_disb_/, '');
        if (!accountId) return { synced: false };

        const accRef = doc(db, EMI_COLLECTIONS.accounts, accountId);
        const linkRef = doc(db, EMI_COLLECTIONS.dailyCashLinks, `link_disb_${accountId}`);
        const [accSnap, linkSnap] = await Promise.all([getDoc(accRef), getDoc(linkRef)]);
        const linkData = linkSnap.exists() ? linkSnap.data() : null;
        const oldCh = prevTxnData ? parseChannelFromDailyTxn(prevTxnData) : { mode: linkData?.mode || 'CASH', onlineAccount: linkData?.onlineAccount || '' };
        const oldAmt = Math.abs(round2(prevTxnData?.amount ?? linkData?.amount ?? newAmount));

        const targetEntryId = await syncDailyEntryDeltaOnEdit({
            linkSnap,
            oldDelta: -oldAmt,
            oldMode: oldCh.mode,
            oldOnlineAccount: oldCh.onlineAccount,
            newDelta: -newAmount,
            newMode,
            newOnlineAccount,
            newDate,
            affectIncome: false
        });

        const batch = writeBatch(db);
        if (accSnap.exists()) {
            batch.update(accRef, {
                'dealerPayout.mode': newMode,
                'dealerPayout.onlineAccount': newOnlineAccount,
                'dealerPayout.amount': newAmount,
                updatedAt: nowIso
            });
        }
        if (linkSnap.exists()) {
            batch.update(linkRef, {
                mode: newMode,
                onlineAccount: newOnlineAccount,
                amount: -newAmount,
                date: newDate,
                linkedEntryDocId: targetEntryId,
                updatedAt: nowIso
            });
        }
        await batch.commit();
        await writeAuditLog('SYNC_EDIT_DISBURSEMENT_FROM_DAILY_TXN', 'emi_finance_accounts', accountId, `Updated dealer payout to ₹${newAmount} (${channelLabel}) via Daily Txn edit by ${actor.username}`);
        return { synced: true, action: 'UPDATE', accountId };
    }

    if (type === 'PROCESSING_FEE') {
        const accountId = txnData?.emiAccountId || prevTxnData?.emiAccountId || String(targetTxnId || '').replace(/^emi_fee_(online_)?/, '');
        if (!accountId) return { synced: false };

        const accRef = doc(db, EMI_COLLECTIONS.accounts, accountId);
        const linkRef = doc(db, EMI_COLLECTIONS.dailyCashLinks, `link_fee_${accountId}`);
        const [accSnap, linkSnap] = await Promise.all([getDoc(accRef), getDoc(linkRef)]);
        const linkData = linkSnap.exists() ? linkSnap.data() : null;
        const oldCh = prevTxnData ? parseChannelFromDailyTxn(prevTxnData) : { mode: linkData?.mode || 'CASH', onlineAccount: linkData?.onlineAccount || '' };
        const oldAmt = Math.abs(round2(prevTxnData?.amount ?? linkData?.amount ?? newAmount));

        const targetEntryId = await syncDailyEntryDeltaOnEdit({
            linkSnap,
            oldDelta: oldAmt,
            oldMode: oldCh.mode,
            oldOnlineAccount: oldCh.onlineAccount,
            newDelta: newAmount,
            newMode,
            newOnlineAccount,
            newDate,
            affectIncome: true
        });

        const batch = writeBatch(db);
        if (accSnap.exists()) {
            batch.update(accRef, {
                'fees.feePaymentMode': newMode,
                'fees.feeOnlineAccount': newOnlineAccount,
                updatedAt: nowIso
            });
        }
        if (linkSnap.exists()) {
            batch.update(linkRef, {
                mode: newMode,
                onlineAccount: newOnlineAccount,
                amount: newAmount,
                date: newDate,
                linkedEntryDocId: targetEntryId,
                updatedAt: nowIso
            });
        }
        const feeLdgSnap = await getDocs(query(collection(db, EMI_COLLECTIONS.ledger), where('accountId', '==', accountId)));
        feeLdgSnap.forEach(d => {
            if (d.data()?.type === 'UPFRONT_FEE') {
                batch.update(d.ref, { mode: newMode, onlineAccount: newOnlineAccount, date: newDate });
            }
        });
        await batch.commit();
        await writeAuditLog('SYNC_EDIT_FEE_FROM_DAILY_TXN', 'emi_finance_accounts', accountId, `Updated fee channel to ${channelLabel} via Daily Txn edit by ${actor.username}`);
        return { synced: true, action: 'UPDATE', accountId };
    }

    return { synced: false };
}

/**
 * Admin-only: Delete a Finance Account + Schedule, Payments, Receipts, Agreements, Ledger & all linked Daily Txns.
 */
export async function adminDeleteFinanceAccount(accountId, reason = 'Trial cleanup', { deleteLinkedProduct = false } = {}) {
    const actor = requireAdminPermission('delete a Finance Account');
    if (!accountId) throw new Error('Finance Account ID is required.');

    const accSnap = await getDoc(doc(db, EMI_COLLECTIONS.accounts, accountId));
    if (!accSnap.exists()) throw new Error('Finance Account not found.');
    const acc = { id: accSnap.id, ...accSnap.data() };

    const [instSnap, paySnap, allocSnap, rcptSnap, ldgSnap, adjSnap, agrSnap, agrDocSnap, accLinkSnap] = await Promise.all([
        getDocs(query(collection(db, EMI_COLLECTIONS.installments), where('accountId', '==', accountId))),
        getDocs(query(collection(db, EMI_COLLECTIONS.payments), where('accountId', '==', accountId))),
        getDocs(query(collection(db, EMI_COLLECTIONS.allocations), where('accountId', '==', accountId))),
        getDocs(query(collection(db, EMI_COLLECTIONS.receipts), where('accountId', '==', accountId))),
        getDocs(query(collection(db, EMI_COLLECTIONS.ledger), where('accountId', '==', accountId))),
        getDocs(query(collection(db, EMI_COLLECTIONS.adjustments), where('accountId', '==', accountId))),
        getDocs(query(collection(db, EMI_COLLECTIONS.agreements), where('accountId', '==', accountId))),
        getDocs(query(collection(db, EMI_COLLECTIONS.agreementDocuments), where('accountId', '==', accountId))),
        getDocs(query(collection(db, EMI_COLLECTIONS.dailyCashLinks), where('accountId', '==', accountId)))
    ]);

    const payIds = paySnap.docs.map(d => d.id);
    const linkList = accLinkSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    for (const extraLinkId of [`link_fee_${accountId}`, `link_disb_${accountId}`, ...payIds.map(pid => `link_${pid}`)]) {
        if (!linkList.some(l => l.id === extraLinkId)) {
            const s = await getDoc(doc(db, EMI_COLLECTIONS.dailyCashLinks, extraLinkId));
            if (s.exists()) linkList.push({ id: s.id, ...s.data() });
        }
    }

    const extraDailyIds = [
        `emi_fee_${accountId}`,
        `emi_fee_online_${accountId}`,
        `emi_disb_${accountId}`,
        ...payIds.flatMap(pid => [`emi_${pid}`, `emi_rev_${pid}`])
    ];
    await revertDailyLinksAndTxns(linkList, {
        extraDailyTxnIds: extraDailyIds,
        extraQueryAccountId: accountId,
        extraQueryPaymentIds: payIds
    });

    const toDelete = [
        doc(db, EMI_COLLECTIONS.accounts, accountId),
        ...instSnap.docs.map(d => d.ref),
        ...paySnap.docs.map(d => d.ref),
        ...allocSnap.docs.map(d => d.ref),
        ...rcptSnap.docs.map(d => d.ref),
        ...ldgSnap.docs.map(d => d.ref),
        ...adjSnap.docs.map(d => d.ref),
        ...agrSnap.docs.map(d => d.ref),
        ...agrDocSnap.docs.map(d => d.ref)
    ];

    if (acc.productId) {
        const prodRef = doc(db, EMI_COLLECTIONS.products, acc.productId);
        const prodSnap = await getDoc(prodRef);
        if (prodSnap.exists()) {
            if (deleteLinkedProduct) {
                toDelete.push(prodRef);
            } else {
                await updateDoc(prodRef, {
                    status: 'AVAILABLE',
                    linkedAccountId: '',
                    linkedCustomerId: '',
                    updatedAt: new Date().toISOString()
                });
            }
        }
    }

    await commitBatchDeletes(toDelete);
    await writeAuditLog(
        'ADMIN_DELETE_FINANCE_ACCOUNT',
        'emi_finance_accounts',
        accountId,
        `Deleted Finance Account ${acc.accountId} (${acc.customerName}) + ${payIds.length} payments & linked Daily Txns: ${String(reason || 'Trial cleanup').trim()}`,
        { accountId: acc.accountId, customerName: acc.customerName, financePrincipal: acc.financePrincipal },
        null
    );
    return { deletedAccountId: accountId, deletedAccountCode: acc.accountId };
}

/**
 * Admin-only: Delete a Customer + KYC + all Finance Accounts, Payments, Receipts, Agreements & Daily Txns.
 */
export async function adminDeleteCustomer(customerId, reason = 'Trial cleanup', { deleteProducts = true } = {}) {
    requireAdminPermission('delete an EMI customer');
    if (!customerId) throw new Error('Customer ID is required.');

    const custSnap = await getDoc(doc(db, EMI_COLLECTIONS.customers, customerId));
    if (!custSnap.exists()) throw new Error('Customer record not found.');
    const cust = { id: custSnap.id, ...custSnap.data() };

    const accSnap = await getDocs(query(collection(db, EMI_COLLECTIONS.accounts), where('customerId', '==', customerId)));
    for (const accDoc of accSnap.docs) {
        await adminDeleteFinanceAccount(accDoc.id, reason, { deleteLinkedProduct: deleteProducts });
    }

    const kycSnap = await getDocs(query(collection(db, EMI_COLLECTIONS.kyc), where('customerId', '==', customerId)));
    const toDelete = [
        doc(db, EMI_COLLECTIONS.customers, customerId),
        doc(db, EMI_COLLECTIONS.kyc, `kyc_${customerId}`),
        ...kycSnap.docs.map(d => d.ref)
    ];

    await commitBatchDeletes(toDelete);
    await writeAuditLog(
        'ADMIN_DELETE_CUSTOMER',
        'emi_customers',
        customerId,
        `Deleted Customer ${cust.name} (${cust.customerId}) + ${accSnap.size} finance account(s) & Daily Txns: ${String(reason || 'Trial cleanup').trim()}`,
        { customerId: cust.customerId, name: cust.name },
        null
    );
    return { deletedCustomerId: customerId, deletedAccounts: accSnap.size };
}

/**
 * Admin-only: Complete Trial Data Reset — clears all EMI records & reverts every EMI-linked Daily Txn / Daily Entry.
 */
export async function adminClearAllTrialEmiData(reason = 'Clear all trial EMI data') {
    const actor = requireAdminPermission('clear all trial EMI data');

    const linkSnap = await getDocs(collection(db, EMI_COLLECTIONS.dailyCashLinks));
    const links = linkSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    const emiDailySnap = await getDocs(query(
        collection(db, 'daily_transactions'),
        where('type', 'in', ['EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_DISBURSEMENT', 'EMI_REVERSAL'])
    ));
    const extraDailyIds = emiDailySnap.docs.map(d => d.id);
    await revertDailyLinksAndTxns(links, { extraDailyTxnIds: extraDailyIds });

    const dataCols = [
        EMI_COLLECTIONS.customers,
        EMI_COLLECTIONS.kyc,
        EMI_COLLECTIONS.products,
        EMI_COLLECTIONS.accounts,
        EMI_COLLECTIONS.installments,
        EMI_COLLECTIONS.payments,
        EMI_COLLECTIONS.allocations,
        EMI_COLLECTIONS.ledger,
        EMI_COLLECTIONS.receipts,
        EMI_COLLECTIONS.agreements,
        EMI_COLLECTIONS.agreementDocuments,
        EMI_COLLECTIONS.adjustments,
        EMI_COLLECTIONS.dailyCashLinks
    ];

    let totalDeletedDocs = 0;
    for (const colName of dataCols) {
        const snap = await getDocs(collection(db, colName));
        if (!snap.empty) {
            totalDeletedDocs += await commitBatchDeletes(snap.docs.map(d => d.ref));
        }
    }

    await writeAuditLog(
        'ADMIN_CLEAR_TRIAL_DATA',
        'emi_database',
        'all_trial',
        `Cleared ${totalDeletedDocs} trial EMI docs & ${extraDailyIds.length} linked Daily Txns by ${actor.username}: ${String(reason || 'Trial cleanup').trim()}`
    );
    return { totalDeletedDocs, deletedDailyTxns: extraDailyIds.length };
}
