// mab-db.js — Firestore Persistence & Security Layer for Manage MAB
// Collections: mab_accounts, mab_daily_balances, mab_audit_logs
// Important: Never alters or interferes with any existing BizPerform collections.

import { db } from './firebase-config.js';
import {
    collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
    query, where, writeBatch
} from 'https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js';
import { maskAccountNumber, obfuscateAccountNumber, deobfuscateAccountNumber, findBankMeta } from './mab-banks.js';
import { round2 } from './mab-engine.js';

export const MAB_COLLECTIONS = {
    accounts: 'mab_accounts',
    balances: 'mab_daily_balances',
    auditLogs: 'mab_audit_logs'
};

export function getCurrentActor() {
    const username = (window.authGet && (window.authGet('username') || window.authGet('fullName'))) || localStorage.getItem('auth_username') || 'admin';
    const role = (window.authGet && window.authGet('userRole')) || localStorage.getItem('auth_userRole') || 'user';
    return { username: String(username), role: String(role).toLowerCase() };
}

function makeUid(prefix = 'MAB') {
    const rand = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()
        : Math.random().toString(36).slice(2, 10).toUpperCase();
    return `${prefix}_${Date.now()}_${rand}`;
}

async function writeAuditLog(action, entityType, entityId, summary) {
    try {
        const actor = getCurrentActor();
        const logId = makeUid('MAB_AUD');
        await setDoc(doc(db, MAB_COLLECTIONS.auditLogs, logId), {
            id: logId,
            action,
            entityType,
            entityId,
            summary,
            actor: actor.username,
            actorRole: actor.role,
            timestamp: new Date().toISOString(),
            tsSeconds: Math.floor(Date.now() / 1000)
        });
    } catch (e) {
        console.warn('[MAB Audit] Could not write log:', e);
    }
}

export async function fetchMabAccounts() {
    const snap = await getDocs(collection(db, MAB_COLLECTIONS.accounts));
    const list = [];
    snap.forEach(d => {
        const data = d.data() || {};
        const matchedMeta = (data.bankId && data.bankId !== 'other')
            ? findBankMeta(data.bankId)
            : findBankMeta(data.bankName);
        const normalizedBankId = matchedMeta ? matchedMeta.id : (data.bankId || 'other');
        const normalizedBankName = matchedMeta && matchedMeta.id !== 'other'
            ? matchedMeta.name
            : (data.bankName || 'Custom Bank');
        const normalizedShort = matchedMeta ? matchedMeta.short : (data.bankShort || 'BANK');
        const rawLast4 = String(data.accountLast4 || data.accountNumberMasked || '').replace(/[\s-]+/g, '').slice(-4);
        list.push({
            id: d.id,
            ...data,
            bankId: normalizedBankId,
            bankName: normalizedBankName,
            bankShort: normalizedShort,
            accountLast4: rawLast4,
            accountNumberMasked: maskAccountNumber(rawLast4 || data.accountNumberMasked || '')
        });
    });
    list.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    return list;
}

export function revealAccountNumberForEdit(account) {
    if (!account) return '';
    if (account.accountNumberEnc) {
        return deobfuscateAccountNumber(account.accountNumberEnc, account.accountNumberMasked || '');
    }
    return account.accountNumberMasked || '';
}

export async function saveMabAccount(payload, existingId = null) {
    const actor = getCurrentActor();
    const nowIso = new Date().toISOString();
    const id = existingId || makeUid('MAB_ACC');

    const bankMeta = findBankMeta(payload.bankId || payload.bankName);
    const bankName = String(payload.bankName || bankMeta?.name || '').trim();
    if (!bankName) throw new Error('Bank Name is required.');

    const accountHolder = String(payload.accountHolder || '').trim();
    if (!accountHolder) throw new Error('Account Holder Name is required.');

    const rawAccNo = String(payload.accountNumber || '').replace(/\s+/g, '');
    if (!rawAccNo && !existingId) throw new Error('Account Number is required.');

    let existingData = null;
    if (existingId) {
        const snap = await getDoc(doc(db, MAB_COLLECTIONS.accounts, existingId));
        if (snap.exists()) existingData = snap.data();
    }

    // Preserve prior encrypted account number if admin didn't change masked input
    const isUneditedMask = existingData && rawAccNo && (
        rawAccNo === existingData.accountNumberMasked ||
        rawAccNo === maskAccountNumber(existingData.accountLast4 || existingData.accountNumberMasked || '')
    );
    const finalMasked = isUneditedMask ? existingData.accountNumberMasked : maskAccountNumber(rawAccNo || existingData?.accountLast4 || '');
    const finalEnc = isUneditedMask ? existingData.accountNumberEnc : (rawAccNo ? obfuscateAccountNumber(rawAccNo) : (existingData?.accountNumberEnc || ''));
    const finalLast4 = isUneditedMask ? (existingData.accountLast4 || '') : String(rawAccNo || '').slice(-4);

    const minMabRequirement = round2(Math.max(0, Number(payload.minMabRequirement || 0)));
    const requiredMabAmount = round2(Math.max(0, Number(payload.requiredMabAmount ?? minMabRequirement)));
    const alertThreshold = Math.min(100, Math.max(10, Number(payload.alertThreshold || 85)));

    const docData = {
        id,
        bankId: bankMeta ? bankMeta.id : (payload.bankId || 'other'),
        bankName,
        bankShort: bankMeta ? bankMeta.short : bankName.slice(0, 6).toUpperCase(),
        accountHolder,
        accountNumberMasked: finalMasked,
        accountNumberEnc: finalEnc,
        accountLast4: finalLast4,
        accountType: payload.accountType === 'Current' ? 'Current' : 'Savings',
        minMabRequirement,
        requiredMabAmount,
        openingDate: String(payload.openingDate || '').trim(),
        calculationCycle: String(payload.calculationCycle || 'Calendar Month (1st to End of Month)').trim(),
        alertThreshold,
        notes: String(payload.notes || '').trim(),
        status: 'ACTIVE',
        updatedAt: nowIso,
        updatedBy: actor.username,
        createdAt: existingData?.createdAt || nowIso,
        createdBy: existingData?.createdBy || actor.username
    };

    await setDoc(doc(db, MAB_COLLECTIONS.accounts, id), docData, { merge: true });
    await writeAuditLog(
        existingId ? 'UPDATE_MAB_ACCOUNT' : 'CREATE_MAB_ACCOUNT',
        MAB_COLLECTIONS.accounts,
        id,
        `${existingId ? 'Updated' : 'Created'} ${bankName} (${finalMasked}) | Required MAB: ₹${requiredMabAmount}`
    );
    return docData;
}

export async function deleteMabAccountCascade(accountId) {
    if (!accountId) throw new Error('Account ID missing.');
    const accRef = doc(db, MAB_COLLECTIONS.accounts, accountId);
    const accSnap = await getDoc(accRef);
    const accLabel = accSnap.exists() ? `${accSnap.data().bankName} (${accSnap.data().accountNumberMasked})` : accountId;

    const balSnap = await getDocs(query(collection(db, MAB_COLLECTIONS.balances), where('accountId', '==', accountId)));
    const docsToDelete = [accRef, ...balSnap.docs.map(d => d.ref)];

    // Batch deletes in chunks of 400
    for (let i = 0; i < docsToDelete.length; i += 400) {
        const batch = writeBatch(db);
        docsToDelete.slice(i, i + 400).forEach(ref => batch.delete(ref));
        await batch.commit();
    }

    await writeAuditLog('DELETE_MAB_ACCOUNT', MAB_COLLECTIONS.accounts, accountId, `Deleted ${accLabel} and ${balSnap.size} daily balance record(s)`);
    return { deletedEntries: balSnap.size };
}

export async function fetchMabDailyBalances() {
    const snap = await getDocs(collection(db, MAB_COLLECTIONS.balances));
    const list = [];
    snap.forEach(d => {
        const data = d.data() || {};
        list.push({ id: d.id, ...data, closingBalance: Number(data.closingBalance || 0) });
    });
    list.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    return list;
}

export async function fetchMabBalancesForDate(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return [];
    const snap = await getDocs(query(collection(db, MAB_COLLECTIONS.balances), where('date', '==', dateStr)));
    const list = [];
    snap.forEach(d => {
        const data = d.data() || {};
        list.push({ id: d.id, ...data, closingBalance: Number(data.closingBalance || 0) });
    });
    return list;
}

/**
 * Deterministic ID `${accountId}_${date}` prevents duplicate daily entries
 * for the same bank account and date, while allowing seamless editing!
 */
export function buildDailyBalanceDocId(accountId, date) {
    return `${String(accountId).trim()}_${String(date).trim()}`;
}

export async function upsertMabDailyBalance({ accountId, date, closingBalance, remarks = '' }) {
    if (!accountId) throw new Error('Please select a bank account.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw new Error('Please select a valid date.');
    const bal = Number(closingBalance);
    if (!Number.isFinite(bal) || bal < 0) throw new Error('Closing balance must be a valid non-negative number.');

    const actor = getCurrentActor();
    const nowIso = new Date().toISOString();
    const docId = buildDailyBalanceDocId(accountId, date);
    const ref = doc(db, MAB_COLLECTIONS.balances, docId);
    const existingSnap = await getDoc(ref);
    const isEdit = existingSnap.exists();

    const record = {
        id: docId,
        accountId,
        date,
        month: date.slice(0, 7),
        closingBalance: round2(bal),
        remarks: String(remarks || '').trim(),
        updatedAt: nowIso,
        updatedBy: actor.username,
        createdAt: isEdit ? (existingSnap.data().createdAt || nowIso) : nowIso,
        createdBy: isEdit ? (existingSnap.data().createdBy || actor.username) : actor.username
    };

    await setDoc(ref, record, { merge: true });
    await writeAuditLog(
        isEdit ? 'UPDATE_MAB_BALANCE' : 'CREATE_MAB_BALANCE',
        MAB_COLLECTIONS.balances,
        docId,
        `${isEdit ? 'Updated' : 'Saved'} ${date} closing balance: ₹${round2(bal)}`
    );
    return { record, isEdit };
}

export async function deleteMabDailyBalance(docId) {
    if (!docId) return;
    await deleteDoc(doc(db, MAB_COLLECTIONS.balances, docId));
    await writeAuditLog('DELETE_MAB_BALANCE', MAB_COLLECTIONS.balances, docId, `Deleted daily balance entry ${docId}`);
}
